# @fixora/event-types

TypeScript types for canonical event envelopes and registered events.

## Status

Created by FIX-REPO-003; the public API is defined by FIX-EVT-001 (canonical event registry and
schema validation):

| Export          | Meaning                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------- |
| `EventEnvelope` | Envelope v1: fourteen always-present keys, flat `actor_type` / `actor_id`, generic `payload`  |
| `EventMetadata` | The closed `metadata` object: `producer` (owning domain directory) and `schema` (`<type>.vN`) |

The normative contract is `contracts/events/envelope.v1.schema.json`; these types mirror it, and a
test in `@fixora/platform-events` keeps their keys equal to the schema's. Types do not validate:
producers validate events with `@fixora/platform-events` (server-only). No per-event payload types
are generated here.

## Boundaries

- Browser-safe and type-only: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals.
- Consumed only through its public entry point (`@fixora/event-types`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
