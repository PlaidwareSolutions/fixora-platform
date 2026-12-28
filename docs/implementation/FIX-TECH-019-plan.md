# FIX-TECH-019 - Phase 1 Plan and Implementation Record (technician: accessibility and field observability)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-019.md` (Wave 5, sequence 21 of 23, P1; owner platform (client); app `apps/technician`). **Review tier: STANDARD** (presentation and client telemetry; no server, contract, authorization, storage or permission rule changes; the reporter is made stricter, never looser).
**Branch / worktree:** `req/FIX-TECH-019-a11y-observability`, `/Users/nawaz/projects/fixora-wt-tech019`, from the final technician stack tip `e8f866a8` (`train/d-technician-stack`: FIX-TECH-015, FIX-TECH-016 Parts 1 and 2, FIX-TECH-017, FIX-TECH-018 Part 1 and FIX-TECH-OWNER-BIND).
**Precedents:** FIX-CON-012 (`docs/implementation/FIX-CON-012-plan.md`, the contractor accessibility baseline: widths, target size, reflow, headings, keyboard, reduced motion); FIX-OBS-002 (`docs/implementation/FIX-OBS-002-plan.md`: identity stamp, label grammar, no identifiers in labels, error reports without message, cause or stack, the `unmatched` route); FIX-TECH-015 D12 (update failures as telemetry, a closed code); FIX-TECH-018 D-3 (`carriesLocation`). The homeowner equivalent (FIX-HO-020) has no plan yet; this plan is its precedent.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set: no retention period, no numeric performance target, no telemetry vendor.
**Server, contract, migration, permission, route, event, configuration key:** none.
**Split:** Part 1 is this branch. Part 2 (workflow abandonment) is described in section 0.3.

## 0. Status of this row, what it leaves for FIX-TECH-016 Parts 3 and 4 and FIX-TECH-018, and what it leaves open

### 0.1 Lead rulings this row builds under (session A, 2026-11-29)

