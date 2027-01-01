# FIX-TECH-013 - Phase 1 Plan and Implementation Record (technician: earnings and payout status)

**Requirement:** `docs/requirements/wave-6/FIX-TECH-013.md` (Wave 6, sequence 13 of 15, P1; owner platform; app `apps/technician`, Commerce through the API).
**Review tier:** **STANDARD** for the screen (presentation); the server read is a new authorized Commerce query, a new organization-typed permission (migration) and a new Service Execution public read, so the reviewer is asked to give the server half a **HIGH** look (authorization: another technician's or company's data must never be returned).
**Branch / worktree:** `local/tech013`, `/home/claude/wt-tech013`, from the lane branch `claude/project-thread-rd8831` at `e601aef6` (FIX-COM-005 Part 1, PR #590, in the merge queue). Committed locally, not pushed (the lead pushes). Migration, provisional (renumbered by the queue if another lane merges first, operating model 13.6): **`0125_identity-technician-earnings-permission.sql`** (owner `customer-identity`). Renumbered from `0122` on 2026-12-01 at the merge with `main` (FIX-ECO-005 took `0122` and `0123`).
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option, **lead-adopted**; the lead may overturn any in review. No founder, legal or commercial value is set.
**Binding:** FD-11 and OD-W6-02 option B (the payee is the contractor company); OD-W6-20 option A (lead-adopted: a technician sees their own jobs' payout status, amounts only when the technician is the payee); the Commerce specification's amendment of 2026-11-24 ("what a technician may see through `GetTechnicianEarnings` is OD-W6-20 ... their own jobs' payout status, not amounts, while the payee is the contractor company"); Technician App Specification sections 3, 5, 8, 11, 13, 15 and 16; API and Contract Specification section 14; Client Experience Standard sections 10, 12, 14, 20 and 25; ADR-0011 (S2, S6, P1, T2), ADR-0012 (R9, R10, R11, R16), ADR-0013, ADR-0014; FIX-TECH-001 D3, D4 and FIX-TECH-014 (the read-only status screen it follows); FIX-CON-009 D-2 (a Service Execution read over named technician rows for a composition root); G-COM-002-6, G-COM-002-8.

## 0. Deviation from the stated precondition (lead scope decision, recorded)

The requirement's precondition says every dependency is DONE. FIX-TECH-001 and FIX-TECH-012 are DONE; **FIX-COM-002, FIX-COM-004 and FIX-COM-005 are IN PROGRESS** (they wait on OD-W6-17, OD-W6-05 and OD-COM-003-03). **Lead decision, under the owner's standing rule to take the recommended option (the same decision as for FIX-COM-005):** FIX-TECH-013 is built now on the scope that exists.

- **No payout is created in any environment yet (G-COM-002-6).** In every environment the screen therefore shows each completed job with "No payout recorded yet"; that is the true server answer, not a placeholder in the client.
- The read and the screen are still proved correct against payouts **seeded through Commerce's repositories in tests** (the FIX-COM-002 Part 3 precedent), in every payout state.
- `PAYOUT_PAID` has no producer (G-COM-002-8), so `PAID` is shown correctly when it exists but cannot occur yet.
- **FIX-TECH-013 is not marked DONE** by this branch: it stays **IN PROGRESS** until every dependency is DONE, and is then closed by the pull request that confirms the read against a created payout.

## 1. Check before building (facts read at `e601aef6`)

| Item | Fact |
| --- | --- |
| `GetTechnicianEarnings` | Named in the Commerce specification section 8 ("Authorized projection/aggregate read"); not built (FIX-COM-002 D-1, P2-D1, P3-D10: "payout status reads for them are `GetTechnicianEarnings`, not built here"). The route `GET /api/v1/technician/earnings` is in the API specification section 14 and not in `contracts/api/openapi.yaml` |
| Payee | `commerce.payouts.payee_organization_id` and `commerce.payments.payee_organization_id`: the contractor company (FD-11). No Commerce record names a technician as payee; `PayeeAmount` replaced `TechnicianAmount` (Commerce amendment 2026-11-24) |
| Who completed a job | Service Execution's `service.technician_completions.completed_by_technician_id` (one completion per work order, append only). Commerce's own `work_order_service_facts` keeps the completion fact by work order without the technician |
| Who the caller is as a technician | Marketplace Supply's `techniciansOfUser(userId)`: the user's working rows (`ACTIVE`, `SUSPENDED`) with their contractor |
| Payout to job | `payouts.payment_id -> payments.work_order_id` (a work order may have several payments; a payment several payouts, one per payee share) |
| Technician routes | Organization-typed technician keys, the organization named by the path (`/technician/contractors/{contractorId}/work-orders`, `listMyWorkOrders`, review m2) or resolved from the resource; the app reads per technician profile (FIX-TECH-001 D4, FIX-TECH-014) |
| Client patterns | `useLoad` (read on open, retry by hand), `StateView`, one panel per technician profile (`credentials.tsx`), no device storage of reads; the PWA worker never intercepts a cross-origin API request (FIX-TECH-015); the only `online` listener is the offline replayer (source scan, FIX-TECH-016 Part 2) |

No ADR: no technology, deployable, vendor or boundary change; the new Service Execution read is a public entry used by the composition root only, as FIX-CON-009's count is.

## 2. Decisions

| ID | Decision | Adopted (**lead-adopted**) | Options rejected |
| --- | --- | --- | --- |
| D-1 | **Scope** | Section 0. Built: the Commerce query, its port, its route, one permission, the Service Execution read, the OpenAPI entry and generated client, the `/earnings` screen and its navigation link. Nothing that moves money; no payout action of any kind | Waiting for payout creation (the read can be proved now against seeded payouts) |
| D-2 | **"The technician is the payee" (OD-W6-20 A under FD-11)** | **Never true in Commerce's records**: a payee is a contractor organization (FD-11), including a sole proprietor's one-person organization (OD-W3-07); no record names a technician as payee. So the answer carries **status only**: the response schema has **no amount, share, fee, currency, provider or payee reference field**, the repository read selects no amount column, and the contract forbids additional properties. This is the Commerce amendment's own wording and the fail-closed reading. Recorded against OD-W6-20 in the register (built as status only; an amount for a technician needs a decision that makes a technician a payee, a schema change and a contract change) | Amounts for a sole proprietor's technician (whether a one-person company's technician "is" the payee is a legal and commercial reading not made here; the company's amounts are the contractor administrator's view, FIX-CON-010); a nullable `amount` always `null` (a field that invites a later fill without a decision) |
| D-3 | **Route** | **`GET /api/v1/technician/contractors/{contractorId}/earnings`**, `getMyEarnings`. **Deviation from the API specification's illustrative `GET /api/v1/technician/earnings`**, recorded: technician keys are organization-typed (ADR-0012 R9, R10), so the organization is named by the path and confirmed to exist through Supply before the permission is decided (the `listMyWorkOrders` precedent); a person who is a technician in two companies reads each company's jobs separately, as the app already reads one panel per profile | The unscoped path with the organization resolved from "the first company that authorises the caller" (Fulfillment's `self` pattern: a second company's jobs would be silently absent); a query parameter (the same check with a weaker shape) |
| D-4 | **Permission** | New key **`technician.self.earnings.read`**, organization-typed, held by the `technician` role only, in **`0125_identity-technician-earnings-permission.sql`** (owner `customer-identity`, R11; the `0080` shape). Declared by Commerce (`TECHNICIAN_EARNINGS_READ`). `contractor_admin` does not hold it (its view is `/contractor/payouts`, FIX-CON-010); no staff role holds it | Reusing Service Execution's `work-order.technician-read` (a Commerce route authorising another domain's capability key, R16); a platform key |
| D-5 | **Whose jobs** | The caller's **`ACTIVE`** technician rows **in the path's company** (Supply `techniciansOfUser`; requirement actor "an active technician"). No such row (a colleague of the company who is no technician there, a suspended technician, a former one): the one non-participant refusal (`AUTH_FORBIDDEN`), byte-identical to the Authorizer's deny. The bodies are identical, but the time to answer can differ by how far the check got (an unknown company is refused before the permission, a company without an active row after the port read); the same holds for `listMyWorkOrders`, and the risk is low because every id is a random UUID | An empty list for a non-technician (indistinguishable from "no completed jobs"); including `SUSPENDED` rows (not the requirement's actor) |
| D-6 | **Completed jobs: Service Execution's read** | New public entry **`createServiceExecutionCompletedWork({ database })`** with **`completedWorkOfTechnicians(technicianIds, limit)`**: the work orders whose technician completion names one of the rows, newest completion first, at most `limit` (1 to 100), each `{ workOrderId, completedAt }` only. Its own transaction on the decision pool (ADR-0011 P1, T2); a failure rejects (S6). The FIX-CON-009 D-2 shape. The query asks for **50** (the technician lists' newest-50 bound, `LIST_LIMIT`); `has_more` tells the screen when older jobs exist | Commerce's own `WORK_COMPLETED` facts (they do not record the technician: a migration and a consumer change, and facts consumed before it would be lost); Service Execution's `listMyWorkOrders` (all states, an application entry, newest by creation, not by completion) |
| D-7 | **`GetTechnicianEarnings` (Commerce)** | `queries.getTechnicianEarnings({ userId }, contractorId)`. A new port **`TechnicianWorkPort.completedWorkOf(userId, contractorId, limit)`** composed in `fixora-api` over Supply and Service Execution (D-5, D-6), read **before** Commerce's transaction; its failure is `COMMERCE_PORT_UNAVAILABLE` (never "no jobs"); a `null` answer (no active row) is the non-participant refusal. Then, in one transaction on the request pool, the repository read **`listPayoutStatusesForWorkOrders(tx, workOrderIds, payeeOrganizationId)`**: payouts joined to their payment, `payments.work_order_id = ANY(ids)` **and `payouts.payee_organization_id` = the path's company**, selecting only the payout id, work order id, state and `state_changed_at` | Reading payouts by work order without the payee filter (a payout to another company for the same work order, after a reassignment, would be shown); a Commerce copy of the technician's jobs (a second record of Service Execution's truth) |
| D-8 | **Answer** | `{ contractor_id, as_of, has_more, jobs: [{ work_order_id, completed_at, payouts: [{ status, status_changed_at }] }] }`, jobs in the order Service Execution gave, payouts oldest first. `status` is the payout state as Commerce records it (`NOT_ELIGIBLE`, `ELIGIBLE`, `HOLD`, `RELEASE_PENDING`, `RELEASED`, `PAID`, `FAILED`); an empty `payouts` list is "no payout recorded". `as_of` is when Commerce read. No payout id, payment id, amount, payee, provider or reason | An aggregated job status computed on the server (several payouts per job are possible; folding them would be a derived truth the specification does not name) |
| D-9 | **Screen `/earnings`** | `Protected`, heading "Earnings", one panel per technician profile (`loadTechnicianContext`), each its own `getMyEarnings` read. Each job: when it was completed and each payout's status in words (D-10); none: "No payout recorded yet". A sentence that payouts are paid to the company, so no amounts are shown here. **No payout action** (no button, link or form beyond "Check with Fixora again"); the source scan holds it. A link to My jobs. Navigation link "Earnings" in the app shell | A per-job detail screen (nothing more to show) |
| D-10 | **Words** | One map, `PAYOUT_STATUS_COPY`, server status to words and tone; nothing compared or derived. `NOT_ELIGIBLE` "Not ready for payout yet"; `ELIGIBLE` and `HOLD` "Waiting for Fixora to release it"; `RELEASE_PENDING` "Being sent to your company"; `RELEASED` "Sent to your company"; `PAID` "Paid to your company"; `FAILED` "The payout did not go through. Ask your company"; an unknown status "Status not known" with its code. No time promise (OD-W6-07: nothing releases automatically) | Showing raw state codes (not plain language, section 16) |
| D-11 | **Refetch and stale data** (requirement flow 3; Client Experience Standard section 20; section 12 of the app spec) | Read on open; **re-read on reconnect** (the browser's `online` event, a read only, through `lib/earnings.ts` `watchReconnect`, the one other `online` listener the source scan allows, and it may only re-read); "Check with Fixora again" by hand. **No polling** (nothing changes in a payout without a person; G-COM-002-8). The last good answer is kept **in component memory only**: when a later read fails, or the device says it is offline, that answer stays on screen **marked "Not current"** with the time Fixora answered (`as_of`) and the reason, never as current; a read that succeeds replaces it and clears the mark. Overlapping reads: only the latest attempt applies (an older answer is dropped by its effect cleanup) | Hiding the list on a failed re-read (the requirement asks for stale shown as stale; the FIX-TECH-014 rule is for an eligibility answer, which must never be stale); polling |
| D-12 | **No device storage** (Client Experience Standard sections 10, 14: payment state is never blindly cached) | Nothing of the answer is written to any storage, cache or the offline queue; the worker never intercepts the API origin (FIX-TECH-015). Held by the source scan (no storage API in the earnings files) | Caching the last answer for offline viewing (payment state; a classification and retention decision nobody has made) |
| D-13 | **Accessibility** (section 16) | A labelled section per company; a polite live region that speaks only after "Check with Fixora again" or a reconnect re-read (whether the list is current); the stale notice is text, not colour only; the button is a 44 px target; axe on every state in the browser specs | |
| D-14 | **Analytics, audit, events** | None new: section 15 names no earnings event; a read is not audited (the payer's `GetPayment` is not); no event is published or consumed. A failed read is reported as `load_failed` with its correlation id, as `useLoad` does | |
| D-15 | **Tests** | Section 3 | |

## 3. Acceptance mapped to tests

| Criterion | Test |
| --- | --- |
| Server-confirmed payout status of the technician's own completed jobs, every state; none recorded is an empty list | `domains/commerce` `earnings.integration.test.ts` (payouts seeded through the repositories in every state, two payouts on one job, a job with none) |
| Amounts never returned | the same suite (exact keys of every level of the answer). The published answer: `apps/api` `technician-earnings.contract.test.ts` names every field, so an amount cannot be added unnoticed (2026-12-25; before that no test held it) |
| Another technician's or company's job never reachable | Commerce suite: a payout to another company on the same work order is not listed; the port is asked for the caller and the path's company only. `apps/api` `technician-earnings.integration.test.ts`: real migrations, Authorizer and seeds: a colleague's completed job is not listed, another company's path is refused, a suspended technician is refused, a homeowner, a contractor administrator and staff are refused; the authorization matrix pins the key to `technician` only |
| Service Execution read | `domains/service-execution` `completed-work.integration.test.ts` (only completions by the named rows, newest first, the bound, input refusals) |
| Screen: statuses in words, no amounts, no action, stale shown as stale, re-read on reconnect | `apps/technician` `earnings.test.ts`, `earnings.test.tsx`, `source-scan.test.ts`; browser: `tech-013-earnings.spec.ts` (unmocked: a completed job with no payout) and `tech-013-earnings-states.spec.ts` (mocked, contract-checked: every status, empty, a failed re-read after a good one, offline then reconnect, refusal, 360 px, axe) |

## 4. Register

| Id | Entry |
| --- | --- |
| OD-W6-20 | Note: built by FIX-TECH-013 as status only (D-2); an amount for a technician needs a decision that makes a technician a payee and a schema and contract change |
| G-COM-002-6 | Note: until a payout is created, `/earnings` shows "No payout recorded yet" for every completed job |

## 5. Implementation record (2026-12-01, branch `local/tech013`, not pushed)

**Status:** IN PROGRESS (section 0): built and tested against seeded payouts; DONE only when FIX-COM-002, 004 and 005 are DONE and a pull request confirms the read against a created payout.

**Confirmed against a created payout (2026-12-24).** `apps/api/src/payout-reads.integration.test.ts` asks this read over HTTP after every move of a payout the system itself created: none, `NOT_ELIGIBLE`, `HOLD`, `RELEASE_PENDING`, `RELEASED`, `PAID`. The homeowner creates and authorizes the payment over HTTP. Commerce's own commands, job and webhook recorder do the rest, on a second composition in the test. **What the test supplies itself:** the fee and release-rule values; the provider's answers and reports, scripted; the provider references of the company's payee account and of the homeowner's customer record; the visit and the technician's completion rows; the completion event, delivered directly to Commerce's consumer; and a risk check that always answers clear. No payout row is written by the test. The technician sees the status and never an amount; a colleague and another company's technician see nothing of it. A second completed job without a payout stays without one. The time of the change is the one Commerce recorded, and it moves on with every step. Broken by hand, each caught: payouts not matched to their job; payouts matched to the other job; the reading time shown as the time of the change. Not shown: `FAILED` on a created payout, real Stripe, Staging. **What still holds this requirement IN PROGRESS:** FIX-COM-002, FIX-COM-004 and FIX-COM-005.

### 5.1 Built

| Area | What |
| --- | --- |
| Identity | `0125_identity-technician-earnings-permission.sql`: `technician.self.earnings.read` (organization), granted to `technician` only; pins updated |
| Service Execution | `createServiceExecutionCompletedWork` / `completedWorkOfTechnicians` (public entry, contract test, 5 integration tests); spec amendment appended |
| Commerce | `TechnicianWorkPort`, `PayoutRepository.listPayoutStatusesForWorkOrders` (no amount column selected; payee filter in SQL), `queries.getTechnicianEarnings`, `TECHNICIAN_EARNINGS_READ`, `EARNINGS_JOB_LIMIT = 50`; spec amendment appended; 7 integration tests |
| API | `createTechnicianWorkAdapter` (Supply `ACTIVE` rows of the path's company, Service Execution completions); `GET /api/v1/technician/contractors/{contractorId}/earnings` (`getMyEarnings`, `sessionAge: 'technician'`); OpenAPI entry (`TechnicianEarningsResponse`, `additionalProperties: false`, no amount field) and generated client; route pins, Commerce and authorization matrix rows; 5 integration tests |
| E2E composition | `apps/api/src/test-support/e2e-server.ts` now composes Commerce over the bootstrap's ports (no provider, no Commerce policy version, so every payment command fails closed as in the bootstrap); before this the E2E API served no Commerce route |
| Technician app | `/earnings` (`EarningsScreen`, one panel per profile), `lib/earnings.ts` (`PAYOUT_STATUS_COPY`, `earningsDisplay`, `watchConnectivity`), nav link, route template, server codes, PWA non-critical page; source scans (one read, one button, no write, storage or amount) |
| Browser | `tech-013-earnings-states.spec.ts` (mocked, contract-checked: every status, none, a failed re-read made stale then cleared, first-read error, refusal drops the list, 50 bound, empty, 360 px) and `tech-013-earnings.spec.ts` (unmocked: my completed job with no payout recorded, another company's and an unknown path refused, offline then reconnect); both match the `technician` project, so `scripts/ci-suites.mjs` needs no change (CI parts 3 and 4) |

### 5.2 Deltas from the plan

- An unknown payout status is not exercised in the browser: the contract check refuses a status outside the published enum, so its fallback words and code are held by the component tests only. **Amended 2026-12-24:** it is now, by a test that serves the status on purpose (section 6).
- The E2E composition change above (not foreseen in section 3; needed for the unmocked journey).

### 5.3 Checks

| Check | Result |
| --- | --- |
| `db:validate` | OK, 124 migrations (0001..0124) |
| Commerce unit / contract / integration | 564 / 5 / 293 passed |
| Service Execution unit / integration | 403 / 313 passed |
| Customer & Identity unit (pins) | 217 passed |
| `apps/api` unit / contract | 1504 / 7 passed |
| `apps/api` integration: `technician-earnings`, `commerce-matrix`, `authorization-matrix` | 31 passed |
| `apps/technician` unit | 1702 passed, 1 todo |
| `tests/architecture` | 251 passed |
| `platform/api-contract` tests; `contracts:validate` | 77 passed; OK, 347 operations, generated artefacts current |
| Browser, `technician` project, `tech-013` | 9 passed (local Chromium) |
| Prettier on every changed file | clean |

### 5.4 Broken by hand (each restored after)

| Guard broken | Caught by |
| --- | --- |
| Payee filter removed from `PAYOUT_STATUSES_SQL` (another company's payout) | Commerce `earnings.integration.test.ts`: "another company's payout on my work order is never listed" |
| An amount field added to each payout of the answer | Commerce `earnings.integration.test.ts`: "D-2: status only; no amount ... at any level" |
| Adapter's company filter removed (another company's or colleague's jobs) | `apps/api` `technician-earnings.integration.test.ts`: 2 tests |
| Adapter's `ACTIVE` filter removed (suspended technician) | the same suite: "refused alike: ... a suspended technician ..." |
| `earningsDisplay` returns current when offline or after a failed re-read | `lib/earnings.test.ts`: 2 tests (D-11) |
| A "Request payout" button added to the panel | `source-scan.test.ts`: "no payout action and nothing kept on the device" |

## 6. Ready to complete (2026-12-24)

**Status:** DONE in pull request #1370 (2026-12-31). FIX-COM-002, FIX-COM-004 and FIX-COM-005 are DONE. The 3 boxes were checked again on that day against the code and the tests of 6.1 (results in 6.3), and all are ticked. "IN PROGRESS" in older sections describes the day they were written.

**Brought up to date 2026-12-30.** The read and its answer are the same as on 2026-12-24. The company's report has a new version (`/payouts/v2`, FIX-CON-010) with two lists about unfinished jobs and waiting pay; a technician's list has neither.

**Added here.** Tests only: the payout of a disputed, failed and resent job, followed over HTTP on both reads, and the browser test of a status the app does not know. The app needed no change.

### 6.1 Evidence, box by box

| Box of the requirement | Code | Tests |
| --- | --- | --- |
| 1. Server-confirmed status of the technician's own completed jobs | Commerce `queries/earnings.ts`; Service Execution `queries/completed-work.ts`; the adapter in `apps/api/src/composition/commerce.ts`; `apps/technician` `lib/earnings.ts`, `components/earnings.tsx` | `earnings.integration.test.ts` (every state), `completed-work.integration.test.ts`, `technician-earnings.integration.test.ts`, `payout-reads.integration.test.ts` (payouts the system created); browser `tech-013-earnings.spec.ts` (unmocked) and `tech-013-earnings-states.spec.ts` |
| 2. Amounts hidden | No amount is selected, answered or in the published schema (D-2) | `earnings.integration.test.ts` D-2, `technician-earnings.contract.test.ts`, `payout-reads.integration.test.ts`, `earnings.test.tsx` |
| 3. Another technician's or company's job never reachable | The payee filter in `PAYOUT_STATUSES_SQL`; the adapter's company and `ACTIVE` filters; `technician.self.earnings.read` | `technician-earnings.integration.test.ts`, `earnings.integration.test.ts`, `authorization-matrix`, `payout-reads.integration.test.ts`; another technician refused in `vs-007-payment-payout.integration.test.ts` |

### 6.2 Against the dispute changes of 2026-12-24 (#740, #744)

Neither adds a payout state. The new second test of `payout-reads.integration.test.ts` drives one payout and asks both reads after each step:

1. The payment is disputed and then won: `HOLD`. A release is refused.
2. One person closes the dispute's items: `HOLD`. That same person is refused the release.
3. A second person releases it: `RELEASE_PENDING`. The provider reports a failure: `FAILED`.
4. The first person is refused the retry; the second sends it again: `RELEASE_PENDING`, `RELEASED`, `PAID`.

It answers "Not shown: `FAILED` on a created payout" of section 5. The provider is still scripted.

**Added 2026-12-31, for G-COM-005-7 (option C).** A third test: a payout is asked for, then a dispute is reported that matches no payment. Nothing is sent. Both reads stay at `RELEASE_PENDING` and say nothing about a dispute, because it belongs to somebody else. With the stop taken out by hand, the test failed.

### 6.3 Results

**2026-12-31, in pull request #1370, on the closing of FIX-COM-005:** `workspace:test` 2001 of 2001, architecture 36 and 254, and Commerce, API and route suites (1875, 68 and 143, `payout-reads` among them) on a local copy that also held FIX-CON-010 and FIX-OPSW-008. Every suite runs again in the CI of this pull request.

**2026-12-31, on `main` at `ec28fb3db`** (option C of G-COM-005-7 included; run again in the completing pull request):

| Check | Result |
| --- | --- |
| Commerce `earnings`; Service Execution `completed-work` | 7 of 7; 5 of 5 |
| `apps/api`: `payout-reads`, `technician-earnings`, `authorization-matrix`, `vs-007` | 31 of 31; then `payout-reads` with the new test 3 of 3 |
| Technician unit tests | 1829 passed, 1 todo |
| Browser: `tech-013`, `vs-007` | 12 of 12 |

**Earlier, 2026-12-30, on `main` at `5f2158bdd`:**

| Check | Result |
| --- | --- |
| Commerce `earnings` and `contractor-payouts`, with the suites of unfinished jobs; Service Execution `completed-work` | 358 of 358; 5 of 5 |
| `apps/api`: `payout-reads`, `technician-earnings`, `contractor-payouts`, both matrices, `vs-007`; contract | 89 of 89; 10 of 10 |
| Technician unit tests | 1829 passed, 1 todo |
| Browser: `tech-013`, `vs-007` | 12 of 12 |
| Lint, format, types, `workspace:test`, secrets, architecture tests, release gates | clean |

**Earlier, 2026-12-24:**

All on the `main` of that day, after the merge of the dispute changes.

| Check | Result |
| --- | --- |
| `apps/api`: `payout-reads`, `technician-earnings`, `contractor-payouts`, `commerce-matrix`, `authorization-matrix`; contract | 43 of 43; 8 of 8 |
| Commerce query integration tests; Service Execution `completed-work` | 12 of 12; 5 of 5 |
| Technician unit tests | 1744 passed, 1 todo |
| Browser, own database and ports: `tech-013` | 10 of 10 |

### 6.4 Broken by hand (each restored after)

| Broken | Caught by |
| --- | --- |
| The payee filter of the technician's read | Commerce `earnings.integration.test.ts` only |
| The adapter's company filter; its `ACTIVE` filter | `technician-earnings.integration.test.ts`, 2 tests; 1 test |
| Completions of any technician answered | 3 `apps/api` and 2 Service Execution tests |
| An amount in the answer | `earnings.integration.test.ts` D-2 |
| Disputed payments, or `FAILED` payouts, left out of the reads | the new test only |
| A "Request payout" button | `source-scan.test.ts` |

### 6.5 Not proved, or for someone else

- **Dependencies:** met on 2026-12-31: FIX-COM-002, FIX-COM-004 and FIX-COM-005 are DONE.
- **No real payout has been read.** Every payout in these tests comes from the scripted stand-in for the provider. Nothing here was shown on Staging or with Stripe. As written on 2026-12-24: no environment composes a provider or has an active fee or release version (G-COM-002-6, OD-W6-05, OD-W6-07, OD-W6-17), so there was none to read.
- **Owner:** an amount for a technician needs a decision that makes a technician a payee (OD-W6-20).
- **Words that may promise too much (not changed; the read gives no reason, so the screen cannot tell the cases apart):** a payout withheld at the last check, or while a reported dispute matches no payment (G-COM-005-7), stays `RELEASE_PENDING` and reads "Being sent to your company" (G-COM-005-9); a payout refused for good after a lost dispute still reads "Not ready for payout yet" or "Waiting for Fixora to release it"; a payment disputed before its payout exists reads "No payout recorded yet".
- `origin/req/FIX-TECH-013-created-payout` is fully merged (#742); nothing is left on it.
