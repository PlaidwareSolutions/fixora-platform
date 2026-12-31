# FIX-CON-010 - Phase 1 Plan and Implementation Record (contractor: payout report)

**Requirement:** `docs/requirements/wave-6/FIX-CON-010.md` (Wave 6, sequence 14 of 15, P1; owner platform; app `apps/contractor`, Commerce through the API).
**Review tier:** **STANDARD** for the screen (presentation); the server half is a new authorized Commerce query that answers **amounts**, a new organization-typed permission (migration) and a new route, so the reviewer is asked to give it a **HIGH** look (authorization: another company's payouts, or amounts to a member without the right, must never be returned).
**Branch / worktree:** `local/con010`, `/home/claude/wt-con010`, from the lane branch `claude/project-thread-rd8831` at `123f6e36` (FIX-TECH-013, PR #593, in the merge queue). Committed locally, not pushed (the lead pushes). Migration, provisional (renumbered by the queue if another lane merges first, operating model 13.6): **`0129_identity-contractor-payout-report-permission.sql`** (owner `customer-identity`).
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option, **lead-adopted**; the lead may overturn any in review. No founder, legal or commercial value is set. The owner's decisions of 2026-12-01 on the provider (OD-W6-17) and the platform fee (OD-W6-05) are neither composed nor activated, and nothing here depends on them.
**Binding:** OD-W6-20 option A (lead-adopted 2026-11-23: contractor administrators see own-organization payout amounts and statuses, exportable as CSV); FD-11 and OD-W6-02 option B (the payee is the contractor company); G-COM-002-6 (no payout is created yet); Contractor App Specification sections 4, 5 (`/contractor/payouts`), 7 (journey 5: "Commerce remains financial truth"), 8 (Payouts: Commerce, read/report status), 10, 11 (no offline payout action), 12, 15 (`payout_report_viewed/exported`), 17 ("Financial reports require appropriate role", "Download/export actions should be logged where appropriate"), 23 (no direct payout manipulation); API and Contract Specification section 16 (`GET /api/v1/contractors/{id}/payouts`); Client Experience Standard sections 10 (payment state is never blindly cached), 14, 20, 25; ADR-0011 (S2, S6, T2), ADR-0012 (R9, R10, R11, R16, R17), ADR-0013, ADR-0014; FIX-CON-001 (shell, role derivation, navigation table), FIX-CON-003 (`offersSection`), FIX-CON-009 (the organization-typed administrator-only report: D-4, D-5, P2-D1 to P2-D8); FIX-TECH-013 (the closest precedent: query, route, permission migration, stale display, E2E Commerce composition).

## 0. Deviation from the stated precondition (lead scope decision, recorded)

The requirement's dependencies include FIX-COM-002, FIX-COM-004 and FIX-COM-005, which are **IN PROGRESS** (they wait on OD-W6-17, OD-W6-05 and OD-COM-003-03 being composed or activated). **Lead decision, under the owner's standing rule (the same decision as for FIX-COM-005 and FIX-TECH-013):** FIX-CON-010 is built now on the scope that exists.

- **No payout is created in any environment yet (G-COM-002-6).** The screen therefore shows "No payout recorded yet" in every environment; that is the true server answer, not a client placeholder.
- The read and the screen are proved against payouts **seeded through Commerce's repositories in tests** (the FIX-COM-002 Part 3 and FIX-TECH-013 precedent), in every payout state.
- **FIX-CON-010 is not marked DONE** by this branch: it stays **IN PROGRESS** until every dependency is DONE, and is then closed by the pull request that confirms the read against a created payout.

## 1. Check before building (facts read at `123f6e36`)

| Item | Fact |
| --- | --- |
| A contractor payout read | None. Commerce section 8 lists `GetPayout` (built as the staff view, `getPayoutAsStaff`) and `GetTechnicianEarnings` (status only, FIX-TECH-013); nothing answers a payee company its payouts |
| Route | API specification section 16 names `GET /api/v1/contractors/{id}/payouts`; not in `contracts/api/openapi.yaml` |
| Payee | `commerce.payouts.payee_organization_id` is the contractor company (FD-11); index `payouts_payee_state_idx (payee_organization_id, state)` exists |
| Amounts on a payout | `amount_minor` (what is paid out), `payee_share_minor`, `processing_fee_minor` (`amount = share - processing fee`, D-29), `currency` (USD only, `payouts_currency_supported`) |
| Roles in a contractor company | Two partner roles only: `contractor_admin` and `technician` (migration 0030; founder round 8: more than one administrator is allowed). No owner, office-manager or finance role exists. Every company report and administration key (`contractor.job-report.read`, `organization-member.list`, `credential.read`) is held by `contractor_admin` only |
| Client patterns | `NAV` and `offersSection` (one table for menu and screen), `useOrganization`, `StateView`, `reporting.ts` funnel names, source scan; the technician app's `lib/earnings.ts` (`earningsDisplay`, `watchConnectivity`) for stale display and reconnect |
| E2E | `apps/api/src/test-support/e2e-server.ts` composes Commerce since FIX-TECH-013; a `con-0NN-*.spec.ts` file runs in the `chromium` project unless it is a `con-009-*-live` file, so `scripts/ci-suites.mjs` needs no change |

No ADR: no technology, deployable, vendor or boundary change; the read is Commerce reading its own tables.

## 2. Decisions

| ID | Decision | Adopted (**lead-adopted**) | Options rejected |
| --- | --- | --- | --- |
| D-1 | **Scope** | Section 0. Built: the Commerce query `GetContractorPayouts`, its repository read, one permission, the route, the OpenAPI entry and generated client, the `/payouts` screen with CSV export and its navigation row. Nothing that moves money; no payout action of any kind | Waiting for payout creation (the read can be proved now against seeded payouts) |
| D-2 | **Who sees amounts (the role rule)** | **Only a holder of the new key `contractor.payout-report.read`, held by `contractor_admin` only.** The answer is all or nothing: a caller who may read it sees the company's payout amounts and statuses; anyone else (a technician of the company, another company's members, a homeowner, staff) is refused with the one `AUTH_FORBIDDEN` and sees neither. The specifications name "appropriate role" (section 17) and "contractor administrators" (requirement actor; OD-W6-20 A) and no finance role exists, so the narrowest reading that fails closed is the administrator only. A technician's own view is `/earnings` (FIX-TECH-013, status only). Registered as **G-CON-010-1** (whether a finance or office role should read the report, and whether a member without it should see statuses, is a product decision not made here) | Every member of the company (a technician would see the company's money: wider than OD-W6-20 A); a second, status-only key for technicians at company level (would show colleagues' jobs; no decision asks for it); a new finance role (a role is an ADR-0012 and product change); a role check inside the query (a second authorization mechanism beside the Authorizer, FIX-CON-009 D-5 (b)) |
| D-3 | **Route** | **`GET /api/v1/contractors/{contractorId}/payouts`**, `listContractorPayouts`, as API specification section 16 names it (no amendment needed). The organization is the path's company, confirmed to exist through Supply before the permission is decided (ADR-0012 R9; the FIX-CON-009 and FIX-TECH-013 `contractorExists` shape), so an unknown company and another company both answer 403. Ordinary partner session rules; no recent sign-in (a read; the job report's precedent) | A query parameter for the company; `/contractor/payouts` with the company resolved from the caller (a person in two companies would see one silently) |
| D-4 | **Permission** | New key **`contractor.payout-report.read`**, organization-typed, held by `contractor_admin` only, in **`0129_identity-contractor-payout-report-permission.sql`** (owner `customer-identity`, R11; the `0070` and `0124` shape). Declared by Commerce (`CONTRACTOR_PAYOUT_REPORT_READ`). No staff role holds it (staff read one payout through `getPayoutAsStaff`) | Reusing `contractor.job-report.read` (Supply's key, another meaning; a Commerce route authorizing another domain's key, R16) |
| D-5 | **`GetContractorPayouts` (Commerce)** | `queries.getContractorPayouts(contractorId)`. One transaction on the request pool; repository read **`listPayoutsOfPayee(tx, payeeOrganizationId, limit)`**: payouts joined to their payment, **`payee_organization_id` = the path's company**, newest recorded first (`created_at DESC, id DESC`), at most `limit`, selecting only the payout id, the payment's work order id, the state, `state_changed_at`, `created_at`, `amount_minor` and `currency`. The query asks for **101** and answers 100 with `has_more`. No other domain is read | A port to confirm the caller's membership (the Authorizer already decided it in the path's company); paging with a cursor (no reconciliation period or page size is decided; the bound is an engineering one, said on screen) |
| D-6 | **Answer** | `{ contractor_id, as_of, has_more, payouts: [{ payout_id, work_order_id, status, status_changed_at, recorded_at, amount: { amount_minor, currency } }] }`; `amount` is what is paid out to the company. **No payee share, processing fee, platform fee, payment id, capture id, provider, provider or payee reference, reason or version.** `additionalProperties: false` at every level | The share and processing-fee breakdown (OD-W6-20 A says "payout amounts"; the breakdown follows OD-W6-05 and the provider's fee, neither activated: the narrow reading; added later by a contract change if the lead wants it); the provider's payout reference (no command records one, G-COM-002-7) |
| D-7 | **CSV export** | **Client-side from the read**: the file holds exactly the rows the screen shows from the current answer, nothing the server did not send. Columns: `Payout reference`, `Work order reference`, `Status`, `Status code`, `Amount`, `Currency`, `Status changed (UTC)`, `Recorded (UTC)`, and a first row `Report as of (UTC)`. (Since 2026-12-30 a column `Kind` comes first and the other lists are in the file: 6.1.1.) Amount is the exact decimal text of `@fixora/money` (`125.50`), never a float. **Injection guard:** a cell whose first character is `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`; every cell is quoted (RFC 4180, inner quotes doubled); lines end CRLF. The file is a `Blob` handed to the browser through an object URL, revoked at once; nothing stored. **Export is offered only for a current answer** (D-9): never from a list marked not current | A server CSV route (a second authorized surface and contract for the same data, a content type the API pipeline does not serve; nothing the client file cannot hold); exporting a stale list (a stale financial file looks authoritative) |
| D-8 | **Screen `/payouts`** | `NAV` row "Payouts" for `contractor_admin` only; gate `offersSection(role, ROUTES.payouts)` so a technician sees the refusal without a request (FIX-CON-009 P2-D1). Heading "Payouts", a scope sentence (paid to your company, as Fixora records them), "as of" time, a table of the rows (recorded, work order reference, status in words, amount, status changed), "Export CSV" and "Check with Fixora again". Empty: "No payout recorded yet". `has_more`: "Showing the newest 100 payouts; older payouts are not listed here or in the export." **No payout action**: no control beyond those two buttons (source scan) **Amended 2026-12-26:** "Check with Fixora again" reads "Refresh"; the work order shows its first eight characters and opens to the whole reference in place. On a narrow screen each payout is a row of a list with every value under its label; nothing scrolls sideways | The illustrative `/contractor/payouts` path (no other contractor route has the prefix, FIX-CON-009 P2-D1); totals or sums (a derived figure the server did not answer) |
| D-9 | **Stale display and re-reading** | The technician precedent (FIX-TECH-013 D-11; Client Experience Standard section 20): read on open; re-read on reconnect (`online`, a read only); by hand. No polling. The last good answer is kept in component memory only: when a later read fails or the device is offline it stays on screen **marked "Not current"** with its `as_of`, and **export is withdrawn**; a refusal (403, session expired, restricted) drops the list. A read that succeeds replaces it | Dropping the list on a failed re-read (FIX-CON-009 P2-D7: counts; here the requirement's reporting surface benefits from seeing the last answer, marked); polling |
| D-10 | **Words** | `PAYOUT_STATUS_WORDS`, server state to words: `NOT_ELIGIBLE` "Not ready for payout yet"; `ELIGIBLE`, `HOLD` "Waiting for Fixora to release it"; `RELEASE_PENDING` "Being sent to your company"; `RELEASED` "Sent to your company"; `PAID` "Paid to your company"; `FAILED` "The payout did not go through. Contact Fixora support". The CSV carries the code beside the words. **Amended 2026-12-24 (section 6):** a state newer than the app reads "Status not known" with its code, on screen and in the CSV, and its row, amount and the rest of the report stay. **Amended 2026-12-26:** on screen the code is spelled out as words ("Status not known: On review"); the CSV keeps the code. An answer out of contract (a status that is no state code, an unsupported currency, another company's id) is unreadable: nothing of it is shown | Raw codes on screen |
| D-11 | **No device storage, no payout action** | Nothing of the answer is written to any storage; the source scan holds no storage API and no payout command operation in the app | Caching for offline viewing (payment state, section 10) |
| D-12 | **Analytics, audit, events** | Funnel names `payout_report_viewed` and `payout_report_exported` (names only, section 15). No server audit of the read (a read is not audited, as `GetPayment`), no event. Registered as **G-CON-010-2**: section 17's "export should be logged where appropriate" is met by the client report only; a server audit row for a financial report read is a decision for the lead | A server audit per read (no decision asks for it; it would be the only audited partner read) |
| D-13 | **Accessibility** | A table with a caption and column headers; a polite live region for the "as of" line and the not-current notice (text, not colour); 44 px buttons; axe in the browser specs | |
| D-14 | **Tests** | Section 3 | |

## 3. Acceptance mapped to tests

| Criterion | Test |
| --- | --- |
| The company's own payouts, every state, with amounts; none recorded is an empty list | `domains/commerce` `contractor-payouts.integration.test.ts` (payouts seeded through the repositories in every state, newest first, the bound and `has_more`) |
| Another company's payouts never listed; only the named fields | the same suite (a payout to another company is absent; exact keys at every level). `api.contract.test.ts` compares routes, not response fields (corrected 2026-12-24) |
| Who may read: the company's administrator only | `apps/api` `contractor-payouts.integration.test.ts` (real migrations, Authorizer, seeds: the administrator 200; a technician of the company, another company's administrator, an unknown company, a homeowner and staff 403); `commerce-matrix` row; `authorization-matrix` pin |
| Screen: words, amounts, empty, stale shown as stale with export withdrawn, no payout action | `apps/contractor` `lib/payouts.test.ts`, `components/payouts.test.tsx`, `source-scan.test.ts`, `org-context.test.ts`, `reporting.test.ts` |
| CSV: exactly the shown rows, injection guard, quoting | `lib/payouts.test.ts` (`payoutsCsv`, `csvCell`) |
| Browser | `con-010-payouts-states.spec.ts` (mocked, contract-checked: every state, empty, a failed re-read made stale and export withdrawn, refusal, export file content and quoting, 360 px, axe; the injection guard is covered by the unit test only) and `con-010-payouts.spec.ts` (unmocked: the administrator sees "No payout recorded yet", a technician-role member is refused) |

## 4. Register

| Id | Entry |
| --- | --- |
| G-CON-010-1 | New lead item: the payout report is read by `contractor_admin` only (D-2); a finance or office role, or a status-only view for other members, needs a product decision |
| G-CON-010-2 | New lead item: the export is reported by the client only; a server audit of the report read is not built (D-12) |
| OD-W6-20 | Note: contractor half built by FIX-CON-010 (amount paid out and status, CSV); share and fee breakdown not shown |
| G-COM-002-6 | Note: until a payout is created, `/payouts` shows "No payout recorded yet" |

## 5. Implementation record (2026-12-01, branch `local/con010`, not pushed)

**Status:** IN PROGRESS (section 0): built and tested against seeded payouts and mocked answers; DONE only when FIX-COM-002, 004 and 005 are DONE and a pull request confirms the read against a created payout.

**Confirmed against a created payout (2026-12-24).** `apps/api/src/payout-reads.integration.test.ts` asks this read over HTTP after every move of a payout the system itself created: none, `NOT_ELIGIBLE`, `HOLD`, `RELEASE_PENDING`, `RELEASED`, `PAID`. The homeowner creates and authorizes the payment over HTTP. Commerce's own commands, job and webhook recorder do the rest, on a second composition in the test. **What the test supplies itself:** the fee and release-rule values; the provider's answers and reports, scripted; the provider references of the company's payee account and of the homeowner's customer record; the visit and the technician's completion rows; the completion event, delivered directly to Commerce's consumer; and a risk check that always answers clear. No payout row is written by the test. The company's administrator sees the status and the amount paid out (the share less the card fee); another company sees nothing of it. The time of the change is the one Commerce recorded, and it moves on with every step. Broken by hand, each caught: the creation time shown as the time of the change; no company filter; the share shown as the amount; a fixed status. Not shown: `FAILED` on a created payout, real Stripe, Staging. **What still holds this requirement IN PROGRESS:** FIX-COM-002, FIX-COM-004 and FIX-COM-005. Its requirement file had no real acceptance criteria until 2026-12-24; they are now written there from section 3, adopted by the lead, and wait for the review of that change. **Open, not criteria:** G-CON-010-1 (who else in a company may read the report) and G-CON-010-2 (the export is logged by the client only).

**The report reads `listContractorPayoutsV2` (2026-12-29).** D-3 and D-6 stand, at `/payouts/v2`. An unfinished job (added by FIX-COM-005) is shown with the decision and the date, and without what the homeowner was charged or got back (OD-W6-20 option A). The page says that the list is not a payout, where the company finds its own payout, and how to ask Fixora support. Since 2026-12-30 the CSV holds these jobs too (6.1.1).

### 5.1 Built

| Area | What |
| --- | --- |
| Identity | `0129_identity-contractor-payout-report-permission.sql`: `contractor.payout-report.read` (organization), granted to `contractor_admin` only; pins updated |
| Commerce | `PayoutRepository.listPayoutsOfPayee` (payee filter in SQL; only the amount paid out selected), `queries.getContractorPayouts`, `CONTRACTOR_PAYOUT_REPORT_READ`, `PAYOUT_REPORT_LIMIT = 100`; spec amendment appended; 5 integration tests |
| API | `GET /api/v1/contractors/{contractorId}/payouts` (`listContractorPayouts`; the company confirmed through Supply, the `companyOfPath` of FIX-TECH-013); OpenAPI entry (`ContractorPayoutsResponse`, `additionalProperties: false`, amount `PositiveMoney`) and generated client; route pins, Commerce matrix row (16 routes), authorization matrix pin; 3 route unit tests, 3 integration tests. The path is the API specification's own, so no API specification amendment |
| Contractor app | `/payouts` (`PayoutsScreen`, `PayoutsFrame`, `PayoutsBody`), `lib/payouts.ts` (`readPayouts`, `amountText`, `PAYOUT_STATUS_WORDS`, `payoutsDisplay`, `csvCell`, `payoutsCsv`, `watchConnectivity`), `NAV` row, route, funnel names, README; source scan (no payout command, one Commerce read) |
| Browser | `con-010-payouts-states.spec.ts` (mocked, contract-checked) and `con-010-payouts.spec.ts` (unmocked); both in the `chromium` project, so `scripts/ci-suites.mjs` needs no change. `con-001` (navigation) and `con-012` (baseline: axe, overflow, 44 px targets, refused state) gain the new entry and screen |

### 5.2 Deltas from the plan

- Amounts are formatted by `lib/payouts.ts` `amountText` (text slicing of the integer, USD only) rather than `@fixora/money`: adding the workspace dependency to the contractor app needs a lockfile change that could not be resolved offline here. The rule is the same (exact decimal text, no float arithmetic, an unsupported currency is refused) and it is pinned by unit tests.
- The table scrolls inside a focusable region on a narrow screen (the 360 px and 320 px checks).

### 5.3 Checks

| Check | Result |
| --- | --- |
| `db:validate` | OK, 129 migrations (0001..0129) |
| Commerce unit / contract / integration | 565 / 5 / 298 passed |
| Customer & Identity unit; seeds integration (pins) | 217; 6 passed |
| `apps/api` unit / contract | 1515 / 7 passed |
| `apps/api` integration: `contractor-payouts`, `commerce-matrix`, `authorization-matrix` | 30 passed |
| `apps/contractor` unit; typecheck; lint | 276 passed (22 new); clean |
| `tests/architecture` | 287 passed |
| `platform/api-contract` tests; `contracts:validate` | 76 passed, 1 failed (pre-existing, below); OK, 350 operations, generated artefacts current |
| Browser, `chromium`: `con-010`, `con-001`, `con-012` | 60 passed (local Chromium) |
| Prettier on every changed file | clean |

The one `platform/api-contract` failure is not this branch's: its baseline comparison reads `origin/main`, which has `/api/v1/manage/roles` and `StaffRoleListResponse` from another lane that the lane branch does not have yet, so it reports them "removed". This branch adds operations only.

### 5.4 Broken by hand (each restored after)

| Guard broken | Caught by |
| --- | --- |
| Payee filter removed from `PAYOUTS_OF_PAYEE_SQL` (another company's payouts) | Commerce `contractor-payouts.integration.test.ts`: "another company's payouts are never listed" |
| Migration 0129 also grants `technician` (a role without the amount right) | `apps/api` `contractor-payouts.integration.test.ts`: "refused alike: a technician of the company ..." |
| `csvCell` formula guard emptied (CSV injection) | `lib/payouts.test.ts`: "guards every cell a spreadsheet would run as a formula" |
| `payoutsDisplay` shows a failed re-read's last report as current (stale display) | `lib/payouts.test.ts`: "a failed re-read after a good answer keeps the report, marked stale" |
| A "Request payout" button added to the screen (payout action) | `source-scan.test.ts` and `components/payouts.test.tsx` (2 tests) |

### 5.5 Review round 1 (HIGH review: changes requested; security sound)

- Merged the lane branch (FIX-TECH-013 now holds `0125`) and `origin/main`; this migration was renumbered **`0126_identity-contractor-payout-report-permission.sql`**. After `origin/main` took `0126` and `0127` (Growth), it is renumbered again to **`0128_identity-contractor-payout-report-permission.sql`**. Main then took `0128` (audit-event reveal permission), so it is now **`0129_identity-contractor-payout-report-permission.sql`**.
- Blocker 1: the Commerce amendment bullet now reads `- **Section 8, Query contract.** \`GetContractorPayouts\` ...`, and `domains/commerce/manifest.yaml` lists `GetContractorPayouts` under `queries:` (after the specification's list, as the amendment reader appends it).
- Blocker 2: the redundant `String()` in `listPayoutsOfPayee` removed; eslint clean in Commerce, Customer & Identity, `apps/api` and `apps/contractor`.
- Minor 3: `PayoutsPanel` is keyed by the organization, and `payoutsDisplay` and `nextLastGood` ignore a kept report of another company.
- Minor 4: an unreadable answer clears the kept report (`nextLastGood`), with tests.
- Info 5: the register says the amount is the payout's own amount with no adjustment.
- Option 6: the CSV guard is `/^[\s"']*[=+\-@\t\r]/`, with tests.
- Checks after the round: `db:validate` 126 migrations; Commerce unit 565, payouts integration 5; `apps/api` payouts, Commerce matrix and authorization matrix 30; contractor unit 279; architecture 287; `platform/api-contract` 77 (the earlier baseline failure is gone after the merge); `contracts:validate` OK, 351 operations; workspace script tests 362 passed; prettier clean.

## 6. Ready to complete (2026-12-24)

**Status:** DONE in pull request #1371 (2026-12-31). FIX-COM-002, FIX-COM-004 and FIX-COM-005 are DONE. The 6 boxes were checked again on that day against the code and the tests of 6.1 (results in 6.3), and all are ticked. "IN PROGRESS" in older sections describes the day they were written.

**Brought up to date 2026-12-30.** The report is read at `/payouts/v2` and has two more lists than on 2026-12-24 (`unfinished_jobs` and `pay_waiting`, both added by FIX-COM-005). New here: the export holds the rows of these lists too (6.1.1), and the page says "The export holds every row on this page. Only payouts have an amount."

**Changed here.** Before, one payout in a state the app did not know made the whole report unreadable: a new server state would have hidden every payout until the app was updated. Now that row reads "Status not known" with its code (D-10).

### 6.1 Evidence, box by box

| Box of the requirement | Code | Tests |
| --- | --- | --- |
| 1. Own payouts, every state, amounts, newest first, bounded, empty | `queries/contractor-payouts.ts`, `PAYOUTS_OF_PAYEE_SQL` in `payout-repository.ts` | Commerce `contractor-payouts.integration.test.ts` (every state, 100 and `has_more`, none); `payout-reads.integration.test.ts` (a payout the system created) |
| 2. Never another company's; only the named fields | the payee filter in that SQL; `ContractorPayoutsV2Response` in `openapi.yaml` | the same two suites (exact keys); `routes/commerce.test.ts` "exactly the named fields, at every level"; for the later lists Commerce `ended-charge.integration.test.ts` "a freed hold, a reported charge and a waiting pay are read by their own company only" |
| 3. The administrator only | migration `0129`; the route's `contractor.payout-report.read` | `apps/api` `contractor-payouts.integration.test.ts`; `commerce-matrix` and `authorization-matrix`; the homeowner's refusal is in `commerce-matrix` and, on `/payouts/v2`, in `vs-007-payment-payout.integration.test.ts` |
| 4. Words, amounts, empty, "Not current" without export, no payout action | `apps/contractor` `lib/payouts.ts`, `components/payouts.tsx` | `lib/payouts.test.ts`, `components/payouts.test.tsx`, `source-scan.test.ts` |
| 5. The CSV: every row shown, quoted, guarded (see 6.1.1) | `csvCell`, `payoutsCsv`, `CSV_KIND`; `EXPORT_NOTE` in `components/payouts.tsx` | `lib/payouts.test.ts` (the rows of all three lists, no amount outside the payouts, the guard for the later lists); `components/payouts.test.tsx` (the note); the file itself, also with the other lists, in `con-010-payouts-states.spec.ts` |
| 6. Browser proof | | `con-010-payouts-states.spec.ts` (mocked), `con-010-payouts.spec.ts` (unmocked) |

#### 6.1.1 The file holds every row of the page (box 5)

"Exactly the rows shown" was written when the page had one table, the payouts. The file now holds the rows of all three lists, in the order of the page, so the box holds however "the rows shown" is read:

- A first column `Kind` says what a row is: "Payout", "Pay on hold" or "Job that ended unfinished". The columns of D-7 follow unchanged.
- The last two kinds are no payouts. Their payout reference, amount, currency and recorded time stay empty; `Status changed (UTC)` is the time the page shows for them ("Since", "Decided"). No amount of the homeowner is read or written.
- Every cell goes through the same quoting and injection guard.
- The export is offered while the report is current and at least one row is on the page. Before, it needed a payout.

#### 6.1.2 The two later lists

**Box 2 holds, by the owner's decision of 2026-12-30** (`docs/01-business/founder-decisions/owner-decision-2026-12-30-company-payout-lists.md`). D-6 does not name these two lists; the decision does, with every field. No amount is in them.

| List | What it tells | Tests |
| --- | --- | --- |
| `unfinished_jobs` | What was decided about the card payment of a job that ended unfinished, and when; never what the homeowner was charged or got back | Commerce `kept-holds` and `ended-charge` integration suites; `components/payouts.test.tsx`; `con-010-payouts-states.spec.ts` |
| `pay_waiting` | A job whose pay waits for a decision of a person at Fixora; no amount | Commerce `ended-charge` and `closed-charge` integration suites; the same two of the app |

**Never another company's:** each list has its own company filter in SQL (three queries, because `unfinished_jobs` has two). Commerce `ended-charge.integration.test.ts` "a freed hold, a reported charge and a waiting pay are read by their own company only" gives two companies one row from each query and reads both reports. Each filter was taken away alone, and the test failed each time.

The decision names a third item, `payouts[].with_fixora`: Fixora has this payout, so it does not go on by itself. **It is not built here and box 2 does not wait for it:** the box asks that the answer holds only named fields, and it does. It stays open as G-CON-010-3.

### 6.2 Against the dispute changes of 2026-12-24 (#740, #744)

- Neither adds a payout state. The seven in the database, the contract and the screen are the same.
- A disputed payout reads `HOLD` through the dispute, the win and the wait for a second person, then `RELEASE_PENDING` and onward. A failed payout reads `FAILED`, then `RELEASE_PENDING` again when it is sent again. The proof is a second test in `payout-reads.integration.test.ts`; it covers both reads and is in FIX-TECH-013's pull request, not this one.

### 6.3 Results

**2026-12-31, in pull request #1371, on the closing of FIX-COM-005:** `workspace:test` 2001 of 2001, architecture 36 and 254, and Commerce, API and route suites (1875, 68 and 143, `payout-reads` among them) on a local copy that also held FIX-TECH-013 and FIX-OPSW-008. Every suite runs again in the CI of this pull request.

**2026-12-31, on `main` at `ec28fb3db`** (option C of G-COM-005-7 included; run again in the completing pull request):

| Check | Result |
| --- | --- |
| Commerce `contractor-payouts`, `ended-charge`, `closed-charge` | 145 of 145 |
| `apps/api`: `payout-reads`, `contractor-payouts`, `commerce-matrix`, `vs-007`; `routes/commerce.test.ts` | 78 of 78; 141 of 141 |
| Contractor unit tests | 396 of 396 |
| Browser: `con-010`, `con-001`, `con-012`; `vs-007` | 70 of 70; 2 of 2 |
| Lint and types of the changed packages; format; secrets | clean |

**Earlier, 2026-12-30, on `main` at `5f2158bdd`:**

| Check | Result |
| --- | --- |
| Commerce: `contractor-payouts`, `earnings`, `kept-holds`, `ended-charge`, `closed-charge`; Service Execution `completed-work` | 358 of 358; 5 of 5 |
| `apps/api`: `payout-reads`, `contractor-payouts`, `technician-earnings`, both matrices, `vs-007`; contract; `routes/commerce.test.ts` | 89 of 89; 10 of 10; 140 of 140 |
| Contractor unit tests | 381 of 381 |
| Browser: `con-010`, `con-001`, `con-012`; `vs-007` | 68 of 68; 2 of 2 |
| Lint, format, types, `workspace:test`, secrets, architecture tests, release gates | clean |

**Earlier, 2026-12-24:**

| Check | Result |
| --- | --- |
| Contractor unit tests; types; lint | 281 of 281; clean |
| Browser, own database and ports: `con-010`, `con-001`, `con-012` | 61 of 61, 12 of them `con-010` |
| `apps/api`: `payout-reads`, `contractor-payouts`, `technician-earnings`, both matrices; contract | 43 of 43; 8 of 8 (run with the test of 6.2, on the `main` before the last merge) |
| Commerce query integration tests | 12 of 12 (the same) |

### 6.4 Broken by hand (each restored after)

| Broken | Caught by |
| --- | --- |
| The payee filter of the report | `payout-reads.integration.test.ts` |
| The report's permission also given to `technician` | 4 tests of the `apps/api` integration suites |
| Disputed payments, or `FAILED` payouts, left out of the reads | the new test of 6.2 only |
| An unknown state refuses the report; its words blank | `lib/payouts.test.ts` and `components/payouts.test.tsx`, each time |
| Any text accepted as a state code | `lib/payouts.test.ts` (2 tests) |
| The code not shown beside the unknown words | `components/payouts.test.tsx` |
| The CSV guard emptied | `lib/payouts.test.ts` |
| A "Request payout" button | `source-scan.test.ts` |
| One more field in the published answer (2026-12-30) | `routes/commerce.test.ts` "exactly the named fields, at every level" |
| The export note always shown, or never (again 2026-12-30, with the new words) | `components/payouts.test.tsx`, each time |
| The company filter of each of the three queries of the later lists, one at a time (2026-12-30) | Commerce `ended-charge.integration.test.ts` "a freed hold, a reported charge and a waiting pay are read by their own company only", each time |

### 6.5 Not proved, or for someone else

- **Dependencies:** met on 2026-12-31: FIX-COM-002, FIX-COM-004 and FIX-COM-005 are DONE.
- **No real payout has been read.** Every payout in these tests comes from the scripted stand-in for the provider. Nothing here was shown on Staging or with Stripe. As written on 2026-12-24: no environment composes a provider or has an active fee or release version (G-COM-002-6, OD-W6-05, OD-W6-07, OD-W6-17), so there was none to read.
- **Allowed, not built:** the company does not see that Fixora is checking a payout (G-CON-010-3). A person at Fixora can have a payout while the page shows only its state.
- **Open for the lead or the owner:** G-CON-010-1 (who else in a company may read) and G-CON-010-2 (the export is reported by the client only).
- **Words that may promise too much (not changed; the read gives no reason, so the screen cannot tell the cases apart):** a payout withheld at the last check, or while a reported dispute matches no payment (G-COM-005-7), stays `RELEASE_PENDING` and reads "Being sent to your company" (G-COM-005-9); a payout refused for good after a lost dispute still reads "Not ready for payout yet" or "Waiting for Fixora to release it"; a payment disputed before its payout exists has no row at all.
