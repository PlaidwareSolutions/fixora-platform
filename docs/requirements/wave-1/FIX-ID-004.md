# FIX-ID-004 - Customer & Identity: canonical events and consumers

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 13 of 21  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** Home Intelligence (publisher of `PROPERTY_CREATED`, FIX-HOME-004); Trust & Risk (the hold query asked before any deletion, FIX-RISK-002)  
**Client applications:** none directly; the Homeowner app sees the effect when the property access grant arrives (FIX-HO-002, FIX-VS-001)  
**Dependencies:** FIX-ID-002, FIX-HOME-004, FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004  
**Required reading:** Customer & Identity Domain Specification sections 9, 10 and 16 (`docs/04-domains/01-customer-identity.md`), Canonical Event Catalog sections 3, 12 and 24 (`docs/05-platform/canonical-event-catalog.md`), `contracts/events/README.md`, `platform/outbox/README.md`, `platform/idempotency/README.md`, `platform/queues/README.md`, `apps/worker/README.md` ("What is deliberately not here"), ADR-0011 (T3, E1, Wave 1 interactions), ADR-0012 (R2, R4, R14, system-actor registry), ADR-0011 "Account deletion" and OD-0011-2, FD-14 statements 2, 3 and 8, `docs/implementation/FIX-EVT-004-plan.md` (decision D4)

## Business Objective

Make every material Customer & Identity state change publish its canonical event through the transactional outbox, in the same transaction as the change. Run the domain's first consumer: when Home Intelligence publishes `PROPERTY_CREATED`, Customer & Identity grants the creating household access to that property, in its own transaction, exactly once (ADR-0011, "Property creation").

The worker has no consumer runner (`apps/worker/README.md`). Readiness proof PR #145 (merged at `5070b33`) delivered only a test-only queue harness on `@fixora/platform-queues/testing`. This requirement therefore builds the production consumer runner as a shared Wave 1 contract (execution sequence, "Controlled Parallelism").

It also builds the account-deletion path of ADR-0011 ("Account deletion"): `AccountDeletionWorkflow` and the Identity consumer that erases personal data. When deletion happens is open founder decision OD-0011-2, so the path deletes nothing in any environment until it is decided.

## User / Actor

- **Publishers:** the FIX-ID-002 commands, acting for their `user` or `system` actor.
- **Consumer:** a registered `system` actor, one registry entry per consumer (ADR-0012 R4, "System-actor registry"). It is never a principal and never passes through `authorize`.

## Preconditions

- FIX-ID-002 is DONE (the commands whose transactions gain the outbox append).
- FIX-HOME-004 is DONE: `PROPERTY_CREATED` v1 is registered with the household reference and actor in its payload (ADR-0011 consequences).
- FIX-EVT-001 (registry, validator), FIX-EVT-002 (`outbox.append`), FIX-EVT-003 (dispatcher, `platform.job_failures`) and FIX-EVT-004 (`consumeOnce`) are DONE.
- The system-actor registry exists (FIX-ID-001).
- FIX-RISK-002 is DONE: the Trust & Risk hold query is on its facade.
- FIX-DATA-007 is DONE: it owns the worker's in-process scheduler that runs `AccountDeletionWorkflow`, and the retention registry whose deferred consumer-marker class this requirement may activate.

## Trigger

The requirement reaches sequence position 13 and its dependencies are DONE on `main`.

## Primary Flow

**Publishing**

1. Register each event of specification section 9 that a Wave 1 command produces. Add its payload schema and examples under `contracts/events/customer-identity/` and set its registry status to `registered` (`contracts/events/registry.json`, mirrored in `canonical-event-registry.yaml`).
2. Payloads follow Canonical Event Catalog section 12: subject, user, household and resource references and effective time; for consent, `consent_type`, `scope`, `status`, `policy_or_terms_version` where applicable, and `effective_at`. Identifiers only, never names, e-mail addresses, phone numbers or provider subjects.
3. Add `outbox.append` to each FIX-ID-002 command transaction, after the state change and audit row and before commit. Producer `customer-identity`; correlation from the request context.
4. Record each event's `pii_classification` and `retention_class` in the registry. Outbox rows are kept 30 days after delivery (FD-14 statement 8; expiry by FIX-DATA-007).

**Consuming**

