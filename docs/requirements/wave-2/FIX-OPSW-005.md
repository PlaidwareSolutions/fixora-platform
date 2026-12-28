# FIX-OPSW-005 - AI review queue and workbench

**Status:** DONE  
**Wave:** 2 - Diagnosis (moved from Wave 8 by catalog correction C-3, 2026-11-04)  
**Sequence:** 19 of 20  
**Priority:** P0  
**Owner:** client/operations  
**Participating domains:** Diagnosis & AI (the review routes, read and called only; one read-only addition to the queue answer, amendment A-40); Customer & Identity (`GetCurrentUserContext`, read only)  
**Client applications:** Operations (`apps/operations`, Railway service `operations-web`)  
**Dependencies:** FIX-OPSW-001, FIX-DIAG-002, FIX-DIAG-004, FIX-DIAG-005 (and, for the held-case chain it shows, FIX-DIAG-007 Part 1, merged)  
**Review tier:** HIGH (staff authorisation, protected evidence of a home, a safety close). `/security-review` is required before the pull request is marked ready.  
**Required reading:** Operations App Specification (sections 1 to 11, 14 to 17, 20, 21, 24); Client & Experience Architecture Standard (sections 3 to 8, 21 to 26, 30, 34); `apps/operations/README.md`; `docs/requirements/wave-2/FIX-OPSW-001.md` and `docs/implementation/FIX-OPSW-001-plan.md` (hand-offs H-5a, H-10, M-1 to M-5, R-1, the pages-hold-no-data rule, the axe waiver); `docs/runbooks/diagnosis-review.md`; `docs/requirements/wave-2/FIX-DIAG-007.md` and its plan; `docs/implementation/FIX-DIAG-005-plan.md`; `docs/04-domains/03-diagnosis-ai.md` (amendments A-12 to A-31); `docs/execution/wave-2/founder-decisions-needed.md` section 1; ADR-0012, ADR-0013, ADR-0014; Architecture Constitution (sections 3, 5, 6, 11, 14, 16, 20, 21, 31, 33)

**Early start:** Lane F of the Wave 2 sequence, before the invited beta (OD-W2-05). The owner started it on 2026-11-06 in parallel with FIX-HO-006 and a Wave 3 session.

**Binding rule R-1 (FIX-OPSW-001 plan).** This application must not go live, and no staff member may use real data in it, before (1) the review routes declare `requiredFactors: 'multi'` (hand-off H-5a) and (2) the founder has chosen the staff session transport under ADR-0013 (OD-OPSW-001-05). This requirement builds the screens and **does not** declare `requiredFactors` on any route: declaring it before the TOTP enrolment and challenge screens exist (H-5c) would lock every reviewer out. It is reported as a hand-off, not built around. The application says so on the review pages.

**Update, 2026-11-07 (founder rounds 6 and 7).** The founder ordered the work that lifts R-1 and it is now the requirement `FIX-SEC-004` (staff sign-in hardening): server enforcement of staff multi-factor and the 8-hour session age on every staff route, then the TOTP setting, then the enrolment and challenge screens, then the staff session transport as a backend-for-frontend (ADR-0013 and ADR-0014 amendments of the same date). The order is fixed. R-1 stands until all four parts are done; this requirement's text above is otherwise unchanged.

## Business Objective

Give the person who reviews a Diagnosis case a real tool in place of an engineer's audited script (OD-W2-05): find the cases waiting, read the evidence a case stands on, and end the case in the one way the server allows, without being offered an action the server will refuse. It is a client of the Diagnosis domain; every rule below is the server's, and the screens only avoid offering what the server's own answer already says it will refuse.

## User / Actor

A reviewer: a Fixora staff member holding `platform_admin` in Wave 2 (ADR-0012 R12). Also, by mistake or by probing: a second administrator who did not start a review, a person whose session ended mid-task, and a visitor who is not admitted (the FIX-OPSW-001 gate).

## Preconditions

