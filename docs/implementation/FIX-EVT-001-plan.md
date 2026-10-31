# FIX-EVT-001 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-EVT-001.md` (Canonical event registry and schema validation; Wave 0, sequence 19 of 41, P0; owner `events`; dependency FIX-REPO-003, DONE).
**Branch and PR:** `req/FIX-EVT-001-event-contracts`, from `main` `d9ebd34d93439584272db7b828ae967da7777d4a` (after the FIX-PLAT-008 reconciliation, PR #66).
**History:** an earlier implementation (PR #56; 69 files, about 6,000 lines; founder decisions D3 and D4 of 2026-10-23 including an Ajv dependency) was removed by the intentional rollback of 2026-10-31 and is reference material only. This plan is written afresh in a bounded scope. Where it re-proposes a choice the founder made then, the table says so and asks again, because those decisions live only in rolled-back documents.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Canonical events are versioned business contracts, not log messages (Architecture Constitution section 6; Canonical Event Architecture & Catalog). The repository already holds the identities of 161 events in `docs/05-platform/canonical-event-registry.yaml` (constant, type, owner, version, classification); the catalog's envelope (section 3), naming (section 4), versioning (section 5), correlation (section 9) and payload (section 10) rules in prose; thirteen domain manifests whose `publishes` and `consumes` lists the workspace validator checks against that registry; and two empty entry points reserved for this requirement, `@fixora/event-types` and every domain's `./events` contract. Missing: the machine-readable envelope schema, a home for per-event payload schemas and canonical examples, a validator that checks an event against them, and the root command and contract test that run that validation in CI (AC-01: "registered event/envelope examples validate in CI").

Sources read: Constitution sections 6, 10, 23, 30, 31; Catalog sections 2 to 11 and 12; Day-4 architecture section 13.1 (envelope field names, flat `actor_type` and `actor_id`); Initial Deployment Specification section 14 (envelope example with a nested `actor`); Repository and Workspace Specification sections 2, 6, 10 and 14; `contracts/README.md`; `domains/README.md` (the registry repointing note); `platform/README.md`; `scripts/validate-workspace.mjs` (`EVENT_REGISTRY_PATH`, `REPO_DOMAIN_EVENT_REGISTRY`); the rolled-back record for its findings.

### 1.2 Decisions for the owner

| ID | Decision | Recommendation | Previously decided? |
| --- | --- | --- | --- |
| D1 | Where the code lives | New Node-only package `platform/events` (`@fixora/platform-events`): loads the contracts from disk, validates events, exposes a CLI; browser-safe types (`EventEnvelope`, `EventMetadata`, `EventType`) in the existing `@fixora/event-types` | same placement as the rolled-back plan |
| D2 | JSON Schema evaluator | **Ajv 8, pinned exactly in the catalog, strict mode, `uuid` and `date-time` formats registered explicitly, no dynamic or remote schema loading.** Alternative: a hand-written validator for the envelope and the first payload, no JSON Schema and no new dependency (smaller now; every later payload rule becomes code, and `contracts/events` stops being machine-readable for other tools). A new external runtime dependency needs the owner's approval under the single-version catalog policy | founder approved Ajv 8.20.0 on 2026-10-23 (rolled-back record D4); re-approval requested |
| D3 | Registry model | **One machine-readable registry, `contracts/events/registry.json`, listing all 161 identities with a `status` of `pending` or `registered`; a registered entry names its payload schema and examples.** The documentation registry (`docs/05-platform/canonical-event-registry.yaml`) stays the human-maintained catalog of identities and the input of the domain-manifest check; a root tooling test asserts the two agree, so drift fails closed. No YAML parser enters the platform package (a platform package may not import from `scripts/`, and porting the reader was 250 lines of the rolled-back version). Alternative: repoint the validator to the JSON registry and retire the YAML (one source, but a governance-document change) | two-level model approved as D3 (2026-10-23); the JSON mirror with an equality test is new |
| D4 | Naming | `fixora.<domain_segment>.<fact>`: segment = owning domain directory with `-` as `_`; fact = the constant in lower case; derived from the existing 161 identifiers, which all satisfy it; nothing is renamed | founder D3; re-proposed |
| D5 | Envelope v1 | Fourteen required top-level fields, no others: `event_id` (uuid), `event_type`, `event_version` (integer, 1 or more), `aggregate_type`, `aggregate_id` (uuid), `occurred_at`, `recorded_at` (RFC 3339 with offset), `actor_type`, `actor_id` (uuid), `market_id` (uuid or null), `correlation_id` (uuid), `causation_id` (uuid or null), `payload` (object), `metadata` with exactly `producer` (owning domain directory) and `schema` (`<event_type>.v<event_version>`). Flat actor fields follow Day-4 section 13.1, the highest-ranked source that names them; the validator checks that `metadata.producer` equals the registry owner and `metadata.schema` matches the type and version | founder D3 (D-4, D-5); re-proposed |
| D6 | First registered event | `CONSENT_GRANTED` v1 (customer-identity): payload `user_id` (uuid), `household_id` (uuid or null), `consent_type`, `scope`, `status`, `policy_or_terms_version` (optional), `effective_at` (RFC 3339), per Catalog section 12; two canonical examples. One real contract proves the mechanism end to end; every other event stays `pending` until its owning domain registers it | same as the rolled-back plan |
| D7 | Documentation reconciliation | Correct the two lower-ranked envelope examples (Catalog section 3, Initial Deployment Specification section 14) to the flat actor fields of Day-4 13.1, and the two catalog `event_type` examples that contradict the registry's segments, each with a one-line note; nothing else in the specifications changes | narrower than the rolled-back plan's six edits |

Decisions D1, D4, D5, D6 are engineering choices restated for the record; D2, D3 and D7 need the owner's explicit answer (D2 adds a dependency; D3 and D7 touch governance documents).

### 1.3 Scope

**In:** `platform/events` (loader, registry and envelope checks, validator, `EVENT_CONTRACT_VIOLATION` error, CLI, `./testing` fixtures); `contracts/events/` (README, `registry.json`, `registry.schema.json`, `envelope.v1.schema.json`, `customer-identity/consent_granted.v1.schema.json` and `.examples.json`); `@fixora/event-types` public types; root `events:validate` and `turbo.json` task; a `test:contract` suite in `platform/events` that validates every registered example against the envelope and its payload schema (AC-01) and asserts the JSON and YAML registries agree; the two documentation corrections of D7; README rows; this record; requirement status in the implementation commit.

**Out:** outbox, dispatcher, publishing, consumer dedupe (FIX-EVT-002 to 004); wiring into any process; payload schemas for the other 160 events; changes to identities or domain manifests; the `scripts/validate-workspace.mjs` registry input (unchanged under the recommended D3).

### 1.4 Design

```ts
// @fixora/platform-events (Node.js preset)
loadEventContracts({ repositoryRoot }): EventContracts         // reads registry.json, envelope and every registered schema and example once;
                                                               // throws EventContractsError listing every finding (EVT_*): a broken tree is never partly usable
validateEvent(contracts, candidate: unknown): EventValidationResult
  // pure, never throws; { ok: true, event } (frozen copy typed EventEnvelope) or { ok: false, issues }
  // issue order: EVENT_ENVELOPE_INVALID -> EVENT_TYPE_UNREGISTERED | EVENT_TYPE_PENDING -> EVENT_VERSION_UNSUPPORTED
  //              -> EVENT_METADATA_MISMATCH -> EVENT_PAYLOAD_INVALID; each issue carries a JSON pointer, never the value
assertValidEvent(contracts, candidate): EventEnvelope           // throws AppError EVENT_CONTRACT_VIOLATION (INTERNAL, 500, not retryable, owner FIX-EVT-001)
// CLI: node dist/cli.js validate [--root <dir>]  -> root `pnpm events:validate`; exit 0 clean, 1 findings, 2 unreadable
// ./testing: createFixtureEventContracts(...) for producer tests of later requirements
```

A `pending` type is distinguished from an unknown one so a producer learns "register the contract" rather than "typo". An unsupported version is never read as another version. Issues and findings carry codes and paths only, never payload values (Catalog section 10; secrets never enter contracts or logs).

### 1.5 Tests

Envelope: every field's positives and negatives, nullability of `market_id` and `causation_id`, an extra field and a nested `actor` refused, formats enforced. Naming grammar over all 161 identities (derived from the registry, no hard-coded counts). Registry rules: unknown owner, duplicate type, non-integer version, registered entry without schema or examples, example not matching its schema. Validator: issue order, pending versus unregistered, version, metadata cross-checks, payload, non-disclosure of values, hostile input (proxy, `__proto__`). CLI exit codes. Contract suite over the real `contracts/events` tree, plus the JSON-to-YAML registry equality test in `scripts/` (AC-01, AC-03: a mutated example and a drifted registry both fail).

### 1.6 Architecture gate

No table, endpoint, job or runtime wiring; no vendor; no secret; the platform package imports no domain; `@fixora/event-types` stays browser-safe; `platform/events` is Node-only (file reads). No Constitution section 31 trigger: the event-delivery model is untouched (outbox and dispatcher are later requirements). D2's dependency is a library, not an infrastructure technology; it still needs the owner's approval under the catalog policy.

### 1.7 Size and risks

Target under about 2,000 lines including schemas and tests (one third of the rolled-back version). Risks: a schema evaluator in strict mode rejecting a format the catalog uses (handled by registering `uuid` and `date-time` explicitly and testing both); registry drift between JSON and YAML (equality test); the temptation to register more events now (out of scope by D6; each domain registers its own).

## 2. Phase 2 implementation record

Appended after the owner records D2, D3 and D7 and the implementation is verified.