5. Build the consumer runner in the worker. A BullMQ worker inside `platform/queues` (BullMQ is imported nowhere else) routes each `event.dispatch` job to the consumers registered for its event type.
6. Each consumer runs under `consumeOnce(tx, { consumer, event }, handle)` (FIX-EVT-004) inside a unit of work continued with `continueCorrelation` (correlation from the event, causation = the consumed `event_id`).
7. The runner has its own attempts and back-off. A final failure writes `platform.job_failures` (FIX-EVT-003).
8. Register the consumer `customer-identity.property-created` (form `<domain>.<handler>`) with its system-actor registry entry.
9. The consumer reads the `PROPERTY_CREATED` payload through the registered schema (ADR-0011 E1), never through a Home Intelligence package. It calls `GrantPropertyAccess` as its system actor in one Customer & Identity transaction (ADR-0011 T1, T3), which appends `PROPERTY_ACCESS_GRANTED`.
10. Add the account-deletion path (ADR-0011, "Account deletion"). Register the Identity deletion event (name fixed in the plan). `AccountDeletionWorkflow` (specification section 16) publishes it after the OD-0011-2 delay, which is a governed placeholder (`unresolved('OD-0011-2')`); while it is unresolved the workflow publishes nothing and deletes nothing. Tests drive the workflow with a fixture delay.
11. Add the consumer `customer-identity.account-deleted` with its system-actor registry entry. For each subject it asks the Trust & Risk hold query through a declared port (ADR-0011 port graph). A failed query means "do not delete" and the job retries (S6); a held subject is retried later (hold mechanics: FD-14 F-6). Otherwise it calls the FIX-ID-001 erase operation in one `identity` transaction, which keeps the anonymous User id and every audit row (FD-14 statements 2 and 3).
12. Record the consumer metrics the observability package reserves for the runner: `events.consumer.lag`, `events.consumer.failures`, `events.consumer.duplicates` and `events.consumer.unknown_versions` (`platform/observability/README.md`; Canonical Event Catalog section 29).

## Alternative Flows

- **Duplicate delivery.** `consumeOnce` returns `duplicate`, and the handler does not run. The duplicate count is the metric.
- **The referenced household is closed or deleted.** The consumer never refuses a well-formed event: it writes the grant to the household named in the payload, and the grant is inert because the `Authorizer` gives no access through it (ADR-0011 option P-a; ADR-0012 R14, R18).
- **An event type with no consumer registered.** The runner completes the job with no effect and counts it. It never fails the dispatch of other consumers.

## Failure Flows

- `outbox.append` refuses an event (unregistered type, invalid payload, wrong producer): the whole command transaction rolls back, and the client gets the error, never a half-applied change.
- The consumer handler throws: the transaction rolls back, including the `consumeOnce` marker, and the job retries (at-least-once, FIX-EVT-004 D3). After the last attempt a `platform.job_failures` row records it.
- Redis is unavailable: the runner stops consuming and the worker's readiness reports it (FIX-OBS-001). No event is lost, because the outbox row stays undelivered or the job stays in the queue.
- An event with a `system` actor id not in the registry is refused by `outbox.append` (ADR-0012; FIX-ID-001).

## Owned / Referenced Entities

- Owned: the Customer & Identity events of specification section 9 and their contracts; the `customer-identity.property-created` consumer.
- Referenced: `PROPERTY_CREATED` v1 (Home Intelligence) through its registered schema; `platform.outbox_events`, `platform.idempotency_records` and `platform.job_failures` through their platform packages.

## State Transitions

None new. The consumer drives the FIX-ID-003 property-access transition (none to granted).

## Business Rules / Invariants

- Every material state change and its event commit together (Constitution section 6; specification section 9). The registered Wave 1 events are those the FIX-ID-002 commands produce:
  - `USER_REGISTERED`, `USER_VERIFIED`, `USER_SUSPENDED`, `USER_CLOSED`, and `USER_REINSTATED`, new with `ReinstateUser` (specification amendment of 2026-11-02, OD-ID-003-02);
  - `HOUSEHOLD_CREATED`, `HOUSEHOLD_MEMBER_INVITED`, `HOUSEHOLD_MEMBER_JOINED`, and a new household-role event for the promotion of ADR-0012 R20 when a last owner closes their account (name fixed in the plan, for example `HOUSEHOLD_OWNER_PROMOTED`), so that the promoted member is notified once a messaging channel exists (the Engagement domain consumes it; none does in Wave 1);
  - `PROPERTY_ACCESS_GRANTED`, `PROPERTY_ACCESS_REVOKED`;
  - `CONSENT_GRANTED`, `CONSENT_WITHDRAWN`, `TERMS_ACCEPTED`;
  - `COMMUNICATION_PREFERENCE_CHANGED`, `ROLE_ASSIGNED`, `ROLE_REVOKED`;
  - the account-deletion event of Primary Flow step 10, published by `AccountDeletionWorkflow`.
