# FIX-FUL-008 - Phase 1 Plan and Implementation Record (the suspended-assignee rule and the staff takeover: GAP-1, GAP-2)

**Requirement:** `docs/requirements/wave-4/FIX-FUL-008.md` (Wave 4, sequence 20 of 22, P0; owner `marketplace-fulfillment`). Review tier **HIGH** (authorization, a staff power action that ends a technician's assignment, a migration, an event contract change, a change in Service Execution).
**Branch / worktree:** `req/FIX-FUL-008-gap1-gap2`, `/Users/nawaz/projects/fixora-ful008`, from `req/FIX-FUL-007-visit-read-model` (`3e62b40c`: `main` plus FIX-SUP-006 and FIX-FUL-007, both in review and merging today).
**Builder's brief:** `docs/execution/wave-4/exit-readiness-plan.md` section 2.7 (gap G-10); founder round 17 (the rule); founder round 20 (D-1 approves the row, D-6 lead-adopted: build it now).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, **lead-adopted**, and the plan was implemented at once. No founder, legal or commercial value is set. Two register items are raised (section 7): **OD-FUL-008-01** (a takeover while the technician is on the way or has arrived; fails closed) and **OD-FUL-008-02** (the takeover joins the 15-minute list; founder ratification, the stricter rule applies).
**Migration:** one expand migration in the `fulfillment` schema, `00XX_fulfillment-assignment-end-reason.sql` (placeholder number; the lead allots it at merge). **Permission:** none new (the takeover is authorised by the existing `dispatch.assign`, D-4).

## 1. Understanding

### 1.1 The founder's words (round 17, quoted exactly)

- **GAP-1 — a suspended assignee may not progress the visit.** "Every technician progress route (schedule, reschedule, cancel, en-route, arrived) refuses a non-`ACTIVE` assignee with the proof the diagnostic-brief route already uses; the frozen visit surfaces to a person through the OD-W5-02 exception path."
- **GAP-2 — staff takeover is one audited edge.** "A new staff transition from `ASSIGNED`/`SCHEDULED` to `MANUAL_DISPATCH` (actor and reason recorded; the assignment and open offers withdrawn), after which the already-proven person-resolves path (`assignTechnician`) completes the takeover. A Marketplace Fulfillment specification amendment, wording closed at the consuming plan."
- "The two `test.fails` pins in the FIX-VS-004 suite flip to matrix rows when these are built. The rest of OD-W4-10 (cancellation, no-show, unfulfilled requests) stays open with counsel."
- **Rule N (addendum of 2026-11-24, OD-SVC-003-01 option N):** "A superseded work order is closed (`CANCELLED`) only as a consequence of Fulfillment having already ended its assignment through the GAP-2 staff takeover decided above (after which `assignTechnician` creates a new assignment), and only before `IN_PROGRESS`."

### 1.2 Facts from the code (branch base `3e62b40c`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | The brief route's proof: the caller holds the live assignment (`getAssignment`) **and** the assignee's Supply row has status exactly `ACTIVE` (`activeTechnicianIdsOfUser`, composed in `apps/api` over the Supply facade's `techniciansOfUser`); every other case answers the one `403 FULFILLMENT_ACTOR_NOT_PERMITTED` | `apps/api/src/routes/fulfillment.ts` `proveActiveAssignee`; `bootstrap.ts` |
| F2 | The five technician progress commands identify the caller with `requireOwnTechnician` over the identity port's `techniciansOfUser`, which returns the user's **working** rows (`ACTIVE` or `SUSPENDED`): a suspended assignee passes. A row that is not working (removed, inactive) is not returned at all, so it is already refused | `application/commands/runtime.ts`, `ports/technician-identity.ts`, Supply `findWorkingTechniciansOfUser` |
| F3 | H-7: `locate` (reschedule, cancel, en route, arrived) never checks that the appointment's assignment is live; the en-route and arrived pure rules refuse an ended assignment (`ASSIGNMENT_ENDED`), reschedule too, but `cancelAppointment` does not (it is the cleanup move of A-1), so a displaced technician could cancel a cancellable appointment of an assignment that ended | `appointment-commands.ts` `locate`; `appointment-operations.ts` |
| F4 | Exactly **one** path ends an assignment today: `CancelServiceRequest` (`request-commands.ts`), through `endAssignment`, which is legal only on a `CANCELLED` request. No reason is stored (migration 0041: "No end reason is stored") | `assignment-operations.ts`, `request-commands.ts`, `0041_fulfillment-foundation.sql` |
| F5 | The request machine has no row out of `ASSIGNED`/`SCHEDULED` other than `scheduleRequest` and `cancelRequest`; `escalateManualDispatch` and `assignTechnician` answer `409 FULFILLMENT_INVALID_STATE_TRANSITION` from `SCHEDULED` (the GAP-2 pin) | `transitions.ts`; `vs-004-book-match-dispatch.integration.test.ts:1647` |
| F6 | The appointment machine cancels only `UNSCHEDULED`, `SCHEDULED` and `CONFIRMED`; `EN_ROUTE` and `ARRIVED` have no cancel move (FIX-FUL-003 D-5) | `transitions.ts` |
| F7 | No event is published when an assignment ends (specification amendment of 2026-11-14: "No event is published for ... the end of an assignment"). `MANUAL_DISPATCH_REQUIRED` v1 is published on every move into `MANUAL_DISPATCH`, with `reason_code` = the decision record's first code, pattern-checked (`^[A-Z][A-Z0-9_]{0,63}$`), not an enum; the schema is `additionalProperties: false`; the event has no consumer | `outbox-sink.ts`, `contracts/events/marketplace-fulfillment/manual_dispatch_required.v1.schema.json` |
| F8 | The event catalog: "Compatible additive payload changes MAY remain same version if consumers tolerate unknown optional fields." There are no minor versions (`event_version` is an integer) | `docs/05-platform/canonical-event-catalog.md` section 5 |
| F9 | A suspension is flagged by the `TECHNICIAN_SUSPENDED` consumer (decision `ASSIGNED_TECHNICIAN_UNAVAILABLE`), and `ListOpenDispatchExceptions` lists an `ASSIGNED`/`SCHEDULED` request whose live assignee was flagged after the assignment; a `MANUAL_DISPATCH` request is always listed | `consumers.ts`, `queries.ts`, `job-repository.ts` |
| F10 | Service Execution's supersession uses the INTERIM predicate (the old assignment ended AND the request's live assignment is a different one made at or after that end), in the pure `supersedeWorkOrder` and copied by hand in `CreateWorkOrder`; its port `AssignmentContext` has `endedAt` and no reason | `domains/service-execution/src/domain/state-machines/work-order-operations.ts`, `application/commands/staff-commands.ts`, `application/ports/fulfillment.ts` |
| F11 | The dispatch staff routes are staff routes (two factors, 8-hour session) and not power actions (FIX-FUL-002 lead ruling 15); the requirement says the takeover "needs a dispatch staff permission and a recent sign-in" | `routes/fulfillment.ts`, `http/staff-access.ts`, `staff-routes.test.ts` |
| F12 | `visitAllowance` is the one place that decides the visit words (FIX-FUL-007 section 2, H-3); `can_schedule` on `ListMyAssignments` asks `openAppointment` | `application/queries/visit-allowance.ts`, `queries.ts` |
| F13 | Pinned counts measured on this branch before the change: Fulfillment matrix **29** rows, published operations, API routes and power actions as the suites pin them (section 8 records old and new) | the suites named in section 8 |

