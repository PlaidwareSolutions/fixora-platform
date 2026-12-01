# FIX-COM-005 - Implementation Record (Commerce: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-6/FIX-COM-005.md` (Wave 6, sequence 09 of 15, P0; owner `commerce`), including its hand-offs from FIX-COM-003 (D-14, review m4: who captures, refunds and releases) and FIX-COM-006 (third review Maj4: who may confirm).
**Review tier:** **HIGH** (operating model section 13.3: authorization, audit and money).
**Branch / worktree:** `local/com005`, `/home/claude/wt-com005`, from `origin/main` at `8e206844`. Committed locally, not pushed.
**A proving requirement** (the FIX-FUL-005 and FIX-SVC-005 shape): the deliverable is test evidence. No route, event, permission, screen or migration is added. A source change is made only where a test finds a real defect; each is listed in section 6 with its reason.
**Decision rule:** the owner's standing rule (take the recommended option on process and mechanics); every decision below is the recommended option, marked **lead-adopted**. None sets a founder, legal or commercial value. Fixture policy values are test data only (as in the FIX-COM-002 suites). OD-W6-05, 06, 07, 13, 17, OD-COM-002-03 and OD-COM-003-03 stay open and fail closed.
**Binding:** Commerce Domain Specification sections 7, 13 to 17, 20 and 22 with their dated amendments (FIX-COM-001 to FIX-COM-004 Part 3); Architecture Constitution sections 15 and 23; ADR-0012 (roles; R15 no household role pays; the 2026-11-30 note: `ops_agent` holds no money key), ADR-0014 (two factors; a sign-in within 15 minutes for a power action), ADR-0019 (PC-4, PC-5, PC-5a option B, PC-7, PC-9); founder round 18 OD-W6-08 option A (a named engineer's audited staff actions, two factors within 15 minutes, a reason, an audit row; nobody force-sets a state); FIX-FUL-005 and FIX-SVC-005 (the house pattern).

## 0. Deviation from the stated precondition (lead scope decision, recorded)

The requirement's precondition says FIX-COM-002 and FIX-COM-004 are DONE. Both stay IN PROGRESS because they wait on owner picks: the provider (OD-W6-17), the fee (OD-W6-05) and OD-COM-003-03. **Lead decision, under the owner's standing rule to take the recommended option:** FIX-COM-005 starts now on the scope that is built. **Part 1** (this record) covers every Commerce route and job on `main`. **Part 2** is added when these land, and its cases are listed here so nothing is lost:

| Part 2 item | Waits on | Cases to add |
| --- | --- | --- |
| Payout creation | G-COM-002-6 (OD-W6-17, OD-W6-05) | the creating step's authorization, policy version, idempotency and failure cells |
| `RecordPayoutStatus`, `PAYOUT_PAID`, the payout sweep | G-COM-002-8 | duplicate, re-signed and out-of-order payout webhooks; a lost release answer settled by a person; the sweep's terminal failure and escalation |
| `RetryFailedPayout` | OD-COM-003-03 | a person retries a `FAILED` payout through a command, audited; concurrent retries |
| Dispute events and resolution | G-COM-004-7 (OD-W6-13, OD-W6-17) | the dispute exception of the fallback list resolved through `ResolveDispute` by the named person; duplicate dispute webhooks |

FIX-COM-005 is **not** marked DONE by Part 1. The requirement is IN PROGRESS.

## 1. Check before building (facts read at `8e206844`)

| Source | Finding |
| --- | --- |
| Routes | `apps/api/src/routes/commerce.ts` declares **15** routes: six payer routes on the caller's own user resource (`createPayment`, `getPaymentStatus`, `getPayment`, `getRefund`, `authorizePayment` and `adjustAuthorization`, the last two with a sign-in within 15 minutes) and nine staff routes under `/manage` (`capturePayment`, `refundPayment`, `reconcilePayment`, `resolveReconciliationItem`, `evaluatePayoutEligibility`, `releasePayout`, `getPayoutAsStaff`, `getPaymentAsStaff`; every staff POST is a power action through `staffAccess(..., { powerAction: true })`). The provider webhook route (`/webhooks/payments/<provider>`) takes no actor: it is signature-verified and covered by the webhook suites |
| Roles (ADR-0012, seeds proved by `authorization-matrix.integration.test.ts`) | `homeowner` holds `payment.read`, `payment.create`, `payment.authorize` on the caller's own user; each command narrows them to the request's creator (OD-W6-18 A). `platform_admin` holds the seven staff keys. `ops_agent` (staff, platform) holds no money key. `technician`, `contractor_admin` and the household roles hold none |
| Commands and jobs | Nine routed commands and five queries; the after-commit advances (`providerCalls.advance`, `payoutCalls.advance`); the jobs `ReconcilePayments` (record-only sweep) and `ReconcileProviderFacts` (provider sweep); the webhook recorder; the consumers (`CLAIM_OPENED`, `CLAIM_CLOSED` v1 and v2, `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, the no-op ones, the erasure held report) |
| Policies | `commerce.platform-fee` (capture), `commerce.refund` (refund), `commerce.payout-release` (evaluate and release), each declared with no version. Capture keeps the fee policy name and version on its intent, its audit row and the fee split; evaluate and release keep the rule's name and version on their audit rows and the release intent |
| Existing proofs | Domain: `commands`, `concurrency`, `consumers`, `events`, `payouts`, `provider-sweep`, `provider-webhook`, `reconcile`, `sweep` integration suites. API: `commerce-routes.integration.test.ts` (spot checks of who is refused), `payments-webhook*.integration.test.ts`. **No suite crosses every route with every actor kind, none holds a route inventory, none fingerprints a denial, and none runs the provider failure codes on every mutating step** |
| OD-W6-08 "a named engineer" | The register and round 18 name a role, not a person: the person is a `platform_admin` holder with two factors and a recent sign-in. The repository is public and carries no person's name; who holds the role in each environment is the owner's record, outside the repository. The tests stand the person in as a staff user with no other relationship |

**No ADR**: no technology, deployable, port rule or boundary changes. **No migration.**

## 2. Decisions

| ID | Topic | Adopted option (**lead-adopted**) | Options rejected |
| --- | --- | --- | --- |
| D-1 | Where the tests live | The HTTP matrix, the staff hardening, the HTTP fallback journey and the secret scan in `apps/api/src/commerce-matrix.integration.test.ts` (the only place with the real pipeline, the real Customer & Identity `Authorizer` and the migrated seeds). The provider failure battery, concurrency, policy evidence and the fallback audit proofs in `domains/commerce/src/application/commands/proofs.integration.test.ts` over real PostgreSQL with the scripted provider | (a) Extending `commerce-routes.integration.test.ts`: it is a Part 1 journey with shared state between tests, and a matrix needs fresh fixtures per row. (b) Extending `apps/api/src/authorization-matrix.integration.test.ts`: it proves the role-to-permission seeds, not routes against actors; it already pins the Commerce keys and stays the seed proof this matrix relies on |
| D-2 | Actor kinds | **16**: anonymous; stranger (signed in, no role); **payer** (the request's creator); **co-owner** (another owner of the payer's household); **member** (household member); **other homeowner**; **tech** (the job's technician); **payee admin** (`contractor_admin` of the payee company); **other admin** (another company); **ops agent** (`ops_agent`, staff with no money key); **staff** (`platform_admin`, two factors, signed in now); **staff one factor**; **staff too old** (session past 8 hours); **staff stale** (two factors, signed in 20 minutes ago); **payer stale** (the payer signed in 20 minutes ago); **staff payee member** (`platform_admin` who also belongs to the payee company) | Fewer kinds (the payee-member and stale kinds are exactly the cells the hand-offs name) |
| D-3 | Inventory | The matrix rows equal `commerceRoutes(stub)` exactly: operation id, permission key, method, and `/manage/` for staff rows. A 16th route without a row, or a row for a vanished route, fails | A count only |
| D-4 | Nothing written | A fingerprint of the fixture's own records, equal before and after each row's deny sweep: the work order's payments (state, version), their authorizations, captures, refunds, fee splits, intents, reconciliation items and `aggregate_operations`, the audit rows and outbox events naming the payment, and the provider call count of the scripted fake | Table-wide counts |
| D-5 | Enumeration resistance | Within a row every 403 is one answer byte for byte (status, error block, content type, cache policy, replay header), equal to a stranger's answer on an unknown payment; on payer rows an unknown payment or work order answers the same. Staff are told `..._NOT_FOUND` for an unknown id (FIX-COM-002 D-20), so the unknown-id comparison is skipped on staff rows | Status-only checks |
| D-6 | Allowed answers over HTTP | The harness composes the scripted provider and the real Trust & Risk with the Commerce policies declared and **no active version** (as every environment today), so an allowed call is either a success (create 201, reads 200, authorize and adjust 202, staff reads 200) or the **specified refusal after authorization passed** (capture and refund 409 `COMMERCE_POLICY_NOT_CONFIGURED`; evaluate and release 404 `COMMERCE_PAYOUT_NOT_FOUND`, because no payout can exist over HTTP while nothing creates one, G-COM-002-6; reconcile and resolve the command's own answer on the fixture). The money paths with active test versions and seeded payouts are proved at the domain level (D-8 to D-11) | Activating fixture versions in the HTTP harness (a second copy of what the domain suites prove, through four Trust & Risk lifecycle steps per policy) |
| D-7 | Staff power actions (ADR-0014; OD-W6-08) | Every staff POST row refuses staff one factor (401 `AUTH_MULTI_FACTOR_REQUIRED`), staff too old (401 `AUTH_SESSION_TOO_OLD`) and staff stale (401 `AUTH_RECENT_SIGN_IN_REQUIRED`) before anything is written; the two staff reads accept staff stale. `authorizePayment` and `adjustAuthorization` refuse payer stale the same way; the payer's reads and `createPayment` accept it. Staff payee member: `resolveReconciliationItem` refuses with the non-participant answer (FIX-COM-002 Part 2); capture and refund pass authorization (OD-COM-002-03 placeholder B: no payee check on capture or refund) | Checking only the route declaration (the matrix proves the pipeline behaviour) |
| D-8 | Provider failures at each mutating step (section 17; ADR-0019 PC-5) | One table-driven battery over **five steps** (`AuthorizePayment`, `AdjustAuthorization`, `CapturePayment`, `RefundPayment`, `ReleasePayout`) and **four failure codes** (`PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_INVALID_RESPONSE`). Each cell: the provider is called once; nothing reaches its success state; no success fact is handed over (no `PAYMENT_AUTHORIZED`, `PAYMENT_CAPTURED`, `REFUND_COMPLETED` or `PAYOUT_RELEASED`); exactly one reconciliation item of the expected kind (`PROVIDER_NOT_APPLIED` for unavailable and rejected, `PROVIDER_OUTCOME_UNKNOWN` for unknown and invalid); a second advance calls nothing and opens no second item. **Cells already proved elsewhere are not run again** (coverage table, section 4) | Running all 20 cells (duplicates five existing tests) |
| D-9 | Concurrency (section 13) | Two `CapturePayment` at one version: one intent, one call, the other a version conflict with nothing written. Two `RefundPayment` at one version: one refund row, one call. Two `ReleasePayout` at one version: one release intent, one call. Two advances of one capture intent at once: one call, one capture row | Locks asserted by reading SQL (behaviour is what matters) |
| D-10 | Policy evidence (section 14) | Every decision keeps the policy name and version: capture (intent, audit row, fee split), refund (audit row; see F-1), evaluate and release (audit rows and the release intent). A missing version refuses before any write (existing). **A placeholder version refuses**: a decision whose version label is not `v<n>` with n at least 1 (`v0`, `draft`, `PLACEHOLDER`, empty) or that names another policy is refused (`COMMERCE_PORT_UNAVAILABLE`, retryable) with nothing written and nothing asked, on capture, refund and evaluate. **A version that changes between authorization and capture**: the capture uses and records the version active when it is asked; a version activated after the ask does not change its split (existing); a version withdrawn between authorization and capture refuses the capture with nothing written | Asserting policy rows in Trust & Risk tables (Commerce keeps its own evidence; Trust & Risk's decision log is that domain's proof) |
| D-11 | The fallback (OD-W6-08 option A; requirement step 3) | Each exception that exists today is resolved through Commerce commands by a staff person, and each resolution's audit row carries the actor, the reason, `before` and `after`: (1) **unknown payment**: an authorization with an unknown outcome, a staff `READ` and a staff `CONFIRM` (`payment.reconcile.read`, `payment.reconcile.confirm` with `confirmed_by_user_id`); (2) **reconciliation mismatch**: an answer with another amount than asked, closed by `ResolveReconciliationItem` (`payment.reconciliation-item.resolve`); (3) **failed payout**: a release the provider did not take, its item closed by `ResolveReconciliationItem` (a `FAILED` payout's retry is Part 2); (4) **refund request**: `RefundPayment` with a reason (`payment.refund`). The same unknown-payment journey runs once over HTTP as the named person, with the staff refusals of D-7 shown on the same calls. **Dispute**: Part 2 (section 0) | An Operations screen (OD-W6-08 option B, before real money; FIX-OPSW-008) |
| D-12 | Secret scan (acceptance item 5) | After a full HTTP flow (create, authorize with a method and customer reference, an unknown outcome, a staff read and confirm), scan every audit row, outbox event and log line the harness captured for the payment method reference, the customer reference, the provider references, and any run of 13 to 19 digits (a card number shape) | A scan of the domain sink only (misses the pipeline's logs) |
| D-13 | Jobs: terminal failure and escalation | Existing proofs cited (section 4): the record-only sweep hands an intent it cannot advance to a person after one failed attempt and never starves the batch; the provider sweep's write conflict is decided once more, then handed to a person; an unknown call is read at most the attempt limit; the worker's exhausted delivery is recorded in `platform.job_failures` (the FIX-SVC-005 worker battery shape). No new job test | A new job harness |
| D-14 | Break by hand | Each key rule broken once in the source, the named test run, the file restored (section 7) | |

None of D-1 to D-14 is a Constitution section 31 trigger.

## 3. Matrix inventory (HTTP, real `Authorizer`)

Every actor kind meets every route. The row names who is allowed and what an allowed call answers; every other kind is denied (401 anonymous; the staff session codes on staff rows for the weak staff sessions; 401 `AUTH_RECENT_SIGN_IN_REQUIRED` for the stale kinds on the recent-sign-in rows; otherwise the one `AUTH_FORBIDDEN` answer) and writes nothing.

| Route | Key | Allowed | Allowed answer |
| --- | --- | --- | --- |
| `createPayment` | `payment.create` | payer, payer stale | 201 |
| `getPaymentStatus`, `getPayment` | `payment.read` | payer, payer stale | 200 |
| `getRefund` | `payment.read` | payer, payer stale | 404 `COMMERCE_REFUND_NOT_FOUND` (no refund without a refund policy version) |
| `authorizePayment`, `adjustAuthorization` | `payment.authorize` (+ recent sign-in) | payer | 202 / the command's answer on the fixture |
| `capturePayment`, `refundPayment` | `payment.capture`, `payment.refund` (power) | staff, staff payee member | 409 `COMMERCE_POLICY_NOT_CONFIGURED` |
| `reconcilePayment` | `payment.reconcile` (power) | staff, staff payee member | the command's answer for a `READ` |
| `resolveReconciliationItem` | `payment.reconcile` (power) | staff | 404 `COMMERCE_RECONCILIATION_ITEM_NOT_FOUND` (unknown item) |
| `evaluatePayoutEligibility`, `releasePayout` | `payout.evaluate`, `payout.release` (power) | staff, staff payee member | 404 `COMMERCE_PAYOUT_NOT_FOUND` |
| `getPaymentAsStaff`, `getPayoutAsStaff` | `payment.staff-read` | staff, staff stale, staff payee member | 200 / 404 `COMMERCE_PAYOUT_NOT_FOUND` |

The exact allowed answers are fixed by the suite after the first run and recorded in section 9.

## 4. Coverage: requirement case to test (existing or new)

`new` marks a test this requirement adds; everything else is an existing test cited by file and title. File keys: **C** `commands.integration`, **CC** `concurrency.integration`, **CN** `consumers.integration`, **E** `events.integration`, **P** `payouts.integration`, **PS** `provider-sweep.integration`, **PW** `provider-webhook.integration`, **R** `reconcile.integration`, **S** `sweep.integration` (all `domains/commerce/src/application/commands/`); **AR** `apps/api/src/commerce-routes.integration`, **WH** `apps/api/src/payments-webhook.integration`, **WC** `apps/api/src/payments-webhook-commerce.integration`; **PF** the new `proofs.integration`; **M** the new `apps/api/src/commerce-matrix.integration`.

### 4.1 Provider failure at each mutating step

| Step | Declined | Unavailable | Rejected | Unknown outcome | Invalid response |
| --- | --- | --- | --- | --- | --- |
| Authorize | C "a declined authorization moves to AUTH_FAILED" | R "an authorization the provider did not take (PROVIDER_UNAVAILABLE) is never sent again" | PF new | C "a provider timeout ... leaves the payment pending with one reconciliation item" | PF new |
| Adjust (raise) | C "a declined raise writes nothing" | PF new | PF new | PF new | PF new |
| Capture | E "PAYMENT_CAPTURE_FAILED with RECONCILIATION_EXCEPTION_CREATED" | S "a capture the provider did not take stays open" (via the sweep; PF new for the advance) | PF new | PF new | PF new |
| Refund | none built (a declined refund stays `REQUESTED`, OD-COM-003-03) | PF new | PF new | PF new | PF new |
| Release payout | P "a declined release fails the payout" | P "a call the provider did not take opens one item" | PF new | P "an unknown outcome opens one item" | PF new |
| A wrong amount | C "the provider answering another amount ... reaches a person"; R "a read that finds another amount does not settle" | | | | |
| A timeout past the request deadline | AR "review round 2, D: the first attempt outlives its deadline" | | | | |

### 4.2 Webhooks, events, replays and concurrency

| Case | Test |
| --- | --- |
| Duplicate webhook | WH "a verified delivery is applied once ... a repeat is a duplicate"; WH "a redelivered event runs no hook"; PW "a webhook repeating an answer already applied ... is ALREADY_APPLIED" |
| Re-signed webhook | WC "a resend and a re-signed changed body record nothing more"; WH "a bad or missing signature is refused" |
| Out-of-order webhook | PW "a webhook ahead of its call is HELD"; PS "a fact held at receipt joins once its call answered"; PW "PC-9: an answer disagreeing with an early webhook already applied reaches a person"; PW "review MAJOR-1" (three orders); PS "the oldest fact first" |
| Malformed or mismatched webhook | WH "a verified but malformed payload is WEBHOOK_PAYLOAD_INVALID"; PW "a hand-built or mismatched delivery is refused before any write" |
| Duplicate event delivery | CN "duplicate deliveries change nothing"; CN "a close before its open holds nothing"; CN "a conflicting copy ... throws for an operator" |
| Replayed command (same key) | AR "authorizePayment ... once per key"; C "review round 2, A: a replay never re-sends"; P "a replayed key whose first advance stopped ... never re-sends it" |
| Concurrent create, authorize, advance | CC (three tests) |
| Concurrent capture, refund, payout release, capture advance | PF new (D-9) |
| Concurrent staff READs | R "review M2: two staff READs at once open exactly one item" |
| Concurrent sweeps | PS "review M-1: two runs at once read an unknown call once" |

### 4.3 Policy, audit, fallback, authorization, secrets

| Case | Test |
| --- | --- |
| No active fee, refund or release version refuses | C "with no active fee policy the capture is refused"; C "with no active refund policy every refund is refused"; P "no active commerce.payout-release version: nothing is eligible"; AR (capture, refund) |
| Each decision records name and version | C "the fee split is computed from the version the ask took" (capture split); PF new (capture intent and audit, refund audit (F-1), evaluate and release audit) |
| Placeholder version or another policy's decision refuses | PF new (D-10) |
| Version changes between authorization and capture | C "the fee split is computed from the version the ask took" (after the ask); PF new (between authorization and the ask; withdrawn between them) |
| Fallback: unknown payment | R "a timeout, a bound read, then a staff confirmation"; PF new (audit actor, reason, before, after); M new (over HTTP, as the named person) |
| Fallback: reconciliation mismatch | PW "Part 2: ResolveReconciliationItem closes an unlinked conflict item"; PF new (amount mismatch closed, audit shape) |
| Fallback: failed payout | P "ResolveReconciliationItem refuses a payout item while its release intent is open, and closes it once resolved"; PF new (audit shape) |
| Fallback: refund request | C "a staff refund of part of the capture ... with the reason audited"; PF new (before, after, policy version) |
| Fallback: dispute | Part 2 (section 0) |
| Confirmer is never the payer or a payee member | R "the payer and a member of the payee company may not confirm"; PW "Part 2: the payer and a member of the payee company may not confirm a webhook-settled fact"; P "a member of the payee company cannot release its own payout"; C "the payer may not press charge" |
| Staff, two factors, recent sign-in on every money action | M new (D-7) |
| Every route against every actor | M new |
| No card number, credential or provider secret in logs, events or audit | M new (D-12); AR asserts the payment answers and events carry no reference |
| Jobs: terminal failure and escalation | S "review MAJOR-2: an intent the sweep cannot advance is handed to a person"; PS "review m-6: a write conflict is decided once more, then handed to a person"; PS "a read the provider cannot answer is recorded and spaced"; PS "a fact still held waits within the margin, then is handed to a person" |

## 5. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| The matrix passes for every route; every refusal returns the non-participant answer where required | M (15 routes x 16 kinds, the inventory, the one-answer rule) |
| No retry, replay or concurrent request creates a second authorization, capture, refund or payout | CC, PF concurrency (D-9), the replay rows of 4.2, the "second advance calls nothing" assertion of every D-8 cell |
| An unknown outcome is never reported as success in the API, the event stream or the audit | PF D-8 cells (no success fact, no success state, the advance's kind is never `APPLIED`); M fallback journey (the answer stays pending until the person confirms) |
| Each exception kind is resolved by the fallback through commands only | PF fallback tests and M fallback journey; dispute in Part 2 |
| No log line, event or audit row contains a card number, payment credential or provider secret | M secret scan |
| Hand-off FIX-COM-003: who captures, refunds and releases is staff with the money-action sign-in | M (D-7) |
| Hand-off FIX-COM-006: the confirmer is staff with a recent step-up, never the payer or a payee member | M (D-7, reconcile and resolve rows); R and PW tests cited |

## 6. Findings and the small fixes the tests force

Filled in as the battery runs. A fix is its own commit, named for what it fixes.

## 7. Break-by-hand table

Filled in after the build.

## 8. Open items registered

Filled in after the build (`docs/execution/wave-6/founder-decisions-needed.md`).

## 9. Completion record (Part 1)

Filled in after the build.
