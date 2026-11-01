# @fixora/api-client

Typed API client generated from and validated against the OpenAPI contract.

## Status

Skeleton created by FIX-REPO-003. This package proves structure and build mechanics only: it
compiles, typechecks and lints, and its public entry point is intentionally empty. Its
substantive API is generated from `contracts/api/openapi.yaml`, the contract FIX-API-002 established
with its validation gate and its generated artefacts under `contracts/generated/api`, and follows the
Client & Experience Architecture Standard section 7. FIX-API-002 deliberately generated no client
code: choosing the client generator belongs with the first client requirement that consumes the
API, and no Wave 0 requirement owns it yet, a gap recorded in the FIX-API-002 implementation record
for the owner to assign. Do not hand-write contracts here.

## Boundaries

- Browser-safe by default: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals. Switch to `node.json` only if the owning requirement makes this a server-only package.
- Consumed only through its public entry point (`@fixora/api-client`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
