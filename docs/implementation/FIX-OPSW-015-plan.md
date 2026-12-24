# FIX-OPSW-015 - Plan and Implementation Record (Operations accessibility and security baseline), Part 1 of 2

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-015.md` (Wave 8, sequence 27 of 30, P1; owner platform; client Operations).
**Branch:** `req/FIX-OPSW-015-baseline`, from `origin/main` at `ec0b8b7cf`.
**Review tier:** assigned STANDARD with an independent review by the lead for this part (tests, documentation and small client fixes; no server, contract or permission change). The requirement's own Definition of Done names tier HIGH with `/security-review`: that gate is not waived here and stays with the change that completes the requirement (section 5, G-OPSW-015-1).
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

## 3. Section 22: evidence

Filled in with the build (section 6).

## 4. Acceptance criteria to tests

| AC | Test |
| --- | --- |
| Every screen passes the agreed accessibility gates | `baseline.spec.ts` (automated half); the recorded keyboard and screen-reader pass is Part 2 |
| Section 22 items 1 to 10 are each evidenced | Section 3; the Staging halves are Part 2 |
| The FIX-OPSW-001 axe waiver is closed | `baseline.spec.ts` runs axe on the shell, the gate states and every screen; closed for the automated run when this merges |

## 5. Open decisions and gaps

Filled in with the build (section 6).
