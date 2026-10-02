# @fixora/auth-client

Client-side session handling built on the platform authentication abstraction.

## Status

Skeleton created by FIX-REPO-003. This package proves structure and build mechanics only: it
compiles, typechecks and lints, and its public entry point is intentionally empty. FIX-PLAT-004
delivered the server-side authentication abstraction (`@fixora/platform-auth`, server-only) and,
by approved decision, kept this package a skeleton: no browser authentication behaviour exists.
Its substantive API, governed by the Client & Experience Architecture Standard sections 5 and 6,
has no owning requirement yet; one is assigned through requirements governance. Do not add
contracts here ahead of that assignment.

## Boundaries

- Browser-safe by default: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals. Switch to `node.json` only if the owning requirement makes this a server-only package.
- Consumed only through its public entry point (`@fixora/auth-client`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
