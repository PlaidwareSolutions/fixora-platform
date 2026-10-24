# @fixora/platform-events

Canonical event registry and schema validation (FIX-EVT-001). Server-only (Node.js preset).

```text
pnpm events:validate                              # root: check catalog, registry, schemas, examples
pnpm test:contract                                # root: the real-tree contract test (AC-01, CI)
pnpm --filter @fixora/platform-events test        # unit tests on fixture trees and the real envelope
```

## What it does

The contracts live as data in `contracts/events` (see `contracts/events/README.md`). This package:

1. reads **level 1**, the documentation catalog `docs/05-platform/canonical-event-registry.yaml`
   (all 161 canonical identities), and checks it: exact keys, constant grammar, an owner that is a
   domain directory with a `manifest.yaml`, integer version, `business_fact`, the owner-derived
   `event_type` (founder decision D3 / D-3; nothing is renamed), unique identities;
2. reads **level 2**, `contracts/events/registry.yaml`, validates it against
   `registry.schema.json` and checks that every registered identity equals a catalog entry (the
   subset rule) and that its `schema_path` is derived from owner, constant and version;
3. compiles envelope v1, the registry schema and every registered payload schema once, after
   pre-compilation safety checks, and rejects any contract file no registry entry claims;
4. validates every canonical example as a full envelope of its own event;
5. returns frozen `EventContracts`, or throws one `EventContractsError` with every finding.

| Export                                  | Meaning                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `loadEventContracts(paths)`             | Load and check both levels; `eventContractPaths(root)` gives the standard locations               |
| `createEventValidator(contracts)`       | `validateEvent(candidate)`: pure, synchronous, never throws; value-free issues                    |
| `assertValidEvent(validator, event)`    | The validated event, or `AppError` `EVENT_CONTRACT_VIOLATION` (INTERNAL, not retryable)           |
| `EventContracts.summary` / `statusOf`   | Cataloged, registered and pending counts; the derived REGISTERED / PENDING / UNREGISTERED         |
| `EVENT_ISSUE_CODES`                     | `validateEvent` result codes, in evaluation order                                                 |
| `EVENT_CONTRACT_FINDING_CODES`          | `loadEventContracts` / `events:validate` finding codes                                            |
| `deriveEventType`, `EVENT_TYPE_PATTERN` | The naming rule `fixora.<owner with - replaced by _>.<constant in lower case>`                    |
| `./testing`                             | `createFixtureEventContracts`: in-memory fixture trees over the real envelope, for producer tests |

`validateEvent` order: `EVENT_ENVELOPE_INVALID` (envelope v1, or not JSON data), then
`EVENT_TYPE_UNREGISTERED` (not cataloged) or `EVENT_TYPE_PENDING` (cataloged, no payload
contract), then `EVENT_VERSION_UNSUPPORTED` (never read as another version), then
`EVENT_METADATA_MISMATCH` and `EVENT_PAYLOAD_INVALID` together. Each issue is
`{ code, path, keyword }` with a JSON pointer; no value from the event ever appears in an issue,
an error or a CLI finding. The candidate is copied as plain JSON data without invoking getters, so
proxies, accessors, cycles and `__proto__` keys cannot change what is validated; the returned
event is a frozen deep copy.

Finding codes: `EVT_INPUT_UNREADABLE` (CLI exit 2), `EVT_CATALOG_INVALID`, `EVT_REGISTRY_INVALID`,
`EVT_REGISTRY_NOT_IN_CATALOG`, `EVT_SCHEMA_INVALID`, `EVT_SCHEMA_UNREGISTERED`,
`EVT_EXAMPLE_INVALID` (CLI exit 1). The architecture suite maps them to
`ARCH_EVENT_CONTRACTS_INVALID`.

## Dependency: Ajv 8.20.0 (founder decision D4)

| Item           | Record                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package        | `ajv` 8.20.0, MIT; pinned exactly in the pnpm catalog (`ajv: 8.20.0`); lockfile integrity `sha512-Thbli+OlOj+iMPYFBVBfJ3OmCAnaSyNn4M1vz9T6Gka5Jt9ba/HIR56joy65tY6kx/FCF5VXNB819Y7/GUrBGA==` |
| Owner / reason | FIX-EVT-001; the JSON Schema 2020-12 evaluator for the reviewed contracts in `contracts/events`                                                                                             |
| Authorization  | founder decision D4 (2026-10-23), for this package only; no other workspace package declares or imports it                                                                                  |
| Transitive     | `fast-deep-equal` 3.1.3 (MIT, already in the lockfile), `fast-uri` 3.1.9 (BSD-3-Clause), `json-schema-traverse` 1.0.0 (MIT), `require-from-string` 2.0.2 (MIT); no install scripts          |
| Use            | only `src/schema.ts` imports it (`ajv/dist/2020.js`, class `Ajv2020`)                                                                                                                       |
| Tests          | `src/schema.test.ts` (configuration and safeguards), `src/index.test.ts` (dependency set and pin)                                                                                           |

Configuration (one factory, `createSchemaEvaluator`): `strict: true`, `allowUnionTypes: true` (the
two nullable envelope fields), `allErrors: true`, `validateSchema: true`, `validateFormats: true`,
`$data: false`, `addUsedSchema: false`, no `loadSchema`; exactly two formats, `uuid` and
`date-time`, implemented in code (no `ajv-formats`). Safeguards: schemas come only from reviewed
files under the given roots; a symbolic link (the catalog, a root contract file or anything below
the contracts root) is refused before it is opened; a `$ref` (or `$dynamicRef`) that is not a
same-document pointer, any `$async`, and any `$id` other than the expected `urn:fixora:events:...`
root identifier are rejected before Ajv sees the schema, and an asynchronous validator is never
compiled, sealed or run; the Ajv instance and compiled validators are private to the frozen
contracts (no `addSchema`, `addFormat`, `addKeyword` or `compile` is exposed); Ajv `params`,
`data` and `message` are discarded; YAML diagnostics carry the line and rule, never input content.

## Boundaries

- Imports `@fixora/event-types`, `@fixora/platform-errors`, `@fixora/shared-types` and `ajv` only:
  no domain, database, auth, policy, config, observability or vendor SDK. No logging.
- No outbox, dispatcher, consumer inbox, table, migration, endpoint, environment variable or job
  (FIX-EVT-002 to FIX-EVT-004). The outbox (`@fixora/platform-outbox`, FIX-EVT-002) validates
  every append at runtime with an injected `EventValidator` and fails closed. How the
  `fixora-api` and `fixora-worker` processes locate the contract files at runtime is for their
  bootstraps (FIX-API-001 and the worker bootstrap owner) and deployment packaging (FIX-EVT-002
  finding OB-7).
- Correlation: the envelope requires UUID `correlation_id` and UUID-or-null `causation_id`.
  `@fixora/platform-observability` generates UUIDs but accepts wider supplied inbound identifiers;
  how those are treated is FIX-API-001's (hand-off H-1). This package does not import it.
- No payload schema exists for the 160 PENDING identities; registering one is the owning domain's
  work (`contracts/events/README.md`).
