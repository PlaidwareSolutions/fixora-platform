# FIX-TECH-020 - Phase 1 Plan and Implementation Record (technician: my jobs and setting the visit time)

**Requirement:** `docs/requirements/wave-4/FIX-TECH-020.md` (Wave 4, sequence 19 of 22, P0; owner platform (client); app `apps/technician`). Review tier **STANDARD**.
**Branch / worktree:** `req/FIX-TECH-020-my-jobs-visit-time`, `/Users/nawaz/projects/fixora-tech020`, from `req/FIX-FUL-007-visit-read-model` at `3e62b40c` (main plus FIX-SUP-006 and FIX-FUL-007, both in review and merging today).
**Builder's brief:** `docs/execution/wave-4/exit-readiness-plan.md` section 2.6 and gap G-6; section 6 (the UTC item, "if small"); founder round 20; FIX-FUL-007 hand-offs H-1 and H-2; FIX-SUP-006 D-6/D-7 (the technician's own availability routes).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, **lead-adopted**, implemented at once. No founder, legal or commercial value is set. Two gaps the screen cannot close without a server change are registered (section 7), not built: the client holds no server code (lead instruction).
**Server, contract, migration, permission, event:** none in the first round. **Widened by the lead's ruling after review (section 8):** two additive read fields on the Fulfillment read model and the API contract (`arrival_window_minutes`, `time_zone`) and one declared port; still no migration, permission, route, event or rule change.

## 1. Understanding

After accepting an offer, a technician had no screen that lists the job once they leave the offer page, a staff-assigned job (no offer) appeared nowhere, and no screen called `scheduleAppointment` (gap G-6). FIX-FUL-007 added `listMyAssignments` (`GET /technician/assignments`): every live assignment of the caller in the organizations that authorise them, offer-born and staff-assigned alike, with area, trade, the homeowner's windows, `current_appointment_id` (of the assignment) and `can_schedule`. This requirement builds the two screens on it: **My jobs** and **Set the visit time** (OD-W4-04 A: the homeowner gives windows; the technician places the arrival window inside them and inside their own declared availability).

