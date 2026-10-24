# contracts/events

Canonical event contracts (FIX-EVT-001; Canonical Event Architecture & Catalog sections 3 to 5,
24 and 25; founder decision D3). Checked by `pnpm events:validate` and, on the real tree, by
`pnpm test:contract` in every pull request; the loader and validator are
`@fixora/platform-events` (`platform/events`).

## Two registry levels

| Level                    | File                                             | Holds                                                                                                                                                         |
| ------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Documentation catalog | `docs/05-platform/canonical-event-registry.yaml` | Every canonical identity: `constant`, `event_type`, `owner`, `version`, `classification`. Domain manifests are checked against it (`pnpm workspace:validate`) |
| 2. Contracts registry    | `contracts/events/registry.yaml` (this folder)   | Only REGISTERED events: all eight Catalog 24 fields, a payload schema, canonical examples and tests                                                           |

Status is derived, never stored. An identity listed in the contracts registry is **REGISTERED**.
A cataloged identity that is not is **PENDING**: it is owned and named, but it is not validated as
a business contract and an event of that type fails validation (`EVENT_TYPE_PENDING`), so it is
not publishable. Every registered identity must equal a catalog entry (the subset rule); the
reverse is not required. Today: 161 cataloged, 1 registered (`CONSENT_GRANTED` v1), 160 pending.

## Files

| Path                                      | Contract                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `envelope.v1.schema.json`                 | Envelope v1, the one wire format: fourteen required keys, flat `actor_type` / `actor_id`, closed top level |
| `registry.schema.json`                    | Shape of `registry.yaml`                                                                                   |
| `registry.yaml`                           | The contracts registry (level 2)                                                                           |
| `<owner>/<fact>.v<version>.schema.json`   | Payload schema of one registered `(event_type, version)`                                                   |
| `<owner>/<fact>.v<version>.examples.json` | Its canonical examples: `{ "examples": [{ "name", "description", "event" }] }`, full envelopes             |

All schemas are JSON Schema 2020-12 (`$schema` `https://json-schema.org/draft/2020-12/schema`),
compiled once in strict mode by Ajv 8.20.0 (founder decision D4). Payload schemas have
`$id` `urn:fixora:events:<event_type>:v<version>`, `"type": "object"` and
`"additionalProperties": false`; references are same-document only (`#...`): no remote or
cross-file `$ref`, nothing is fetched. Formats: `uuid` and `date-time` (RFC 3339, offset
required) only. Symbolic links below this folder are refused.

## Envelope rules

- `event_type` is `fixora.<owner directory with - replaced by _>.<constant in lower case>`, as in
  the catalog (D3 / D-3); for example `fixora.service_execution.work_completed`.
- `market_id` is a UUID for a market-scoped event and `null` only when the event genuinely has no
  market context.
- `correlation_id` is always a UUID; `causation_id` is a UUID or `null` (direct cause unknown).
  Both keys are always present.
- `metadata` is exactly `{ "producer": <owner directory>, "schema": "<event_type>.v<version>" }`.
- Timestamps are RFC 3339 `date-time` with an offset; UTC is not mandated.
- An unknown version is never interpreted as another version (`EVENT_VERSION_UNSUPPORTED`).

## Registering an event (PENDING to REGISTERED)

The owning domain's requirement does this, with its own sources:

1. Write `<owner>/<fact>.v1.schema.json` with only source-supported fields.
2. Write `<owner>/<fact>.v1.examples.json` with at least one full envelope; illustrative values
   must say they approve no vocabulary.
3. Add the entry to `registry.yaml` with `event_type`, `constant`, `owner`, `version`,
   `schema_path`, `description`, `pii_classification` (Data Architecture 9: `PUBLIC`,
   `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED`) and `retention_class`.
4. Add producer tests that validate emitted events with `@fixora/platform-events`
   (Catalog 25); fixture trees are available from `@fixora/platform-events/testing`.
5. Run `pnpm events:validate` and `pnpm test:contract`.

A schema or examples file that no registry entry claims fails (`EVT_SCHEMA_UNREGISTERED`). A new
identity is added to the documentation catalog and the Catalog section 11 table first. Additive
optional payload fields may stay at the same version; removing or retyping a field needs a new
version (Catalog 5 and 26).

## Placeholders

- `retention_class` is `unresolved:FD-14` in every entry while founder decision FD-14 (retention)
  is open; the registry schema accepts no other value.
- No `actor_type`, `consent_type` or `scope` vocabulary is defined yet (open items O-1, O-4).
