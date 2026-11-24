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
| `RESCHEDULE` (technician) | as above with `technician.appointment.reschedule`, **and** the pure rule `rescheduleAppointment` accepts (state `SCHEDULED`/`CONFIRMED`, request open, assignment live and of this request, appointment of this assignment) **and** the request has a stored geography scope **and** the scheduling policy **preview** with the command's own context (urgency `STANDARD`, the homeowner windows' statistics at the request's submission time, the technician side's reschedule count) is `allow` **and** that version's `arrivalWindowMinutes` is readable as a number | `rescheduleAppointment` command, TECHNICIAN side: `locate`, the permission, `countBySide`, `schedulingValues`, `valuesOfDecision`, the pure rule. OD-W4-04's two per side and the 120 minutes come from the active version; with no active version, an unreachable source or any deny the word is absent and nothing says why |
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
| D-7 | `ListMyAssignments` | `GET /api/v1/technician/assignments`, `listMyAssignments`, `technician.appointment.read`. Live assignments (`ended_at IS NULL`) of the caller's technician rows **in the organizations the caller is authorised in** (D-8), offer-born and staff-assigned alike, oldest first by (`assigned_at`, `id`), keyset paged (`limit` 1 to 50, default 50; `after` = the last item's id, looked up among the caller's own rows, so a foreign id yields an empty page; `next_after`). Each item: the assignment's ids and times, trade, ZIP and service region, the homeowner's windows (OD-W4-04 A) and `current_appointment_id`. No address, name, contact, requester, property, case or technician id | Scoping by contractor in the path (the technician app lists jobs across companies, so one list filtered to authorised organizations is simpler for FIX-TECH-020 and is the same rule as D-8); an unbounded list |
| D-8 | Organization-correct technician lists | `listMyAppointments` and `listMyAssignments` keep the route gate (`technician: 'self'`) and then keep only the caller's technician rows whose contractor the caller is authorised in for the read permission (asked of the authorizer per contractor), **before** the SQL page limit. The same per-contractor answers give each row's action permissions. Appointments of an ended assignment are excluded in SQL (the displaced technician reads nothing; the access-after period is undecided) | Leaving F6 as is (a technician removed from company B but still holding a row there would see B's visits) |
| D-9 | Homeowner request page | `RequestScreen` reads `current_appointment_id` from the request and shows the card from it; `&appointment=` is no longer read; after a reschedule the page reads the request again (the new current id) instead of moving the address. `trackingHref` loses its appointment argument | Keeping the address parameter as a fallback (two sources of truth) |
| D-10 | Technician appointment page | `loadAppointment` calls `getTechnicianAppointment` only (no fallback to the list); `toView` reads the typed `allowed_actions` through the unchanged allowlist | Keeping the fallback (it hid the refusal) |
| D-11 | Assignee standing (GAP-1) | Not built (FIX-FUL-008). The seam is `visitAllowance` (section 2) | Building it here (scope) |
| D-12 | Logs, audit, events | Reads only: no audit row, no event, no log line carries an id beyond the existing request log; the preview writes nothing in Trust & Risk | |

None of D-1 to D-12 is a Constitution section 31 trigger; D-2 is an additive read on another domain's facade under the FIX-FUL-002 waiver precedent, recorded for the lead.

## 4. The contract per audience

| Audience | Operation | Path | Permission (resource) | Response schema |
| --- | --- | --- | --- | --- |
| Homeowner (household) | `getAppointment` (changed) | `GET /api/v1/appointments/{appointmentId}` | `service-request.read` (property) | `HomeownerAppointmentResponse` = the six appointment fields + `allowed_actions: { reschedule: { windows: [{ starts_at, ends_at }] }, cancel: { reason_codes: [string] } }` |
| Homeowner (household) | `getServiceRequest` (changed) | `GET /api/v1/service-requests/{requestId}` | `service-request.read` (property) | `HomeownerServiceRequestResponse` = the six request fields + `current_appointment_id: uuid \| null` |
| Technician (assignee) | `getTechnicianAppointment` (new) | `GET /api/v1/technician/appointments/{appointmentId}` | `technician.appointment.read` (the contractor of the appointment's live assignee, proven first) | `TechnicianAppointmentResponse` = the six appointment fields + `allowed_actions: ("RESCHEDULE" \| "CANCEL" \| "MARK_EN_ROUTE" \| "MARK_ARRIVED")[]` (unique) |
| Technician (self) | `listMyAppointments` (changed) | `GET /api/v1/technician/appointments` | `technician.appointment.read` (gate: first organization; rows: authorised organizations) | `AppointmentListResponse` (name kept: a removed schema is a breaking change; its items are now `TechnicianAppointmentResponse`) `{ appointments: TechnicianAppointmentResponse[] }` |
| Technician (self) | `listMyAssignments` (new) | `GET /api/v1/technician/assignments?limit&after` | `technician.appointment.read` (as above) | `TechnicianAssignmentListResponse` `{ assignments: TechnicianAssignmentListItem[], next_after: uuid \| null }` |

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
| H-1 | "Set the visit time" needs a server statement that scheduling is allowed now (`SCHEDULE`): its preconditions include a fresh eligibility assessment and the freshness policy (`assessNow`, `freshnessRefusal`), which a read cannot run without writing decision rows. FIX-TECH-020 shows the form from the job list's `current_appointment_id` being `null` and lets the server's `scheduleAppointment` answer; the cleaner answer (a `SCHEDULE` word computed through previews) is recommended to FIX-FUL-008, which owns the eligibility half of the allowance | FIX-TECH-020, FIX-FUL-008 |
| H-2 | `listMyAssignments` (`GET /technician/assignments`) is the "My jobs" source: items carry `current_appointment_id` (open the appointment page with it) and the homeowner windows (the form's bounds); paging by `next_after` | FIX-TECH-020 |
| H-3 | GAP-1 narrows `visitAllowance` (section 2); the contract does not change. The frozen visit's words disappear | FIX-FUL-008 |
| H-4 | The booking offer may list the case's requests; the homeowner page now finds the appointment from the request, so the offer's request links need no appointment id | FIX-FUL-006 |
| H-5 | Part 2a can assert the technician's buttons and the homeowner card against the real composition with no stub; the two unmocked specs here are its building blocks (fixtures `seedVisit`) | FIX-VS-004 Part 2a |
| H-6 | `listMyJobOffers` keeps the first-organization gate with all organizations' rows (F6); the D-8 filter should be applied there too | next Fulfillment requirement |

## 7. Open decisions

| ID | Question | Placeholder (fails closed) | Who |
| --- | --- | --- | --- |
| OD-FUL-007-01 | How is a homeowner offered a replacement time? The reschedule command takes an exact arrival window the homeowner proposes, while round 20 decided that a homeowner picks morning/afternoon blocks and the technician places the 120-minute arrival window (OD-W4-17). Options: (A) the homeowner's reschedule becomes a request for new blocks and the technician places the window (a command change, FIX-FUL-006/008); (B) the server offers arrival windows derived from the technician's availability on a grain the founder names; (C) the homeowner cancels and books again | `reschedule.windows` is always `[]`: the homeowner sees no reschedule; cancel works | lead (product mechanic, recommend A), founder if B |

OD-W4-09 (address), OD-W4-10 (cancellation reasons and consequences) and OD-W4-05/06 (location, ETA) are unchanged and fail closed.

## 8. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. Commits `c879fd83` (implementation), `f86db362` (tests, browser proofs, documents), `212280c5` (battery fixes), and this record. No migration, no permission, no event.

**Pins changed (read on this branch; the lead re-resolves them at merge):** published operations in `apps/api/src/api.contract.test.ts` 168 -> 170; API routes in `apps/api/src/bootstrap.integration.test.ts` 171 -> 173; Fulfillment HTTP matrix rows 27 -> 29; technician routes in `routes/fulfillment.test.ts` 13 -> 15; Fulfillment query inventory in `queries-matrix.integration.test.ts` 10 -> 13; Trust & Risk facade keys 3 -> 4; contract validate now reports 173 operations.

**Shared-file waiver used (lead to confirm, FIX-FUL-002 precedent):** `domains/trust-risk/src/contracts/public.ts` gains `previewPolicy` (an existing, tested query; no new rule), with its facade test, an integration test, a Trust & Risk specification amendment and the manifest name `PreviewPolicy`.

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

The repository-wide `pnpm test:integration` and `pnpm test:e2e` (by instruction); the other apps/api integration suites not touching these routes; the worker and ai-worker suites (not touched); anything deployed. The browser runs used `--no-deps`. A technician whose FIRST working row (by id) is in an organization that no longer authorises them is refused the whole list by the existing `self` gate even if another organization would allow it (recorded with H-6).
