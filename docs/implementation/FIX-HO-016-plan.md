# FIX-HO-016 - Phase 1 Plan and Implementation Record (homeowner: maintenance and warranty center)

**Requirement:** `docs/requirements/wave-7/FIX-HO-016.md` (Wave 7, sequence 16 of 19, P1; owner platform; app `apps/homeowner`). Review tier **STANDARD** proposed: presentation over the six merged FIX-HOME-009 operations; no route, operation, field, permission, policy, event, job, migration or test-support change outside the app and the browser specs.
**Branch / worktree:** `req/FIX-HO-016-maintenance-warranty-center`, `/Users/nawaz/projects/fixora-wt-ho016`, from `origin/main` at `8350113b` (FIX-HOME-009 merged as #469). Test databases `fixora_test_ho016` and `fixora_test_ho016_e2e`, Redis database 5.
**Decision rule:** the owner removed the plan-approval gate (2026-10-31); every decision below is the recommended option, **lead-adopted**, built at once. No founder, legal or commercial value is set here.
**Binding:** FD-13 / OD-W7-04 option A (founder round 19: homeowner-entered facts only, labelled as theirs, dates shown as entered, never a coverage, claim or insurance statement, interim wording for testing only); OD-W7-05 OPEN (placeholder: no schedule, no due state, recorded maintenance only, honest empty state); OD-W7-10 OPEN (no reminder); OD-W7-13 lead-adopted option A (interim wording "INTERIM — pending counsel review" in test environments only; the release composition refuses it); OD-W7-14 (deferred retention; nothing stored on the device here); OD-W7-20 placeholder B (app shell only; no data read cached); OD-W7-21 option A (axe checks); G-HOME-009-1 to 3 (placeholders: homeowner entries only, no part subject, no withdrawal); FIX-HOME-009 hand-off H-1 and decisions D-4, D-5, D-13, D-21; the FIX-HO-003 record (AC-10 scan, D6 no cache); the FIX-HO-012 record (D-12 in-place confirm, one intent per confirmed answer); the FIX-HO-017 Part 2 record (guarded send, focus, polite live region, pure functions plus source scans plus browser specs); the FIX-HO-018 record (D6 page classification).

## 1. Understanding

A household member opens `/maintenance` for a home and sees the maintenance the household recorded and the warranty entries the household typed in, each labelled with its source ("Entered by your household") and read as reported, not confirmed. The member may add an entry, or correct one (any member's), through a server command that is confirmed in place first. A correction never overwrites: the server keeps the earlier entry, marks it `SUPERSEDED` and names its successor; the page shows the current entry and, on request, its earlier versions. On an equipment item's page the warranty entries about that item are shown, with the same add and correct. No due state, schedule, reminder, coverage, claim, expiry or insurance statement appears anywhere, and in a production build none of these screens is shown at all because their wording is interim.

### 1.1 Facts read on the branch (`8350113b`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | Six operations exist and are generated in the api-client: `listWarranties`, `recordWarranty`, `correctWarranty`, `listMaintenanceRecords`, `recordMaintenanceCompletion`, `correctMaintenanceRecord`. The writes are idempotent (`Idempotency-Key`, 30 days), unversioned (no `expected_version`), answer 201 with the new record | `packages/api-client/src/generated/operations.ts`, `types.ts`; `contracts/api/openapi.yaml` |
| F2 | `RecordSubject` is `{ type: 'property' \| 'system' \| 'equipment', id }`; `property` with `id: null`. Request: warranty `provider_name` (1 to 200), optional `start_date`, `end_date` (`YYYY-MM-DD`; an end before the start is refused); maintenance `performed_on` (required date) and `description` (1 to 4000; line feeds allowed, every other control character refused) | `RecordWarrantyRequest`, `RecordMaintenanceRequest` in the contract; `domains/home-intelligence/src/domain/value-objects/records.ts` |
| F3 | The server counts text length in UTF-16 code units (`value.length`), refuses blank text, lone surrogates and control characters (`isPlainText`, `isMaintenanceDescription`), and checks calendar validity (`isCalendarDate`, from year 0001) | `identifiers.ts`, `records.ts` |
| F4 | Reads: one page of 50, newest first, superseded entries included with `status` `SUPERSEDED` and `superseded_by_*_id`; `next_after` for the next page; `source_type` is only `USER_PROVIDED`; no actor field. An archived property's records are read, writes answer 409 `HOME_PROPERTY_ARCHIVED` | FIX-HOME-009 plan D-4, D-13; contract |
| F5 | Write refusals: 404 `HOME_PROPERTY_NOT_FOUND`, `HOME_RECORD_NOT_FOUND`, `HOME_SUBJECT_NOT_FOUND`; 409 `HOME_RECORD_SUPERSEDED`, `HOME_PROPERTY_ARCHIVED`; 400 `HOME_REQUEST_INVALID`; 403 `AUTH_FORBIDDEN` for a staff grant (D-21) | contract `x-fixora-error-codes`; `apps/api/src/routes/home.ts` `householdRecordProperty` |
| F6 | `classifyFailure` maps both 409 codes to `conflict` and every `*_NOT_FOUND` to `not_found`; `submitCommand` refetches once on `conflict`; the intent book keeps one intent per step and payload until a success | `packages/api-client/src/failure.ts`; `apps/homeowner/src/lib/commands.ts`; `lib/onboarding-property/intent-book.ts` |
| F7 | The FIX-HO-003 AC-10 scan reads the raw source of `lib/property-dashboard`, `components/property`, `app/property` and refuses `warranty`, `coverage`, `document`, `manual`, `photo` anywhere | `apps/homeowner/src/lib/property-dashboard/source-scan.test.ts` |
| F8 | Interim and release wording precedents: founder round 16 (label "INTERIM — pending counsel review", test environments only, a release composition refuses interim wording); server side `interimAgreementVersion(APP_ENV)` is `null` in production (`apps/api/src/composition/supply.ts`); homeowner screens mark placeholder wording on the screen ("Placeholder text, not for release.", FIX-HO-011, FIX-HO-012, `lib/privacy/copy.ts`) and gate release by process; FIX-HO-014's plan F11 reads the same. The homeowner app knows its environment (`settings.appEnv`: `development`, `staging`, `production`) | `founder-round-16.md`; `apps/homeowner/src/lib/settings.ts` |
| F9 | The equipment item page is `/property/equipment/[equipmentId]?property=`, rendered by `EquipmentItemScreen` in `components/property/property-screens.tsx`, which loads the item and the property's time zone | `property-screens.tsx` |
| F10 | No `/maintenance` page exists. Every page must be classified in `lib/pwa/critical.ts` (`critical.test.ts` walks `src/app`) | `lib/pwa/critical.ts` |
| F11 | The app has no DOM test library; FIX-HO-017 tests pure functions, static markup (`renderToStaticMarkup`), source scans and browser specs (an unmocked journey and a mocked states spec whose 2xx bodies the control server holds to the contract) | `lib/preferences/*`, `tests/e2e/src/specs/ho-017-*` |
| F12 | The E2E composition decides every request with the real Customer & Identity Authorizer, so owner and member writes are allowed through the household grant and a platform admin's are refused 403 | `apps/api/src/test-support/e2e-authorizer.ts` |
| F13 | The Homeowner App Specification section 5 lists `/maintenance` as "Due/upcoming maintenance" and `/property/equipment` as including warranties | `docs/03-apps/homeowner-app-specification.md` |

### 1.2 Decisions the requirement depends on

- **OD-W7-04 (A):** show provider and dates as entered; never state or imply coverage, expiry, claimability or insurance.
- **OD-W7-05 (OPEN):** no schedule, due state or reminder; recorded maintenance only; honest empty state.
- **OD-W7-10 (OPEN):** no reminder of any kind.
- **OD-W7-13 (A, counsel open):** interim wording labelled and shown in test environments only; the release refuses it (D-2).
- **G-HOME-009-1:** only homeowner entries exist, so "from completed work" (Primary Flow 1) has nothing to show; the page shows homeowner entries only and says nothing about completed work. FIX-HO-015 shows service history.

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives rejected, and why |
| --- | --- | --- | --- |
| D-1 | **Split** | **Not split.** `/maintenance` (maintenance records and warranty entries of one home, add and correct both), and the equipment item page's warranty section (that item's entries, add and correct). One pull request | A part per section: both are small views over one shared module |
| D-2 | **Release refusal (OD-W7-13, F8)** | Every warranty and maintenance word is interim. `recordScreensShown(appEnv)` (`lib/records/release.ts`) is `false` for `production`: there `/maintenance` shows one neutral sentence ("This page is not available yet.") and sends no request, the equipment page shows no warranty section and sends no record read, and the header and dashboard links are not rendered. In every other environment each record screen carries the label **"INTERIM — pending counsel review"**. This is the client form of `interimAgreementVersion` (null in production) and of the on-screen marker of FIX-HO-012. Counsel's wording arrives as a change of `lib/records/words.ts` and of this gate | A marker alone, gated by process (FIX-HO-012): FD-13 statement 4 and founder round 16 say the release *refuses* interim wording, and the app knows its environment; refusing the settings parse in production: would take the whole app down |
| D-3 | **Approved wording list and the scan (replaces FIX-HO-003 AC-10, never removed)** | `lib/records/words.ts` is the approved (interim) wording list: every sentence the record screens show. The FIX-HO-003 scan is replaced by `wording-scan.test-support.ts`, used by the property scan and the records scan: each scanned module is parsed with the TypeScript compiler and its shown text is collected (string literals except module specifiers and the operation id of `api.call`, template parts, JSX text, and the `aria-label`, `title`, `placeholder`, `alt` attributes). (a) **Forbidden everywhere, the list included:** `cover` (covered, coverage), `claim`, `insur`, `expir`, `due`, `overdue`, `remind`, `schedul`, `eligib`, `guarant`, `document`, `manual`, `photo`. (b) **`warrant` only in the approved list:** any other module whose shown text holds it fails. (c) **Not the caller's own:** "you entered", "provided by you", "your entry", "your own" nowhere in the record modules. The roots: `lib/property-dashboard`, `components/property`, `app/property` (the FIX-HO-003 roots), and `lib/records`, `components/records`, `app/maintenance` | Keep the raw-text scan with an exemption for one file: comments and identifiers (`listWarranties`) would need ad hoc exemptions; a list of allowed sentences matched against raw text: brittle |
| D-4 | **Provenance (FIX-HOME-009 H-1, D-4)** | The label is **"Entered by your household"** from `source_type` `USER_PROVIDED`, with "Reported, not confirmed by Fixora" from `status` `REPORTED`; `SUPERSEDED` reads "Corrected by a later entry". A source the table does not know reads "Other source" (fail closed, the FIX-HO-003 rule). The requirement's "you entered this" is **corrected** (section 7, C-1) | "You entered this": untrue for another member's entry; the read names no actor |
| D-5 | **Dates as entered (FD-13 statement 2)** | `start_date`, `end_date`, `performed_on` are shown as the server returns them (`YYYY-MM-DD`), labelled "Start date, as entered", "End date, as entered", "Date done, as entered"; a missing date reads "Not entered". No date is parsed or formatted, and the only comparison of two dates is end-before-start in the form, which the server also refuses (review m-5); no state can be derived from a date (a unit test renders a past and a future end date and finds the same markup apart from the date). `recorded_at` (an instant) is shown with `formatInstant` in the property's time zone, labelled "Recorded" | Formatting the dates: a calendar date parsed as an instant shifts by a day in some zones; anything relative ("ends in 3 months") is a computed state |
| D-6 | **Reads** | `lib/records/load.ts` is the only caller of the two list reads. The center loads the twin (subject names and the time zone) and the first `pages` pages of both lists; the equipment page loads the first `pages` pages of the warranty list (it already holds the item and the zone). "Show older entries" appears while `next_after` is not null and raises `pages` by one, which is a new load key, so every shown page is read afresh. `lib/records/read.ts` checks each entry against the contract (ids, closed values, date shape, text through `serverHeldText` with the server bounds; review m-6: `serverHeldText` strips control and format characters other than a line feed, a tab and the two joiners before display, so "shown as returned" is not literal for those characters); one entry it cannot read makes the list `unreadable`, said so, never partly shown. Server data is component state only (`useRevalidatingLoad`, FIX-HO-003 D6): refetched on return, `online` and retry, dropped on 403, 404 and sign-out | Fetch every page at once: unbounded; append pages in state: a revalidation would mix a fresh first page with an old second one |
| D-7 | **Current entry and earlier versions (FIX-HOME-009 D-5)** | `read.ts` groups entries into chains through `supersedes_*_id`: the head is the entry with no loaded successor (normally `REPORTED`); its loaded predecessors are its earlier versions, newest first. Each head with earlier versions offers "Show earlier versions" (a local toggle, nothing fetched), which lists them with "Corrected by a later entry". A predecessor on a page not yet loaded appears after "Show older entries" (older entries are on later pages) | Hide superseded entries: invariant 3 (supersedes, never erases) would be invisible; show them flat: two entries about one thing read as two facts |
| D-8 | **Subjects** | Center forms offer "This home" and each system and equipment item of the twin (names by `attributeLabel`); each entry names its subject the same way, or "An item not listed for this home" for an id the twin does not hold. The equipment page fixes the subject to its item and lists only entries whose subject is that item | A free subject id: the server checks it anyway; the twin is already the source of names |
| D-9 | **Local validation against the server-stated limits (F2, F3)** | `lib/records/form.ts`: provider name 1 to 200 UTF-16 units, not blank, single line, no control character, well formed; description 1 to 4000, not blank, line feeds allowed, no other control character (the browser's textarea value already normalises line breaks to line feeds), well formed; dates `YYYY-MM-DD` that exist, from year 0001, start and end optional, an end before a start refused as the contract states. A refused field is named with its message, `aria-invalid` and `aria-describedby`; nothing is sent. Text is never trimmed or altered | Trimming or stripping characters: the entry is stored as typed |
| D-10 | **Confirm in place (FIX-HO-012 D-12)** | "Review and confirm" opens a confirm state in place that names the action and the values ("You are about to record this entry" / "You are about to correct this entry", with each value). Nothing is sent before "Confirm"; "Go back" returns to the form with the values kept and nothing sent. The confirm state holds only while the server's latest read still offers what it names: a correction's target must still be a current (head, `REPORTED`) entry; a chosen system or equipment subject must still be listed. A re-read that breaks it closes the confirm state and the page says "The entry on this page changed before you confirmed, so nothing was sent." (derived at render, so no send can name a record the page no longer shows) | A modal dialog: no dialog precedent in this app; no confirm: a correction cannot be withdrawn (G-HOME-009-3) |
| D-11 | **One send, one key** | `lib/records/actions.ts` `sendOnce` over one in-flight guard per screen (`createInFlight`, the FIX-HO-017 guard): a second tap while a send of that form is in flight does nothing. The intent is taken from the command book at the confirm: step `warranty:new:<propertyId>`, `warranty:correct:<warrantyId>`, `maintenance:new:<propertyId>`, `maintenance:correct:<recordId>`, payload the JSON of the body; reused only for a retry of the same confirmed body after a failure, dropped on success, so a later identical entry gets a new key. Review NIT: after a definitive refusal (a 4xx) the same key may be sent again for the same body; the server stores only successes under a key (`runIdempotent` in `platform/idempotency/src/http.ts` releases the claim when the handler throws and refuses to store a status outside 200 to 299), so the retry is processed afresh, never replayed as the refusal. Read in code, not proved by a test of this lane | A key per tap: a lost answer retried by tapping again would record twice |
| D-12 | **Outcomes from the server only** | `lib/records/send.ts` is the only caller of the four writes and turns the answer into a result: 201 with a readable record: "Fixora recorded the entry." / "Fixora recorded the correction."; 201 unreadable: "Fixora answered in a form this app could not read. The page now shows what Fixora holds."; 409 `HOME_RECORD_SUPERSEDED` or a reused key: "This entry was already corrected. Nothing was recorded from your correction. The page now shows what Fixora holds."; 409 `HOME_PROPERTY_ARCHIVED`: "This home is archived in Fixora, so entries cannot be added or corrected. Nothing was recorded."; 404 `HOME_RECORD_NOT_FOUND` or `HOME_SUBJECT_NOT_FOUND`: "Fixora could not find what this entry is about. Nothing was recorded. The page now shows what Fixora holds."; 404 `HOME_PROPERTY_NOT_FOUND`: the page's not-found state (data dropped, D-6); 403: "Your account cannot add or correct entries for this home. Nothing was recorded." (the staff case, D-21 of FIX-HOME-009; no reason given); 400: "Fixora did not accept this entry. Nothing was recorded. Check what you entered."; any other failure: the shared state wording with the support reference and the form kept for a retry. Every answer except a retryable failure is followed by a re-read. Nothing is shown as recorded before the 201 | An optimistic entry; restating the server's rule (for example "archived homes cannot be changed" before trying): the client holds no rule (D-13) |
| D-13 | **No client rule** | Add and correct are offered to every reader of the page, on an archived home too; whether a write is accepted (staff, archived, superseded) is the server's answer, shown. No status of the twin hides a control | Hide the forms on an archived home: a client copy of a server rule |
| D-14 | **Accessibility (FIX-HO-017 D-25)** | Focus moves to the confirm heading when it opens, back to the control that opened it after "Go back", and to the outcome after a result (a focusable notice with `tabIndex={-1}`); outcomes are in a polite live region (`role="status"`); every input has a visible label; field errors are linked. Axe in both browser specs | A toast: disappears, not reachable |
| D-15 | **Device storage and offline** | Nothing is stored or cached (D-6; OD-W7-20 placeholder B); a source scan refuses storage APIs in the record modules. Offline: a send fails with the shared offline state and the form kept; nothing is queued | An offline queue: no decision allows one |
| D-16 | **PWA classification (FIX-HO-018 D6; the lead's brief)** | `/maintenance` is **non-critical**: "typed entries are sent from an in-place confirm; an update reload happens only when the person asks". The equipment item page's reason changes from "read only" to the same. Hand-off H-2 notes the trade-off | Critical: the brief classifies it non-critical; an update is applied only when the person taps it on a non-critical page |
| D-17 | **Navigation** | Additive: a "Maintenance" header entry (signed in, not in production), a "Maintenance and warranty records" link on the property dashboard and on the equipment page (not in production), `ROUTES.maintenance` and `ROUTES.maintenanceFor(id)`. `/maintenance` without `?property=` lists the homes (`chooseView`, the FIX-HO-003 picker) | A new top-level section: the specification places Maintenance under Property |
| D-18 | **No due or reminder (OD-W7-05, OD-W7-10)** | The maintenance view lists recorded maintenance only: "No maintenance is recorded for this home yet." when empty. No interval, next date, due flag or reminder is computed, shown or offered (scan (a) refuses the words) | A "next service" suggestion: OD-W7-05 option C, not decided |

## 3. Acceptance criteria and rules mapped to tests

| Criterion / rule | Test |
| --- | --- |
| AC-1: no coverage, claim or insurance statement anywhere (scan against the approved list) | `lib/records/source-scan.test.ts` and the replaced `lib/property-dashboard/source-scan.test.ts` (D-3 rules a, b, c); `lib/records/words.test.ts` (every approved string passes rule a); browser specs assert the page text holds none of the words |
| AC-2: every record shows its source; homeowner entries read as reported | `lib/records/read.test.ts` (labels from `source_type` and `status`; unknown source "Other source"); `components/records/records-view.test.tsx` (each rendered entry carries the label); live spec (an entry by the owner and one by a member both read "Entered by your household") |
| AC-3: with FD-13 unanswered no warranty section is shown | Read as the release refusal (D-2): `lib/records/release.test.ts`; `records-view.test.tsx` (production renders no warranty section and the neutral sentence; other environments render the interim label) |
| Server authority: outcome from the answer only | `lib/records/send.test.ts` (each status and code to its result); states spec (201, 409 superseded, 409 archived, 404 subject, 403, lost send) |
| Confirm step, nothing sent before Confirm | `lib/records/confirm.test.ts`; live spec counts POSTs (none after Review, none after Go back, one after Confirm) |
| Double-submit guard | `lib/records/actions.test.ts`; live spec (double click on Confirm sends one POST) |
| Stale confirm closes | `confirm.test.ts`; states spec (a re-read shows the target superseded: confirm closes, nothing sent) |
| One key per confirmed action | `actions.test.ts` (retry reuses, new confirm after success does not); states spec (an aborted send retried with the same key) |
| Local validation against the server limits | `lib/records/form.test.ts` (200 and 4000 at and over the bound, control characters, line feeds, blank, lone surrogate, dates, end before start); states spec (an over-long name sends nothing) |
| Corrections supersede; earlier versions visible | `read.test.ts` (chains); live spec (a member corrects the owner's entry; the head is the correction, the earlier version is listed) |
| Archived home and staff refused, shown | live spec (archived: 409 shown, list unchanged; platform admin: 403 shown, nothing written) |
| No due state or reminder | scan rule (a); `records-view.test.tsx` empty state |
| Nothing stored | `source-scan.test.ts` (no storage API in record modules) |
| PWA classification | `lib/pwa/critical.test.ts` (existing walk over `src/app`) |

## 4. Open decisions and gaps

- OD-W7-05, OD-W7-10 (open): placeholders in force (D-18).
- OD-W7-13 (counsel): interim wording, release refusal (D-2).
- G-HOME-009-1: no completed-job maintenance exists; nothing about completed work is shown.
- G-HOME-009-2: no installed-part warranty subject.
- G-HOME-009-3: no withdrawal; a correction is the only change.
- No new register entry is needed: every gap found is already registered.

## 5. Out of scope

Warranty or maintenance messages (Wave 9); documents and manuals (FD-14 F-4); schedules (OD-W7-05 C); service history (FIX-HO-015); any server change.

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Counsel's wording replaces `lib/records/words.ts` and lifts `recordScreensShown` for production in the same change; the scan's forbidden list is loosened only by that change | lead, with counsel (OD-W7-13) |
| H-2 | `/maintenance` and the equipment page are non-critical though they hold typed text (D-16): an update offer is shown there and applied only when the person taps it. **Lead ruling 2026-11-28: they stay non-critical.** Reviewer's caveat, recorded: a person who taps the update offer in the middle of a form loses what they typed | lead |

## 7. Contradictions with higher-authority sources

- **C-1.** The requirement (Primary Flow 2) and FD-13's consequences say the label is "you entered this". FIX-HOME-009 D-4 and H-1 (review m-1) say "entered by your household": the read names no member, so "you" is untrue for another member's entry. The server's wording and the lead's brief stand; the requirement's words are corrected here, not on the requirement body.
- **C-2.** The Homeowner App Specification section 5 calls `/maintenance` "Due/upcoming maintenance". OD-W7-05 (open, placeholder: no due state) is higher; the page lists recorded maintenance only.
- **C-3.** Primary Flow 1 names maintenance "from completed work". G-HOME-009-1: no such data exists; only homeowner entries are shown.

## 8. Completion record

Built on `req/FIX-HO-016-maintenance-warranty-center` from `8350113b`, not pushed. **Not split.** No server, contract, event, migration, manifest or configuration change.

### 8.1 What changed

- **New, `apps/homeowner/src/lib/records/`:** `words.ts` (the approved interim wording list), `release.ts` (the production refusal), `form.ts` (local validation and bodies), `read.ts` (allowlists, labels, chains), `load.ts` (the only list reads), `send.ts` (the only writes, result mapping), `notice.ts`, `confirm.ts`, `actions.ts` (`sendOnce`), `focus.ts`, `wording-scan.test-support.ts` (the approved-list scan), fixtures and tests.
- **New, `apps/homeowner/src/components/records/`:** `records-view.tsx` (presentational), `records-screen.tsx` (`MaintenancePage`, `EquipmentWarranties`, `RecordsLink`), `records-view.test.tsx`; page `src/app/maintenance/page.tsx`.
- **Shared files, additive:** `lib/routes.ts` (`maintenance`, `maintenanceFor`), `lib/pwa/critical.ts` (`/maintenance` non-critical; the equipment item's reason), `components/app-shell.tsx` (the "Maintenance" entry, not in production), `components/property/property-screens.tsx` (the dashboard link and the equipment page's warranty section), `app/globals.css` (`.record-text`), `lib/routes.test.ts`, `README.md`.
- **Replaced, never removed:** `lib/property-dashboard/source-scan.test.ts` AC-10 now runs the approved-list scan over the FIX-HO-003 roots (D-3).
- **Browser specs:** `tests/e2e/src/specs/ho-016-records-live.spec.ts` (3, unmocked, chromium project) and `ho-016-records-states.spec.ts` (5, stubbed, every 2xx held to the contract).

### 8.2 Deviations from the plan

- D-3: an id-like literal (lowercase, no space, for example the client state `session_expired` or a test id) is not read by any rule; rule (a) first matched `session_expired` (`expir`) and a `schedule` key in the FIX-HO-003 modules. A single lowercase shown word is the accepted blind spot of the scan. Rule (c) found "Check what you entered." in the list itself, reworded.
- `/maintenance` in production shows the heading "Maintenance" and "This page is not available yet." (an `h1` is needed for the page).

### 8.3 Break-by-hand (each committed first, broken, the named suite run, restored with `git checkout`)

| Break | Suite | Result |
| --- | --- | --- |
| B1a "covered" added to an approved sentence | `words.test.ts`, `source-scan.test.ts` (records) | 2 failed |
| B1b "warranty" written in `records-screen.tsx` outside the list | `source-scan.test.ts` (records) | failed (rule b) |
| B1c "coverage" on the property dashboard | `property-dashboard/source-scan.test.ts` (the replaced AC-10) | failed |
| B2a the archived answer worded as recorded | `records-view.test.tsx` | failed |
| B2b 409 `HOME_RECORD_SUPERSEDED` (stale) mapped to a 201-like result | `send.test.ts` | failed |
| B3 the source label "You entered this" | `read.test.ts`, `records-view.test.tsx`, `source-scan.test.ts` | 3 failed |
| B4 the double-submit guard removed | `actions.test.ts` | failed. In the browser (`ho-016-records-live` AC-2, double click on Confirm) the journey still **passed**: the Confirm control is disabled while its send is in flight, a second layer; not a gap |
| B5 the confirm step skipped (Review sends at once; app rebuilt) | `ho-016-records-live` AC-2 | failed |
| B6 the release refusal lifted for production | `release.test.ts`, `records-view.test.tsx` | 2 failed |

### 8.4 Validation

See the lane report for the commands and counts. No integration suite was run: the change touches no package that has one (`apps/homeowner` and `tests/e2e` declare no `test:integration`), and under the lead's rule of 2026-11-28 CI on the pull request is the full integration gate.

## 9. Review fix round (2026-11-28; independent STANDARD review of draft PR #490: approved with changes)

| Finding | Change |
| --- | --- |
| M-1 (MAJOR) | `components/records/records-page.test.tsx`: `MaintenancePage` rendered signed in with `appEnv` `production` shows "This page is not available yet.", no interim label, no heading of the center, no loading state, and its API stub (which throws) is never called; development and staging render the center under the interim label. `AppShell`: no Maintenance link in production, one in development and staging. `CenterHome` now decides the gate before `useSearchParams` (`CenterShown`) |
| M-2 (MAJOR) | `wording-scan.test-support.ts`: only a plain string literal outside JSX may be exempt; JSX text, a shown attribute (title, aria-label, aria-description, alt, placeholder, label and the like) and every literal inside a JSX expression container are read. Rule (a) exempts only the named keys `session_expired` and `schedule` (`ALLOWED_KEYS`), and reads `_` and `-` as spaces. Record-kind comparisons moved out of the markup (`isWarranty`). New raw-token scan over the identifiers of the FIX-HO-003 roots for `coverage`, `warrantyExp`, `expir` (`identifierViolations`), allowing `expiredLoad` and `isExpiredAnswer` by name. `wording-scan.test.ts` proves the scanner on fixture modules (the reviewer's three examples and more) |
| m-1 | Go back moves focus to the form's Review button (`reviewId`); asserted in the live spec |
| m-2 | Review with a refused field moves focus to the first refused field (`firstInvalidField`, linked message through `aria-describedby`); unit test and live spec (focus and accessible description) |
| m-3 | Lead ruling, the no-text option: a list states it is empty only when the server says there is no next page (`statesEmpty`); a filtered list with no match yet but more pages shows only "Show older entries". No new wording |
| m-4 | The confirm heading is an `h3` |
| m-5, m-6 | D-5 and D-6 notes |
| NIT | D-11 note (the server stores no refusal under a key) |
| H-2 | Lead ruling: non-critical; the caveat recorded |

### 9.1 Break-by-hand (this round; committed first, broken, the named suite run, restored with `git checkout`)

| Break | Suite | Result |
| --- | --- | --- |
| R1 `CenterHome` production gate disabled | `records-page.test.tsx` | failed |
| R2 app-shell Maintenance link gate disabled | `records-page.test.tsx` | failed |
| R3 `<dt>coverage</dt>` in `records-view.tsx` | `records/source-scan.test.ts` | failed |
| R4 `<dd>expired</dd>` in `records-view.tsx` | `records/source-scan.test.ts` | failed |
| R5 `title={x ? "overdue" : "ok"}` in `records-view.tsx` | `records/source-scan.test.ts` | failed |
| R6 a `coverageState` identifier in `property-views.tsx` | `property-dashboard/source-scan.test.ts` | failed |
| R7 Go back focus target pointed at the opener | `focus.test.ts` | failed |
| R8 no refused field named for focus | `form.test.ts` | failed |
| R9 empty stated although the server has more pages | `read.test.ts` | failed |

## Dated note (2027-01-01): an entry without an answer

After an entry or a correction whose answer was lost the entries are read again, so that it is seen if it was recorded. When that read gets no answer, the server is down or the answer cannot be read, what was typed stays; the entries stay shown, except after an answer that cannot be read. When it is refused (also for too many requests), the entries and the form are hidden until "Try again", as on every homeowner screen, and the form comes back with what was typed. In each case the same entry confirmed again is the same request. When that read shows that the entry being corrected has been corrected, the form closes and the page says that what was sent may have been recorded; that nothing was sent is never said while a send of that form has no answer. When the form of a correction closes and no send of it is without an answer, the page says: "The entry on this page was changed, so this form was closed. Nothing was recorded from it." That holds also after a correction that was sent and refused.
