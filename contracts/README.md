# contracts/

Machine-readable contracts: `api/` (OpenAPI), `events/` (canonical event JSON Schemas),
`schemas/` (shared schemas) and `generated/` (reproducible generated clients and types that are
never edited by hand). See Repository & Workspace Specification sections 2 and 10.

`events/` is populated by **FIX-EVT-001** (canonical event registry and schema validation): the
machine-readable registry, the envelope schema, and one payload schema with examples per registered
event, validated by `@fixora/platform-events` (`pnpm events:validate`, `pnpm test:contract`). `api/`
arrives with **FIX-API-002** (OpenAPI pipeline). Nothing in this directory is created by FIX-REPO-001.
