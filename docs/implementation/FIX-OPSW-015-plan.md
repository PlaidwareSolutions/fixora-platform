# FIX-OPSW-015 - Plan and Implementation Record (Operations accessibility and security baseline), Part 1 of 2

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-015.md` (Wave 8, sequence 27 of 30, P1; owner platform; client Operations).
**Branch:** `req/FIX-OPSW-015-baseline`, from `origin/main` at `ec0b8b7cf`.
**Review tier:** HIGH. The independent review of this part was done at tier HIGH, with a security pass by hand; the `/security-review` command itself was not run (section 5, G-OPSW-015-1). The part is tests, documentation and small client fixes, with no server, contract or permission change.
**Binding:** rule R-1 (stubs only, no real staff data); OD-W8-26 A (section 15 names with identifiers and categories only, no vendor; axe with the WCAG 2.2 AA tags plus a recorded keyboard and screen-reader pass); G-MGMT-001-3 (Chromium only); ADR-0013, ADR-0014, ADR-0015.
**Precedent:** `docs/implementation/FIX-MGMT-015-plan.md` (the same split), FIX-HO-020 (the page coverage test, the structure and keyboard checks).
**Server and contract:** none.

## 0. Why two parts

The preconditions are not all met: FIX-SEC-005, FIX-OPSW-006 and FIX-OPSW-007 are IN PROGRESS, and section 22 asks for checks against Staging and a recorded screen-reader pass, which need a deployed Staging and a person. **Part 1** (this change) proves in the repository what can be proven there and names the evidence of every section 22 item. **Part 2** runs the Staging items and the recorded pass after the FIX-SEC-005 live proof, and only then can the requirement be DONE. FIX-OPSW-008 (payment exceptions) is not merged: it carries its own checks, and the coverage test (D-3) fails until its screens have rows.

## 1. Facts verified in the code (before this change)

| # | Fact | Where |
| --- | --- | --- |
| F1 | Every page response carries the content security policy with a fresh nonce; `/health` alone does not. One test reads one directive (`frame-ancestors`) | `src/proxy.ts`, `@fixora/staff-shell/security-headers`; `shell.spec.ts` |
| F2 | The browser holds one HttpOnly cookie; the server adds the bearer; another origin, or none, is refused on two session routes and one API operation | `session-transport.spec.ts` AC-11, AC-12 |
| F3 | The forwarder forwards exactly the operations the app calls | `forwarded-operations.ts`, `source-scan.test.ts` |
| F4 | Storage, URL and log checks exist for the evidence reads, the search text and the second factor, not for every screen | `review.spec.ts`, `credentials.spec.ts`, `search.spec.ts`, `second-factor.spec.ts` |
| F5 | Seventeen pages exist. The screen specs run axe on many ready states; no spec runs it on every state of every screen, and nothing fails when a page is added without a check | `src/app/ops/**/page.tsx`, `e2e/specs/*` |
| F6 | Every page has a permission gate, and nothing renders before the server admits the person | `require-permission.tsx`, `AccessGate` |
| F7 | The AI review queue and workbench are the only list and record screens that send no `queue_opened` or `case_opened` | `components/review/*` |
| F8 | Two later-page reads (credential queue "Show more", timeline "Show later entries") show a refusal and do not report it | `use-credential-data.ts`, `use-case-data.ts` |
| F9 | The two evidence reads show a refusal and do not report it, by a source rule: an evidence component may not use the reporter | `source-scan.test.ts` |
| F10 | No analytics catalogue exists | source |
| F11 | Opening a confirmation step removes the pressed button from the page, so keyboard focus is lost | `action-panel.tsx`, `confirm-button.tsx` |

## 2. Decisions

| ID | Topic | Adopted option | Rejected |
| --- | --- | --- | --- |
| D-1 | Split | Part 1 now, Part 2 later (section 0) | Waiting for Staging to prove anything |
| D-2 | Evidence | One matrix (section 3): the file or test that proves each section 22 item, or "Part 2" | A prose claim |
| D-3 | Every screen, every state | `e2e/specs/baseline.spec.ts` with one table row per page: ready, loading, empty (where the screen has one), offline, its own read failing, refused. A test compares the table with the `page.tsx` files, both ways, so a new page fails until it has a row | Axe in each screen's own spec only |
| D-4 | What is checked in each state | axe (WCAG 2.2 AA tags); one visible h1, no skipped heading level, one `main`, a named `nav`, a name on every control, no positive `tabindex`. The state's own marker must be visible and no read in flight before any check runs, so nothing is judged while the page is still settling (the race of pull request #738) | A fixed wait |
| D-5 | Keyboard and focus | On every ready screen: the skip link is the first stop and passes the header, and every Tab stop shows a focus ring. Opening a confirmation moves focus to it, and going back returns focus to the button (F11) | Leaving it to the manual pass |
| D-6 | A failed read | The alert's support reference equals the correlation id of one error report under its catalogue name | Checking the alert alone |
| D-7 | Security, every screen | On every screen: a strict policy with a nonce of its own and no policy violation; the signed-out document names none of the record and sends the API nothing; and no session value, permission key or record text in storage, a script-readable cookie, a request URL, the console or a report | One screen as a sample |
| D-8 | Requests from elsewhere | Every state-changing operation the app forwards is refused from another origin, with none and cross-site, and nothing reaches the API; the same request from this origin is forwarded (the control) | The session routes only |
| D-9 | Analytics | A catalogue in the README held to the source both ways by `report-catalog.test.ts`. The AI review screens send `queue_opened` and `case_opened` (F7), the two later-page reads report (F8). F9 stands: the rule protects the signed links | A vendor schema (none chosen) |

## 3. Section 22 and the primary flow: evidence

All browser evidence runs against stubs in Chromium (rule R-1, G-MGMT-001-3), except the journeys of section 12, which use the real API. "Part 2" means open.

| Item | Evidence in the repository | Part 2 |
| --- | --- | --- |
| 1. Authentication and authorization proven | `shell.spec.ts`, `second-factor.spec.ts` (AC-05, AC-08, AC-09, D16), `session-transport.spec.ts` (AC-11, AC-12, D-8), `entry-rule.spec.ts`, the refused state of every page with a key of its own (`baseline.spec.ts`), `access.test.ts`; on the server `staff-routes.test.ts`, `authorization-matrix.integration.test.ts`, `ops-review-chain.integration.test.ts` | The FIX-SEC-005 live proof |
| 2. Core navigation stable | `shell.spec.ts` (`/` reaches the gate, a reload restores the session), `access.test.ts` (navigation by permission), every page opened by its own address and an unknown address (`baseline.spec.ts`) | |
| 3. Critical journeys end to end against Staging | The journeys on stubs: every screen spec. Since 2026-12-31 also on the built app with the real E2E API and PostgreSQL (section 12) | All of it: run against Staging |
| 4. Loading, error and empty states | `baseline.spec.ts`: each page loading, with each read it makes on opening refused on its own (the technician page makes seven further reads: it asks for the blocks and for the override history twice, for the technician and for the company), empty and offline, where it has the state; a page that cannot be drawn. The home's AI review count refused: `review-count.spec.ts` (section 9). The live streams and the reads made on request (search, audit trail, evidence) are in their own specs | |
| 5. Audit-relevant actions reach backend audit | The server's tests of the audit rows: `audit-inventory.test.ts` and `case-commands.integration.test.ts` (operations), `reviewer-result.integration.test.ts` and `safety-close.integration.test.ts` (diagnosis); `audit-history.spec.ts` shows the trail | Seen in the Staging audit history |
| 6. Correlation ids in client and server telemetry | `baseline.spec.ts`: each refused read of item 4 shows as its support reference the correlation id of its one report (D-6); `api-client.integration.test.ts` AC-02 (the server keeps the id the client sends) | Seen in Staging logs |
| 7. Accessibility passes the agreed gates | `baseline.spec.ts`: axe, structure, keyboard and focus, 320 px, no motion, a reason in text for every field that marks itself invalid | The recorded keyboard and screen-reader pass |
| 8. Analytics documented | README "Analytics catalogue"; `report-catalog.test.ts` | |
| 9. Failure paths have recovery | `shell.spec.ts` (the server down, a retry recovers), `review.spec.ts` (M-2, a failed re-read), `cases.spec.ts` (a lost race, offline), `live-refresh.spec.ts` (a broken stream), `baseline.spec.ts` (every page comes back from offline) | |
| 10. No client-only business invariant | The app holds no policy: `source-scan.test.ts` (no role name, the generated client is the only transport), and the server refuses on its own in `ops-review-chain.integration.test.ts` and `case-commands.integration.test.ts` | |
| Content security policy | `baseline.spec.ts`: the exact policy on every page with a nonce of its own, and no violation while a page is used | The headers seen through the edge |
| Requests from elsewhere | `session-transport.spec.ts` AC-12, D-8 | |
| No data outside the gate | `baseline.spec.ts` (every page signed out, and refused), `shell.spec.ts` | |
| No secret or evidence link in storage, addresses or logs | `baseline.spec.ts` (every page), `review.spec.ts` and `credentials.spec.ts` (evidence links), `second-factor.spec.ts` AC-15, `search.spec.ts` AC-2, `source-scan.test.ts` | |
| Hand-off FIX-OPSW-005 AC-04 | `review.spec.ts`: a video and an audio element play from the storage origin and are dropped at the expiry the server named. The bytes are a test sound, so no video codec is claimed | |
| Hand-off FIX-OPSW-005 AC-18 | On the server: `ops-review-not-approved.integration.test.ts` proves the not-approved code, scope and guidance refusals over HTTP, beside the chain in `ops-review-chain.integration.test.ts` (section 9) | |

## 4. Acceptance criteria to tests

| AC | Test |
| --- | --- |
| Every screen passes the agreed accessibility gates | `baseline.spec.ts` (automated half); the recorded keyboard and screen-reader pass is Part 2 |
| Section 22 items 1 to 10 are each evidenced | Section 3; items 1, 3, 5, 6 and 7 have a half in Part 2 |
| The FIX-OPSW-001 axe waiver is closed | `baseline.spec.ts` runs axe on the shell, the gate states, every screen and `global-error.tsx`; closed 2026-12-29 for the automated run (Chromium only) |

## 5. Open decisions and gaps

- **G-OPSW-015-1 (tier).** The requirement names tier HIGH and `/security-review`. This part was reviewed at tier HIGH with a security pass by hand, and the `/security-review` command was not run. The change that completes the requirement runs it, and it should read this diff too.
- **G-OPSW-015-2 (AC-18): fixed 2026-12-28 (section 9).** As raised: the not-approved refusals could not be reached over HTTP, because the API's test composition is the internal alpha one.
- **G-OPSW-015-3 (page titles): fixed 2026-12-29 (section 10).** As raised: every page has the title "Fixora operations" (WCAG 2.4.2 asks for a title that describes the page; axe accepts any title). A title for each page needs metadata on the server side of `src/app`, which the source rule of FIX-OPSW-001 (review M6) forbids today. Not changed here; the rule needs its own small decision.
- **G-OPSW-015-4 (evidence reads).** A refused evidence read is shown with its reference and is not reported (F9). The rule that keeps the reporter out of the evidence components protects the signed links and stands.
- **G-OPSW-015-5 (home count): fixed 2026-12-28 (section 9).** As raised: when the AI review count could not be read, the home reported `review_count_load_failed` and left the count out without saying so. No test covered that refusal.
- **G-OPSW-015-6 (focus after a conflict): fixed 2026-12-24 (section 8).** As raised: when an action panel's command is refused and the record is read again, the focus was lost.
- **G-OPSW-015-8 (open): a person typing in another panel loses the cursor when the record is read again.** The panels are rebuilt, so the field they are in is replaced: what they typed is kept, but the focus falls to the page. It was so before section 8, which only makes sure that no button takes the focus instead.
- **G-OPSW-015-7 (favicon): fixed 2026-12-24 (section 8).** As raised: the app had no icon, so full Chrome asked for `/favicon.ico` and logged a 404.
- **Not sent:** `sla_risk_viewed` (no target is set, OD-W8-05) and `payment_exception_resolved` (its screen is FIX-OPSW-008).
- **Not covered by a test:** `global-error.tsx`; where the focus goes after an accepted command (the recorded pass); tables at 320 px may scroll sideways, which WCAG 1.4.10 allows.
- **The Management app** was not checked for the defects of section 6; its confirmations and field reasons are worth the same look in FIX-MGMT-015 Part 2.
- Carried: G-MGMT-001-3 (Chromium only), rule R-1, FIX-SEC-005.

## 6. Implementation record

Built as decided, with these additions to D-4: a reason in text for every invalid field (WCAG 3.3.1), nothing but a table wider than a 320 px window (WCAG 1.4.10), and nothing that moves.

**Defects the checks found in merged screens, fixed here (each now fails a test if it returns):**

| Defect | Fix |
| --- | --- |
| The title of a refusal was an h3 directly under the h1 | A paragraph in the alert, in six notice components |
| A list and a text area smaller than the target size | At least 44 px, as buttons and inputs were |
| No offline notice on the home, AI review, credential, dispatch and exception screens, and the AI review actions stayed on while offline | One `OfflineNotice`; the actions are off until the lists are read again |
| Keyboard focus lost when a confirmation opens or is left (F11), and after a refused command from a table row | `use-confirm-focus.ts` |
| A field marked invalid without saying why | `CheckedField`: the reason, tied to the field |
| Content wider than the window at 320 px | The header wraps; lists, fieldsets and code break |
| The manual actions and staff list refusals of the case page had no support reference | `SupportReference` |
| Two later-page refusals not reported (F8); AI review sent no opened or completed event (F7) and named the route `/ops` | Reported, under `/ops/ai-review` |

**Broken by hand, one at a time, each restored:**

| Broken | Failed |
| --- | --- |
| A page added without a row; a row whose page does not exist | the coverage test (D-3), both ways |
| The refusal title back to an h3 | "its read refused" on both AI review pages |
| The list rule removed from the styles | "ready" on the dispatch request (`target-size`) |
| The offline notice removed; the AI review queue, then the workbench, left on while offline | "offline" on that page |
| The focus not moved to a confirmation; not returned from it | "a confirmation takes the focus" |
| The focus ring removed | "ready" on every page |
| The reason of a field not tied to it | "a field that cannot be used says why" |
| The header not wrapping | "ready" on every page (320 px) |
| A refused read reported without its correlation id | "its read refused" |
| A refused later page not reported | "a later page that is refused" |
| A value written to browser storage | "ready" on that page |
| A page gate removed | "refused" on that page |
| `object-src` removed from the policy | "signed out" on every page |
| The origin check switched off | `session-transport.spec.ts` D-8 |
| Evidence kept after its expiry | `review.spec.ts` AC-04 |
| A catalogue row removed | `report-catalog.test.ts` |
| The whole record logged to the console on the claim page and on the technician page | "ready" on each |
| A row with no record text; the record's text put in the signed-out document | "ready" and "signed out"; "signed out" |
| Each of the seven further reads of the technician page and the two of the dispatch request answered as if empty, one at a time | that read's own test, all nine |
| The offline switch removed from search, claims, complaints and incidents | "offline" on each |
| A form not filled; a "no action" reason on a page that has one | "offline" on that page |
| A `page.ts` and a `page.jsx` added without a row | the coverage test (D-3) |
| `referrer-policy`, `permissions-policy` and `x-robots-tag` removed, one at a time | "signed out" |
| The focus return of a table row not waiting for its button | "a refused command from a table row" |

Three first attempts proved nothing and were redone: two changed a line that was not the one doing the work, and one did not compile.

**Results** (this Mac, Chromium, stubs):

- The first run of the baseline on the unchanged app: 29 failed, 77 passed.
- The full Operations browser suite after the fixes: 279 of 279. Two tests that visited every page were then split into one test per page, because one of the 453 repeated runs passed its 30 second limit while other work kept the processor busy.
- After the split: `baseline`, `review` and `session-transport` three times with every core kept busy, 552 of 552.
- Operations unit tests 767 of 767; lint, types, Prettier; workspace, secrets, conflict and script checks; architecture tests 36 of 36.
- After the review fixes, on `main` with #758: the full browser suite 320 of 320; the offline, focus and further-read checks twice more, 72 of 72; unit tests 767 of 767; architecture 36 of 36.
- After the second review's fix: `baseline` and `credentials` 165 of 165; unit tests 767 of 767. The full browser suite was not run again.
- Not run here: Staging, a screen reader, a second browser, the other applications' suites (CI runs those that this change selects).

## 7. Review

Independent review at tier HIGH, with a security pass by hand, at `9aee1bd1f`: small changes asked for, no blocker. The `/security-review` command was not run.

| Finding | Settled |
| --- | --- |
| M-1: ten pages named no text of their record, so the "nothing leaves the page" checks looked for nothing | Every row names text the page draws, none may be empty, and the whole value of a logged object is searched, not its preview. The search page is now judged with a result on it |
| M-2: seven reads were not tested refused | Added as `otherReads`; the home's count stays G-OPSW-015-5 and item 4 of section 3 claims only what is tested |
| L-1: focus lost after a refused command from a table row | Fixed for "Send to review" and "Take", with a test. The larger panel has a narrower case of it, recorded as G-OPSW-015-6 |
| L-2: the offline check passed on nine pages with nothing switched on | Forms are filled first; a page with no action says why, and a wrong reason fails |
| L-3: the tier | Corrected here and in the pull request |
| Second review, minor: the blocks and the override history of the technician and of the company were refused together, so one of the two could be swallowed unseen | Four rows instead of two, matching `subject_type` as well as the path; each of the four hidden alone fails its own test and no other |
| Smaller points | README wording, `page.ts` and `page.jsx`, three more headers, the favicon (G-OPSW-015-7) |

## 8. After Part 1: the focus after a conflict, and the icon (2026-12-24)

**G-OPSW-015-6.** The gap named one cause (the button is off while the focus returns) and a one-argument fix. That fixed one page of six. On the other five, a record read again at a new version is a **new set of panels** on purpose, so a confirmation of the old version can never be sent; the button that was owed the focus is gone. `use-confirm-focus.ts` now also hands the owed focus to the panel of the same id that replaces it, in the same commit. The rebuilding of the panels is unchanged.

Review of #775 (2026-12-24) corrected three cases:

- Only the panel whose command was refused is owed the focus. A panel whose step was merely open also handed it on, and the last panel on the page won.
- A person who moves the focus anywhere, before or after the answer, is owed nothing more, so no button takes the focus from them. If the field they moved to is itself rebuilt, they still lose the cursor: G-OPSW-015-8.
- When the other change removes the action, no panel replaces it, and the focus goes to the refusal shown on the page.

Second review of #775 (2026-12-24) corrected two points:

- The focus goes to the refusal only when this panel's own command was refused. Before, an accepted escalation removed its panel and moved the focus to an unrelated "manual actions could not be read". After an accepted command that removes its panel, the focus is still lost to the page; where it should go is not decided here (section 4 lists it as not covered).
- The last "is anything focused?" check before the button takes the focus is removed. It could never decide anything: whatever takes the focus clears what is owed, and this helper is the only code in the app that moves the focus.

**G-OPSW-015-7.** `src/app/favicon.ico`, the 48 pixel form of the icon the homeowner app already has. The proxy already treats that path as a static file behind the edge check.

| Check | Result |
| --- | --- |
| The seven new tests on the unchanged app | 7 of 7 failed: six pages, and the icon |
| With the fix, four times over, with the older focus test | 36 of 36 |
| The one-argument fix alone | 5 of 6 pages still failed |
| The "has moved on" check removed | caught by "a person who has moved on ..." |
| The five tests of the review cases on the code before the review | 4 failed; the opposite order of the two panels already passed |
| With the corrections, three times over, with the older focus tests | every case passed; the last step of one test named a claim the list does not show, was corrected, and then passed |
| Each part of the helper broken in turn: an open step hands on; the slot is never cleared; moving on is not noticed; nobody asks at the close | each caught by one test of its own |
| The accepted-command test on the code before the second review | failed; the unrelated refusal had the focus |
| After the second review, broken in turn: the refusal never takes the focus; moving on is not noticed | each caught by one test |
| Full Operations browser suite; unit tests | 335 of 335; 767 of 767 |
| The same after the second review | 336 of 336; 767 of 767 |

### What is left of FIX-OPSW-015

| Left | Needs Staging |
| --- | --- |
| Item 1: the FIX-SEC-005 live proof | yes |
| Item 3: the critical journeys end to end (run on the real API in the repository, section 12) | yes |
| Item 5: actions seen in the audit history | yes |
| Item 6: correlation ids seen in the logs | yes |
| The content security policy seen through the edge | yes |
| Item 7: the recorded keyboard and screen-reader pass, with `docs/runbooks/staff-screen-reader-check.md` (seven parts of 20 to 30 minutes) | yes, and a person |
| The dependencies: FIX-SEC-005, FIX-OPSW-006 and FIX-OPSW-007 are IN PROGRESS | theirs |
| `/security-review` on the completing change (G-OPSW-015-1) | no |

G-OPSW-015-2 and G-OPSW-015-5 are done (section 9), and G-OPSW-015-3 (section 10). G-OPSW-015-4 stands as decided.

## 9. The home's AI review count, and the approved lists over HTTP (2026-12-28)

**G-OPSW-015-5.** The home reads two things. The count of open AI reviews comes from its own read and was the only one with the fault: refused, it left the tile without a number and without a word; refused on a later read, it showed the old number as if it were new. Now:

- The tile says "Number not known", or "N open when last read". It never shows 0 or nothing in place of a number it does not have.
- The number is read once with every read of the queues, so by the same interval and the same rules (not in a hidden tab, not offline), and the page's own "Last read" is true of it. A person who sees only the reviews has it read again by the same rules on its own.
- Where "Last read" is not true of it, because it could not be read or was read at another moment, the number says when it was read.
- A notice says what happened and why, gives the support reference and offers "Read the number again". Where a code is needed, it offers "Enter the code". Only the sentences are the alert: while reads keep failing the same way nothing in them changes, so a screen reader says them once. When the notice goes while the focus is in it, the focus moves to the number.
- An answer without the list of reviews is a failed read; before, it threw and the page read for ever. The queues are guarded in the same way.
- Every other count stays and stays usable.
- **The other counts** (queues, "My cases", incidents) come from one read of their own. Its failure already shows an alert with a reference and keeps the last numbers with a notice, so nothing changed there.

**G-OPSW-015-2.** The approved lists (A-29, A-30) apply only when the diagnosis composition runs as a release, and no test over HTTP did. The API's test support can now start it that way. `ops-review-not-approved.integration.test.ts` sends a code, a scope and a guidance reference that are not on the list through the real pipeline and the real `Authorizer`: each is refused by its own code, nothing is written, and the approved value is then accepted.

**It cannot be switched on in a deployed environment.** No setting turns it on: it exists only as an argument of a function under `src/test-support`. `not-deployed.test.ts` reads the program the build compiles: it takes in no test file however an import is written, and no text in its code, comments apart, names that folder or a domain's `testing` entry (a path put together from pieces is not seen; the build leaves the folder out). The service starts from the build, and that the composition refuses to start in Production or with a database that is not on this machine.

| Check | Result |
| --- | --- |
| The new tests of the home on the old screen | 5 of 5 fail, and the refused count in `baseline.spec.ts`; all pass on the new one |
| The code and scope refusals with the old test composition | 2 of 3 fail (200 instead of 422) |
| The new tests of the count's age, the missing list and the alert on the screen before the review | 7 of 11 fail on the old screen; 11 of 11 pass on the new one |
| `main.ts` with `import(/* x */ "./test-support/...")`, or with that path in a variable | `not-deployed.test.ts` fails, both |
| The refusal to run in Production or elsewhere removed | 4 of its 7 tests fail |
| Full Operations browser suite | 596 of 596 |

**FIX-OPSW-005 AC-18.** The independent reviewer (2026-12-28) kept the box open because "each refusal" was not covered: no API integration test named five of the codes. `ops-review-refusals.integration.test.ts` adds four of them (trade unknown, trades unreadable, a completed review, no file store) and three more that were missing (a state that has passed, a case and a review that do not exist). The fifth, `DIAGNOSIS_ANALYSIS_STALE`, is raised only by the worker's own command: no operation a reviewer can call raises it. With that, every other Diagnosis refusal the review screens name is proved over HTTP, as are the version conflict and a reused key. The box still stays open: the general refusals `DIAGNOSIS_WRITE_REJECTED` and `DIAGNOSIS_WRITE_CONFLICT` and the two sign-in refusals (second factor, recent sign-in) are not sent through these operations, and the criterion asks for one test where there are three files.

**Review of 2026-12-28 at `071701d67` (changes required), settled:** the age of the count, the answer without the list, the alert and the search of the built modules, as described above.

## 10. A title for each page (2026-12-29)

**G-OPSW-015-3.** The source rule of FIX-OPSW-001 (review M6) stands: no page has metadata on the server. The title is drawn in the browser instead, beside the one `h1` of whatever is shown (`PageTitle` in `@fixora/staff-shell`), and leaves with it. The root layout sets none.

- **It says what is shown, not what was asked for.** Signed out, refused, waiting or on an address that is no page, the title is that of the gate or of the message. The document a signed-out visitor gets does not name the page they asked for.
- **It is kept in the browser's history.** So it holds the page's name and at most the short reference that its address already has. In Management a campaign's own name stays out of it: the title is "Campaign".
- **It is said when the page changes.** Next.js reads the title to a screen reader after a move between pages. With one title for all pages it had nothing new to say.
- **It is known at the move where it can be.** The announcement comes before the page's own read. A queue is named from what this tab has read of the queues (`known-queues.ts`), a metric from the key in its address, both only in the app's own words. Anything else keeps the neutral name ("Queue", "Metric") until the read answers.
- **Checked** wherever the browser suites check accessibility: exactly one title, equal to the heading and the app's name (the two home pages are "Home"). A source test in each app holds every `h1` to a title beside it. The same holds for Management (FIX-MGMT-015).

## 11. What a screen reader is given, gone through before the person's pass (2026-12-29)

Every page of both staff apps was read as its accessibility tree: headings, landmarks, names and messages, with everything opened. No screen reader was used; that stays the person's part (item 7). Fixed in both apps where it applied:

- **Buttons and links that say what they are for when heard alone.** "Review and confirm" also names its action, "Take" and "Send to review" the case, and a link that is only a short reference says what it opens. The visible words are unchanged and part of the name (WCAG 2.5.3); on buttons they come first, on a link that is only a reference they come after what it opens.
- **Search said the wrong place.** Every result that was not a case said "Open the dispatch workbench", also a payment. Each link now says where it goes.
- **An answer is heard, once.** The message of an accepted command came onto the page with its words already in it, which a screen reader may not say. The status now comes first and its words a moment later (`useAnnounced`), also when the next answer has the same words. Where the message takes the focus, the focus says it and the status does not. Not changed: the payment pages of Operations, whose message still arrives with its words in it.
- **Nobody is left at the top of the page (Operations).** After an accepted command the focus goes back to its button; when the button is off, for example after a note, to the heading of that form, and the page does not move; when the form is gone, for example after the last step of a claim, to the message. A form that reads its own list again after the record, such as a technician's skills and times, gives the focus back when that read has ended, also when it failed, and the message waits for it. On a dispatch request the message takes the focus also from the button, as before.
- **Nobody who moved on is moved (both apps).** A record that changed is a new set of forms. A person who was in a field of one of them meanwhile is put back in that field, with what they typed and at the same place in it; at a button, or at a question that has to be asked again, on the button of that form. The field also stays at the same height in the window while the page above it gets longer or shorter (`useFieldInPlace`, once in each app's frame), and an answer at the top of a page is not scrolled to while somebody is in a field. A scroll of the person is never taken back. Not kept: a date and time that is typed only in part, as the browser gives it to nobody.
- **The same rule in Management.** One hook of the staff shell now does this for both apps (`useConfirmFocus`). Before, a form of Management gave the focus to its button while that was still off, so it was lost, and after a refusal took it from a person who had moved to another field. When the button stays off, the line that folds the form has the focus. A message there still never takes it: when a step takes its own form away, the focus starts at the top of the page.
- **Headings without a gap** on the account and partner pages of Management. The Management browser suite now holds every screen to the structure check that Operations had.
- **Smaller:** the chosen filter says so; two tables got a caption; a list no longer has the same name as the part around it; "Open by reference" says that a link follows; an empty cell says "None" once.

Not changed: the payment pages write dates as "2026-12-21 10:00 UTC", the others as "21 Dec 2026, 10:00 UTC".

## Dated note (2026-12-30): one way to write a time

Owner's standing instruction of 2026-12-30 for the staff screens: every staff screen shows the time of the person's own computer, with the short name of its zone ("Dec 21, 2026, 4:00 AM CST"); the UTC time is the title of the element. One helper of the staff shell writes it for both apps (`packages/staff-shell/src/when.tsx`). What is sent to the server and what is stored stay UTC. The two forms named at the end of section 11 are gone, on the payment pages too. There a time inside a sentence has no title with the UTC time yet.

## 12. The primary journeys on the real API (2026-12-31)

The five primary journeys of the Operations specification (section 7) now each run in a browser on the built app, the real E2E API and PostgreSQL. No request is intercepted and no answer is stubbed; only the identity provider's backend is a stand-in, as in every spec of `tests/e2e`.

| Journey | Test |
| --- | --- |
| 1. Review of an AI result | `mgmt-015-staff-journeys.spec.ts` (was there) |
| 2. A dispatch exception | `opsw-015-staff-journeys.spec.ts`: a request is moved to a person, found in the list and assigned; the household and the technician read it |
| 3. A credential | the same file: one with its document is verified, one without is refused; the company reads both answers |
| 4. A payment exception | `vs-007-payment-payout.spec.ts` (was there) |
| 5. A complaint and a claim | the same file as 2: a complaint is worked from open to closed; a claim on the same job gets its evidence, an outcome that is not on the list is refused, and a second person decides and closes it |

Journeys 2, 3 and 5 end with their entries in the audit history: each step, in order, with who did it (item 5).

- **The lists are test data.** The complaint categories and the claim outcomes are undecided (OD-W6-15, OD-W6-16). The test puts a list of its own in use through the real two-person routes and retires it at the end. It proposes nothing.
- **Not shown here:** that the person who opened a claim may not decide it. That is a rule of Production only (founder round 25), and this stack is not Production. `claim-commands.test.ts`, `claim-commands.integration.test.ts` and `risk-claim-routes.integration.test.ts` hold it.
- **Not shown here either:** the step "communications" of the complaint and claim journey (section 7): nothing in these tests looks at what the household or the technician is told.
- **The payout hold is what the screen says.** The page works it out from the claim's state. The journey does not prove that the server holds a payout.
- **What it does not settle.** It is not the run against Staging, so item 3 stays open and no box is ticked. One browser only (G-MGMT-001-3); the second follows in a change of its own.

## 14. Place kept, told once (2026-12-31)

Every page of both staff apps was walked by keyboard with slow answers, in Chromium and WebKit, for what a person hears and where the focus is after each press. No screen reader was used; that stays the person's part (item 7). Repaired in both apps where it applied:

- **"Refresh" lost the focus, and nothing said that the page was read again.** A button that is `disabled` while it reads drops the focus. None of the buttons that read is now: while it reads it says so (`aria-disabled`) and a press does nothing. After a pressed refresh a screen reader is told once "This page was read again."; when any read of the page failed, only the notice of that part speaks (`page-reads.ts`: every read that a page repeats is counted, also one in a part the button does not see, such as the queues beside the payments, the technicians of a company or one partner). A read that the page makes by itself says nothing. One set of buttons in the staff shell for both apps (`read-buttons.tsx`). A key that is held down is one press, on these buttons, in their forms and in the sign-in: a button that keeps the focus would otherwise read, record or send again and again.
- **What "Refresh" does not read again** has its reason in the test (`LEFT_OUT`): the safety answers of a case in review (they do not change, and each read is recorded), the name of a company and the names of places, and the list of accounts beside the role changes.
- **The skills and the availability of a technician** were not read again by "Refresh", so a part that had failed stayed so. They are now read with the technician.
- **A staff list that could not be read again** (Assign, on a case) said nothing. It now says that the names shown were read earlier. In Management the same went for the names of the places on the lowest job prices, and for the evaluation figures and the cost on the AI versions: each now says itself that it could not be read.
- **What takes the place of a pressed control.** A chosen filter takes the focus of its link, and the number of cases is told. "Next page" and "First page" lead to the name of their list. "Send to review" leads to its result, with the link to the review. "Show more" keeps its place; when nothing is left, a line that says so has the focus. When the list begins anew, what was said about the last press is forgotten, and whoever is on that line is on the button again.
- **"Find an account by email" (Management)** keeps its place and tells how many accounts match, also when none does.
- **Signing in.** The next step takes the focus: the field for the emailed code, the field or the heading of the second factor, and then the name of the page. After a refused authenticator code the field has the focus again and says why. When no authenticator can be set up, whoever is led there hears it by the focus, and anybody else by an alert. Whoever moved anywhere meanwhile is not called back, and a page that opens without a press moves nobody (`arrival.ts`). Only the focus and what is announced changed, and that a held key is one press: what a press sends, the limits and the words about a sent code are the same, for every address.
- **A case that was being read again said for a moment that it "could not be read again".** "Reading" was counted as "failed". It is now only said when a read failed.
- **A reference that is not whole** is refused in words in "Open a technician" and "Open a request". Who to contact is written as the real text with "(Placeholder)".

`place-kept.spec.ts` in both apps holds this in Chromium: every page with "Refresh" four times (told once, a person who moved on, a refresh that fails, and each read of the page failing alone), then each of the other controls and the steps of the sign-in. A page without "Refresh" has its reason written there. The payment pages changed only in the shared button; no action of theirs changed.
