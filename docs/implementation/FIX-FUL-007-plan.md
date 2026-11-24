# FIX-FUL-007 - Phase 1 Plan and Implementation Record (the visit read model: allowed actions, the request's appointment, the technician's jobs)

**Requirement:** `docs/requirements/wave-4/FIX-FUL-007.md` (Wave 4, sequence 16 of 22, P0; owner `marketplace-fulfillment`). Review tier **HIGH** (authorization, what each viewer is told it may do, personal-data exposure to technicians).
**Branch / worktree:** `req/FIX-FUL-007-visit-read-model`, `/Users/nawaz/projects/fixora-ful007`, from `docs/wave-4-exit-readiness` (`43c96470`, the approved plan and requirement files; in a pull request awaiting the owner's merge).
**Builder's brief:** `docs/execution/wave-4/exit-readiness-plan.md` section 3.3 (gaps G-4, G-6, G-7); founder round 20 (`docs/01-business/founder-decisions/founder-round-20.md`: the journey runs through the real screens).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, **lead-adopted**, and the plan was implemented at once. No founder, legal or commercial value is set. OD-W4-05, 06, 08, 09 and 10 stay open and fail closed. One new register item, **OD-FUL-007-01**, fails closed (section 7).
**Migration and permission:** none. No table, column, index, permission or role grant changes.

## 1. Understanding

The screens already built for the visit read fields the server never sent (FIX-HO-009 H-1 and H-3, FIX-TECH-004 H2 and H4, FIX-TECH-005 H2), and their browser suites mocked the server. This requirement makes the server state, per viewer, **which visit actions it would accept right now**, tells the homeowner which appointment belongs to a request, gives the technician a single-appointment read of their own and a list of every job assigned to them, and points the two clients at those answers.

The core rule (requirement, Business Rules): **an action is listed exactly when the command would accept it now**; the list never offers an action the command would refuse and never hides one it would accept. The allowance is therefore not a second rule set: it calls the commands' own pure state-machine operations, the same identity checks, the same route permission (asked of the authorizer at read time) and, for a reschedule, the same scheduling-policy evaluation the command runs (as a non-persisting preview).

**What "now" can and cannot mean.** Reschedule and cancel take an input (a window, a reason code). The allowance answers whether the action may be taken at all: every precondition of the command that does **not** depend on that input. Whether a particular window is acceptable (its length, its place inside the homeowner's windows and the technician's declared availability, an overlap on the technician's calendar, the lead time measured from the moment the homeowner proposes) is the answer to the input and stays the command's (`FULFILLMENT_APPOINTMENT_WINDOW_INVALID`, `FULFILLMENT_APPOINTMENT_OVERLAP`). The reason codes are the command's closed list (`CANCEL_REASONS_PROVISIONAL`), unchanged.

### 1.1 Facts from the code (branch base `43c96470`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | The four visit commands share `locate` (unknown appointment and a stranger answer alike; the homeowner side must be the requester; the technician side must own the assignment's technician row, `ACTIVE` or `SUSPENDED`) and then call pure rules: `rescheduleAppointment` (state `SCHEDULED`/`CONFIRMED`, ordered window, request not `CANCELLED`/`UNFULFILLED`, assignment not ended and of this request, appointment of this assignment), `cancelAppointment` (state `UNSCHEDULED`/`SCHEDULED`/`CONFIRMED`; legal on a closed request), `markTechnicianEnRoute` (`CONFIRMED`; request open; assignment matches and is live; actor is the assignee) and `markTechnicianArrived` (`EN_ROUTE`; same) | `application/commands/appointment-commands.ts`, `domain/state-machines/appointment-operations.ts` |
| F2 | The reschedule command also evaluates `fulfillment.scheduling` before writing: no stored geography scope, no active version, a context the schema refuses, an unreachable source, a deny (`RESCHEDULE_LIMIT_REACHED` with the side's count, `VALUES_INVALID`, `TRADE_NOT_BOOKABLE`, window reasons) and unreadable values all refuse. The technician side evaluates the **homeowner's stored windows at the request's submission time** plus its count (window-independent); the homeowner side evaluates **the window it proposes, measured from now** (input-dependent) | `appointment-commands.ts` `schedulingValues`, `rescheduleAppointment` |
| F3 | Trust & Risk `evaluatePolicy` persists a decision row (and an audit row on deny) on every call (ADR-0010 PE-22). Running it on every read, and the homeowner page polls, would write on read. Trust & Risk already has `previewPolicy`: the same checks, resolution and evaluation **without persistence**, "for a caller that gates nothing"; PE-22 allows it ("A preview that gates nothing may skip persistence; a later mutation evaluates again"). It has no caller and is not on the facade (FIX-RISK-002 hand-off H-12: "the requirement that first exposes it adds its specification row") | `domains/trust-risk/src/application/queries/preview-policy.ts`, ADR-0010 PE-22 |
| F4 | The two clients read one field name `allowed_actions` in two shapes: the technician a list of words (`RESCHEDULE`, `CANCEL`, `MARK_EN_ROUTE`, `MARK_ARRIVED`; `apps/technician/src/lib/appointments.ts` `allowedActionsOf`), the homeowner an object `{ reschedule: { windows }, cancel: { reason_codes } }` (`apps/homeowner/src/lib/tracking/appointment-view.ts` `readAllowance`, the H-3 rules). `AppointmentResponse` is shared by the homeowner read, every appointment command's answer and the technician list | `contracts/api/openapi.yaml` |
| F5 | `getAppointment` is property-typed (`service-request.read`); the technician page falls back to its list and picks the row (FIX-TECH-004 H4) | `routes/fulfillment.ts`, `apps/technician/src/lib/appointments.ts` `loadAppointment` |
| F6 | `listMyAppointments` and `listMyJobOffers` authorise in the user's FIRST working organization and return the rows of every organization. `listAppointmentsForTechnician` keeps an appointment whose assignment has ended (a cancelled request leaves an `EN_ROUTE` appointment behind: `cancelServiceRequest` cancels only `UNSCHEDULED`/`SCHEDULED`/`CONFIRMED`) | `routes/fulfillment.ts` `organizationOf('self')`, `appointment-repository.ts` |
| F7 | A staff-assigned request has an assignment with `job_offer_id` null and no offer; the only technician lists are offers (`OFFERED` only) and appointments | `dispatch-commands.ts`, `queries.ts` |
| F8 | `ServiceRequestDto` carries no appointment id; the homeowner card needs `&appointment=` in the address and the reschedule answer moves the address | `dto.ts`, `apps/homeowner/src/components/tracking/tracking-screens.tsx`, `lib/tracking/after-action.ts` |
| F9 | Pinned counts read on this branch: published operations **168** (`api.contract.test.ts`), API routes **171** (`bootstrap.integration.test.ts`), Fulfillment matrix **27** rows (`fulfillment-matrix.integration.test.ts`). The brief's numbers were read before other lanes merged; the lead re-resolves them at merge | |

## 2. The allowance table

One application function computes the allowance of an appointment for a viewer (`visitAllowance`, `application/queries/visit-allowance.ts`) over one pure function (`allowedVisitActions`, `domain/state-machines/visit-allowance.ts`). Each row below names the command precondition it mirrors; "pure rule" means the allowance calls that exact operation with the facts the command would hand it and lists the action only when it does not throw.

| Action (side) | Listed exactly when | Mirrors |
| --- | --- | --- |
| `CANCEL` (technician) | the viewer owns the assignment's technician row (the read already proved it) **and** holds `technician.appointment.cancel` in that contractor **and** the pure rule `cancelAppointment(appointment, { request, now })` accepts (state `UNSCHEDULED`, `SCHEDULED` or `CONFIRMED`; a closed request is allowed, as the rule allows it) | `cancelAppointment` command: `locate(TECHNICIAN)`, the route permission, the pure rule |
| `RESCHEDULE` (technician) | as above with `technician.appointment.reschedule`, **and** the pure rule `rescheduleAppointment` accepts (state `SCHEDULED`/`CONFIRMED`, request open, assignment live and of this request, appointment of this assignment) **and** the request has a stored geography scope **and** the scheduling policy **preview** with the command's own context (urgency `STANDARD`, the homeowner windows' statistics at the request's submission time, the technician side's reschedule count) is `allow` **and** that version's `arrivalWindowMinutes` is readable as a number **and** (review M2) the assignee's declared availability is readable through the pool **and** some window exists that the command would take at the same instant (`technicianWindowExists`: the domain's `earliestArrival` finds a candidate, the command's own `refuseAppointmentWindow` and `calendarClash` judge it). **Only on the technician's single read**: the list reads never carry RESCHEDULE (review M3, D-13) | `rescheduleAppointment` command, TECHNICIAN side: `locate`, the permission, `countBySide`, `schedulingValues` (through the shared `schedulingAsk`/`arrivalMinutesOf`, review m2), `valuesOfDecision`, `availabilityOf`, `refuseAppointmentWindow`, `requireFreeCalendar` (`calendarClash`), the pure rule. OD-W4-04's two per side and the 120 minutes come from the active version; with no active version, an unreachable source or any deny the word is absent and nothing says why |
| `MARK_EN_ROUTE` (technician) | `technician.appointment.progress` held **and** the pure rule `markTechnicianEnRoute(appointment, { request, actor: { TECHNICIAN, assignment.technicianId }, assignment, now })` accepts (`CONFIRMED`, request open, assignment live and matching) | `markTechnicianEnRoute` command (`progress`) |
| `MARK_ARRIVED` (technician) | `technician.appointment.progress` held **and** the pure rule `markTechnicianArrived` accepts (`EN_ROUTE`, same checks) | `markTechnicianArrived` command |
| `cancel.reason_codes` (homeowner) | the viewer **is the requester** **and** holds `appointment.cancel` on the property **and** the pure rule `cancelAppointment` accepts; the list is then the command's closed list `CANCEL_REASONS_PROVISIONAL` (OD-W4-10 open); otherwise `[]` | `cancelAppointment` command, HOMEOWNER side |
| `reschedule.windows` (homeowner) | **always `[]` (fail closed, OD-FUL-007-01).** The homeowner's reschedule takes an exact arrival window the homeowner proposes; listing windows means choosing times of day to offer, which round 20 (OD-W4-17) decided as policy blocks whose policy field FIX-FUL-006 adds, while the command takes an exact 120-minute window. Until the lead or founder rules how a homeowner's replacement time is offered, no window is listed and the client shows no reschedule | `rescheduleAppointment` command, HOMEOWNER side (input-dependent policy context, F2) |

Every other combination lists nothing: a homeowner viewer gets no technician word and a technician viewer no object (the shapes are per audience, section 4); a displaced technician reads nothing at all (D-5); the household member, a co-owner who did not make the request and anyone without the action permission get empty lists.

**The FIX-FUL-008 seam.** `visitAllowance` is the one place that decides; GAP-1 (a suspended assignee) narrows it there by adding the assignee's standing to the facts it passes to `allowedVisitActions`, with no contract change (a word simply disappears). Today the commands accept a `SUSPENDED` assignee (`requireOwnTechnician`), so the allowance does too; the test that pins it names FIX-FUL-008.

## 3. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | How the allowance is derived | Call the commands' own pure operations with the same facts, the same identity checks and the same route permission (asked of `request.authorizer` in the route, the handler-side authorisation the router documents), and the same policy evaluation as a preview. A property test generates states (appointment state x request state x assignment live/ended x appointment-of-assignment x permissions x policy answer x side) and asserts `allowed(action)` equals "the command's pure precondition passes"; an integration test runs the real commands against the listed words for every appointment state | A table keyed by state in the query (re-implements the machine; drifts); deriving from the client (forbidden) |
| D-2 | The policy read without writing | Expose Trust & Risk's existing `previewPolicy` on the facade (closes FIX-RISK-002 H-12) and add an optional `preview` to `FulfillmentPolicyPort`; no port, no active version or any failure = not offered. A shared-file waiver in the FIX-FUL-002 precedent (`readDecidedPolicyValues`, lead ruling 2: additive, read-only facade operation, no ADR) | `evaluatePolicy` on every read (a decision row and, on deny, an audit row per poll; PE-22 is for gating decisions); the version of the last recorded decision (stale against the active version: a retired version would still offer); resolving versions in `apps/api` (duplicates Trust & Risk) |
| D-3 | Homeowner replacement windows | Fail closed (`windows: []`), OD-FUL-007-01 | Generating slots from the technician's availability (chooses a grain and times of day: a value); offering the request's own windows (the command would refuse them: wrong length) |
| D-4 | The contract per audience | Distinct schemas: `HomeownerAppointmentResponse` (+ `allowed_actions: HomeownerAppointmentAllowance`), `TechnicianAppointmentResponse` (+ `allowed_actions: TechnicianAppointmentActions`, an array of four enum words), `AppointmentListResponse` (name kept: a removed schema is a breaking change; its items are now `TechnicianAppointmentResponse`), `HomeownerServiceRequestResponse` (+ `current_appointment_id`), `TechnicianAssignmentListResponse`/`TechnicianAssignmentListItem`. `AppointmentResponse`, `ServiceRequestResponse` and every command answer are unchanged (a command's answer names the state it produced; the screens read again). Each client keeps its existing reader: both shapes are sound | One `AppointmentResponse` with a union (one field name, two shapes, one schema: forbidden by the brief); changing the homeowner client to words (it needs windows and reason codes the words cannot carry) |
| D-5 | Technician single read | `GET /api/v1/technician/appointments/{appointmentId}`, `getTechnicianAppointment`, permission `technician.appointment.read` (existing). The route **proves first** that the caller owns the technician row of the appointment's **live** assignment (the FIX-TECH-006 brief pattern), then authorises in that contractor: an unknown appointment, a colleague's, another company's, a homeowner's view, a user with no technician row and the displaced technician of an ended assignment all answer the same `403 FULFILLMENT_ACTOR_NOT_PERMITTED`, byte for byte; only the assignee without the permission meets `AUTH_FORBIDDEN` | Reusing the homeowner route with a viewer switch (property-typed permission); the `technician: 'appointment'` resolver (unknown = `AUTH_FORBIDDEN`, colleague = `FULFILLMENT_ACTOR_NOT_PERMITTED`: an oracle, FIX-FUL-005 O-2) |
| D-6 | The request's current appointment | `current_appointment_id` on the homeowner's `getServiceRequest`: the latest appointment row of the request (`created_at`, `id`) that is not `RESCHEDULED`, `null` when none; one SQL with `LIMIT 1`. A reschedule creates the replacement in the same transaction, so the id follows it; a cancelled appointment stays current (the card says it was cancelled) until the technician schedules another | `appointment_id` of any live appointment only (a cancelled visit would vanish from the card); a homeowner appointment list route (more surface than needed) |
| D-7 | `ListMyAssignments` | `GET /api/v1/technician/assignments`, `listMyAssignments`, `technician.appointment.read`. Live assignments (`ended_at IS NULL`) of the caller's technician rows **in the organizations the caller is authorised in** (D-8), offer-born and staff-assigned alike, oldest first by (`assigned_at`, `id`), keyset paged (`limit` 1 to 50, default 50; `after` = the last item's id, looked up among the caller's own rows, so a foreign id yields an empty page; `next_after`). Each item: the assignment's ids and times, trade, ZIP and service region, the homeowner's windows (OD-W4-04 A), `current_appointment_id` (review m3: the latest appointment OF THIS ASSIGNMENT not in a terminal state, null when none; so a cancel or a reassignment never leaves a stale id) and `can_schedule` (the scheduling command's state rule `openAppointment` accepts: request ASSIGNED or SCHEDULED, assignment live, no live appointment of it; eligibility, freshness, policy and the window stay the command's). No address, name, contact, requester, property, case or technician id | Scoping by contractor in the path (the technician app lists jobs across companies, so one list filtered to authorised organizations is simpler for FIX-TECH-020 and is the same rule as D-8); an unbounded list |
| D-8 | Organization-correct technician lists (review M1) | Every `self` list (`listMyJobOffers`, `listMyAppointments`, `listMyAssignments`; and the `self` gate of `updateOperationalLocation`) is gated in the FIRST of the caller's organizations that authorises the route's own permission (not the first working row), refused only when none does; then each list keeps only the caller's technician rows whose contractor the caller is authorised in for the read permission (asked of the authorizer per contractor), **before** the SQL page limit. The same per-contractor answers give each row's action permissions. Appointments of an ended assignment are excluded in SQL (the displaced technician reads nothing; the access-after period is undecided) | Leaving F6 as is (a technician removed from company B but still holding a row there would see B's visits) |
| D-9 | Homeowner request page | `RequestScreen` reads `current_appointment_id` from the request and shows the card from it; `&appointment=` is no longer read; after a reschedule the page reads the request again (the new current id) instead of moving the address. `trackingHref` loses its appointment argument | Keeping the address parameter as a fallback (two sources of truth) |
| D-10 | Technician appointment page | `loadAppointment` calls `getTechnicianAppointment` only (no fallback to the list); `toView` reads the typed `allowed_actions` through the unchanged allowlist | Keeping the fallback (it hid the refusal) |
| D-11 | Assignee standing (GAP-1) | Not built (FIX-FUL-008). The seam is `visitAllowance` (section 2) | Building it here (scope) |
| D-13 | RESCHEDULE on lists (review M3) | Lists carry only the cheap words (CANCEL, MARK_EN_ROUTE, MARK_ARRIVED: pure rules over three set-based statements); RESCHEDULE appears only on `getTechnicianAppointment`, which reads the policy, the pool and the calendar once; the contract says so. The technician app reads words only on the detail page | Computing RESCHEDULE per list row (one preview, one values read and one pool read per row, the calendar per technician: a polled list then drives the decision pool and Supply per row) |
| D-14 | Where the outside reads happen (review M3) | Fulfillment facts are gathered in one read transaction, which closes; only then Trust & Risk (preview, values) and Supply (pool) are asked. Authorizer answers are memoised per (permission, target) per HTTP request; the single read's assignee is proved once by the gate and held against the live assignment inside the read | Asking inside the open transaction (holds a pool connection across another domain's calls) |
| D-12 | Logs, audit, events | Reads only: no audit row, no event, no log line carries an id beyond the existing request log; the preview writes nothing in Trust & Risk | |

None of D-1 to D-14 is a Constitution section 31 trigger; D-2 is an additive read on another domain's facade under the FIX-FUL-002 waiver precedent, recorded for the lead.

## 4. The contract per audience

| Audience | Operation | Path | Permission (resource) | Response schema |
| --- | --- | --- | --- | --- |
| Homeowner (household) | `getAppointment` (changed) | `GET /api/v1/appointments/{appointmentId}` | `service-request.read` (property) | `HomeownerAppointmentResponse` = the six appointment fields + `allowed_actions: { reschedule: { windows: [{ starts_at, ends_at }] }, cancel: { reason_codes: [string] } }` |
| Homeowner (household) | `getServiceRequest` (changed) | `GET /api/v1/service-requests/{requestId}` | `service-request.read` (property) | `HomeownerServiceRequestResponse` = the six request fields + `current_appointment_id: uuid \| null` |
| Technician (assignee) | `getTechnicianAppointment` (new) | `GET /api/v1/technician/appointments/{appointmentId}` | `technician.appointment.read` (the contractor of the appointment's live assignee, proven first) | `TechnicianAppointmentResponse` = the six appointment fields + `allowed_actions: ("RESCHEDULE" \| "CANCEL" \| "MARK_EN_ROUTE" \| "MARK_ARRIVED")[]` (unique) |
| Technician (self) | `listMyAppointments` (changed) | `GET /api/v1/technician/appointments` | `technician.appointment.read` (gate: the first organization that authorises it; rows: every authorised organization; review M1) | `AppointmentListResponse` (name kept: a removed schema is a breaking change; its items are now `TechnicianAppointmentResponse`) `{ appointments: TechnicianAppointmentResponse[] }` |
| Technician (self) | `listMyAssignments` (new) | `GET /api/v1/technician/assignments?limit&after` | `technician.appointment.read` (as above) | `TechnicianAssignmentListResponse` `{ assignments: TechnicianAssignmentListItem[], next_after: uuid \| null }`; items carry `current_appointment_id` (of the assignment) and `can_schedule` |
| Technician (self) | `listMyJobOffers` (changed, review M1) | `GET /api/v1/technician/job-offers` | `job-offer.read` (as above) | unchanged shape; only authorised organizations' offers |

List items never carry RESCHEDULE (D-13): `getTechnicianAppointment` is its authority. `TechnicianAppointmentActions` declares `uniqueItems` (review m5; the generator and the response checker of `platform/api-contract` now accept the keyword: it does not change the generated type).

The commands' answers (`AppointmentCommandResponse`, `ServiceRequestCommandResponse`, `MatchingResponse`) keep `AppointmentResponse` and `ServiceRequestResponse` unchanged.

## 5. Test matrix mapped to the acceptance criteria

| Acceptance criterion | Tests |
| --- | --- |
| AC-1 Against the real server the technician page shows exactly the server-allowed buttons in every state; the homeowner sees reschedule and cancel exactly when allowed | Domain: `visit-allowance.test.ts` (pure property test over generated states, both sides); `visit-allowance.integration.test.ts` (every appointment state x live/ended x side: the listed words against the real commands run on fresh seeds; reschedule count, no active version, preview unavailable, values unreadable; the preview writes nothing). HTTP: `fulfillment-visit-read.integration.test.ts` (per audience shapes, never crossed; per-viewer permissions). Browser, **unmocked**: `tech-007-visit-actions.spec.ts` (technician app, real E2E composition: only the server's buttons in `CONFIRMED`, then `EN_ROUTE`, then none in `ARRIVED`) and `ho-011-request-appointment.spec.ts` (homeowner card: cancel offered exactly when the server lists reason codes) |
| AC-2 The homeowner card appears from the request with no appointment id in the address | HTTP: `current_appointment_id` follows a replacement and survives a cancel; homeowner unit tests for the request view; browser, **unmocked**: `ho-011-request-appointment.spec.ts` opens `/diagnose/request?request=<id>` only |
| AC-3 A staff-assigned request appears in the technician's assignments | HTTP: `listMyAssignments` returns an offer-born and a staff-assigned job for the assignee only, not a colleague's or another company's, not an ended one; keyset pages; area level only; organization filter (a removed membership hides that company's jobs) |
| AC-4 The allowed actions never list an action the command refuses (matrix) | The property test and the command-run integration test above; the Fulfillment HTTP matrix gains the two new routes (29 rows) |
| Refusals are identical for non-participants | HTTP: unknown, colleague, other company, homeowner, no technician row and displaced technician on `getTechnicianAppointment` answer the same bytes; `listMyAssignments` unknown/foreign/not-permitted the same |
| No address, names or internal user ids beyond what each audience sees | HTTP leak scans of the new responses for the requester, property, case, address and technician ids |

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | The rule for "Set the visit time" (review m3): FIX-TECH-020 shows the form on a job exactly when its list item says `can_schedule: true`, and lets `scheduleAppointment` judge the rest (eligibility, freshness, policy, the window: a refusal is a stable code it shows). It never infers from `current_appointment_id` or a state word. A full `SCHEDULE` allowance (eligibility through previews) is recommended to FIX-FUL-008, which owns the eligibility half | FIX-TECH-020, FIX-FUL-008 |
| H-2 | `listMyAssignments` (`GET /technician/assignments`) is the "My jobs" source: items carry `current_appointment_id` (open the appointment page with it) and the homeowner windows (the form's bounds); paging by `next_after` | FIX-TECH-020 |
| H-3 | GAP-1 narrows `visitAllowance` (section 2); the contract does not change. The frozen visit's words disappear | FIX-FUL-008 |
| H-4 | The booking offer may list the case's requests; the homeowner page now finds the appointment from the request, so the offer's request links need no appointment id | FIX-FUL-006 |
| H-5 | Part 2a can assert the technician's buttons and the homeowner card against the real composition with no stub; the two unmocked specs here are its building blocks (fixtures `seedVisit`) | FIX-VS-004 Part 2a |
| H-6 | Closed in the review round (M1): `listMyJobOffers` is filtered per organization and the `self` gate refuses only when no organization authorises | (done) |
| H-7 | (review m9) The cancel command still accepts a DISPLACED technician (neither `locate` nor `cancelAppointment` checks the assignment is live; unreachable today because only a request cancel ends an assignment and it cancels every cancellable appointment), and a SUSPENDED assignee still sees and may use the progress actions (GAP-1). Both belong to FIX-FUL-008 | FIX-FUL-008 |
| H-8 | (review m4) The run-time contract guard of mocked answers (`checkMockedAnswer`) is applied to the specs this requirement touched (tech-004, tech-005, tech-006, ho-009, ho-010); the other mocked specs (ho-003 to ho-008, con-*, tech-001 to tech-003, ho-021, vs-001) are not yet held to it | FIX-VS-004 Part 2a |

## 7. Open decisions

| ID | Question | Placeholder (fails closed) | Who |
| --- | --- | --- | --- |
| OD-FUL-007-01 | How is a homeowner offered a replacement time? The reschedule command takes an exact arrival window the homeowner proposes, while round 20 decided that a homeowner picks morning/afternoon blocks and the technician places the 120-minute arrival window (OD-W4-17). Options: (A) the homeowner's reschedule becomes a request for new blocks and the technician places the window (a command change, FIX-FUL-006/008); (B) the server offers arrival windows derived from the technician's availability on a grain the founder names; (C) the homeowner cancels and books again | `reschedule.windows` is always `[]`: the homeowner sees no reschedule; cancel works | **lead item**, recommended A, which needs a command change owned by FIX-FUL-006 or a later row (round 20's blocks decision covers booking only, and the reschedule command takes an exact window); founder only if B |

OD-W4-09 (address), OD-W4-10 (cancellation reasons and consequences) and OD-W4-05/06 (location, ETA) are unchanged and fail closed.

## 8. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. Commits `c879fd83` (implementation), `f86db362` (tests, browser proofs, documents), `212280c5` (battery fixes), and this record. No migration, no permission, no event.

**Pins changed (read on this branch; the lead re-resolves them at merge):** published operations in `apps/api/src/api.contract.test.ts` 168 -> 170; API routes in `apps/api/src/bootstrap.integration.test.ts` 171 -> 173; Fulfillment HTTP matrix rows 27 -> 29; technician routes in `routes/fulfillment.test.ts` 13 -> 15; Fulfillment query inventory in `queries-matrix.integration.test.ts` 10 -> 13; Trust & Risk facade keys 3 -> 4; contract validate now reports 173 operations.

**Shared-file waiver used (confirmed by the lead, 2026-11-24, FIX-FUL-002 precedent):** `domains/trust-risk/src/contracts/public.ts` gains `previewPolicy` (an existing, tested query; no new rule), with its facade test, an integration test, a Trust & Risk specification amendment and the manifest name `PreviewPolicy`.

### 8.1 Test evidence

| Suite | Result |
| --- | --- |
| `visit-allowance.test.ts` (pure, every generated state: 8 x 8 x 2 x 2 x 2 x 2 x 2 x 16 cases x 4 actions = 65,536 checks against the oracle written from the transition table) | 4 passed |
| `visit-allowance.integration.test.ts` (real PostgreSQL: 32 configurations x 2 sides comparing the words with the real commands on fresh fixtures, count, no version, unreadable values, no preview, preview-not-evaluate, permissions, shapes, current appointment, ListMyAssignments) | 72 passed |
| Fulfillment domain: unit / integration (whole package) | 23 files, 297 passed / 20 files, 325 passed |
| `fulfillment-visit-read.integration.test.ts` (HTTP) | 7 passed |
| API integration: Fulfillment matrix (29 rows), access, Part B access, VS-004 Part 1, TECH-006, bootstrap | 6 files, 81 passed, 2 expected fail (the GAP-1/GAP-2 pins, unchanged) |
| API unit: contract, routes, composition, staff routes | 4 files, 495 passed |
| Trust & Risk: facade unit 11 passed; decided-values/preview integration 3 passed; contract 65 passed | |
| Technician app unit / homeowner app unit | 28 files, 394 passed / 67 files, 570 passed |
| Browser, **unmocked** (`tech-007-visit-read-model.spec.ts`, real E2E composition, no `page.route`): technician buttons through confirmed, en route, arrived; a stranger technician refused; homeowner card from the request with cancel exactly when listed, then cancelled through the card; on-the-way card with no change offered | 4 passed |
| Browser, mocked specs adjusted to the new reads: tech-003 to tech-006 (technician project) / ho-009, ho-010 (chromium) | 62 passed / 22 passed |
| Battery: install, lint, format:check, typecheck, test:architecture (27), contracts:validate, test:contract, events:validate, bundles:check, check-planning-docs, workspace:test | all exit 0 (typecheck, architecture and the two contract steps after the fixes of `212280c5`) |

### 8.2 Break-by-hand (15 of 15 failed as they must; each edit reverted, tree clean)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | MARK_EN_ROUTE offered without asking the rule | `visit-allowance.test.ts` (generated states; table rows) |
| B2 | The allowance ignores the route permission | `visit-allowance.test.ts` (generated states) |
| B3 | RESCHEDULE skips the policy preview | integration: side count; no version / unreadable / no preview |
| B4 | The read evaluates (records) instead of previewing | integration: "a read records no policy decision" |
| B5 | The displaced technician still reads the appointment | integration: "technician: CONFIRMED, assignment ended, request open" |
| B6 | The technician list keeps appointments of ended assignments | integration: "technician: EN_ROUTE, assignment ended, request cancelled" |
| B7 | The current appointment may be a replaced one | integration: "the current appointment of a request ..." |
| B8 | The job list keeps ended assignments | integration: "offer-born and staff-assigned jobs ..." |
| B9 | Any household viewer is a party | integration: "the words need the permission ..." |
| B10 | The job list ignores the route scope | integration: "keyset pages ... not authorised in is left out" |
| B11 | The own-appointment route resolves the organization from the appointment | HTTP: "no oracle ..." |
| B12 | The technician lists skip the per-organization read authorization | HTTP: "a technician of two companies ..." |
| B13 | A denied action permission is treated as held | HTTP: "the words follow the permission ..." |
| B14 | The homeowner page ignores the request's current appointment id | homeowner `request-view.test.ts` |
| B15 | The technician detail falls back to the list on a refusal | technician `appointments.test.ts` |

### 8.3 Not run or not verified

The repository-wide `pnpm test:integration` and `pnpm test:e2e` (by instruction); the other apps/api integration suites not touching these routes; the worker and ai-worker suites (not touched); anything deployed. The browser runs used `--no-deps`. (The first-row gate limit recorded here in the first round is fixed by review M1, section 9.)

## 9. Review record (tier HIGH with security review, one independent reviewer, 2026-11-24)

Verdict of the round: no Blocker, three Majors, eight minors; "do not merge as is". Confirmed sound by the reviewer: `previewPolicy` (the shared-file edit to Trust & Risk's public contract **confirmed by the lead, 2026-11-24**, FIX-FUL-002 waiver precedent), identical single-read refusals, no new DTO exposure. Fixed on the branch after merging `origin/main` (founder round 20 as a merge commit, FIX-COM-001); every cited fact was verified before the fix, and all were accurate except the one under m5 noted below.

| Item | Outcome |
| --- | --- |
| M1 offers and the `self` gate | Fixed. `listMyJobOffers` keeps only the rows of organizations that authorise `job-offer.read`; every `self` route (offers, appointments, jobs, location) is gated in the first organization that authorises its own permission and refused only when none does (D-8). The resource-bound routes (offer, assignment, brief, single appointment, the commands) were checked: they already authorise in the resource's own organization. Tests: both, first withdrawn, second withdrawn, both withdrawn (the same bytes as a user with no row), across jobs, appointments and offers |
| M2 RESCHEDULE with no possible window | Fixed. The single read also needs the pool's answer for the assignee (`availabilityOf`, the command's own) and `technicianWindowExists`, which finds a candidate with `earliestArrival` and judges it with the command's `refuseAppointmentWindow` and `calendarClash`, at `runtime.clock()`, the clock the command reads. Boundary: a window that exists only for the next minute is offered at instant T and the command at instant T takes it; a minute later neither (test). Between a read and a later command the window can pass: the read states what is true at its instant, as for any state |
| M3 load | Fixed. Facts in ONE read transaction of set-based statements, closed before Trust & Risk and Supply are asked; lists carry only the cheap words (D-13; the contract says so); authorizer answers memoised per (permission, target) per request (the duplicate progress ask is gone); the assignee is proved once by the gate and held against the live assignment inside the read. Counts below, pinned by tests |
| m2 shared context | Fixed: `scheduling-context.ts` (`schedulingAsk`, `arrivalMinutesOf`, `calendarClash`, `technicianWindowExists`) is used by the reschedule and schedule commands and by the allowance |
| m3 current appointment per audience | Fixed: homeowner as before (the request's latest non-rescheduled appointment, stated in the specification amendment); technician list item: the latest NON-TERMINAL appointment of THIS assignment, and `can_schedule` = the scheduling state rule (`openAppointment`). H-1 states FIX-TECH-020's rule |
| m4 mock shapes | Fixed for the specs touched (tech-004, tech-005, tech-006, ho-009, ho-010): reads carry `allowed_actions`, command answers do not, the reschedule answer is the replacement, the homeowner replacement allowance has both keys. Guard: every 2xx a mocked spec serves is checked by the E2E control server against the published contract (`POST /contract/response`, `assertResponseMatchesSchema`), the spec fails on any violation; fields served on purpose to test the client's allowlist are named (`DELIBERATE`), and a test that serves a malformed body on purpose says so (`servesMalformedOnPurpose`). The checker gained the `uri` format for the brief's links. Kept on purpose: ho-009's default allowance lists replacement windows the contract permits and the server does not send today (it covers the client's form for the day OD-FUL-007-01 lists windows; the unmocked tech-007 proves the server sends none). Other mocked specs: hand-off H-8 |
| m5 `uniqueItems` | Done, with one citation correction: the generator REFUSED the keyword in the first round (the reason it was dropped). `platform/api-contract` now accepts it in the generator (no effect on the type) and asserts it in the response checker (with a test) |
| m6 tests | Done: the ended-assignment branch compares with the commands (every move refused except CANCEL in a cancellable state: H-7), UNFULFILLED added (48 configurations x 2 sides), the M2 cases added. **Limit of the property test:** the 65,536-check oracle shares the fact model of `allowedVisitActions`, so a fact missing from both (as the pool and window facts were, M2) cannot be detected by it; the command-comparison integration test is the guard for that class |
| m7 fixture version | Done: activation is idempotent within a server run and `tech-007` retires the version in `afterAll` through the lifecycle command. CI order: `pnpm test:e2e` runs the chromium project first and the technician project after it (`dependencies: ['chromium']`), tech-007 is the last technician spec, so no later spec inherits the version |
| m8 AC "homeowner sees reschedule exactly when allowed" | **Partly met**: cancel is shown exactly when allowed; reschedule is never shown because no replacement window is offered (OD-FUL-007-01, failing closed was confirmed correct). OD-FUL-007-01 is a lead item, option A recommended (needs a command change owned by FIX-FUL-006 or a later row) |
| m9 FIX-FUL-008 hand-offs | H-7 |
| m10 this record | This section |

### 9.1 Calls before and after (review M3)

| Read | Before | After |
| --- | --- | --- |
| `getTechnicianAppointment` | 3 Fulfillment transactions, 9 statements; Supply 5 (identity x3, contractor x2); authorizer 5 (gate + 4 action asks); Trust & Risk 2 transactions (preview, values) **inside the open read transaction** | 2 transactions (the gate's proof, the read), 8 statements; Supply 3 (identity once, contractor once, pool once); authorizer 4 (gate + 3 distinct action permissions); Trust & Risk 2, **after the read transaction closed** |
| `listMyAppointments`, 50 rows | 1 transaction, up to 201 statements (list, then assignment and request per row, windows and count per SCHEDULED/CONFIRMED row); up to 100 Trust & Risk transactions while it is open | 1 transaction, **3 statements**; no Trust & Risk or pool call; authorizer: gate 1 + per organization 1 read + 3 action permissions (memoised) |
| `listMyAssignments`, 50 rows | 1 transaction, 151 statements (request, windows, current per row) | 1 transaction, **4 statements** |
| `listMyJobOffers`, 50 rows | 1 transaction, 101 statements | 1 transaction, **3 statements** |

Pinned by `visit-allowance.integration.test.ts` ("review M3": 3 statements and no preview or pool call for a page; at most 7 statements, one preview, one pool read and none while the transaction is open for the single read; 4 statements for a page of jobs).

### 9.2 Evidence of the review round (on the branch merged with `origin/main`)

| Suite | Result |
| --- | --- |
| `visit-allowance.integration.test.ts` | 112 passed |
| Fulfillment domain unit / integration (whole package) | 301 passed / 20 files, 365 passed |
| `fulfillment-visit-read.integration.test.ts` | 11 passed |
| API: matrix (29 rows), access, Part B access, VS-004 Part 1, TECH-006, bootstrap | 6 files, 81 passed, 2 expected fail |
| API unit (contract, routes, composition, staff routes) | 495 passed |
| `platform/api-contract` unit | 75 passed |
| Browser, technician project (tech-003 to tech-007; tech-007 unmocked) | 66 passed |
| Browser, chromium (ho-009, ho-010, guarded) | 22 passed |
| Battery (install, lint, format, typecheck, architecture, contracts validate, contract tests, events, bundles, planning docs, workspace tests) | all exit 0 |

**Pins on the merged branch** (unchanged by the review round): published operations 170 (main 168, +2), API routes 173 (main 171, +2), Fulfillment matrix 29 (27, +2), technician routes 15 (13, +2). FIX-SVC-002 had not landed when measured.

### 9.3 Break-by-hand of the review round (22 of 22 failed as they must, each reverted, tree clean)

Rows B1 to B15 of section 8.2 were re-run on the new code (targets moved where the code moved) and all failed as they must. New rows:

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B16 | The `self` gate is the first working row again (M1) | HTTP "the FIRST company withdrew ..." |
| B17 | The offers list ignores the organization filter (M1) | HTTP "the SECOND company withdrew ..." |
| B18 | Any window counts as acceptable (M2) | integration "the homeowner windows are all in the past ..." |
| B19 | An unreadable pool is read as allow (M2) | integration "the pool cannot be read ..." |
| B20 | The appointment list loads each request row by row (M3 bound) | integration "a 50-row page of appointments: three statements ..." |
| B21 | The job item names a terminal appointment as current (m3) | integration "review m3: the item names the appointment OF THIS ASSIGNMENT ..." |
| B22 | A mocked technician read without `allowed_actions` (m4 guard) | browser tech-004: 6 tests failed on the contract guard |


## 10. Note of 2026-11-24 (added by FIX-TECH-020)

Under the lead's ruling after the FIX-TECH-020 review, FIX-TECH-020 added two read fields to what this requirement built: `arrival_window_minutes` and `time_zone` on every `listMyAssignments` item and on `getTechnicianAppointment` (not on `listMyAppointments` rows, not on the household's reads). The allowance (`visitAllowance`) and every command are unchanged. Effect on the bounds of section 9.1: the job page keeps its 4 statements in one transaction and now asks, after it closes, one preview per distinct geography scope, one decided-values read per version and one zone read; the single read keeps its 7-statement bound and now asks one more preview and one more values read (the arrival length is asked as the schedule command asks, without the reschedule count) and one zone read. Details: `docs/implementation/FIX-TECH-020-plan.md` section 8.
