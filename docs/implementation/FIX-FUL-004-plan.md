# FIX-FUL-004 - Implementation Record (Marketplace Fulfillment: canonical events and consumers)

**Requirement:** `docs/requirements/wave-4/FIX-FUL-004.md` (Wave 4, sequence 04 of 14, P0; owner `marketplace-fulfillment`). Review tier **HIGH** (personal data references, the scheduling of people, time-driven writes).
**Branch:** `req/FIX-FUL-004-canonical-events`, worktree `/Users/nawaz/projects/fixora-ful004`, from `origin/main` at `961e670d`. **No migration is needed** (decision D-14): the next free number is therefore left unused, and `0050` stays with FIX-ID-006 Part B (PR #324).
**Decision rule:** the owner removed the per-requirement plan approval and auto-adopts recommended answers on process and mechanics. Every decision below is the recommended option, marked **lead-adopted**. None sets a founder, legal or commercial value; every open value is an `OD-W4-nn` placeholder that fails closed.
**Binding:** FIX-SUP-004 (the pattern repeated: strict payloads, required outbox, builders, consumers through `consumeOnce`, jobs in `fixora-worker`, an operation-key retention class); FIX-FUL-001 D-13 (this requirement registers the 30-day class of `fulfillment.aggregate_operations`); FIX-FUL-002 plan section 9 (the pending sink, guards G-1 and G-2, hand-offs); FIX-FUL-003 (transition records, A-2 and A-9); ADR-0010, ADR-0011 (T3, E1, S3, S4, S6), ADR-0012 (R2 to R5, R7); Fulfillment specification sections 9, 10, 16, 17.

## 1. Check before building

| Source | Finding |
| --- | --- |
| "The fourteen events of section 9" | All fourteen are `pending` in `contracts/events/registry.json` (no schema, no examples). This requirement registers them. The registry that moves is the **system-actor registry** (`contracts/schemas/system-actors.json`, mirror `platform/events/src/actors.ts`), appended as the version after FIX-ID-006 Part B's (see 6.2); `contracts/events/registry.json` has no number |
| `PENDING_TRANSITION_SINK` | Every state-changing command already ends in `handOver(...)` with closed `TransitionRecord`s (guard G-1). This requirement replaces the pending sink with an **outbox sink** in the same transaction and flips guard G-2 |
| `SERVICE_REQUEST_CANCELLED` (A-1) | Not in the canonical registry, produced by no specification, absent from `docs/05-platform/canonical-event-registry.yaml`, and held as an open finding by FIX-REPO-004 (`validate-workspace.domains.test.mjs` pins the finding). See D-3 | Resolved by the review ruling (D-3).
| `ELIGIBILITY_BLOCK_CLEARED` (A-4) | Not consumed (D-4) |
| FIX-FUL-002 hand-off: suspension-driven assignment termination | The machines have no way out of `ASSIGNED`/`SCHEDULED` (A-9, FUL-003 D-4). No state is invented; D-9 records and surfaces it |
| Guard `fulfillment-eligibility-assembly.test.ts` (F8) | Cross-domain eligibility is assembled only in `apps/api/src/composition/fulfillment.ts`, and "a FUL-004 worker" is named as exactly the thing it forbids. The worker therefore cannot hold a second assembly (D-11) |
| Guard G-6 (no founder number in `application/` or `policies/`) | Every cadence, bound, retry count and backoff the jobs need is an **engineering setting passed in from `apps/worker`**, never a literal in the domain (D-12) |
| Operation-key table | `fulfillment.aggregate_operations.command` is a free pattern (no vocabulary check), so new system commands need no migration |
| Marker window | `MARKER_WINDOW_MS` is 30 days, equal to the operation-key retention; a durable second dedupe (the operation key) therefore covers the same horizon as the platform marker (D-7) |

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Event identity | Machine type `fixora.marketplace_fulfillment.<constant lower-case>`, version 1, producer `marketplace-fulfillment`, `aggregate_type` `ServiceRequest`, `JobOffer`, `Appointment` or `Assignment`, `market_id` `null` (the domain holds no market; as Supply and Diagnosis, hand-off H-1), `causation_id` `null`, `occurred_at` the saved row's own instant. **Lead-adopted** | Read a market from Home on every command | AC-01 |
| D-2 | Command-to-event map (from the transition records, never the commands) | `createServiceRequest` -> `SERVICE_REQUESTED`; `startMatching` -> `MATCHING_STARTED`; `beginOffering` -> `MATCH_CANDIDATES_GENERATED` (a candidate **count**, no technician list, no rank); `sendOffer` -> `JOB_OFFERED`; `acceptOffer` -> `JOB_ACCEPTED`; `declineOffer` -> `JOB_DECLINED`; `expireOffer` -> `JOB_OFFER_EXPIRED`; `assignRequest` -> `TECHNICIAN_ASSIGNED` (aggregate `Assignment`, the Wave 5 handoff fact; the one assigning move of both automated acceptance and manual dispatch); `scheduleAppointment` -> `APPOINTMENT_SCHEDULED`; `rescheduleAppointment` -> `APPOINTMENT_RESCHEDULED` (names the replacement and the side); `cancelAppointment` -> `APPOINTMENT_CANCELLED`; `markTechnicianEnRoute` -> `TECHNICIAN_EN_ROUTE`; `markTechnicianArrived` -> `TECHNICIAN_ARRIVED`; `escalateToManualDispatch` -> `MANUAL_DISPATCH_REQUIRED` (every fail-closed routing and every manual escalation). The saved rows are read inside the transaction (fulfillment schema only). **Every other record is classified "no event" in one explicit table; a record absent from the table is a `TypeError`**, so a new operation cannot ship without deciding its event. A replay, a refusal and an `unchanged` outcome hand over nothing (G-1 already) | Events built in each command | AC-01 |
| D-3 | A-1, `SERVICE_REQUEST_CANCELLED` | **Resolved by the review ruling (2026-11-14): exactly fourteen events, no fifteenth, and no consumer without a producer.** The first draft registered an unreachable sweep consumer; it is removed, with its registry actor. Cancellation is a Fulfillment command whose effects (open offers withdrawn, assignment ended, live appointments cancelled) commit in its own transaction, and each cancelled appointment still publishes `APPOINTMENT_CANCELLED`. Section 10 marks the entry reserved, no producer. Any future cross-domain trigger must be an explicit request-to-cancel event owned by the requesting domain, consumed by invoking the cancel command. | Register a fifteenth event; keep an unreachable consumer | Exactly fourteen events |
| D-4 | A-4, `ELIGIBILITY_BLOCK_CLEARED` | **Not consumed**, recorded in the specification amendment: a clearing can only add candidacy, and re-adding goes through a fresh Supply query (FUL-002 Appendix A). **Lead-adopted** | Consume it | The stale-event rule |
| D-5 | Payloads | Strict (`additionalProperties: false`), every field required, identifiers, closed statuses, closed side vocabulary, counts and instants only. **Never** an address, a postal code, a name, a phone number, coordinates, a window of the homeowner's availability, a free-text reason. `trade_code` and `reason_code` are pattern-checked codes, the same ones the decision row stores. `SERVICE_REQUESTED` carries `requester_user_id`, `property_id` and `diagnostic_case_id` by reference and is therefore `CONFIDENTIAL`; the other thirteen are `INTERNAL`. No payload carries a row version (the claim bumps a request's version several times in one command, so a version would not name the move). **Lead-adopted** | Include the ZIP and the versions | Specification section 18, step 2 of the requirement |
| D-6 | Registry fields | `retention_class` `delivered-outbox-event` for all fourteen; `pii_classification` as D-5; `platform/retention/src/event-registry.test.ts` holds the class | - | AC-01 |
| D-7 | Consumers (four) | Through the existing router and `consumeOnce`, in the runner's transaction, each acting as its **own registered consumer actor** (`fulfillment.<handler>`, kind `consumer`, registry version in 6.2). Each writes only `fulfillment` rows through the owning commands/repositories and reads no other schema. **Dedupe is twofold:** the platform marker (`consumeOnce`) and a durable operation key `(aggregate, derived uuid of consumer, event id, subject)` claimed through `claimOperation`, so a redelivery after the marker is gone acts once per admission or request (the key names the event and the subject; an admission reinstated since is a new subject and is removed again, which is the removal direction), and two concurrent deliveries change nothing. **Staleness is handled by direction, not by ordering:** an event can only remove candidacy, never add it, so a late or replayed event cannot restore anyone; nothing a consumer does admits, ranks, offers or assigns anyone. Only the three removal consumers may withdraw an admission (`WITHDRAW_CAPABLE_CONSUMER_KEYS`). **Lead-adopted** | A new dedupe table | AC-02 |
| D-8 | What each consumer does | `TECHNICIAN_SUSPENDED` -> for every open request the technician is admitted to (`MATCHING`, `OFFERING`): `withdrawAdmission` (open offers to them withdrawn with the admission, request claim first), then D-9 for an assigned request. `ELIGIBILITY_BLOCK_CREATED` -> the same, **only when `subject_type` is `technician`**; a `contractor` block names no technician and Fulfillment may not read Supply to expand it, so the offer-time fresh assessment (`assessOne`, 5-minute freshness policy) is the safety net (hand-off H-4). `TECHNICIAN_AVAILABILITY_CHANGED` -> removal **only when `window_count` is `0`** (nobody is available); a changed non-empty availability changes nothing here (a fresh query at offer time re-checks it, and an event never adds). `DIAGNOSTIC_RESULT_READY` -> for each open request of that diagnostic case (not terminal, not assigned) one appended decision `DIAGNOSIS_RESULT_UPDATED` with reason `NEW_DIAGNOSTIC_RESULT`, nothing else: the request's trade and urgency are fixed at booking, and whether a newer non-final result should move a booked request is a product decision (hand-off H-5). After a withdrawal an `OFFERING` request with no live offer is picked up by `DispatchRetry`; a consumer never offers inline (FUL-002 question 12) | Re-assess every affected request inside the consumer | AC-02, AC-04 |
| D-9 | Suspension or block of an **assigned** technician | No state move exists (A-9). The consumer appends one decision `ASSIGNED_TECHNICIAN_UNAVAILABLE` (reason = the event's closed code) for each `ASSIGNED`/`SCHEDULED` request whose active assignment is theirs, and `ListOpenDispatchExceptions` gains a third source: those requests, reason the decision's code. No appointment is cancelled and nothing is reassigned automatically (a person decides; OD-W4-10 owns the consequence). **Lead-adopted** | Cancel their appointments | The specification's "never relax silently" |
| D-10 | Jobs (four) | `ExpireJobOffers` (as the registered `fulfillment.offer-expiry-job`: each `OFFERED` offer past `expires_at` through `ExpireJobOffer`, one transaction per offer, operation id derived from the offer); `MatchServiceRequest` (as `fulfillment.matching-job`: `CREATED` -> `StartMatching`, `MATCHING` -> `GenerateMatchCandidates`, each its own transaction); `DispatchRetry` (as the matching job: an `OFFERING` request with no `CREATED`/`OFFERED` offer -> `OfferJob`; the matching policy decides to offer, to wait or to escalate on "3 candidates tried", OD-W4-02); `UnfulfilledRequestEscalation` (D-13). `RecalculateETA` and `AppointmentReminderProjection` are **not built** (D-15). Each run is bounded (`context.boundReached`, the signal), pages at most one engineering page, one request or offer per transaction, a failure for one is logged with its code and the run goes on (`partial`) | One transaction per run | AC-05, AC-06 |
| D-11 | Eligibility in the worker | `MatchServiceRequest` and `DispatchRetry` need the policy port and the candidate pool. The single-assembly guard F8 forbids a second assembly of cross-domain eligibility, so **`fixora-worker` composes the pool, the policy port and the technician port as the fail-closed placeholders** the domain already exports (`UNAVAILABLE_CANDIDATE_POOL`, no policy port, `UNAVAILABLE_TECHNICIAN_IDENTITY`) **and the two matching jobs then run in a `deferred` mode**: they log `deferred` with the reason `ELIGIBILITY_ASSEMBLY_NOT_WIRED`, move no request and publish nothing, so no request is silently escalated or assigned by a worker that cannot decide. The jobs are fully built and tested in the domain over injected fake ports; wiring the real adapters needs the lead to widen guard F8 (hand-off H-2, taker FIX-FUL-005 or FIX-VS-004). `ExpireJobOffers` and the consumers need no outside port and run for real | Escalate everything while unwired | Specification section 17, ADR-0011 S6 |
| D-12 | Job runtime, retry, timeout, backoff, terminal failure (specification section 16) | **Idempotency:** every command a job runs claims an operation id derived deterministically from `(job, aggregate, the aggregate's current attempt count or offer id)`: a crash and retry replays, a state that has moved selects nothing. **Retry:** the next tick; the status filter makes a repeat run safe. **Timeout:** the scheduler's run bound plus the statement timeout of the transaction. **Backoff:** a request whose latest consecutive attempts are `JOB_ERROR` is skipped until a delay of base x 2^(failures-1) has passed (base and cap engineering settings from `apps/worker/src/fulfillment-config.ts`, not business values). **Terminal failure:** after N consecutive `JOB_ERROR` attempts (N an engineering setting) the job routes the request to `MANUAL_DISPATCH` with reason `JOB_FAILED` (an `EscalateManualDispatch` run as the matching job), which publishes `MANUAL_DISPATCH_REQUIRED` and appears in `ListOpenDispatchExceptions`. The failed transaction rolled back, so the `JOB_ERROR` attempt row is written in a small transaction of its own with the code only. **Ops escalation:** exactly that exception (hand-off H-4 of Supply's pattern: no `OpsCase` exists yet). No number is written in `application/` (guard G-6): the settings are passed in | - | AC-05, AC-06 |
| D-13 | `UnfulfilledRequestEscalation` | When a request is declared unfulfilled and what follows is OD-W4-10 (open; the register's placeholder is "no consequence applied"). The job reads the governed placeholder `UNFULFILLED_AFTER = unresolved('OD-W4-10')`: while it is unresolved every run logs `deferred`, publishes nothing and moves nothing, in every environment. Tests pass a **fixture** threshold (not a reading of OD-W4-10) to prove the mechanics: a request in `CREATED`, `MATCHING` or `OFFERING` older than it goes to manual dispatch with reason `UNFULFILLED_THRESHOLD`; `markUnfulfilled` is **not** invoked (no command, no actor, no founder rule). The production composition passes none | Invent a threshold | OD-W4-10 fails closed |
| D-14 | Data changes | **No migration.** Events and consumer dedupe need no table: the platform marker and `aggregate_operations` carry them, and every new read is an index-backed query on existing tables (`job_offers_open_expiry_idx`, `service_requests_state_changed_idx`, `match_candidates_technician_idx`, `service_requests_diagnostic_case_idx`, `dispatch_attempts` by request). The system commands' names fit the free pattern of `aggregate_operations.command` | A dedupe table | The requirement's Data Changes |
| D-15 | `RecalculateETA`, `AppointmentReminderProjection` | **Not built.** OD-W4-06 (ETA source) and OD-W4-07 (how a technician learns of an offer; Engagement is Wave 7) are open: `GetTechnicianETA` already answers `NO_ETA_SOURCE`, and a reminder projection has no reader. They stay in the manifest `jobs` list (the specification lists them); the governed placeholders `ETA_SOURCE = unresolved('OD-W4-06')` and `REMINDER_LEAD = unresolved('OD-W4-07')` are exported and pinned by a test so the day a founder value arrives the build starts from a typed gap. Hand-offs H-6, H-7. **Lead-adopted** | A speculative projection | OD-W4-05/06/07 |
| D-16 | Operation-key retention | Register class `fulfillment-aggregate-operation` (`fulfillment.aggregate_operations`, `INTERNAL`, 30 days, `FD-14 statement 8` read as FIX-SUP-004 D-12 and FIX-FUL-001 D-13), expiry operation `FULFILLMENT_AGGREGATE_OPERATION_RETENTION` exported by the domain's `./application` entry and bound by `fixora-worker`; it accepts only the `retention-expiry` actor and deletes rows with `recorded_at` at or before the cutoff. The `PENDING_EXPIRY` entry of `boundary.test.ts` for this table is removed in the same commit (a registered table cannot also be pending). The location table stays pending (OD-W4-05) | - | FD-14 statement 8; FUL-001 D-13 |
| D-17 | Outbox in the application | `composeFulfillmentApplication` takes a **required** `outbox` (a `TypeError` otherwise: FIX-DIAG-004 D-8, FIX-SUP-004 D-13), unless a test passes its own sink (`transitions`). `apps/api` passes the bootstrap's one outbox. Guard G-2 flips to "the sink is the outbox sink", and a new guard pins that every `handOver` passes the actor | Optional | AC-01 atomicity |
| D-18 | Backfill | None: commands run before this requirement emitted nothing, and no environment holds a request (no active matching policy anywhere). The `transitions_unpublished` counter is retired with the pending sink | Backfill | FUL-002 question 5 |
| D-19 | Specification | A dated amendment (2026-11-14, FIX-FUL-004) records the command-to-event map, D-3, D-4, D-8, D-9 and the deferrals. It adds **no operation or event name**, so its bullets do not start with a `Section N,` code span and the manifest names do not change; the domain-manifest test is run to prove it | - | - |

None of D-1 to D-19 is a Constitution section 31 trigger: no new technology, deployable, database, queue, vendor or cross-domain dependency. No ADR.

## 3. Inventory

### 3.1 Events published (fourteen, version 1)

| Event | Producer (command -> record) | Aggregate | Payload (all required) |
| --- | --- | --- | --- |
| `SERVICE_REQUESTED` | `CreateServiceRequest` -> `createServiceRequest` | `ServiceRequest` | service_request_id, requester_user_id, property_id, diagnostic_case_id, trade_code, service_region_id (or null), state `CREATED`, requested_at |
| `MATCHING_STARTED` | `StartMatching` (user or matching job) | `ServiceRequest` | service_request_id, state `MATCHING` |
| `MATCH_CANDIDATES_GENERATED` | `GenerateMatchCandidates` -> `beginOffering` | `ServiceRequest` | service_request_id, state `OFFERING`, candidate_count |
| `JOB_OFFERED` | `OfferJob` -> `sendOffer` | `JobOffer` | job_offer_id, service_request_id, technician_id, offered_at, expires_at |
| `JOB_ACCEPTED` | `AcceptJobOffer` -> `acceptOffer` | `JobOffer` | job_offer_id, service_request_id, technician_id, responded_at |
| `JOB_DECLINED` | `DeclineJobOffer` -> `declineOffer` | `JobOffer` | job_offer_id, service_request_id, technician_id, responded_at |
| `JOB_OFFER_EXPIRED` | `ExpireJobOffer` -> `expireOffer` | `JobOffer` | job_offer_id, service_request_id, technician_id, expires_at |
| `TECHNICIAN_ASSIGNED` | `AcceptJobOffer` and `AssignTechnician` -> `assignRequest` | `Assignment` | assignment_id, service_request_id, technician_id, job_offer_id (or null), assignment_source `OFFER_ACCEPTED`/`MANUAL_DISPATCH`, assigned_at |
| `APPOINTMENT_SCHEDULED` | `ScheduleAppointment`, `RescheduleAppointment` (the replacement) -> `scheduleAppointment` | `Appointment` | appointment_id, service_request_id, assignment_id, technician_id, window_starts_at, window_ends_at |
| `APPOINTMENT_RESCHEDULED` | `RescheduleAppointment` -> `rescheduleAppointment` | `Appointment` | appointment_id, replacement_appointment_id, service_request_id, technician_id, side `HOMEOWNER`/`TECHNICIAN`/`OPERATIONS`, rescheduled_at |
| `APPOINTMENT_CANCELLED` | `CancelAppointment`, `CancelServiceRequest` -> `cancelAppointment` | `Appointment` | appointment_id, service_request_id, technician_id, cancelled_at |
| `TECHNICIAN_EN_ROUTE` | `MarkTechnicianEnRoute` | `Appointment` | appointment_id, service_request_id, technician_id, en_route_at |
| `TECHNICIAN_ARRIVED` | `MarkTechnicianArrived` | `Appointment` | appointment_id, service_request_id, technician_id, arrived_at |
| `MANUAL_DISPATCH_REQUIRED` | `EscalateManualDispatch` and every fail-closed routing -> `escalateToManualDispatch` | `ServiceRequest` | service_request_id, state `MANUAL_DISPATCH`, reason_code, escalated_at |

Records with **no event** (explicit table): `ServiceRequest` `scheduleRequest`, `cancelRequest`, `markUnfulfilled`; `JobOffer` `withdrawOffer`; `Appointment` `confirmAppointment`, `markNoShow`; `Assignment` `endAssignment`.

### 3.2 Events consumed (four) and the two not consumed

| Consumer (actor key) | Event | Reads | Writes |
| --- | --- | --- | --- |
| `fulfillment.technician-suspended` | `TECHNICIAN_SUSPENDED` | technician_id, reason_code | withdraws admissions and offers (open requests); D-9 decision for assigned requests |
| `fulfillment.eligibility-block-created` | `ELIGIBILITY_BLOCK_CREATED` | subject_type, subject_id, reason_code | as above, only for `technician` subjects |
| `fulfillment.technician-availability-changed` | `TECHNICIAN_AVAILABILITY_CHANGED` | technician_id, window_count | removal only when `window_count` is 0 |
| `fulfillment.diagnostic-result-ready` | `DIAGNOSTIC_RESULT_READY` | diagnostic_case_id | one `DIAGNOSIS_RESULT_UPDATED` decision per open request of the case |
| (none) | `SERVICE_REQUEST_CANCELLED` | - | reserved, no producer (D-3): not consumed |
| (none) | `ELIGIBILITY_BLOCK_CLEARED` | - | not consumed (D-4) |

### 3.3 Jobs

| Job (specification section 16) | Actor | Built | Notes |
| --- | --- | --- | --- |
| `ExpireJobOffers` | `fulfillment.offer-expiry-job` | yes, real in the worker | one offer per transaction |
| `MatchServiceRequest` | `fulfillment.matching-job` | yes; `deferred` in the worker until the real ports are wired (D-11) | CREATED -> MATCHING -> OFFERING or manual dispatch |
| `DispatchRetry` | `fulfillment.matching-job` | yes; `deferred` in the worker (D-11) | next serial offer; policy decides exhaustion |
| `UnfulfilledRequestEscalation` | `fulfillment.matching-job` | yes; `deferred` while `unresolved('OD-W4-10')` | D-13 |
| `RecalculateETA`, `AppointmentReminderProjection` | - | **no** (D-15) | OD-W4-06, OD-W4-07 |

## 4. Authorization, audit, observability, security

- **Authorization.** Events and jobs have no route. Jobs run as the registered system actors of ADR-0012 R4; consumers as their own registered consumer actors; no new permission, no route (route counts unchanged).
- **Audit.** A system-driven command writes no audit row for a user (the commands audit only user actors today); the dispatch attempt and decision rows are the record, as in FUL-002. The consumers' decisions are append-only decision rows.
- **Observability.** One counter family `fulfillment.jobs` (job, result) and `fulfillment.consumers` (consumer, result); one log line per run and per consumed event with ids and codes, never a payload; the `JOB_ERROR` attempt carries a code only.
- **Security/privacy.** Payloads D-5. The outbox row is `delivered-outbox-event` class. No log carries a window, a name or a code from the homeowner.

## 5. Test plan (each key rule is broken by hand once; results in section 8)

| AC | Test (kind) |
| --- | --- |
| AC-01 all fourteen registered and valid | `fulfillment-events.contract.test.ts`: fourteen contracts load, examples validate, a field removed or an extra refused, builders pass the real outbox validation, no free-form string, the classification sets; `pnpm events:validate`, `scripts/event-registry-mirror.test.mjs`, `platform/retention` event registry test |
| AC-01 atomicity | `fulfillment-events.integration.test.ts` on PostgreSQL: one outbox row per event-bearing record with aggregate, actor and correlation; a command rolled back by a later failing statement writes no event; a replay appends nothing; a failing append rolls the state change back; every record kind is classified |
| AC-02 duplicate delivery | `consumers.integration.test.ts`: each of the four consumers through `consumeOnce` twice and concurrently changes nothing the second time; a redelivery after the marker is deleted still changes nothing (operation key) |
| AC-03 suspension withdraws open offers | `consumers.integration.test.ts`: a suspension withdraws the open offer and admission, leaves other technicians' offers, records the assigned-technician exception; a stale availability event with windows never re-adds; `window_count` 0 removes; a `contractor` block changes nothing |
| AC-04 listing | `dispatch-exceptions.integration.test.ts` extended: the assigned-technician-unavailable source |
| AC-05 offer expiry then re-offer or escalate | `jobs.integration.test.ts`: an unanswered offer expires on schedule (clock) and `DispatchRetry` offers the next candidate; with the candidates exhausted the matching policy routes to manual dispatch; a repeat run changes nothing |
| AC-06 terminal failure | `jobs.integration.test.ts`: a request whose offer command keeps failing writes `JOB_ERROR` attempts with backoff, then goes to `MANUAL_DISPATCH` with `JOB_FAILED` and `MANUAL_DISPATCH_REQUIRED`, and `ListOpenDispatchExceptions` lists it |
| Deferred | `jobs.test.ts`: the unresolved placeholders (OD-W4-06, 07, 10) are typed and pinned; the unwired worker mode moves nothing |
| Retention | `retention.integration.test.ts` and the worker `bindings.test.ts` |
| Guards | `guards.test.ts`: G-1 (every `handOver` passes the actor), G-2 flipped, G-6 still holds with the new files |
| Composition | `apps/api` bootstrap and `apps/worker` bootstrap integration (job names, consumer names, retention class count) |

## 6. Files

### 6.1 New

`contracts/events/marketplace-fulfillment/*.v1.schema.json` and `*.v1.examples.json` (28); `packages/event-types/src/marketplace-fulfillment.ts`; in the domain `src/application/commands/{fulfillment-events,outbox-sink,jobs,job-runtime,consumers,retention,deferred}.ts` (the layout validator admits only `commands`, `queries`, `ports` under `src/application/`: FIX-SUP-004 H-15), `src/infrastructure/repositories/job-repository.ts`, and the tests listed in section 5; in the worker `fulfillment-config.ts` (engineering settings) and `fulfillment-ports.ts` (the fail-closed composition).

### 6.2 Changed

`contracts/events/registry.json`, `contracts/events/README.md`, `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts` (**append-only**; version and entries stack on FIX-ID-006 Part B's version 18 once it is on `main`), `platform/retention/src/registry.ts` (+ tests), `domains/marketplace-fulfillment/{manifest.yaml (names unchanged), package.json, README.md}`, `src/contracts/{events,application}.ts`, `src/application/commands/{runtime,request-commands,matching-commands,offer-commands,dispatch-commands,withdraw-admission,appointment-commands,escalation,guards.test}.ts`, `src/application/ports/transition-sink.ts`, `src/application/queries/queries.ts`, the repository interfaces and `boundary.test.ts`, the existing test rigs (a real outbox), `apps/api/src/{bootstrap.ts,test-support/*}`, `apps/worker/src/{bootstrap.ts,retention.ts,bindings.test.ts}`, `docs/04-domains/05-marketplace-fulfillment.md`.
Shared files with other lanes: `contracts/events/registry.json`, `platform/events/src/actors.ts`, `contracts/schemas/system-actors.json`, `platform/retention/src/registry.ts`, `apps/worker/src/bootstrap.ts`, and (through census tests) the actor-registry count.

## 7. Plan critique (before code)

1. **The worker's matching jobs are inert until the lead widens guard F8 (D-11).** True and stated; the alternative (escalating everything) would convert an unwired adapter into real dispatch exceptions. The domain tests prove the mechanics over injected ports.
2. **`SERVICE_REQUEST_CANCELLED` is neither published nor consumed (D-3, review ruling).** The cancel command does its own sweep in its transaction.
3. **`TECHNICIAN_AVAILABILITY_CHANGED` with windows does nothing (D-8).** A changed (still non-empty) availability could make an existing offer infeasible; the acceptance path re-reads availability (`assessOne`) and refuses, so nothing is lost, and the stale event can never add.
4. **A `contractor`-level block is not expanded (D-8).** Fulfillment has no contractor-to-technician read; the offer-time assessment catches it.
5. **Assigned technician suspended (D-9).** No automatic reassignment: the machine has no edge and A-9 asks for a founder source. The exception makes it visible.
6. **Outbox ordering.** Rows of one transaction are not ordered (FIX-DIAG-004 critique 6); tests compare groups as sets. `APPOINTMENT_RESCHEDULED` names its replacement so a consumer needs no order.
7. **Event timing against `observed`.** The sink runs inside the command's transaction, after every write and before the result is built; a failing append rolls the command back and the caller sees the error.

## 8. Break-by-hand table

Each key rule was broken once in the source, the named suite run against PostgreSQL 16 (database `fixora_test_ful4`), and the change reverted (`git checkout`); every row failed as it must.

| # | Rule broken | Mutation | Named test that failed |
| --- | --- | --- | --- |
| 1 | A failing append rolls the state change back | the sink swallows the append error | `fulfillment-events.integration.test.ts`: "atomicity: a failing append rolls the state change back" |
| 2 | Every event of section 9 is announced by a record | `sendOffer` classified "no event" | `fulfillment-events.contract.test.ts`: "every event of section 9 is announced by at least one record" and "the records with no event are exactly the ones section 9 names no event for" |
| 3 | A redelivery after the marker is gone changes nothing | the durable operation key is ignored | `consumers.integration.test.ts`: "D-9: an assigned technician is flagged for a person" (second decision) |
| 4 | A stale availability event only removes | an event that still has windows removes candidacy | `consumers.integration.test.ts`: "a stale availability event only removes" |
| 5 | An offer expires on schedule, not before | the due query selects offers not yet due | `jobs.integration.test.ts`: "AC-05" |
| 6 | A failing request backs off | the backoff check removed | `jobs.integration.test.ts`: "AC-06" |
| 7 | A terminal failure reaches a person | the failure limit raised past reach | `jobs.integration.test.ts`: "AC-06" |
| 8 | An unresolved threshold defers | the placeholder is ignored | `jobs.integration.test.ts`: "D-13" |
| 9 | A suspension withdraws only that technician's candidacy | the technician filter removed | `consumers.integration.test.ts`: "a technician block withdraws candidacy" and "AC-03" |
| 10 | No postal code in a payload | the request event carries the ZIP | `fulfillment-events.contract.test.ts`: the three payload tests |
| 11 | Every `handOver` names the actor | an actor argument removed | `guards.test.ts`: "G-1b" |
| 12 | An event never cancels a request | the sweep acts on a request that is not `CANCELLED` | `consumers.integration.test.ts`: "D-3" |
| 13 | Only `retention-expiry` may expire | the actor check removed | `retention.integration.test.ts`: "only the registered retention-expiry actor may expire" |

## 9. As built

### 9.1 Deltas from the plan

- **Worker retention composition.** `ARCH_ROUTE_SINGLE_APPLICATION` refuses a module that reaches two domains' application entries, and `apps/worker/src/retention.ts` would have reached Supply's and Fulfillment's. The architecture rule was **not** loosened. `retention.ts` now holds only the platform bindings (`PLATFORM_RETENTION_BINDINGS`) and `workerRetentionOf`; the composition module `bootstrap.ts` merges the Supply and Fulfillment operations and exports `RETENTION_BINDINGS` and `DEFAULT_WORKER_RETENTION`. The tests that imported them from `retention.ts` now import from `bootstrap.ts`.
- **Event reading in tests.** The architecture rule `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` scans domain test files, so the suites read stored events through `readOutboxEvents` of `@fixora/platform-outbox/testing` (injected into the test world, because the `/testing` entry may only be imported by test files).
- **The domain gained `jobs` on its runtime** (`FulfillmentRuntime.jobs`) so `ListOpenDispatchExceptions` can read the third source; `createFulfillmentWorker` shares `createRuntime` with the application.
- **`derivedOperationId` lives in the domain layer** (`domain/value-objects/operation-ids.ts`) so the application layer writes no layout number (guard G-6).
- **The application-layer import allowlist** of `boundary-scan.test-support.ts` gained `platform-outbox`, `platform-idempotency`, `platform-scheduler`, `platform-retention` and `event-types`, exactly the packages the new files import.
- **No migration**, as planned (D-14). The numbers `0050` (FIX-ID-006 Part B) and above are untouched by this requirement.

### 9.2 Registry and census

- System-actor registry **version 19** (appended on FIX-ID-006 Part B's version 18; 37 entries, 4 added, `since` 19): `fulfillment.technician-suspended`, `fulfillment.eligibility-block-created`, `fulfillment.technician-availability-changed`, `fulfillment.diagnostic-result-ready` (all kind `consumer`; only the first three may withdraw an admission). The jobs reuse `fulfillment.matching-job` and `fulfillment.offer-expiry-job`; no new job actor.
- Event registry: 14 entries `pending` -> `registered` (86 registered contracts by `events:validate` after the resync with `main`), 28 new schema and example files.
- Retention registry: one active class added (`fulfillment-aggregate-operation`, 30 days); the worker now binds six active classes (`maxBatchesPerRun` budget unchanged).
- Route counts: unchanged (no route was added). `apps/api/src/api.contract.test.ts` and `bootstrap.integration.test.ts` counts are untouched.

### 9.3 Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | RESOLVED by the review ruling: exactly fourteen events, the consumer and its actor are removed, section 10 marks the entry reserved (D-3) | - |
| H-2 | The worker cannot hold the real candidate pool, policy port or technician port: guard `fulfillment-eligibility-assembly.test.ts` keeps the assembly in `apps/api` alone, so `MatchServiceRequest` and `DispatchRetry` are `deferred` in `fixora-worker` (D-11). Widen the guard (or move the assembly to a shared module under it) and flip `FULFILLMENT_MATCHING_WIRED` in `apps/worker/src/fulfillment-config.ts`; the jobs are fully tested over injected ports | lead; FIX-FUL-005 or FIX-VS-004. **Taken by FIX-FUL-009 (2026-11-24):** the assembly moved into Fulfillment, the worker composes it, the constant became the switch `FULFILLMENT_MATCHING_ENABLED` |
| H-3 | Until H-2, the audited script of OD-W4-01 (`StartMatching` -> `GenerateMatchCandidates` -> `OfferJob`) is how a created request advances in a real environment; `ExpireJobOffers` and the consumers run for real | FIX-FUL-005 (fallback test) |
| H-4 | A `contractor`-subject `ELIGIBILITY_BLOCK_CREATED` is not expanded to technicians (Fulfillment may not read Supply): the offer-time fresh assessment catches it. A read model of technicians per contractor would make the consumer exact | FIX-FUL-005 |
| H-5 | `DIAGNOSTIC_RESULT_READY` only records a decision on open requests of the case. Whether a newer non-final result should move a booked request is a product decision | founder (with OD-W4-12) |
| H-6 | `RecalculateETA` is not built: OD-W4-06. `ETA_SOURCE = unresolved('OD-W4-06')` | founder |
| H-7 | `AppointmentReminderProjection` is not built: OD-W4-07 and Engagement (Wave 7). `REMINDER_LEAD = unresolved('OD-W4-07')` | founder; Wave 7 |
| H-8 | RESOLVED in the fix round (item 3): after the limit a CREATED request gets one write-once `JOB_FAILED` decision, is listed by `ListOpenDispatchExceptions` and stops accumulating `JOB_ERROR` rows. No state edge was added | - |
| H-9 | An assigned technician who is suspended or blocked is flagged and listed (the flag follows the assignment: only a reassignment clears it), never reassigned: the machines have no way out of `ASSIGNED`. A re-assignment path is governed by A-9 and OD-W4-10 and is queued for a founder round | founder (OD-W4-10) |
| H-10 | `UnfulfilledRequestEscalation` waits for OD-W4-10 (`UNFULFILLED_AFTER`); `markUnfulfilled` is still not invoked by any job | founder |
| H-11 | The jobs' cadence, page size and retry numbers are engineering constants in `apps/worker/src/fulfillment-config.ts` (one minute, 45 s bound, 100 per page, three failures, one to fifteen minutes backoff), not founder values; the lead may adjust | lead |
| H-12 | The layout validator admits only `commands`, `queries` and `ports` under `src/application/`; the jobs and consumers therefore sit in `commands/` (FIX-SUP-004 H-15) | tooling |
| H-13 | The worker's `RETENTION_BINDINGS` and `DEFAULT_WORKER_RETENTION` moved to `bootstrap.ts` (9.1); a later domain's class binding joins there | every domain that registers a retention class |

## 10. Completion record (2026-11-14)

**Status: complete on this branch; DONE only by the reconciliation after merge.**

- **AC-01, all fourteen events registered and valid, written in the transaction of their state change: met.** Fourteen events registered (one `CONFIDENTIAL`, thirteen `INTERNAL`); every record kind is classified; the real outbox validates each against its schema in the integration suite; a command rolled back after it appended writes no event, a failing append rolls the state change back, a replay and a refusal append nothing.
- **AC-02, duplicate delivery changes nothing: met** for all four consumers: sequential, concurrent and with the marker gone (the durable operation key, per event and per admission or request: a redelivery acts once per admission, and an admission reinstated since is removed again).
- **AC-03, a suspension withdraws open offers to that technician: met**, and only theirs; a stale availability event only removes; an assigned technician is flagged, never reassigned.
- **AC-05, an unanswered offer expires on schedule and the request is re-offered or escalated: met** over injected ports (`ExpireJobOffers` then `DispatchRetry`, then manual dispatch when the candidates are used up); in the real worker the matching jobs are deferred (H-2).
- **AC-06, a terminal job failure creates a dispatch exception: met** (backoff, `JOB_ERROR` attempts, `MANUAL_DISPATCH` with `JOB_FAILED`, listed by `ListOpenDispatchExceptions`), for requests that can reach manual dispatch (H-8).
- **Placeholders, each failing closed with its register ID:** OD-W4-10 (`UNFULFILLED_AFTER`, deferred), OD-W4-06 (`ETA_SOURCE`, job not built), OD-W4-07 (`REMINDER_LEAD`, job not built), OD-W4-02 and OD-W4-14 (read from the policies, unchanged), A-1 (event unregistered, consumer unreachable).
- **Validation:** unit tests on PostgreSQL 16 scratch database `fixora_test_ful4`, Redis database 13: Fulfillment 290 (was 253), worker 75, api 783, platform-events 54, platform-retention 61; Fulfillment integration 177 in 14 files (146 in 10 before, plus 31 new); the architecture suite 27; the root node tests 1331. The full lane battery on the final head is reported in the hand-back and re-run by CI on the exact merged head.

## 11. Review round (2026-11-14)

**Verdicts:** security review clean, no findings; independent HIGH review: FIX ROUND REQUIRED on one MAJOR plus minors and notes. Branch resynced onto `origin/main` (now also carrying #325, docs only).

| Item | Finding / ruling | What it got |
| --- | --- | --- |
| 1 MAJOR | The D-9 source selected only when the flag was the LATEST decision, so a later policy row (a schedule flushes them) hid a flagged request | `listAssignedRequestsFlagged`: an EXISTS selection, a flag decision whose `technician_id` is the ACTIVE assignment's technician and `evaluated_at >= assigned_at`; only a reassignment clears it. Test: flag, then a schedule and an unrelated decision row, still listed; ending the assignment clears it |
| 2 | Paging starvation: backed-off or permanently failing rows filled the fixed page | The four job queries exclude in SQL a request whose latest attempt is a `JOB_ERROR_*` inside `min(cap, base x 2^(errors - 1))`, and any request carrying the terminal marker. The in-memory backoff check stays as a second guard |
| 3 | H-8 | One write-once `JOB_FAILED` decision (operation-key claimed) after the limit on a request the escalation cannot move; listed as a fourth source by the same EXISTS form; excluded from later runs, so errors stop accumulating. No state edge |
| 4 | H-1 ruling | Exactly fourteen events; `fulfillment.service-request-cancelled` consumer, event-type constant, tests and registry actor removed (registry stays version 19, now 37 entries, 4 actors, still append-only against `origin/main`); specification section 10 marks the entry reserved, no producer, and the amendment records the rule for any future trigger; `domains/README.md`, `contracts/events/README.md` updated; the domain-manifest transcription test passes (27 of 27) |
| 5 | `userOrMatchingJobOrConsumer` accepted any `fulfillment.*` consumer | `withdrawConsumer` accepts exactly the three removal consumers (`WITHDRAW_CAPABLE_CONSUMER_KEYS`); a test refuses the diagnostic consumer and the expiry job. The four v19 registry descriptions were rewritten (they were copy-paste) |
| 6 | Docs and tests honesty | `events:validate` reports 86 registered contracts (corrected in 9.2). New AC-02 test: an admission reinstated after a withdrawal and the event redelivered without the marker acts once per admission and is removed again. The plan no longer claims the durable key protects a reinstated admission, nor ordering protection against stale events |
| 7 | Record | This section; H-9 note (A-9 and OD-W4-10, queued for a founder round) |

New census: system-actor registry version 19, 37 entries; consumers 4; events 14 (86 registered contracts in all); fulfillment integration and unit counts in the hand-back.