## 2. What is built

**GAP-1.** A new port read `activeTechniciansOfUser` (the user's technician rows whose Supply status is exactly `ACTIVE`, the brief's proof, composed once in `apps/api` and shared by the brief route and the commands) and one runtime check `requireOwnActiveTechnician`. `ScheduleAppointment`, `RescheduleAppointment` (technician side), `CancelAppointment` (technician side), `MarkTechnicianEnRoute` and `MarkTechnicianArrived` refuse a non-`ACTIVE` assignee with the same `403 FULFILLMENT_ACTOR_NOT_PERMITTED` as a stranger, an unknown appointment and a displaced technician (byte-identical; no oracle). H-7: the technician side of `locate` also refuses an appointment whose assignment has ended. The visit words: `allowedVisitActions` receives the assignee's standing and lists no technician word for a non-`ACTIVE` assignee, through the same pure predicate the commands call (`assigneeMayAct`); `can_schedule` follows it. The frozen visit stays listed for a person (F9) and is resolved by the takeover.

**GAP-2.** `TakeOverServiceRequest`, `POST /api/v1/manage/service-requests/{requestId}/take-over` (operation `takeOverServiceRequest`), body `{ "expected_version": n, "reason_code": "..." }`. In one transaction: the request moves `ASSIGNED|SCHEDULED -> MANUAL_DISPATCH` (new operation `takeOverAssignment`, two table rows) under the version read; every open offer is withdrawn; the live assignment ends with end reason `STAFF_TAKEOVER`; every cancellable appointment (`UNSCHEDULED`, `SCHEDULED`, `CONFIRMED`) is cancelled by the system move; one `MANUAL_DISPATCH` decision (`STAFF_TAKEOVER`, then the staff reason) and one manual dispatch attempt are recorded; one audit row (actor, authority, bounded reason, before and after ids and states); events through the outbox: `MANUAL_DISPATCH_REQUIRED` (reason `STAFF_TAKEOVER`, with the ended assignment and its end reason) and `APPOINTMENT_CANCELLED` per cancelled visit. Then `assignTechnician` (unchanged) assigns another technician under the same eligibility check.

