# FIX-OPSW-007 - Phase 1 Plan and Implementation Record (Credential review workbench, Part 1)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-007.md` (Wave 8, sequence 12 of 30, P1; owner platform; client Operations; dependencies FIX-OPSW-001, FIX-SUP-002, FIX-SUP-005, FIX-RISK-012, FIX-SEC-004, FIX-SUP-007, FIX-RISK-014; live: FIX-SEC-005). Review tier **HIGH** (staff authority over a technician's eligibility, RESTRICTED credential detail on screen, a staff power action). `/security-review` before ready.
**Branch / worktree:** `req/FIX-OPSW-007-credential-workbench`, `/Users/nawaz/projects/fixora-wt-opsw007`, from `origin/train/3-base` at `8843a1fc`.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option (sequencing, evidence, process and product mechanics auto-adopted, 2026-11-03). No founder, legal or commercial value is set: no reason-code list, no clear-reason rule, no threshold, no wording of a legal kind.
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs; no staff member uses real data before FIX-SEC-005 and its live proof); OD-W8-06 A (identifiers, status and case facts by default; documents only on an explicit, logged reveal); OD-SUP-007-01 A (the typed licence or policy detail is shown beside the document, in the reviewer's read only, audited as the read is); OD-W8-04 B (an eligibility override is one person with a recorded reason and a fresh sign-in); OD-W8-24 A (`overrideEligibilityBlock` is a power action); OD-W8-26 A (section 15 event names, identifiers and categories only; axe plus a recorded keyboard pass; Chromium only until G-MGMT-001-3); OD-W8-27 A (the staff script stays the current path for every leg until this screen is live on Staging and has passed its part of FIX-VS-009); OD-W8-03 B (until FIX-ID-009 seeds `ops_agent`, `platform_admin` holds every key used here).
**Server, contract, migration, event:** none. Client only: no route, operation, permission, table, event or configuration key is added. No count pin moves (section 6).

## 1. Split

The requirement has three separable pieces with different blockers. This pull request is **Part 1**.

| Part | Holds | Blocked by |
| --- | --- | --- |
| **1 (this branch)** | The queue `/ops/credentials`, the technician workbench `/ops/credentials/{technicianId}`, the audited evidence and typed-detail read, every credential and technician decision the merged Supply staff routes offer, the eligibility answer, block and override-history reads, and the block clear (`overrideEligibilityBlock`), on stubs | nothing |
| 2 | The link from a technician review to an OpsCase (open or attach a case, show the case reference) | FIX-OPS-002 (another lane, not merged). Part 1 leaves a fail-closed seam (`src/lib/credentials/case-link.ts`, D-12): the screen says no case can be linked yet and calls nothing |
| 3 | Live use: the live proof on Staging, the move of the staff-script legs to the screen (OD-W8-27 A), and the "not for real data" notice removed | FIX-SEC-005 Part 3 (edge binding, AC-14 live proof), OD-W8-13 owner actions |

## 2. Facts verified in the code (base `8843a1fc`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | The review queue read exists: `listTechnicianActivationReview`, `GET /api/v1/manage/technician-activation-reviews`, `limit` 1 to 50, keyset `after`, optional `status` (seven values), permission `credential.review.read`, staff route. Items: ids, status, `status_changed_at`, `version`, `service_profile_approved`, `background_check_recorded`, the technician's credentials (restricted view plus `evidence_count`), `contractor_credentials_under_review`; `next_after`. It decides nothing | `apps/api/src/routes/supply.ts`; `packages/api-client/src/generated/types.ts` `TechnicianActivationReviewResponse`; FIX-SUP-007 D-4 | The queue screen renders these fields and pages with `next_after` |
| F2 | The evidence read exists: `getCredentialEvidence`, refused `SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW` (409) outside `SUBMITTED`/`VERIFYING`, `SUPPLY_STORAGE_UNAVAILABLE` (503) without a store; one audit row per call before any link is signed; links 300 s, signed as downloads (`attachment`); since OD-SUP-007-01 A the answer carries `typed_detail` (licence number, issuing authority, jurisdiction, carrier, policy number), all `null` while no document is confirmed | FIX-SUP-007 D-2, D-3, section 8 item 3; `docs/implementation/OD-SUP-007-01-plan.md` D-1 to D-3 | Read on an explicit click only; the answer (links and typed detail) is held in component state and dropped at the earliest expiry (D-6) |
| F3 | Credential commands: `startCredentialVerification` (`SUBMITTED -> VERIFYING`), `verifyCredential` and `rejectCredential` (from `VERIFYING`), bodies `ExpectedVersionRequest` and `ReasonedVersionRequest` (`reason_code` matching `^[A-Z][A-Z0-9_]{0,63}$`) | `domains/marketplace-supply/src/domain/state-machines/transitions.ts`; `application/commands/runtime.ts` `readReasonCode` | Offered per credential status (D-4) |
| F4 | Technician commands: `confirmOnboardingStep` with `step` in `identity`, `documents`, `training`, `sandbox`; `confirmPaymentReadiness`, `rejectTechnician`, `suspendTechnician` (reasoned); `approveTechnician`, `activateTechnician` (version only); `recordBackgroundCheck` (`provider_key`, `provider_reference`; no state rule; answers `SUPPLY_BACKGROUND_CHECK_UNAVAILABLE` while no provider is chosen, OD-W3-04) | `technician-commands.ts` `ONBOARDING_STEPS`; `TECHNICIAN_TRANSITIONS`; the contract's error lists | Offered per technician status (D-4); the background check is offered in every non-terminal status and the server's refusal is shown |
| F5 | Independence: approve, activate, reject, the steps, payment readiness, verify and reject credential answer `SUPPLY_SELF_APPROVAL_REFUSED` (403) for a decider of the technician's company or the technician, `SUPPLY_DECIDER_SCOPE_UNKNOWN` when it cannot be shown; the override answers `OVERRIDE_CONTRACTOR_PERSON_REFUSED` and `OVERRIDE_SCOPE_UNKNOWN` | the contract's `x-fixora-error-codes` | AC-2: each has its own refusal text (D-8) |
| F6 | Block and history reads: `getEligibilityBlocks` and `getOverrideHistory` (`subject_type` `technician`/`contractor`, `subject_id`; each audited with subject and count); `overrideEligibilityBlock` (`clear_reason_code` one of `CREDENTIAL_RENEWED`, `ISSUED_IN_ERROR`, `MANUAL_STAFF_CLEAR`; `reason` 1 to 1,000 characters, no control character, never returned), a power action (`POWER_ACTIONS`, 15-minute sign-in) | `apps/api/src/staff-routes.test.ts`; FIX-RISK-012, FIX-RISK-014 D-1, D-6 | The block panel (D-9); the step-up on `AUTH_RECENT_SIGN_IN_REQUIRED` (D-10) |
| F7 | Reads of one technician: `getTechnician` (status, version, `contractor_id`), `listTechnicianCredentials`, `listContractorCredentials`, `getTechnicianEligibility` (eligible, closed `reason_codes`, policy name and version). Organisation-typed routes outside `/manage`; `platform_admin` reaches them by platform scope (FIX-SUP-007 F15) | `apps/api/src/routes/supply.ts` | The workbench reads them; the company's own credentials (company insurance) are verified from the same screen (runbook "Find the records") |
| F8 | The queue lists `IDENTITY_PENDING` to `APPROVED` only; no staff read lists `ACTIVE` or `SUSPENDED` technicians across companies | FIX-SUP-007 D-4 | Suspending an `ACTIVE` technician opens the workbench by id (a deep link or the id typed in the queue's "Open by id" field); gap G-OPSW-007-2 |
| F9 | The BFF forwards only `FORWARDED_OPERATION_IDS`; a source scan holds that list equal to the operations the code calls | `src/lib/server/forwarded-operations.ts`, `src/lib/source-scan.test.ts` | Nineteen operations are added in the same change |
| F10 | No power action was called from this app before; Management's precedent (FIX-MGMT-001 D10) answers `AUTH_RECENT_SIGN_IN_REQUIRED` by raising the shared `recent_sign_in_required` notice and marking the session expired, so the gate shows the sign-in form in place and the drafts above the gate are kept | `apps/management/src/lib/recent-sign-in.ts`, `packages/staff-shell/src/notices.ts` | D-10 follows it |
| F11 | The recency check runs in the pipeline before the idempotency key is read | `apps/api/src/http/pipeline.ts` (access checks before the key) | A retry after the step-up may reuse the same key: the refused request stored nothing |
| F12 | Supply reason codes are opaque and pattern-checked; no list is defined for credential rejection, payment readiness, technician rejection or suspension | `readReasonCode`; the runbook (`"reason_code": "..."`) | The reviewer types the code (as OPSW-005 types the guidance reference); G-OPSW-007-1 |
| F13 | The e2e API stub passes the path only, not the query | `packages/test-utils/src/staff-session-stubs.ts` `ApiRequestView` | One additive field `query` (D-14) |

## 3. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Routes and navigation | `/ops/credentials` (queue) and `/ops/credentials/{technicianId}` (workbench; specification section 5 names `/ops/credentials/:id`). A navigation entry "Credential review" shown when the server's list holds `credential.review.read` (presentation only, ADR-0012 R19); the home page links it. The shell's entry key is unchanged | A credential-keyed route (`/ops/credentials/{credentialId}`): a reviewer decides a technician's onboarding, which spans several credentials and steps |
| D-2 | Calls | Every call through `src/lib/credentials/credential-api.ts` (the generated client, renewal once through the session controller, one `Idempotency-Key` per submission from the in-memory draft store, the person-bound retry of G-CMD-RETRY-PERSON-1), the same mechanics as `src/lib/review/review-api.ts`. Nineteen operations are forwarded by the BFF | A second runner (duplicated mechanics) |
| D-3 | Workbench data | On open, refresh, tab visible and back online: `getTechnician`, then together `listTechnicianCredentials`, `listContractorCredentials`, `getTechnicianEligibility`, and `getEligibilityBlocks` and `getOverrideHistory` for the technician and for its company. All or nothing: a failed re-read keeps what is shown, says so and switches actions off (the OPSW-005 stale rule). While a read is in flight or the browser is offline, actions are off; they come back only after the read answers (specification section 11, amendment A-43) | Partial rendering per read (a screen whose parts disagree on the version); a timer |
| D-4 | What is offered | Pure functions `technicianOffer(status)` and `credentialOffer(status)` in `src/lib/credentials/offer.ts`, a presentation copy of the published transition table (F3, F4): `IDENTITY_PENDING` identity step; `DOCUMENTS_PENDING` documents step; `PAYMENT_PENDING` payment readiness; `TRAINING_PENDING` training step; `SANDBOX_TEST` sandbox step; `REVIEW` approve and reject; `APPROVED` activate and suspend; `ACTIVE` suspend; credential `SUBMITTED` start verification; `VERIFYING` verify and reject; evidence read in `SUBMITTED` and `VERIFYING`. The background check in every non-terminal status. A contract test parses `transitions.ts` and fails if the table drifts. The server still decides every command | Offering every command always (the reviewer meets refusals the server already stated through the status); importing the domain package into the client (forbidden: a client holds no domain code) |
| D-5 | Confirmation and versions | Every command goes through the existing `ActionPanel`: the effect is stated first, nothing is sent until "Confirm", the fields are locked while confirming, the expected version is the one the last read returned, and the panel is keyed by that version so a re-read that changes it closes the confirmation. `VERSION_CONFLICT` and every state refusal re-read | A modal dialog (new component, no gain) |
| D-6 | Evidence and typed detail (HIGH) | One "Show evidence and typed detail" button per credential under review. The click reads `getCredentialEvidence` (the server audits it); nothing is prefetched. The answer (typed detail and links) lives in the component's state only and is dropped at the earliest `expires_at`, when the reviewer leaves, and on a new read; with no document it is dropped after the read is shown and the typed detail is `null` (D-2 of OD-SUP-007-01). A link is rendered only when it points at `PUBLIC_EVIDENCE_ORIGIN` (`pointsAt`, the OPSW-005 guard), as a download with `rel="noreferrer noopener"` and `referrerPolicy="no-referrer"`; the typed values appear in one component, never in a report, a URL, a log or storage (source scans) | Showing the typed detail in the queue (OD-SUP-007-01 A: the reviewer's read only); an inline viewer (the links are signed as attachments, FIX-SUP-007 item 3) |
| D-7 | Reason codes and text | Reason codes are typed and checked locally against the server's pattern (F12); the override's reason text is checked locally against the contract's stated limits (1 to 1,000 characters, no control character) so an invalid one is never sent; nothing else is filtered | A pick list (no list exists: G-OPSW-007-1) |
| D-8 | Refusals | `src/lib/credentials/refusals.ts`: a closed id, an effect (`keep`, `refetch`, `second_factor`, `step_up`, `retry`) and plain text per Supply and Trust & Risk code the routes answer (independence, step gate, eligibility, evidence, expiry, state, storage, background check, block, clear-reason mismatch, reason required); `details.reason_codes` (closed codes) is shown for the step gate and eligibility refusals. Generic codes and client states fall back to the review screens' mapping; an unmapped code is `refused` with the support reference (deny by default) | Server prose (never shown) |
| D-9 | Blocks and overrides | Blocks of the technician and of its company, newest first, with status and clear reason; override history with kind, clear reason, policy, when, and whether the actor is the signed-in person (no actor id shown beyond that). An `ACTIVE` block offers "Clear this block": a select of the three contract values and the reason text; the statement says it needs a sign-in within 15 minutes, that the server refuses a person of the technician's company, that the reason is recorded and audited and never shown back, and that it cannot be undone. Which clear reason fits which block is the server's rule (`ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH` is shown) | Filtering the clear reasons by block reason in the client (a rule the client must not hold); creating a block here (not in the requirement's flow; the script stays its path, G-OPSW-007-3) |
| D-10 | The power action's fresh sign-in | On `AUTH_RECENT_SIGN_IN_REQUIRED` the screen raises the shared `recent_sign_in_required` notice and marks the session expired (FIX-MGMT-001 D10): the gate shows the sign-in form in place, the reason stays in the draft store, and after the sign-in the reviewer confirms again with the same key and body (F11). The notice is shown by this app's session notice and dismissed on the next sign-in or sign-out | A pre-check through `confirmRecentSignIn` before the confirmation (a second request and a forwarded operation for the same answer the command gives; the window can lapse between the two anyway) |
| D-11 | Analytics (OD-W8-26 A) | Through the reporter only, closed names and states: `queue_opened` (route `/ops/credentials`), `case_opened` (the workbench), `credential_review_completed` (`<action>:ok`) and `credential_action` errors (`<action>:refused|failed` with the correlation id). No id, code, reason, typed value or link | A vendor (none chosen) |
| D-12 | Case link seam (Part 2) | `src/lib/credentials/case-link.ts` exports `CASE_LINK = { available: false }` and the workbench shows "Linking this review to an operations case is not available yet (FIX-OPS-002)". It calls nothing and offers no control; a unit test pins that it is unavailable, so Part 2 must change the test with the feature | A disabled button (suggests a control that exists) |
| D-13 | Rule R-1 on screen | Both screens show the existing "not for real data" notice | |
| D-14 | Browser suite | `e2e/credential-stub.ts`, a stateful real-shaped stub of the nineteen routes (bearer, `Idempotency-Key` on every POST, closed body fields per operation, versions, replays, state rules, the independence refusal, evidence audit count, the override's power-action refusal), and `e2e/specs/credentials.spec.ts` with axe (WCAG 2.2 AA tags) on every data screen. `ApiRequestView` in `@fixora/test-utils/staff-session-stubs` gains `query` (additive). Run at port base 3471 | Mocking in the page (the no-mocked-server rule: the app's own server calls the stub) |

None of D-1 to D-14 is a Constitution section 31 trigger (no ADR): a client of existing routes.

## 4. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 Every onboarding leg of the staff script can be done from the screen against the stubbed API (**withdrawn 2026-12-24:** Part 1 read this as the review legs only. That narrowing is not accepted; the criterion counts as written, and Part 2, section 10, builds the rest) | `credentials.spec.ts` "onboarding: every review leg from the screen" (start and verify a technician and a company credential, the four steps, payment readiness, approve, activate, read eligibility, clear a block; asserts each request's path, body and key); `offer.test.ts` (each status offers its leg; the table equals `transitions.ts`) |
| AC-2 A reviewer from the technician's company is refused by the server and the screen shows the refusal | `credentials.spec.ts` "a reviewer of the technician's own company: the server's refusal is shown and nothing changes" (`SUPPLY_SELF_APPROVAL_REFUSED` on approve, `OVERRIDE_CONTRACTOR_PERSON_REFUSED` on the clear); `refusals.test.ts` (each independence code has its own text) |
| AC-3 Evidence is shown only after an explicit request and the read is audited by the server | `credentials.spec.ts` "evidence and typed detail on a click only" (no evidence request before the click, one per click, links only to the evidence origin, typed detail shown, dropped at expiry, absent from address, storage and console); `source-scan.test.ts` (`read_url` and the typed fields in one file each, no reporter there); `credential-workbench.test.tsx` (no evidence markup before the read) |
| Confirmation, versions, keys | `credential-api.test.ts` (bodies, one key per submission, reused on retry, renewed on edit); `credentials.spec.ts` "a version conflict re-reads and nothing is overwritten" and "nothing is sent until Confirm" (request counts) |
| Power action | `credentials.spec.ts` "clearing a block without a fresh sign-in asks for it, keeps the reason and sends once after" |
| Fail closed | `credential-workbench.test.tsx` (degraded, stale and offline switch actions off; case link unavailable); `case-link.test.ts` |

## 5. Open decisions and gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`, section 7)

- **G-OPSW-007-1** (owner list; lead mechanics): no governed list of Supply decision reason codes (credential rejection, payment readiness, technician rejection, suspension). The reviewer types an opaque code checked against the server's pattern; the server accepts any pattern-valid code. Placeholder (as built): typed.
- **G-OPSW-007-2** (lead): no staff read lists `ACTIVE` or `SUSPENDED` technicians, and none states a technician's background-check status outside the queue. An active technician is opened by id; the workbench shows the background check only as the server's answer to a record. Placeholder: open by id (FIX-OPSW-004 search is the later home).
- **G-OPSW-007-3** (lead; OD-W8-27 A): the company creation and invitation legs and the staff block creation (`createEligibilityBlock`) are not on this screen in Part 1; the staff script stays their path. Placeholder: script.
- Carried, unchanged: OD-W3-02, OD-W3-03 (per-trade licensing, counsel), OD-W3-04 (no background-check provider), OD-W8-03 (`ops_agent` grants, FIX-ID-009), G-MGMT-001-3 (one browser).

## 6. Count pins

No API route, permission key, staff route, published operation, table, retention class, system actor, workspace package or port edge is added; the BFF's forwarded list is app-local and pinned by the app's own scan. The architecture suite is run whole.

## 7. Out of scope

Part 2 (case link) and Part 3 (live) of section 1; background-check vendor integration; per-trade licence and insurance requirements; technician deactivation; skill revision; block creation; any server change.

## 8. Implementation record

Built as decided (D-1 to D-14), one pull request for Part 1. No server, contract, migration, event, permission or configuration change.

### 8.1 What was added

- **Library** (`apps/operations/src/lib/credentials/`): `credential-api.ts` (the nineteen calls; a command's refusal for a fresh sign-in is not treated as an expired credential, so it is never renewed and resent, see 8.3), `offer.ts`, `bodies.ts`, `refusals.ts`, `use-credential-data.ts` (queue paging, the all-or-nothing workbench read, offline and re-read state), `case-link.ts` (the Part 2 seam), `fixtures.ts` (synthetic test records, imported by tests only).
- **Screens** (`src/components/credentials/`): `credential-queue.tsx`, `technician-workbench.tsx`, `credential-evidence.tsx`, `decision-forms.tsx`, `block-panel.tsx`, `credential-notice.tsx`, `labels.ts`; pages `src/app/ops/credentials/page.tsx` and `src/app/ops/credentials/[technicianId]/page.tsx`; the home link and the navigation entry (`credential.review.read`).
- **Shared within the app (minimal):** `useAction` and `ActionResult` are generic over the refusal type and take report names (the review screens keep their defaults); `ActionPanel` also waits for `readingAgain` (a read in flight, no notice); the session notice shows `recent_sign_in_required`, dismissed on the next sign-in or sign-out (`app-context.tsx`); `access.ts` re-exports `RECENT_SIGN_IN_CODE`; the BFF forwards the nineteen operations.
- **Test support:** `ApiRequestView` of `@fixora/test-utils/staff-session-stubs` gains `query` (additive; the management suite is unaffected).
- **Docs:** `apps/operations/README.md`; the staff-script runbook note (the script stays current, OD-W8-27 A); register section 7 (G-OPSW-007-1 to G-OPSW-007-3); the requirement's status IN PROGRESS.

### 8.2 Tests

- Unit and component (`pnpm --filter @fixora/operations-web test`): 323 tests in the app (268 before; new files `offer.test.ts` 5, `refusals.test.ts` 6, `bodies.test.ts` 6, `credential-api.test.ts` 10, `case-link.test.ts` 1, `credential-workbench.test.tsx` 23; `access.test.ts`, `seed.contract.test.ts` and `source-scan.test.ts` extended).
- Browser (`e2e/specs/credentials.spec.ts`, Chromium, axe WCAG 2.2 AA tags on every data screen): 12 tests; the whole operations suite 73 of 73 at port base 3471.

| Criterion | Named tests that passed |
| --- | --- |
| AC-1 | "onboarding (AC-1): every review leg of the staff script from the screen ..."; `offer.test.ts` |
| AC-2 | "a reviewer of the technician's own company (AC-2) ..."; `refusals.test.ts` "AC-2: each independence refusal ..." |
| AC-3 | "documents and typed detail (AC-3): read on a click only, audited per read, dropped at expiry ..."; `source-scan.test.ts` typed-detail and link scans; `credential-workbench.test.tsx` "no document is in the markup before a click" |

### 8.3 Found while building

- `withRenewal` treats any 401 as an expired credential: a power action's `AUTH_RECENT_SIGN_IN_REQUIRED` was renewed and resent once before the refusal reached the screen (the unit test "a refusal for a fresh sign-in keeps the key ..." caught it). The credential commands now exclude that code from renewal, as Management's `confirmRecentSignIn` does. The review screens call no power action and are unchanged.

### 8.4 Break-by-hand (each from a committed state, restored with `git checkout`, `git status` clean after)

| # | Break | Named test that failed |
| --- | --- | --- |
| B1 | The evidence read made on mount (prefetch) | browser "documents and typed detail (AC-3) ..." (a request before the click) |
| B2 | `APPROVED` also offers approve | `offer.test.ts` "every technician status offers exactly the staff operations its table rows allow" and "the four steps ..." |
| B3 | The typed licence number reported from the evidence component | `source-scan.test.ts` "keeps an evidence link out of every file but the two evidence components" and "reports no id, code ..." |
| B4 | The step-up does nothing on `AUTH_RECENT_SIGN_IN_REQUIRED` | browser "clearing a block: without a fresh sign-in ..." |
| B5 | The command renews on the recent sign-in refusal | `credential-api.test.ts` "a refusal for a fresh sign-in keeps the key ..." |
| B6 | `SUPPLY_SELF_APPROVAL_REFUSED` unmapped | `refusals.test.ts` "AC-2: each independence refusal has its own id and text" |
| B7 | Offline no longer switches actions off | browser "offline: actions are switched off ..." |
| B8 | The answer not dropped at the link expiry | browser "documents and typed detail (AC-3) ..." |
| B9 | `ActionPanel` ignores a read in flight | `credential-workbench.test.tsx` "every decision is switched off when a read is in flight" |
| B10 | The case link seam made available | `case-link.test.ts` |

### 8.5 Checks run on this branch

Filtered runs only (lane rule), `--concurrency=2`; `pnpm install --frozen-lockfile --offline`.

- `pnpm exec turbo run typecheck lint test` for `@fixora/operations-web`, `@fixora/test-utils` and `@fixora/management-web` (the other consumer of the stub type): 19 of 19 tasks; tests 323, 24 and 192, all passing. `test:contract` for the same three: 10 of 10 tasks.
- `pnpm --filter @fixora/operations-web build` (Next.js production build): pass, both new routes listed. Browser suite (`OPERATIONS_E2E_PORT_BASE=3471`): `credentials.spec.ts` 12 of 12; the whole operations suite 73 of 73.
- Architecture suite whole: `pnpm --filter @fixora/architecture-tests run test` 251 of 251 (38 files); `pnpm test:architecture` 42 of 42 tasks.
- `node --test scripts/*.test.mjs` 240 of 240; `node scripts/validate-workspace.mjs` OK (60 packages, unchanged).
- `pnpm format:check` clean; `node scripts/engineering-control/check-planning-docs.mjs` OK (220 files); `pnpm contracts:validate` OK (286 operations, generated artefacts current, baseline compared); `pnpm events:validate` OK; `pnpm db:validate` OK (99 migrations, none added).
- Not run: integration suites (no package with database or API integration tests changed: the change is one client app and one test-support type), the API count-pin files (no route, operation, permission, table, actor or port edge added), the whole-repository build, test and e2e (CI on the exact head is the full gate), a second browser (G-MGMT-001-3), and a recorded screen-reader pass (OD-W8-26 A asks for one per screen; to be recorded before the screen goes live, with Part 3).

### 8.6 Review tier

HIGH, as the requirement states: staff authority over a technician's onboarding and eligibility, RESTRICTED typed licence and policy detail on screen, and a power action's fresh sign-in. No server rule changed; the one behaviour change outside the new screens is that `ActionPanel` also waits for a read in flight when a screen says so (the review screens never set it).

## 9. HIGH review fix round (review of `9a51726d`: no blocker)

| Item | Change | Test | Break-by-hand (failed as required, restored) |
| --- | --- | --- | --- |
| 1 | The evidence read's refusals whose text says the record was read again (effect `refetch`: credential not under review, credential or technician not found) now read the workbench again; `evidenceRead` in `credential-evidence.tsx` holds the rule | `credential-workbench.test.tsx` "the evidence read (review round item 1)" (4) | the `refetch` branch removed: 3 tests failed |
| 2 | None (the rule was there); a test through a real failed re-read | browser "a failed re-read keeps what is shown, says so and switches actions off ..." | `actionsOff` made offline only: the test failed at "toBeDisabled" |
| 3 | None; a test of the person-bound retry | `credential-api.test.ts` "a submission is bound to the person it was started for" (2) | `stillCurrent` removed: "a 503, then a sign-out during the wait" failed |
| 4 | None; a test of the R-1 notice on the workbench | `credential-workbench.test.tsx` "rule R-1 on the workbench"; the browser onboarding test also asserts it | the notice removed from the workbench: the unit test failed |
| 5 | The console scan also bans `console.info`, `console.table`, `console.dir` and `console.trace`; nothing in `src` uses them | `source-scan.test.ts` "puts no credential, token or session value in a URL, a log ..." | a `console.info` added: the scan failed |

Checks after the round: operations-web unit 330 of 330; typecheck and lint clean; `pnpm format:check` clean; production build pass; `credentials.spec.ts` 13 of 13; the whole operations browser suite 74 of 74 (port base 3471).

## 10. Part 2: every onboarding leg, and the case link (2026-12-24)

**Branch:** `req/FIX-OPSW-007-onboarding-legs`, from `main` at `3a155f0b0`. Tier HIGH, like Part 1. On stubs only; rule R-1 and its notice stay. No API route, permission, event, table or migration changes.

**Example.** Ali's Plumbing wants to join. Before this part, a staff member created the company and invited Ali with a script, and opened the screen only for the review. Now the whole path is on the screen: create the company, copy Ali's link, set the skills of his technician, review, approve, activate. If something is wrong, the same screen places a block or opens a case.

### 10.1 Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P2-1 | **Which legs count** | Every operation the staff-script runbook names under Onboarding, and the skills of a reviewed technician. A test reads the runbook's table, so a new line there fails until the screen has it. Two legs belong to other applications and are recorded as outside: creating a trade or a skill (Management, `/manage/trades`, FIX-MGMT-003) and the technician's own two steps (technician application). The fixture policy versions that the runbook's Onboarding text names are outside too: they belong to Management's policy screens (FIX-MGMT-004, FIX-MGMT-005) | The review legs only (Part 1's reading, not accepted) |
| P2-2 | **When a control is shown** | When the session holds the server's permission key of that leg. The server decides; the screen only avoids an offer that would be refused | Shown to everybody and refused |
| P2-3 | **Creating a company** | On the queue page. The server has no rule against two companies of one name and no way to look one up, so the form says that a company may already exist after a reload or a lost answer, and a repeat keeps its `Idempotency-Key` for as long as the page is open | A key kept in the browser's storage: a session value outside memory |
| P2-4 | **The one-time invitation link** | Taken out of the answer before the command runner sees it, held in one component's memory, shown once with a copy button. It leaves on "I have copied it", on leaving the page, on sign-out and on a sign-out in another tab. It is never in an address, storage, a log, a report or a cache; the forwarding server answers `no-store` and records nothing. A replay does not return it: the screen then says it is lost and offers to cancel that invitation and send a new one | A link that can be shown again: the server does not keep it |
| P2-5 | **The company page and the block** | `/ops/credentials/companies/{contractorId}`: the company, the invitation, its technicians, its credentials and blocks. Placing a block is stated first, needs a reason and Confirm, and asks for a fresh sign-in when the server does | A block form without the confirmation step |
| P2-6 | **Skills** | The server replaces the complete set. The screen lays the person's changes over the set it read, shows the result, sends the complete set and the version it was read at. When somebody else changed it, the screen reads again and keeps the person's changes for another look | Sending only the additions: the server would drop the others |
| P2-7 | **The case link** (Part 1's D-12) | One command opens a credential case or, when the server names an open one, shows that one | A second case for the same record |

**The contractor application's address.** The answer holds a path. `PUBLIC_CONTRACTOR_APP_ORIGIN` (optional) puts the address before it. It must be an `https` origin with nothing after the host (`http` only for localhost). When it is missing or not valid, the screen shows the path and says where to open it; it never guesses. Setting it in an environment is a later owner step. **2026-12-28:** Development and Staging name it in their manifests, each its own contractor host; a person applies it (`scripts/railway/apply.mjs`), as for H-11 of the FIX-OPSW-005 plan. In Production it stays absent until the contractor app has a host there.

### 10.2 Acceptance

| Criterion | Tests |
| --- | --- |
| AC-1, as written | `onboarding.spec.ts` "every onboarding leg ..." (the whole path in the browser against the stub); `onboarding.test.ts` (the runbook's table against the screen's operations, and those against the forwarding list) |
| The link never leaves the screen's memory | `onboarding.spec.ts` (address, storage, console, reload, sign-out, the other tab, leaving the page); `staff-session.test.ts` (no-store, no cache, no log, no error answer); `source-scan.test.ts` (the field's name in one file) |
| A warning before a second company | `onboarding.spec.ts` |
| Block, skills, case link | `onboarding.spec.ts`; `onboarding.test.ts`; `case-link.test.ts`; `credential-workbench.test.tsx` |

### 10.3 Limits

- **G-OPSW-007-4** (new): the server has no list or search of companies by name and no list of a company's invitations. The screen warns; it cannot check.
- A second-factor question or an ended session takes the invitation panel off the screen. A link not copied by then is lost, and the staff member cancels and invites again.
- Two legs run on other applications (P2-1). A reviewer confirms that they are rightly outside.
- Clearing a block asks for a staff member who is independent of the company, not for a second person: the server refuses a member of that company. The runbook row says so now.
- `overrideTechnicianAvailability`, the staff fallback in the runbook's skills section, is on no Operations screen. The staff script stays its path. (Built since: section 13.)
- Found in review, on the server as it already was: a staff member who also belongs to the company can read its evidence (G-OPSW-007-5), inviting an administrator needs no recent sign-in (G-OPSW-007-6), and `ops_agent` does not hold `contractor.read` (G-OPSW-007-7; the screen part is closed in section 10.5). All three are to be settled before real use.
- Part 3 is unchanged: live use waits for FIX-SEC-005 and the Staging proof. The staff script stays the current path until then (OD-W8-27 A).

### 10.4 Reviews (2026-12-25)

- **Independent review** at `f1640ac45`: approved, all three acceptance boxes met. Its four text points are in this section and in the runbook.
- **Security review** at `f1640ac45`: the `/security-review` skill ran over the 43 files of this part, by reading the code only. No finding.

### 10.5 The company page for an operations agent (G-OPSW-007-7, 2026-12-25)

The page needs four reads. An operations agent holds the keys of three; the company's own record needs `contractor.read`, so the whole page was closed, although the credential screens link to it. Now the page shows the rest by the identifier in the address and says that the account may not see the company's record. Without the key that record is not asked for, so normal work adds no refusals to the ones watched in an outage; the server still decides, and its refusal for exactly the missing permission is taken the same way. Any other failed read still closes the page. So does an unknown company, but not by name: the server refuses every read about one as not permitted, so the page says that this account may not do this. Only the stub server of the browser tests names it as unknown. No role, route or server rule changed.

**Tests.** `credential-api.test.ts` ("the company page"), `credential-workbench.test.tsx`, `onboarding.spec.ts`. The role's keys were read in the migrations, not tried against a live server.

## 11. Two server rules after Part 2 (2026-12-25, its own pull request)

Tier HIGH. No role change and no migration. They close the register entries G-OPSW-007-5 and G-OPSW-007-6.

| Entry | Rule | Where | Test |
| --- | --- | --- | --- |
| G-OPSW-007-5 | A member or technician of a company neither starts the verification of its credential nor reads its documents as staff. Unknown membership refuses. Same check and codes as verify and reject; for the read, before the audit row and before any link | Supply: `startVerification`, `getCredentialEvidence` | `supply-independence.integration` |
| G-OPSW-007-6 | Inviting a `contractor_admin` needs a sign-in within 15 minutes, for staff and for the company. Refused before anything is looked at. A technician's invitation is unchanged | API: `recentAuthenticationWhen` on the invite route (ADR-0014 note 2026-12-25) | `step-up`, `staff-routes`, `organization.integration` |

Each rule was broken by hand once, and a test failed each time:

| Broken | Test that failed |
| --- | --- |
| Start: the membership check; the check of the company's technicians | `supply-independence`: "startCredentialVerification: P1 to P4 are refused with nothing written ..." (both) |
| Read: the whole check; the check of the company's technicians | `supply-independence`: "getCredentialEvidence: a person of the company reads no document ..." (both) |
| Invite: the pipeline ignores the rule | `step-up`: "a route where only some requests need it ..." |
| Invite: asked for every role; asked only when the role comes first | `organization.integration`: "G-OPSW-007-6: ..." (both) |
| Invite: the route does not declare it | `staff-routes`: "exactly these routes ask for a recent sign-in for some of their requests" |

**The screens.** The invitation of Part 2 already answers this refusal: the person signs in again and the same request is repeated (`onboarding.test`, "power actions"). The contractor application invites technicians only.

The same role given to an existing member (G-OPSW-007-8) is section 12.

## 12. Making a member an administrator (G-OPSW-007-8, 2026-12-25, its own pull request)

Tier HIGH. No migration.

| ID | Decision | Rejected |
| --- | --- | --- |
| A-1 | A role change that names `contractor_admin` needs a sign-in within 15 minutes, by the same rule as the invitation | A rule of its own |
| A-2 | It asks for the complete set in the request, also when the member already holds the role | Looking up the member first: an old session would learn who is a member |
| A-3 | The contractor app says why, keeps the review open and sends the same request again after the sign-in | A second sign-in screen: the app already offers one in place (FIX-CON-001) |

**Tests.** API: `organization.integration` and `staff-routes`. Contractor app: `team.test` for the words, and in a browser `con-011-team-roles.spec` for the whole way: refused, signed in again on the same screen, the same request confirmed and accepted.

| Broken by hand | Test that failed |
| --- | --- |
| The route does not declare the rule | `staff-routes`: "exactly these routes ask ..."; `organization.integration`: "G-OPSW-007-8: ..." |
| It asks only when the role comes first; it asks for every change | `organization.integration`: "G-OPSW-007-8: ..." (both) |
| The app has no words for the refusal | `team.test`: "names the stable codes ..." |
| The app closes the review on the refusal | `con-011-team-roles.spec`: "G-OPSW-007-8: an old session signs in again ..." |

## 13. When a technician can work: the last staff leg (2026-12-25, its own pull request)

Tier HIGH, as the requirement says: the Operations client, and one server rule added afterwards (the limit below); no migration. The runbook's skills section names a staff fallback, `overrideTechnicianAvailability`, which no screen had, so box 1 was not proven. The requirement stays IN PROGRESS in this pull request.

| ID | Decision | Rejected |
| --- | --- | --- |
| V-1 | A section on the technician's page, for every state but REJECTED and INACTIVE. The times are shown to who may read them; the form only to who holds `technician.availability.override` | A page of its own |
| V-2 | The complete list goes to the server, at the version it was read at. The person's changes are kept apart from the list and laid over it again after a version conflict | Editing a copy of the list: a time the technician added meanwhile would be lost |
| V-3 | A time the screen does not change goes back exactly as it came, seconds included | Rounding it to the minute the field shows |
| V-4 | Every time is UTC, as in the technician application: no answer names a time zone | The browser's own time zone, which is the staff member's and not the technician's |
| V-5 | The confirmation names each time added and taken away and how many remain; with none left it says that no job is offered. A time that is typed and not added holds the confirmation back | A warning after sending |
| V-6 | The route asks for no reason and no recent sign-in, so the screen asks for none. If the server asks for a sign-in, the screen shows it as the others do and keeps the changes | A reason the server would not record |

**Limit, as the server was built:** `overrideTechnicianAvailability` did not refuse a staff member who belongs to the technician's company. Closed on 2026-12-25 with the rule of the credential decisions (`SUPPLY_SELF_APPROVAL_REFUSED`; when Identity cannot say whom the person acts for, `SUPPLY_DECIDER_SCOPE_UNKNOWN`): the recommended option taken under the part-owner's standing instruction. The technician's own page is not affected. The audit row names who changed the times and how many there were, not the times. (Changed by section 15: it now keeps the times and the reason, and V-6 no longer holds for the reason.)

**Tests.** `availability.test.ts` (the list and the changes), `onboarding.test.ts` (the runbook leg is called and forwarded; the request), `credential-workbench.test.tsx`; in a browser `onboarding.spec.ts`: the AC-1 journey now sets a time, and three tests of its own (a change made meanwhile is kept; no key, no form; a sign-in the server asks for).

**Broken by hand, each found by a named unit test:** the typed time read in another time zone; an end before its start; the person's removals applied without looking at the list; a time already in the list added twice; only the added times sent; the section offered for a rejected technician; no version in the request; the operation not forwarded.

**Found by the keyboard test of `baseline.spec.ts`, and fixed:** the calendar button inside a date and time field is a Tab stop, and the field showed no focus there. The browser draws that button inside the field. While it has the focus, the field matches neither `:focus` nor `:focus-visible`, only `:focus-within`, so the app's ring went out and a rule on `:focus` could not help. `globals.css` now keeps the ring on the field for `:focus-within`; the button's own ring is the browser's, so the person sees which of the two is the stop (corrected: this said that `globals.css` gives the button its ring). This holds for every date and time field of the app. The test is unchanged. Broken by hand (`:focus-within` put back to `:focus`): "/ops/credentials/[technicianId]: ready: accessible, reached by keyboard ..." failed. The Management app has date and time fields too and is not changed here.

**Follow-ups of the review (2026-12-25, their own pull request).** Browser tests in `onboarding.spec.ts` and `audit.spec.ts` / `campaigns.spec.ts` (Management) failed before each fix.

- After "Add the time to the list" the pressed button was switched off and nothing had the focus. The focus now goes to the time's checkbox in the list. Taking out a time that was only added removed its checkbox with the focus; it now goes to the start field.
- A time that is over, or whose start is past, is said under the fields, and one that is over again in the confirmation. The server accepts such a time, so the screen does not refuse it.
- The Management app's date, time, and date and time fields keep the focus ring while their picker button has the focus.
- After that pull request's review: the clock is read again when "Review and confirm" is pressed, and every 30 seconds while the page is open; the text is written only when it changes, so it is announced once. A time is judged when the person leaves a field, not while it is typed. The list says beside a time added here that it is over or that its start is past.
- Correction: the rule of `globals.css` that gave the picker button a ring never applied (Chromium does not take an author's `:focus-visible` after that pseudo-element). The browser draws the button's ring itself. The rule is removed from both staff apps and a test checks the ring in Management.
- The Technician app (date and time fields) and the Contractor app (date fields of the insurance and credential forms) had the same missing ring, now fixed. The Homeowner app did not have it.
- After the review of the pull request that followed (fixed with section 15's): a warning that was gone while a time was typed again came back for a moment when the typing passed through the time judged last. Typing now takes the judgement back until the field is left. The rule that a window losing the focus is not leaving the field had no test; it has one.
- The audit row is unchanged. That it holds counts and versions and not the times is a rule written in the command (`replaceAvailability`), and a reason would be a new field of the published request. Both need a decision. (Decided on the same day and built: section 15.)

## 14. Completion evidence (2026-12-25)

**FIX-OPSW-007 is DONE with this pull request**, by the reading of OD-OPSW-006-01 (A): built and tested in the repository is enough. Nothing here was run on Staging, and staff use no real data in the screens before FIX-SEC-005's live proof (rule R-1).

### 14.1 The three acceptance boxes

| Box | Proof (`apps/operations` unless named) |
| --- | --- |
| Every onboarding leg from the screen, against the stubbed API | `onboarding.spec.ts` "onboarding (AC-1): every staff leg of the runbook ..." (a new company to an active technician, with the bodies received, now with the working times). Its last check, new here, reads the runbook from Onboarding to Dispatch and wants a request received for every operation named there, but for the 13 of other applications (P2-1), so a leg added later fails until the journey takes it. Broken by hand (a leg added to the runbook's table): it failed; `credentials.spec.ts` "onboarding (AC-1): every review leg ..."; `onboarding.test.ts`: the runbook's legs against what the screen calls and the server forwards |
| A reviewer of the technician's own company is refused, and the screen shows it | `credentials.spec.ts` "a reviewer of the technician's own company (AC-2) ..."; `onboarding.spec.ts` "skills: ... a person of the company is refused" and "availability: a staff member of the same company is refused in words ..." (#887); `refusals.test.ts`. That the real server refuses: `supply-independence.integration.test.ts` (API) and Supply's `application.integration.test.ts` |
| Evidence only after a request, and the read is audited | `credentials.spec.ts` "documents and typed detail (AC-3): read on a click only ..."; `source-scan.test.ts` (the signed link in one file, no reporter there). The audit: `reviewer-reads.integration.test.ts` "... the read is audited first" and "when the audit row cannot be written, no link is issued"; API `supply-reviewer-retirement.integration.test.ts` |

### 14.2 What DONE does not say

- Two steps of the runbook are not staff steps and are on other applications: the technician's own two, and creating a trade or skill, with the fixture policies (Management).
- No list of companies by name and none of a company's invitations (G-OPSW-007-4); no list of technicians across companies (G-OPSW-007-2, narrowed).
- The audit row of a change to the working times named who changed them and how many there were, not the times and no reason (section 13). Section 15 changes this.
- **No screen-reader pass by a person is recorded** (OD-W8-26 A). It is due before the screens go live. It is not an acceptance box.
- Live use waits for FIX-SEC-005. Until then the staff script stays the current path for every leg (OD-W8-27 A).

## 15. The record of a change to the working times (2026-12-25, its own pull request)

Wave 8, tier HIGH (audit and contract). Owner decision 2026-12-25, statement 3 (`docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`): the record also keeps the times before and after, and a reason picked from a fixed list. No migration: the audit store already has a reason and two summaries.

**What was there, and who wrote it.** `replaceAvailability` recorded `window_count` and `version` only, with the comment "counts and versions only: the windows are supply intent and stay in Supply's own rows". The FIX-SUP-006 build wrote that rule; no decision stands behind it. It followed the Supply specification, section 15 (an audit payload copies no unnecessary sensitive content). The replaced rows are deleted, so nobody could say afterwards which times had been changed. The decision makes the times necessary, and the rule is replaced in the code with the decision named.

| ID | Decision | Rejected |
| --- | --- | --- |
| R-1 | `TECHNICIAN_AVAILABILITY_REASONS`: `TECHNICIAN_REQUEST`, `CONTRACTOR_REQUEST`, `TECHNICIAN_CANNOT_USE_APP`, `TECHNICIAN_UNREACHABLE`, `TIMES_ENTERED_IN_ERROR`. **The codes and their labels are an engineering proposal; the owner confirms or changes them.** None names an illness or another private matter, because the row is never erased. There is no "other", which would say nothing | A pattern check only, as for skills: any typed token would pass |
| R-2 | Staff must give a reason. The technician gives none for their own times, and one that is sent is refused: the reasons say why somebody else acted. The company's own write route is retired and refuses everyone, so it needs no rule | A reason from everybody |
| R-3 | The times before and after are kept for both ways, staff and technician: the decision speaks of a change, not of who made it. The event still carries a count only | Staff changes only: a later staff change would be explained and the technician's own not |
| R-4 | A summary lists at most 200 times, as `start/end` in UTC and in time order, beside the true count. 200 is also the most a request may hold; that is about 10 KiB of the 16 KiB the audit store takes. A longer list in the store, which no command can write, is cut and never stops the change | No bound: the audit store would refuse the row and with it the change |
| R-5 | In the contract the staff route has a body of its own, `OverrideAvailabilityRequest`, with `reason_code` optional; the server requires it. A required field would break the published contract (`OAS_BREAKING`). `SetAvailabilityRequest` is unchanged for the technician's route | A required field, or a new route |
| R-6 | The page asks for the reason, holds the confirmation back without it, shows it in the confirmation, keeps it after a refusal and empties it after a change | A reason chosen in advance |

**Who calls the staff route:** the Operations app and the staff script; both send the reason. The Technician app uses its own route and the Contractor app only reads. No seed calls it. **While a release is under way,** an Operations page opened before it sends no reason and is refused (400, nothing written) until it is loaded again. The other way round is the same: a new page is refused by an API that is still the old one, or was rolled back alone, because the old command does not know `reason_code`. Nothing is written then either.

**Personal data.** Who may read a summary is unchanged (the audited reveal of the audit search). How long audit rows are kept is unchanged and still open (F-3). After an account erasure the row stays as it is, times included, beside the anonymous account id (FD-14 statement 3); the data export has no Supply section and no audit record, so the times are not in it. `privacy-drill.integration.test.ts` proves both with a change made through the real command. FD-14 statement 3 speaks of internal ids and not of times: whether the times may stay as long as the rest of the row belongs to F-3. A pattern of working times is more than an internal id: somebody who knows the schedule could match it to a person. The rows stay as they are, and counsel is asked about the times together with F-3.

**Tests.** `reference-and-revision.integration.test.ts` "the audit record of a change of the available times" (four tests), `staff-reasons.test.ts`, API `supply-reference-availability.integration.test.ts`, `reason-codes.contract.test.ts` (the page's list equals the server's), `onboarding.test.ts`, and `onboarding.spec.ts` in a browser.

**Broken by hand, each found by a named test:** the reason not required; the pattern only; a reason taken from the technician; no bound; the times before left out; the times not in order; the reason not stored; on the page, the confirmation offered without a reason, the reason missing from the confirmation, and the reason kept after a change.

## Dated note (2026-12-30): V-4 is replaced, times are the person's own

Owner's standing instruction of 2026-12-30 for the staff screens: every staff screen shows the time of the person's own computer, with the short name of its zone ("Dec 21, 2026, 4:00 AM CST"); the UTC time is the title of the element. One helper writes it for both apps (`packages/staff-shell/src/when.tsx`, on the rules in `packages/shared-types/src/local-time.ts`, which the technician app uses too). What is sent to the server and what is stored stay UTC.

V-4 (every time in UTC) no longer holds for the times a technician can work. They are typed and shown in the zone of the staff member's computer; the hint at the fields names that zone and says that the technician app shows them in the zone of the technician's own device. A time in the hour the clocks jump over is refused with its own words, and of one that comes twice the first is taken, and said. A credential's expiry is a day, kept as its midnight in UTC, so only that day is shown, read in UTC.
