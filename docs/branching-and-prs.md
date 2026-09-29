# Branching, PRs and releases

This repo follows the same flow as every NexusOfConstructs service.

```
Notion ticket  →  feature/<ID> | fix/<ID>  →  PR to main (CI runs)  →  tag v1.2.3  →  publish
```

## Branches and PRs
- Branch off an up-to-date `main`, named after the Notion ticket: `feature/<ID>`, or `fix/<ID>` for bugs.
- Never push directly to `main`; always open a PR. Merge only when CI is green.
- The PR body starts with `**Notion ticket:** [TKT-<ID>: <title>](<url>)`. Never write `#<ID>`
  for a Notion ticket: GitHub links that to this repo's own issue or PR.

## Versions
- Every package is versioned on its own (semver) in `packages/<name>/package.json`.
  Bump it in the PR that changes the package: patch for fixes, minor for additions,
  major for breaking changes to exports or behaviour.
- A published version is immutable. A broken release is fixed by publishing the
  next patch, not by republishing.
- The delegation token format is pinned by `packages/authz/test/contract.spec.ts`.
  If that test has to change, nexus-user and every service need a coordinated release.

## Releasing
1. Merge the PR with the version bumps.
2. Tag `main` with the next repo version and push it: `git tag v1.2.3 && git push origin v1.2.3`.
3. CI runs the checks, then publishes each package whose version isn't in the registry yet.
4. Bump the exact version in each consuming service, in that service's own ticket branch.