**End reason.** A closed vocabulary on the assignment (`REQUEST_CANCELLED`, `STAFF_TAKEOVER`, and `UNRECORDED` for rows ended before the column existed), stored by an expand migration, written by both ending paths, exposed on `lookups.assignmentContext` (`endReason`), on the staff assignment answers (`end_reason`) and on `MANUAL_DISPATCH_REQUIRED` (`assignment_end_reason`, optional). Service Execution's supersession narrows to `STAFF_TAKEOVER` (D-11).

## 3. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | What "non-`ACTIVE`" means (GAP-1) | Exactly the brief's proof: the assignee's Supply row status is `ACTIVE`; read through a new identity-port method composed once from the Supply facade (`activeTechnicianIdsOf` in `apps/api/src/composition/fulfillment.ts`), so the brief route and the commands share one composition. An eligibility block on a row that stays `ACTIVE` is not part of the founder's proof and is not refused by these routes (the request is flagged and staff take it over, D-2); recorded, not invented | Refusing on Trust & Risk eligibility blocks too (wider than the ruling's proof); checking in the routes only (the command is the authority: a worker or a replay could bypass a route) |
| D-2 | The refusal, and where the proof runs | The founder named "the proof the diagnostic-brief route already uses", so the five routes take it **at the route, before the organization is named** (the brief's `assigned` gate for `scheduleAppointment`; a new `active-appointment` gate for the four appointment routes: `appointmentAssignee` proves the caller owns the row of the appointment's LIVE assignment, then the row must be `ACTIVE`), **and again in the command** inside its transaction (`locate` and `scheduleAppointment`). Every non-assignee therefore meets the one `403 FULFILLMENT_ACTOR_NOT_PERMITTED`, byte for byte: an unknown visit, a homeowner, a user with no technician row, a colleague, another company's technician, the displaced technician and a suspended assignee (lesson 1). Before this change an unknown visit or another company's technician met `AUTH_FORBIDDEN` on these routes and a colleague `FULFILLMENT_ACTOR_NOT_PERMITTED` (the FIX-FUL-005 matrix pinned that split); the matrix and the VS-004 rows now compare all of them | A distinct `FULFILLMENT_ASSIGNEE_SUSPENDED` (an oracle on another person's standing to a colleague); the check in the commands only (keeps the `AUTH_FORBIDDEN` / `ACTOR_NOT_PERMITTED` split, which lesson 1 forbids) |
| D-3 | H-7 (assignment liveness) | The technician side of `locate` refuses an appointment whose assignment has ended (same 403). The homeowner side is unchanged (the requester may still cancel a cleanup visit; a takeover leaves none cancellable) | Leaving it to the pure rules (cancel has no liveness rule by design) |
| D-4 | Who may take over | Platform staff holding `dispatch.assign` (held by `platform_admin`, as for `assignTechnician`): a takeover is the first half of a reassignment that only an assigner can complete. Staff rules (two factors, 8-hour session) **and a power action** (a sign-in within 15 minutes), as the requirement says; OD-FUL-008-02 records the list grown by one (the FIX-SUP-006 precedent) | A new key `dispatch.takeover` (a Customer & Identity migration and a census change for the same holder); not a power action (the requirement asks for a recent sign-in) |
| D-5 | From which states | The request in `ASSIGNED` or `SCHEDULED` with a live assignment (round 17); `expected_version` must equal the request's version (`VERSION_CONFLICT` otherwise; the staff list carries `version`). A live appointment in `EN_ROUTE` or `ARRIVED` refuses with `409 FULFILLMENT_PRECONDITION_NOT_MET` (`VISIT_UNDER_WAY`; the code's catalogued status is 409) and writes nothing: the appointment machine cannot cancel it (F6), and ending the assignment under a visit in progress is undecided (OD-FUL-008-01, fails closed). Any other state is `409 FULFILLMENT_INVALID_STATE_TRANSITION` from the table | Adding `EN_ROUTE|ARRIVED -> CANCELLED` (contradicts FIX-FUL-003 D-5; a value of OD-W4-10); ending the assignment and leaving the visit live (an orphan visit the homeowner still sees) |
| D-6 | The reason | A closed-shape code (`^[A-Z][A-Z0-9_]{0,63}$`), the `EscalateManualDispatch` precedent; no list is invented (none is decided). Recorded on the audit row and as the decision's second code; the decision's first code is the closed `STAFF_TAKEOVER`, so the dispatch list and the event say why the request is back with a person | A provisional reason list (a value nobody decided); free text (forbidden in audit and events) |
| D-7 | Offers, appointment, access | Open offers are withdrawn (`withdrawOffer`, reason `REQUEST_TAKEN_OVER`); the assignment ends (`STAFF_TAKEOVER`); each cancellable appointment is cancelled by the pure `cancelAppointment` and publishes `APPOINTMENT_CANCELLED`; no `fulfillment_decisions` row is written for the appointment beyond the request's decision. Access: every technician read and command proves a **live** assignment (FIX-FUL-007 D-5, D-3 here), so the displaced technician reads and does nothing from the next call; the brief closes the same way. The displaced technician's admission is not withdrawn: re-assigning them passes the same eligibility check as anyone (round 17: "eligibility is checked again, never waived") | Withdrawing the admission (no source asks; eligibility already decides) |
| D-8 | The state edge | A new request operation `takeOverAssignment`, rows `ASSIGNED -> MANUAL_DISPATCH` and `SCHEDULED -> MANUAL_DISPATCH`, distinct from `escalateToManualDispatch` (the founder's "new staff transition"; escalation keeps its rows, so the automated paths can never end an assignment). `endAssignment` gains the reason: `REQUEST_CANCELLED` requires a `CANCELLED` request, `STAFF_TAKEOVER` a `MANUAL_DISPATCH` request (the takeover's own move, saved first) | Widening `escalateToManualDispatch` (the worker and the matching job would gain an edge that ends assignments) |
| D-9 | The end reason in storage | `fulfillment.assignments.end_reason text`, check `IN ('REQUEST_CANCELLED','STAFF_TAKEOVER','UNRECORDED')`, check `(ended_at IS NULL) = (end_reason IS NULL)`, fixed once set (the guard function is replaced to add it). Existing ended rows get `UNRECORDED`: the code shows only a cancellation ever ended one, but nothing recorded why, and Staging rows may have been touched by hand during proofs, so no reason is guessed. The commands never write `UNRECORDED` | Backfilling `REQUEST_CANCELLED` from the request state (a guess); leaving old rows null (breaks the pairing check and every reader) |
| D-10 | The event | `MANUAL_DISPATCH_REQUIRED` stays **v1** with two new **optional** payload fields, present only when the move ended an assignment: `ended_assignment_id` (uuid) and `assignment_end_reason` (enum `STAFF_TAKEOVER`); `reason_code` is `STAFF_TAKEOVER`. Catalog section 5 allows a compatible additive change in the same version; the event has no consumer (F7), so none can be broken. Schema, examples, payload type and registry text updated. No new event: the specification names no assignment-ended event and none is invented (amendment of 2026-11-14) | A v2 (breaking-change machinery for an additive field); a new `ASSIGNMENT_ENDED` event (not in section 9; the cancellation path would then need one too) |
| D-11 | Service Execution | `AssignmentContext` (the port) gains `endReason: string \| null`; the composition passes Fulfillment's `endReason` through. `supersedeWorkOrder` refuses unless the end reason is `STAFF_TAKEOVER` (new precondition `ASSIGNMENT_NOT_TAKEN_OVER`), keeping the reassignment check (round 17: "after which `assignTechnician` creates a new assignment"). `CreateWorkOrder` no longer copies the predicate: it asks the pure rule for each open supersedable work order and supersedes exactly those it accepts (lesson 7). Specification amendment and plan note lose "interim". Service Execution imports nothing of Fulfillment: the value is a string fact of its own port | Keeping the interim predicate (wider than the founder's words) |
| D-12 | The words (GAP-1) | `VisitViewer.standing` (`ACTIVE` or `NOT_ACTIVE`, technician side; the homeowner side is unaffected) passed by every technician read: the single read and the two lists read `activeTechniciansOfUser` once, outside the Fulfillment read transaction (FIX-FUL-007 D-14), and `allowedVisitActions` returns no technician word unless `assigneeMayAct(standing)`, the predicate the commands call. `can_schedule` is `openAppointment` accepts **and** `assigneeMayAct`. The contract does not change (a word disappears) | A second rule in the query (drift); a list-time permission trick (the allowance is the one place) |
| D-13 | Takeover answer | `200` with `{ request, ended_assignment, cancelled_appointment_ids }`: the request (state `MANUAL_DISPATCH`, version) and the ended assignment as staff see it (`StaffAssignmentResponse` with `ended_at` and `end_reason`) and the cancelled visits. An idempotent replay answers the same (the FIX-API-003 key); a second takeover with a new key meets `409` (no live assignment: the request is `MANUAL_DISPATCH`) | Returning only the request (the end reason is the point of the read) |

