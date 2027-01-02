# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- nexus-config needs at least typescript-eslint 8.79, eslint-config-prettier 10.2 and eslint-plugin-prettier 5.5.7; the development dependencies (NestJS 11.2.16, class-validator 0.15, test tools) are updated too

## [1.1.0] - 2027-01-02

### Fixed

- nexus-messaging 1.0.2: a message that keeps failing in a consumer without delayed retry is parked after 6 deliveries on RabbitMQ 4.3 and later too. Failed messages go back with `basic.reject`, because `basic.nack` no longer counts towards the delivery limit there. Update every consuming service before its broker

### Changed

- nexus-testing 1.1.0: the integration tests run on MySQL 8.4.13.1 and RabbitMQ 4.4
- nexus-testing 1.1.0 uses testcontainers 12 and needs Node 22.22 or newer
- The shared `symfony.yml` workflow uses setup-php 2.41.0

## [1.0.1] - 2026-12-05

### Changed

- First release published through npm trusted publishing (OIDC) without a registry token, which also validates the trusted publisher of every package. No code changes since 1.0.0

## [1.0.0] - 2026-12-05

### Added

- nexus-messaging 0.3.0: delayed retry per consumer (`retry: { delayMs }`): a failed message waits in a TTL retry queue `<queue>.retry` and is dead-lettered back, instead of being requeued at once; it is still parked after 6 deliveries

### Fixed

- nexus-messaging 0.3.1: the outbox and processed-message prunes also run once a minute after boot, not only from a 24 hour timer that a service deployed more often than daily never reached, so the tables shrink after a restart

### Changed

- **Breaking:** the packages are published to npmjs.com under the `@nexusofconstructs` scope, with provenance, all at 1.0.0: `@janikgeist/nexus-authz` is now `@nexusofconstructs/authz`, and likewise `http`, `messaging`, `config` and `testing`. Installing them needs no token or `.npmrc` any more
- Releases publish through npm trusted publishing (OIDC) instead of a registry token
- The shared `node-service.yml`, `frontend.yml` and `image.yml` workflows no longer pass a registry token to `npm ci`, `npm audit` or the image build and drop the `packages: read` permission
- nexus-messaging 0.3.1: the outbox relay backs off while idle (1 s doubling up to 30 s) and returns to 1 s after an enqueue or any pass that found work, so an idle service no longer queries its database every second
- Every job in the reusable workflows has a `timeout-minutes` (10 to 20 minutes), so a hung job stops instead of running for GitHub's six-hour default

### Security

- Updated cross-spawn (development tooling) to fix a critical advisory

## [0.20.0] - 2026-10-19

### Changed

- nexus-messaging 0.2.0, **Breaking:** every consumer handles a message in one database transaction that first records it as handled, passed to the handler as `tx`; a redelivered message is handled once. `IdempotencyStore` is now `once(messageId, consumer, work)`, and `prismaIdempotencyStore` / `prismaOutboxStore` take the Prisma client instead of a model delegate
- nexus-messaging 0.2.0: at most `concurrency` messages (default 2) are handled at a time per service, since each holds a database connection
- nexus-messaging 0.2.0: the outbox relay no longer stops at a message the broker refuses: it counts the attempt, moves on, retries with a growing delay after each attempt and parks the message after 5 attempts. A broker outage stops the pass without counting, so it parks nothing. **Breaking:** `outbox_messages` needs a nullable `last_attempt_at` column (see the README)
- nexus-messaging 0.2.0: the outbox relay locks the rows it publishes with `FOR UPDATE SKIP LOCKED`, so two instances never publish the same message

### Added

- nexus-messaging 0.2.0: commands are published `mandatory`; one that no queue is bound for, or that the broker nacks, fails with `PublishRejectedError`
- nexus-messaging 0.2.0: a consumer parks a message whose envelope `type` doesn't match the routing key it came by
- nexus-messaging 0.2.0: `afterCommit(fn)` on a received message, for work that must only happen once the handler's writes are committed

