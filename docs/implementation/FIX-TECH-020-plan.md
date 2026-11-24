# FIX-TECH-020 - Phase 1 Plan and Implementation Record (technician: my jobs and setting the visit time)

**Requirement:** `docs/requirements/wave-4/FIX-TECH-020.md` (Wave 4, sequence 19 of 22, P0; owner platform (client); app `apps/technician`). Review tier **STANDARD**.
**Branch / worktree:** `req/FIX-TECH-020-my-jobs-visit-time`, `/Users/nawaz/projects/fixora-tech020`, from `req/FIX-FUL-007-visit-read-model` at `3e62b40c` (main plus FIX-SUP-006 and FIX-FUL-007, both in review and merging today).
**Builder's brief:** `docs/execution/wave-4/exit-readiness-plan.md` section 2.6 and gap G-6; section 6 (the UTC item, "if small"); founder round 20; FIX-FUL-007 hand-offs H-1 and H-2; FIX-SUP-006 D-6/D-7 (the technician's own availability routes).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, **lead-adopted**, implemented at once. No founder, legal or commercial value is set. Two gaps the screen cannot close without a server change are registered (section 7), not built: the client holds no server code (lead instruction).
**Server, contract, migration, permission, event:** none. The screens consume existing operations only.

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
| D-6 | Candidate times | **Candidate ranges** = every non-empty intersection of a homeowner window (from the item) with a window of the technician's own declared availability (`getMyAvailability`), in time order, dropping a range that has already ended by the device clock (a hint; the server's clock decides `IN_THE_PAST`). The technician chooses a range and enters the arrival window's start and end inside it. The client checks only that both are real minutes, the end is after the start, and both lie inside the chosen range. **It does not know the arrival length** (no response states it to a technician, F4): the form says the window must be the length Fixora sets and that Fixora answers if it is not (the requirement's fallback, FIX-TECH-004 H5; gap G-TECH-020-2). Overlap with the technician's other appointments, eligibility and freshness are the server's (requirement: "the client computes no allowance and no lead time"). No range -> the form is not shown; the screen says the homeowner's windows and your availability do not meet, with a link to Availability | Hard-coding 120 minutes (a per-version policy value copied by hand, lesson 7); subtracting the technician's other appointments (the requirement leaves overlap to the server); offering the homeowner windows alone (the command refuses outside the technician's availability) |
| D-7 | A person with records in two companies | The list item names no technician record (FIX-FUL-007 D-7), so the client cannot tell which record's availability binds a job: the ranges use the **union** of the availability of every record the person holds, and the screen says that Fixora checks the availability of the company the job came through. One record (the pilot case) is exact | Asking the server for the record (a server change, not this lane); refusing to offer anything (blocks the common case for a rare one) |
| D-8 | Idempotency | The TECH-004 intent store with a new action `schedule`, subject = the request id, payload `{starts_at, ends_at}`, written before the send and resent unchanged on every retry. A double tap is one send (in-flight guard and the same stored key). A lost response keeps the key ("not confirmed", "Check with Fixora" resends the same key and body, and the server replays the 201). A stored intent found on load is shown as not confirmed and never resent by itself (TECH-004 D7), even when the list says `can_schedule: false` (the earlier send may be what scheduled it). A different window while one is unresolved is refused locally ("blocked") | A new key per tap (two sends could schedule twice if the first was accepted) |
| D-9 | Refusals | Section 3. Each state reads the server's code (and, for the window, `details.reason` when it is one of the four the technician's choice can cause) and says what was not done and what the person can do; no reason is claimed that the code does not prove, no timing is promised | Copy keyed on the message text (presentation, not contract) |
| D-10 | After success | The command's answer (CONFIRMED) is shown with "Open the appointment" (`/schedule/{id}`): the appointment page reads the server's words (FIX-FUL-007), so buttons are never drawn from the command answer. My jobs then lists the job with "Open the appointment" | Navigating automatically (the confirmation must be read; focus moves to it) |
| D-11 | Times and zones (exit plan section 6 item) | **Not small; registered (gap G-TECH-020-1), times stay UTC with the label.** No technician-facing response carries a zone (F6), and the one read with a market zone is homeowner-only and keyed by today's ZIP mapping (not the request's stored region). Showing local time needs a server field (for example `time_zone` on the list item and on the technician appointment read, resolved from the request's market). The inputs read the typed minute as UTC (`lib/time.ts`, the one place to change), as every technician screen does | Guessing the browser's zone (the device may be anywhere; a wrong hour books a wrong visit); calling `checkServiceability` (a homeowner permission and a different question) |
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
| H-1 | G-TECH-020-2: state the arrival length to the technician (for example `arrival_window_minutes` on the list item from the active scheduling version, read as the allowance reads it), so the form can offer a start and compute the end instead of asking for both | FIX-FUL-008 or the lead (a Fulfillment read change) |
| H-2 | G-TECH-020-1: state the market's zone on technician responses (the list item and the technician appointment read), so `lib/time.ts` can show local time beside UTC | Fulfillment contract owners / the lead |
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

### 7.3 Not run or not verified

The repository-wide `pnpm test:integration` and `pnpm test:e2e` (by instruction); the chromium browser project (no homeowner file changed; the homeowner page is asserted from the technician project); `platform/database` integration (no migration or database code touched); any apps/api integration suite (no server or shared harness changed); anything deployed. `apps/api/dist/e2e` had to be rebuilt by hand (`tsc -p tsconfig.e2e.json`): `pnpm build` does not build it and the copy in the worktree predated FIX-SUP-006.
