# nexus-packages

Shared TypeScript packages for the NestJS services of
[Nexus of Constructs](https://nexusofconstructs.de), published to npm under the
`@nexusofconstructs` scope, with provenance. The platform's infrastructure and the list of
services are described in [nexus-infra](https://github.com/JanikGeist/nexus-infra).

| Package                                              | What it holds                                                                                                                          |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [`@nexusofconstructs/authz`](packages/authz)         | Forwarded-identity, admin and service-token guards, `@CurrentIdentity()`, Keycloak service tokens (client credentials, token exchange) |
| [`@nexusofconstructs/messaging`](packages/messaging) | RabbitMQ publisher, transactional outbox and idempotent consumers                                                                      |
| [`@nexusofconstructs/http`](packages/http)           | RFC 9457 Problem Details errors: exception filter, validation factory, Swagger schema                                                  |
| [`@nexusofconstructs/config`](packages/config)       | Shared ESLint (flat config), Prettier and tsconfig presets                                                                             |
| [`@nexusofconstructs/testing`](packages/testing)      | Integration test harness: real MySQL and RabbitMQ in Testcontainers, a migrated database and an isolated vhost per test file           |

## Shared CI workflows

Every repo's CI is built from the reusable workflows in [`.github/workflows`](.github/workflows):

| Workflow           | Used by                            | Does                                                                                                                         |
| ------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `node-service.yml` | NestJS services                    | typecheck, lint, format, tests; `npm audit` (high+); with `integration: true` also `npm run test:integration` in its own job |
| `symfony.yml`      | nexus-user                         | PHPUnit; `composer audit` (high+)                                                                                            |
| `frontend.yml`     | nexus-frontend                     | lint, typecheck, build; `npm audit` (high+) with an allowlist                                                                |
| `infra-lint.yml`   | nexus-infra, nexus-workspace       | shellcheck, yamllint (a repo's `.yamllint.yml` wins), actionlint                                                             |
| `secret-scan.yml`  | every repo                         | gitleaks over the commits of a pull request                                                                                  |
| `deploy.yml`       | every deployed repo, on a `v*` tag | SSH deploy with a pinned host key; `$REF` is the validated tag                                                               |

A service's `ci-cd.yml` calls them by **commit SHA** (Dependabot keeps the pins current):

```yaml
permissions: {}
jobs:
  ci:
    uses: JanikGeist/nexus-packages/.github/workflows/node-service.yml@<sha> # v0.11.0
    permissions: { contents: read, packages: read }
  secret-scan:
    uses: JanikGeist/nexus-packages/.github/workflows/secret-scan.yml@<sha> # v0.11.0
    permissions: { contents: read }
  deploy:
    needs: ci
    if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')
    uses: JanikGeist/nexus-packages/.github/workflows/deploy.yml@<sha> # v0.11.0
    permissions: { packages: read }
    with:
      commands: |
        docker compose -f docker-compose.yml build --no-cache
        docker compose -f docker-compose.yml up -d --force-recreate
      health-command: docker exec nexus-todos wget -qO/dev/null http://localhost:3000/health
    secrets: inherit
```

- Deploys need the repo secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_DEPLOY_PATH` and `VPS_HOST_KEY`
  (the VPS's SSH host public key, `ssh-ed25519 AAAA…`). Deploys of one repo run one at a time; pull request runs
  are never queued behind them.
- The dependency audit is report-only (a warning) until the current advisories are cleared; `audit-blocking: true`
  makes it fail the run.
- `frontend.yml` accepts advisories that have no fix yet through `.audit-allowlist.json` in the calling repo
  (input `audit-allowlist`). Each entry names one advisory, why it's accepted and until when; after that date
  it blocks again. Entries that no longer apply are reported as a warning:

  ```json
  {
    "advisories": [
      {
        "id": "GHSA-vfj7-8cjw-p6xm",
        "package": "braces",
        "reason": "build tooling only, no fix released",
        "until": "2027-01-12"
      }
    ]
  }
  ```

- This repo is public, so any repo can call these workflows; pin them to a release's
  full commit SHA with the tag as a comment (`node-service.yml@<sha> # v1.0.0`).

## Using a package in a service

Install with an **exact** version, no token or `.npmrc` needed:

```bash
npm install --save-exact @nexusofconstructs/authz@1.0.0
```

## Development

```bash
npm install
npm run typecheck && npm run lint:check && npm run format:check && npm test
npm run build && npm run pack:check   # what CI runs before a release
```

Packages live in `packages/<name>` as npm workspaces. Shared tooling (TypeScript,
ESLint, Prettier, Jest) is installed at the root; this repo lints with
`@nexusofconstructs/config` from source.

## Releasing

See [docs/branching-and-prs.md](docs/branching-and-prs.md). In short: bump the
`version` of each changed package in its `package.json` as part of the PR, merge,
then push a `v*` tag. CI publishes every package whose version isn't in the
registry yet; unchanged packages are skipped. Publishing goes through npm trusted
publishing (OIDC from this repo's `ci-cd.yml`, no token). A **new package** is
published once with the `NPM_TOKEN` secret, because npm can only attach a trusted
publisher to a package that exists; add it on npmjs.com afterwards (_Settings →
Trusted publishing_: GitHub Actions, `JanikGeist/nexus-packages`, workflow
`ci-cd.yml`).

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE); every package ships
both files. Provided as is, without support. Contributions are not accepted
([CONTRIBUTING.md](CONTRIBUTING.md)); security issues go through
[SECURITY.md](SECURITY.md).
