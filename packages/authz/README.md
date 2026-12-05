# @nexusofconstructs/authz

Request authentication for the NexusOfConstructs NestJS services:

- **User requests** arrive through Traefik `forwardAuth` → oauth2-proxy, which passes the
  caller's Keycloak access token as `X-Auth-Request-Access-Token` (cookie and bearer path),
  next to `X-Auth-Request-User` (Keycloak sub), `-Email`, `-Preferred-Username` and `-Groups`.
- **Service-to-service calls** carry a Keycloak access token addressed to the one receiving
  service, with the calling service as `azp` (since 0.9.0; before that an HS256 delegation
  JWT signed with a shared secret).

> **Trust model** (since 0.8.0). `ForwardedIdentityGuard` verifies the access token against
> the realm's keys (`iss`, `aud`, `exp`, RS256, `typ=Bearer`) and takes the identity from its
> claims. The `X-Auth-Request-*` headers are no longer trusted: a request whose
> `X-Auth-Request-User` names someone else than the token is refused, and the roles come from
> the token's `realm_access.roles`, never from `X-Auth-Request-Groups`.

## Setup

```ts
import { AuthzModule } from "@nexusofconstructs/authz";

@Module({
  imports: [AuthzModule.forRoot({ serviceName: "nexus-todos" })],
})
export class AppModule {}
```

The module is global: guards and `ServiceTokenClient` are available in every module.

| Option           | Default                                              | Notes                                                                   |
| ---------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| `serviceName`    | required                                             | Its Keycloak client ID: `azp` of the tokens it gets, `aud` it accepts   |
| `callsServices`  | `false`                                              | `true` when it calls other services; then the client secret is required |
| `clientSecret`   | `OIDC_CLIENT_SECRET`                                 | From nexus-infra `make keycloak-services`; only for `callsServices`     |
| `tokenUrl`       | `OIDC_TOKEN_URL`, else `OIDC_JWKS_URL` with `/token` | In-network token endpoint; only for `callsServices`                     |
| `allowedCallers` | `ALLOWED_CALLERS` (comma-separated)                  | `azp` values accepted on internal routes. **Empty denies every caller** |

Token verification (user requests and internal routes) reads the environment only:

| Variable        | Example                                                                         | Notes                                     |
| --------------- | ------------------------------------------------------------------------------- | ----------------------------------------- |
| `OIDC_ISSUER`   | `https://auth.<domain>/realms/nexus` (dev `http://localhost:8180/realms/nexus`) | The `iss` the tokens carry                |
| `OIDC_JWKS_URL` | `http://keycloak:8080/realms/nexus/protocol/openid-connect/certs`               | In-network; keys are cached and refreshed |
| `OIDC_AUDIENCE` | `nexus-api` (default)                                                           | The `aud` the tokens must carry           |

The configuration is validated when the app boots. An invalid one throws
`AuthzConfigError`, which lists every problem, instead of failing on the first request.

## Guarding routes

```ts
import {
  AdminGuard, CurrentIdentity, DelegatedIdentityGuard, DelegatedRequest, DelegatedUserId,
  ForwardedIdentityGuard, Identity, ServiceTokenGuard,
} from "@nexusofconstructs/authz";

@Get("me")
@UseGuards(ForwardedIdentityGuard)        // 401 without a valid access token
me(@CurrentIdentity() identity: Identity) {}

@Delete("users/:id")
@UseGuards(AdminGuard)                    // 401 without identity, 403 without ROLE_ADMIN
remove() {}

@Post("internal/notifications")
@UseGuards(ServiceTokenGuard)             // 401 on a bad token, 403 on a caller not allowed
notify(@Req() req: DelegatedRequest) {}   // req.delegation.caller is the verified caller (azp)

@Get("shares/granted")
@UseGuards(DelegatedIdentityGuard)        // the browser's token, or one an allowed service
granted(@CurrentIdentity() identity: Identity) {} // exchanged for the user (no roles then)

@Get("internal/shares/granted")
@UseGuards(ServiceTokenGuard)
granted(@DelegatedUserId() userId: string) {} // the user of an exchanged token; 401 otherwise
```

