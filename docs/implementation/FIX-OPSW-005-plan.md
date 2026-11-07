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

## 3. Phase 1 plan

### 3.1 Understanding

A client of eight Diagnosis operations. Pages hold no data; every datum comes through `@fixora/api-client`. The offering function is a pure function of one queue entry and the signed-in user id; the forms send what the contract defines and nothing else. Typed text lives in an in-memory store above the gate.

### 3.2 Decisions

| # | Decision | Reason |
| --- | --- | --- |
| D1 | Routes `/ops/ai-review` (queue and held list) and `/ops/ai-review/[reviewId]` (workbench, read with `useParams`), a navigation entry "AI review" shown for `diagnostic.review.read`, a link on the home page. | Specification section 5 (`/ops/ai-review/:id`); illustrative names. |
| D2 | Amendment A-40 (Diagnosis): three derived read-only fields on `HumanReviewQueueEntry`: `reviewer_user_id`, `safety_escalation_recorded`, `evidence_returns_used`. Computed in `listHumanReviewQueue` from the review row, the case's analyses and its reviews. No migration, route, event or permission. | M-2. The screen must not guess which action is legal. |
| D3 | `reviewOffer(entry, userId)` (pure): `read_only` (another reviewer started it), `start` (REQUESTED), `safety_close_only` (escalation recorded or hold reason `SAFETY_CHECK_REFUSED`), `held_for_person` (written result if usable > 0 and arriving = 0, else a statement; send back), `ordinary` (complete, send back). Anything unrecognised offers nothing. | Founder decisions of 2026-11-05/06; deny by default. |
| D4 | No client rule for the return limit or the approved lists; the screen shows `evidence_returns_used` and handles `DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE`, `..._NOT_APPROVED`. | The limit is governed configuration; the lists are unreadable (M-1). |
| D5 | Each action is two steps: a statement of what it will change, then Confirm. The statements are taken from the runbook and A-12/A-20/A-26 and are marked as UI text; no hazard, threshold or household wording. | Specification section 3 ("Every manual action states what it will change"). |
| D6 | One `Intent` per submission held with the draft; a retry reuses it (via `runCommand`); any edit of a field renews it. `VERSION_CONFLICT` re-reads, keeps text. Calls go through `session.withRenewal` with the app's `isExpiredAnswer` (the multi-factor code is not an expired session). | Client Standard 21, 22; OPSW-001 F1. |
| D7 | Drafts: an in-memory store in `AppServices` (above the gate), keyed by review id and field, with the person epoch it was written under. Cleared by explicit sign-out (`session.onSignOut`), read as empty under a different epoch, and cleared when access is refused for the person (`forbidden`, `not_registered`, `account_restricted`). Kept across `session_expired`, `second_factor_required` and transient failures. Never written to storage. | M-7; Specification section 10 ("session expiry preserves safe drafts") and "no note in browser storage". |
| D8 | `useAccess` keeps the last grant when a re-ask ends `unavailable`, `timeout` or `offline` and exposes `degraded`; `ShellFrame` shows a notice and the action buttons are disabled while degraded. Every other denial replaces the grant as before. | M-7 and the owner's instruction; Specification section 11 (disable authoritative actions when disconnected). |
| D9 | Evidence on click only; links in component state; inline `img`/`video`/`audio` by `content_type` prefix when `PUBLIC_EVIDENCE_ORIGIN` is set, with `referrerPolicy="no-referrer"`; dropped at `expires_at` (timer from the server's value) and on unmount; a source scan keeps `read_url` inside the evidence component only. | M-3; audit per read; privacy. |
| D10 | `PUBLIC_EVIDENCE_ORIGIN` is optional (public-config section), validated as an https origin (http loopback in development), documented in comments of `.env.example`, added to `img-src` and `media-src` only. | The Railway rule on `.env.example` keys (as OPSW-001 F3). |
| D11 | The scope field is not shown when `PUBLIC_APP_ENV` is `production`; elsewhere it is optional and sent as `scope_content: { summary }`. The server refuses it in production (`DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`), which the screen handles too. `summary` is the key the Diagnosis tests use; it is a shape, not a vocabulary, and A-30's templates will change the shape additively. | A-24, A-30, A-31. |
| D12 | The result form says, in functional text, that a result must not tell the household to do the repair themselves and must carry no price, range or estimate figure. No client filter of text. | Runbook duty; the server's filter is best effort (A-14), so the duty is stated. |
| D13 | Refusal mapping reads `code` (never `message`) into closed messages (requirement table), each with an effect (`keep`, `refetch`, `second_factor`, `session`), and a final fallback "refused" with the correlation id. | OPSW-001 D5; deny by default. |
| D14 | The queue is re-read on `visibilitychange` to visible, `online` and a refresh button; no timer. | OPSW-001 D7; no invented interval. |
| D15 | `error.tsx` and `global-error.tsx` (client components, static text, a reload button, no data and no error text). | OPSW-001 M-5. |
| D16 | Reporter events `review_action` (state `<action>:<ok\|refused\|failed>`, closed names) and `review_load_failed`. No ids, codes, notes, links. | Specification sections 15, 20. |
| D17 | Browser tests: a real-shaped stub of the API (class `ReviewStub`) that keeps state, checks the bearer, the `Idempotency-Key`, the method, path and body against the contract's shapes and answers the contract's envelopes and codes; tests assert what the stub received. Failing on any console error is kept. Axe (WCAG 2.2 AA tags) on each data screen and each action form. | Owner's instruction; OPSW-001 waiver. |
| D18 | One API integration test, `apps/api/src/ops-review-chain.integration.test.ts`, drives the chain through `startIdentityApi` (the real pipeline, PostgreSQL and the real `Authorizer`): staff list, route, start, evidence refused/allowed, send back, conclude, safety close, and each refusal the screens handle, with the bodies and keys of the contract's shapes; a unit test in the app pins the app's body builders to the same shapes. | Owner's instruction. |

### 3.3 Operations called

| Operation | Use |
| --- | --- |
| `getCurrentUserContext` | the gate; now also the user id (to know "mine") |
| `listHumanReviewQueue` | queue and workbench |
| `listHeldCases` | held list |
| `routeHeldCaseToReview` | route |
| `startHumanReview` | start |
| `getDiagnosticEvidence` | evidence |
| `completeHumanReview` | complete, send back |
| `concludeHeldCaseWithResult` | written result |
| `closeWithSafetyGuidance` | safety close |

### 3.4 Acceptance criteria to tests

Only files that exist are named. `apps/operations/src/...`: `lib/review/offer.test.ts`, `lib/review/refusals.test.ts`, `lib/review/review-api.test.ts`, `lib/drafts.test.ts`, `lib/person-guard.test.ts`, `lib/access.test.ts`, `lib/gate.test.ts`, `lib/settings.test.ts`, `lib/security-headers.test.ts`, `lib/source-scan.test.ts`, `lib/seed.contract.test.ts`, `components/review/workbench.test.tsx`, `app/error.test.tsx`. Browser: `apps/operations/e2e/specs/review.spec.ts` (with `e2e/review-stub.ts`). API: `apps/api/src/ops-review-chain.integration.test.ts`. Domain: `domains/diagnosis-ai/src/application/commands/reviewer-result.integration.test.ts` (R-18).

| AC | Proof |
| --- | --- |
| AC-01 | `offer.test.ts`; browser: the queue and held list render the server's fields; **re-read on focus, reconnect and refresh counted**. Not tested: the held list's own columns beyond the first row |
| AC-02 | `review-api.test.ts` (body and version); browser (the request received); API test (`DIAGNOSIS_CASE_NOT_HELD` is 409) |
| AC-03 | `review-api.test.ts`; browser (start request, then "You"); API test (queue shows the named reviewer) |
| AC-04 | `workbench.test.tsx` (`EvidenceList`: inline only on the configured origin, a link elsewhere never rendered); `source-scan.test.ts` (`read_url` in one file); `security-headers.test.ts`; `settings.test.ts`; browser (image loads, no trace in URL, storage, cookies or console). Not tested: expiry in a browser |
| AC-05 | `offer.test.ts`, `workbench.test.tsx`; browser; API test (every other ending refused) |
| AC-06 | `offer.test.ts`, `workbench.test.tsx` (incl. the safety close when nothing usable, M1), browser, API test (floor reasons, the real return limit) |
| AC-07 | `offer.test.ts`, `workbench.test.tsx`, browser, API test (ordinary review) |
| AC-08 | `offer.test.ts`, `workbench.test.tsx`, browser (also a review taken between read and click), API test (impostor refused on close and conclude). **Not guaranteed by the server for `complete` (M-10, H-13e): pinned by a chain test** |
| AC-09 | `workbench.test.tsx` (duty text, no price field, scope absent in production), `refusals.test.ts`, browser (refusals keep the text), API test (figure, do-it-yourself, invalid). The not-approved code and scope refusals are not reachable over HTTP in the API test (the harness is the alpha composition, release false); they are proved in the domain (R-16) and in the browser stub only |
| AC-10 | `review-api.test.ts`, `drafts.test.ts`, browser (the stub checks keys, versions; a retry after 503, 429, a deadline), API test (replay, key reuse, stale version) |
| AC-11 | `drafts.test.ts`, `person-guard.test.ts` (same, different and unknown person, sign-out, through the real session controller), browser (503 on focus, offline, ended session then sign-in, sign-out, drafts dropped on access refusal) |
| AC-12 | `access.test.ts` (`nextAccess`), `gate.test.ts`, browser, `workbench.test.tsx` |
| AC-13 | `refusals.test.ts`, `review-api.test.ts`, browser (first read and **re-read**, queue and workbench) |
| AC-14 | `source-scan.test.ts`, `error.test.tsx`; the built app in the browser suite |
| AC-15 | `source-scan.test.ts`, browser (no trace of a link) |
| AC-16 | browser axe on the queue, held list, workbench states, forms, refusal, stale and degraded states |
| AC-17 | domain R-18, API chain test, `seed.contract.test.ts` (fields required in the contract), `contracts:validate`, the generated client |
| AC-18 | `ops-review-chain.integration.test.ts` |
| AC-19 | this file, the requirement, the README, the review pages (`r1-notice` in the browser suite) |
| AC-20 | this file; `check-planning-docs` |

Not tested, so the box stays unticked or the gap is stated: a browser run that waits for evidence expiry; a client-side request timeout (only the server's `API_REQUEST_TIMEOUT` is driven); a video or audio element playing; the approved-list refusals over HTTP (see AC-09); cross-browser runs.

### 3.5 Critique round (self, two lenses)

**Security lens.**
1. *The offering function as authority.* It is presentation. Every command is re-authorised by the server and the named-reviewer rule is the domain's (A-12). Proved by the API test, which sends every action the screens hide and watches the refusal.
2. *Evidence links.* Issued per click, audited per read, short-lived, held only in component state, `no-referrer`, origin-scoped CSP. Residual: the browser's own memory and, with ADR-0013 option A, script-readable provider cookies (OPSW-001 critique 4). A link copied by hand cannot be prevented; the runbook says not to.
3. *Typed notes.* In memory only, cleared on sign-out and for a different person. Residual: they stay in memory after session expiry until the next sign-in (by the specification's draft rule) and for a refusal that is not a person refusal.
4. *Third-party reads of a draft.* No storage, no URL, no report. The reporter allow-list refuses any other field.
5. *Staff MFA is not enforced.* True (M-5, R-1); stated on the review pages, in the README and in the requirement. Not built around.
6. *Idempotency-key reuse across edits.* Renewed on edit; `IDEMPOTENCY_KEY_REUSED` is shown, never retried with a new key.
7. *Open redirect, XSS.* No stored destination; React escaping; no `dangerouslySetInnerHTML` (scanned); CSP unchanged except the one evidence origin.
8. *A-40 leaks.* `reviewer_user_id` is an internal uuid shown to holders of `diagnostic.review.read`, who can already list every review; it names a staff member, not a household.

**Feasibility and governance lens.**
1. *Lane files.* `apps/operations`, the three Diagnosis files of A-40 (`dto.ts`, `diagnosis-queries.ts`, tests), `contracts/api/openapi.yaml` and the generated client files, `apps/api/src/ops-review-chain.integration.test.ts`, `pnpm-workspace.yaml` (comment) and `pnpm-lock.yaml` (axe link), and docs. Nothing in `apps/homeowner` or `domains/marketplace-supply`. A conflict is possible only in `openapi.yaml`'s queue schema and `docs/04-domains/03-diagnosis-ai.md`; both changes are additive.
2. *Spec amendment.* A-40 in the Diagnosis specification; A-41 to A-44 in the Operations specification, numbered from A-40 as instructed.
3. *No decision invented.* The return limit, the approved lists, hazards, thresholds, guidance wording, the code vocabulary, templates and turnaround are not in the client. The only strings written are functional UI text and statements taken from the runbook.
4. *Scope.* No other queue, no case workspace, no search.
5. *Axe dependency.* Already catalogued; moved to a second package (H-14).
6. *CI time.* The browser suite grows; it runs inside the existing `test:e2e` task.

### 3.6 Break-by-hand plan (after the commit that has the tests)

Each break is one edit, a run of the named test (it must fail), then `git checkout -- <file>`.

| # | Rule | Break | Test expected to fail |
| --- | --- | --- | --- |
| B1 | Escalated or refused: safety close only | `reviewOffer` offers a written result for `SAFETY_CHECK_REFUSED` | `offer.test.ts` |
| B2 | Escalation recorded: safety close only | drop the `safety_escalation_recorded` branch | `offer.test.ts` |
| B3 | Floor: no result without a usable upload | drop the `usable > 0` test | `offer.test.ts` |
| B4 | Floor: none arriving | drop the `inProgress === 0` test | `offer.test.ts` |
| B5 | Only the named reviewer acts | offer actions to another reviewer | `offer.test.ts` |
| B6 | Send back not for escalated or refused | offer send back in `safety_close_only` | `offer.test.ts` |
| B7 | Version is sent | omit `expected_version` from the conclude body | `review-api.test.ts` |
| B8 | One key per submission, reused on retry | a new key per attempt | `review-api.test.ts` |
| B9 | An edit renews the key | keep the key after an edit | `workbench.test.tsx` |
| B10 | Last grant kept for the three states only | keep the grant for `forbidden` too | `access-keep.test.ts` |
| B11 | Last grant is kept | do not keep it for `unavailable` | `access-keep.test.ts`, browser (503 on focus) |
| B12 | Drafts cleared on sign-out | do not clear on sign-out | `drafts.test.ts` |
| B13 | Drafts do not cross people | ignore the epoch | `drafts.test.ts` |
| B14 | Multi-factor code is its own state | map it to `session` | `refusals.test.ts` |
| B15 | Figure/DIY refusal keeps the text and says so | map `DIAGNOSIS_ESTIMATE_FIGURE_REFUSED` to the fallback | `refusals.test.ts` |
| B16 | Evidence shown only with the origin | render without the origin check | `evidence-view.test.tsx` |
| B17 | Evidence link not stored | write `read_url` to `sessionStorage` | `source-scan.test.ts` |
| B18 | Pages hold no data | `'use client'` removed from a new page | `source-scan.test.ts` |
| B19 | CSP origin only when set | `img-src` always `*` | `security-headers.test.ts` |
| B20 | Scope absent in production | show the field in production | `workbench.test.tsx` |
| B21 | API: the named reviewer rule (server) | not broken (server code is not this lane's) | the API test asserts it; a break of the A-40 field instead: `reviewer_user_id` always null | `ops-review-chain.integration.test.ts` (and the domain test) |
| B22 | Browser: the 503 on focus keeps the typed text | B11 built | browser |

Positive controls go through the real session controller, the real API client and the real reporter, never a stand-in.

## 4. Phase 2 record

### 4.1 Built

`apps/operations`: the queue and workbench pages (`/ops/ai-review`, `/ops/ai-review/[reviewId]`), `error.tsx` and `global-error.tsx`; `src/lib/review/` (offering, bodies, refusals, the review calls, hooks); `src/lib/drafts.ts` (the in-memory draft store above the gate); `nextAccess` and the degraded shell (last grant kept for `unavailable`, `timeout`, `offline`); the evidence panel and `PUBLIC_EVIDENCE_ORIGIN` in the settings, the proxy and the CSP; the navigation entry and the home link; README and `.env.example`. Diagnosis (amendment A-40, the one server change): three derived fields on `HumanReviewQueueEntry` in `dto.ts` and `diagnosis-queries.ts`, `contracts/api/openapi.yaml`, the generated `openapi.json` and `types.ts`, and a domain test (R-18). `apps/api/src/ops-review-chain.integration.test.ts` (AC-18). `@axe-core/playwright` added as a dev dependency of `apps/operations` (catalogued version; `pnpm-lock.yaml` gains one entry; hand-off H-14). Docs: requirement, this record, the specification amendments (A-40 in the Diagnosis specification; A-41 to A-44 in the Operations specification), the founder register (OD-OPSW-005-01 to -03), the backlog, the manifest, the sequence, the runbook pointer. Nothing in `apps/homeowner` or `domains/marketplace-supply`; no migration; no Railway, Cloudflare, provider or manifest action.

### 4.2 Findings made while building (beyond section 1)

| # | Finding | What was done |
| --- | --- | --- |
| F1 | The API integration test expected `DIAGNOSIS_NOT_SAFETY_CASE` for a safety close of a case held for a person and got 200. The server accepts it, and the sources (M-8) say it is an ending the reviewer may use. The first correction treated that as fully settled; the re-review showed it is not: the household then reads the deny notice and a safety escalation is recorded, though no deny or escalation exists. | The close stays offered when nothing usable is there; its statement now says what really happens; OD-OPSW-005-03 is reopened narrowly; H-13f; the chain test pins today's effect as a known gap. |
| F2 | A refusal shown inside the action panel vanished when the refusal made the lists be read again (a taken review became read only and the panel went). Found by the browser suite. | Refusals are shown once by the workbench, above the actions; the panel no longer renders them. |
| F3 | React renders a `<link rel="preload">` for an `<img>` in a static render. | Test expectations read the element, not the whole markup; in the browser the client does not add one. |
| F4 | `video` and `audio` elements take no `referrerpolicy` attribute. | Only the `img` carries it; the page's own `Referrer-Policy: strict-origin-when-cross-origin` applies to the others (an origin only, no path). |
| F5 | `context.setOffline` does not stop `route()`-fulfilled requests. | The offline test aborts the API requests with a later route. |
| F7 | The first battery run failed `test` (`validate-workspace.domains.test.mjs`): the domain amendment reader counts a "Section 8, query ..." bullet as a new query, and `ListHumanReviewQueue` already existed. | The bullet was removed from A-40; the test passes (27 of 27). The run was stopped and restarted from the start. |
| F6 | The API integration test reads the domain's built output, so a break of the domain source did not fail it until the domain was rebuilt. | The breaks rebuild first; the battery builds before it tests. |

### 4.3 Gaps stated plainly

- `useReviewLists`, `useAction`, `useDraft` and the evidence timer (effects) are proved by the browser suite only; the component tests render static markup.
- The browser suite proves this app against a stub that applies the server's rules where the screens depend on them (`e2e/review-stub.ts`). It proves neither the Diagnosis server nor the identity provider; the API integration test covers the server side of the same chain against the real `Authorizer`.
- Nothing was run against a deployed environment, the real provider, a real bucket or a real video (the browser test loads a stubbed image; a video or audio element was not played).
- Chromium only (audience: staff on a managed desktop browser; not decided).
- The evidence expiry timer is proved by reading its code and by the unit tests of the list, not by a browser test that waits for expiry (the stub's links last 120 seconds).
- The model output and the property context are not shown (no route; H-13d).
- The evidence read is not audited from the client's side and cannot be: it is the server's audit row, asserted in the API test.
- A held case's `MEDIA_FAILED`-only entry is treated as an ordinary review (no safety hold): the offering follows the server's fields.
- The ordinary `complete` is offered because the runbook says to use it; whether it yields a household result depends on a worker publishing one (Diagnosis open item "H-Result", M-10). The statement on the screen says so.

### 4.4 Break by hand (after the commits that have the tests)

Each break was one edit, the named test run, then `git checkout -- <file>`. Every break failed the tests it names; the working tree was clean afterwards. Logs: `scratchpad/o5/breaks-*.log`.

| # | Break | Failed |
| --- | --- | --- |
| B1 | the refused-case branch of `reviewOffer` disabled | `offer.test.ts` (1), `workbench.test.tsx` (1) |
| B2 | the escalation branch disabled | `offer.test.ts` (1), `workbench.test.tsx` (2) |
| B3 | the usable-upload floor removed | `offer.test.ts` (1), `workbench.test.tsx` (1) |
| B4 | the in-progress floor removed | `offer.test.ts` (1), `workbench.test.tsx` (1) |
| B5 | the named-reviewer test removed | `offer.test.ts` (2), `workbench.test.tsx` (1) |
| B6 | `sendBack` added to the safety-close-only offer | `offer.test.ts` (1) |
| B7 | `expected_version` dropped from the conclude body | `review-api.test.ts` (1) |
| B8 | a new key for every press | `review-api.test.ts` (1) |
| B9 | the key kept after an edit | `drafts.test.ts` (1), `review-api.test.ts` (2) |
| B10 | `forbidden` added to the kept denials | `access.test.ts` (1) |
| B11a | `unavailable` dropped from the kept denials | `access.test.ts` (1) |
| B11b | the same, built and run in a browser | browser: the 503-on-focus test |
| B12 | the sign-out cleanup of the drafts removed, built | browser: "signing out drops what was typed" |
| B13 | the person epoch ignored | `drafts.test.ts` (1) |
| B14 | the multi-factor code mapped to a session that ended | `refusals.test.ts` (2), `review-api.test.ts` (1) |
| B15 | the figure refusal mapped to the fallback | `refusals.test.ts` (1) |
| B16 | media elements rendered without the origin | `workbench.test.tsx` (1) |
| B17 | a `sessionStorage` write of the link | `source-scan.test.ts` (1) |
| B18 | `'use client'` removed from the queue page | `source-scan.test.ts` (1) |
| B19 | `img-src` widened to `*` | `security-headers.test.ts` (2) |
| B20 | the scope field shown in production | `workbench.test.tsx` (1) |
| B24 | the actions not disabled while degraded | `workbench.test.tsx` (1) |
| B28 | the degraded mark dropped from the gate | `gate.test.ts` (1) |
| B29 | an id added to a report | `source-scan.test.ts` (1) |
| B32 | the draft write-through removed, built | browser: the ended-session test |
| B33 | the conflict refusal no longer re-reads, built | browser: the version-conflict test |
| B34 | the proxy no longer passes the evidence origin, built | browser: the evidence test (the CSP blocks the image) |
| B35 | the named-reviewer test removed, built | browser: the read-only test |
| B21a | `reviewer_user_id` always null | domain R-18 (1) |
| B21b | the same, domain rebuilt | API chain test (4) |
| B36 | `safety_escalation_recorded` always false, domain rebuilt | API chain test (1) |
| B37 | `evidence_returns_used` always 0 | domain R-18 (1) |

After the review (minor 2, 7, 13, M1, M2) the following were broken by hand the same way; see 4.7.

Breaks that did **not** fail the first time, and what was changed: B24 (the degraded test used an invalid form, so its button was disabled anyway; the test now uses a valid form and has a control), B29 (the break touched the wrong line; it now adds an id to a report), B21b and B36 (the API test read a stale build of the domain; the break now rebuilds first). B6 and the rest were first tries. Not broken by hand: the evidence expiry timer, "evidence on a click only" (no automatic read), the `Idempotency-Key` header presence (the stub records a violation, asserted empty, but no break was run), the axe runs (a deliberately inaccessible control was not added).

### 4.5 Battery and CI

The lead's battery and the CI run are recorded in the pull request and the completion report, not here (this file must not change the head they ran on).

### 4.6 Waivers

The axe waiver of FIX-OPSW-001 (plan 4.6) ends with this requirement: axe runs in a browser on every new data screen and form. Cross-browser: Chromium only, as before.

### 4.7 Review fixes (the coordinator's review at 03372df)

| Finding | Status |
| --- | --- |
| M1 safety close when nothing usable (sources quoted in M-8, F1, requirement, spec A-42; OD-OPSW-005-03 (a) withdrawn, (b) kept as a real open question) | Fixed: `reviewOffer` gives `safetyClose` only in the `no_usable_media` state; offer, workbench and browser tests and the stub updated; copy promises no send-back |
| M2 second factor on a re-read | Fixed: queue and workbench read `state.stale`; browser test of a re-read on both pages |
| M3 tests and records | Added: re-read on focus and reconnect; drafts dropped on access refusal (browser) and for a different or unknown person (`person-guard.test.ts`, real session controller); the real return limit, `DIAGNOSIS_CASE_NOT_HELD` (409) over HTTP; browser runs of a whole-API outage, a command 503, 429 and a server deadline, and the stale-list notice; section 3.4 names only existing files; the M-12 contract test now reads the three permissions, the eight paths and the three A-40 fields. **Not tested**: the not-approved code and scope refusals over HTTP (the API harness is the alpha, release false; proved in the domain R-16 and the stub), evidence expiry in a browser, a client-side request timeout |
| Minor 1 stub matches the server | Fixed: a held-for-person close returns 200; `DIAGNOSIS_CASE_NOT_HELD` is 409 (confirmed over HTTP) |
| Minor 2 actions off while a list is stale | Fixed (`staleLists` in the shell context); unit and browser tests |
| Minor 3 retry and refresh | Fixed: the degraded notice has "Try again" (the gate's access retry); the workbench has Refresh, also after a first-read failure |
| Minor 4 held-read failure must not block the workbench | Fixed: the workbench never reads the held list; browser test asserts zero held reads |
| Minor 5 origin host and path | Fixed: host `[a-z0-9.-]`, a path is refused, not stripped; tests |
| Minor 6 inline only on the configured origin | Fixed: `pointsAt`; test |
| Minor 7 allow-listed hold reasons | Fixed: an unknown reason denies; MEDIA_FAILED alone falls through; tests |
| Minor 8 queue refusal survives the row | Fixed: the queue holds the refusal; browser test |
| Minor 9 key_reused copy | Fixed: no promise that a reload helps |
| Minor 10 A-40 cost | Fixed: wording corrected, two more reads per review (about 200 for a 100-review read) recorded as a known cost, not measured |
| Minor 11 R-1 wording | Fixed in backlog row 18, the FIX-OPSW-001 plan (honesty verdict and R-1) and the README: H-3 must not happen before H-5a; no new manifest check |
| Minor 12 H-5a scope and caveat | Fixed: "every staff route, including GET /manage/diagnostics/:id/trace"; the requirement says the multi-factor screen is live only after H-5a |
| Minor 13 drafts on an unknown person | Fixed **in the app** (`lib/person-guard.ts`), not in `packages/auth-client/src/session.ts`: that controller deliberately keeps the screen when the provider cannot tell (its own test says so) and is shared with the homeowner app, which another lane owns. The app drops its in-memory copies when either id is unknown after an ended session. The referrerpolicy line corrected to match F4 |
| Also: `completeHumanReview` has no named-reviewer check | Not changed (server). Wording softened ("no operation reassigns a review"); the offer comment no longer says an action hidden here is refused there; a chain test pins today's behaviour; M-10 extended; H-13e added |

Breaks by hand for the new rules (each one edit, test run, `git checkout`):

| # | Break | Failed |
| --- | --- | --- |
| C1 | `safetyClose` offered while a result is allowed (M1) | `offer.test.ts` (3), `workbench.test.tsx` (2) |
| C2 | `safetyClose` dropped when nothing usable (M1) | `offer.test.ts` (3), `workbench.test.tsx` (1) |
| C3 | the stale second-factor read removed from the workbench (M2), built | browser: the re-read test |
| C4 | `staleLists` ignored by the action panel (minor 2) | `workbench.test.tsx` (1) |
| C4b | the same, built | browser: the failed re-read test |
| C5 | unknown hold reasons no longer deny (minor 7) | `offer.test.ts` (1) |
| C6 | `guardDrafts` not clearing for an unknown person (minor 13) | `person-guard.test.ts` (2) |
| C7 | a path in the evidence origin stripped instead of refused (minor 5) | `settings.test.ts` (1) |
| C8 | a link on another origin rendered (minor 6) | `workbench.test.tsx` (1) |

### 4.8 Re-review fixes (at 15bec7a)

| Finding | Status |
| --- | --- |
| MAJOR 1 (a) the held close statement | Fixed: `closeStatement(true)` says the household sees the safety-stop notice, the review records the outcome safety escalation with the closure basis safety check not allowed, and a safety-closed event is published; the unqualified "no text is sent" is gone (the statement says the request carries a reference and no text). Quotes nothing invented |
| (b) reopen OD-OPSW-005-03 narrowly | Fixed: the register says availability is settled, what the household reads and what is recorded is not; A-20 names only a no-policy review, so the policy-review case is an inference from round 5 decision 2; requirement, plan M-8 and F1, and A-42 match. No Diagnosis code changed |
| (c) H-13f and a pinning test | Fixed: H-13f (before invited users); the chain test `KNOWN GAP` pins the household's status (STOPPED, the deny notice, the same text as a refused case's), the stored check (review), the recorded outcome and the event |
| MAJOR 2 copy | Fixed: the line above the held actions is derived from the offer (`heldIntro`); the upload-in-progress text no longer promises a send-back; `not.toContain` assertions for each state |
| Minor 1 chain test name and wording | Fixed (KNOWN GAP test) |
| Minor 2 offer.ts header claim | Fixed: deleted |
| Minor 3 honesty verdict | Fixed: qualified |
| Minor 4 R-1 wording | Fixed in the FIX-OPSW-001 plan (honesty verdict), the founder register (OD-OPSW-001 intro) and the execution sequence; the historical sentence in the FIX-OPSW-001 plan's final-round record was left as a record of what was said then |
| Minor 5 H-5a | Fixed: every staff route, other `/manage` routes named as existing |
| Minor 6 `http://[::1]:port` | Fixed: loopback is exempt before the host check; test covers 127.0.0.1, [::1] and localhost |
| Minor 7 evidence copy | Fixed: separate text when the origin is set and a link points elsewhere; test |
| Minor 8 tests | Fixed: `app-context.test.tsx` fails if the sign-out cleanup or the person guard is deleted in `build`; the person-guard test is renamed to say what it proves and its own-cleanup sign-out test removed (the wiring test replaces it); the held-for-person text is asserted; the access-refusal browser test title corrected. **Fixture adapter has no `subject()`**: with it drafts never survive an ended session; development only (the identity provider names the person) |

Breaks by hand (commit first; each one edit, run, `git checkout`):

| # | Break | Failed |
| --- | --- | --- |
| D1 | the held intro always promises "You may write the result" (MAJOR 2) | see the report |
| D2 | loopback not exempted before the host check (minor 6) | |
| D3 | the person guard line deleted from `build` (minor 8) | |
| D4 | the sign-out cleanup deleted from `build` (minor 8) | |
| D5 | the held close statement says "no text is sent" and omits the household effect | |