- FIX-OPSW-001 is DONE (the gate, the shell, the settings, the reporter).
- FIX-DIAG-002, 004, 005 are DONE; the review routes exist (`listHumanReviewQueue`, `listHeldCases`, `routeHeldCaseToReview`, `startHumanReview`, `getDiagnosticEvidence`, `completeHumanReview`, `concludeHeldCaseWithResult`, `closeWithSafetyGuidance`).
- To run live: every FIX-OPSW-001 hand-off (H-1 to H-4, H-6 to H-9), plus H-5a and OD-OPSW-001-05 (rule R-1), plus the storage origin for evidence (plan H-11) and the orchestrator switched on (runbook step 2; today no case reaches the queue in a deployed environment).

## Trigger

A reviewer opens `/ops/ai-review` or a review's workbench (`/ops/ai-review/{reviewId}`) from the navigation, the Operations home or a link.

## Primary Flow

1. **Queue** (`/ops/ai-review`). Inside the gate. Two lists read through `@fixora/api-client`: the open reviews (`listHumanReviewQueue`, oldest first: review status, hold reasons, the number of usable uploads and of uploads still arriving, and, from amendment A-40, who started it, whether a safety escalation is recorded and how many times the case was already sent back) and the held cases waiting to be routed (`listHeldCases`). The lists are re-read when the tab becomes visible again, when the browser comes back online and on a refresh button; there is no timer (no interval is invented).
2. **Route a held case.** On a held case, "Send to review" sends `routeHeldCaseToReview` at the version the list showed; the reply names the review and the reviewer goes to its workbench. The refusal is never cleared by routing and the screen says so.
3. **Workbench** (`/ops/ai-review/{reviewId}`). The review is found in the queue read (there is no single-review read, plan M-9). A review no longer in the queue says it is closed or does not exist. The workbench shows the review's facts and the actions the server will accept for the person looking at it (rules below).
4. **Start.** A review that is `REQUESTED` offers "Start review" (`startHumanReview` at the case version read). The server names the acting user as the reviewer.
5. **Evidence.** On request only ("Show evidence"), the screen calls `getDiagnosticEvidence`; the server audits every read and returns short-lived links for verified media. The links live in memory, are shown inline in an `img`, `video` or `audio` element when the deployment names the storage origin, and are dropped at expiry or on leaving. They are never written to a URL, log, report or browser storage. Without the storage origin the screen shows the count and types and says media cannot be shown here (plan H-11).
6. **Conclude**, by the user the review names, one of:
   - **Safety close** (`closeWithSafetyGuidance`) for a case with a recorded escalation or a refused check: the reviewer types an approved guidance reference (id and version); no text is sent. The case becomes `CLOSED`; no result is created.
   - **Written result** (`concludeHeldCaseWithResult`) for a case held for a person: a recommendation code the reviewer types, an optional private note and, outside production, an optional scope note. Offered only when the case has at least one usable upload and none arriving; otherwise the screen says why it is not offered. With **nothing usable** (and no upload arriving) the safety close is offered too, beside the send-back, because the sources say "the reviewer asks for more or closes" (founder decisions, round 5 decision 4, `founder-decisions-needed.md` section 1; A-27: "asks for more evidence or closes the case"; A-20: a no-policy review "may still be ended by the safety close"; runbook step 5). It is not offered while a result is allowed or an upload is arriving, and the copy does not promise a send-back, which the server refuses at its limit.
   - **Send back for more evidence** (`completeHumanReview`, outcome `MORE_EVIDENCE_REQUIRED`) for a case held for a person or an ordinary review, never for an escalated or refused case; the screen shows how many returns were already used and handles the server's refusal at the governed limit.
   - **Complete** (`completeHumanReview`, outcome `RESULT_READY`) for an ordinary review (no hold, no escalation) as the runbook says.
7. Every action first states what it will change and asks for confirmation, then sends one command with one `Idempotency-Key`, reused on a retry of the same submission and renewed when the reviewer edits. The result is shown; the lists are re-read.

## Rules the screens follow (founder decisions of 2026-11-03 to 2026-11-06)