`Identity` is `{ userId, email, username, roles }`, with the token's `ROLE_*` realm roles.
Helpers: `hasRole`, `isAdmin`, `parseRolesHeader`.

## Tests (`@nexusofconstructs/authz/testing`)

`createTestOidc()` is a local issuer with its own key pair, so tests verify real tokens:

```ts
const oidc = await createTestOidc();
const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(OIDC_CONFIG)
  .useValue(oidc.config)
  .compile();
const headers = await oidc.headers({ userId: USER, roles: ["ROLE_USER"] });
await request(app.getHttpServer()).get("/todos").set(headers).expect(200);
```

## Calling another service

```ts
constructor(private readonly tokens: ServiceTokenClient) {}

// The service's own authority (OAuth client credentials), cached per target.
// Also for telling another service a fact about this service's own resource:
// the user id then goes in the body, e.g. { resourceId, ownerUserId }.
await fetch(`${NOTIFICATIONS_URL}/internal/notifications`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(await this.tokens.authHeader("nexus-notifications")),
  },
  body: JSON.stringify(payload),
});

// The signed-in user's authority (delegation): the user's access token from
// X-Auth-Request-Access-Token, exchanged (RFC 8693) for one addressed to the target.
headers: await this.tokens.authHeaderFor("nexus-sharing", userAccessToken),
```

Keycloak only issues a token for a target the caller is allowed to call, and only
exchanges a user's token for services listed as exchangers. Both lists live in nexus-infra
`keycloak/scripts/services-realm.sh` (`make keycloak-services`).

## Token contract (internal routes)

|                 |                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| Algorithm       | RS256, signed by the realm (`OIDC_JWKS_URL`)                                                             |
| Required        | `iss` = `OIDC_ISSUER`, exactly one `aud` = the receiver's `serviceName`, `exp`, `sub`, `typ=Bearer`      |
| Caller          | `azp`, which must be in `ALLOWED_CALLERS`                                                                |
| User            | The caller's own token has `client_id` = `azp` and names no user; an exchanged token's `sub` is the user |
| Ignored         | Every other claim, including roles: a service token never grants a role                                  |
| Lifetime        | Keycloak's access-token lifespan (5 min); renewed a minute before it expires                             |
| Clock tolerance | 30 s                                                                                                     |

`createTestOidc().serviceToken(caller, audience, { userId? })` issues both kinds in tests.

## MCP tools (`@nexusofconstructs/authz/mcp`)

Routes opt in as tools for AI clients (nexus-mcp reads them from the service's
`/openapi.json`). Needs `@nestjs/swagger`, so it has its own entry point.

```ts
import { ApiParam } from "@nestjs/swagger";
import { McpTool } from "@nexusofconstructs/authz/mcp";

@Get(":id")
@ApiParam({ name: "id", format: "uuid" })
@McpTool({ name: "get", description: "One of your todos, with its labels" })
get(@CurrentIdentity() identity: Identity, @Param("id") id: string) { … }
```

- `name` becomes `<service>.<name>` in nexus-mcp; `description` is what the model sees.
- GET tools run with `nexus:read`. Any other method needs its own `scope` (`<service>:<action>`); `sensitive: true` asks the user before each call.
- Only routes on the caller's own data: never `/admin`, `/internal`, `AdminGuard` or `ServiceTokenGuard`. Every path parameter needs a `format`, `pattern` or `enum`.

Enforce it in the service's tests, so CI fails on a mistake:

```ts
import {
  checkMcpToolGuards,
  checkMcpToolsInDocument,
} from "@nexusofconstructs/authz/mcp";

expect(
  checkMcpToolsInDocument(SwaggerModule.createDocument(app, config)),
).toEqual([]);
expect(checkMcpToolGuards([TodosController, LabelsController])).toEqual([]);
```

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Part of
[Nexus of Constructs](https://nexusofconstructs.de)
([source](https://github.com/JanikGeist/nexus-packages)); provided as is,
without support.
