# FIX-OPSW-005 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-OPSW-005.md` (AI review queue and workbench; Wave 2, sequence 19 of 20, P0; owner `client/operations`; dependencies FIX-OPSW-001, FIX-DIAG-002, FIX-DIAG-004, FIX-DIAG-005 DONE on `main`). Review tier **HIGH**: staff authorisation, protected evidence, a safety close. `/security-review` before ready.
**Branch and PR:** `req/FIX-OPSW-005-review-queue`, worktree `/Users/nawaz/projects/fixora-opsw005`, draft pull request #233, from `main` at `af4963a`.
**Not for release:** the contact path, the "not for real data" notice and every statement of what an action does that is not taken from the runbook or an amendment are marked on the screen. Functional state text is UI copy of the same kind as FIX-OPSW-001's.
**Binding rule R-1:** must not go live, and no staff may use real data in it, before the review routes declare `requiredFactors: 'multi'` (H-5a) and the founder has chosen the staff session transport (OD-OPSW-001-05). This lane does not declare `requiredFactors` (it would lock reviewers out until TOTP exists, H-5c). Reported, not built around.

## 1. Check of the requirement against what is built

Done before any code, by reading the routes, the commands, the contract and the seed. The question asked of each row: can a reviewer do the job through the eight operations, and if not, what is missing and who must act.