None of D-1 to D-13 is a Constitution section 31 trigger: one new state edge recorded by a specification amendment (the founder ordered the amendment), one expand migration, an additive optional event field allowed by the catalog, no new permission and no new dependency. The Service Execution change stays inside its declared port.

## 4. Contract

- **New route** `POST /api/v1/manage/service-requests/{requestId}/take-over`, `takeOverServiceRequest`, `dispatch.assign`, staff, power action, idempotency key required. Body (closed): `expected_version` (integer >= 1), `reason_code` (pattern). Answers: `200 TakeOverServiceRequestResponse`; `400 FULFILLMENT_REQUEST_INVALID`; `401` staff rules and `AUTH_RECENT_SIGN_IN_REQUIRED`; `403 AUTH_FORBIDDEN`; `404 FULFILLMENT_SERVICE_REQUEST_NOT_FOUND` (staff only: an unknown request); `409 VERSION_CONFLICT`, `FULFILLMENT_INVALID_STATE_TRANSITION`, `FULFILLMENT_PRECONDITION_NOT_MET` (`VISIT_UNDER_WAY`); `400 EXPECTED_VERSION_*` from the pipeline (the route declares `concurrency: 'expected-version'`).
- **New schemas:** `TakeOverServiceRequestRequest`, `TakeOverServiceRequestResponse`, `StaffAssignmentResponse` (the assignment as staff see it, with `end_reason`; `AssignTechnicianResponse.assignment` now refers to it, the same fields plus `end_reason`).
- **Changed refusals (D-2):** on `scheduleAppointment`, `rescheduleAppointmentAsTechnician`, `cancelAppointmentAsTechnician`, `markTechnicianEnRoute` and `markTechnicianArrived`, every non-assignee now answers `403 FULFILLMENT_ACTOR_NOT_PERMITTED` (no `AUTH_FORBIDDEN` before the proof). Both codes were already declared; no published code was added or removed.
- **Additive:** `AssignTechnicianResponse.assignment.end_reason` (nullable enum).
- **Event:** `MANUAL_DISPATCH_REQUIRED` v1 gains two optional fields (D-10).

