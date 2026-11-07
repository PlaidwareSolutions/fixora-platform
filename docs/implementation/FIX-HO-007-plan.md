# FIX-HO-007 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-HO-007.md` (Diagnostic result and safety guidance; Wave 2, sequence 11 of 20, P1; owner `client/homeowner`). Review tier **STANDARD** (operating model section 3): a read-only screen over one existing Diagnosis read, extended with governed wording; the app persists nothing in the browser. The tier rises to HIGH if any result content is written to a storage area, a URL, a log or a report (none is).
**Branch and PR:** `req/FIX-HO-007-result-guidance`, worktree `/Users/nawaz/projects/fixora-ho007`, draft pull request #235, from `main` at `4a984e6` (FIX-HO-006 merged).
**Not for release:** every word on the result screen that states a label, a summary, a confidence, a limit, a safety instruction, a next step or the booking position is a governed placeholder marked not for release (the founder's and counsel's content: OD-W2-04, OD-W2-07). A production composition refuses it. No figure, threshold, hazard or price is written anywhere in this change.

**Founder decisions in force (read in full before use):**

- Round 3, 2026-11-05, "DIY guidance (OD-W2-04, in part)": "No do-it-yourself outcome in Wave 2: every non-trivial case is reviewed by a person. The hazards that always stop automation and the review thresholds stay open." Covers: no DIY section, no DIY next step. Does **not** cover any hazard or threshold, so the confidence wording has no bands and no hazard list exists.
- Round 3, "Concluding an escalated case": "A named human reviewer closes a safety-escalated case with approved safety guidance ... Counsel approves the wording before any invited user reaches it." Covers: a stopped case shows safety guidance and no result. It says the wording is counsel's, so the guidance text is the A-17 `deny` notice (placeholder) and nothing is invented; it does **not** say where the *text* of a named guidance reference is stored (the close names an id and a version, never text, A-12), so the stop screen cannot show the closing reviewer's guidance text. Hand-off H-4.
- Round 4, 2026-11-05, decision 3: "Until then no screen implies the answers were assessed." Covers: the standing safety instruction on a result must not say or imply the answers were checked, and no all-clear is shown.
- Round 5, 2026-11-06, decision 1 and the additions: "for invited users a reviewer picks a counsel-approved template and free prose stays off." Covers: in a release composition the result read returns no scope prose. Does **not** name a template, so none is rendered.
- FD-12 / OD-W2-06 (decided 2026-11-03): no figure in Wave 2. Covers: the DTO has no price field and the screen has no code path for one.

## 1. Check of the requirement against what is built

Done before any plan or code, on `main` `4a984e6`. Each row is a step that cannot work as written, or works only with a stated adaptation.