- `consent_granted` v1 is already registered (FIX-EVT-001 decision D6) with a free-form `consent_type`. It is tightened to the consent-type keys of FIX-ID-001, and its examples change to those keys. Tightening v1 is safe for the same reason ADR-0012 gives for `actor_type`: no producer exists outside tests. The plan confirms that with a search before it relies on it.
- `ROLE_ASSIGNED` and `ROLE_REVOKED` carry role key, scope type and scope id (ADR-0012 consequences).
- `USER_CLOSED` carries the internal User id only and deletes nothing anywhere (ADR-0011, "Account closure"). The account-deletion event is the trigger for each domain that holds the user's data to delete or anonymise its own rows in its own transaction (FD-14 statement 2). No Customer & Identity code touches another schema.
- A consumer never writes another domain's tables and never imports another domain package (ADR-0011 S2, E1).
- Consumers are idempotent by `event_id` (`consumeOnce`). Their effects stay inside the transaction, so the lease protocol of FIX-EVT-004 D4 is not needed. A consumer with an external side effect would need it, and none is added.

## Policy Decisions

None. No policy gates a consumer.

## Authorization

- **Actor:** the consumer's registered `system` actor.
- **Permission:** none. A system actor does not pass through `authorize` (ADR-0012, "System-actor registry"). `GrantPropertyAccess` lists the system actors allowed to invoke it.
- **Resource relationship:** the grant targets the household named in the event payload, never one supplied by any other path.
- **Negative cases:** `GrantPropertyAccess` invoked by an unlisted system actor is refused (test). A forged job that is not a dispatched outbox envelope fails envelope validation and is parked.

## API Contracts

- **Method/path:** none new.
- **Request / Response:** unchanged.
- **Errors:** an `EVENT_CONTRACT_VIOLATION` from `outbox.append` is a server defect (500 with the fixed `INTERNAL` message), never a client error. Tests prove that no command can produce it with valid input.
- **Idempotency:** unchanged. A replayed command does not append a second event, because the handler does not run on replay (FIX-API-003).
- **Expected version/concurrency:** unchanged.

## Events Published

- **Event:** the eighteen listed under Business Rules. The two new names (`USER_REINSTATED` and the promotion event) are added to specification section 9 and the canonical event catalog with their registration.
- **Version:** v1 each. `consent_granted` v1 is tightened as described.
- **Payload:** Canonical Event Catalog section 12 minimums, identifiers only. One JSON Schema and examples per event under `contracts/events/customer-identity/`.
- **Outbox required:** yes, in the same transaction as the state change, for every event.

## Events Consumed

- **Event:** `PROPERTY_CREATED` v1 (Home Intelligence); the Identity account-deletion event (this requirement).
- **Consumer behavior:** for `PROPERTY_CREATED`, `GrantPropertyAccess` for the household in the payload, as the consumer's system actor, publishing `PROPERTY_ACCESS_GRANTED`. For the deletion event, the hold check and erase of Primary Flow step 11.
- **Dedupe:** `consumeOnce` with consumer names `customer-identity.property-created` and `customer-identity.account-deleted`, keyed by `event_id`. Markers are kept 30 days, provided the redelivery horizon is shorter (FD-14 statement 8 and its consequences table). This requirement's runner sets that horizon, so the plan states it and, if it is shorter than 30 days, activates the deferred consumer-marker class in the FIX-DATA-007 retention registry.
- `CONTRACTOR_CREATED` and `TECHNICIAN_CREATED` (specification section 10) have no publisher until Wave 3 and are out of scope.

## Background Jobs

- **Job:** the consumer runner, processing `event.dispatch` jobs; and `AccountDeletionWorkflow`, a scheduled job on the in-process FIX-DATA-007 scheduler with its own system-actor entry, which publishes nothing while OD-0011-2 is unresolved.
- **Queue:** the existing `core-jobs` queue (`platform/queues/src/topology.ts`) for the runner. No new queue or technology.
- **Retry:** attempts and exponential back-off configured in the worker's configuration section. The plan proposes values as engineering settings; they are not business thresholds.
- **Timeout:** a per-job bound, so that a hung handler releases its job.
- **Dead-letter/Ops:** after the last attempt, a `platform.job_failures` row with the event id, consumer name and stable error code, visible in the worker log and the outbox health read (FIX-OBS-003). Operations cases arrive with the Operations domain.

