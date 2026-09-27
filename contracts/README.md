# contracts/

Machine-readable contracts: `api/` (OpenAPI), `events/` (canonical event JSON Schemas),
`schemas/` (shared schemas) and `generated/` (reproducible generated clients and types that are
never edited by hand). See Repository & Workspace Specification sections 2 and 10.

Populated by **FIX-API-002** (OpenAPI pipeline) and **FIX-EVT-001** (canonical event registry
and schema validation). Nothing in this directory is created by FIX-REPO-001.