| # | Requirement says | What is built | Decision |
| --- | --- | --- | --- |
| M1 | Primary Flow 1: "render the sections the DTO carries: summary, confidence as the server words it, limitations, safety instruction, recommended next step" | `PreliminaryResultResponse` carries `label`, `technician_confirmed`, `recommendations[]` (an opaque `recommendation_code`, `source_type`, a numeric `confidence` or `null`) and `scope` (alpha-only free prose, shape `unknown`). **No summary, no confidence wording, no limitations, no safety instruction, no next step.** A recommendation code has no vocabulary (A-29: "no code list is written") and a raw code is not words for a homeowner. | New governed `ResultWording` (A-45), supplied by the composition like the intake, capture and status wording; the read returns a `presentation` block plus a `text` for each recommendation. Placeholder, refused in release. D1, D2. |
| M2 | Primary Flow 2: "If the DTO carries a safety escalation, show it first and alone" | The result DTO carries **no** escalation. A stopped case (stored `deny`, a recorded escalation, a safety close) has no recommendation, so the result read answers `DIAGNOSIS_RESULT_NOT_READY`. The stop and its A-17 wording are on the status read (A-32 `step: STOPPED`, `safety_notice`). Worse, the result read does not look at a recorded stop at all: a case with a recommendation and a later-recorded stop would still be served. | The result screen reads the status first; `STOPPED` renders the stop view alone with the server's text. The result read itself now refuses (same `DIAGNOSIS_RESULT_NOT_READY`) when a stop is recorded (A-46), so a stopped case can never be served a result by any client. D3, D4. |
| M3 | Failure Flows: "Result not ready (404-class code)" | `DIAGNOSIS_RESULT_NOT_READY` is **409**. | The client reads the stable code, not the status. D5. |
| M4 | Trigger: "opens a result from the status page"; HO-006 hand-off H-Result | `PRELIMINARY_RESULT_READY` is not readable: an AI result stops there and a reviewer's result passes through it. The status step for it is `PREPARING_RESULT`; only `READY` is "the result read answers". | The link is added to the `READY` step only. The result screen shows the not-ready view for any other step. Tests pin `PREPARING_RESULT` has no link. |
| M5 | Primary Flow 4: "Show 'insufficient evidence', 'unsupported' and 'being reviewed by a person' as normal outcomes" | These are not result outcomes. Insufficient evidence is the step `MORE_EVIDENCE`; a person's review is `WAITING_FOR_PERSON`/`WITH_A_PERSON`. **`UNSUPPORTED` is an analysis outcome that is not shown to the household** (the status read returns `latest_analysis_outcome`, but no wording exists for it, and the orchestrator sends an unsupported analysis to a person, A-19). A distinct screen would show an AI internal and needs counsel wording. | The result route shows one not-ready view per server step with the server's own step text, as a normal page (no error styling, no retry): `MORE_EVIDENCE` with the way back to capture, `WAITING_FOR_PERSON`/`WITH_A_PERSON` as "being reviewed", and an unsupported analysis reads as the review it becomes. **The unsupported-specific screen is not built** (H-5); the test uses a case whose analysis ended `UNSUPPORTED`. D5. Please confirm. |
| M6 | Primary Flow 5: "Offer the next step the server allows: add evidence, ask for a person, or (Wave 4) get a professional" | After a result no command lets a household add evidence (the case is in `CUSTOMER_DECISION`; only `DRAFT` accepts evidence) or ask for a person (no such command or route exists). | The server's next step is one governed sentence (`next_step_notice`). The only actions are the support path and the way back to progress. The booking action is absent and `booking_notice` (governed) says it is not available yet. D6. |
| M7 | Primary Flow 6, Idempotency, Concurrency, API contracts: "`CloseDiagnosticCase` ... only if the server allows it", "close route", "Close uses a key", "Expected version on close" | `closeDiagnosticCase` exists as a domain command and is **not routed**. No permission fits a household close: `identity.permissions` holds `diagnostic.create/read/submit/media.upload` for owners and members (migration 0024) and nothing for a close. A new key needs a migration (0029 is reserved for Supply) and is a security-control choice. | **Not built.** No close action is rendered; the screen does not imply one. Recommended path for the lead: a `diagnostic.close` key (migration after Supply's 0029) bound to the property, or reuse `diagnostic.submit` (no migration, wider than its name). A close has no Wave 2 value (no booking exists), so the cost of waiting is nil. D7, H-1. The close acceptance items (idempotency, expected version) are **unmet** until decided. |
| M8 | Primary Flow 3: "show no price or range unless the DTO carries one" | The DTO cannot carry one (OD-W2-06, `holdsNoFigures`). | No code path for a figure. A source scan fails if a currency sign, "price", "cost", "estimate" or "quote" word is written in the result components; a render test with placeholder data asserts no digit or currency sign. |
| M9 | Offline Behavior: "Read-only last result, safety text always included"; Security: "no caching beyond session" | The app persists nothing in the browser (HO-005 D12). | Last result held in component memory only (the `useRevalidatingLoad` rule), marked stale on a retryable failure, with the standing safety instruction inside the same block, so it cannot be shown without it. A reload while offline shows the offline state. Stated. |
| M10 | Observability: "result viewed, safety shown, next step chosen; no content" | The reporter accepts named funnel events with a closed `state`. | Three funnel events: `diagnostic_result_viewed`, `diagnostic_result_safety_shown`, `diagnostic_result_next_step` (D9). |
| M11 | Ops Fallback: "a 'this does not look right' link opens a support request (placeholder)" | `/support` is a placeholder page; no support-request command exists. | A link to `/support` labelled in the client's chrome. Stated: it opens the placeholder page, not a request. |
| M12 | Feature Flags: none | No flag store. | None. |
| M13 | AC-08: "Approved wording replaces the placeholder through server data with no client change" | The wording sets are supplied by the composition (`DiagnosisGovernance`). | Proved by two tests: the API serves a governed set supplied in the composition, and the screen renders a different set's text with no client branch on the set id. D1. |
| M14 | Amendment numbers | FIX-OPSW-005 (unmerged) holds A-40 to A-44 at the end of `03-diagnosis-ai.md`. | This lane uses **A-45 and A-46**, appended after A-33 (the current end on this branch). The two will conflict in the same last lines; the lead orders the merge. |

Nothing above needs a founder, legal, vendor, spend, environment or ADR decision to build the parts that work. What stays out and why: the close (M7: a permission, a migration), the unsupported screen (M5), the text of a closing reviewer's guidance on the stop screen (H-4), confidence bands (no threshold exists), any template for scope content.

## 2. Decisions

| ID | Decision |
| --- | --- |
| D1 | **Wording is governed data.** A new value object `ResultWording` (id, version, release status, `preliminary_label`, `summary_notice`, `recommendation_texts` (code to text, empty in the placeholder), `confidence_notice`, `limitations_notice`, `safety_instruction`, `next_step_notice`, `booking_notice`, `reviewed_notice`) supplied through `DiagnosisGovernance.resultWording`; the placeholder says "PLACEHOLDER (not for release)" in every text and claims nothing about assessment; `assertReleaseResultWording` refuses it and an absent set. The client holds **chrome only** (headings, link and button labels, "last updated", "this may be out of date"). Not applied: the figures guard (an emergency number is a digit, and the wording is counsel's). |
| D2 | **A-45 `GetPreliminaryResult` extended** (additive): `presentation` (set id, version, release status, the label, the confidence, limitations, safety, next-step and booking sentences, `reviewed_notice` when a recommendation has source `HUMAN_REVIEWED`, else `null`) and `text` on each recommendation (the governed text for the code, else `summary_notice`). The raw numeric `confidence` and `recommendation_code` stay in the DTO for contract continuity; the screen renders neither. Scope prose is returned as today in the internal alpha and **withheld (`content: null`) in a release composition** (round 5 additions), defence in depth beside the write refusal. No new query, no event, no migration. |
| D3 | **Result screen order.** `/diagnose/result?case=<uuid>`: status read, then (only for `READY`) the result read, in one revalidating load. Views: `ResultView` (ready), `StopView` of HO-006 reused (stopped), `NotReadyView` (the other steps). The safety instruction is the first content of the result view in document order, in a section that takes focus on arrival and is named by its heading and described (`aria-describedby`) by the paragraph that holds the sentence, so the focused element announces the sentence itself (review M2; the attribute wiring is tested, **no screen reader was run**). The label and the stale notice follow in one polite live region. The stop view is `role="alert"` and takes focus (as HO-006). |
| D4 | **A-46 a recorded stop is never a result.** `getPreliminaryResult` refuses with `DIAGNOSIS_RESULT_NOT_READY` when the same stop rule the status read uses holds (latest stored check `deny`, an analysis or a review ended `SAFETY_ESCALATION`). One shared function `stopRecorded` for both reads. |
| D5 | **Not ready is a normal page.** On any step other than `READY` and `STOPPED` (or a result read answering `DIAGNOSIS_RESULT_NOT_READY` after a `READY` status, a race: the status is read once more and that answer is used; if it still says ready the page is neutral, never the ready notice, review M1) the result route shows the server's step title and text from the status read, a link back to progress and, for `MORE_EVIDENCE`, the way to capture. No error state, no retry loop. 403/404/expired/offline use the shared state view; an offline reload shows offline, and a retryable failure after a load keeps the last result marked stale. |
| D6 | **Next step and booking are server sentences**, rendered when present and nowhere else; the client adds no action except "See progress", "Get help" and "This does not look right" (to `/support`). |
| D7 | **No close in this lane** (M7). The screen has no close control and no placeholder for one. |
| D8 | **Client structure.** `lib/result/steps.ts` (not needed: reuse `viewOf`), `lib/result/use-result.ts` (the hook), `components/result/result-views.tsx` and `result-screens.tsx`, `app/diagnose/result/page.tsx`, a `result` action on the `READY` step view (a plain `<Link>`; no camera involved), `ROUTES.diagnoseResult`. |
| D9 | **Reporting.** `diagnostic_result_viewed` (state `ready`, `not_ready` or `stopped`), `diagnostic_result_safety_shown` (state `standing` or `stop`), `diagnostic_result_next_step` (state `support`, `progress`, `capture`) on a click. No case id, code, wording or time. |
| D10 | **E2E.** A browser route that reaches the screen by clicking from the FIX-HO-006 status screen (start screen "Open cases", then the status page's link). One path per reachable outcome: a reviewer's written result (with scope prose in the alpha), a reviewer's `RESULT_READY` then publish, the stop, more evidence, in review, `PREPARING_RESULT` (no link), plus failures (not found for another household, offline with stale). axe on each state. |
| D12 | **Decisions of the lead on the review (2026-11-06).** (1) The household close stays **unbuilt, a hand-off**: `diagnostic.submit` is not reused, and the new permission is decided when a wave needs the close. The close, its idempotency key and its expected-version check are unmet and listed in the requirement's scope note; no acceptance criterion that needs them is ticked. (2) `UNSUPPORTED` reads as the in-review screen; a distinct screen needs counsel wording. |
| D11 | **Authorisation unchanged**: `diagnostic.read` on the case's property; another household's case answers `DIAGNOSIS_CASE_NOT_FOUND` (404). |

## 3. Acceptance mapping

| AC | Proof |
| --- | --- |
| AC-01 a ready result renders all DTO sections with the preliminary label | Domain integration test over PostgreSQL (presentation block, texts); view test (every section from the DTO, label first); E2E (reviewer result: label, summary, confidence, limits, safety, next step, booking sentence, "reviewed by a person"). |
| AC-02 a safety escalation renders alone, first, with no DIY or booking content | View test (stop view has no `presentation` content, no booking, no next step); E2E safety close and `deny` open the stop from the status screen's click path; domain test: a recorded stop is never served a result (A-46). |
| AC-03 no price or range unless the DTO has one | The DTO has no field for one; render test with placeholder data (no digit, no currency sign); source scan. |
| AC-04 insufficient-evidence, unsupported and in-review each render a defined screen | View tests for the three steps; E2E for `MORE_EVIDENCE` (click to capture) and in review; `UNSUPPORTED` as stated in M5. |
| AC-05 the result of another household answers 404 | API integration (stranger's read is `DIAGNOSIS_CASE_NOT_FOUND`), E2E (the not-found state). |
| AC-06 offline shows the last result and its safety text, marked stale | Hook test, view test (stale notice and the safety instruction both present), E2E offline. |
| AC-07 safety text is announced first and has sufficient contrast | View test (the safety instruction is the first child of the one live region, stop is an alert with focus); axe in E2E on every state (contrast included). |
| AC-08 approved wording replaces the placeholder through server data with no client change | Domain/API test with a governed set; view test with a different wording; source scan (no result sentence in the client). |

Unit: wording shape and release gate; result presentation; stop refusal. Integration: the read through PostgreSQL. Contract: generated client current, `contracts:validate`. E2E: above. Failure: not ready, denied, stale, offline.

## 4. Break-by-hand plan

After the code is committed and green, each rule is broken once by hand, the tests run, the failure watched for the right reason, the file restored with `git checkout`, and the result recorded in section 7: (a) the result read ignores a recorded stop (server); (b) the result read returns scope prose in a release composition; (c) the safety instruction leaves the result view (client); (d) a stop view shows next-step or booking content (client); (e) the screen invents a sentence (source scan); (f) the stale result loses its safety instruction; (g) `PREPARING_RESULT` gets a result link; (h) a case id or wording in a report; (i) the release gate accepts the placeholder.

## 5. Plan critique (fresh pass before code)

1. *Is a new wording set more than the minimum?* The requirement lists five sections the DTO does not carry, and "no client-side wording logic". Without server data the screen could only show a raw code. The set is additive and gated.
2. *Do the placeholders imply assessment?* No sentence says the answers, the media or the home were checked; `safety_instruction` is a stand-in and the real text is counsel's. A test pins that the placeholder holds none of the words "checked", "assessed", "safe" and "all clear".
3. *Does reading status first double the calls?* Yes, two reads at open and at each revalidation. A shown result is revalidated every 60 s while the page is visible (the ceiling of the progress screen's refresh, an engineering setting; none while hidden, none after a stop), so a stop recorded while it is on screen replaces it (review M3). A stale offline copy cannot learn of a later stop; it is labelled as possibly out of date. The alternative, returning a stop from the result read, changes a contract the lead said to keep (409 until `READY`).
4. *A-46 stop refusal.* It can only turn a result into "not ready" for a case that has a recorded stop, which is the fail-safe direction; the status read already reports such a case as `STOPPED`, so the two reads agree (one shared function).
5. *The `PUBLISHED` set includes `CLOSED`.* A closed case with a recommendation is `READY` (A-32) and still readable. Unchanged.
6. *Scope prose.* Rendered only when it is a string; otherwise ignored. Reviewer prose is escaped text, never HTML.
7. *Conflicts.* New code in new files; shared files get one line each (`settings.ts`, `application.ts`, `dto.ts`, the OpenAPI result schema and its generated copies, the manifest, the spec). The OPSW-005 lane touches the end of the same spec file.
8. *Dead ends.* Every state offers progress, support or the shared state view; the result view offers support and progress.

## 6. Hand-offs and what is not built

- **H-1 Close (M7).** A permission (new key and migration, or reuse), a route with `expected_version` and an idempotency key, and the control on the result view.
- **H-2 Real wording.** `ResultWording`, `recommendation_texts`, the standing safety instruction, the preliminary label and the booking sentence are counsel's and the founder's (OD-W2-04, OD-W2-07). A release composition refuses the placeholder.
- **H-3 Confidence bands.** "As sure as" wording by band needs a threshold the founder has not set; today one governed sentence covers every result.
- **H-4 Closing reviewer's guidance text on the stop screen.** The close names an approved guidance reference (id and version), never text (A-12); counsel's text store and a read of it are not built. The stop screen shows the A-17 `deny` notice.
- **H-5 An "unsupported" screen (M5).** Needs counsel wording and a status field.
- **H-6 Next step actions** (add evidence, ask for a person after a result) need domain commands that do not exist.
- **Switch-on of the orchestrator and H-Result** (FIX-DIAG-007): until an AI result is published only a reviewer's result is readable.

## 7. Break-by-hand record

Each rule was broken once by hand after the code was committed (`git status` clean before and after each), the named tests run, the failure read for its reason, and the file restored with `git checkout`. Breaks in the domain that the HTTP tests read ran after a rebuild of the domain package (the API resolves it from `dist`; a first attempt without the rebuild passed, which is why the break was repeated with it). Browser breaks ran through the real E2E after a rebuild of the app.

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 7.1 | A recorded stop is never served a result (A-46, AC-02) | `getPreliminaryResult`: the `isStopRecorded` refusal removed | 1 domain integration test failed (the A-46 test); repeated through HTTP after a domain rebuild: 1 failed (A-46 over HTTP). Restored. |
| 7.2 | A release composition returns no scope prose (round 5 additions) | the `runtime.release ? null` removed | 1 domain integration test failed (the release composition test). Restored. |
| 7.3 | `reviewed_notice` only when a person reviewed | always returned | 1 unit test failed (presentation). Restored. |
| 7.4 | The release gate refuses the placeholder (AC-08) | the `GOVERNED` check disabled | 2 tests failed (the unit gate and the real constructor with `release: true`). Restored. |
| 7.5 | A recommendation reads as governed words, never the raw code | the fallback returns the code | 1 unit test failed. Restored. |
| 7.6 | The safety instruction is on the result (AC-01, AC-06, AC-07) | the safety block removed from `ResultView` | 4 view tests failed (all sections, stale keeps safety, first, another wording). The real E2E failed on `result-safety` not found (right reason, read from the error). Restored. |
| 7.7 | Safety first (AC-07) | the safety block moved after the live region | 1 view test failed (document order). Restored. |
| 7.8 | A stop is shown alone (AC-02) | the stop branch removed from `ResultScreenView` | 2 view tests failed (the stop view, and a stop wins even when a result was read). Restored. |
| 7.9 | The client writes no sentence | a sentence added to the result view | 1 source-scan test failed. Restored. |
| 7.10 | A stale result is labelled and keeps its safety text (AC-06) | (a) the safety block hidden when stale; (b) the stale notice removed | (a) 2 view tests failed; (b) 3 view tests failed. Restored. |
| 7.11 | No raw code, number or source type is shown | the recommendation code rendered | 5 tests failed (4 view, 1 scan). Restored. |
| 7.12 | No price, range or number format (AC-03) | `toFixed` added beside the confidence | 2 tests failed (the scan and the render test with no digit). Restored. |
| 7.13 | Only `READY` links to the result (H-Result) | `PREPARING_RESULT` given the result action | 2 tests failed (step table, status view). Restored. |
| 7.14 | No case id in a report | the next-step event carries the case id | 1 source-scan test failed. Restored. |
| 7.15 | A stop is never followed by a result read | the result read made for every step | 7 load tests failed (each non-ready step). Restored. |
| 7.16 | No wording in a log | the result read logs the safety instruction | 1 HTTP test failed (the log scan; its positive control uses the real logger). Restored. |

### Review fixes (STANDARD review at daab4cf: no blocker, no major, 5 minor)

| Item | Outcome |
| --- | --- |
| M1 stale READY notice after a stop between the two reads | Fixed. On `DIAGNOSIS_RESULT_NOT_READY` the status is read once more and that answer is used; if it still says ready the page is neutral. Four load tests replace the old one (stop after ready, moved to another step, still ready is neutral, second read fails). Broken by hand (7.17). |
| M2 focused section may not announce the sentence | Fixed. `aria-describedby` points at the paragraph with the sentence; wiring tested; D3 corrected. **No screen reader was run.** Broken by hand (7.18). |
| M3 a stop recorded while a result is on screen | Fixed. One revalidation every 60 s while visible (`lib/result/refresh.ts`, reusing `POLL.ceilingMs`), none while hidden, none after a stop. Unit test of the rule and a browser test (fake clock, the stop served by patching the real status answer, as no control records a stop after a result; the page is replaced by the stop and no read follows). The README states a stale offline copy cannot learn of a later stop. Broken by hand (7.19, 7.20). |
| M4 other branch of `isStopRecorded` | Fixed. A domain integration test stores an escalated review outcome, and separately an escalated analysis, on cases that have a recommendation and no stored `deny`: the result is refused and the status is the stop. Break that drops only the outcomes argument, with the domain rebuilt first (7.21). |
| M5 stale label on the not-ready and neutral pages | Fixed. Both take `stale` and show the label; view test, broken by hand (7.22). |

Review breaks, each run after a rebuild where the API or the browser reads a build:

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 7.17 | A refused result re-reads the status (M1) | the second status read removed | 4 load tests failed. Restored. |
| 7.18 | The focused safety section announces its sentence (M2) | `aria-describedby` removed | 1 view test failed (wiring). Restored. |
| 7.19 | A shown result is revalidated (M3) | the rule returns no timer | 1 unit test failed. Restored. |
| 7.20 | Same, in the browser | same break, app rebuilt | the M3 browser test failed: the stop never appeared (`status-stop` not found). Restored. |
| 7.21 | Either stop branch refuses the result (M4) | only the outcomes argument dropped from the result read, domain rebuilt first | 1 domain integration test failed (the new SAFETY_ESCALATION test). Restored. |
| 7.22 | A stale not-ready page is labelled (M5) | the label removed | 1 view test failed. Restored. |

## 8. Record

**Failures along the way.** The first insert of a stored `deny` in the domain test used a text policy version (the column is an integer). The first HTTP test counted audit rows around a household setup (moved before the snapshot). The first browser run used `getByRole('alert')` on the whole page and found Next.js's route announcer (scoped to the page). The first browser run looked for a start-screen link to a closed case (a closed case is not an open case; that test opens the address, stated in the spec). A first no-digit check counted the decision ids in the placeholder's closing sentence (stripped, as the unit test does). A first HTTP break test passed because the API reads the domain from `dist` (repeated after a rebuild). The root `turbo run test:e2e -- <file>` also runs the operations app's config and fails with no match: the specs were run with `playwright test` in `tests/e2e` on non-default ports so as not to clash with a lane that holds the default ones.

**Battery.** The full lane battery was run on the final head with no edit after it; its step results are in the hand-over report and CI on that head (a record written into this file after the run would have been an edit after it). The first battery, at daab4cf, passed every step except one lint rule, fixed in that lane.

**Not built, hand-offs:** see section 6. **Not run:** no real-device browser check; no Railway, Staging, Cloudflare or Stytch action; no smoke check (nothing is merged).

## 9. Completion

Independent STANDARD review at `daab4cf` (no blocker, no major, 5 minor). The lead read the fix commits as the re-review: a second status read closes the race, one revalidation every 60 seconds runs while a result is visible and stops at a stop, and no new defect was found. The reviewer ran no tests. The evidence for tests is CI on `ccf33c6` and the battery at that head, where 15 steps passed inside the run and PostgreSQL 18 passed in a separate run, because its server had died with a session restart.

AC-07 stays unticked: the wiring is tested and axe passes, but no screen reader was run, so "announced first" is not proven. AC-04 is met with `UNSUPPORTED` reading as the in-review screen (lead decision). The household close is not built (D12). No real-device browser check was run.

**After merge:** no migration, no new Railway variable. Smoke on Development and Staging once main CI has finished and the deploy is done. Until the FIX-DIAG-007 orchestrator is on, only a reviewer's result is readable. A production composition must supply governed result wording, behind the release gate.