## Data Changes

- **Owner schema:** none new. `identity` tables are unchanged.
- **Tables:** `platform.idempotency_records` gains consumer markers through `consumeOnce`. `platform.job_failures` gains failure rows. No migration is expected; the plan states it if one is needed.
- **Migration:** none expected.
- **Indexes:** none expected.
- **Backfill:** none.
- **Retention/classification:** registry `retention_class` follows FD-14 statement 8: outbox rows 30 days after delivery, consumer markers 30 days (with the redelivery-horizon condition), resolved failure records one year. `pii_classification` is recorded per event. Payloads hold identifiers, so they are INTERNAL or CONFIDENTIAL according to the plan's reading of Data Architecture section 9.

## R2 Objects

- **Prefix / Classification / Upload/read authorization / Retention:** none.

## Redis Usage

- **Queue/cache/lock only:** BullMQ queue and job state only.
- **TTL:** BullMQ's completed and failed job retention, set in configuration.
- **Authoritative? MUST be no.** The outbox and the consumer markers in PostgreSQL are authoritative. A lost Redis job is redispatched from the outbox.

## Idempotency

- Publishing: a command's event is appended once per committed transaction. A replayed HTTP request does not run the handler.
- Consuming: `consumeOnce` per consumer and `event_id`. Two concurrent deliveries apply once (FIX-EVT-004 D3).

## Concurrency

- Concurrent deliveries of the same event: the second waits on the marker insert and then sees `duplicate`.
- Concurrent `PROPERTY_CREATED` events for different properties of one household: each grant is independent. The FIX-ID-003 unique index allows at most one active grant per grantee and property.

## Audit Requirements

- `GrantPropertyAccess` invoked by the consumer writes its audit row with the consumer's `system` actor, in the consumer transaction.
- The audit row carries the correlation id of the originating request through `continueCorrelation`, which links the property creation to the access grant.

## Observability

- **Logs:** one consumer line per handled job, with `consumer`, `event_type`, `event_id`, `correlation_id`, `causation_id`, `outcome` (`applied`, `duplicate`, `failed`) and `error_code`. Never the payload.
- **Metrics:** `events.consumer.lag`, `events.consumer.failures`, `events.consumer.duplicates` and `events.consumer.unknown_versions`, labelled by consumer, through the FIX-OBS-002 telemetry port.
- **Trace/correlation:** the correlation id runs unbroken from the API request through the audit row, the outbox row, the job and the consumer's audit and outbox rows (FIX-VS-001 checks it end to end).
- **Business health:** consumer lag (time from `recorded_at` to apply) and the count of parked jobs.

## Security / Privacy

- Payloads carry identifiers only (FD-14 statements 2 and 3). A deleted user's events stay valid, because they name only the anonymous internal id.
- The runner trusts only validated envelopes from the outbox dispatcher. A job that fails envelope validation is parked, never applied.
- The worker has least privilege: it composes no HTTP surface and no `Authorizer`.

## Offline Behavior

None.

## Realtime Behavior

None. A future realtime notifier may read these events. It is not added here.

## Ops Fallback

A parked consumer job is visible in `platform.job_failures` and the worker log. Replaying it after the cause is fixed is idempotent. Operators do not edit `identity` tables to compensate.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01: Each of the eighteen events has a registered v1 schema and examples. `pnpm events:validate` and the registry mirror test pass. No event of this domain stays `pending` if a Wave 1 command produces it.
- [x] AC-02: Each FIX-ID-002 command that changes state appends its event in the same transaction. A forced failure after the append rolls back the state change, the audit row and the outbox row together (integration test per command family).
- [x] AC-03: No payload contains a name, e-mail address, phone number or provider subject (schema `additionalProperties: false`, plus a test over every example).
- [x] AC-04: `consent_granted` v1 accepts only the FIX-ID-001 consent-type keys, and its examples validate.
- [x] AC-05: A `PROPERTY_CREATED` dispatched through the real outbox dispatcher, BullMQ and the runner produces one active `PropertyAccessGrant` for the payload's household and one `PROPERTY_ACCESS_GRANTED` outbox row, in one Customer & Identity transaction (integration test with PostgreSQL and Redis).
- [x] AC-06: The same `PROPERTY_CREATED` delivered twice, including concurrently, produces one grant. The second delivery reports `duplicate` (ADR-0011 Verification).
- [x] AC-07: A consumer handler failure rolls back the grant and the marker, the job retries, and after the last attempt a `platform.job_failures` row exists.
- [x] AC-08: The consumer's audit and outbox rows carry the originating `correlation_id`, its `causation_id` is the consumed `event_id`, and its actor is its registered `system` actor.
- [x] AC-09: `GrantPropertyAccess` invoked by an unlisted system actor is refused (ADR-0012 Verification).
- [x] AC-10: BullMQ is imported only inside `platform/queues` (`pnpm test:architecture`), and the consumer reads `PROPERTY_CREATED` through its registered schema with no import of a Home Intelligence package.
- [x] AC-11: The consumer log line is written for `applied`, `duplicate` and `failed`, and the four reserved `events.consumer.*` metrics are recorded, including `unknown_versions` for an event version no consumer supports (memory exporter test).
- [x] AC-12: A `PROPERTY_CREATED` naming a closed household writes the grant, and that grant gives no access (ADR-0011 Verification, P-a).
- [x] AC-13: While OD-0011-2 is unresolved, `AccountDeletionWorkflow` publishes nothing and nothing is erased. With a fixture delay, the deletion consumer erases the profile and identity links, keeps the anonymous User id and every audit row, and deletes nothing while a hold is active or while the hold query fails (ADR-0011 Verification).

