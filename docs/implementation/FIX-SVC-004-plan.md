# FIX-SVC-004 - Implementation Record (Service Execution: canonical events and consumers)

**Requirement:** `docs/requirements/wave-5/FIX-SVC-004.md` (READY; IN PROGRESS on this branch). Wave 5, sequence 04 of 23, P0, owner `service-execution`; participating Marketplace Fulfillment (the assignment end) and Home Intelligence (the feed, consumed in Wave 7). Review tier **HIGH**: work-order creation by a system actor, the end of a technician's access to customer data (OD-W5-11), personal-data references in event payloads, a Fulfillment migration.
**Branch:** `req/FIX-SVC-004-service-events`, worktree `/Users/nawaz/projects/fixora-svc004`, from `origin/main` at `0a8b7acf`. Not pushed; no pull request.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once, marked **lead-adopted**. The lead may overturn any decision in review.
**Binding:** FIX-FUL-004 (the house pattern: strict payloads, a required outbox sink, the record-to-event table, consumers through `consumeOnce` with a durable operation key, registered consumer actors, jobs with a documented runtime, an operation-key retention class); FIX-SVC-001 D-12, D-14 and its section 7 hand-off (activate `service-aggregate-operation`); FIX-SVC-002 H-1, D-16, D-20; FIX-SVC-003 D-10 and its FIX-SVC-004 hand-off (`dueVisitMoves`); FIX-FUL-008 (end reasons); ADR-0010, ADR-0011 (T1, T3, E1, S3, S4, S6), ADR-0012 (R2 to R5); founder round 17: OD-W5-06 option A, OD-W5-09 option C, OD-W5-11 option A; OD-SVC-003-01 option N (2026-11-24).

## 1. Check before building (facts read on `origin/main` at `0a8b7acf`)

| Source | Finding |
| --- | --- |
| The fifteen events of section 9 | All fifteen are `pending` in `contracts/events/registry.json` (no schema, no examples). This requirement registers them, version 1, in the specification's order. Nothing else is added: no event the catalog lacks |
| Consumed events (section 10) | `TECHNICIAN_ASSIGNED` and `TECHNICIAN_ARRIVED` are registered (FIX-FUL-004). `PAYMENT_AUTHORIZED` (Commerce) and `CLAIM_OPENED` (Trust & Risk) are `pending`: no schema and no producer before Wave 6 (outline G-6) |
| `TECHNICIAN_ARRIVED` v1 payload | `appointment_id`, `service_request_id`, `technician_id`, `arrived_at`: no assignment id. The consumer finds the work order by request and technician and then reads the live assignment through the Fulfillment port (D-8) |
| Transition records | Every state-changing command already hands closed `TransitionRecord`s to the pending sink (FIX-SVC-002 D-20). Child records (finding, task, part, sign-off, outcome, rejection-path choice) carry only their own id, so the sink could not find their work order: one optional field `workOrderId` is added to `TransitionRecord` for them (D-2) |
| `CreateWorkOrder` | Accepts a user actor only (H-1). Its supersession writes happened **before** `prepareWorkOrder` decided `SERVICE_OPEN_WORK_ORDER_EXISTS`, and `Transaction` has no savepoint, so a consumer that acknowledges that refusal must be sure nothing was written ahead of it. Today the one-open-work-order index of migration 0054 makes the two exclusive (an open supersedable work order and an open in-progress one cannot coexist), so no committed half-write was reachable; the command is still reordered so every refusal is decided before the first write by construction, not by the index (D-7) |
| The assignment end (G-9, OD-W5-11 option A) | Fulfillment ends an assignment only on a cancellation (`REQUEST_CANCELLED`) or the staff takeover (`STAFF_TAKEOVER`); `assignments_end_reason_check` (migration 0061) holds those two plus `UNRECORDED`. Ending one at completion needs a third reason, so a Fulfillment migration widens the check (D-10) |
| Jobs (section 16) | `CompletionEvidenceValidation`, `StaleScopeChangeReminder`, `CustomerSignoffReminder`, `HomeIntelligenceProjection` are manifest names only. OD-W5-06 option A sets no expiry and no reminder; OD-W5-09 says the sign-off reminder does not run; the Home Intelligence feed is consumed in Wave 7 (FIX-VS-008); attach already verifies the stored object synchronously (FIX-SVC-002 D-17) |
| `service-aggregate-operation` | Registered `deferred` with `blockedBy: FIX-SVC-004`; the table has no delete guard by design (FIX-SVC-001 D-12) and an index on `recorded_at` |
| Claude prompt | None for Wave 5; the requirement, the specification and its amendments, the FIX-SVC-001 to 003 records and FIX-FUL-004 are the inputs |

Nothing stops the work. **No ADR:** no new technology, deployable, queue or vendor; one new cross-domain event flow in the direction ADR-0011 E1 allows (Fulfillment consumes a Service Execution event; Service Execution keeps reading Fulfillment only through its port).

## 2. Specification section 24 decision list

