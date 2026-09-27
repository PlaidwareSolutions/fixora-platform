# @fixora/ui

Shared UI components for the five Fixora web clients.

## Status

Skeleton created by FIX-REPO-003. This package proves structure and build mechanics only: it
compiles, typechecks and lints, and its public entry point is intentionally empty. Its
substantive API is owned by the client application requirements (FIX-HO-_, FIX-TECH-_, FIX-OPSW-_, FIX-CON-_, FIX-MGMT-*), first consumed by the FIX-REPO-002 app skeletons. Component APIs follow the Client & Experience Architecture Standard section 24. Do not add contracts here ahead of that requirement.

## Boundaries

- Browser-safe by default: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals. Switch to `node.json` only if the owning requirement makes this a server-only package.
- Consumed only through its public entry point (`@fixora/ui`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