## Unit Tests

- Payload builders for each event from command results.
- Runner routing: event type to consumer, unknown type, invalid envelope.
- Consumer handler with a fake facade: system actor, household from payload.

## Integration Tests

- Command transactions with the outbox append against PostgreSQL.
- The full path outbox, dispatcher, BullMQ, runner, `consumeOnce` and grant, against PostgreSQL and Redis in the existing `pnpm test:integration` step.
- The duplicate and failure cases of AC-06 and AC-07.

## Contract Tests

- Every schema and example validates (`pnpm events:validate`, `pnpm test:contract`).
- A producer contract test per event: a command's real output validates against the schema.
- A consumer contract test: the registered `PROPERTY_CREATED` v1 example is accepted by the consumer.

## E2E Tests

None here. FIX-VS-001 runs the path end to end. After merge, the worker change triggers the smoke check on Development and Staging (operating model section 7).

## Failure Tests

- An event with an invalid payload is refused by `outbox.append`, and the command rolls back.
- Redis is unavailable during consumption: no grant and no lost event; consumption resumes when Redis returns.
- The referenced household has been closed: the grant is written and gives no access.
- The hold query is unavailable: the deletion consumer erases nothing and retries.

## Out of Scope

- Consumers of `CONTRACTOR_CREATED` and `TECHNICIAN_CREATED` (Wave 3).
- Home Intelligence's consumers of `CONSENT_WITHDRAWN` and the account-deletion event (FIX-HOME-005).
- Expiry of outbox rows and markers (FIX-DATA-007).
- Consumers with external side effects and the lease protocol (FIX-EVT-004 D4).
- Operations cases for parked jobs.
- Realtime notification.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| FD-14 consequences table (condition) | Consumer markers expire at 30 days only if the redelivery horizon is shorter. The plan states the horizon from this runner's and the dispatcher's settings | Engineering (this requirement activates the FIX-DATA-007 class) | Marker expiry only |
| OD-0011-2 | How long after a deletion request, or after closure, deletion happens, and whether `CloseAccount` counts as a request | Founder | Every deletion in every environment; the path is built and tested with a fixture delay |
| FD-14 F-6 | Legal and claim hold mechanics: when a held subject is retried | Trust & Risk requirements | Nothing here; a held subject is never deleted |
| FD-14 F-4 | Retention of observability data (logs and metrics of consumers) | Founder; engineering proposes | Nothing here |

## Definition of Done

- [x] Architecture rules satisfied (ADR-0011 T1, T3, E1; BullMQ confined to `platform/queues`; `pnpm test:architecture`).
- [x] Migrations tested (none expected; `pnpm db:validate` still passes).
- [x] Contracts updated (event schemas, examples, registry and its YAML mirror, `consent_granted` tightening, system-actor registry entry).
- [x] Tests pass (all root commands of operating model section 4 at the PR head, with PostgreSQL and Redis integration suites).
- [x] Observability added (consumer log line, the four reserved `events.consumer.*` metrics, correlation and causation).
- [x] Failure/Ops behavior implemented (retries, `platform.job_failures`, readiness on Redis loss: `apps/worker/src/health.test.ts`, 503 on `REDIS_UNAVAILABLE`).
- [x] Docs updated (`apps/worker/README.md` runner section, `platform/queues/README.md`, `contracts/events/README.md`, domain README and manifest).