### 1.1 Facts from the code (branch base `3e62b40c`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `TechnicianAssignmentListItem` = `id, service_request_id, assigned_at, ended_at, trade_code, postal_code, service_region_id, availability_windows[{starts_at, ends_at}], version, current_appointment_id, can_schedule`. No time zone, no arrival length, no technician id, no address. Paged by `limit` (1 to 50) and `after`/`next_after` | `contracts/api/openapi.yaml` | The list is the only source; it is read through an allowlist |
| F2 | `can_schedule` is "the scheduling command's state rule accepts (request ASSIGNED or SCHEDULED, assignment live, no live appointment of it)"; eligibility, freshness, policy and the window stay the command's. H-1: show the form exactly when the item says `can_schedule: true`, never infer from `current_appointment_id` or a state word | FIX-FUL-007 plan H-1, contract | The form is offered from `can_schedule` alone; the command's answer is final |
| F3 | `scheduleAppointment` (`POST /technician/service-requests/{requestId}/appointment`, `Idempotency-Key` required, body `{starts_at, ends_at}`, 201 `AppointmentCommandResponse`, CONFIRMED in the same transaction). Order of refusals: identity (unknown, foreign, unassigned, **ended assignment**: 403 `FULFILLMENT_ACTOR_NOT_PERMITTED` or `AUTH_FORBIDDEN` from the route), no scope or no active scheduling version (422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`), policy source down (503 `FULFILLMENT_POLICY_UNAVAILABLE`), pool down (503 `FULFILLMENT_PORT_UNAVAILABLE`), freshness (422 `FULFILLMENT_ELIGIBILITY_STALE`, `FULFILLMENT_ELIGIBILITY_UNDETERMINED`), not eligible (`FULFILLMENT_NOT_ELIGIBLE`), the window (422 `FULFILLMENT_APPOINTMENT_WINDOW_INVALID` with `details.reason` one of `LENGTH`, `IN_THE_PAST`, `OUTSIDE_HOMEOWNER_WINDOWS`, `OUTSIDE_TECHNICIAN_AVAILABILITY`, plus two homeowner-window reasons the policy can give), calendar clash (409 `FULFILLMENT_APPOINTMENT_OVERLAP`), the state rule (409 `FULFILLMENT_INVALID_STATE_TRANSITION` / `FULFILLMENT_PRECONDITION_NOT_MET`). The body has no `expected_version`; a lost response retried with the same key replays the stored 201 (FIX-API-003) | `appointment-commands.ts` `scheduleAppointment`, `windows.ts` `refuseAppointmentWindow`, `fulfillment-application-errors.ts`, route `fulfillment.ts` | The settle table of section 3 reads each code; "stale version" can only reach the screen as `VERSION_CONFLICT`/a conflict, read as "changed, re-read" |
| F4 | The window must be **exactly** the active scheduling version's `arrivalWindowMinutes` (120 in OD-W4-04, but a per-version policy value), start at or after the server's now, lie inside one homeowner window and inside one window of the assignee's declared availability, and clash with no live appointment of the technician. The lead time and horizon apply to the **homeowner's** windows at submission, not to the technician's choice | `refuseAppointmentWindow`, `schedulingValues` | The client can know two of these from data it may read (the homeowner windows on the item, its own availability); the length is **not stated** to the technician by any response (gap G-TECH-020-2); overlap and eligibility are the server's |
| F5 | The technician reads their own availability through `getMyAvailability` (`GET /technicians/{technicianId}/my-availability`, FIX-SUP-006 D-6); the technician id comes from the TECH-001 self reads (`loadTechnicianContext`). The list item names no technician id, so for a person with records in two companies the client cannot tell which record's availability binds a job | `lib/availability.ts`, `lib/context.ts` | D-7 |
| F6 | No technician-facing response carries a time zone: not the list item, not the appointment, not the availability. `time_zone` exists on the homeowner's property geography and on `checkServiceability` (permission `serviceability.check`, held by the homeowner role only, migration 0018). The windows are UTC instants (`date-time`) | contract, migrations | The UTC item of exit plan section 6 is **not small** (it needs a server field): D-11, gap G-TECH-020-1 |
| F7 | The intent store (`lib/action-intents.ts`) keys one unresolved intent per subject with the exact payload; TECH-004 D7: a stored intent found on load is never resent by itself ("Check with Fixora" resends the same key and body) | `action-intents.ts`, `appointment-detail.tsx` | Reused with a new action `schedule`, subject = the request id |
| F8 | Source scans (`lib/source-scan.test.ts`) pin the operations the app calls, ban restating server rules (`TOO_SOON`, `TOO_FAR`, `lead time`) in TECH-004-era files (every new file is scanned by default), ban `allowed_actions` outside `lib/appointments.ts`, ban a request id rendered as text, and ban guessed zones in schedule components | `source-scan.test.ts` | New files obey them; the operation list and the zone scan are extended |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Routes and navigation | `/jobs` (My jobs) and `/jobs/[requestId]/visit-time` (Set the visit time), beside the existing `/jobs/[requestId]/brief`. Header link "My jobs" between "Job offers" and "Schedule"; the accepted-offer card links to My jobs (`to-my-jobs`) and its note no longer says no screen schedules the job | A `/jobs/[requestId]` workspace (the specification's later "Job workspace": more than this row needs); the visit-time form inside the list (a long list with an open form loses its place on every poll) |
| D-2 | My jobs source and polling | `listMyAssignments`, read through an allowlist (`lib/jobs.ts` `toJob`: id, request id, trade, ZIP, windows, `current_appointment_id`, `can_schedule`; `service_region_id`, `assigned_at`, `version` are not rendered). Every page is read on each load (`after` = `next_after`) up to **4 pages (200 jobs)**; if more remain the screen says so. The TECH-002 poller (30 s, visible only, manual Refresh, "Last updated", a failed poll keeps the last list and says so). Call bound pinned by a unit test (at most 4 calls per load) | One page only (a 51st job would vanish); unbounded paging on a polled screen (lesson 8) |
| D-3 | Order | Unscheduled first (`can_schedule` true), then the rest, each group in the server's order (oldest first). The client re-orders only; it derives nothing from it | Sorting by a window time (a rule nobody decided) |
| D-4 | What a job shows | Trade code, area (ZIP, "Area not stated" when null), the homeowner's windows (UTC, labelled), and exactly one way forward: `current_appointment_id` present -> "Open the appointment" (`/schedule/{id}`, whose buttons are the server's words); else `can_schedule` -> "Set the visit time"; else the neutral "No visit time can be set from here right now." Plus the diagnostic brief link (`briefPath`, as the appointment detail offers it). Never inferred from a state word. No address, name, contact, ETA or location (OD-W4-05, 06, 09) | Showing `service_region_id` (an opaque id means nothing to a person); a "status" word (the item has none) |
| D-5 | Set the visit time: how the form finds its job | The page loads the same bounded list and finds the item by `service_request_id`; absent = "This job is not in your jobs" (a stranger's or an ended job, the same words, no oracle: the server decides what the list holds). The form shows only when the item says `can_schedule: true`; otherwise it says no visit time can be set here and links back (and to the appointment when one exists) | `getAssignment` by request id (carries no `can_schedule`; H-1 names the list item) |
| D-6 | Candidate times (**superseded by D-15 after review**) | **Candidate ranges** = every non-empty intersection of a homeowner window (from the item) with a window of the technician's own declared availability (`getMyAvailability`), in time order, dropping a range that has already ended by the device clock (a hint; the server's clock decides `IN_THE_PAST`). The technician chooses a range and enters the arrival window's start and end inside it. The client checks only that both are real minutes, the end is after the start, and both lie inside the chosen range. **It does not know the arrival length** (no response states it to a technician, F4): the form says the window must be the length Fixora sets and that Fixora answers if it is not (the requirement's fallback, FIX-TECH-004 H5; gap G-TECH-020-2). Overlap with the technician's other appointments, eligibility and freshness are the server's (requirement: "the client computes no allowance and no lead time"). No range -> the form is not shown; the screen says the homeowner's windows and your availability do not meet, with a link to Availability | Hard-coding 120 minutes (a per-version policy value copied by hand, lesson 7); subtracting the technician's other appointments (the requirement leaves overlap to the server); offering the homeowner windows alone (the command refuses outside the technician's availability) |
| D-7 | A person with records in two companies | The list item names no technician record (FIX-FUL-007 D-7), so the client cannot tell which record's availability binds a job: the ranges use the **union** of the availability of every record the person holds, and the screen says that Fixora checks the availability of the company the job came through. One record (the pilot case) is exact | Asking the server for the record (a server change, not this lane); refusing to offer anything (blocks the common case for a rare one) |
| D-8 | Idempotency | The TECH-004 intent store with a new action `schedule`, subject = the request id, payload `{starts_at, ends_at}`, written before the send and resent unchanged on every retry. A double tap is one send (in-flight guard and the same stored key). A lost response keeps the key ("not confirmed", "Check with Fixora" resends the same key and body, and the server replays the 201). A stored intent found on load is shown as not confirmed and never resent by itself (TECH-004 D7), even when the list says `can_schedule: false` (the earlier send may be what scheduled it). A different window while one is unresolved is refused locally ("blocked") | A new key per tap (two sends could schedule twice if the first was accepted) |
| D-9 | Refusals | Section 3. Each state reads the server's code (and, for the window, `details.reason` when it is one of the four the technician's choice can cause) and says what was not done and what the person can do; no reason is claimed that the code does not prove, no timing is promised | Copy keyed on the message text (presentation, not contract) |
| D-10 | After success | The command's answer (CONFIRMED) is shown with "Open the appointment" (`/schedule/{id}`): the appointment page reads the server's words (FIX-FUL-007), so buttons are never drawn from the command answer. My jobs then lists the job with "Open the appointment" | Navigating automatically (the confirmation must be read; focus moves to it) |
| D-11 | Times and zones (exit plan section 6 item) (**superseded by D-16 after review**) | **Not small; registered (gap G-TECH-020-1), times stay UTC with the label.** No technician-facing response carries a zone (F6), and the one read with a market zone is homeowner-only and keyed by today's ZIP mapping (not the request's stored region). Showing local time needs a server field (for example `time_zone` on the list item and on the technician appointment read, resolved from the request's market). The inputs read the typed minute as UTC (`lib/time.ts`, the one place to change), as every technician screen does | Guessing the browser's zone (the device may be anywhere; a wrong hour books a wrong visit); calling `checkServiceability` (a homeowner permission and a different question) |
| D-12 | Accessibility and selectors | Polite live region with its own test id and **no** `role="status"` (lesson 11: new always-present UI reuses no app-wide selector); focus moves to the new state when the form is replaced; labelled inputs and a fieldset for the ranges; `time` elements carry the instant; axe on My jobs (empty and with jobs) and the form | Reusing the appointment detail's live region markup (`role="status"`, shared by many specs) |

None of D-1 to D-12 is a Constitution section 31 trigger; nothing changes a server, a contract or a domain.

## 3. The settle table (`lib/visit-time.ts` `settleSchedule`)

| Server answer | Screen state | Copy (gist) and way forward |
| --- | --- | --- |
| 201 | `scheduled` | "Visit time set. Fixora confirmed it." The window (UTC), "Open the appointment", back to My jobs |
| 422 `FULFILLMENT_APPOINTMENT_WINDOW_INVALID`, reason `LENGTH` | `window_length` | Not the arrival-window length Fixora sets for this job; nothing changed; choose again |
| same, `IN_THE_PAST` | `window_past` | The start had already passed when Fixora checked; choose a later time |
| same, `OUTSIDE_HOMEOWNER_WINDOWS` | `window_outside_homeowner` | Not inside one of the homeowner's windows; choose again |
| same, `OUTSIDE_TECHNICIAN_AVAILABILITY` | `window_outside_availability` | Not inside your availability as Fixora holds it; choose again or update your availability (link) |
| same, any other or no reason | `window_invalid` | Fixora did not accept that window; it does not say why here |
| 409 `FULFILLMENT_APPOINTMENT_OVERLAP` | `overlap` | Overlaps another appointment of yours; choose another time; link to the schedule |
| `FULFILLMENT_NOT_ELIGIBLE` | `not_eligible` | Fixora does not allow you to take this visit now; nothing changed; contact your company or Fixora (no block reason shown) |
| `FULFILLMENT_ELIGIBILITY_STALE`, `FULFILLMENT_ELIGIBILITY_UNDETERMINED` | `eligibility_unconfirmed` | Fixora could not confirm right now that you can take this visit; nothing changed; try again later or contact Fixora |
| 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE` | `policy_absent` | Scheduling is not available for this job right now; nothing changed; contact Fixora |
| 409 `FULFILLMENT_INVALID_STATE_TRANSITION`, `FULFILLMENT_PRECONDITION_NOT_MET`, `VERSION_CONFLICT` or any other conflict | `changed` | Fixora did not accept a visit time for this job as it stands now; the job is read again and shown as the list now states it (with its appointment link if one exists) |
| 403 (`FULFILLMENT_ACTOR_NOT_PERMITTED`, `AUTH_FORBIDDEN`: not yours, ended, unknown), 404 | `forbidden` | This job is not available to you; nothing changed; back to My jobs |
| 400 validation | `invalid` | Fixora did not accept that request; nothing changed |
| no answer (timeout, offline, 503 `FULFILLMENT_POLICY_UNAVAILABLE`/`FULFILLMENT_PORT_UNAVAILABLE`/`DATABASE_*` after the runner's retries, in progress, rate limited, session expired, unreadable) | `unconfirmed` | Not confirmed and not final; "Check with Fixora" resends the same key and body (it cannot schedule twice); the key is kept |
| anything else | `failed` | The shared failure view with the support reference |

## 4. Test matrix mapped to the acceptance criteria

| Acceptance criterion | Tests |
| --- | --- |
| AC-1 Against the real server a technician accepts an offer, finds the job in My jobs, sets the visit time and sees the appointment with its allowed buttons | Browser, **unmocked** `tests/e2e/src/specs/tech-020-my-jobs.spec.ts` (real E2E composition, no `page.route`): accept on the offer page, the accepted card's link to My jobs, the job listed unscheduled with "Set the visit time", the form's range from the real homeowner window and the real availability, send, "Visit time set", "Open the appointment" shows CONFIRMED and exactly the server's words (compared with `getTechnicianAppointment`), My jobs now links the appointment, **and the homeowner's request page shows the scheduled card** |
| AC-2 A staff-assigned job appears and can be scheduled | Same spec: staff escalate and assign through the real `/manage` routes (no offer exists), the job appears in My jobs and is scheduled through the form |
| AC-3 A double tap or a lost response schedules once | Unmocked: a double click sends once (one POST, one key) and the technician holds one appointment. Mocked (contract-guarded): a lost response is "not confirmed", the check resends the SAME key and body, the replayed answer shows; a reload with the stored intent sends nothing by itself. Unit: intent store and `sendSchedule` reuse the key |
| AC-4 Accessibility baseline (axe) | axe on My jobs (empty, with jobs) and the form in the browser specs |
| A technician not on the job sees nothing | Unmocked: another technician's My jobs does not list it, the visit-time page says the job is not in their jobs, and the server refuses the schedule (403) |
| Every refusal has truthful copy and a way forward | Unit `visit-time.test.ts` (every row of section 3) and `visit-time.test.tsx` (each state's copy and links, static markup); mocked browser states for the window, overlap, not eligible, policy absent and forbidden refusals |
| The form offers only what the client can know | Unit: ranges = intersections, ended ranges dropped, union over records, structural checks (inside the chosen range); browser: no range -> no form and a link to Availability |
| No address, no zone guessed, no rule restated | Source scans extended (operations, zone scan for the new components); unit: the allowlist drops hostile fields |

## 5. Open decisions

None blocking. Two gaps registered in `docs/execution/wave-4/founder-decisions-needed.md` (section 7). OD-W4-09 (address) stays open and fails closed: no address is shown.

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | **Closed by this requirement after review (D-14, D-15).** G-TECH-020-2: state the arrival length to the technician (for example `arrival_window_minutes` on the list item from the active scheduling version, read as the allowance reads it), so the form can offer a start and compute the end instead of asking for both | FIX-FUL-008 or the lead (a Fulfillment read change) |
| H-2 | **Closed for My jobs, the form and the appointment page (D-14, D-16); still open for the schedule list rows, the availability editor and the technician-side reschedule entry (FIX-TECH-004 H1/H5, Fulfillment contract owners).** G-TECH-020-1: state the market's zone on technician responses (the list item and the technician appointment read), so `lib/time.ts` can show local time beside UTC | Fulfillment contract owners / the lead |
| H-3 | A full `SCHEDULE` allowance (eligibility and freshness through previews, FIX-FUL-007 H-1) would let the list hide "Set the visit time" for a technician the command will refuse | FIX-FUL-008 |
| H-4 | Part 2a can drive My jobs and the visit-time form with the test ids of `tech-020-my-jobs.spec.ts` (`my-jobs-list`, `job-schedule`, `visit-range`, `visit-start`, `visit-end`, `send-visit-time`, `visit-open-appointment`) | FIX-VS-004 Part 2a |
| H-5 | The list item names no technician record; for a person in two companies the ranges are the union of their availability (D-7). The record (or its contractor) on the item would make them exact | Fulfillment contract owners (with H-1) |

## 7. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. No server, contract, migration, permission, event or pinned count changed (published operations, API routes, staff routes, matrices: untouched). The technician app's source-scan operation list gains `listMyAssignments` and `scheduleAppointment` (client calls of existing operations).

**Files.** New: `apps/technician/src/lib/jobs.ts`, `lib/visit-time.ts`, `components/my-jobs.tsx`, `components/visit-time.tsx`, `app/jobs/page.tsx`, `app/jobs/[requestId]/visit-time/page.tsx`, their unit tests; `tests/e2e/src/specs/tech-020-my-jobs.spec.ts` (unmocked), `tech-020-visit-time-states.spec.ts` (mocked, contract-guarded). Changed: `lib/routes.ts` (`jobs`, `visitTimePath`), `lib/action-intents.ts` (action `schedule`), `components/app-shell.tsx` (header link), `components/job-offer-detail.tsx` (link to My jobs), `lib/source-scan.test.ts`, `lib/routes.test.ts`; `tests/e2e/src/harness/fulfillment-fixtures.ts` (`staffAssign` through the real `/manage` escalate and assign routes); the technician app specification (amendment of 2026-11-24); `founder-decisions-needed.md` (G-TECH-020-1, G-TECH-020-2); the requirement status.

### 7.1 Test evidence

| Suite | Result |
| --- | --- |
| Technician app unit (whole package) | 32 files, 488 passed, 1 todo; of them new or extended: `jobs.test.ts` 8, `visit-time.test.ts` 48, `my-jobs.test.tsx` 9, `visit-time.test.tsx` 23, `routes.test.ts` 14, `source-scan.test.ts` 15 |
| Browser, **unmocked** `tech-020-my-jobs.spec.ts` (real E2E composition, no `page.route`) | 3 passed: accept on the offer page -> My jobs -> the form's range from the real window and availability -> a double tap sends ONE request -> one appointment -> the appointment page shows exactly the server's words -> My jobs links it -> the homeowner's request page shows it scheduled; a staff-assigned job (escalate + assign, no offer) appears and is scheduled; a stranger sees no job, the form page says "not in your jobs", the server answers 403 |
| Browser, mocked `tech-020-visit-time-states.spec.ts` (every 2xx checked against the contract) | 14 passed: signed-out redirect, list order and links, empty/refused/outage and a failed poll, lost response then the check with the SAME key and body, reload sends nothing, seven refusals, a state conflict re-read, no range / not schedulable / a structural problem |
| Browser, whole technician project (`--no-deps`, database `fixora_test_tech020_e2e`, offset ports 5420 to 5425) | 126 passed |
| Battery: `pnpm install --frozen-lockfile --offline`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture` (30), `contracts:validate`, `test:contract`, `events:validate`, `bundles:check`, `check-planning-docs` (139 files), `workspace:test` (1399 passed) | all exit 0 |

### 7.2 Break-by-hand (12 of 12 failed as they must; each reverted, tree clean)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | The form opens whatever `can_schedule` says | browser "no range, a job that may not be scheduled ..." |
| B2 | The list offers the form without `can_schedule` | unit "a job with neither says so plainly ..." |
| B3 | A truthy non-boolean `can_schedule` opens the form | unit "can_schedule is true only when the server says exactly true" |
| B4 | Paging unbounded on a polled screen | unit "review lesson 8: a polled load makes at most MAX_JOB_PAGES calls ..." |
| B5 | Ranges not cut by the technician's availability | unit candidate ranges (3 tests) |
| B6 | A retry gets a new key | unit "calls scheduleAppointment with the stored body and key ..." |
| B7 | The window reason read without `Object.hasOwn` | unit "the window refusal with reason __proto__ ..." |
| B8 | A stored intent resent by itself on load | browser "a reload with an unresolved intent ... sends nothing by itself" |
| B9 | "No answer" resolves the key | unit settle table (6 tests) |
| B10 | No in-flight guard on a tap | browser, unmocked: the double tap sent 2 requests (same key) |
| B11 | The availability read through the administrator route | unit "reads the self route of every record ..." and the source scan's operation list |
| B12 | Times in a guessed zone | source scan "times are never rendered in a guessed zone" |

B1, B8 and B10 were broken in one build of the app (three different code paths) and each named browser test failed on its own assertion.

### 7.3 Not run or not verified (first round; **superseded by 8.5 and 9.3**)

The repository-wide `pnpm test:integration` and `pnpm test:e2e` (by instruction); the chromium browser project (no homeowner file changed; the homeowner page is asserted from the technician project); `platform/database` integration (no migration or database code touched); any apps/api integration suite (no server or shared harness changed); anything deployed. `apps/api/dist/e2e` had to be rebuilt by hand (`tsc -p tsconfig.e2e.json`): `pnpm build` does not build it and the copy in the worktree predated FIX-SUP-006.

## 8. Review record (tier STANDARD, one independent reviewer, 2026-11-24) and the lead's ruling

**Verdict of the review.** The client was technically sound and server-authoritative (idempotency, the refusal mapping, no rule restated, the unmocked proof confirmed), but the form was judged **not practically completable by a real technician**: nobody could learn the window length, the commonest refusals were unexplained, and times were entered in UTC on a native control. The owner's goal for the wave is that the cofounder tests through the real screens.

**Lead ruling (2026-11-24).** This lane may make the minimal additive server change that closes its two registered gaps: (A1) the arrival length, (A2) the region's zone and (A3) the earliest and latest start, on the job item and the technician's single appointment read, read-model only (no rule, route, migration or permission); then the client offers one start in the region's zone. Why: a form a person cannot complete does not meet the wave's goal, and the two gaps were already registered with this remedy; the change is additive, in the read model, and two other lanes (FIX-FUL-008, FIX-FUL-009) edit Fulfillment at the same time, so it is kept small.

### 8.1 Decisions of the second round

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-14 | Server fields | `arrival_window_minutes` (`integer \| null`, minimum 1) and `time_zone` (`string \| null`) on every `TechnicianAssignmentListItem` (required) and on `TechnicianAppointmentResponse` (optional: present on `getTechnicianAppointment`, never on `listMyAppointments` rows). The arrival length is asked exactly as `scheduleAppointment` asks: `schedulingAsk` (the command's own context builder) over the homeowner's stored windows at the request's submission time, Trust & Risk `previewPolicy` (records nothing), `valuesOf` of the version the preview named, read by `arrivalMinutesOf` (the command's own reader). It is the version's value whatever the preview's outcome; null when no scope, a refused context, no active version, an unreadable source or a non-number. Asked after the read transaction closed; one preview per distinct scope (canonical JSON), one values read per version. The zone comes through a new declared port `RegionTimeZonePort` (`application/ports/region-time-zone.ts`), composed in `apps/api` (`createRegionTimeZoneAdapter`) over Home Intelligence's own `ListMarkets` query, one read per page or single read; Fulfillment reads no Home Intelligence table and the port is optional (absent or failing: null) | A field on the request stored at booking (none exists for the zone; adding one is a migration); Home Intelligence's facade (it exposes no zone; a new facade operation would be a second shared-file edit); the property's geography per job (a personal-data read per row); a constant 120 (a per-version policy value) |
| D-14b | A3, earliest and latest start | **Not built; reported (lead ruling item B applied by analogy).** The command's TOO_SOON / TOO_FAR are the policy's answer about the **homeowner's stored windows measured from the request's submission time** (`schedulingValues(..., { at: request.requestedAt })`); the start the technician chooses is bound only by "not in the past" (`refuseAppointmentWindow`). No pure function of the command bounds the technician's start for lead time, so `earliest_start`/`latest_start` derived from it would be a rule the command does not enforce (lesson 7 and 9). The form offers starts inside the homeowner windows (which the policy admitted at submission) and not before the device's now | Deriving `requestedAt + leadDays` / `+ horizonDays` (hides starts the command accepts near the horizon; a second rule) |
| D-15 | One start | The form offers a **day** choice and a **start** choice (selects, no native date-time control). The starts are instants: every multiple of 30 minutes since the epoch (the :00 and :30 marks of any zone whose offset is a whole half hour; **an engineering step, not a business value**) inside a meeting of a homeowner window with the technician's own availability, at or after the device's now, where the whole stated length fits. The end is the start plus `arrival_window_minutes`; a preview line says "Arrive between ... and ...". With no stated length, no time is offered ("This app cannot offer times for this job right now. Try again later, or contact Fixora."). With nothing to offer, the empty side is named in neutral words (no homeowner time ahead; your availability does not overlap; they overlap but no window fits), never a number | Free start typing (a native control shows a zoneless local value); a step that is a policy value (none is decided) |
| D-16 | Zones and DST | `lib/zoned-time.ts`, the one place: the zone named as its generic name and IANA id ("Central Time (America/Chicago)"), every format with an explicit `timeZone` from the server field (a source scan bans the device zone, literal zones and `toLocale*`), UTC with the label when none or unusable. **DST by construction:** starts are instants labelled locally with their abbreviation, so a non-existent local time (spring forward) is never offered and a repeated one (fall back) is offered twice, told apart ("1:30 AM CDT", "1:30 AM CST"); no typed wall time is ever converted to an instant on the device. The appointment page shows its window in the stated zone, named. The schedule list rows, the availability editor and the reschedule entry keep UTC (out of this ruling) | Converting a typed local time and asking the person to disambiguate (more failure modes, nothing gained once the choices are instants) |
| D-17 | Review minors | (4) `TOO_SOON`/`TOO_FAR` get their own words, about booking this visit at the homeowner's times (the source-scan ban is narrowed for `lib/visit-time.ts` alone, deliberately: it reads the server's reason by name and computes nothing); after any window refusal the job and the lists are read again and the person is back at the choice with the reason shown and focused. (5a) the deep link pages to the end of the list (`findMyJob`, at most 40 pages = 2,000 jobs; beyond that it says the job was not found among those read, never "not yours"); the polled list keeps its 4-page bound (200 jobs), unscheduled first; **registered limit:** a technician with more than 200 live jobs does not see the newest ones on My jobs (the page says more exist). (5b) a stored send whose job is gone shows "Check with Fixora" and "Forget it on this device" (forgetting undoes nothing on the server). (5c) two companies: an availability refusal repeats the note and does not send the person to edit availability; a refused (closed) record is said. (5d) 503, rate limiting and an expired session are definite "not taken: not set" (key kept, "Try again"); timeouts, network failures, unreadable and ambiguous answers, "in progress" and `DATABASE_COMMIT_UNKNOWN` stay unknown. (5e) a new day clears the start; nothing is pre-filled. (5f) `aria-invalid` and focus to the offending control. (5g) "Choose the times again" on `changed`. (5h) G-TECH-020-1 and 2 closed as built (the remaining UTC screens named with their owner) | |

### 8.2 The final contract of the new fields

| Schema | Field | Type | Present | Derived from |
| --- | --- | --- | --- | --- |
| `TechnicianAssignmentListItem` | `arrival_window_minutes` | `integer \| null`, min 1 | always | `schedulingAsk` -> `previewPolicy` -> `valuesOf` -> `arrivalMinutesOf` (the schedule command's path), per distinct scope |
| `TechnicianAssignmentListItem` | `time_zone` | `string \| null`, max 64 | always | `RegionTimeZonePort` over Home Intelligence `ListMarkets` (region -> its market's `time_zone`) |
| `TechnicianAppointmentResponse` | `time_zone` (the arrival length was removed from this read in round 3, m1) | as above | `getTechnicianAppointment` only | as above, for the appointment's request |

### 8.3 Call bounds before and after

| Read | Before (FIX-FUL-007 pins) | After |
| --- | --- | --- |
| `listMyAssignments`, any page length | 1 transaction, 4 statements; no outside call | 1 transaction, **4 statements (unchanged)**; after it closes: **1 preview per distinct scope, 1 values read per version, 1 zone read** (Home Intelligence `ListMarkets`, one transaction); none while the transaction is open (pinned: `schedule-facts.integration.test.ts` "bounds") |
| `getTechnicianAppointment` | 1 transaction, at most 7 statements; 1 preview, 1 values read, 1 pool read, none inside | round 2: 2 previews, 2 values reads, 1 zone read. **Round 3 (m1): back to 1 preview and 1 values read (no arrival length on this read), plus 1 zone read (+1)**, none with the transaction open; pinned by `schedule-facts.integration.test.ts` "review m2" (previews, values reads, zone reads, statements, and the open-transaction count at each outside call); the `visit-allowance` pin is back at 1 preview |
| `listMyAppointments` | 3 statements, no outside call | unchanged (no new field on its rows) |

### 8.4 DST behaviour (America/Chicago, `lib/zoned-time.test.ts`)

- **Spring forward, Sun 8 Mar 2026 (2:00 AM CST becomes 3:00 AM CDT).** Homeowner window 07:00Z-10:00Z, 60-minute length: the starts offered are 1:00 AM CST, 1:30 AM CST, 3:00 AM CDT, 3:30 AM CDT, 4:00 AM CDT. No 2:xx start exists to be offered.
- **Fall back, Sun 1 Nov 2026 (2:00 AM CDT becomes 1:00 AM CST).** Window 05:30Z-08:30Z, 60 minutes: 12:30 AM CDT, 1:00 AM CDT, 1:30 AM CDT, 1:00 AM CST, 1:30 AM CST; the two 1:00 AM starts are 06:00Z and 07:00Z. A 120-minute window from 1:30 AM CDT is shown ending at 2:30 AM CST.

### 8.5 Evidence of the second round (branch merged with `origin/main` at `e2207199`)

| Suite | Result |
| --- | --- |
| Battery: `pnpm install --frozen-lockfile --offline`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture` (30), `contracts:validate`, `test:contract`, `events:validate`, `bundles:check`, `check-planning-docs` (140 files) | all exit 0 |
| `pnpm run workspace:test` | 1399 passed, 0 failed (the first run failed one test, FIX-HOME-006 AC-02 "no source holds the launch time zone as a constant": the launch zone's name was written out in a doc comment of `lib/zoned-time.ts` and in the two `.spec.ts` files, which that scan does not treat as tests; the comment now uses another zone and the specs build the name, then it passed) |
| Fulfillment unit (whole package) | 24 files, 305 passed (new `technician-schedule-facts.test.ts` 4) |
| Fulfillment integration (whole package) | 21 files, 371 passed (new `schedule-facts.integration.test.ts` 5; `visit-allowance.integration.test.ts` with four expectations moved: the technician keys, the arrival preview, the single-read preview count 1 -> 2, the job keys) |
| Fulfillment contract | 41 passed |
| API unit (whole package) | 48 files, 967 passed (the new adapter: 2 tests) |
| API integration: `fulfillment-visit-read`, `fulfillment-matrix`, `bootstrap`, `tech-006-brief`, `vs-004-book-match-dispatch` | 5 files, 82 passed, 2 expected fail (the GAP-1/GAP-2 pins, unchanged) |
| Technician app unit (whole package) | 33 files, 494 passed, 1 todo |
| Browser, **unmocked** `tech-020-my-jobs.spec.ts` | 4 passed: the journey now with the region's zone named on My jobs, the form and the appointment page, every offered start inside the homeowner window with the whole 120 minutes fitting and not in the past, a start whose window would overrun not offered, ONE start chosen and the created appointment exactly the policy's length, the homeowner's card; the staff-assigned job (no region: the UTC path) scheduled by one start; the stranger; a tampered send (a stored 60-minute window resent with its key) refused `LENGTH` by the real server, said truthfully, the person returned to the choice and nothing set |
| Browser, mocked `tech-020-visit-time-states.spec.ts` (every 2xx checked against the contract) | 18 passed |
| Browser, whole technician project (`--no-deps`, offset ports, database `fixora_test_tech020_e2e`) | 131 passed |

**Pins:** no route, published operation, staff route, permission, policy or matrix count moved (no operation was added). The only moved bound is the single read's preview count (1 -> 2), section 8.3.

**Not run:** the repository-wide `pnpm test:integration` and `pnpm test:e2e`; the chromium browser project (no homeowner file changed; the homeowner card is asserted from the technician project); the other apps/api integration suites (the shared harness `identity-api.ts` was not changed: it composes no zone port, so the HTTP suite asserts the null path, and the real composition is proven by the browser); `platform/database` integration (no migration). `apps/api/dist/e2e` is rebuilt by hand (`tsc -p tsconfig.e2e.json`).

### 8.6 Break-by-hand of the second round (each reverted, tree clean)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S1 | A(1) the arrival length is a constant (120) | integration "the value is the active version's, never a constant" (the first run passed with a constant because the fixture is 120; the test was added and then failed as it must) |
| S2 | A(1) one preview per request instead of per scope | integration "a page of jobs: four statements, one preview per distinct scope ..."; unit "one preview per distinct scope" |
| S3 | A(2) the zone is not the request's region's | integration "the zone: the request region through the port ..." |
| S4 | A(2) one zone read per region instead of per page | integration bounds test; unit "one call for the distinct regions" |
| C1 | DST: labels without the zone abbreviation | `zoned-time.test.ts` spring forward, fall back, spanning window (3) |
| C2 | DST/zone: days grouped in UTC instead of the stated zone | `zoned-time.test.ts` "formats an instant in that zone" |
| C3 | Item 3: a start whose window does not fit is offered | `visit-time.test.ts` offered starts (4) |
| C4 | Item 3: the empty side misnamed (no overlap read as no fit) | `visit-time.test.ts` "names the empty side" |
| C5 | The end computed with a constant length | `visit-time.test.ts` "the body: the end is the start plus the stated length" |
| C6 | Review 5d: a 503 read as "may or may not" | `visit-time.test.ts` "review 5d" (5) |
| C7 | Review 4: TOO_SOON without its own words | `visit-time.test.ts` the window refusal table |
| C8 | No stated length guessed as 120 | `jobs.test.ts` "the arrival length is a whole number of minutes ..." |

## 9. Review record, round 3 (tier STANDARD, one independent reviewer, 2026-11-24)

Verdict: no Blocker, one Major, ten minors; mergeable after fixes. Fixed on the branch (draft PR #408, `origin/main` `666087c0` merged in by the lead).

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | When the applying version refuses the request itself (TOO_SOON, TOO_FAR, WINDOW_TOO_SHORT: fixed for the request, whatever the start), the list still stated a length, so every offered start was refused and the person looped; WINDOW_TOO_SHORT arrived as LENGTH and the page said the window was not the set length | **Server:** `arrival_window_minutes` is null unless the version ALLOWS the request. The list keeps one preview per distinct scope and one values read per version, and judges each request with the scheduling policy's own pure `evaluate` over the command's own `schedulingAsk` context (the function Trust & Risk runs for the command; no second rule, no extra call). The existing "cannot offer times right now" state then shows. **Client:** a refusal no other start can cure (TOO_SOON, TOO_FAR, and LENGTH when the window sent was the stated length) shows neutral words, "Choosing another time would not change this. Contact Fixora about this job.", and does not return to the choice; a LENGTH refusal of a window that was NOT the stated length (stale or tampered) still returns to the choice with the length read again. Tests: integration "review M1: a version activated after booking that DENIES the request" (a two-day lead: TOO_SOON; a 600-minute length over an 8-hour window: LENGTH; the list states null and the command refuses), unit "review M1" (too soon, too far, too short; one allowed and one denied in one scope), client unit `refusalIsForTheJob`, component "review M1", mocked browser (LENGTH with the stated length and TOO_SOON: no form, no "choose again", "Contact Fixora") |
| m1 | The single read asked a second preview and values read | Reuse of the allowance's version needs `visitAllowance` (the FIX-FUL-008 seam) to return its decision, so the field was **dropped** from `getTechnicianAppointment` and from `TechnicianAppointmentResponse` (no screen reads it there; never on `main`). The single read is back to 1 preview and 1 values read |
| m2 | The single read's bounds not pinned as 8.3 states | New `schedule-facts.integration.test.ts` "review m2": one transaction, at most 7 statements, 1 preview, 1 values read, 1 zone read, and the transaction count at the preview, the values read and the zone read all 0 |
| m3 | A vacuous browser assertion | Replaced: the last offered start plus the stated length fits the homeowner window, and one step later would not |
| m4 | A meeting that fits but is off the :00/:30 marks could be reported `no_fit` | `offerStarts` also offers the meeting's own (clipped) start and its latest fitting start; DST labelling unchanged (unit "review m4") |
| m5 | Starts clashing with the technician's own appointments were offered | The form reads `listMyAppointments` once and hides starts whose window overlaps an appointment in `SCHEDULED`, `CONFIRMED`, `EN_ROUTE` or `ARRIVED` (the states the server's calendar check counts), as a display hint only; a failed read hides nothing; all hidden is the new `all_busy` state with a link to the schedule (unit "review m5", component) |
| m6 | A client maximum the contract does not have | `MAX_ARRIVAL_MINUTES` dropped: any safe integer of at least 1 is kept |
| m7 | The new port not recorded | Fulfillment specification (the FIX-TECH-020 amendment): a section 11 bullet; ADR-0011 "Wave 4 port" engineering note in the Wave 3 style; `ports:` in `domains/marketplace-fulfillment/manifest.yaml` with the single entry `RegionTimeZone` -> `home-intelligence` `ListMarkets` (`kind: query`); `scripts/validate-workspace.mjs` accepts it (REPO_DOMAIN_MANIFEST_PORT) and the architecture suite passes |
| m8 | The adapter is not over a facade on the decision pool (P1) | **Recorded, not changed:** the Home Intelligence facade (`createHomeIntelligenceFacade`: `getGeographyPath`, `listServiceRegions`) exposes no market zone, so the adapter stays over the composition-root application query `ListMarkets` (its own read transaction on the request pool). Adding a facade operation would be a second shared-file edit to another domain; the ADR-0011 note names it as the follow-up that restores P1 |
| m9 | TOO_SOON/TOO_FAR titles spoke of the chosen time | Titles now: "The homeowner's times are sooner/later than Fixora now allows for booking this visit" |
| m10 | 7.3 stale; no round-3 record | 7.3 marked superseded; this section |
| note | CONTEXT_INVALID treated as "no version" | Now like the `windowStats` TypeError: the next request of the same scope asks (unit test) |
| note | The HOME-006 scan | Not changed |

### 9.1 Break-by-hand of round 3 (each reverted from a committed tree; tree clean)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| R1 | Server M1: the length stated whatever the version's outcome for the request | unit "review M1" (2); integration "review M1: a version activated after booking that DENIES the request" |
| R2 | Note: CONTEXT_INVALID read as "no version" | unit "review note: a context the schema refuses lets the next request of the scope ask" |
| R3 | Client M1: every refusal returns to the choice | unit "review M1: a refusal no other start can cure"; mocked browser "a refusal for the length ..." and "... booking rules (the homeowner times are too soon) ..." (2 failed) |
| R4 | m4: the meeting's own and latest fitting starts not offered | unit "a meeting that starts off the step ..." and "review m4" (2) |
| R5 | m5: clashing starts not hidden | unit "review m5" |

### 9.2 Evidence of round 3

| Suite | Result |
| --- | --- |
| Battery: install, build, lint, format:check, typecheck, test:architecture (30), contracts:validate, test:contract, events:validate, bundles:check, check-planning-docs (140), workspace:test (1399 passed, 0 failed) | all exit 0 |
| Fulfillment unit / integration (whole package) | 24 files, 308 passed / 21 files, 373 passed (`schedule-facts` 7, including "review M1" and "review m2") |
| API unit; API integration (`fulfillment-visit-read`, `fulfillment-matrix`, `bootstrap`, `tech-006-brief`, `vs-004-book-match-dispatch`) | 48 files, 967 passed; 5 files, 82 passed, 2 expected fail (the GAP-1/GAP-2 pins) |
| Technician app unit | 33 files, 499 passed, 1 todo |
| Browser: `tech-020` (4 unmocked, 18 mocked, contract-guarded) | 22 passed |
| Browser: whole technician project (`--no-deps`) | 131 passed |

**Pins:** the single read's preview pin in `visit-allowance.integration.test.ts` is back at 1 (round 2 had moved it to 2); no route, operation, permission or matrix count moved. `TechnicianAppointmentResponse` lost the round-2 `arrival_window_minutes` (never on `main`).

### 9.3 Not run

The repository-wide `pnpm test:integration` and `pnpm test:e2e`; the chromium browser project (no homeowner file changed); the other apps/api integration suites (the shared harness is unchanged); `platform/database` integration (no migration); anything deployed.

## 10. Merge with FIX-FUL-008 (stack order: #406, #407, #410, #411, then this #408)

Merged `origin/req/FIX-FUL-008-gap1-gap2` into this branch. Six conflicts, each resolved by keeping both lanes:

| File | Resolution |
| --- | --- |
| `apps/api/src/bootstrap.ts`, `apps/api/src/test-support/e2e-server.ts` | Both imports kept (`activeTechnicianIdsOf` from FIX-FUL-008, `createRegionTimeZoneAdapter` from this lane) |
| `queries.ts` | `technicianAppointmentView(runtime, gathered, permitted, standing, zones?)`: FIX-FUL-008's standing feeds the allowance; the zone is read after it, outside the transaction. `gatherMyAssignments(runtime, tx, rows, page, active)` returns this lane's `GatheredAssignments`; FIX-FUL-008's `can_schedule` (`assigneeMayAct` AND the state rule) is kept unchanged inside it |
| `contracts/application.ts` | The single read: FIX-FUL-008's standing read after the transaction, then the zone port. The job list: the standing read (`activeTechnicianIdsOf`) BEFORE the transaction, the gather inside, the arrival length and the zone AFTER it |
| Fulfillment specification | Every amendment kept, in order: FIX-FUL-007, FIX-DIAG-010, FIX-FUL-008, then FIX-TECH-020 |
| ADR-0011 | Both notes kept: the FIX-DIAG-010 Wave 4 port, then this lane's ("Wave 4 port, second") |

**A frozen (non-ACTIVE) assignee.** Its job item still states the arrival length under this lane's rule (the version's answer for the request does not depend on the assignee), but `can_schedule` is false (FIX-FUL-008), and the technician app checks `can_schedule` before the length, so the form is not shown (the "No visit time can be set here right now" state). The appointment read gives it no words (FIX-FUL-008, unchanged).

**Call bounds after the merge (re-derived from the merged code, both lanes' pins hold):**

| Read | Fulfillment transaction | Outside calls (none while the transaction is open) |
| --- | --- | --- |
| `listMyAssignments` (any page length) | 1 transaction, 4 statements | before it: 1 standing read (FIX-FUL-008); after it: 1 preview per distinct scope, 1 values read per version, 1 zone read |
| `getTechnicianAppointment` | 1 transaction, at most 7 statements | after it: 1 standing read (FIX-FUL-008), 1 preview, 1 values read, 1 pool read, 1 zone read |
| `listMyAppointments` | 1 transaction, 3 statements | before it: 1 standing read (FIX-FUL-008); no other |

The standing count is now also asserted in this lane's two bounds tests (`schedule-facts.integration.test.ts`); FIX-FUL-008's pins in `visit-allowance.integration.test.ts` are unchanged.

**Second merge (FIX-FUL-008 at `c4215a74`)** brought FIX-DIAG-010's `TradeCatalog` into the architecture suite's pinned list of declared ports (`tests/architecture/src/lib/rules/domain-cycle.test.ts`); this lane's `RegionTimeZone` is added after it, in manifest order (6 -> 7 entries).

**Evidence of the stack merge.** Battery: install, build, lint, format:check, typecheck, test:architecture (30), contracts:validate (no regeneration needed), test:contract, events:validate, db:validate (61 migrations, 0060 and 0061 from the stack), bundles:check, check-planning-docs, workspace:test (1422 passed). The whole CI unit step `turbo run test`: 78 of 78 tasks (run with `--concurrency=1`: under a load average above 100, `ai-worker`'s `main.test.ts` and Fulfillment's generated-state test timed out in the parallel run and pass alone). Fulfillment unit 314, whole integration package 22 files, 388 passed. API unit 50 files, 988 passed; API integration (`fulfillment-visit-read`, `fulfillment-matrix`, `bootstrap`, `tech-006-brief`, `vs-004-book-match-dispatch`, `service-routes`, `supply-matrix`) 7 files, 152 passed (FIX-FUL-008 turned the two GAP pins into passing rows). Technician app unit 499 (+1 todo). Browser, whole technician project (now including `ful-008-takeover`): 132 passed.

## Amendment 2026-12-27: D-15, review m4 and m5, free time first

Two valid starts could be lost: late in an open window (the next half-hour mark was past the last start that fits, so `no_fit`), and in a gap between two of the technician's visits that starts off a mark (`all_busy`). `offerStarts` now takes the live appointments out of each meeting before it looks for starts, and every free span offers its earliest and latest fitting start and the half-hour marks between; in a span already open, five-minute and then one-minute marks are tried only when no wider mark fits. Starts are whole minutes after the device's now. `no_fit` means no window fits even without the appointments, `all_busy` that only they are in the way, and "the only one that fits" that no other minute does. Both forms drop a start that passes while the page is open and look at the clock again at the moment of sending. The step stays an engineering choice, not a business value, and the overlap stays the server's to judge.