| Item | For FIX-SVC-004 |
| --- | --- |
| aggregate | `WorkOrder` and its children; Fulfillment's `Assignment` (the end) |
| command/query | No new command or query. `CreateWorkOrder` gains the system actor of its consumer; Fulfillment gains no command (its consumer runs the existing `endAssignment` operation) |
| state transition | None new in Service Execution. Fulfillment: the existing `ACTIVE -> ENDED` with the new end reason `WORK_COMPLETED` |
| invariants | Unchanged. Invariant 6's feed is the events `PART_INSTALLED` and `SERVICE_OUTCOME_RECORDED` |
| authorization | No route. Consumers act as their own registered consumer actors (ADR-0012 R4) |
| policy | None new |
| persistence owner | `service-execution` (outbox rows through the platform, operation keys); `marketplace-fulfillment` for migration `0062` |
| sync dependencies | The worker's Service Execution consumers read Fulfillment through the existing port (on the decision pool, ADR-0011 P1) |
| published events | The fifteen of section 9 (section 3) |
| consumed events | `TECHNICIAN_ASSIGNED`, `TECHNICIAN_ARRIVED` (Service Execution); `WORK_COMPLETED` (Fulfillment, D-10) |
| idempotency | The platform marker plus a durable operation key per consumer, event and subject (D-7, D-8, D-10) |
| audit | A consumer's refusal that needs a person is one audit row (D-7); a system move writes none (FIX-FUL-004 section 4) |
| failure behavior | Port failure: retry (never a pass, S6). Non-retryable refusal: acknowledged and recorded for a person (OD-W5-02) |
| tests | Section 6 |

## 3. Events published (fifteen, version 1)

Identity: `fixora.service_execution.<constant lower-case>`, version 1, producer `service-execution`, `market_id` `null` (the domain holds no market, as Fulfillment), `causation_id` `null` in the builder (FIX-FUL-004 D-1; inside a consumer the outbox takes the consumed event as the cause from the unit of work, `continueCorrelation`), `occurred_at` the saved row's own instant. Payloads are strict (`additionalProperties: false`, every field required): identifiers, closed codes, counts and instants only. **Never** a work description, a finding text, a part description, manufacturer, model or serial number, a summary, a bucket or an object key, a price (OD-W5-04) or an address. Retention class `delivered-outbox-event` for all fifteen.

| Event | Announced by (aggregate:operation) | Aggregate | Payload | PII |
| --- | --- | --- | --- | --- |
| `WORK_ORDER_CREATED` | `WorkOrder:createWorkOrder` | `WorkOrder` | work_order_id, service_request_id, assignment_id, technician_id, state `CREATED`, created_at | INTERNAL |
| `WORK_ORDER_ACCEPTED` | `WorkOrder:acceptWorkOrder` | `WorkOrder` | work_order_id, service_request_id, technician_id, accepted_at | INTERNAL |
| `TECHNICIAN_FINDING_RECORDED` | `TechnicianFinding:recordTechnicianFinding` | `TechnicianFinding` | finding_id, work_order_id, technician_id, source_type, observed_at, supersedes_finding_id (or null) | INTERNAL |
| `SCOPE_CONFIRMED` | `WorkOrder:confirmScope` | `WorkOrder` | work_order_id, service_request_id, scope_version_id, previous_scope_version_id (or null), version_number, confirmed_by_technician_id, confirmed_at | INTERNAL |
| `SCOPE_CHANGE_REQUESTED` | `ScopeChange:requestScopeChange` | `ScopeChange` | scope_change_id, work_order_id, base_scope_version_id, proposed_scope_version_id, requested_by_technician_id, requested_at | INTERNAL |
| `SCOPE_CHANGE_APPROVED` | `ScopeChange:approveScopeChange` | `ScopeChange` | scope_change_id, work_order_id, base_scope_version_id, proposed_scope_version_id, decided_by_user_id, decided_at | CONFIDENTIAL |
| `SCOPE_CHANGE_REJECTED` | `ScopeChange:rejectScopeChange` | `ScopeChange` | as approved | CONFIDENTIAL |
| `WORK_STARTED` | `WorkOrder:startWork` | `WorkOrder` | work_order_id, service_request_id, technician_id, started_at | INTERNAL |
| `WORK_TASK_COMPLETED` | `WorkTask:recordWorkTask` | `WorkTask` | work_task_id, work_order_id, scope_version_id, technician_id, completed_at | INTERNAL |
| `PART_INSTALLED` | `InstalledPart:recordInstalledPart` | `InstalledPart` | installed_part_id, work_order_id, work_task_id (or null), quantity, technician_id, installed_at, supersedes_installed_part_id (or null) | INTERNAL |
| `COMPLETION_EVIDENCE_ATTACHED` | `CompletionEvidence:confirmEvidenceUpload` | `CompletionEvidence` | evidence_id, work_order_id, evidence_kind, content_type, size_bytes, verified_at | INTERNAL |
| `WORK_COMPLETED` | `WorkOrder:completeWork` | `WorkOrder` | work_order_id, service_request_id, assignment_id, technician_id, technician_completion_id, policy_decision_id (or null), evidence_ids, completed_at | INTERNAL |
| `CUSTOMER_SIGNED_OFF` | `CustomerSignoff:recordCustomerSignoff` | `CustomerSignoff` | customer_signoff_id, work_order_id, technician_completion_id, signed_off_by_user_id, recorded_for_homeowner, signed_off_at | CONFIDENTIAL |
| `SERVICE_OUTCOME_RECORDED` | `ServiceOutcome:recordServiceOutcome` | `ServiceOutcome` | service_outcome_id, work_order_id, outcome_code, supersedes_outcome_id (or null), recorded_at | INTERNAL |
| `WORK_ORDER_CLOSED` | `WorkOrder:closeWorkOrder` | `WorkOrder` | work_order_id, service_request_id, state `CLOSED`, closed_at | INTERNAL |