## 5. Test matrix mapped to the acceptance criteria

| AC | Test | Suite |
| --- | --- | --- |
| A suspended assignee is refused on all five routes and sees no buttons | 6b: the suspended assignee is refused on schedule, reschedule, cancel, en route and arrived with `403 FULFILLMENT_ACTOR_NOT_PERMITTED`, the same bytes as a colleague; nothing written; the single read lists no word and the job says `can_schedule: false` | `apps/api/src/vs-004-book-match-dispatch.integration.test.ts` |
| | 2e and 2f: a homeowner, a stranger, a colleague and another company's technician meet the same bytes on schedule and en route (D-2) | same |
| | every non-assignee kind meets `FULFILLMENT_ACTOR_NOT_PERMITTED` on the five routes, an unknown visit too (the five rows join the "proven first" set) | `apps/api/src/fulfillment-matrix.integration.test.ts` |
| | the command layer: for `SCHEDULED`, `CONFIRMED` and `EN_ROUTE`, every action refused and nothing written, no word on the single read or the list; byte-identical refusals of suspended, displaced, stranger and unknown; schedule refused and `can_schedule` false while suspended, both back when ACTIVE; one standing read per read, never inside the read transaction | `domains/marketplace-fulfillment/src/application/commands/visit-allowance.integration.test.ts` |
| | the pure rule: the property test grew a standing dimension (262,144 checks, twice the FIX-FUL-007 count) and the H-7 liveness rule; the commands' predicate `assigneeMayAct` | `domain/state-machines/visit-allowance.test.ts` |
| | browser, **unmocked** (no `page.route`): the technician's visit page shows "I'm on my way"; after the real `suspendTechnician` route it shows the visit with no action ("No change can be made from here.") and a press is refused 403; after the real takeover route the page is refused ("not available to you") and the job is gone from the list | `tests/e2e/src/specs/ful-008-takeover.spec.ts` (technician project) |
| Staff take over a `SCHEDULED` flagged request and assign another eligible technician | 6c: listed with its version, escalate still refused from `SCHEDULED`, `takeOverServiceRequest` 200 (`MANUAL_DISPATCH`, `STAFF_TAKEOVER`, the visit cancelled, events), the displaced technician refused on the visit, the brief and cancel, `assignTechnician` 200 to another ACTIVE eligible technician, the audit row (actor, reason, authority) | `vs-004-book-match-dispatch.integration.test.ts` |
| | the command: states, version, `VISIT_UNDER_WAY`, open offers withdrawn, visit cancelled, assignment ended `STAFF_TAKEOVER`, decision, attempt, audit, events, the dispatch list's reason, reassignment and the new technician schedules, idempotent replay, second takeover refused, nothing written on any refusal | `domains/marketplace-fulfillment/src/application/commands/takeover.integration.test.ts` |
| | HTTP: the takeover row (30 rows x 13 kinds), the not-recent sign-in refusal, a stale version | `fulfillment-matrix.integration.test.ts` |
| The two pins are matrix rows and green | `test.fails` removed; rows 6b and 6c assert the decided behaviour | `vs-004-book-match-dispatch.integration.test.ts` |
| The assignment read and the ending event state why the assignment ended; a test pins the takeover's reason | `assignmentContext.endReason` is `STAFF_TAKEOVER` after a takeover and `REQUEST_CANCELLED` after a cancel; `MANUAL_DISPATCH_REQUIRED` carries `ended_assignment_id` and `assignment_end_reason: STAFF_TAKEOVER`; the reason is closed, paired with the end and fixed once set (constraints); the vocabulary equals the CHECK | `takeover.integration.test.ts`, `fulfillment-events.contract.test.ts`, `offer-assignment.integration.test.ts`, `schema.integration.test.ts`, `part-b.integration.test.ts` |
| Rule N narrowed | `supersedeWorkOrder` refuses `REQUEST_CANCELLED`, `UNRECORDED`, null and a wrong-case value (`ASSIGNMENT_NOT_TAKEN_OVER`); `CreateWorkOrder` supersedes only after a takeover, against the fake port and the REAL Fulfillment lookup | `work-order-operations.test.ts`, `application.integration.test.ts` (Service Execution), `apps/api/src/service-routes.integration.test.ts` |