- A real `deny`, an absent check and a recorded escalation end only in a safety close. The screen offers no result, no "send back" and no route to AI for them; nothing refused goes to AI anywhere in the application.
- A case held for a person (`NO_ACTIVE_SAFETY_POLICY`, `SAFETY_POLICY_REVIEW_REQUIRED`) may be concluded with a written result or sent back, up to the governed limit (two, `maxEvidenceReturns`; the screen does not hold the number, the server refuses beyond it).
- A written result needs at least one verified, processed upload and no upload in progress (A-27). The queue shows the usable and in-progress counts; no action the counts already refuse is offered.
- No do-it-yourself outcome and no price, range or estimate figure. The result form says a result must not tell the household to do the repair themselves (runbook duty). The client does not filter text; the server refuses (`DIAGNOSIS_DIY_OUTCOME_REFUSED`, `DIAGNOSIS_ESTIMATE_FIGURE_REFUSED`) and the screen shows the refusal and keeps the text.
- For invited users only an approved code list and no free prose. The client cannot read the approved lists (plan M-1), so the code and the guidance reference are typed and the screen handles the production refusals (`DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`, `DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`, `DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED`). The scope field is not shown when `PUBLIC_APP_ENV` is `production` (presentation only; the server decides).
- Only the user the review names can close or conclude. Another administrator sees the review read-only with a statement; the server's `DIAGNOSIS_ACTOR_NOT_PERMITTED` is still handled.
- All guidance references, codes and wording are the server's data or governed placeholders. The application invents no hazard, threshold, code, template or wording: the only text it writes is functional UI text and the statements of what an action does, each taken from the runbook and the specification amendments.

## Alternative Flows

- The orchestrator is not switched on: the lists are empty and the screen says there is nothing waiting; it does not suggest a fault.
- A review started by someone else: read-only, with the statement; no operation reassigns a review. (Amended 2026-12-28, Diagnosis amendment A-57: the screen also offers the take-over, which the server allows only when that reviewer is not independent of the case.) (The server does not check the named reviewer on `completeHumanReview`, plan M-10 and H-13e, so the read-only view is presentation, not a guarantee.)
- The evidence read refused because the case is no longer under review: the screen says so and offers the queue.

## Failure Flows

Each has its own message and its own test; none shows server prose (the stable `code` is read, never the `message`).

| State | When | Screen |
| --- | --- | --- |
| signed out, session ended, no access, restricted | the FIX-OPSW-001 gate | the gate's screens |
| second factor required | any call answers `AUTH_MULTI_FACTOR_REQUIRED` | the gate's own screen state; not "sign in again" |
| recent sign-in required | `AUTH_RECENT_SIGN_IN_REQUIRED` | session ended; typed text kept |
| server down, offline, timeout | `503`, network failure, timeout | the last grant stays; a notice; actions disabled; retry; typed text kept |
| rate limited | 429 | wait and retry |
| version conflict | `VERSION_CONFLICT` | the case changed; the lists are re-read; the typed text is kept; nothing is overwritten |
| case held / escalated | `DIAGNOSIS_CASE_HELD`, `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE` | the refusal is explained; only the safety close is offered after the re-read |
| not held for a person, not a safety case | `DIAGNOSIS_NOT_HELD_FOR_PERSON`, `DIAGNOSIS_NOT_SAFETY_CASE` | explained; re-read |
| not the named reviewer | `DIAGNOSIS_ACTOR_NOT_PERMITTED` | explained; read-only |
| not approved | `DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`, `DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`, `DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED` | explained; text kept |
| figure or do-it-yourself | `DIAGNOSIS_ESTIMATE_FIGURE_REFUSED`, `DIAGNOSIS_DIY_OUTCOME_REFUSED` | explained; text kept |
| evidence floor | `DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT` (`NO_USABLE_MEDIA` or `UPLOAD_IN_PROGRESS`) | explained; re-read |
| return limit | `DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE` | explained |
| review completed or state changed | `DIAGNOSIS_REVIEW_COMPLETED`, `DIAGNOSIS_INVALID_STATE_TRANSITION` | explained; re-read |
| evidence unavailable | `DIAGNOSIS_STORAGE_UNAVAILABLE`, `DIAGNOSIS_CASE_NOT_UNDER_REVIEW` | explained |
| not found | `DIAGNOSIS_REVIEW_NOT_FOUND`, `DIAGNOSIS_CASE_NOT_FOUND`, `DIAGNOSIS_CASE_NOT_HELD` | explained; re-read |
| invalid request | `DIAGNOSIS_REQUEST_INVALID`, field shape | explained next to the field |
| anything else | unexpected | "refused" with the support reference (the correlation id) |
| a render error | a thrown error in a page | `error.tsx` (no data, no stack) |

