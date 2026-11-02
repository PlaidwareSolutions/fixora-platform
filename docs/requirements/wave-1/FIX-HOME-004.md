# FIX-HOME-004 - Home Intelligence: canonical events and consumers

**Status:** READY  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 12 of 21  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** Customer & Identity, as the first consumer of `PROPERTY_CREATED` (FIX-ID-004), not changed here  
**Client applications:** none  
**Dependencies:** FIX-HOME-002, FIX-HOME-006, FIX-EVT-001, FIX-EVT-002  
**Required reading:** Canonical Event Catalog sections 3 to 10 and 24 to 26 (`docs/05-platform/canonical-event-catalog.md`), `contracts/events/README.md`, Home Intelligence Domain Specification sections 9 and 10, Architecture Constitution sections 6 and 22, FD-14 (statement 8 and the "Event registry `retention_class`" row), ADR-0011 (rules T3 and E1) and ADR-0012 (actor types), proposed in PR #147, FIX-EVT-001 and FIX-EVT-002 records, FIX-HOME-002 and FIX-HOME-006 records

## Business Objective

Publish Home Intelligence's material state changes as registered canonical events. Each event is written through the transactional outbox in the same transaction as the change, so that other domains can react without reading `home`. The first and most important is `PROPERTY_CREATED`: through it, Customer & Identity grants the creator access to the new property (ADR-0011, "Property creation and ownership").

## User / Actor

No end-user actor. The producers are the FIX-HOME-002 command handlers; FIX-HOME-006 publishes no event and only supplies the property's `market_id`. Each event's envelope names the acting `user` (internal id) per ADR-0012.

## Preconditions

