# nexus-packages

Shared TypeScript packages for the NexusOfConstructs NestJS services, published
privately to GitHub Packages under the `@janikgeist` scope.

| Package | What it holds |
|---|---|
| [`@janikgeist/nexus-authz`](packages/authz) | Forwarded-identity, admin and delegation-JWT guards, `@CurrentIdentity()`, delegation token signing |
| [`@janikgeist/nexus-messaging`](packages/messaging) | RabbitMQ publisher, transactional outbox and idempotent consumers |
| [`@janikgeist/nexus-http`](packages/http) | RFC 9457 Problem Details errors: exception filter, validation factory, Swagger schema |
| [`@janikgeist/nexus-config`](packages/config) | Shared ESLint (flat config), Prettier and tsconfig presets |

## Using a package in a service

1. Add an `.npmrc` next to the service's `package.json`. It routes only the
   `@janikgeist` scope to GitHub; everything else still comes from npmjs.com:

   ```
   @janikgeist:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
   ```

2. Install with an **exact** version: `npm install --save-exact @janikgeist/nexus-authz@0.1.0`.

3. Installs need a token in `NODE_AUTH_TOKEN`, even for reading:
   - **Service CI:** the repo's own `GITHUB_TOKEN` with `permissions: packages: read`.
     The service repo must be granted read access in the package's settings
     (*Package settings → Manage Actions access*).
   - **Local machine / VPS:** a classic personal access token with only the
     `read:packages` scope. Fine-grained tokens don't work with GitHub Packages.
     Docker builds receive it as a BuildKit secret so it never lands in an image layer.

## Development

```bash
npm install
npm run typecheck && npm run lint:check && npm run format:check && npm test
npm run build && npm run pack:check   # what CI runs before a release
```

Packages live in `packages/<name>` as npm workspaces. Shared tooling (TypeScript,
ESLint, Prettier, Jest) is installed at the root; this repo lints with
`@janikgeist/nexus-config` from source.

A **new package** has no read access for any repo: grant it once per consuming
repo in the package settings on GitHub (*Manage Actions access*), or their CI's
`npm ci` fails with `403 read_package`.

## Releasing

See [docs/branching-and-prs.md](docs/branching-and-prs.md). In short: bump the
`version` of each changed package in its `package.json` as part of the PR, merge,
then push a `v*` tag. CI publishes every package whose version isn't in the
registry yet; unchanged packages are skipped.