The catalog's section 17 minimums are met: the scope events carry the scope version and the previous one where it applies and the approval actor (the technician who confirmed, the homeowner who decided, which is why the two decision events and the sign-off are `CONFIDENTIAL`, the Fulfillment `SERVICE_REQUESTED` precedent); no commercial delta exists (OD-W5-04); completion carries evidence and decision references, never binary evidence.

**Records with no event** (one explicit table; a record absent from it is a `TypeError`, so a new operation cannot ship without deciding its event): `WorkOrder` `beginTechnicianReview`, `recordVisitScheduled`, `recordTechnicianEnRoute`, `recordTechnicianArrived` (Fulfillment publishes the visit facts), `requestScopeChange`, `approveScopeChange`, `rejectScopeChange` (the `ScopeChange` record announces the decision), `resumeApprovedWork`, `openCustomerReview`, `resumeAfterRejection`, `cancelAfterRejection`, `supersedeWorkOrder`; `ScopeVersion` `confirmScope`, `requestScopeChange`; `CompletionEvidence` `requestCompletionEvidenceUpload`, `rejectEvidenceUpload`; `RejectionPathChoice` `recordRejectionPathChoice`. Section 9 names no event for them, and none is invented (A-2). The consequence for a cancelled work order is OD-SVC-004-01 (section 7).

## 4. Decisions