| # | Needed for the reviewer to work | What is built | Verdict |
| --- | --- | --- | --- |
| M-1 | A reviewer picks a guidance reference or a recommendation code from the approved list | No route reads `approvedSafetyGuidance` or `approvedRecommendationCodes`. The production composition supplies no guidance (production does not start), the alpha accepts any shape-valid code and any non-placeholder test guidance. | **A reviewer can only type** the id and version or the code, and learn of an unapproved one from the refusal. Screens handle `DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED` and `DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`. Hand-off H-13a (a read of the governed lists). |
| M-2 | Know which action the server will accept for a review | `HumanReviewQueueEntry` carries status, case version, hold reasons and the two media counts. Which action is legal turns on (a) who started the review (`close` and `conclude` need the named reviewer), (b) whether an escalation is recorded (it decides safety-close-only, and is **not** in the hold reasons) and (c) how many returns were used. None is in the answer. | **Cannot offer only legal actions.** Minimal Diagnosis change A-40: three derived read-only fields on the queue entry (reviewer, escalation flag, returns used). Named here as the one server change of the lane. |
| M-3 | Show the evidence | `getDiagnosticEvidence` returns signed links to private R2 objects. The operations CSP is `img-src 'self' data:` and has no `media-src`, so a browser blocks every link. The storage host of the signed links is not configured anywhere the app reads. | **Cannot display media.** Optional `PUBLIC_EVIDENCE_ORIGIN` widens `img-src` and `media-src`; unset, the screen shows counts and types only and says so. Hand-off H-11 (owner sets it when the bucket host is known). |
| M-4 | A case reaches the queue | The orchestrator of FIX-DIAG-007 Part 1 is not switched on in any environment (runbook step 2). A submitted case sits in `SUBMITTED`; the held list shows only `MEDIA_PROCESSING` cases; routing refuses `SUBMITTED`. | **In a deployed environment the queue and the held list are empty.** The chain is proved in the repository (API integration test, stubs). Hand-off H-12 (owner/lead: switch the orchestrator on). |
| M-5 | Staff multi-factor on the review routes | `grep requiredFactors apps/api/src` finds the pipeline only; no review route declares it. | **Not enforced** (H-5a, rule R-1). Not built here: it would lock reviewers out until TOTP screens exist (H-5b, H-5c). |
| M-6 | The gate learns `AUTH_MULTI_FACTOR_REQUIRED` | OPSW-001 H-10: `/me` cannot answer it. The queue read is the first staff-only call. | Handled: any call's `AUTH_MULTI_FACTOR_REQUIRED` shows the second-factor state from a data screen (own screen, not "sign in again"). Live only after H-5a. |
| M-7 | Typed text survives a transient failure (OPSW-001 M-2) | The gate removed the shell on any non-success re-ask, including a tab-focus 503, and the page's state with it. | Fixed: the last grant is kept for `unavailable`, `timeout`, `offline`; drafts sit in an in-memory store above the gate for the other removals. |
| M-8 | A review that cannot be finished | (a) A review whose named reviewer is gone: no reassignment exists (runbook). (b) A case held for a person with nothing usable: a written result is refused (floor). The sources say what then: founder round 5 decision 4 (`founder-decisions-needed.md` section 1): "the reviewer asks for more or closes"; A-27: "asks for more evidence or closes the case"; A-20: a no-policy review "may still be ended by the safety close"; runbook step 5: "ask for more evidence or close the case". A-20 names only a no-policy review: extending it to `SAFETY_POLICY_REVIEW_REQUIRED` is an inference from round 5 decision 2 (a policy's `review` is treated like no active policy). The server accepts the close for either (`safetyCheckRefused` is true for any check that did not allow a result). **But what the close then does is not settled:** with FIX-HO-006 merged the household sees the stopped case with the safety-stop notice (the notice of a deny; `status-queries.integration.test.ts` pins it for a stored deny, and the chain test pins it for a held case), though the stored check said `review` or named no policy; the review records the outcome `SAFETY_ESCALATION`, the closure basis `SAFETY_CHECK_NOT_ALLOWED` and the event `DIAGNOSTIC_CASE_SAFETY_CLOSED`. | (a) strands the review (OD-OPSW-005-03). (b) Availability is settled and the screen offers the close beside the send-back when nothing usable is there (no upload arriving), not while a result is allowed; its statement says what the household will read and what is recorded, and the copy promises no send-back. What the household should read and what should be recorded for a close with no safety concern is **not** settled: OD-OPSW-005-03 (founder and counsel), hand-off H-13f. No Diagnosis code or wording is changed here. |
| M-9 | Open one review | No single-review read exists, and a completed review leaves the queue. The queue read is capped at 100, oldest first, with no paging. | The workbench finds its review in the queue read; a review not in it is "closed or not found". Beyond 100 open reviews the newest are not visible. Hand-off H-13c (a read of one review; paging). |
| M-10 | `complete` for an ordinary review (and its named reviewer) | `completeHumanReview` with `RESULT_READY` moves an ordinary case to `PRELIMINARY_RESULT_READY` and writes no recommendation; a result reaches the household only when the AI worker publishes one (Diagnosis A-20 open item "H-Result"; `getPreliminaryResult` answers "not ready" with no recommendation). It also does not check the named reviewer: any administrator can complete or send back any review through the API (the security review's finding), so the read-only view the screens give another reviewer is presentation, not a guarantee. Not changed here; hand-off H-13e; a chain test pins today's behaviour. | Offered as the runbook says ("Any other case is concluded with `complete`") with the statement of what it does; whether it yields a household result is a Diagnosis open item, reported. |
| M-11 | The staff app calls the API from a browser | CORS allows `idempotency-key`, `authorization`, the correlation and client headers (`apps/api/src/http/cors.ts`). Allowed origin and the live hand-offs are FIX-OPSW-001 H-1 to H-4. | Nothing new here. |
| M-12 | Permissions for the screens | Migration 0024 gives `platform_admin` `diagnostic.review.read`, `diagnostic.review.complete`, `diagnostic.evidence.read`. | Present; a contract test reads the migration. |
| M-13 | `getAITrace` (AI analysis outcomes and version references) | Exists, permission `diagnostic.review.read`. Not in the lane's operation list. | Not used: A-40 gives the one signal the screen needs (escalation recorded) without a second read. The AI output itself is not readable by a reviewer through any route: **the workbench shows no model output**, which the specification's journey 1 wants ("evidence, model output, property context"). Hand-off H-13d. |
| M-14 | Property context | No read route for a reviewer. | Not shown. Hand-off H-13d. |

**Honesty verdict.** The application can be built and proved in the repository, and everything it offers is something the server has not already said it will refuse for the person looking at it (a send-back at the governed limit is offered and may be refused, and a held-case close is accepted but tells the household something that is not settled, M-8). It cannot work live until H-1 to H-4 (FIX-OPSW-001), H-11 (media), H-12 (cases reach it) and, for real data, H-5a and OD-OPSW-001-05 (rule R-1). It shows no AI output and no property context, and a review whose named reviewer is gone strands (M-8a). None of these needs a founder, legal, vendor, spend, environment or ADR decision to *build*; M-8 needs a founder decision to *resolve* and the plan records it instead of working round it.

## 2. Hand-offs

None was done by this lane (no Railway, Cloudflare, provider or manifest action).

| ID | What | Who | Blocks |
| --- | --- | --- | --- |
| H-1 to H-4, H-6 to H-9 | FIX-OPSW-001's hostname, CORS, public variables, provider allow-list, staff account, session rule, transport, edge baseline | Owner / lead | Running live |
| H-5a | Declare `requiredFactors: 'multi'` (with `recentAuthentication` for the power actions) on every staff route (not only the ones the screens call: other `/manage` routes exist, for example in `apps/api/src/routes/home.ts`, and `GET /manage/diagnostics/:id/trace`) **together with** the TOTP enrolment and challenge screens (H-5c) | FIX-DIAG / lead | **Rule R-1: going live and any real data** |
| H-5b, H-5c | TOTP setting in the provider project; the enrol and challenge screens and the adapter calls | Owner; a requirement the lead names | Rule R-1 |
| H-10 | The gate learns the multi-factor answer from a staff-only call: the queue read does it, once H-5a is declared | Lead | MFA screen live |
| H-11 | Set `PUBLIC_EVIDENCE_ORIGIN` on `operations-web` to the origin of the signed evidence links (the bucket host) per environment; add it to the manifest and uncomment it in `apps/operations/.env.example` in the same change | Owner (host), lead (manifest) | Seeing media |
| H-12 | Switch the FIX-DIAG-007 orchestrator on (queue route, storage variable, provider): until then no case reaches the queue | Owner / lead | Anything to review live |
| H-13a | A Diagnosis read of the approved guidance references and recommendation codes | Lead (Diagnosis) | Picking instead of typing |
| H-13b | How a review ends when its named reviewer is gone (no operation reassigns a review) | Founder, then Diagnosis | Clean endings |
| H-13f | A close of a case with no safety concern: no deny notice unless a deny or an escalation is actually stored, which needs its own step or wording, and the recorded outcome and event should not claim an escalation that did not happen. Gated **before invited users**. The chain test `KNOWN GAP` pins today's household effect | Lead (Diagnosis, Home), founder and counsel for the wording | Invited users |
| H-13e | `completeHumanReview` does not check the named reviewer (`closeWithSafetyGuidance` and `concludeHeldCaseWithResult` do): another administrator can complete or send back a review through the API. Decide in the specification whether it should; not changed here. A chain test pins today's behaviour | Lead (Diagnosis specification) | Role separation of the ordinary completion |
| H-13c | A read of one review; paging of the queue beyond 100 | Lead (Diagnosis) | Deep links to closed reviews; large queues |
| H-13d | Reviewer reads of the AI output summary and the property context | Lead (Diagnosis, Home) | Specification journey 1 in full |
| H-14 | `@axe-core/playwright` (already in the catalog at 4.14.0, previously `tests/e2e` only) is added as a dev dependency of `apps/operations` for the axe checks FIX-OPSW-001 required before the first data screen; the catalog comment in `pnpm-workspace.yaml` is updated | Lead (accept) | Nothing |
| M-1 (OPSW-001) | `loginOrCreate` creates a provider user for any visitor who can reach the form | Decide with H-5c | |
| M-3 (OPSW-001) | The shared `classifyFailure` reads the multi-factor code as `session_expired`; this app overrides it locally | Lead, `@fixora/api-client` | |
| M-4 (OPSW-001) | Shared client-foundation package (this app copies nothing new) | Lead | |

**H-11, the repository half done on 2026-12-28.** H-11 (and OD-OPSW-005-01) left the address to the owner until the storage host was known. It is known since the private buckets exist: the storage endpoint of the account in `deploy/cloudflare/r2/<environment>.json`, which the API signs its links with and the uploading apps already name. The recommended option was taken under the part-owner's standing instruction: exactly this one origin in Development and in Staging, no wildcard. `operations-web` carries `PUBLIC_EVIDENCE_ORIGIN` in both manifests and `.env.example`. It opens nothing new: the evidence read already returns these links, is refused without the permission and two factors, and is audited; the key only lets the browser load them. The credential documents use the same key (FIX-OPSW-007 D-6). **Rule R-1 is unchanged: no real data.** Merging changes no live variable; a person applies it: `node scripts/railway/apply.mjs plan`, `apply`, then `verify`, each with `--environment <name>`. Production holds none, and `scripts/railway/rules.mjs` refuses it there.

## 3. Phase 1 plan

### 3.1 Understanding

A client of eight Diagnosis operations. Pages hold no data; every datum comes through `@fixora/api-client`. The offering function is a pure function of one queue entry and the signed-in user id; the forms send what the contract defines and nothing else. Typed text lives in an in-memory store above the gate.

### 3.2 Decisions

| # | Decision | Reason |
| --- | --- | --- |
| D1 | the held intro always promises the result and the send-back (MAJOR 2) | `workbench.test.tsx` (3) |
| D1b | the intro promises the result with nothing usable | `workbench.test.tsx` (1) |
| D2 | loopback not exempted before the host check (minor 6) | `settings.test.ts` (1) |
| D3 | the person guard line deleted from `build` | `app-context.test.tsx` (1) |
| D4 | the sign-out cleanup deleted from `build` | `app-context.test.tsx` (1) |
| D5 | the held close statement falls back to the plain one | `workbench.test.tsx` (1) |

D1 first failed to apply (the string had been reformatted by prettier); it was re-run with the real text.

The first battery on the re-review fixes failed at `e2e` (exit 1): my browser test still expected the old close statement ("held for a person, not refused") after the statement was rewritten; the unit tests had been updated and the browser test had not. The browser test now asserts the new text (the household notice and the recorded outcome). The shared harness suite then reported an interrupted run (exit 130) because turbo stopped it after that failure; it passed in earlier batteries. The same battery also logged `createdb ... port 55477 refused` at its start (the PostgreSQL 18 cluster was down while the script created the scratch database), so its `pg18` line is not clean evidence; the next battery is the one reported.

## 4. Completion

Independent HIGH review and `/security-review` method at `03372df` (HIGH: no blocker, 3 major, 13 minor; security: no findings). HIGH re-review of the fixes at `15bec7a` (no blocker, 2 major, 8 minor). The lead read the last round: the reviewer is told what a held close really does, and the held line comes from the offer. The reviewers ran no tests. The evidence for tests is the full battery at `5a8cff9` (16 of 16) and CI on the merged head.

AC-04 stays unticked: evidence expiry and a playing video or audio element were not proven in a browser. AC-18 stays unticked: the not-approved code and scope refusals are proved in the domain and the stub, not over HTTP, because the API harness is the alpha composition (proved over HTTP since 2026-12-28; the reviewer then kept the box open because not "each refusal" is covered, and what is still missing is in the FIX-OPSW-015 plan, section 9). No cross-browser run. One battery run at `e13bccb` lost a test worker in `@fixora/api` (`Worker exited unexpectedly`); the file was not identified and the step passed on the next run.

**DONE here means merged code, not live.** Rule R-1 stands: this application must not go live, and no staff may use real data in it, before H-5a and the session transport decision (OD-OPSW-001-03, OD-OPSW-001-05). OD-OPSW-005-03 (a) and H-13f block invited users.

**After merge:** no migration, no new Railway variable. Smoke on Development and Staging once main CI has finished and the deploy is done.

## Update 2026-11-07: FIX-SEC-004 Parts 1 and 3 (on its branch, not merged)

M-5 and H-5a: every review route (and every other `/manage` route) declares staff multi-factor and the
8-hour session age (FIX-SEC-004 Part 1). M-6 and H-10: the gate learns the answer from the queue read at
admission, before any data screen (FIX-SEC-004 D7). H-5c: the enrolment and challenge screens are built
(Part 3). H-5b (the TOTP setting) is not done. Rule R-1 stands until all four FIX-SEC-004 parts, the
Part 2 setting and the live proof (AC-14) are done. Record: `docs/implementation/FIX-SEC-004-plan.md`.
