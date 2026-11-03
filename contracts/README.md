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

`schemas/` holds `system-actors.json`, the system-actor registry of ADR-0012, created by
**FIX-ID-001** with its schema `system-actors.schema.json`. It lists every `actor_id` that a
`system` or `anonymous` audit row, event or outbox row may carry: `key`, `actor_id`, `kind` (`job`,
`consumer`, `webhook`, `automation` or `anonymous`), `owner`, `since` (the registry version that
added the entry) and a description. It holds exactly one `anonymous` entry. Entries are
append-only (R7): a requirement that adds a system actor appends its entry, raises `version` and
adds the same entry to the `SYSTEM_ACTORS` mirror in `@fixora/platform-events`. The contract suite of
that package (`system-actors.contract.test.ts`, under `pnpm test` and `pnpm test:contract`) checks
the shape, unique keys and ids, the single `anonymous` entry and the mirror.
`scripts/contracts/system-actors-history.test.mjs` (under `pnpm test`, outside the Turbo cache)
refuses an entry removed or changed against `origin/main`.

`schemas/` also holds, since **FIX-RISK-002** (ADR-0010 PE-17 and PE-25), the code policy
definition snapshot `policy-definitions.json` (`{ version: 1, entries }`, each entry `{ name,
owner, parameters, reasons, modules: [{ path, sha256 }] }`, empty in Wave 1) and the directory
`policy-context/`, one `<policy-name>.schema.json` per declared policy (none in Wave 1). The
architecture rule `ARCH_POLICY_DEFINITION_SNAPSHOT` (`pnpm test:architecture`) requires the snapshot
to equal the definitions under `domains/*/src/policies/` and each schema file to equal its
definition's exported `contextSchema`; the Trust & Risk contract test
`policy-context-schemas.contract.test.ts` (under `pnpm test` and `pnpm test:contract`) checks each
schema's PE-25 shape; `scripts/contracts/policy-definitions-history.test.mjs` (under `pnpm test`,
outside the Turbo cache) refuses an entry changed or removed against `origin/main`, so a
definition is frozen from its first merge.