| ID | Topic | Adopted (recommended) option | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Event identity | Section 3. **Lead-adopted** | A market read from Home on every command |
| D-2 | Map from records, never commands | The outbox sink reads the saved rows inside the command's transaction (the `service` schema only, through this domain's repositories) and appends the event the record announces. Child records gain `workOrderId` (optional on `TransitionRecord`, set by every child record). A failing append is never caught: the state change rolls back | Events built in each command |
| D-3 | Payloads | Section 3; strict; no free text. `PART_INSTALLED` carries no make, model or serial: Home Intelligence reads them through a Service Execution query when FIX-VS-008 builds the equipment feed (hand-off H-3) | Copy the part columns into the event (CONFIDENTIAL text on every subscriber's queue) |
| D-4 | Outbox required | `composeServiceApplication` takes a **required** `outbox` (a `TypeError` otherwise), unless a test passes its own sink (`transitions`); `apps/api` and the E2E server pass the bootstrap's one outbox; the route-table stub passes the pending sink explicitly. The pin flips from `PENDING` to `OUTBOX`; `PENDING_TRANSITION_SINK` stays exported for tests only (the FIX-FUL-004 D-17 shape) | Optional outbox (a composition could drop events silently) |
| D-5 | System actors | Registry version 21 appends three consumer actors: `service-execution.technician-assigned`, `service-execution.technician-arrived`, `fulfillment.work-completed` (kind `consumer`). The commands run by a consumer audit and hand over under that actor | One shared actor |
| D-6 | `CreateWorkOrder` actor | Accepts the user (staff route) or the registered `service-execution.technician-assigned` consumer, nothing else (a `TypeError` for any other system actor) | Any system actor |
| D-7 | `TECHNICIAN_ASSIGNED` consumer (H-1; outline A-1) | Runs `CreateWorkOrder` for the event's assignment with an operation id derived from (consumer, event id). The command now decides every refusal before its first write (supersession computed purely, then `prepareWorkOrder` over the list with the superseded rows as they will be). A non-retryable refusal (`SERVICE_OPEN_WORK_ORDER_EXISTS`, `SERVICE_ASSIGNMENT_ENDED`, `SERVICE_ASSIGNMENT_NOT_FOUND`, `REQUEST_CLOSED`) is **acknowledged and recorded for a person** (OD-W5-02; FIX-SVC-003 hand-off): one audit row `work-order.creation-needs-person`, resource the assignment, reason the stable code, actor the consumer, written once per event through an operation key claimed before it (review item 1: derived from the consumer and the event id, in the `WorkOrder` key space under the assignment's id, because no work order exists and a separate aggregate type would need a `service` migration), so a redelivery without the platform marker writes no second row. Only a **pure** refusal is acknowledged (review item 2): one that carries a database cause (a racing creation that lost on the one-open index, translated in `sql.ts`) means the transaction is already aborted, so it is rethrown and the delivery retries cleanly, where the refusal is then pure; a warning log with the code; never a loop, never a silent drop. A port failure is retried. A replay finds the work order by `UNIQUE (assignment_id)` and changes nothing. The catch-up for Wave 4 assignments made before this requirement stays the staff `CreateWorkOrder` route (FIX-SVC-002 D-4): no Development or Staging assignment has published-and-unconsumed events to replay, and a backfill job would read Fulfillment rows it does not own (hand-off H-1) | Treat every refusal as retryable (loops on a decided refusal) |
| D-8 | `TECHNICIAN_ARRIVED` consumer (FIX-SVC-003 hand-off) | Finds the open work order of the event's request whose technician is the event's; none: `skipped` (created later; `ConfirmScope` runs the due moves). Reads the assignment through the Fulfillment port; an ended assignment (or one no longer naming that technician or request): `skipped` (frozen, review M1). No live appointment: treated as `VISIT_NOT_REACHED`. Then `dueVisitMoves`: `DUE` runs the moves in order, each under the version the previous save returned, one operation key per (event, work order); `ALREADY_DONE` and `WORK_ORDER_BEHIND` acknowledge without moving; `VISIT_NOT_REACHED` acknowledges and records it for a person (audit row `work-order.visit-not-reached`). `SERVICE_INVALID_STATE_TRANSITION` is never read as "already done" | Moving one step per event |
| D-9 | `PAYMENT_AUTHORIZED`, `CLAIM_OPENED` | **Not consumed**: both are `pending` with no producer before Wave 6 (outline G-6; the FIX-FUL-004 D-3 ruling: no consumer without a producer). The manifest keeps them (specification section 10); Commerce's FIX-COM-004 and Trust & Risk's FIX-RISK-009 register them, and the consumer is written against the registered payload then (hand-off H-2) | A consumer of an unregistered payload |
| D-10 | The assignment end (G-9; OD-W5-11 option A; FIX-SVC-002 D-16) | **Fulfillment consumes `WORK_COMPLETED`** (`fulfillment.work-completed`) and ends the work order's assignment through its own `endAssignment` operation with the new end reason `WORK_COMPLETED`, in the runner's transaction (fulfillment rows only, ADR-0011 T1 and E1). It acts only when the assignment is live and names the event's request and technician; an assignment already ended (a takeover or cancellation that raced it) is `skipped`. The request stays where it is (`ASSIGNED` or `SCHEDULED`: the Fulfillment machine has no state after `SCHEDULED`, and none is invented). Technician access to customer data ends with it: the brief route and every Service Execution technician route already refuse once the assignment ended (FIX-TECH-006, FIX-SVC-002 D-23). Migration `0062_fulfillment-assignment-end-on-completion.sql` widens `assignments_end_reason_check`; `RECORDABLE_END_REASONS` gains the value; the Fulfillment specification gains a dated amendment. A `WORK_COMPLETED` end never supersedes a work order (rule N reads only `STAFF_TAKEOVER`) | Service Execution calls a Fulfillment command after its own commit (a two-step write ADR-0011 T1 forbids in spirit; a crash between them leaves access open); ending at sign-off (option B, not decided) |
| D-11 | Jobs (section 16; G-7; OD-W5-06, OD-W5-09) | **None of the four is built in Wave 5**; each stays in the manifest's `jobs` list and the governed placeholders are exported and pinned by a test: `CompletionEvidenceValidation`: attach already verifies the stored object (size and type) before `UPLOADED` (FIX-SVC-002 D-17), no source lets a job reject a verified object (FIX-SVC-003 D-10) and abandonment needs a founder period (an upload left pending would otherwise be cut under an offline technician, FIX-TECH-016); `StaleScopeChangeReminder`: OD-W5-06 option A is decided ("no expiry and no automatic outcome: a pending change stays pending and surfaces to a person"); it sets no staleness window, so a reminder job has nothing to act on (the placeholder `STALE_SCOPE_CHANGE_AFTER = unresolved('OD-W5-06')` names option B's window, the founder's numbers; nothing about option A is unresolved), and the decided half "surfaces to a person" is handed to FIX-SVC-005 (H-7); `CustomerSignoffReminder`: OD-W5-09, "the reminder job does not run" (`SIGNOFF_REMINDER_AFTER = unresolved('OD-W5-09')`); `HomeIntelligenceProjection`: a Service Execution job writing Home Intelligence would be a cross-domain write; the feed is the two events, which Home Intelligence consumes in FIX-VS-008 (Wave 7). The runtime contract each must follow when built is in section 5 | Building inert jobs with fixture thresholds (no target exists for their escalation: no `OpsCase` until Wave 8) |
| D-12 | Operation-key retention (FIX-SVC-001 section 7) | Class `service-aggregate-operation` becomes **active**, `{ days: 30 }` (FD-14 statement 8, read as FIX-SUP-004 D-12 and FIX-FUL-004 D-16); the domain exports `SERVICE_AGGREGATE_OPERATION_RETENTION` (accepts only the `retention-expiry` actor; deletes keys recorded at or before the cutoff, one batch); `fixora-worker` binds it | Keep it dark |
| D-13 | Worker composition | `createServiceWorker` (the `./application` entry) returns the two consumers over the same command runtime with the outbox sink. `fixora-worker` composes its Fulfillment port over a Fulfillment instance on the **decision pool** (lookups only, as `apps/api`, P1); the adapter moves into the domain's application entry (`createServiceFulfillmentPort`) so the API and the worker use one mapping (`apps/api` re-exports it under its old name) | A second copy of the adapter in the worker |
| D-14 | Data changes | No `service` migration: the outbox, the consumer marker and `service.aggregate_operations` carry everything. One Fulfillment migration (D-10) | A dedupe table; an exceptions table (the audit row is the record until Operations, Wave 8) |
| D-15 | Specification | Dated amendments in both specifications record the map, the consumers, D-9, D-10 and D-11. No bullet adds an operation or event name (no `**Section 7, ...**`, `**Section 8, ...**` or `**Section 9, ...**` bullet with a code span), so the manifests' command, query and event lists do not move | - |

