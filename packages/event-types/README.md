# @fixora/event-types

TypeScript types for canonical event envelopes and registered events.

## Status

Created by FIX-REPO-003; populated by FIX-EVT-001 (canonical event registry and schema validation):
`EventEnvelope` (the fourteen-field envelope, version 1), `EventMetadata`, `EventRegistrationStatus`,
`EVENT_ENVELOPE_VERSION` and the first registered payload type, `ConsentGrantedPayloadV1`. The
machine-readable contract is `contracts/events/envelope.v1.schema.json`; `@fixora/platform-events`
validates a value against it and returns an `EventEnvelope`. Types describe the wire shape only and
never make a value trustworthy by themselves. A domain adds its registered payload types here as it
registers events.

FIX-ID-001 added `ActorType`, the closed actor vocabulary of ADR-0012 R2 (`user`, `system`,
`anonymous`), and typed the envelope's `actor_type` with it. The checks of `actor_id` against R3 to
R5 and the system-actor registry (`contracts/schemas/system-actors.json`) live in
`@fixora/platform-events`.

## Boundaries

- Browser-safe by default: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals. Switch to `node.json` only if the owning requirement makes this a server-only package.
- Consumed only through its public entry point (`@fixora/event-types`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