## Owned / Referenced Entities

Reads reviews, held cases, evidence links and the current user. Owns nothing and writes only through the Diagnosis operations above.

## State Transitions

None client-side. Server-side, as the Diagnosis domain defines them: `REQUESTED` to `IN_PROGRESS` (start), `REVIEW_REQUIRED` to `REVIEWING`, then `CLOSED`, `PRELIMINARY_RESULT_READY` or `DRAFT`.

## Business Rules / Invariants

- The server decides everything; the screen offers an action only when the server's own read says it can succeed, and still handles the refusal.
- Human review does not erase the original AI output (the screens write nothing but the operations above).
- Deny by default for an unmapped refusal: it is shown as a refusal with a reference, never as success.
- No client-only business invariant: the offering rules use only fields the server returned (status, hold reasons, counts, reviewer, escalation flag).
- No role, permission, threshold, code or wording is invented.

## Policy Decisions

None in the client.

## Authorization

The API authorises every call (`diagnostic.review.read`, `diagnostic.evidence.read`, `diagnostic.review.complete`). The gate and the offering rules are presentation. The routes do **not** require a second factor (H-5a, rule R-1).

## API Contracts

The eight operations above and `getCurrentUserContext`. One read-only change to `HumanReviewQueueEntry` (amendment A-40): `reviewer_user_id` (uuid or null), `safety_escalation_recorded` (boolean) and `evidence_returns_used` (integer). The three fields are derived from data the Diagnosis domain already stores; no new route, command, column or event. They cost two more reads per review (the case's analyses and its reviews), so one queue read of the 100-review cap makes up to about 200 more reads: a known cost, not measured, to be watched (amendment A-40).

## Events Published / Consumed / Background Jobs / Data Changes / R2 Objects / Redis Usage

None by the client. The commands publish the Diagnosis events they already publish. Evidence is read through signed links the server issues for private objects; the client stores none.

## Idempotency

One `Idempotency-Key` per submission (the API client's intent), reused unchanged when the same submission is retried after a timeout, a network failure, `IDEMPOTENCY_REQUEST_IN_PROGRESS`, a 429 or a 503; a new key when the reviewer changes what is sent. `IDEMPOTENCY_KEY_REUSED` is a client defect and is shown, never retried with a new key. The key lives in memory with the draft.

## Concurrency

Every command sends the case version the queue showed (`expected_version`). `VERSION_CONFLICT` re-reads the lists and never overwrites; the reviewer's text is kept.

## Audit Requirements

The server audits start, complete, close, conclude, route and every evidence read, with the acting user. The client writes no audit and sends no reason field the server does not define.

## Observability

The FIX-OPSW-001 reporter (field allow-list, silent when deployed). Added events carry a closed action name and a closed outcome only: `review_action` with state `<action>:<ok|refused|failed>` and `review_load_failed`. No review id, case id, code, note, link or guidance reference is reported. Specification section 15 names `ai_review_completed`; its business outcome stays the server's canonical event.

## Security / Privacy

The FIX-OPSW-001 headers; `img-src` and `media-src` gain the one storage origin from the optional `PUBLIC_EVIDENCE_ORIGIN` when it is set. Pages are client components with no data and no data import; protected data comes only through the API. No evidence link, transcript, object key, reviewer note, guidance text or token in a log, URL, report or browser storage. The evidence `img` carries `referrerpolicy="no-referrer"`; `video` and `audio` take no such attribute, so the page's `Referrer-Policy: strict-origin-when-cross-origin` applies to them (plan F4). A link is rendered only when its origin is the configured evidence origin. Evidence is requested only on a click, because every read is audited and issues links. The first server-enforced call (the queue) is the gate's chance to meet `AUTH_MULTI_FACTOR_REQUIRED` live (hand-off H-10), but only after H-5a: until then no route answers it and the screens cannot show that state live.

## Offline Behavior

Online required. While the server cannot be reached the shell stays (last grant kept for `unavailable`, `timeout`, `offline`), a notice says so, actions are disabled, and typed text is kept. No offline queue.

## Realtime Behavior

None. Re-read on focus, on reconnect and on request.

## Ops Fallback

The runbook (`docs/runbooks/diagnosis-review.md`) stays the fallback: an engineer driving the routes. A review whose named reviewer is gone cannot be moved by this application. A held case with nothing usable ends by asking for more evidence (while the limit allows) or by the safety close, which the screen offers (A-27: "asks for more evidence or closes the case"), with a statement of what the household will read and what is recorded (the deny notice and a safety escalation outcome; not settled, OD-OPSW-005-03).

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01 The queue lists open reviews oldest first with status, hold reasons, usable and in-progress counts, who started it and the returns used, and the held cases with their reasons; both re-read on focus, reconnect and refresh.
- [x] AC-02 "Send to review" calls `routeHeldCaseToReview` with the version the list showed and opens the returned review; the screen says routing does not clear a refusal.
- [x] AC-03 A `REQUESTED` review offers Start; the request carries the case version read and one idempotency key; after it the reviewer sees themselves as the named reviewer.
- [ ] AC-04 Evidence is requested only by a click; links are held in memory, shown inline only when the storage origin is configured, dropped at expiry and on leaving, and never appear in a URL, log, report or storage.
- [x] AC-05 A refused or escalated case offers the safety close only: no result, no send-back, no route to AI, in any state of the screen.
- [x] AC-06 A case held for a person offers a written result (only with at least one usable upload and none arriving; otherwise a statement), a send-back with the returns used shown, and, with nothing usable, the safety close; the server's refusals at the limit and at the floor are shown.
- [x] AC-07 An ordinary review offers complete (result ready) and send back; no other outcome is offered.
- [x] AC-08 A review another user started is read-only for this reviewer; `DIAGNOSIS_ACTOR_NOT_PERMITTED` is still handled.
- [x] AC-09 The result form carries the duty that a result must not tell the household to do the repair, offers no price field, and shows the server's figure, do-it-yourself, unapproved-code and unapproved-scope refusals with the text kept; the scope field is absent in production.
- [x] AC-10 Every action states what it will change and asks for confirmation before sending; each command sends the case version and an idempotency key; a retry reuses the key; an edit renews it; a conflict re-reads and keeps the text.
- [x] AC-11 Typed text survives a transient failure, including a tab-focus 503, an offline period, a timeout and a session expiry followed by sign-in; it is dropped on sign-out, for a different person and when access is refused for the person.
- [x] AC-12 The last grant is kept on `unavailable`, `timeout` and `offline`; actions are disabled while it is degraded; every other denial still removes the shell.
- [x] AC-13 `AUTH_MULTI_FACTOR_REQUIRED` from any call shows the second-factor screen; `AUTH_RECENT_SIGN_IN_REQUIRED` shows session ended with the text kept.
- [x] AC-14 Every page under `src/app` except the root layout starts with `'use client'`, is not async and imports no data; `error.tsx` and `global-error.tsx` exist and show no data.
- [x] AC-15 No evidence link, object key, note, guidance reference or token reaches a log, URL, report or browser storage (source scans and the reporter test).
- [x] AC-16 Axe (WCAG 2.2 AA rules) runs clean in a browser on the queue, the held list, the workbench in each state and each action form, and the refusal and degraded states (the FIX-OPSW-001 waiver ends here).
- [x] AC-17 Amendment A-40: `listHumanReviewQueue` returns `reviewer_user_id`, `safety_escalation_recorded` and `evidence_returns_used`; the contract, the generated client and the server tests agree.
- [ ] AC-18 One API integration test drives the chain the screens send (list, route, start, evidence, conclude, send back, safety close, and each refusal) through the real pipeline and the real `Authorizer`.
- [x] AC-19 Rule R-1 is stated in this file, in the plan, in `apps/operations/README.md` and on the review pages, and the report says what stops it going live.
- [x] AC-20 The mismatches and hand-offs of the plan (M-1 to M-12, H-5a, H-10, H-11 and the others) are recorded; the backlog, the manifest and the sequence no longer say no requirement file exists.

## Unit Tests

The offering function for every combination of status, hold reason, escalation flag, reviewer, counts; the refusal mapping for every code in the table; the draft store (epoch, sign-out, refusal); the access hook decision (last grant kept for the three states only); the command runner use (one key per submission, a new key on edit); settings and security headers with the storage origin; the reporter additions.

## Integration Tests

Component tests over the real session controller, the real API client and a recording `fetch` that returns the API's envelopes (the same pattern as FIX-OPSW-001); the API integration test of AC-18 against PostgreSQL and the real `Authorizer`.

## Contract Tests

The three queue fields exist in the contract and the generated client; every operation the app calls exists in the generated table (source scan); the reviewer permissions the screens need are in the permission seed for `platform_admin`.

## E2E Tests

Playwright over `next start` (`apps/operations/e2e`) with a real-shaped stub of the provider and the API that checks what it receives (path, method, body, `Idempotency-Key`, bearer): sign in, queue, route, start, evidence, conclude, send back, safety close, each refusal, a 503 on tab focus with typed text kept, failure on any console error, axe on every data screen.

## Failure Tests

Every row of the failure table.

## Out of Scope

- Staff multi-factor enforcement on the routes (H-5a), the TOTP setting (H-5b), the enrolment and challenge screens (H-5c), the staff session cap (OD-OPSW-001-04) and the session transport (OD-OPSW-001-05).
- Other queues, case workspace, search, markets (specification section 5).
- A read of the approved guidance and recommendation lists, a single-review read, reassignment of a review, a paged queue (Diagnosis hand-offs, plan section 1).
- Approved scope templates (A-30), guidance wording, recommendation vocabulary, turnaround targets, staffing (founder and counsel).
- Cross-browser runs beyond Chromium (the audience is staff on a managed desktop browser; not decided).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-OPSW-001-03 | Staff multi-factor: server enforcement, TOTP setting, screens (H-5a to H-5c) | Founder (setting) and engineering | **Going live and any staff use of real data (rule R-1)** |
| OD-OPSW-001-05 | Session transport for staff (ADR-0013 decisions 1 and 3) | Founder | **Going live and any staff use of real data (rule R-1)** |
| OD-OPSW-001-04 | The staff 8-hour session rule | Founder | Staff use |
| OD-OPSW-005-01 | The storage origin the evidence links point at, per environment (`PUBLIC_EVIDENCE_ORIGIN`), set by the owner when the bucket host is known | Owner (deployment) | Seeing media in the application |
| OD-OPSW-005-02 | A server read of the approved guidance references and recommendation codes, so the reviewer picks rather than types | Engineering lead (Diagnosis) | Nothing; typed entry works, with refusals |
| OD-OPSW-005-03 | (a) What the household reads, and what is recorded, for a safety close of a case with no safety concern. Availability is settled (A-20, A-27, runbook step 5, founder round 5 decision 4) and the screen offers it with nothing usable; this half is **not** settled: today the household sees the safety-stop notice and a safety escalation outcome and event are recorded (hand-off H-13f). A-20 names only a no-policy review, so extending it to `SAFETY_POLICY_REVIEW_REQUIRED` is an inference from round 5 decision 2. (b) What happens to a review whose named reviewer is gone, and whether `completeHumanReview` should check the named reviewer (plan M-10, H-13e) | Founder and counsel (a); founder and Diagnosis specification (b) | (a) Invited users; (b) a clean ending for a stranded review |
| OD-W2-04, OD-W2-07 | Hazards, thresholds, guidance wording, counsel approval | Founder, counsel | Invited users |
| OD-W2-05 | Turnaround target and staffing beyond the named engineer | Founder | Beta |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated): none
- [ ] Contracts updated: OpenAPI, generated client (A-40)
- [ ] Tests pass: unit, integration, contract, failure, browser and axe tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: `apps/operations/README.md`, `.env.example`, the specification amendments, the runbook pointer, the backlog, the manifest and the sequence
- [ ] Status wording when done: "Built and proved in the repository against a stubbed provider and API and one real-Authorizer API test. Not deployed, not usable by staff. Staff MFA unenforced, session transport undecided (rule R-1). Does not meet the invited-beta gate on its own."
- [ ] Independent review recorded at tier HIGH (operating model section 3) and `/security-review` run
- [ ] Progress report updated for this requirement by the lead (Operating Manual section 24); DONE only by the reconciliation after merge