## [0.19.1] - 2026-10-19

### Fixed

- nexus-testing 0.1.1: test files running in parallel no longer fail on `user_already_exists` when they create the same broker user at once

## [0.19.0] - 2026-10-19

### Added

- nexus-testing 0.1.0: integration test harness for the services, with MySQL and RabbitMQ (the production images) in Testcontainers, a migrated database per test file, a migration drift check, `openApiOperations` for route-complete test matrices, and an isolated broker vhost per test file whose users have the production permissions
- `node-service.yml`: `integration` input, which runs `npm run test:integration` in its own job

## [0.18.0] - 2026-10-18

### Added

- `image.yml`: reusable job that builds a service image once in CI, pushes it to GHCR with an SPDX SBOM and SLSA provenance attached, and outputs its digest
- `deploy.yml`: `image` mode, which releases that digest through nexus-infra's `scripts/release.sh` (no build on the VPS, migration before the swap, smoke test, automatic rollback), and `action: rollback` for a manual rollback to the previous release

## [0.17.0] - 2026-10-14

### Added

- nexus-http 0.4.0: `@janikgeist/nexus-http/safe-fetch`, an SSRF-safe fetch that pins the checked IP address for the connection (DNS rebinding), re-checks redirects and caps size and time, plus `createSafeAgent` for clients that take an http agent
- Published under the Apache License 2.0, with NOTICE, SECURITY.md, CONTRIBUTING.md, a README and this changelog
- Each package ships LICENSE and NOTICE and declares `"license": "Apache-2.0"` from its next version

## [0.16.0] - 2026-10-12

### Changed

- Audit gate with an allowlist of accepted advisories

## [0.15.0] - 2026-10-11

### Changed

- NestJS 11 for the packages; nexus-http UuidParam

## [0.14.0] - 2026-10-11

### Added

- : Negative token tests for the identity guard
- Keycloak service tokens instead of the shared HMAC secret

## [0.13.0] - 2026-10-10

### Added

- Verify the Keycloak access token on user requests (0.8.0)

## [0.12.0] - 2026-10-10

### Added

- Runtime defaults and OpenAPI setup for every service (0.2.0)

## [0.11.0] - 2026-10-10

### Changed

- Shared workflows for every repo, pinned and least-privilege

## [0.10.0] - 2026-10-10

### Added

- Delegation tokens carry aud and sub, require exp (0.7.0)

## [0.9.0] - 2026-10-07

### Added

- Shared ESLint, Prettier and tsconfig preset

## [0.8.0] - 2026-10-06

### Added

- RFC 9457 Problem Details package

## [0.7.0] - 2026-10-06

### Added

- Consequence on a sensitive tool's preview (0.6.0)

## [0.6.0] - 2026-10-06

### Added

- List previews for batch MCP tools (0.5.0)

## [0.5.0] - 2026-10-05

### Added

- Preview for sensitive MCP tools (0.4.0)

## [0.4.0] - 2026-10-05

### Added

- Annotation hints on @McpTool (0.3.0)

## [0.3.0] - 2026-10-04

### Added

- Nexus-authz 0.2.0: @McpTool and MCP tool checks

## [0.2.1] - 2026-09-30

### Fixed

- Count deliveries the way RabbitMQ 4 does

## [0.2.0] - 2026-09-30

### Added

- Add @janikgeist/nexus-messaging package

## [0.1.0] - 2026-09-29

### Added

- Initial release
- Add @janikgeist/nexus-authz package

[Unreleased]: https://github.com/JanikGeist/nexus-packages/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/JanikGeist/nexus-packages/compare/v1.0.1...v1.1.0
[0.20.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.19.1...v0.20.0
[0.19.1]: https://github.com/JanikGeist/nexus-packages/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/JanikGeist/nexus-packages/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/JanikGeist/nexus-packages/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/JanikGeist/nexus-packages/releases/tag/v0.1.0
