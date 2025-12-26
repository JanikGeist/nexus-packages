# Branching and PR Rules (Nexus)

## Branches
- `main`: release-ready, protected (no direct pushes, no force-push).
- `develop`: integration branch, protected (no direct pushes, no force-push).
- Features: `feat/<scope>`; hotfixes: `hotfix/<issue>`; chores/docs: `chore/<scope>` or `docs/<scope>`.

## Pull Requests
- Always open a PR from a feature/hotfix branch into `develop` (or `main` for hotfixes).
- Require squash merges; rebase over `develop` before opening/merging.
- Status checks must be green (lint/tests/build) and branch up to date with target.
- At least one reviewer approval; resolve comments before merge.
- No force-push to protected branches; no direct commits to `main`/`develop`.

## Commit Hygiene
- Prefer small, focused commits; meaningful messages.
- Keep secrets out of commits; use `.env.example` for placeholders.

## Release Flow
- When `develop` is stable, fast-forward or merge to `main`, tag `vX.Y.Z`, publish notes.
