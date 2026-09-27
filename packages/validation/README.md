# @fixora/validation

Shared schema and input validation primitives for clients and the API.

## Status

Skeleton created by FIX-REPO-003. This package proves structure and build mechanics only: it
compiles, typechecks and lints, and its public entry point is intentionally empty.

Substantive implementation is **deferred**. As of 2026-09-27 no requirement in the Master
Requirements Catalog or the Wave 0 execution sequence explicitly owns `@fixora/validation`. The
requirements named "validation" own other concerns: FIX-PLAT-001 (typed configuration and
environment validation), FIX-DATA-002 (migration validation), FIX-EVT-001 (canonical event schema
validation) and FIX-API-002 (OpenAPI validation). The Client & Experience Architecture Standard
section 21 asks clients to "use shared validation schemas where possible" but assigns no owner.
This is a documented governance gap: the owning requirement must be assigned through the
requirements process before any contract is added here. Do not add contracts ahead of that.

## Boundaries

- Browser-safe by default: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals. Switch to `node.json` only if the owning requirement makes this a server-only package.
- Consumed only through its public entry point (`@fixora/validation`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
