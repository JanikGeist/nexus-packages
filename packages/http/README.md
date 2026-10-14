# @nexusofconstructs/http

Error responses for the NexusOfConstructs NestJS services: every error is an
[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) Problem Details object with
`Content-Type: application/problem+json`, as the Engineering Guidelines (2.4) require.

```json
{
  "type": "about:blank",
  "title": "Not Found",
  "status": 404,
  "detail": "Recipe not found",
  "instance": "/api/meals/recipes/5f0c…"
}
```

## Setup

Register the runtime defaults, the filter and the validation factory once, in `configureApp()`:

```ts
import { ValidationPipe } from "@nestjs/common";
import {
  applyRuntimeDefaults,
  ProblemDetailsFilter,
  problemValidationExceptionFactory,
} from "@nexusofconstructs/http";

export function configureApp(app: NestExpressApplication): void {
  applyRuntimeDefaults(app);
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: problemValidationExceptionFactory,
    }),
  );
}
```

`applyRuntimeDefaults(app)` (0.2.0) enables Nest's shutdown hooks, so SIGTERM from
`docker stop` closes the server, SSE streams, AMQP channels and Prisma before Docker's
10 s SIGKILL, and drops the `X-Powered-By: Express` header.

## What the filter does

| Thrown                                                                | Response                                                                                                                          |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `NotFoundException("Recipe not found")` and other Nest 4xx exceptions | That status, the message as `detail` (the status phrase if there is none)                                                         |
| `ProblemException`                                                    | Its `type`, `title`, `detail` and extension members, as given                                                                     |
| A validation failure (with the factory above)                         | 400, `errors: [{ field, message }]` with paths like `lines[2].amount`; `detail` is the single message or `"3 fields are invalid"` |
| A body over the parser limit / invalid JSON                           | 413 / 400                                                                                                                         |
| Prisma `P2025` (record not found) / `P2002` (unique violation)        | 404 / 409                                                                                                                         |
| Anything else, and every 5xx                                          | 5xx with a generic `detail`; the real error is logged once with its stack                                                         |

`instance` is the request path, prefixed with `X-Forwarded-Prefix` (set by
Traefik's strip-prefix middleware) so it matches the URL the client called.
Non-HTTP contexts are rethrown untouched, and a response whose headers were
already sent (SSE, downloads) is just ended.

## Specific problem types

When the frontend has to react to one problem in particular, give it its own type
and list it in the service README:

```ts
import { ProblemException, problemType } from "@nexusofconstructs/http";

throw new ProblemException({
  status: 409,
  type: problemType("ingredient-in-use"), // https://nexusofconstructs.de/problems/ingredient-in-use
  title: "Ingredient in use",
  detail: "Remove it from 3 recipes first",
  extensions: { recipeCount: 3 },
});
```

## UUID route parameters

```ts
import { UuidParam } from "@nexusofconstructs/http";

@Get(":id")
get(@UuidParam("id") id: string) {}
```

A parameter that isn't a UUID (8-4-4-4-12 hex, any version) is a 404: no
resource can have it. Express 5 (NestJS 11) takes no inline route patterns such
as `:id([0-9a-f]{8}-…)`, which used to give that 404 by not matching. With plain
`:id` routes the first registered match wins, so register literal paths
(`/labels`, `/health`) before a root `/:id`.

## OpenAPI

`@nexusofconstructs/http/swagger` exports `ProblemDetailsDto` and
`ValidationProblemDto` for `@ApiNotFoundResponse({ type: ProblemDetailsDto })` etc.
It needs `@nestjs/swagger`; the main entry point doesn't.

`setupOpenApi(app, document)` (0.2.0) serves the document at `/openapi.json`, which
nexus-mcp and the mcp-gate read, and the Swagger UI at `/docs` only when
`NODE_ENV` isn't `production`:

```ts
import { setupOpenApi } from "@nexusofconstructs/http/swagger";

setupOpenApi(app, SwaggerModule.createDocument(app, swaggerConfig));
```

## SSRF-safe fetch

`@nexusofconstructs/http/safe-fetch` (0.4.0) requests URLs a user supplied (link
previews, push endpoints, webhooks) without letting them reach anything but the
public internet (OWASP API7:2023). It has no Nest dependency.

```ts
import { safeFetch, BlockedUrlError } from "@nexusofconstructs/http/safe-fetch";

const res = await safeFetch(url, {
  maxBytes: 512 * 1024,
  timeoutMs: 5000,
  deadlineMs: 10000,
  onOversize: "truncate",
  headers: { "user-agent": "nexus-vacations" },
});
if (!res.ok) …; // any status is returned; refusals and transport failures throw
```

- Every hop is checked (http/https only, no credentials, ports 80/443 unless
  `allowedPorts`, `httpsOnly`), and redirects are followed by hand for GET/HEAD
  only, at most 3.
- The host is resolved **once** per connection and every address must be public
  unicast (`isPublicAddress`: no RFC 1918, loopback, link-local/metadata, CGNAT,
  IPv6 outside `2000::/3`, embedded IPv4 decoded). The socket dials exactly the
  checked address while Host, SNI and certificate check keep the name, so DNS
  rebinding has no second lookup to use.
- The body is capped while reading, after gzip/deflate/br decoding; one deadline
  bounds the whole call.
- `BlockedUrlError`: refused, never dialled. `UpstreamError`: unreachable, no
  DNS answer (may be temporary), too large, too many redirects.

`createSafeAgent("https:")` is the same address check as an `http.Agent`, for
clients that take an agent (e.g. `web-push`'s `sendNotification(…, { agent })`);
it checks IP literals too, but doesn't follow redirects or cap sizes.
`assertFetchable(url)` runs the checks without a request, e.g. before a URL is
stored. Tests pass `resolve` (a fake resolver) and `isAllowedAddress`.

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Part of
[Nexus of Constructs](https://nexusofconstructs.de)
([source](https://github.com/JanikGeist/nexus-packages)); provided as is,
without support.
