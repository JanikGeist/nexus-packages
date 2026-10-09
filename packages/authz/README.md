# @janikgeist/nexus-authz

Request authentication for the NexusOfConstructs NestJS services:

- **User requests** arrive through Traefik `forwardAuth` → oauth2-proxy, which sets
  `X-Auth-Request-User` (Keycloak sub), `-Email`, `-Preferred-Username` and `-Groups`.
- **Service-to-service calls** carry an HS256 delegation JWT signed with the shared
  `INTERNAL_JWT_SECRET`.

> **Trust model.** `ForwardedIdentityGuard` trusts the `X-Auth-Request-*` headers as-is.
> That is only safe behind a proxy that strips client-supplied copies of them on
> every route, including public ones.

## Setup

```ts
import { AuthzModule } from "@janikgeist/nexus-authz";

@Module({
  imports: [AuthzModule.forRoot({ serviceName: "nexus-todos" })],
})
export class AppModule {}
```

The module is global: guards and `DelegationTokenService` are available in every module.

| Option | Default | Notes |
|---|---|---|
| `serviceName` | required | Sent as the `caller` claim in tokens this service signs |
| `secret` | `INTERNAL_JWT_SECRET` | At least 32 bytes, not a `change-me…` placeholder |
| `issuer` | `INTERNAL_JWT_ISSUER` | Required; must match across all services and nexus-user |
| `allowedCallers` | `ALLOWED_CALLERS` (comma-separated) | **Empty denies every caller** |

The configuration is validated when the app boots. An invalid one throws
`AuthzConfigError`, which lists every problem, instead of failing on the first request.

## Guarding routes

```ts
import {
  AdminGuard, CurrentIdentity, DelegatedRequest, DelegationGuard,
  ForwardedIdentityGuard, Identity,
} from "@janikgeist/nexus-authz";

@Get("me")
@UseGuards(ForwardedIdentityGuard)        // 401 without identity headers
me(@CurrentIdentity() identity: Identity) {}

@Delete("users/:id")
@UseGuards(AdminGuard)                    // 401 without identity, 403 without ROLE_ADMIN
remove() {}

@Post("internal/notifications")
@UseGuards(DelegationGuard)               // 401 on a bad token, 403 on a caller not allowed
notify(@Req() req: DelegatedRequest) {}   // req.delegation.caller is the verified caller

@Post("internal/rooms")
@UseGuards(DelegationGuard)
open(@DelegatedUserId() userId: string) {} // the token's `sub`; 401 when it names no user
```

`Identity` is `{ userId, email, username, roles }`, with roles like `ROLE_ADMIN`
(the oauth2-proxy `role:` prefix is stripped). Helpers: `hasRole`, `isAdmin`, `parseRolesHeader`.

## Calling another service

```ts
constructor(private readonly tokens: DelegationTokenService) {}

await fetch(`${NOTIFICATIONS_URL}/internal/notifications`, {
  method: "POST",
  // The token is only valid at the named service. Pass `userId` when the call is
  // made on behalf of a user; the receiver reads it from `sub`, not the body.
  headers: {
    "content-type": "application/json",
    ...this.tokens.authHeader("nexus-notifications"),
  },
  body: JSON.stringify(payload),
});
```

## Token contract

| | |
|---|---|
| Algorithm | HS256 only (`alg: none` and others are rejected) |
| Claims | `caller` (service name), `iss`, `aud` (receiving service's name), `iat`, `exp`; `sub` (user id) on calls made on behalf of a user |
| Required | `iss`, `aud` = the receiver's `serviceName`, `iat` and `exp` at most 60 s apart, `caller` in `ALLOWED_CALLERS` |
| Ignored | Every other claim, including `roles`: a delegation token never grants a role |
| Lifetime | 60 s |
| Clock tolerance | 30 s when verifying, matching nexus-user's `DelegationJwtAuthenticator` |

The format is pinned by `test/contract.spec.ts`; changing it needs a coordinated
release of every service and nexus-user.

## MCP tools (`@janikgeist/nexus-authz/mcp`)

Routes opt in as tools for AI clients (nexus-mcp reads them from the service's
`/openapi.json`). Needs `@nestjs/swagger`, so it has its own entry point.

```ts
import { ApiParam } from "@nestjs/swagger";
import { McpTool } from "@janikgeist/nexus-authz/mcp";

@Get(":id")
@ApiParam({ name: "id", format: "uuid" })
@McpTool({ name: "get", description: "One of your todos, with its labels" })
get(@CurrentIdentity() identity: Identity, @Param("id") id: string) { … }
```

- `name` becomes `<service>.<name>` in nexus-mcp; `description` is what the model sees.
- GET tools run with `nexus:read`. Any other method needs its own `scope` (`<service>:<action>`); `sensitive: true` asks the user before each call.
- Only routes on the caller's own data: never `/admin`, `/internal`, `AdminGuard` or `DelegationGuard`. Every path parameter needs a `format`, `pattern` or `enum`.

Enforce it in the service's tests, so CI fails on a mistake:

```ts
import { checkMcpToolGuards, checkMcpToolsInDocument } from "@janikgeist/nexus-authz/mcp";

expect(checkMcpToolsInDocument(SwaggerModule.createDocument(app, config))).toEqual([]);
expect(checkMcpToolGuards([TodosController, LabelsController])).toEqual([]);
```
