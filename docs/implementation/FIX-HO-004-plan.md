# FIX-HO-004 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-HO-004.md` (Start diagnostic intake; Wave 2, sequence 08 of 20, P0; owner `client/homeowner`; dependencies FIX-HO-001, FIX-HO-003, FIX-DIAG-002, FIX-DIAG-005, FIX-HOME-005). Review tier **STANDARD** (operating model section 3): the screens hold answers in component memory only and call the API only through `@fixora/api-client`; the tier rises to HIGH if the implementation adds any persistent browser copy of an answer (it does not).
**Branch and PR:** `req/FIX-HO-004-diagnostic-intake`, worktree `/Users/nawaz/projects/fixora-ho004`, draft pull request #221, from `main` at `99a876c`.
**Not for release:** every question, the safety questions and the outcome notices in this requirement are governed placeholders (OD-W2-03, OD-W2-04, OD-W2-07). None is real content. The release gate of the Diagnosis package refuses them in a production composition.

## 1. Check of the requirement against what is built

Done before any code. Each row is a point where the requirement text and the repository disagree, with what this plan does about it.

| # | Requirement says | What is built | Decision |
| --- | --- | --- | --- |
| M1 | Primary Flow step 3: "Show the intake questions the server returns for the case" | **No route returns questions.** `apps/api/src/routes/diagnosis.ts` has no question read; `RecordIntakeAnswer` takes any lower-case token as `question_key` and any JSON as `answer`; `GetDiagnosticCase` returns only the answers. No governed question data exists in `domains/diagnosis-ai`. | Add a Diagnosis-owned query `GetIntakeQuestions` and route `GET /api/v1/diagnostics/{diagnosticId}/intake-questions`, the question set as governed data (a placeholder marked not for release), **with a specification amendment first** (A-17 in `docs/04-domains/03-diagnosis-ai.md`). The client holds no question text. See D1. |
| M2 | Step 1: "describe the issue in the homeowner's own words" on the start screen, then step 2 creates the case | `POST /api/v1/diagnostics` takes only `property_id` and an optional `equipment_id`. There is no field for the description; it can only be an intake answer, which needs a case first. | The start screen picks the property only. The issue description is the first question of the server's set (a `text` question), answered after the case exists. Recorded; no client key is invented. |
| M3 | Step 5: "on 200 move to `/diagnose/capture`" | `submitDiagnosticCase` answers **202** (the route returns `respond(..., 202)` and the generated descriptor lists `successStatuses: [202]`). | Follow the contract: the client treats the generated client's success as the success. The requirement's "200" is read as "success". Noted, no code consequence. |
| M4 | Step 5: submit, then capture (FIX-HO-005) | **Media can be added only while the case is `DRAFT`** (`requestMediaUpload`, `confirmMediaUpload` and `abandonMediaUpload` refuse any other status with `DIAGNOSIS_CASE_NOT_EDITABLE`), and a submitted case is `SUBMITTED`. So the order "submit, then capture" in the requirement cannot work against the domain. | **Hand-off to the lead (blocking FIX-HO-005, not this requirement).** This requirement implements what it says (the submit is here, AC-03 and the E2E sentence name it) and lands on a minimal capture placeholder. FIX-HO-005 must either put capture before submit (the submit button moves to the end of capture) or the domain must allow media after submit. Recommendation: capture before submit; the submit component built here (`submitCase` flow, its idempotency and outcome view) is reusable from the capture screen unchanged. Not decided here. |
| M5 | Step 4: "a 'stop' instruction appears only when the server returns it" | The submit response carries `safety_check: { outcome, allows_result, reason_codes }` and **no text and no instruction**. Emergency wording exists nowhere on the server. | The outcome notices are server data too: the question-set read returns `outcome_notices` (one governed placeholder text per outcome, marked not for release). The client shows the notice whose outcome equals the one the submit returned, and invents no wording. See D4. |
| M6 | "A homeowner on an out-of-area property sees what the server says about service availability" | The diagnosis routes say nothing about availability; the property read carries geography names only (nullable). | The property picker shows only the names the server returned (reusing HO-003's `geographyRows`); no availability claim is made by the client. The content is OD-W2-03. Partly met, stated. |
| M7 | AC-09 "A member without edit permission is denied by the API" | Migration `0024` gives **both** household roles (`owner`, `member`) the four case permissions on their household's properties (ADR-0012 R20: "a member who is not an owner may create cases for a property they can edit"). A household member therefore is not denied. The denied principal is one **without a grant on the property** (another household, or a revoked grant). | The E2E denies a principal from another household and a principal whose property grant was revoked. Recorded as the reading of "without edit permission". |
| M8 | Idempotency: "one key per intent: create, each answer, submit; reused on retry, replaced on user edit" | `useCommand` holds one intent per hook; the HO-002 `IntentBook` keeps an intent per step and payload. | Reuse the `IntentBook` (key = step, payload = a hash-free string of the answer kept in memory only): same payload reuses the intent, an edited payload replaces it. |
| M9 | Preconditions: "OD-W2-03 supplies the real set; at least one placeholder question set exists as governed data" | None existed. | Created in the Diagnosis package (D1), marked not for release, refused by a production composition (D2). |
| M10 | Failure Flows: "Policy port failing at submit: retryable message and a support path, nothing submitted" | `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE` (503, retryable) exists. The client classifies 503 as `unavailable`. | Covered by the shared `StateView` retry plus the support link; tested with a failing submit. |
| M11 | E2E: "real API in E2E" | The E2E API composition passes **no** `propertyContext` to the diagnosis routes (the test-support default returns `undefined`), so `createDiagnosticCase` answers 404 there. The E2E safety port is the static one (no active policy), so every submit answers `review`. | Minimum support: `e2e-server.ts` passes a `propertyContext` over Home Intelligence the way `bootstrap.ts` does. The real E2E flow therefore sees `review`, which is also the real behaviour until OD-W2-04 (see D4). |
| M12 | Manifest and amendment check | `scripts/validate-workspace.domains.test.mjs` checks manifest **commands** and **publishes** against the specification plus amendments, but **queries only against the section 8 table**. A query added by an amendment would fail it. | One-line change to that test: queries also read `amendedNames(spec, 8)`, the same rule commands and publishes already have. Recorded in section 7. |

## 2. Decisions

| ID | Decision | Why | Rejected |
| --- | --- | --- | --- |
| D1 | **The question set is served by Diagnosis.** Query `GetIntakeQuestions(caseId)` (case must exist; the route authorises `diagnostic.read` on the case's property, a deny is the same 404 as an unknown id, as for `getDiagnosticCase`), route `GET /api/v1/diagnostics/{diagnosticId}/intake-questions`, operation id `getIntakeQuestions`, response `IntakeQuestionSetResponse`: `question_set_id`, `version`, `release_status` (`NOT_FOR_RELEASE` or `GOVERNED`), `questions[]` (`question_key`, `section` `intake` or `safety`, `prompt`, `answer_type` `text` or `yes_no`, `required`), `outcome_notices[]` (`outcome` `allow`, `review` or `deny`, `text`). The set is governed data supplied through `DiagnosisGovernance.intakeQuestions`; the placeholder is the default. The same placeholder set serves every case: the dependence on trade and problem is OD-W2-03 and no logic for it is invented. | M1, M5. Product content stays on the server, where counsel and the founder can change it without a client release. | Hard-coding the questions in the client (product logic in the client, forbidden by the task); a database table and migration (no content to keep yet; a governed value arrives through the composition like the media limits). |
| D2 | **Release gate.** `assertReleaseIntakeQuestions(set)` refuses a missing set or a `NOT_FOR_RELEASE` one; `createDiagnosisApplication` calls it when `release === true`, beside `assertReleaseSettings` and `assertReleaseMediaLimits`. A function returns the placeholder, so no other file names it (the pattern of `placeholderGovernance`). | The founder's rule: placeholders stop only the part that depends on them, and never ship. | A warning in the response only. |
| D3 | **Placeholder content.** Three intake questions (`placeholder_issue_description` text, required; `placeholder_intake_2` yes_no; `placeholder_intake_3` text) and two safety questions (`placeholder_safety_1`, `placeholder_safety_2`, yes_no). Every prompt reads "PLACEHOLDER (not for release): ..." and says which decision supplies the real one. No real question, trade, hazard, threshold or emergency wording. **Since 2026-12-27** the prompts and all keys but the first are others; the keys and the prompt rule are in `domains/diagnosis-ai/src/domain/value-objects/intake-questions.ts`. | M9; hard rule. | Plausible home-repair questions (would be invented content). |
| D4 | **The safety screen shows only what the server stated.** The submit response's `safety_check.outcome` selects the notice. `deny` replaces the whole flow with the server's notice (`role=alert`), no form, no way forward in the flow. `review` shows the server's `review` notice and the plain fact that the server's check was `review`, held, with no navigation to capture. `allow` shows its notice and moves to `/diagnose/capture`. Any other outcome value (a server that is newer than the client) is shown as sent, with no safety claim, and no move on. No answer value is read by any client logic. **Decision from the code:** with no active safety policy every submit stores `review` (OD-W2-04 open), so every real submit today ends on the `review` screen; this is the true state and it is shown as such, not as safe and not as a stop. | M5; the task's rule "do not show anything as a safety verdict the server did not state". | Mapping `review` to an emergency screen or to "all clear" in the client. |
| D5 | **Routes.** `/diagnose` (pick the property; `?property=<uuid>` preselects), `/diagnose/intake?case=<uuid>` (questions, safety questions, send, one page with steps held in component state), `/diagnose/capture?case=<uuid>` (placeholder owned by FIX-HO-005, honest text, no capture, no upload). The case id is an identifier, not content, and is the only thing in a URL. Links to `/diagnose` are added to the home screen, the property dashboard and the app shell (one list item each). | Reload keeps working (AC-02); no answer in any URL (AC-08). | A route per step. |
| D6 | **Answers survive reload and session expiry** because they are saved to the server one by one (`recordIntakeAnswer`); on load the screen reads `getDiagnosticCase` and fills the form from `intake_answers`. Session expiry leaves the screen mounted (the shared `Protected`), so unsaved typing is kept in memory and is saved once the person signs in again. **No browser storage of any answer** (an answer can be health or safety text): unsaved typing is lost on a reload before "Save", and that is stated on the screen. AC-02 is met for saved answers; the unsaved window is a recorded residual. | Client Standard section 3 says draft answers are non-authoritative; storing health text in the browser for convenience is the larger risk. | `sessionStorage` drafts. |
| D7 | **Idempotency and concurrency.** One intent per step and payload through the HO-002 `IntentBook`: create (key by property), each answer (key by question), submit. The save loop sends each changed answer in order with `expected_version` from the last response; a `VERSION_CONFLICT` refetches the case and shows the conflict state with the typed text kept. The create intent is kept until success, so a retry after a timeout makes one case (AC-03). | M8. | A new key per click (duplicates). |
| D8 | **Reporting.** Four funnel events added to `FUNNEL_EVENTS`: `diagnostic_started`, `diagnostic_question_answered`, `diagnostic_safety_shown`, `diagnostic_submitted`. None carries a question key, an answer, a case id, an address or an email: the reporter already drops any unknown field. `diagnostic_safety_shown` carries `state` set to the server's outcome string only when it is one of the three known values. | AC-08. | Putting the case id or key in an event. |
| D9 | **Access.** Create or read answering 403 shows the access-denied state; 404 the not-found state (the server answers the same for a case that is not yours). No property: redirect to `ROUTES.propertyOnboarding` (FIX-HO-002). The page is under `Protected`; `Cache-Control: no-store` comes from the shared headers (HO-001) and the API client sends `cache: 'no-store'`. | Failure Flows, AC-09. | |
| D10 | **Shared files touched, minimum.** `routes.ts` (three routes), `reporting.ts` (four events), `app-shell.tsx` (one list item), `app/home/page.tsx` and the property dashboard (one link each), `apps/homeowner/README.md` (section appended). Contracts: `contracts/api/openapi.yaml`, regenerated `contracts/generated/**` and `packages/api-client/src/generated/**` (by `pnpm contracts:generate`, never by hand). No migration. No event. No ADR. | M1, M11, M12. | |

## 3. Acceptance mapping

| AC | Proof |
| --- | --- |
| AC-01 end to end on the real API | E2E `ho-004-intake.spec.ts`: signed-in homeowner with a property, `/diagnose`, create, the server's questions, answers saved, send, the `review` outcome as the server stated it. API integration test of the same chain through `@fixora/api-client`. |
| AC-02 reload and expiry | E2E: answer, reload the page, the saved answer is shown from the server; expire the session, sign in in place, the typed text is still there and saves. Unit: the save loop and the form state. |
| AC-03 one case on a retried create or submit | Unit: `IntentBook` reuse and replacement; component flow test with a first create that times out and a retry that reuses the same key; integration test: the same key and body twice gives one row (`diagnosis.diagnostic_cases` count). |
| AC-04 stop only from the server | Pure outcome view model with exhaustive tests; a test that every combination of safety answers with outcome `allow` or `review` yields no stop element; a source scan that the app holds no stop wording; broken by hand (section 5). |
| AC-05 every Failure Flows state has a screen and a test | State matrix test over `loading`, `empty` (no property), `error`, retry, `conflict`, `forbidden`, `session_expired`, `offline`, plus server down and policy down at submit. |
| AC-06 nothing bypasses `@fixora/api-client` | Source scan test: no `fetch(` or `XMLHttpRequest` in the new files; every call is `api.call(operationId, ...)`. |
| AC-07 accessibility | Static-markup tests for labels, `aria-describedby` error association and fieldsets; E2E with axe on the start, intake and outcome screens; keyboard-only E2E step. |
| AC-08 no content in logs, events or URL | Capture test: a recording sink behind the **real** `createReporter` receives a full flow with a distinctive answer string; the string is in none of the reports, in no URL (`router` calls and `window.location`), and the console is silent. Positive control: the same string sent through the real reporter in a forbidden field is dropped. Broken by hand (section 5). |
| AC-09 denied member | API integration: a principal without a grant on the property is 403 on create and 404 on read. E2E: the screen shows access denied. Broken by hand. |

## 4. States of the screens

Start: loading (properties), empty (no property: redirect), error (retry), forbidden, session expired (in place), offline. Intake: loading (case and questions), error with retry, not found, forbidden, conflict (case changed; refetch; typed text kept), offline (draft kept in memory, retry offered with the same key), validation (answer refused, error associated to the field), saving, saved. Outcome: sent with the server's notice (`review`), stop (`deny`), onward to capture (`allow`), policy unavailable (retryable, support path, nothing submitted), unknown outcome (neutral).

## 5. Break-by-hand plan (each is broken once, watched failing, restored with `git checkout`, and recorded in section 9)

1. **AC-04** in `submit-outcome.ts`: make `review` produce the stop view. Expect the "review is not a stop" and the "no answers can produce a stop" tests to fail.
2. **AC-08** in the reporting call of the intake flow: put the typed answer in a report field `state`. Expect the capture test to fail (the real reporter must drop it or the capture must find it); and a second break: add the answer to the redirect URL, expect the URL test to fail.
3. **AC-09** in the intake screen: map `forbidden` to the generic error view. Expect the denied-state test to fail. Server side: remove the `visibleCase` resource from the new route; expect the integration test (stranger 404) to fail.

## 6. Plan critique (fresh pass before code)

1. *Is serving the question set from Diagnosis the smallest honest answer to M1?* Yes: the requirement says the server returns the questions, the task forbids product logic in the client, and the domain owns intake. A table would need a migration for no content; the governance value pattern already exists and has a release gate.
2. *Does the amendment risk being read as deciding OD-W2-03 / OD-W2-04?* The amendment states the route and the shape, says the set is a placeholder, and names the decisions that replace it. It chooses no question, trade, hazard or wording.
3. *Is a notice per outcome "emergency wording"?* Only a placeholder that says it is a placeholder; the real wording is counsel's and the founder's (OD-W2-04, OD-W2-07), and arrives as governed data.
4. *Could the client still make a safety decision by showing a screen keyed on an answer?* No client function reads an answer value. The only branch is on `safety_check.outcome`, which the server returned. The unknown outcome fails to neutral.
5. *The M4 conflict (submit before capture).* Building the submit here and a capture placeholder follows the requirement, but I know FIX-HO-005 cannot upload after it. I do not decide the order; I report it, with a recommendation, and keep the submit logic in a form that FIX-HO-005 can reuse after capture.
6. *Question keys the client sends are the server's own.* The server does not check that a `question_key` belongs to the set (the command accepts any token). Left as is (DIAG-002 behaviour); noted as a possible later tightening when the real set exists (OD-W2-03).
7. *A response that is sensitive?* The question set holds no personal data; the case read holds the household's own answers and is already `no-store`.
8. *The reload-with-unsaved-text residual (D6)* is a deliberate privacy choice, said on the screen.
9. *Shared files* are few and appended; the HO-002/003 merges are already on `main`, so no K1 coordination is left.

## 7. Files

New: `docs/implementation/FIX-HO-004-plan.md`; `domains/diagnosis-ai/src/application/queries/intake-questions.ts` (+ test); `apps/api/src/ho-004-intake.integration.test.ts`; `apps/homeowner/src/app/diagnose/{page.tsx,intake/page.tsx,capture/page.tsx}`; `apps/homeowner/src/components/diagnose/*`; `apps/homeowner/src/lib/diagnose/*` (outcome view model, answer save loop, form state, tests); `tests/e2e/src/specs/ho-004-intake.spec.ts` (+ mocked-API spec for states).
Changed: `docs/04-domains/03-diagnosis-ai.md` (amendment A-17); `domains/diagnosis-ai/manifest.yaml` (query); `domains/diagnosis-ai/src/domain/state-machines/settings.ts` and `contracts/application.ts` (governance field, release gate); `apps/api/src/routes/diagnosis.ts`; `apps/api/src/test-support/e2e-server.ts` (property context); `contracts/api/openapi.yaml` and the generated files; `scripts/validate-workspace.domains.test.mjs` (queries read amendments, M12); the homeowner shared files of D10; `apps/homeowner/README.md`.

## 8. As built

Deltas from the plan, and what was built.

- **Server:** `GetIntakeQuestions` and `GET /api/v1/diagnostics/{diagnosticId}/intake-questions` (`getIntakeQuestions`), amendment A-17 (heading `# Amendment 2026-11-05: FIX-HO-004`, bullet `Section 8, query added by A-17`), the manifest entry, the governed set and its release gate (`domains/diagnosis-ai/src/domain/value-objects/intake-questions.ts`, `DiagnosisGovernance.intakeQuestions`, `assertReleaseIntakeQuestions` called when `release` is true), `contracts/api/openapi.yaml` with the regenerated `contracts/generated/**` and `packages/api-client/src/generated/**`. No migration, no event, no ADR, no new variable.
- **Tooling and test premises changed because the change is real:** `scripts/validate-workspace.domains.test.mjs` now reads query names from amendments as it already did for commands and publishes (M12); `apps/api/src/api.contract.test.ts` counts 78 operations and 16 Diagnosis operations (were 77 and 15); `apps/homeowner/src/lib/reporting.test.ts` counts 18 funnel events (were 14). No assertion was weakened.
- **E2E composition (minimum support, M11):** `apps/api/src/test-support/e2e-server.ts` passes the Diagnosis routes a property context over Home Intelligence (as `bootstrap.ts` does) and a scripted safety port that answers "no active policy" by default, with a control endpoint `POST /diagnosis/safety` (`scriptSafety` in the harness) to script `allow`, `review`, `deny`, `unavailable` or `unresolved`. Test-only; it is not part of any deployable.
- **Client:** `src/lib/diagnose/{outcome,answers,flow}.ts`, `src/components/diagnose/{diagnose-views,diagnose-screens}.tsx`, `src/app/diagnose/**`; routes, four funnel events, one app-shell item, a link on the home screen and on the property dashboard, the README section.
- **Defect found by the E2E and fixed:** "Try again" replayed the closure of the render that failed, which re-sent the safety answers at a stale case version and answered a version conflict. A failure now keeps no closure; the retry runs the action of the current render (`FailureView`, mode `again` or `dismiss`). The `policy port down at submit` spec is its regression test.
- **Decision from the code (D4):** the E2E and the real API give `review` (no active safety policy). The screen shows the server's `review` sentence and outcome; it is not a stop and not an all-clear.

### 8.1 Acceptance criteria, stated plainly

- **AC-01 met:** the E2E `AC-01, AC-02, AC-07, AC-08` runs start, the server's questions, answers, safety questions and send against the real API; the integration test does the same chain through `@fixora/api-client`.
- **AC-02 met for saved answers, partly for unsaved text:** a reload shows the saved answers from the server (E2E); a session expiry keeps the typed text and saves it after the in-place sign-in (E2E). Text typed and not saved is lost on a reload, by design (D6); stated on the screen.
- **AC-03 met:** the E2E loses the answer to a create, and the retry carries the same key; the integration test shows one row for one key; unit tests show reuse and replacement.
- **AC-04 met:** the only code that produces a stop is `outcome.ts` on the server outcome `deny`; unit, E2E and source-scan tests; broken by hand (9.1).
- **AC-05 met:** states `loading`, `empty` (no property: redirect), error with retry, `conflict`, `forbidden`, `session_expired`, `offline`, server down and policy down each have a state view and a test (flow unit tests for the classification, view tests for the rendering, E2E for forbidden, conflict, expiry, policy down, no property, no session).
- **AC-06 met:** a source scan allows only `api.call` of six named operations and no other network API in the new files.
- **AC-07 met:** label, legend, `aria-describedby` and `aria-invalid` tests; axe (WCAG 2.2 AA) on the start, intake, error, outcome and denied screens in E2E; keyboard operation is by native controls only (no custom widget); no separate keyboard-only run was made.
- **AC-08 met:** the capture test runs a whole flow with a distinctive answer through the real reporter; the E2E checks every request URL and console line; source scans forbid console and browser storage in the new files.
- **AC-09 met:** the API refuses a principal without a grant (integration, 403) and the screen shows access denied (E2E); see M7 for the reading of "member without edit permission".

### 8.2 Not done, and open

- Out-of-area content (M6) and the real questions, trades and wording are OD-W2-03, OD-W2-04, OD-W2-07.
- The order submit-then-capture (M4) is unresolved and goes to the lead before FIX-HO-005.
- The server does not check a recorded `question_key` against the set (critique 6).
- Review at tier STANDARD, merge and reconciliation belong to the lead. The progress report is not edited here.

## 9. Break-by-hand record

Each break was made once on a committed tree, the tests were run and watched failing, and the tree was restored with `git checkout`.

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 9.1 | AC-04, a stop only from the server | `outcome.ts`: the `review` outcome returned `kind: 'stop'` | 5 failed: `flow.test.ts` (submit outcome), and `outcome.test.ts` (verbatim server wording, "a stop is produced by deny and nothing else", "review is neither stop nor all-clear", the reported outcomes). Restored. |
| 9.2 | AC-08, no content in a log or event | `flow.ts`: the question-answered event got `state: String(change.wire)` (the real reporter accepts the string, so the capture sees it) | 1 failed: the capture test. Restored. |
| 9.3 | AC-08, no content in a URL | `flow.ts`: `intakeUrl` gained `&a=1` | 1 failed: the capture test (exact URL). Restored. |
| 9.4 | AC-09, the denied screen (client) | `diagnose-screens.tsx`: `forbidden` was shown as `unexpected` | E2E AC-09 failed: `[data-state="forbidden"]` not visible. Restored. |
| 9.5 | AC-09, the denial (server) | `diagnosis.ts`: the new route used `onCase` in place of `visibleCase` | 2 integration tests failed (a stranger got `forbidden`, not the same 404 as an unknown id; the chain test failed too). Restored (the file was restored from the index after the route was committed; an earlier restore before the commit lost the route and it was re-added). |

## 10. Founder round 4 and review fixes (2026-11-05, after the first delivery)

The sections above describe the first delivery (head `8f38923`). This section supersedes them where it says so.

### 10.1 Decisions of the founder, round 4 (recorded in `docs/execution/wave-2/founder-decisions-needed.md` section 1)

1. **Safety order.** A server safety check runs after the safety questions and before the camera opens; the submit check stays the final record; submit moves after capture. Built here as amendment **A-18**. This supersedes M4 (the order) and D4's "every submit ends on review": the intake screen no longer submits.
2. **No active policy** means held for a person, not refused; a reviewer may conclude such a case with a preliminary result they write; AI analysis stays off until a policy is active; a real `deny` still ends only in a safety close. **Not built here**: it goes with the routing in FIX-DIAG-007 (A-13 carries a note).

### 10.2 What A-18 built

- **Command, not query** (`CheckCaseSafety`, `POST /api/v1/diagnostics/{id}/safety-check`, permission `diagnostic.submit`): section 8 queries read and write nothing; this operation causes a policy decision to be recorded in Trust & Risk and, on `deny`, writes an audit row.
- **Same check, same input as the submit**: counts of answers and verified media, audio present, property-context version, geography scope. It reads no answer content. **Finding:** the safety questions' answers therefore do not influence the server check today; the policy's declared context has no field for them, and none was invented. Whether the policy should read them is an OD-W2-04 question for the founder and counsel.
- **Nothing stored but one audit row on deny**: no `safety_checks` row (so the latest stored check still means the submit-time record), no event, no case change. I found no reason this is wrong.
- **A stop is the server's**: `RequestMediaUpload` runs the same check first and refuses `deny` with `DIAGNOSIS_SAFETY_CHECK_DENIED` (422), no Diagnosis row written (Trust & Risk keeps its decision record); `review` and no policy do not refuse; a port failure is `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE` (503, retryable) for both operations. The code is in the published errors of both operations.
- **Test fake**: `createStaticSafetyPolicy` unscripted now answers "no active policy" (what the real system does) instead of rejecting; every existing test that issued an upload link now passes a property context (the command needs one).
- **Client**: questions, then safety questions, then the check. `deny`: the server's sentence as an alert, no way on, no way back to the answers, no raw outcome code in view. `allow` and `review`: the server's sentence and outcome (review is neither stop nor all-clear), a link to `/diagnose/capture` and "Change my answers". Reloading a draft whose required answers are all saved re-runs the check, so a stop is shown again (MINOR 1). Policy down: the retryable state. The submit code (flow, `diagnostic_submitted` event, tests) was **dead code on this screen and was removed**; FIX-HO-005 builds the submit after capture (its Scope correction says so).
- **AC-03 ("retried create or submit")** is now proved for the create (E2E lost-response retry with one key; integration: one row for one key; unit) and for the check (unit key reuse; integration: replay gives one audit row). The submit's own idempotency stays proved at the API (`diagnosis-access.integration.test.ts`, exact retry replays) and moves to FIX-HO-005 for the screen.

### 10.3 Review fixes

- **MAJOR 1** done: `release-composition.test.ts` builds `createDiagnosisApplication` with `release: true`, governed settings and media limits: the placeholder set and a missing set throw /intake question set/, a governed set does not. The textual scan assertion was removed.
- **MAJOR 2** done: AC-07 below; AC-09 below; the requirement carries a dated Scope correction (the ADR wins).
- **MINOR 1** done and tested (E2E: deny, reload, the stop again). For a **submitted** case the safety result is not readable (no read returns the stored check): the reload shows the status only, "Other status" or "Sent" with no safety claim. Residual for FIX-HO-007.
- **MINOR 2** done: a known or unknown outcome without server wording (including `deny`) is the fixed neutral "We could not show a result / contact support" state; unit, view and E2E tests; it never reads as sent.
- **MINOR 3** done: the oracle test compares the whole envelope minus `correlation_id` and `request_id`.
- **MINOR 4** done: clearing a saved text answer sends an empty answer (the API accepts it; it empties, never deletes); unit test.
- **MINOR 5** done: `createGuard` (one run at a time) on the create, the save and the check, with a unit test.
- **MINOR 6** done: the stop screen shows no raw outcome code; `data-outcome` stays for tests.

### 10.4 Acceptance criteria after round 4, in plain words

- **AC-01 met**: E2E and integration run create, questions, answers, safety questions and the server check against the real API.
- **AC-02 partly met**: saved answers survive a reload (the screen resumes at the first step lacking a required answer; Back shows the earlier answers); typed and unsaved text survives a session expiry but not a reload (by decision, nothing is stored in the browser).
- **AC-03 met for the create and the check** as in 10.2; the submit part moved to FIX-HO-005 by the dated Scope addition.
- **AC-04 met**: a stop comes from the server `deny` only, on the check and again as a refusal of the upload link; a client-only stop is not possible.
- **AC-05 met**: states have screens and tests (loading, empty, error and retry, conflict, forbidden, session expired, offline, server down, policy down, neutral).
- **AC-06 met**: only `api.call` of six named operations in the new files.
- **AC-07 met**: labels, legends, error association and axe on every screen in E2E, plus a keyboard pass that operates each focused control (start radio and button, questions, safety radios with arrow keys, the check button, the onward link); some focus is set by the test, so tab order into those controls is not proved.
- **AC-08 met**: capture test with the real reporter, E2E request and console checks, and the audit row on deny holds no answer (integration).
- **AC-09 not met as written**: a household member is allowed by ADR-0012 R20 and migration `0024`. As corrected in the requirement (a principal with no grant is denied by the API and the screen shows access denied) it is met.

### 10.5 Break-by-hand record, round 4

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 10.5.1 | A stop is not client-only | `media-commands.ts`: the `deny` refusal in `RequestMediaUpload` removed | 1 integration test failed (the refusal test). Restored. |
| 10.5.2 | The check reports the policy outcome | `case-commands.ts`: `CheckCaseSafety` always answers `allow` | 2 integration tests failed (review outcome; deny audit row). Restored. |

### 10.6 Not done

- Decision 2 (held-for-a-person, reviewer-written preliminary result) is FIX-DIAG-007's.
- The safety answers are not yet policy input. Founder decision round 4, decision 3: they become closed values (question key and chosen answer, never free text) with the policy work; which answers mean stop stays OD-W2-04. Blocks invited users. Until then the screens stay neutral: the heading is "Please read this", the button "Save and continue", and no raw outcome is shown (re-review MAJOR 1).
- The safety result of a submitted case is not readable (FIX-HO-007).

### 10.7 Completion

Independent STANDARD review at `8f38923` (no blocker, 2 major, 6 minor) and re-review at `dd36cd0` (no blocker, 1 major, 5 minor). The lead closed the re-review items in `bc7c462`, which no independent reviewer read. Battery at `bc7c462`: all 16 steps exit 0; CI green on the same commit. The commit after it adds only this record and the requirement status.

AC-02 stays unticked in the requirement: saved answers survive a reload and typed text survives a session expiry, but typed text that was not saved is lost on a reload, by decision. AC-09 is met as corrected by the dated Scope correction. AC-03 is met for the create and the check; the submit moved to FIX-HO-005. Service availability on the start screen (M6) waits for OD-W2-03.

**After merge:** no migration, no new Railway variable. Smoke on Development and Staging once main CI has finished and the deploy is done. Production stays refused by the release gates until governed questions and counsel-approved wording exist.