- FIX-HOME-002 and FIX-HOME-006 are merged, so that the envelope's `market_id` is available.
- FIX-EVT-001 (registry, schema validation, `pnpm events:validate`) and FIX-EVT-002 (`createOutbox`, `append` in the caller's transaction) are on `main`.

## Trigger

FIX-HOME-004 reaches sequence position 12 and its dependencies are DONE on `main`.

## Primary Flow

1. Read the required sources.
2. Write `docs/implementation/FIX-HOME-004-plan.md` with the decision list.
3. For each event in scope:
   - write `contracts/events/home-intelligence/<fact>.v1.schema.json` and `<fact>.v1.examples.json`;
   - change its `registry.json` entry to `registered`;
   - add its payload type to `@fixora/event-types` (`contracts/events/README.md`, "Registering an event").
4. Append each event with `outbox.append` in `request.transaction`, in the same transaction as the state change and the audit row.
5. Build each envelope:
   - `aggregate_type` and `aggregate_id` of the property;
   - `actor_type` `user` and the internal actor id;
   - `market_id` from the property's market reference, or null;
   - the request's `correlation_id`;
   - `causation_id` null for a request-originated event.
6. Add producer contract tests that validate every emitted event against the registry, and outbox atomicity tests.
7. Run every root check and write the completion report.

## Alternative Flows

- **An idempotent replay:** the replay returns the committed result and appends nothing (FIX-API-003). There is never a second event for one effect.
- **A command that changes nothing** (for example a supersession rejected by FIX-HOME-003): no event.
- **No consumer registered yet:** the dispatcher (FIX-EVT-003) still delivers to `core-jobs`; unconsumed delivery is not a failure of this requirement.

## Failure Flows

- The state change fails after the append: the transaction rolls back and no outbox row remains.
- The append fails: the command fails and no state change commits.
- A payload fails its schema: the producer test fails in CI. At runtime the event layer refuses the event (fail closed), and the command fails rather than commit an invalid event.

## Owned / Referenced Entities

- **Owned:** the event contracts of Home Intelligence (registry entries owned by `home-intelligence`).
- **Referenced:** `platform.outbox_events` (written only through `@fixora/platform-outbox`); the household id and internal user ids in payloads.

## State Transitions

None new. Events record transitions made by FIX-HOME-003's operations through FIX-HOME-002's commands.

## Business Rules / Invariants

1. These events are registered in Wave 1, because a Wave 1 command produces them:

   | Event | Produced by |
   | --- | --- |
   | `PROPERTY_CREATED` v1 | `CreateProperty` |
   | `PROPERTY_UPDATED` v1 | `UpdatePropertyAddress`, the activation operation if adopted, `ArchiveProperty` |
   | `PROPERTY_SYSTEM_ADDED` v1 | `AddPropertySystem` |
   | `EQUIPMENT_ADDED` v1 | `AddEquipment` |
   | `EQUIPMENT_IDENTIFIED` v1 | `IdentifyEquipment` |
   | `PROPERTY_FACT_DISPUTED` v1 | `DisputePropertyFact` |
   | `PROPERTY_FACT_SUPERSEDED` v1 | `SupersedePropertyFact` |

   The plan fixes the exact mapping.
2. These events stay `pending`, because no Wave 1 command produces them: `PROPERTY_FACT_INFERRED`, `PROPERTY_FACT_CONFIRMED`, `WARRANTY_RECORDED`, `WARRANTY_EXPIRING`, `MAINTENANCE_DUE`, `MAINTENANCE_COMPLETED`, `PROPERTY_DOCUMENT_ATTACHED`.
3. Payloads are facts, not rows (Canonical Event Catalog section 10). They carry identifiers, statuses, provenance source type and versions. They never carry an address line, serial number, fact value, name, e-mail or phone.
4. `PROPERTY_CREATED` carries at least the property id, the household id and the creating actor's internal id (ADR-0011, "Property creation and ownership"). FIX-ID-004's consumer reads these fields to grant access.
5. `PROPERTY_UPDATED` names what changed (address, status), not the new address.
6. `EQUIPMENT_IDENTIFIED` names the identifier types, not their values.
7. One effect produces one event, in the same transaction as the state change and the audit row (Constitution section 6.5).
8. No new event type is added. Archiving uses `PROPERTY_UPDATED`. A distinct archive event would be a catalog change, not made here.

## Policy Decisions

None.

## Authorization

- **Actor:** not applicable. Events are written by authorized commands.
- **Permission:** none.
- **Resource relationship:** not applicable.
- **Negative cases:** a command refused by authorization appends no event (tested in FIX-HOME-005).

## API Contracts

No HTTP change.

## Events Published

- **Event:** the seven events listed under Business Rules / Invariants.
- **Version:** 1.
- **Payload:** identifiers and business facts only. `<owner>/<fact>.v1.schema.json` is JSON Schema 2020-12, strict.
- **Outbox required:** yes, for every event. Each is appended in the command's transaction.

Event registry metadata:

- The Canonical Event Catalog (section 24) asks for `pii_classification` and `retention_class` per event and leaves them to the owning domain. `contracts/events/registry.schema.json` does not yet have these fields.
- FD-14 statement 8 unblocked `retention_class`: delivered outbox rows are kept 30 days.
- This is the first Wave 1 requirement to register events. It therefore adds both fields to the registry contract and the mirror check, records them for its own events, and leaves the field definitions for FIX-ID-004 and FIX-RISK-004 to reuse.
- This is a shared contract owned by this requirement (execution sequence, "Controlled Parallelism and Stop Rules").

## Events Consumed

None in Wave 1. The events Home Intelligence Domain Specification section 10 lists (`WORK_COMPLETED`, `TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED`, `SERVICE_OUTCOME_RECORDED`, `DIAGNOSTIC_RESULT_READY`) are produced in later waves. The worker's consumer runner arrives with FIX-ID-004 (sequence 13), after this requirement.

Home Intelligence's consumers of `CONSENT_WITHDRAWN` and the Identity account-deletion event (waitlist entries and the household reference, FD-14 statement 2) are FIX-HOME-005's, because they need the consumer runner of FIX-ID-004. `USER_CLOSED` deletes nothing (ADR-0011, "Account closure").

## Background Jobs

None added. The existing outbox dispatcher (FIX-EVT-003) delivers the events to `core-jobs`.

## Data Changes

- **Owner schema:** none in `home`. The registry and event contracts live in `contracts/events/`.
- **Tables:** none. Outbox rows go to `platform.outbox_events`.
- **Migration:** none.
- **Indexes:** none.
- **Backfill:** none. Properties created before this requirement have no `PROPERTY_CREATED`. Only Development and Staging test data exist then, and the plan states whether any must be repaired.
- **Retention/classification:** delivered outbox rows are kept 30 days (FD-14 statement 8). They expire through the FIX-DATA-007 retention registry once that data class is registered there; FIX-DATA-007 registers HTTP idempotency keys first. Each event records its `pii_classification` and `retention_class`.

## R2 Objects

None.

## Redis Usage

None directly. BullMQ delivery is the dispatcher's and is non-authoritative.

- **Queue/cache/lock only:** delivery only, through the existing dispatcher.
- **TTL:** not applicable.
- **Authoritative?** No.

## Idempotency

An idempotent replay appends nothing. Every event has a unique `event_id`, so that consumers can deduplicate under at-least-once delivery (Constitution section 6). Consumers are idempotent through `consumeOnce`; the first is FIX-ID-004's.

## Concurrency

Events carry the aggregate version where workflow correctness may need per-aggregate ordering (Constitution section 6.10). Nothing depends on global ordering.

## Audit Requirements

Unchanged from FIX-HOME-002. The audit row and the outbox row share the transaction and the correlation id.

## Observability

- **Logs:** the request log records that events were appended (count and types), never the payload.
- **Metrics:** outbox backlog and lag are already exposed by FIX-EVT-003. No new metric is required.
- **Trace/correlation:** one `correlation_id` across the request log, the audit row and the outbox row (integration test). FIX-VS-001 extends this across the worker.
- **Business health:** outbox lag for `home-intelligence` events.

## Security / Privacy

- Payloads are minimised.
- Classification is recorded per event.
- Examples use conspicuous fixture identifiers.
- No secret, document or media appears in an event.

## Offline Behavior

None.

## Realtime Behavior

None. Status streams are not mounted.

## Ops Fallback

Dispatch failures are recorded in `platform.job_failures` and visible through FIX-EVT-003's backlog and failure readers. There is no direct edit of outbox rows.

## Feature Flags

None.

## Acceptance Criteria

- [ ] AC-01: The seven events are `registered` with schemas and examples; `pnpm events:validate` and `pnpm test:contract` pass; the registry mirror check passes.
- [ ] AC-02: Each command in scope appends exactly one event of the mapped type in its transaction. The envelope has the property aggregate, `actor_type` `user`, the internal actor id, the property's `market_id` (or null) and the request's `correlation_id` (one integration test per command).
- [ ] AC-03: When the state change fails after the append, no outbox row remains. When the append fails, no state change commits (integration tests).
- [ ] AC-04: An idempotent replay appends no second event (integration test).
- [ ] AC-05: Every emitted event validates against the envelope, the registry and its payload schema (producer contract test).
- [ ] AC-06: No payload contains an address line, serial number, fact value, name, e-mail or phone (a test over the schemas and the examples).
- [ ] AC-07: The registry contract has `pii_classification` and `retention_class`, recorded for every registered Home Intelligence event, and the field definitions are documented in `contracts/events/README.md`.
- [ ] AC-08: The request log, the audit row and the outbox row of one `CreateProperty` share one correlation id (integration test).
- [ ] AC-09: The non-produced events remain `pending`, and the manifest's `publishes` list is unchanged.

## Unit Tests

- Envelope building for each command, including a null `market_id`.
- Payload mapping and redaction.

## Integration Tests

Against PostgreSQL through the API pipeline:

- one event per command
- atomic rollback
- replay with no second event
- correlation across log, audit and outbox

## Contract Tests

- Schemas and examples.
- Producer validation of every emitted event.
- The registry mirror.

## E2E Tests

None. FIX-VS-001 runs the event through the worker.

## Failure Tests

- Append failure.
- State failure after append.
- An invalid payload refused.
- An idempotent replay.

## Out of Scope

- Consumers. The worker consumer runner belongs to FIX-ID-004.
- The `PROPERTY_CREATED` consumer that grants access (FIX-ID-004).
- New event types.
- Second versions of any event.
- Events for geography or the waitlist.
- Changes to the dispatcher.

## Open Decisions

| Register ID | Item | Blocks |
| --- | --- | --- |
| FD-14 F-1 | Counsel review of statements 2 and 6 | Nothing before beta |

Engineering decisions for the plan:

- The exact mapping of commands to events, including activation.
- Payload fields.
- The vocabulary of `pii_classification` and `retention_class` values, which follows the FD-14 consequences table and invents no duration.
- Whether any pre-existing test property needs a repair.


## Definition of Done

- [ ] Acceptance criteria pass, each mapped to a test or recorded evidence in the PR body.
- [ ] Applicable lint, format, typecheck, architecture, unit, integration, contract, event-validation and build checks pass at the final commit.
- [ ] Event contracts, registry, event types, README and implementation record are current.
- [ ] Outbox atomicity and correlation are tested.
- [ ] No hidden architecture, founder, legal or commercial decision was introduced; open decisions carry their register IDs.
- [ ] Independent review recorded at tier HIGH (personal-data classification in event contracts); progress report row updated on the branch; reconciliation and smoke check follow the merge.