None of D-1 to D-15 is a Constitution section 31 trigger. No ADR.

**Declared ports (review note).** `manifest.yaml` now declares the five synchronous ports FIX-SVC-002 built (`FulfillmentAssignment`, `FulfillmentRequestParties` on Marketplace Fulfillment; `TechnicianIdentity` on Marketplace Supply; `CompletionEvidencePolicy` = Trust & Risk `EvaluatePolicy`, the one allowed command; `DecidedPolicyValues` = `GetPolicyVersion`), so `ARCH_DOMAIN_CYCLE` sees them; the port graph stays acyclic (no provider declares a port on Service Execution) and the pinned list in `domain-cycle.test.ts` gains them in manifest order.

## 5. Runtime: idempotency, retry, timeout, backoff, terminal failure, Ops escalation (specification section 16)

**Consumers (built).** Idempotency: the platform marker (`consumeOnce`) plus a durable operation key `(aggregate, derived uuid of consumer and event id, subject)`; a redelivery after the marker is gone, or two deliveries at once, change nothing (`UNIQUE (assignment_id)` also holds creation). Retry and backoff: the worker's consumer runner (attempts, exponential backoff and the job timeout of `event-consumer-config.ts`, engineering settings), and the statement timeout of the router's transaction. Terminal failure: a non-retryable domain refusal is acknowledged and recorded for a person (D-7, D-8); a delivery that keeps failing for another reason exhausts the runner's attempts and is recorded by the router's `onExhausted` for an operator (FIX-EVT-004), never acknowledged as done. Ops escalation: the audit rows `work-order.creation-needs-person` and `work-order.visit-not-reached` (actor the consumer, ids and a closed code), read by the named engineer of the OD-W5-02 path, who acts through the Service Execution commands only (`POST /manage/work-orders`, the takeover).

**Jobs (not built, D-11).** For the four jobs the acceptance criterion "each job has a documented idempotency, retry and terminal-failure behaviour and an Ops escalation" is met as this runtime contract, handed on with each job (H-4); the escalation target it names, the minimal Operations action surface of OD-W5-02 option B, does not exist yet (due before invited users). When a founder value arrives, each job must: claim a derived operation id per (job, subject, attempt) so a crashed run replays; run one subject per transaction, bounded by the scheduler's run bound and the statement timeout; back off a failing subject (engineering base and cap from `apps/worker`, never a domain literal); after N consecutive failures record the subject for a person (the Ops surface of OD-W5-02 option B, before invited users) and stop retrying it.

## 6. Test plan (each key rule broken by hand once; results in section 9)

