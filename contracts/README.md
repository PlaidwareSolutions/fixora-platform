# contracts/

Machine-readable contracts: `api/` (OpenAPI), `events/` (canonical event JSON Schemas),
`schemas/` (shared schemas) and `generated/` (reproducible generated clients and types that are
never edited by hand). See Repository & Workspace Specification sections 2 and 10.

`events/` is populated by **FIX-EVT-001** (canonical event registry and schema validation): the
machine-readable registry, the envelope schema, and one payload schema with examples per registered
event, validated by `@fixora/platform-events` (`pnpm events:validate`, `pnpm test:contract`). `api/`
holds the OpenAPI contract (**FIX-API-002**), validated by `@fixora/platform-api-contract`
(`pnpm contracts:validate`, `pnpm test:contract`), and `generated/api/` its reproducible artefacts
(`pnpm contracts:generate`, never edited by hand). Nothing in this directory is created by FIX-REPO-001.