## 6. Hand-offs

| ID | To | What |
| --- | --- | --- |
| H-1 | FIX-VS-004 Part 2a and the Staging run | The forced-failure phase may now use the takeover: `docs/runbooks/dispatch-staging-run.md` and `docs/runbooks/staff-script.md` are updated. The browser journey's step 8 ("a suspended assignee's buttons disappear and the staff takeover resolves") is available |
| H-2 | FIX-TECH-020 | `can_schedule` is false for a suspended assignee; the screen shows the form exactly when the server says so (FIX-FUL-007 H-1), so no client change is needed |
| H-3 | Wave 5 (FIX-SVC-004) | The work order's `endReason` is on the port; a consumer of `MANUAL_DISPATCH_REQUIRED` may read `assignment_end_reason` |
| H-4 | Operations (Wave 8) | The takeover is a staff-script action only (OD-W4-01); a screen comes with the Operations surface |

## 7. Open decisions

- **OD-FUL-008-01** (lead item, product mechanic): a takeover while the technician is `EN_ROUTE` or `ARRIVED`. **Fails closed:** refused with `VISIT_UNDER_WAY`; the case reaches a person through the OD-W5-02 path. Options: (A) keep refusing until OD-W4-10's no-show rules decide how a visit under way ends; (B) a person first records a no-show (`markNoShow`, which has no command) and then takes over; (C) allow the takeover and leave the visit to be closed by Wave 5. Recommendation A.
- **OD-FUL-008-02** (founder ratification, not blocking): `takeOverServiceRequest` joins the 15-minute recent sign-in list (the requirement asks for it). The stricter rule applies until the founder says otherwise.