| Acceptance criterion | Test |
| --- | --- |
| Each event is written in the same transaction as its state change | `service-events.integration.test.ts` on PostgreSQL: one outbox row per event-bearing record across the whole lifecycle (create, accept, finding, confirm, start, change requested and approved, change rejected, task, part, evidence, complete, sign-off, outcome, close) with aggregate, actor and payload; a command rolled back after it appended writes no event; a failing append rolls the state change back; a replay appends nothing; a refusal appends nothing; the real outbox validates every payload against its schema |
| Every record is classified | `service-events.test.ts`: every (aggregate, operation) the operations and commands can produce is in the table; every event of section 9 is announced by at least one record; the no-event records are exactly section 3's |
| Payload contracts | `service-events.contract.test.ts`: fifteen contracts load; examples validate; a missing or extra field is refused; builders pass the real outbox validation; no free-text property in any schema; classification sets |
| Duplicate delivery changes nothing | `consumers.integration.test.ts`: each consumer through `consumeOnce` twice, concurrently, and again with the marker deleted (operation key); Fulfillment's `fulfillment.work-completed` the same in the Fulfillment suite |
| Creation by the consumer | `consumers.integration.test.ts`: creates the work order (and supersedes after a takeover); an open work order in progress: one audit row, acknowledged, nothing else written (no supersession committed); an ended assignment: recorded, acknowledged; Fulfillment down: retried (throws) |
| Arrival | `consumers.integration.test.ts`: a work order at `SCOPE_CONFIRMED` moves to `ARRIVED` through `SCHEDULED` and `EN_ROUTE`; behind: unchanged; ended assignment: unchanged; not reached: audit row |
| The assignment-end hand-off is closed | Fulfillment `consumers.integration.test.ts`: `WORK_COMPLETED` ends the live assignment with `WORK_COMPLETED`, a replay or an already-ended assignment changes nothing, another technician's or request's event changes nothing; the schema suite holds the vocabulary equal to the widened check |
| Each job has a documented runtime and an Ops escalation | Section 5; `deferred.test.ts` pins the two placeholders and that no Service Execution job is scheduled by the worker |
| Retention | `retention.integration.test.ts` (only `retention-expiry` may expire; keys older than the cutoff go, newer stay), the worker `bindings.test.ts`, the registry contract test |
| Composition | `application.contract.test.ts` (outbox required; the sink kind), `apps/api` composition test (OUTBOX), worker bootstrap (consumer names, class count) |

## 7. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-SVC-004-01 (new)** | A work order cancelled after a rejected scope change (`ConfirmRejectionPath`, CANCEL) publishes no event (section 9 names none) and nothing ends its Fulfillment assignment: may the catalog gain a `WORK_ORDER_CANCELLED` fact that Fulfillment consumes to end the assignment (with an end reason), or does the person who confirmed the cancel end it through the existing takeover? | No event is invented. The assignment stays live until a person acts: the person confirming the cancel is the OD-W5-02 engineer, who uses the existing Fulfillment takeover or cancellation. Registered in `docs/execution/wave-5/founder-decisions-needed.md` |
| OD-W5-06 (decided A; values open) | Stale scope-change window and reminder | `StaleScopeChangeReminder` not built; `unresolved('OD-W5-06')` |
| OD-W5-09 (decided C) | Sign-off reminder | `CustomerSignoffReminder` not built; `unresolved('OD-W5-09')` |
| OD-W5-11 (decided A) | Assignment end at completion | Built (D-10). The after-completion access period (OD-W4-09) stays none |

Nothing is invented.