- **FIX-TECH-016 Parts 3 and 4 are not built.** This row emits nothing about photos held on the device (there are none: no photo, evidence metadata or upload link is kept, queued or replayed by any build on this stack) and nothing about a notes or completion-checklist queue (there is none: the queue holds the one type `service.record_finding`). The telemetry catalog (D-3) has no event for a kept photo, a photo replay, a note or a checklist item. When Part 3 or 4 is built, it adds its events to the catalog in its own pull request; the reporter drops any name the catalog does not hold, so an unbuilt part cannot emit by accident (fails closed).
- **FIX-TECH-018 is Part 1 only (no location, no ETA).** This row emits no position, no coordinate, no distance, no arrival estimate and no navigation hand-off event (`navigation_handoff` of specification section 15 is not built: the maps link of FIX-TECH-005 is a plain link and reporting its tap would add nothing the founder asked for). The reporter refuses every location-shaped field by name (FIX-TECH-018's `carriesLocation`) and by value grammar (D-5); tested by fuzzing (AC-3). When OD-W4-05 or OD-W4-06 is decided, any location telemetry is a new decision under OD-W5-16 (option A forbids it) and is not added here.

### 0.2 What the row leaves open (fail-closed placeholders in force)

- **OD-W5-16 (decided option A, values open):** only route, build, error code, correlation id and network state (plus the event name, its kind, the operation id and a closed state) are emitted; **no retention period is assumed** (nothing leaves the device in Staging or Production: the sink stays `silentSink` until a vendor is chosen, OD-HO-001-05 and the FIX-OBS-002 vendor item); **no numeric SLO** and no timing is emitted (a duration is not an option A field).
- **Analytics retention beyond OD-W5-16** and **numeric SLOs**: out of scope by the requirement.
- **Manual accessibility checks** (real screen readers, real phones, contrast in every state): not automatable here; registered as G-TECH-019-1 (section 6).

### 0.3 Split: Part 2 (not built on this branch)

**Part 2: critical workflow abandonment** (Technician App Specification section 20, "Critical workflow abandonment"; Primary Flow 2). A truthful abandonment event needs each form screen to say "this page holds work the person has not sent" (typed words, an open in-place confirmation, a photo in memory): the route alone (FIX-TECH-015's critical-page list) cannot tell a finished visit from an abandoned one, and reporting every departure from a critical page would be noise presented as a signal. That signal is a change to each of the ten form screens (findings, scope, scope change, evidence, parts, completion, visit time, availability, offer and appointment detail), which the brief asks to keep minimal while FIX-SVC-008 Part B changes the parts screen. Part 2 adds one shared `holdsUnsent` hook per screen and one `workflow_abandoned` event (route and a closed `stage` code only), with the same strict reporter. Until then nothing reports abandonment (fails closed: no event is better than a misleading one).

The requirement's Status reads **IN PROGRESS (Part 1: accessibility baseline and field telemetry; Part 2, workflow abandonment, not built)**. All three acceptance criteria are met by Part 1 for the screen states listed in section 4 (the audit names each state it renders and asserts it is on screen); the states it cannot reach without a mocked server are registered (G-TECH-019-4). Part 2 completes Primary Flow 2.

## 1. Understanding

The requirement asks for (Primary Flow): (1) an audit of the Wave 5 technician screens against WCAG 2.2 AA where practical (keyboard, labels, focus, error association, status announcements, touch targets, reduced motion, media alternatives); (2) the documented analytics events and observability fields (build, route, runtime and API errors, correlation ids, network state, media and permission failures, workflow abandonment, feature-flag exposure); (3) documentation of the events and what each does not carry. Invariants: only non-personal operational fields until OD-W5-16 says otherwise (no location, no customer content, no free text); server events decide assignment, completion and payout truth; no numeric performance target. Acceptance: the agreed checks pass on every Wave 5 screen; correlation ids appear in client and server telemetry for the field workflow; no telemetry field carries customer content or location (tested).

Binding sources: Technician App Specification sections 15 (analytics examples), 16 (accessibility list), 18 (no invented SLO), 20 (observability list), 21 (accessibility checks in testing); Client Experience Standard sections 22 (accessibility), 23 (technician: phone first), 28 (analytics fields), 29 (observability list); OD-W5-16 option A; FIX-OBS-002 D2, D3, D5 (identity stamp; labels never identifiers; error reports carry code and category only, V9 open).

### 1.1 Facts from the code (base `e8f866a8`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | One client reporter: `createReporter(sink)` allows six fields (`kind`, `name`, `route`, `code`, `correlationId`, `state`), refuses a field whose name looks like a credential, key, email or subject, and refuses a value outside `[A-Za-z0-9._:/\-[\]]{0,200}`. The sink is the console in development and `silentSink` otherwise (OD-HO-001-05: no vendor) | `apps/technician/src/lib/reporting.ts` | The redaction point exists; this row makes it stricter (D-4, D-5) |
| F2 | **Two call sites report the real address bar**: `useLoad` (`route: window.location.pathname`) and the PWA reports of FIX-TECH-015 (`pwaReport` in `app-context.tsx`). On a job page that path holds the service request id (`/jobs/<uuid>/findings`), an identifier of the homeowner's job, which OD-W5-16 option A does not allow and FIX-OBS-002 keeps out of labels (D3: "a request, user or entity id can never become a metric label") | `lib/use-load.ts`, `lib/app-context.tsx` | **A defect**: fixed by construction in the reporter (D-4), so no call site can send an id in a route again |
| F3 | The reporter does not check event names: about 55 names are reported from 20 files; `FUNNEL_EVENTS` lists only 9 of them | `lib/reporting.ts`, components | D-3: one catalog of every event, enforced by the reporter and pinned by a source scan both ways |
| F4 | Every API call carries `x-correlation-id` (one per user action, `createCorrelation`), `x-request-id` and the client identity headers; the API echoes the correlation id (`answeredCorrelation`), and every failure carries it (`ApiFailure.correlationId`). The queued finding stores its correlation id (`correlation_id` of the envelope) and the replay sends it (`findingIntentOf`) | `packages/api-client/src/client.ts`, `failure.ts`; `lib/offline-queue.ts`, `lib/offline-replay.ts` | AC-2 needs no new identifier: the reports carry the id the call sent (D-6) |
| F5 | The API's request log line carries `correlation_id` and `request_id` for every request (`requestLogFields`), but the E2E API logs at `warn`, so a 2xx or 4xx line never reaches `api.log` in the browser harness; the response header `x-correlation-id` does reach the browser | `apps/api/src/http/request-log.ts`, `apps/api/src/test-support/e2e-server.ts` | AC-2's server half in the browser is the response echo; the log line is pinned by the API's own unit test (`apps/api/src/http/server.test.ts`, "answers a matched route ... logs one line", which asserts `correlation_id` and `request_id` on the line), unchanged. No server change (the brief) |
| F6 | No runtime error, network transition or API failure is reported centrally; only `load_failed` (reads) and a few screen-specific failures exist | components | D-7 adds them in one module, outside the screens |
| F7 | No runtime feature flag exists (Wave 1 decision: no flag store); the only switch is the deploy constant `SERVICE_WORKER_ENABLED` (FIX-TECH-015 D10) | `lib/pwa/identity.ts` | D-8: its exposure is reported once per page load |
| F8 | No permission is ever requested: camera and microphone and geolocation are denied by `Permissions-Policy`; photos come from a file input; location is never read (FIX-TECH-018) | `lib/security-headers.ts`, `components/evidence.tsx`, `lib/location-eta.ts` | "Permission failures" have no source: nothing is reported (section 3, D-9) |
| F9 | Media failures exist: `evidence_upload_failed` with the closed `Problem` code | `components/evidence.tsx`, `lib/evidence.ts` | Kept, catalogued |
| F10 | `@axe-core/playwright` is in the E2E package; every technician spec but two calls `checkAccessibility()` (axe, WCAG 2.0/2.1/2.2 A and AA tags) on its states at Playwright's default 1280 px only. No technician spec checks phone width, reflow, target size, heading order, focus visibility, error association or reduced motion | `tests/e2e/src/harness/fixtures.ts`, `tests/e2e/src/specs/tech-*` | D-1, D-2: one baseline spec over every Wave 5 screen at two widths |
| F11 | The app frame has a skip link and a named `nav`; `:focus-visible` has a 3 px outline; `button` and `input` have `min-height: 44px`; links, `textarea` and `select` have no minimum; there is no `prefers-reduced-motion` guard | `components/app-shell.tsx`, `app/globals.css` | Expected findings; fixed in `globals.css` (D-2) |
| F12 | No Wave 5 screen draws an image, video or audio (evidence rows are text; the brief's media are Wave 4, `components/brief.tsx`) | components | Media alternatives are checked by rule (every `img` has an `alt`, every `video` a captions track) and are vacuous on Wave 5 screens; stated, not claimed |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **The Wave 5 screens audited** | The screens built or changed by FIX-TECH-007 to 012 and 014 to 018: findings (with its offline-queued state), scope, scope change, evidence, parts, completion (`/jobs/[requestId]/...`); credentials (`/credentials`) and the credential alerts on `/home`; the Sync Center (`/sync`); the appointment detail (`/schedule/[appointmentId]`, changed by FIX-TECH-016 Part 2 and FIX-TECH-018 Part 1); the app frame's FIX-TECH-015 parts (the local-state notice and "About this app") on every page. Wave 4 screens (offers, my jobs, brief, visit time, schedule list, availability) keep their own specs' axe checks and are not re-audited | Auditing every technician screen (Wave 4 screens are out of the row; their specs already scan them) |
| D-2 | **The agreed checks** (each per screen, per width) | Widths 320 x 640 (WCAG 1.4.10 reflow floor; the technician app is phone first, CES 23) and 1280 x 800. **A1** axe with the WCAG 2.0, 2.1 and 2.2 A and AA tags, zero violations, named by rule and target. **A2** reflow: no horizontal scroll at 320. **A3** touch targets: every stand-alone control (button, input other than radio and checkbox, select, textarea, a link that is not inside a sentence) at least 44 x 44 CSS px at 320 (the app's own `min-height: 44px`, kept as the project choice; WCAG 2.5.8 AA asks 24). **A4** structure: one `h1`, no skipped heading level, one `main`, a named `nav`, `html[lang]`. **A5** labels: every visible form control has an accessible name (axe `label` plus an explicit check of the computed name). **A6** keyboard and focus: the skip link is the first Tab stop and lands in `main`; no positive `tabindex`; every Tab stop reached (at most 40) shows a visible focus indicator (outline or box-shadow); **A7** error association: on each form screen a local problem (an empty or over-long field) marks the control `aria-invalid` and names the message through `aria-describedby`, and the message is visible; **A8** status announcements: every screen's state text is inside a live region (`role=status`, `role=alert` or `aria-live`), checked on the loaded state and on the error state of A7; **A9** reduced motion: under `prefers-reduced-motion: reduce` no element computes a non-zero animation or transition duration, and `globals.css` holds the guard; **A10** media alternatives: every `img` has a non-empty `alt`, every `video` has a `track[kind=captions]` (vacuous on Wave 5, F12) | Claiming WCAG 2.2 AA conformance (only what is tested is claimed; G-TECH-019-1 holds the rest); a 24 px target (the app already chose 44) |
| D-3 | **Event catalog** (`lib/telemetry/events.ts`) | One frozen record of every event name the app may report: its kind (`funnel` or `error`), what it means, which optional fields it may carry and, in words, what it never carries. The reporter drops a name the catalog does not hold, or a name reported with the other kind. `FUNNEL_EVENTS` becomes the catalog's funnel names. A source scan (`telemetry-scan.test.ts`) extracts every literal name reported in `src` and requires the two sets to be equal, so a new event without a catalog row, or a row no code emits, fails a test. Section 3 is the human copy of the catalog, pinned to it by the same test | A wiki list (drifts). **Amended in the review fix round (minor 3):** the per-event optional fields are enforced by the reporter (a report with an optional field outside its row is dropped), and source scans check every literal report object (T-TS-5) and the positional `(kind, name, code)` reports of the FIX-TECH-015 helpers and `pwaReport` (T-TS-9) against their rows, so no legitimate report is dropped by it |
| D-4 | **Route as a template** | The reporter turns every `route` into the route template of its page (`/jobs/[requestId]/findings`) from one table of the app's pages (`lib/telemetry/route-template.ts`, pinned against `src/app/**/page.tsx` both ways); a path that matches no page becomes `unmatched` (FIX-OBS-002's label); a value that is not path-shaped drops the report. **So no call site can send a job id in a route, whatever it passes** (fixes F2 by construction) | Fixing the two call sites only (the next call site would repeat it) |
| D-5 | **Fields and their checks** (the allowed field list, scanned by AC-3; **corrected in the review fix round, M-1**) | Exactly ten fields: `kind` (`funnel` or `error`), `name` (catalog), `route` (template, D-4, or the literal `unmatched`), `code` (one of the app's own closed codes, `lib/telemetry/vocabulary.ts`, or a server error code **the published contract declares**: for the operation the report names, from that operation's `errorCodes`, otherwise from the union of the `errorCodes` of the operations the app calls; `lib/telemetry/server-codes.ts`, pinned to `contracts/generated/api/operations.json` by T-SC-0), `state` (one of the app's closed states: the client and view states, the upload problems, the completion answers), `correlationId` (a UUID), `operation` (an operation id of the generated contract table), `network` (`online` or `offline`), `app` (`technician`), `build` (the build id grammar of the API header, stamped by the app only). Any other field, any value outside its check, or an optional field outside the event's row drops the whole report (fail closed; never a partial report). So free text, an address, an email, a phone number, a coordinate or an upper-case string shaped like a code (`ZIP_77406`, `MARIA_ALVAREZ`) cannot pass in `code` or `state`. **Limit (corrected in the second review round):** at runtime only the UUID shape of `correlationId` is checked; a call site could pass another UUID (a job's id). The source scans are by variable name, not by data flow: T-TS-6 checks every literal report object's correlation id; T-TS-8 checks, in every file that reports, every `correlationId: <value>` property (an object built before it is reported included) and every binding of a name `correlationId` (only `createCorrelation()` and one named passthrough, the Sync Center's `deps`); T-TS-7 fails any `report(` argument that is not an object literal unless it is a named passthrough. A UUID that reaches a report through a differently named variable or a function parameter named `correlationId` is not caught | Keeping the open `SAFE_VALUE` (it lets `29.7604` and `/jobs/<uuid>` through); a server-code *shape* (the first round's choice: it let `ZIP_77406` through, review M-1) |
| D-6 | **Identity stamp** (FIX-OBS-002 D2) | The app's reporter stamps every report with `app`, `build` (the client build id already sent on every API request as `x-fixora-build-id`) and `network` (`navigator.onLine`). Amends FIX-TECH-015 D12's "never a version, build id": OD-W5-16 option A names "build"; the build id identifies a deploy, never a person, and the PWA reports keep their closed codes | A session id or market id (CES 28 lists them; OD-W5-16 option A does not: refused) |
| D-7 | **Field telemetry module** (`lib/telemetry/field-telemetry.ts`) | `observeApi(api, report)`: every API failure except an abort (the screen left) reports `api_failed` with the operation id, the server's stable code or the failure kind, the client state, the **correlation id the call sent** and the network state; a success reports nothing (no timing, D-0.2). `startFieldTelemetry(window, report)`: `runtime_error` (`uncaught_error` or `unhandled_rejection`; never the message, stack or source, FIX-OBS-002 D5, V9 open), `offline_entered` and `online_restored` on the browser's own events. Composed once in `app-context.tsx`; no screen changes | A wrapper per screen; a fetch monkey-patch (would see other origins) |
| D-8 | **Feature-flag exposure** | `feature_flag_exposed` once per page load with `code` `service_worker_on` or `service_worker_off` (the only switch, F7). A new flag adds a code | Nothing (section 20 names it) |
| D-9 | **Permission failures** | None reported: the app requests no permission (F8); a refused camera on a file input is invisible to the page. Section 3 records it | An event for a permission never asked |
| D-10 | **Correlation through the field workflow** (AC-2) | The queued finding's reports carry its stored correlation id: `offline_operation_queued` (at Save), `offline_operation_committed`, `_conflict`, `_rejected` (at replay, `lib/offline-replay.ts`); the online `technician_finding_saved` carries the intent's id. Three one-line edits in `components/findings.tsx`, one in `offline-replay.ts`. So one id joins the client event at Save, the replayed request's header, the server's echo and log line, and the client event at commit | A new trace header (`traceparent`: not in the contract, FIX-OBS-002 1.6) |
| D-11 | **Fixes** | What the checks surface, in `app/globals.css` first; a component only where markup is wrong (each named in section 8). No copy change, no redesign | |

None of D-1 to D-11 is a Constitution section 31 trigger.

## 3. The analytics and observability events (Primary Flow 3)

Every event is a `funnel` or an `error` report through the one reporter. **Every report carries only:** its kind and name; the route template (never the address bar); and, stamped by the app, `app` (`technician`), `build` (the build id) and `network` (`online` or `offline`). Some carry, as listed, a closed `code` or `state`, the `correlationId` of the API call it describes, or the `operation` id. **No report carries** (enforced by D-5, tested by AC-3): any words a person typed or Fixora stored (findings, scope words, notes, names, addresses, part descriptions, serial numbers), a price or amount, a location, coordinate, distance or arrival estimate, a person's, job's, work order's, offer's, appointment's, photo's or company's id, an email or phone number, a credential, token, session, idempotency key or signed link, an error message, stack or cause, a duration, a version string other than the build id, or a session or market id. Server canonical events, not these reports, decide assignment, completion and payout truth.

Optional fields per event (`c` correlationId, `s` state, `k` code, `o` operation):

| Event | Kind | Means | Optional fields |
| --- | --- | --- | --- |
| `sign_in_started`, `sign_in_completed` | funnel | the sign-in ceremony began, ended signed in | - |
| `sign_in_failed` | error | the sign-in ceremony failed | s |
| `invitation_registered` | funnel | an invitation was registered for this sign-in | - |
| `invitation_accepted`, `invitation_not_accepted` | funnel | Fixora accepted the invitation; did not (not valid, or already a member) | - |
| `invitation_accept_failed` | error | accepting an invitation failed | s, c |
| `technician_context_viewed` | funnel | the profile and eligibility screen loaded | - |
| `technician_profile_started`, `technician_profile_submitted` | funnel | the technician's own profile was started, submitted | - |
| `technician_profile_step_failed` | error | a profile step failed | s, c |
| `job_offers_viewed`, `job_offer_opened` | funnel | the offer list, one offer, loaded | - |
| `job_offer_accept_confirmed`, `job_offer_decline_confirmed` | funnel | an offer response was confirmed by Fixora | - |
| `jobs_viewed`, `schedule_viewed`, `calendar_viewed`, `appointment_opened` | funnel | my jobs, the schedule, the week calendar, one appointment loaded | - |
| `appointment_reschedule_confirmed`, `appointment_cancel_confirmed` | funnel | Fixora confirmed a reschedule, a cancellation | - |
| `availability_saved` | funnel | Fixora saved the technician's availability | - |
| `visit_time_opened`, `visit_time_confirmed` | funnel | the visit-time screen loaded; Fixora confirmed the time | - |
| `findings_viewed`, `work_order_accepted` | funnel | the findings screen loaded; Fixora accepted the work order | - |
| `technician_finding_saved` | funnel | Fixora confirmed a finding | c |
| `scope_viewed`, `scope_confirmation_started`, `scope_confirmation_completed`, `work_started` | funnel | the scope screen loaded; the confirmation step opened; Fixora confirmed the scope; Fixora started the work | - |
| `scope_change_viewed`, `scope_change_started`, `scope_change_requested`, `rejection_path_recorded` | funnel | the scope-change screen loaded; the proposal step opened; Fixora recorded the request; Fixora recorded the rejection path | - |
| `evidence_viewed`, `evidence_captured` | funnel | the evidence screen loaded; a photo was chosen and its upload started | - |
| `evidence_attached`, `evidence_upload_recovered` | funnel | Fixora attached a photo; attached it after an earlier try failed | - |
| `evidence_upload_failed` | error | a photo upload did not complete (media failure) | s (the closed upload problem) |
| `parts_viewed`, `installed_part_recorded` | funnel | the parts screen loaded; Fixora recorded a part | - |
| `tasks_viewed`, `work_task_recorded` | funnel | the tasks screen loaded; Fixora recorded a work task (FIX-TECH-022) | - |
| `completion_viewed`, `completion_attempted` | funnel | the completion screen loaded; the completion was sent | - |
| `completion_confirmed` | funnel | Fixora completed the work | s |
| `completion_refused` | error | Fixora did not complete the work | s (the closed completion answer) |
| `offline_operation_queued` | funnel | a finding was kept on the device, not sent | c |
| `offline_operation_committed`, `offline_operation_conflict`, `offline_operation_rejected` | funnel | the replay's answer: saved, conflicted, refused | c |
| `sync_center_viewed`, `sync_send_now`, `sync_review_reapply`, `sync_answer_removed`, `sync_unconfirmed_forgotten` | funnel | the Sync Center loaded; Send now; a reapply reviewed; an answer removed; a kept send forgotten | - |
| `pwa_update_available`, `pwa_update_applied` | funnel | a new build is ready; the person applied it | k |
| `pwa_registration_failed`, `pwa_update_failed`, `local_state_rejected`, `offline_replay_suspended` | error | the FIX-TECH-015 failures | k |
| `load_failed` | error | a screen's server read failed | s, c |
| `api_failed` | error | any API call failed (not an abort) | o, k, s, c |
| `runtime_error` | error | an uncaught error or unhandled rejection in the page | k |
| `offline_entered`, `online_restored` | funnel | the browser reported the device offline, online | - |
| `feature_flag_exposed` | funnel | the page loaded with the service worker switch on or off | k |
| `workflow_abandoned` | funnel | a person left a form screen (route change or `pagehide`) while it held work not sent; added by Part 2 (`docs/implementation/FIX-TECH-019-part2-plan.md`) | k, required, one of the closed stages `entry_unsent`, `photo_unsent`, `confirm_open` (no other event may carry them) |

Not built and therefore not emitted: `offer_accept_attempted`, `assignment_confirmed`, `en_route_started`, `arrival_attempted/confirmed`, `diagnostic_brief_viewed`, `sync_started/completed/conflicted` as separate names (the replay events above stand for them), `navigation_handoff` (section 0.1), any permission failure (D-9), performance timings (section 0.2).

## 4. Acceptance criteria to tests

| Criterion | Named test | Break by hand |
| --- | --- | --- |
| AC-1 the agreed checks (D-2 A1 to A10) pass on every Wave 5 screen, in the states listed here | browser `tech-019-a11y-baseline.spec.ts` (unmocked: jobs and technicians seeded through the real routes, no `page.route`). **Rows (after the review fix round, M-2), each with a marker asserted on screen before any check:** findings (form; a finding kept offline; refused: not this technician's job); scope (form with price; confirmed, work started; ended session); scope change (proposal form); evidence (rows and the add controls; a photo picked, not sent); parts (form); completion (the check as configured); appointment (arrived visit; refused: no such appointment); credentials (status; a staff block's alert; ended session); home (status, no alert; a staff block's alert); Sync Center (nothing waiting; a conflict to review with reapply and remove; the in-place remove confirmation; the FIX-TECH-015 local-state notice; ended session). Per row at 320 and 1280: A1 to A5 (the summary keeps its disclosure marker), A10; per row A6; per form row A7 and A8; A8 status regions and A9 over every row; the page-table test. **Not reached unmocked (G-TECH-019-4):** the Sync Center with a finding still waiting (the sign-in replay sends it, and an offline navigation cannot load the page), the credential-expired alert, and read failures other than the ended session; their mocked states specs (`tech-017-sync-center-states`, `tech-014-credentials-states`) scan them with axe at 1280 only | remove `min-height` from a control; remove `aria-describedby` from one error; add a transition without the guard; the summary as inline-flex; a row whose step does not reach its state |
| AC-2 correlation ids in client and server telemetry for the field workflow | unit `field-telemetry.test.ts` (an API failure's report carries the id the call sent; a success reports nothing; an abort reports nothing); `offline-replay` correlation test (the replay's reports carry the envelope's id, the request sends it); browser `tech-019-field-telemetry.spec.ts` (unmocked: an offline Save reports `offline_operation_queued` with id X; online, the replay request carries `x-correlation-id: X`, the real server answers with `x-correlation-id: X`, and `offline_operation_committed` carries X; a real refused read reports `api_failed` and `load_failed` with the id its request sent and the server echoed). Server log line: pinned by `apps/api/src/http/server.test.ts` (F5) | the replay report without its correlation id; `observeApi` reporting a fresh id |
| AC-3 no telemetry field carries customer content or location | unit `telemetry-fields.test.ts`: the allowed field list is exactly the ten of D-5 and no field name is location-shaped (`carriesLocation`) or content-shaped; fuzzing (seeded) of every field and of extra fields with customer words, addresses, emails, phone numbers, coordinates, job ids in routes: the sink never receives a report containing any of them; the route template test; browser `tech-019-field-telemetry.spec.ts`: with geolocation granted at a set position, the field journey's every report contains none of the typed words, the job's ids, the coordinates or the address | widen the `code` grammar to the old `SAFE_VALUE`; route passed through untemplated |
| Every reported name is catalogued (D-3) | `telemetry-scan.test.ts` (source scan both ways; section 3 pinned to the catalog) | report a name not in the catalog |

## 5. Tests in scope (scoped runs; CI is the full gate)

Technician unit suite; `tsc`, `eslint`, `prettier` for `technician-web` and `e2e-tests`; browser `technician` project: the new `tech-019-*` specs and `tech-015`, `tech-016`, `tech-017` as regressions (`--no-deps`, ports 5900 to 5915, `fixora_test_tech019_e2e`); `node --test scripts/*.test.mjs`; `check-planning-docs.mjs`; the architecture package whole.

## 6. Open decisions and gaps (registered in `docs/execution/wave-5/founder-decisions-needed.md`)

- **G-TECH-019-1 (lead, verification):** what the automated checks cannot prove: a real screen reader's reading order and announcements (VoiceOver on iPhone, TalkBack on Android), real touch on phones, text resize to 200 percent in the browser's own setting, contrast of every transient state axe does not render, and cognitive load. Owed with G-TECH-015-5 in the first Staging session.
- **G-TECH-019-2 (lead, engineering):** Part 2, workflow abandonment (section 0.3).
- **G-TECH-019-4 (lead, verification):** the states of section 4 the unmocked audit cannot reach.
- **G-TECH-019-3 (lead item for session A, server test support; lead's answer in the review fix round):** the E2E API logs at `warn`, so a browser test cannot read the server's request log line for a 2xx or 4xx; the server half of AC-2 in the browser is the response echo, and the log line is proved by the API's unit tests (F5). Changing the E2E log level is a server test-support change, out of this row.
- Carried: OD-W5-16 values (retention), OD-HO-001-05 (telemetry vendor; the sink stays silent outside development).

## 7. Out of scope

Numeric SLOs and timings; analytics retention; a telemetry vendor or sink; Part 2 (abandonment); FIX-TECH-016 Parts 3 and 4 and FIX-TECH-018's location and ETA (section 0.1); Wave 4 screens' audit; any server, contract, permission, route or configuration change; the homeowner app (FIX-HO-020).

## 8. Implementation record (2026-11-29)

**Built as planned (Part 1)**, with three additions found while building: (1) the source scan (T-TS-1) found seven reported names the first draft of the catalog had missed (`invitation_accepted`, `invitation_not_accepted`, `evidence_attached`, `evidence_upload_recovered`, `completion_confirmed`, `completion_refused`, reported through ternaries); they are catalogued and in section 3, and `completion_*` carry the closed completion answer as their state; (2) `code` and `state` are **closed vocabularies** (`lib/telemetry/vocabulary.ts`), not a token grammar: a lower-case word such as `leaking` would pass any grammar, so only the app's own codes and states (each list checked against its source type at compile time) pass, and, as first built, the shape of a server error code (**superseded by the review fix round, section 9, M-1: only a code the contract declares for the operation passes**); (3) A7 was tightened after the break-by-hand (below): the problem message itself must be named by the invalid control, not merely some description.

**New files:** `apps/technician/src/lib/telemetry/` `events.ts` (the catalog), `route-template.ts` (the page templates), `vocabulary.ts` (closed codes and states), `field-telemetry.ts` (`observeApi`, `startFieldTelemetry`), and their tests `route-template.test.ts` (T-RT-0 to 2), `field-telemetry.test.ts` (T-FT-1 to 5), `telemetry-fields.test.ts` (T-TF-0 to 5, the AC-3 scan and fuzzing), `telemetry-scan.test.ts` (T-TS-0 to 4); `tests/e2e/src/specs/tech-019-a11y-baseline.spec.ts` (unmocked, 42 tests with the telemetry spec), `tech-019-field-telemetry.spec.ts` (unmocked).
**Changed (small, localized):** `src/lib/reporting.ts` (strict fields, catalog, templates, stamp) and its test; `src/lib/app-context.tsx` (the stamped reporter, the observed API client, the field telemetry effect); `src/lib/offline-replay.ts` (the replay reports carry the envelope's correlation id); `src/components/findings.tsx` (three reports carry their correlation id); `src/components/evidence.tsx` (heading levels: "Add a photo" h3 to h2, "The photo on this page" h4 to h3); `src/app/globals.css` (targets and the reduced-motion guard, appended); the requirement status; the register (G-TECH-019-1 to 3); the specification amendment; a dated note in `FIX-TECH-015-plan.md` H-4. No server, contract, generated file, manifest, migration, event, permission or route changed; no dependency added.

### 8.1 What the checks found (first run against the unmodified screens: 15 of 40 failed)

| Finding | Where | Fix |
| --- | --- | --- |
| Header navigation links 18 px high (A3) | every signed-in screen at 320 | `header.shell a` 44 px (inline-flex) |
| Stand-alone links 18 px high: "Back to My jobs", "The scope of this job", "Photos of this job", "Parts used on this job", "Changes to this scope", "Complete the work", "Your findings on this job", "See your credentials", "Open the (full) diagnostic brief", "Go to the scope of work", "Back to the schedule" (A3) | the job screens, credentials, home, appointment | `p > a:only-child` 44 px. **Trade-off, recorded:** CSS cannot tell a link alone in its paragraph from a link that is the only element inside a sentence; a sentence with exactly one link would get a taller line. The A3 check measures every such link and A2 checks reflow, both pass on every Wave 5 screen |
| "About this app" summary 21 px high (A3) | every page | `summary` 44 px |
| Heading skips h1 to h3 ("Add a photo") (A4) | evidence | h3 to h2, its child h4 to h3 |
| No reduced-motion guard (A9) | stylesheet | `@media (prefers-reduced-motion: reduce)` guard (nothing animates today) |
| After the skip link, the next Tab stop is the footer on screens with no control in `main` (A6) | credentials, home | not a defect: the check was wrong (it required a control inside `main`); it now requires the stop to be past the header |

Passed with no change (on the first round's rows; section 9 adds the states of M-2, which also pass): axe on every audited row at both widths (zero violations), reflow at 320, one `h1`, one `main`, a named `nav`, `html[lang]`, labels on every control, no positive `tabindex`, a visible focus ring on every Tab stop, error association and focus on the invalid control on every form screen, a live region on every screen, media alternatives (vacuous: no Wave 5 screen draws media).

### 8.2 Checks (scoped; CI is the full gate)

| Check | Result |
| --- | --- |
| Technician unit suite (`vitest run` in `apps/technician`) | 85 files, 1403 passed, 1 todo |
| `tsc --noEmit` and `eslint .` (technician and `tests/e2e`) | exit 0 |
| `prettier --check` on `apps/technician`, `tests/e2e` and the touched docs | clean |
| `@fixora/architecture-tests` `test`; `turbo run test:architecture --concurrency=2` | 38 files, 251 passed; 39 of 39 tasks |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `check-planning-docs.mjs` | OK (194 files) |
| `turbo run build` for technician (rebuilt after every app change), homeowner, contractor and the API with its E2E build | successful |
| Browser, `technician` project, `--no-deps` (ports 5900 to 5906, `fixora_test_tech019_e2e`): `tech-019` (both specs), `tech-015`, `tech-016`, `tech-017`, `tech-010`, `tech-007` | 114 of 114 passed |
| Browser, `technician-pwa` project (`tech-015-update-pwa`) | 8 of 8 passed |
| Browser, the WHOLE `technician` project (the stylesheet change reaches every screen) | 354 of 354 passed (8.4 min), no failure, skip or flake |
| Not run | whole-repository `pnpm build`, `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm test:integration`, `contracts:validate`, `test:contract`, `events:validate`, `db:validate` (no server, contract, event or database change; CI) |

### 8.3 Break-by-hand (committed tree first; each restored with `git checkout`; the tree was clean after each)

| Rule broken | Change | Test that failed |
| --- | --- | --- |
| B1 the route is a template | the reporter keeps the caller's route | `reporting.test.ts` D-4, `telemetry-fields.test.ts` T-TF-3, T-TF-5 (3) |
| B2 closed codes | `code` accepts the old open value grammar | `reporting.test.ts` (`code: '29.7604'`), T-TF-3, T-TF-5 (3) |
| B3 the replay report carries the envelope's id | `correlationId` removed from `offline_operation_committed` | `field-telemetry.test.ts` T-FT-5 |
| B4 an API failure report carries the id the call sent | `observeApi` reports a fixed id | T-FT-1, T-FT-2 |
| B5 every reported name is catalogued | the Sync Center reports `sync_sent_now` | `telemetry-scan.test.ts` T-TS-1 |
| B6 the vocabularies are complete | `failed` removed from the completion answers | `tsc`: "Type 'true' is not assignable to type 'false'" |
| B7 (browser, app rebuilt) header links are 44 px | `header.shell a` removed from the target rule | `tech-019-a11y-baseline.spec.ts` A1 to A5 at 320 on all 11 screen states (`A3 target a[Sync] 36x18`, ...) |
| B8 (browser) reduced motion | the guard removed and a button transition added | A9 (`/jobs/[requestId]/findings` moving) |
| B9 (browser) the queued finding's report carries its id | `correlationId` removed from `offline_operation_queued` | `tech-019-field-telemetry.spec.ts` AC-2, AC-3 (`undefined`) |
| B10 (browser) error association | the finding's `aria-describedby` no longer names `finding-problem` | **A7 did not fail at first** (it only required some visible description); tightened to require that every visible `*-problem` message is named by an invalid control and that each invalid control names one; then A7 failed on findings ("A7 message finding-problem is not named by an invalid control") |

## 9. Review fix round (independent review of `f686d2ec`, 2026-11-29: no blocker, two MAJORs, five minors)

| Item | Change | Test that fails when the fix is removed (broken by hand, restored) |
| --- | --- | --- |
| M-1 (privacy) `code` accepted any upper-case snake string (`ZIP_77406`, `LAT_29_7604_LNG_95_3698`, `MARIA_ALVAREZ`, `SN_4471_AB`, `A7135550100_X` were delivered) | A server code passes only when the contract declares it: `lib/telemetry/server-codes.ts` holds the `errorCodes` of `contracts/generated/api/operations.json` for exactly the 41 operations the app calls (the generated client table carries no error codes, and the whole contract table does not belong in the browser bundle; nothing generated is edited); with `operation` present the operation's own list applies, otherwise the union. `observeApi` reports a code the contract does not declare for its operation as `undeclared_code`. The fuzz samples gain upper-case location, name, serial and phone-like strings. D-5 rewritten to what is true | `server-codes.test.ts` T-SC-0 (a code added to the copy that the contract does not hold: failed, with T-SC-1, T-TF-3 and T-TF-5); the per-operation check ignored: T-SC-1 and `field-telemetry.test.ts` T-FT-1b failed |
| M-2 (coverage) states claimed but not rendered | Twelve rows added (section 4), each with a marker asserted visible before any check, so a row cannot audit another state; the blocked technician is seeded as `tech-014-credentials.spec.ts` does (a company, a service zone, an ACTIVE technician, a staff block through Trust & Risk); the ended session by `expirePrincipal`. A7 now reads a group's description (the evidence radios are `aria-invalid` and their fieldset names the problem); A8 no longer counts the always-present FIX-TECH-015 notices. The Sync Center with a finding still waiting could not be reached unmocked and is registered (G-TECH-019-4) instead of claimed | the photo-picked row's step removed: its four tests failed on the marker (`#evidence-picked-heading` not visible) |
| minor 1 the summary lost its disclosure marker | `summary` is a `list-item` with a 44 px line height (no longer inline-flex); A4 asserts every `summary` computes `display: list-item` with a list style; the target check still passes | `summary` back to inline-flex, app rebuilt: A1 to A5 failed ("A4 summary without its disclosure marker: inline-flex") |
| minor 2 the conflict and refused replays' correlation id was unpinned | `field-telemetry.test.ts` T-FT-6 for both outcomes | the id removed from `offline_operation_conflict`: both T-FT-6 cases failed (the two reports share one statement) |
| minor 3 per-event fields were documentation only | Enforced in the reporter (D-3 amended); `telemetry-scan.test.ts` T-TS-5 checks every literal report against its row (no legitimate report is dropped) | enforcement removed: the reporting test "drops an event that carries an optional field outside its catalog row" failed; a `state` added to `sync_center_viewed` at its call site: T-TS-5 failed |
| minor 4 `correlationId` accepted any UUID | Source scan T-TS-6 (the allowed sources, D-5); the runtime limit recorded in D-5 | `observeApi` reporting another variable: T-TS-6 failed |
| minor 5 `currentRoute()` could produce `unmatched`, which the reporter dropped | The reporter accepts the literal `unmatched` | the acceptance removed: the reporting test "accepts the literal unmatched" failed |
| Open questions | The lead keeps `p > a:only-child` (with the summary fix); G-TECH-019-3 is a lead item for session A (server test support: raise the E2E API log level), no code here | - |

### 9.1 Evidence of the fix round

| Check | Result |
| --- | --- |
| Technician unit suite | 86 files, 1412 passed, 1 todo |
| `tsc` and `eslint` (technician-web, e2e-tests); `prettier --check` (technician, e2e, touched docs) | clean |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `check-planning-docs.mjs` | OK (194 files) |
| `@fixora/architecture-tests`; `turbo run test:architecture --concurrency=2` | 38 files, 251 passed; 39 of 39 tasks |
| Technician app rebuilt after the last app change (the break restored) | successful |
| Browser, the WHOLE `technician` project (`--no-deps`, ports 5900 to 5906, `fixora_test_tech019_e2e`) | 391 of 391 passed (9.2 min), no failure, skip or flake; `tech-019-a11y-baseline` 77 of them |
| Browser, the WHOLE `technician-pwa` project | 8 of 8 passed |

## 10. Second review round (`6693f627`, 2026-11-29: no blocker or major; six minors)

| Item | Change | Test that fails when the fix is removed (broken by hand, restored) |
| --- | --- | --- |
| 1 T-TS-6 could be fooled by a UUID that is not a correlation id | T-TS-7: every `report(` argument in a reporting file is an object literal, a positional FIX-TECH-015 form, or one of five named passthroughs; T-TS-8: in every reporting file, every `correlationId: <value>` property and every binding of `correlationId` comes from an allowed source. D-5's claim corrected to what is true (scans by variable name; at runtime only the UUID shape) | (a) `const failure = { correlationId: requestId }` in the findings screen: T-TS-8 failed; (b) `const correlationId = requestId`: T-TS-8 failed; (c) `reporter.report(fields)` with a prebuilt object: T-TS-7 failed |
| 2 weak markers (`main h1`, `main form`, `main form textarea`) | The arrived visit: `[data-testid="appointment"] [data-testid="appointment-state"]` with the text "Marked arrived."; parts: `[data-testid="part-form"]`; scope change: `[data-testid="change-form"] textarea` (and their submit buttons inside those forms) | the arrived row pointed at `/schedule`: its 3 tests failed on the marker; the parts row at the findings page and the scope-change row at the parts page: their 8 tests failed |
| 3 the `unmatched` literal could be widened | The reporting test also requires `unmatched MARIA`, `unmatchedZIP_77406`, `unmatched/29.7604`, `unmatched/`, `UNMATCHED` and ` unmatched` to be dropped | the reviewer's mutation (any `unmatched*` prefix accepted and passed through): the test failed |
| 4 T-TS-5 covered literal reports only | T-TS-9: the positional `report('kind', 'name', 'code')`, `pwaReport(...)` and `report('offline_replay_suspended', code)` forms carry only their row's fields and kind | `report('funnel', 'findings_viewed', 'offered')` in the update controller: T-TS-9 (and T-TS-1) failed |
| 5 T-SC-0 missed an operation called through a variable | T-SC-2: every `.call(` names its operation as a string literal, except the observer (`api.call(operation, input)` in `observeApi`), `hasOwnProperty.call` and the replay gate's method call. **Limit (fail-safe):** the replayer's guarded caller forwards the replay's own literal calls through `(api.call as ...)(operation, input)`; an operation reached only that way would read its codes as `undeclared_code`, which costs accuracy, never privacy | `api.call(op, {})` through a variable added to a library file: T-SC-2 failed |
| 6 leftover text | Section 8's server-code sentence and "axe on every screen" now point to section 9; section 9's row count corrected to twelve | - |

### 10.1 Evidence of the second round

| Check | Result |
| --- | --- |
| Technician unit suite | 86 files, 1416 passed, 1 todo |
| `tsc` and `eslint` (technician-web, e2e-tests); `prettier --check` (technician, e2e, the plan) | clean |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `check-planning-docs.mjs` | OK (194 files) |
| `@fixora/architecture-tests`; `turbo run test:architecture --concurrency=2` | 38 files, 251 passed; 39 of 39 tasks |
| Technician app rebuilt (no app change in this round; the build is current) | successful |
| Browser, the WHOLE `technician` project (`--no-deps`, ports 5900 to 5906, `fixora_test_tech019_e2e`), which holds both `tech-019` specs | 391 of 391 passed (9.3 min), no failure, skip or flake; `tech-019-a11y-baseline` 77, `tech-019-field-telemetry` 2 |