Both are recorded in `docs/execution/wave-4/founder-decisions-needed.md`.

## 8. Completion record

### 8.1 What was built

- **Domain (`domains/marketplace-fulfillment`):** `ASSIGNMENT_END_REASONS` (vocabulary); `Assignment.endReason` and the repository's reason-carrying `endAssignment` and `loadLastEndedAssignment`; the request operation `takeOverAssignment` (two table rows, 16 -> 18; the FIX-FUL-003 plan table holds them); `endAssignment` with a reason (D-8); the command `TakeOverServiceRequest` (`application/commands/takeover-commands.ts`); `MANUAL_DISPATCH_REQUIRED` naming the ended assignment (D-10); GAP-1: the identity port's `activeTechniciansOfUser`, `standingOf`, `requireAssigneeInStanding`, the predicate `assigneeMayAct` shared by the commands and `allowedVisitActions`; H-7 in `locate`; `can_schedule` and the visit words follow the standing; the precondition `VISIT_UNDER_WAY`; manifest command `TakeOverServiceRequest`.
- **Service Execution (`domains/service-execution`):** the port's `endReason`; `supersedeWorkOrder` refuses any end but `STAFF_TAKEOVER` (`ASSIGNMENT_NOT_TAKEN_OVER`); `CreateWorkOrder` asks the pure rule (no copied predicate).
- **API (`apps/api`):** the route `takeOverServiceRequest` (staff, power action, `concurrency: 'expected-version'`); the five technician visit routes take the brief's proof first (D-2: `assigned` for schedule, the new `active-appointment` gate for the four appointment routes); `activeTechnicianIdsOf` composed once and shared by the brief route and the identity port (bootstrap, the E2E server and the test API); the Service Execution adapter passes `endReason`.
- **Contracts:** `contracts/api/openapi.yaml` (one operation, three schemas, `end_reason` on the staff assignment), regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*`; `MANUAL_DISPATCH_REQUIRED` v1 schema, examples and payload type (two optional fields).
- **Migration:** `platform/database/migrations/00XX_fulfillment-assignment-end-reason.sql` (placeholder; validated locally as 0059, never committed under that number).
- **Docs:** this plan; the Fulfillment specification amendment of 2026-11-24 (FIX-FUL-008); the Service Execution amendment's predicate (no longer interim); FIX-SVC-002 plan H-4 closed; the FIX-FUL-003 plan's table; `docs/runbooks/staff-script.md` (the takeover table) and `docs/runbooks/dispatch-staging-run.md` (phase 9 note, the new phase 9b, R-8 update); OD-FUL-008-01 and 02 and the OD-W4-10 note in the Wave 4 register; the events README; the requirement's status IN PROGRESS.
- **Tests:** `takeover.integration.test.ts` (domain, 7); GAP-1 cases in `visit-allowance.integration.test.ts` and the pure property test; the VS-004 rows 6b and 6c (the pins); the matrix row and the not-recent test; the migration gate's upgrade test (UNRECORDED backfill); `tests/e2e/src/specs/ful-008-takeover.spec.ts` (technician project; `playwright.config.ts` routes `ful-NNN-*` specs there).

### 8.2 Pinned counts changed (measured on this branch; the lead re-resolves at merge)

| Pin | Old | New | Where |
| --- | --- | --- | --- |
| Fulfillment HTTP matrix rows | 29 | 30 | `fulfillment-matrix.integration.test.ts` |
| Published API operations | 208 | 209 | `api.contract.test.ts` |
| API routes at start-up | 211 | 212 | `bootstrap.integration.test.ts` |
| Staff routes under /manage | 65 | 66 | `staff-routes.test.ts` |
| Staff power actions | 15 | 16 | `staff-routes.test.ts` (`POWER_ACTIONS`) |
| Fulfillment routes | 29 | 30 | `routes/fulfillment.test.ts` |
| ServiceRequest transitions | 16 | 18 | `plan-table.test.ts` |
| Visit-allowance property checks | 131,072 | 262,144 | `visit-allowance.test.ts` |
| Permissions, declared policies, retention classes, events | unchanged | unchanged | |

### 8.3 Test evidence (local, PostgreSQL 16, database `fixora_test_ful008`, Redis db 8)

`pnpm install --frozen-lockfile --offline` ok; `pnpm build` ok; `pnpm format:check` ok; `pnpm typecheck` ok; `pnpm test:architecture` 30 passed; `pnpm run db:validate` ok (59 migrations, with the placeholder renamed 0059 locally); `pnpm run contracts:validate` ok; `pnpm run test:contract` ok (Fulfillment 43, API 7); `pnpm run events:validate` ok; `pnpm run bundles:check` ok; `check-planning-docs` ok; unit: Fulfillment 307, Service Execution 221, API 967, worker 86; integration: the whole apps/api package (its shared test API changed) 656 passed and 1 todo (72 files); Fulfillment 379 (21 files), Service Execution 87 (8 files), platform/database 56 (one file failed in the battery on the new column and passed alone, 9 of 9, after the upgrade test learned the column), API targeted suites (matrix, part-B access, access, visit read, brief, service routes, staff routes, bootstrap) 90 and VS-004 22; browser: the whole technician project, unmocked spec included, 110 passed (own ports, `--no-deps`). `pnpm lint` and `pnpm run workspace:test` (the secret scan reads every tracked file, so they run with the placeholder name restored): see the final line of this section.

With the placeholder name restored: `pnpm lint` ok; `pnpm run workspace:test` 1399 passed, 0 failed; `pnpm format:check` ok.

### 8.4 Break-by-hand (20 of 20 failed as they must; each edit reverted, tree clean)

| # | Rule broken | Failed |
| --- | --- | --- |
| B1 | the standing check in `locate` | visit-allowance integration (GAP-1 cases, 4) |
| B2 | the standing check in `scheduleAppointment` | visit-allowance integration (schedule case) |
| B3 | the standing in `allowedVisitActions` | the property test |
| B4 | H-7 liveness in `locate` | the ended-assignment comparison |
| B5 | the standing in `can_schedule` | the schedule case |
| B6 | the route's proof-first gate (back to `appointment`) | the HTTP matrix |
| B8 | `VISIT_UNDER_WAY` | the takeover refusals |
| B9 | the expected version | the takeover refusals |
| B10 | the open-offer withdrawal | the open-offer case |
| B11 | the visit cancellation | the SCHEDULED takeover case |
| B12 | the audit row | the SCHEDULED takeover case |
| B13 | the event's ended assignment | the SCHEDULED takeover case |
| B14 | the takeover's end reason | the SCHEDULED takeover case |
| B15 | the cancellation's end reason | the cancellation case |
| B16 | the power action | `staff-routes.test.ts`, `routes/fulfillment.test.ts` |
| B17 | Service Execution's reason check (pure) | `work-order-operations.test.ts` |
| B18 | the reason the command passes to the pure rule | Service Execution integration (option N) |
| B19 | the migration's reason-with-end check | the repository suite |
| B20 | the event schema's closed reason | the events contract suite |
| B21 | H-7 liveness in `allowedVisitActions` | the property test |

Not broken by hand: the `ACTIVE` check inside the route gate alone (the command refuses with the same bytes, so it is defence in depth with no observable change by design).

### 8.5 Not run or not verified

- The repository-wide `pnpm test:integration` and `pnpm test:e2e` (the brief forbids them); the browser chromium project (no client code changed); PostgreSQL 18.
- Staging: nothing was called. Phase 9b of the run sheet is optional and not yet rehearsed.
- Whether another lane takes migration number 0059 first: the placeholder stays `00XX`.