## 8. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Catch-up of Wave 4 assignments made before this consumer existed: the staff `CreateWorkOrder` route through the audited script (FIX-SVC-002 D-4); no automated backfill | OD-W5-02 engineer; FIX-VS-005 |
| H-2 | `PAYMENT_AUTHORIZED` and `CLAIM_OPENED` consumers, against the registered payloads | FIX-COM-004, FIX-RISK-009 (Wave 6) |
| H-3 | The equipment facts of an installed part (make, model, serial) for the Digital Twin: a Service Execution query keyed by `installed_part_id`, read by the Home Intelligence consumer of `PART_INSTALLED` | FIX-VS-008 (Wave 7) |
| H-4 | The four jobs (D-11) with the founder's values | the requirement that receives OD-W5-06 B, OD-W5-09 B or FIX-VS-008 |
| H-5 | After completion the Fulfillment request stays `ASSIGNED` or `SCHEDULED` (the visit's appointment `ARRIVED`) with no live assignment: the machine has no later state. Consequences today: the homeowner can still cancel the request (it finds no assignment to end); a replayed `AssignTechnician` answers not found; the staff takeover answers `ASSIGNMENT_ENDED`. A request state after the visit is a specification change | Fulfillment owner |
| H-6 | OD-SVC-004-01 | founder |
| H-7 | OD-W5-06 option A's decided half "a pending change stays pending and surfaces to a person" has no job (D-11): written into `docs/requirements/wave-5/FIX-SVC-005.md` as a dated acceptance note (the OD-W5-02 path finds every pending scope change; the forced-failure test includes one) | FIX-SVC-005 |
| H-8 | After `CompleteWork` the assignment ends when the consumer runs, so every technician read of the work order is then refused: the technician screen must not poll the work order after completing it (show the completion answer the command returned) | FIX-TECH-012 |
| H-9 | The E2E control server composes only the property-created consumer, so browser proofs do not see automatic work-order creation; the slice must drive or wait for the TECHNICIAN_ASSIGNED consumer (or keep creating through the staff route) | FIX-VS-005 |

## 9. Completion record

Built on `req/FIX-SVC-004-service-events` from `0a8b7acf`, not pushed. Review tier HIGH is next; the reviewer reads D-7, D-10 and D-11 (the judgment calls) and section 7.

### What changed

- **Contracts.** Fifteen schemas and fifteen example files under `contracts/events/service-execution/`; the fifteen registry entries `pending -> registered` (three CONFIDENTIAL, twelve INTERNAL); the system-actor registry version 20 -> 21 (41 -> 44 entries: `service-execution.technician-assigned`, `service-execution.technician-arrived`, `fulfillment.work-completed`), mirrored in `platform/events/src/actors.ts`; payload types in `@fixora/event-types` (`service-execution.ts`).
- **Service Execution.** `service-events.ts` (builders), `outbox-sink.ts` (the record table, required outbox), `consumers.ts`, `retention.ts`, `deferred.ts`, `operation-ids.ts`; `TransitionRecord.workOrderId` on child records; `CreateWorkOrder` takes the consumer actor and decides every refusal before its first write; the operation repository gains `expireOperations` and `oldestOverdueOperation`; `createServiceWorker` and `createServiceFulfillmentPort` on the `./application` entry; the boundary allowlist gains the event packages.
- **Marketplace Fulfillment.** End reason `WORK_COMPLETED` (vocabulary, `endAssignment` rule, precondition `REQUEST_NOT_ASSIGNED`), consumer `fulfillment.work-completed`, manifest `consumes` + `WORK_COMPLETED`, migration `0062_fulfillment-assignment-end-on-completion.sql`.
- **Platform retention.** `service-aggregate-operation` active, 30 days.
- **Apps.** `apps/api` passes the outbox to the Service Execution composition (bootstrap, test harnesses, E2E server; the route-table stub passes the pending sink); the adapter now forwards to the domain's port. `apps/worker` composes the two consumers over a Fulfillment instance on the decision pool and binds the retention class.
- **Docs.** This record; dated amendments of 2026-11-24 in both specifications; the Wave 5 register (OD-SVC-004-01, section 1 item 7, the closed hand-off); the requirement IN PROGRESS; the domain, retention and event READMEs.

### Every place the migration placeholder appears

The migration is `platform/database/migrations/0062_fulfillment-assignment-end-on-completion.sql`, numbered 0062 by the lead at merge (it was built under a placeholder name).

### Deviations from the plan

- D-7: the reorder of `CreateWorkOrder` is structural hardening; the one-open-work-order index already made the half-write unreachable (break-by-hand row 9 is therefore an equivalent mutant).
- The VS-004 Part 1 suite runs a real `fixora-worker` process, so the TECHNICIAN_ASSIGNED consumer now creates the work orders that suite used to create through the staff route: the suite waits for the consumer and then expects the staff route to return the same work order unchanged (200), which is end-to-end proof of D-7 through Redis and BullMQ; hop 7a admits the consumer's `WORK_ORDER_CREATED` (system actor, same correlation) on the accept hop only.

DONE only by the reconciliation after merge to `main`. After merge: the Fulfillment migration applies on Development and Staging (one CHECK replaced, no row touched); the worker deploy starts the two consumers and the retention class.

### Validation (local PostgreSQL 16 `fixora_test_svc004`, Redis database 7)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | up to date after the lockfile importer was edited by hand (see the hand-back: one supply-chain re-verification fetched registry metadata) |
| `pnpm build` / `lint` / `format:check` / `typecheck` | 54/54; clean; clean; clean |
| `pnpm test:architecture` | 31 passed |
| `pnpm run db:validate` | OK, 62 migrations (with the local rename to 0062) |
| `pnpm run contracts:validate` | OK, 214 operations, artefacts current (no route added) |
| `pnpm run test:contract` | 46/46 tasks |
| `pnpm run events:validate` | OK, 180 catalogued types, 103 registered contracts (88 before) |
| `pnpm run workspace:test` | 1424 passed |
| planning docs | OK (147 files) |
| whole unit step (`turbo run test --concurrency=1`) | 78/78 tasks; Service Execution 267, Fulfillment 332, `apps/api` 1003, `apps/worker` 94, platform-retention 61, platform-events 54, architecture library 219 |
| Service Execution integration | 11 files, 106 tests (FIX-SVC-004's: events 4, consumers 12, retention 4) |
| Fulfillment integration | 23 files, 414 tests |
| `apps/worker` integration | 12 files, 73 tests (the bootstrap file's two retention-summary pins failed first, updated, then 7 of 7 alone) |
| `apps/api` integration | every `startIdentityApi` suite (66 files): 64 passed, 2 hook timeouts under load, which passed alone (19 of 19); `vs-004-book-match-dispatch` 22 of 22 after the D-7 update; `bootstrap` passed |

### Break-by-hand (each rule broken once, the named suite run, the file restored)

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | The sink swallows a failing append | `service-events.integration`: atomicity, a failing append |
| 2 | `startWork` classified as no event | `service-events.contract`: the two table tests |
| 3 | The finding event carries the description | `service-events.contract`: the finding builder |
| 4 | `SERVICE_OPEN_WORK_ORDER_EXISTS` not acknowledged | `consumers.integration`: open work order in progress |
| 5 | The arrival operation key ignored | `consumers.integration`: VISIT_NOT_REACHED once |
| 6 | The arrival ignores an ended assignment | `consumers.integration`: an ended assignment freezes |
| 7 | `CreateWorkOrder` accepts any system actor | `consumers.integration`: D-6 |
| 8 | The composition falls back to the pending sink | `application.contract`: D-4 |
| 9 | The refusal decided over the old list (before the reorder) | **not caught: equivalent mutant**, the one-open index makes it unreachable (section 9 deviations) |
| 10 | The retention actor check removed | `retention.integration` |
| 11 | Fulfillment ends another technician's assignment | Fulfillment `consumers.integration`: D-10 |
| 12 | `WORK_COMPLETED` legal from `CANCELLED` | Fulfillment `assignment-operations.test` |
| 13 | The migration leaves `WORK_COMPLETED` out of the CHECK | Fulfillment `schema.integration`: vocabulary equals CHECK |
| 14 | The jobs-not-built list drifts from the manifest | `deferred.test` |
| 15 | A decision event loses its approval actor | `service-events.contract`: approved and rejected builders |
| 16 | The worker composes no Service Execution consumer | worker `bootstrap.integration` |
| 17 | The worker binds no `service-aggregate-operation` | worker `bindings.test` |

16 of 17 caught; one equivalent mutant.

## Review record (tier HIGH, one independent reviewer, 2026-11-25)

No Blocker, no Major, five Minors and notes; verdict mergeable after fixes. Each cited fact was checked before the change. The lead pushed the branch as draft PR #418 with `origin/main` merged and the migration numbered `0062` (`0062_fulfillment-assignment-end-on-completion.sql`); the "placeholder" lines of section 9 describe the branch before that.

| Item | Finding | Outcome |
| --- | --- | --- |
| 1 | The needs-person audit row was held only by the platform marker | Confirmed. An operation key derived from (consumer, event id) is claimed before the row (D-7). Test: a redelivery without the marker leaves one row |
| 2 | A refusal translated from a constraint was acknowledged in an aborted transaction (the audit insert would fail with 25P02) | Confirmed. Only a pure refusal (no database cause) is acknowledged; a caused one is rethrown and retried. The comment is corrected. Test: two assignments of one request race through a barrier, five rounds; the loser rejects with `SERVICE_OPEN_WORK_ORDER_EXISTS` carrying its cause, the retry acknowledges and records once, one work order |
| 3 | `maxItems: 1000` on `evidence_ids` invented a count | Confirmed and removed. No platform event rule requires an array bound (other registered arrays carry none); recorded in `contracts/events/README.md` with OD-SVC-002-01 |
| 4 | OD-W5-06 misquoted; the decided "surfaces to a person" had no carrier | Confirmed. `deferred.ts` and D-11 quote the decided text and say the job is not built because option A has no staleness window; hand-off H-7 and a dated acceptance note in FIX-SVC-005's requirement file carry the surfacing; section 5 says the jobs criterion is met as the runtime contract and handed on, and that its escalation target (OD-W5-02 option B) does not exist yet |
| 5 | The VS-004 hop 7a only allowed the consumer's event | Confirmed. 7a now waits for and asserts exactly one `WORK_ORDER_CREATED` under the accept's correlation, by the consumer actor, caused by the `TECHNICIAN_ASSIGNED` event (causation continuity). The staff route's supersession branch is still covered end to end by `apps/api/src/service-routes.integration.test.ts`, "FIX-FUL-008 D-11 against the REAL Fulfillment lookup: superseded only after the staff takeover and a reassignment made after the end" (run in the sweep, passed) |
| Notes | CONFIDENTIAL reason; registry descriptions; H-5; FIX-TECH-012 polling; undeclared ports; E2E server consumers | README cites the FIX-FUL-004 D-5 precedent (classification kept); the three v21 descriptions name the audit and outbox rows; H-5 extended; H-8; ports declared (above); H-9 |

### Review round: break-by-hand

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 18 | The needs-person record not keyed per event | `consumers.integration`: open work order in progress (the marker-less redelivery) |
| 19 | A refusal with a database cause acknowledged | `consumers.integration`: review item 2 race |
| 20 | A declared port dropped from the manifest | `domain-cycle.test` |

3 of 3 caught.

### Review round: validation (local PostgreSQL 16 `fixora_test_svc004`, Redis database 7)

build, lint, format, typecheck clean; `test:architecture` 31; `contracts:validate` 214 operations; `test:contract` 46/46; `events:validate` 180 / 103; `db:validate` 62 migrations; `workspace:test` 1424; planning docs 147 files. Whole unit step 78/78 tasks (Service Execution 267, Fulfillment 332, `apps/api` 1003, `apps/worker` 94, architecture library 219). Integration: Service Execution 11 files 108 tests (consumers 14), Fulfillment 23 files 414, `apps/worker` 12 files 73, `apps/api` `vs-004-book-match-dispatch` and `bootstrap` 2 files 25. Pins moved in this round: the declared port list of `domain-cycle.test.ts` + 5 (Service Execution, manifest order). No route, event, consumer, permission or retention count moved.
