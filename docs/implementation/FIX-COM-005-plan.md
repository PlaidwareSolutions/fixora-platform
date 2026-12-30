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
| Routes | `apps/api/src/routes/commerce.ts` declares **14** routes: six payer routes on the caller's own user resource (`createPayment`, `getPaymentStatus`, `getPayment`, `getRefund`, `authorizePayment` and `adjustAuthorization`, the last two with a sign-in within 15 minutes) and eight staff routes under `/manage` (`capturePayment`, `refundPayment`, `reconcilePayment`, `resolveReconciliationItem`, `evaluatePayoutEligibility`, `releasePayout`, `getPayoutAsStaff`, `getPaymentAsStaff`; every staff POST is a power action through `staffAccess(..., { powerAction: true })`). The provider webhook route (`/webhooks/payments/<provider>`) takes no actor: it is signature-verified and covered by the webhook suites |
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
| D-3 | Inventory | The matrix rows equal `commerceRoutes(stub)` exactly: operation id, permission key, method, and `/manage/` for staff rows. A 15th route without a row, or a row for a vanished route, fails | A count only |
| D-4 | Nothing written | A fingerprint of the fixture's own records, equal before and after each row's deny sweep: the work order's payments (state, version), their authorizations, captures, refunds, fee splits, intents, reconciliation items and `aggregate_operations`, the audit rows and outbox events naming the payment, and the provider call count of the scripted fake | Table-wide counts |
| D-5 | Enumeration resistance | Within a row every 403 is one answer byte for byte (status, error block, content type, cache policy, replay header), equal to a stranger's answer on an unknown payment; on payer rows an unknown payment or work order answers the same. Staff are told `..._NOT_FOUND` for an unknown id (FIX-COM-002 D-20), so the unknown-id comparison is skipped on staff rows | Status-only checks |
| D-6 | Allowed answers over HTTP | The harness composes the scripted provider and the real Trust & Risk with the Commerce policies declared and **no active version** (as every environment today), so an allowed call is either a success (create 201, reads 200, authorize and adjust 202, staff reads 200) or the **specified refusal after authorization passed** (capture and refund 409 `COMMERCE_POLICY_NOT_CONFIGURED`; evaluate and release 404 `COMMERCE_PAYOUT_NOT_FOUND`, because no payout can exist over HTTP while nothing creates one, G-COM-002-6; reconcile and resolve the command's own answer on the fixture). The money paths with active test versions and seeded payouts are proved at the domain level (D-8 to D-11) | Activating fixture versions in the HTTP harness (a second copy of what the domain suites prove, through four Trust & Risk lifecycle steps per policy). **Changed 2026-12-24 for the payout rows only:** a payout that does not exist answered 404 to every member of staff, which hid who is refused. Those rows now run last, activate test versions of the fee and the release rule, and use a real payout made by Commerce's own consumer and job |
| D-7 | Staff power actions (ADR-0014; OD-W6-08) | Every staff POST row refuses staff one factor (401 `AUTH_MULTI_FACTOR_REQUIRED`), staff too old (401 `AUTH_SESSION_TOO_OLD`) and staff stale (401 `AUTH_RECENT_SIGN_IN_REQUIRED`) before anything is written; the two staff reads accept staff stale. `authorizePayment` and `adjustAuthorization` refuse payer stale the same way; the payer's reads and `createPayment` accept it. Staff payee member: `resolveReconciliationItem` refuses with the non-participant answer (FIX-COM-002 Part 2); capture and refund pass authorization (OD-COM-002-03 placeholder B: no payee check on capture or refund) | Checking only the route declaration (the matrix proves the pipeline behaviour) |
| D-8 | Provider failures at each mutating step (section 17; ADR-0019 PC-5) | One table-driven battery over **five steps** (`AuthorizePayment`, `AdjustAuthorization`, `CapturePayment`, `RefundPayment`, `ReleasePayout`) and **four failure codes** (`PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_INVALID_RESPONSE`). Each cell: the provider is called once; nothing reaches its success state; no success fact is handed over (no `PAYMENT_AUTHORIZED`, `PAYMENT_CAPTURED`, `REFUND_COMPLETED` or `PAYOUT_RELEASED`); exactly one reconciliation item of the expected kind (`PROVIDER_NOT_APPLIED` for unavailable and rejected, `PROVIDER_OUTCOME_UNKNOWN` for unknown and invalid); a second advance on the replay path (`afterReplay`, `noResend`) calls nothing and opens no second item; a default advance may re-send a call the provider did not take under the same operation id (O-1). **Cells already proved elsewhere are not run again** (coverage table, section 4) | Running all 20 cells (duplicates five existing tests) |
| D-9 | Concurrency (section 13) | Two `CapturePayment` at one version: one intent, one call, the other a version conflict with nothing written. Two `RefundPayment` at one version: one refund row, one call. Two `ReleasePayout` at one version: one release intent, one call. Two advances of one capture intent at once: one call, one capture row | Locks asserted by reading SQL (behaviour is what matters) |
| D-10 | Policy evidence (section 14) | Every decision keeps the policy name and version: capture (intent, audit row, fee split), refund (audit row; see F-1), evaluate and release (audit rows and the release intent). A missing version refuses before any write (existing). **A placeholder version refuses**: a decision whose version label is not `v<n>` with n at least 1 (`v0`, `draft`, `PLACEHOLDER`, empty) or that names another policy is refused (`COMMERCE_PORT_UNAVAILABLE`, retryable) with nothing written and nothing asked, on capture, refund and evaluate. **A version that changes between authorization and capture**: the capture uses and records the version active when it is asked; a version activated after the ask does not change its split (existing); a version withdrawn between authorization and capture refuses the capture with nothing written | Asserting policy rows in Trust & Risk tables (Commerce keeps its own evidence; Trust & Risk's decision log is that domain's proof) |
| D-11 | The fallback (OD-W6-08 option A; requirement step 3) | Each exception that exists today is resolved through Commerce commands by a staff person, and each resolution's audit row carries the actor, the reason, `before` and `after`: (1) **unknown payment**: an authorization with an unknown outcome, a staff `READ` and a staff `CONFIRM` (`payment.reconcile.read`, `payment.reconcile.confirm` with `confirmed_by_user_id`); (2) **reconciliation mismatch**: an answer with another amount than asked, closed by `ResolveReconciliationItem` (`payment.reconciliation-item.resolve`); (3) **failed payout**: a release the provider did not take, its item closed by `ResolveReconciliationItem` (a `FAILED` payout's retry is Part 2) (**changed 2026-12-24, G-COM-005-9:** the item can no longer be closed while the payout is stuck, and no command resolves such a payout yet); (4) **refund request**: `RefundPayment` with a reason (`payment.refund`). The same unknown-payment journey runs once over HTTP as the named person, with the staff refusals of D-7 shown on the same calls. **Dispute**: Part 2 (section 0) | An Operations screen (OD-W6-08 option B, before real money; FIX-OPSW-008) |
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
| `authorizePayment` | `payment.authorize` (+ recent sign-in) | payer | 202 |
| `adjustAuthorization` | `payment.authorize` (+ recent sign-in) | payer | 409 `COMMERCE_PRECONDITION_NOT_MET` (no approved scope change on the fixture) |
| `capturePayment`, `refundPayment` | `payment.capture`, `payment.refund` (power) | staff, staff payee member | 409 `COMMERCE_POLICY_NOT_CONFIGURED` |
| `reconcilePayment` | `payment.reconcile` (power) | staff | 202 (a `READ` of an unknown authorization; the payee check guards `CONFIRM` and, since G-COM-005-13, `READ` too, proved in the D-11 journey) |
| `resolveReconciliationItem` | `payment.reconcile` (power) | staff | 404 `COMMERCE_RECONCILIATION_ITEM_NOT_FOUND` (unknown item) |
| `evaluatePayoutEligibility` | `payout.evaluate` (power) | staff, staff payee member | 200, on a real payout |
| `releasePayout`, `retryFailedPayout` | `payout.release` (power) | staff; never a member of the payee company | 202, on a real payout |
| `reconcilePayout` | `payment.reconcile` (power) | staff; never a member of the payee company, not even to `READ` | 202, on a real payout whose answer was lost |
| `getPaymentAsStaff`, `getPayoutAsStaff` | `payment.staff-read` | staff, staff stale, staff payee member | 200, the payout a real one |

Observed on the first run and fixed in the suite: every cell of the table holds (section 9). A stale sign-in on a recent-sign-in row is refused before authorization (401 `AUTH_RECENT_SIGN_IN_REQUIRED`) whoever the caller is.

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
| Replayed command (same key) | AR "authorizePayment ... once per key"; AR "capture, refund, release and retry: the same key replayed over HTTP ..."; C "review round 2, A: a replay never re-sends"; P "a replayed key whose first advance stopped ... never re-sends it" |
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
| Fallback: failed payout | P "ResolveReconciliationItem refuses a payout item while its release intent is open, and closes it once resolved"; PF new (audit shape). **Since 2026-12-24 (G-COM-005-9)** PF, "a failed payout release", proves the opposite for a payout Stripe did not take: the item stays open, and **no command resolves it yet**. A payout that Stripe named, by its answer or a report, can be read and confirmed (`G-COM-005-9-read-stuck-plan.md`) |
| Fallback: refund request | C "a staff refund of part of the capture ... with the reason audited"; PF new (before, after, policy version) |
| Fallback: dispute | Part 2b (section P2b-2) |
| Confirmer is never the payer or a payee member | R "the payer and a member of the payee company may not confirm"; PW "Part 2: the payer and a member of the payee company may not confirm a webhook-settled fact"; P "a member of the payee company cannot release its own payout"; C "the payer may not press charge" |
| Staff, two factors, recent sign-in on every money action | M new (D-7) |
| Every route against every actor | M new |
| No card number, credential or provider secret in logs, events or audit | M new (D-12); the worker's payment jobs, run with the scripted provider, in `apps/worker/src/commerce-events.integration.test.ts` "FIX-COM-005 D-12"; AR asserts the payment answers and events carry no reference |
| Jobs: terminal failure and escalation | S "review MAJOR-2: an intent the sweep cannot advance is handed to a person"; PS "review m-6: a write conflict is decided once more, then handed to a person"; PS "a read the provider cannot answer is recorded and spaced"; PS "a fact still held waits within the margin, then is handed to a person" |

## 5. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| The matrix passes for every route; every refusal returns the non-participant answer where required | M (14 routes x 16 kinds, the inventory, the one-answer rule) |
| No retry, replay or concurrent request creates a second authorization, capture, refund or payout | CC, PF concurrency (D-9), the replay rows of 4.2, the replay-path advance of every D-8 cell, which calls nothing (O-1) |
| An unknown outcome is never reported as success in the API, the event stream or the audit | PF D-8 cells (no success fact, no success state, the advance's kind is never `APPLIED`); M fallback journey (the answer stays pending until the person confirms) |
| Each exception kind is resolved by the fallback through commands only | PF fallback tests and M fallback journey; disputes in Part 2b (section P2b-2). **Not met (2026-12-24).** A stuck payout whose answers disagree can be read at Stripe and confirmed (`G-COM-005-9-read-stuck-plan.md`, way 1). Still open: a payout unclear after 24 hours (way 2, not built), and three endings no command resolves: Stripe paid another amount, two payouts of one request are both paid, or a reported payout cannot be found at Stripe |
| No log line, event or audit row contains a card number, payment credential or provider secret | M secret scan (payments and payouts); the scan of the worker's payment jobs run with the scripted provider (`commerce-events.integration.test.ts`) |
| Hand-off FIX-COM-003: who captures, refunds and releases is staff with the money-action sign-in | M (D-7) |
| Hand-off FIX-COM-006: the confirmer is staff with a recent step-up, never the payer or a payee member | M (D-7, reconcile and resolve rows); R and PW tests cited |

## 6. Findings and the small fixes the tests force

| ID | Finding | What was done |
| --- | --- | --- |
| F-1 | **Real gap, fixed.** `RefundPayment` evaluated `commerce.refund` and dropped the decision: the refund's audit row named no policy and no version (section 14; requirement "each decision records the policy name and version"). Capture, evaluate and release already kept theirs | Commit "FIX-COM-005 fix: a refund's audit row keeps its policy name and version (F-1)": the `payment.refund` row's `after` now carries `refund_policy_name` and `refund_policy_version`. Test: PF "capture keeps the fee policy name and version ...; refund on its audit row (F-1)" |
| F-2 | **Real gap, fixed.** `reconcilePayment` answers 200 for a `CONFIRM` (its own contract description says "CONFIRM (200)"), but the contract declared only `202`, so every `CONFIRM` answer failed its response schema (`ResponseSchemaMismatch` in the harness, which checks every answer). No HTTP test had confirmed before | Commit "FIX-COM-005 fix: reconcilePayment declares the 200 its CONFIRM answers (F-2)": a `200` response with `PaymentCommandResponse` added to `contracts/api/openapi.yaml` (an addition, not a break), `contracts:generate` run (`openapi.json`, the API client's operations). Test: M "D-11 over HTTP ..." |
| G-1 | **Gap, registered (G-COM-005-1), not fixed.** OD-W6-08 option A says every money action carries a reason; `CapturePayment` takes none, so `payment.capture` is audited with the person, before, after and the fee version but no reason | A required `reason` changes the published request (a breaking contract change) and every capture call site; registered for the lead before FIX-OPSW-008 and before any fee version is activated |
| O-1 | Observation, by design. A call the provider did not take (`PROVIDER_UNAVAILABLE`) on adjust, capture or refund is re-sent by a later default advance under the **same** operation id (the provider's idempotency key, ADR-0019 PC-1); the replay path (`afterReplay`, `noResend`) and the sweeps never re-send, and only a person's `READ` does (FIX-COM-002 D-4). The D-8 cells assert the replay path sends nothing | Asserted as built |
| O-2 | Observation, as placed by OD-COM-002-03 (placeholder B). A staff member who belongs to the payee company passes authorization on capture, refund, evaluate and `READ`; `CONFIRM`, `ResolveReconciliationItem` and `ReleasePayout` refuse them with the non-participant answer | Asserted as built (matrix rows and the D-11 journey); the owner's answer to OD-COM-002-03 covers capture and refund |
| O-3 | Observation. Of the five steps only authorize, capture and release have a declined path; a declined refund stays `REQUESTED` and a declined raise keeps the earlier hold (OD-COM-003-03). Disputes, payout creation and `RetryFailedPayout` are Part 2 (section 0) | Recorded |
| O-4 | Observation. OD-W6-08's "named engineer" is a role holder; the repository names no person (it is public). Who holds `platform_admin` in each environment is the owner's record | Recorded |

## 7. Break-by-hand table

Each rule was broken once in the source by a script, the named test run on PostgreSQL 16, the file restored with `git checkout` (and the Commerce package rebuilt where the API suite reads its build); the tree was clean afterwards. 7 of 7 failed as they must.

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | The refund's audit row drops its policy version (F-1) | PF "capture keeps the fee policy name and version ...; refund on its audit row (F-1)" |
| B2 | Any version label passes (`v?[0-9]*`: `v0`, empty, `v01`) | PF "a decision whose version is "v0" / "" / "v01" refuses capture, refund and evaluation" |
| B3 | A decision about another policy is accepted | PF "a decision about another policy refuses ..." (strengthened during the break: the other policy's values would pass as a fee rate, so only the name check refuses) |
| B4 | Staff POSTs are not power actions (no recent sign-in) | M "capturePayment (payment.capture): 16 actor kinds" (the staff stale and payer stale cells) |
| B5 | A member of the payee company may resolve a reconciliation item | M "resolveReconciliationItem (payment.reconcile): 16 actor kinds" |
| B6 | A command's non-participant refusal is no longer mapped to the Authorizer's deny | M "createPayment (payment.create): 16 actor kinds" |
| B7 | The authorize audit row carries the payment method reference | M "D-12: no audit row, outbox event or log line holds ..." |

## 8. Open items registered

In `docs/execution/wave-6/founder-decisions-needed.md`: **G-COM-005-1** (a capture records no reason; lead item under OD-W6-08 option A). Part 2's cases (section 0) wait on G-COM-002-6, G-COM-002-8, OD-COM-003-03 and G-COM-004-7, all registered already. Nothing else is open; no founder, legal or commercial value was invented (every policy value in the suites is a test value).

## 9. Completion record (Part 1)

**Deliverable:** test evidence plus F-1 (source) and F-2 (contract). No route, event, permission, screen or migration added; no ADR.

| Suite | File | Tests |
| --- | --- | ---: |
| HTTP matrix: 14 routes x 16 actor kinds (224 cells), the inventory, the D-11 fallback journey as the named person, the D-12 secret scan | `apps/api/src/commerce-matrix.integration.test.ts` | 18 |
| Failure battery (16 new cells of D-8), concurrency (D-9: capture, refund, payout release, each with a raced advance), policy evidence (D-10: name and version kept, six placeholder labels, another policy's decision, a version changing between authorization and capture), fallback audits (D-11: unknown payment, mismatch, failed payout release, refund request) | `domains/commerce/src/application/commands/proofs.integration.test.ts` | 33 |

Test support: `World.decisionOverrides` in `application.test-support.ts` (the stand-in's decision may name a placeholder version or another policy).

**Suites run (2026-12-01, PostgreSQL and Redis local, one at a time):** Commerce unit 563 passed, Commerce integration 282 passed (17 files), payments unit 72, payments integration 36, `apps/api` unit 1497, `apps/api` integration files touched or adjacent (`commerce-matrix` 18; `commerce-routes`, `payments-webhook-commerce`, `payments-webhook` 18), `tests/architecture` 287, `platform/api-contract` 77; `contracts:validate` OK (346 operations, artefacts current, baseline compared). Build of platform, domains, packages, then apps: OK. Prettier clean on the changed files. No migration, so no `db:validate`.

**Acceptance criteria (Part 1):** the matrix passes for every route with the one non-participant answer (met); no retry, replay or concurrent request creates a second authorization, capture, refund or payout (met for every built step; payout creation is Part 2); an unknown outcome is never reported as success in the API, the handed-over events or the audit (met, D-8); each exception kind that exists is resolved by the fallback through commands only (met for unknown payment, mismatch, failed payout release and refund request; dispute and a `FAILED` payout's retry are Part 2); no log line, event or audit row holds a card number, payment credential or provider secret (met, D-12); the money-action staff sign-in (met, D-7); the confirmer independence (met, D-7 and D-11). **FIX-COM-005 stays IN PROGRESS** until Part 2.

## 10. Review round 1 (independent HIGH review: APPROVED with findings; all six fixed)

| # | Finding | Fix |
| --- | --- | --- |
| R1 | MEDIUM, flake risk: a fixed 300 ms sleep after the staff `READ` in the D-11 journey | Replaced by a bounded wait until the call record (`platform.payment_provider_calls`) holds the bound read's settlement (`SUCCEEDED`, `settled_by` set) |
| R2 | D-4 claimed the fingerprint holds the scripted provider's call counts; it did not | The fingerprint now holds every method's `callCount`. Broken by hand (B8 below) |
| R3 | The placeholder-version test named evaluation but did not run it | Each label now also evaluates a seeded payout: `COMMERCE_PORT_UNAVAILABLE`, the payout `NOT_ELIGIBLE` at its version, no audit row |
| R4 | Allowed cells answered with a refusal (status 400 or more) were not fingerprinted | Each such call is fingerprinted before and after: the specified refusal writes nothing |
| R5 | D-8 said "a second advance calls nothing" without its limit | Narrowed to the replay path (`noResend`), pointing to O-1 |
| R6 | NIT: the new 200 description carried ticket history | The description says only what the answer means; `contracts:generate` run |

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B8 | `AuthorizePayment` touches the provider (a status read) before its own checks, for every caller | M "authorizePayment (payment.authorize): 16 actor kinds" (the deny fingerprint's provider call counts) |

---

# Part 2a: the payout cases that are now built (2026-12-02)

## P2-1. What changed since Part 1

Section 0 listed four Part 2 items. Two are built on `main`: payout creation (FIX-COM-002 Part 4) and `RecordPayoutStatus`, `PAYOUT_PAID` and the payout sweep (FIX-COM-002 Parts 5 to 8), with the `EvaluatePayouts` job (Part 9). Two still wait on the owner: `RetryFailedPayout` (OD-COM-003-03) and disputes (G-COM-004-7, OD-W6-13). This part maps the built cases to tests and adds the cells no existing test held. FIX-COM-005 stays IN PROGRESS.

## P2-2. Coverage: case to test

File keys as in section 4, plus **PCR** `payout-creation.integration`. `new` marks a test this part adds (each title starts "FIX-COM-005 Part 2").

| Case | Test |
| --- | --- |
| Payout creation: who may run it | No route exists. The job runs under `commerce.reconcile-provider-facts` only; PCR "the fee the provider shows is recorded and the payout is created NOT_ELIGIBLE, once" holds the system actor on the audit row |
| Payout creation: policy version | The share comes from the fee split recorded at capture with its policy name and version (PF D-10); creation reads no policy |
| Payout creation: idempotency | PCR "... created NOT_ELIGIBLE, once" (a second run reads nothing); PCR new "two replicas reading one capture at once record one fee and create one payout" |
| Payout creation: failure cells | PCR "a provider failure writes nothing ..."; "a capture that still fails past the margin goes to a person"; "a provider record showing another amount ..."; "a payee share that does not exceed the fee ... (F-6)"; "with no provider composed nothing is read" |
| Evaluation by the job: one hold | P "Part 9" (five tests); P new "two replicas evaluating at once hold a payout once"; P new "the job and a person evaluating at once hold a payout once" |
| Duplicate payout webhook | P "created, then paid ..." (the same reports again are `ALREADY_APPLIED`); P new "one delivery redelivered is a duplicate; two reports of one release at once apply it once" |
| Re-signed payout webhook | Held before Commerce, for every subject: WC "a resend and a re-signed changed body record nothing more"; WH "a bad or missing signature is refused" |
| Out-of-order payout webhook | P "a paid report before the release is applied goes to a person ..."; P "Part 7: the created report ahead of its call: held, then applied ..."; P "Part 7: a paid report held ahead of the release ..." |
| A lost release answer settled by a person | P "Part 8: READ then CONFIRM ..."; "READ of a declined payout, then CONFIRM: FAILED"; "a read that settles nothing ..."; P new "two staff confirming one read-settled release at once apply it once" |
| The confirmer is never the payer or a payee member | P "Part 8: refusals ..."; M row `reconcilePayout` |
| The payout sweep: terminal failure and escalation | P "Part 6: a release whose after-commit step never ran ..."; "a call still PENDING past the margin goes to a person ..." |
| Staff, two factors, recent sign-in on `reconcilePayout` | M the eighteenth row (FIX-COM-002 Part 8) |

## P2-3. Still Part 2 (blocked)

| Item | Waits on |
| --- | --- |
| ~~`RetryFailedPayout`~~ | Built 2026-12-02 by FIX-COM-002 Part 10 (owner decision). Its cases: a person retries through a command, audited (P "Part 10: the retry asks again ..."); concurrent retries (P "Part 10: two staff retrying at once ..."); the matrix row `retryFailedPayout` |
| ~~Dispute events and `ResolveDispute`~~ | Built 2026-12-02 by FIX-COM-002 Part 12 (owner decision). Its cases: Part 2b below |
| A pending release never reported on | G-COM-002-10 (built 2026-12-24, FIX-COM-002 plan Part 13, with its tests) |

# Part 2b (2026-12-24): disputes

## P2b-1. Scope

FIX-COM-002 Part 12 built disputes. The provider's verified webhook opens a dispute and records its outcome. **No `ResolveDispute` staff command exists.** The owner's record of 2026-12-02 describes one ("a staff command that records the provider's outcome"); recording the outcome from the provider's report instead departs from those words (FIX-COM-002 plan P12-D1). The dated note on [the owner record](../01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md) states the difference. Staff close the `DISPUTE_OPENED` and `DISPUTE_CLOSED` items with `ResolveReconciliationItem` and a reason. The payment stays `DISPUTED`, which has no exit (OD-COM-003-03).

This part adds tests only; no product source changes. It found one gap (G-COM-005-2) and one weakness (G-COM-005-3), both registered. FIX-COM-005 stays IN PROGRESS (P2b-5).

## P2b-2. Coverage: case to test

**D** is `dispute-facts.integration`; **M** is `commerce-matrix.integration` (`apps/api`), its "Part 2b over HTTP" journey unless a row says otherwise. New titles in D start "FIX-COM-005 Part 2b" or "G-COM-005-2".

| Case | Test |
| --- | --- |
| Authorization: who may report | M a wrong signature is refused (401) and writes nothing |
| Authorization: who may close the item | M every other actor kind is refused on a real `DISPUTE_OPENED` item, with nothing written; D a payer, a payee member, the system actor and a blank reason are refused |
| Duplicate and re-signed webhook | D one delivery redelivered, or its changed body under the same event id, is a duplicate; M the same over HTTP |
| Two reports at once | D two reports of a new dispute; two closings with the same or another outcome; two different disputes on one payment (one recorded, the other reaches a person). M two closings at once. Since G-COM-005-3 every report must be accepted on its first delivery: any refusal fails the test |
| Racing a staff command | D a refund request; D a payout release (in practice the release is asked first); D a payout already held is refused once the dispute is recorded (`DISPUTE_RECORDED`) |
| Out of order | D reports after the closing never reopen the dispute; M a late update is kept and changes nothing else |
| Before the capture is recorded | D "G-COM-005-2": the payout is refused at once and the next sweep joins the dispute (its section below) |
| On a refunded payment | D partly and fully refunded: nothing moves and a person gets the report |
| Unknown is never success | D a report whose outcome is not `CONFIRMED` opens and closes nothing and reaches a person. A webhook report has no "unknown" outcome of its own; the unknown provider calls are Part 1's cells |
| Resolved through commands only | D only a person outside the job closes an item, once, and the provider is never called; M staff closes the opening item over HTTP, audited |
| No card data or provider secret | M the D-12 scan of audit rows, events and log lines, run inside the journey (with a dispute) and on its own; it refuses a dispute reference (`dp_...`). The journey also checks the staff and payer answers |

## P2b-3. Key rules broken by hand

Each was broken once, caught by a named test, and restored.

| Break | Caught by |
| --- | --- |
| The duplicate guard is removed | D duplicate |
| Another outcome for a resolved dispute is treated as already applied | D two closings at once |
| A late report reopens the dispute | D after the closing |
| The payee-member check is removed | D only a person outside the job; M |
| The provider's reference is written in the dispute's audit row | M the journey's own scan |
| An unconfirmed report is accepted | D not confirmed |
| A losing report throws a `TypeError` in place of a database refusal | D two different disputes at once (before G-COM-005-3; no report loses now) |
| A payout ignores a recorded dispute | D a payout already held |

## P2b-4. Two simultaneous reports usually deadlock (G-COM-005-3)

This is the usual result of two simultaneous reports about one payment, not a rare one. Recording the provider event takes a shared lock on the payment through its foreign key. Saving the payment then needs a stronger lock, because the statement sets `provider_payment_reference`, which is part of a unique key. Each receipt waits for the other, and PostgreSQL ends one.

That request is answered 503 and its receipt rolls back whole. Nothing is applied twice. The report is lost **unless the provider delivers it again**, so correctness rests on the provider's redelivery. Registered as G-COM-005-3; it blocks live keys. The remedy (lock the payment first) is a pull request of its own.

## P2b-5. Why FIX-COM-005 is not DONE

- Its dependencies FIX-COM-002 and FIX-COM-004 are IN PROGRESS.
- G-COM-005-2: a dispute reported before its capture is recorded does not stop the payout. Built in its section below.
- G-COM-005-3: two simultaneous reports rely on the provider's redelivery. Built in its section below.
- G-COM-002-10: a release answered `PENDING` and never reported on could not be settled. Built, with its tests, in FIX-COM-002 plan Part 13.
- G-COM-005-1: a capture records no reason, though OD-W6-08 option A asks one of every money action. Built in the next section.
- ~~The changes made after the independent review of 2026-12-24 have not been reviewed again.~~ Reviewed and approved since. **The current list is in the next part, "Completion evidence".**

# Completion evidence (2026-12-25)

**FIX-COM-005 is not DONE.** This part lists the proof of each of the 7 acceptance boxes. **5 are ticked, 2 stay open** (2 and 4). Boxes 2 and 4 were read again from the code on 2026-12-25, at `main` `ca8906cba` (#858 and #863 included; joined since with `2a9f95abd`, which changes no Commerce rule, and with `5f62fca9a`, whose #898 only holds a payout back in more cases; and with `c90e55dd0`, which brings #826 and #850: their rows below were checked against it; then with #900, #905 and #927, on `main` since, and with #869, which must merge before this reading does; and on 2026-12-27 with `1c49cef4d`, whose only change of a Commerce rule is #925 (G-COM-002-28): it keeps a second customer record or company account and tells a person, and sends no money); the others were read at `dcf42524a` and for each change since. An earlier version said that 6 were ticked while the requirement's file had 4: box 7 was proven and not ticked there, and box 2 is open for the reason below.

File keys are those of sections 4 and P2-2, plus **D** `dispute-facts.integration`, **RR** `report-races.integration`, **CR** `capture-retry.integration`, **UH** `untaken-hold.integration`, **UI** `unmatched-items.integration`, **WE** `apps/worker/src/commerce-events.integration`, **CL** `closed-charge.integration`, **CF** `closed-refund.integration`, **RF** `refund-retry.integration`, **RA** `refund-always-sent.integration`, **WH** `wrong-hold.integration`, **SR** `second-request.integration`, **CU** `customer-record.integration` and **PA** `payee-account.integration`.

**Checks of this reading:** in pull request #781, on its exact head. Earlier runs follow.

**Run at `bdb0326b4`:** the Commerce database suite (728), the API access matrix, Commerce routes and payout reads (42), the worker's Commerce events and jobs (32) and the Commerce unit tests (728). All passed. At `dcf42524a`, 10 rules were broken by hand once more, for the boxes and routes that are new since the last read: the permission of the two newest routes, a decline that is not proven, the close of a stuck payout's alert, two audited reasons, who may confirm on payments and payouts, and the confirmer in the audit row on both ways to confirm a payout. Every one was caught, and each was restored. Two more, for a charge whose answer is unknown: when the first answer is treated as "still waiting", PF "D-8 capture x UNKNOWN" fails. When a later look at the same unclear charge is, nothing failed at first; the same test now checks that the second look still says "unknown" and names the open alert, for every kind of call.

| # | Box | State | Proof, and what is missing |
| --- | --- | --- | --- |
| 1 | The matrix passes for every route | **Ticked** | M: "the inventory" holds the rows equal to the 33 routes, with permission, method and sign-in rule. One test per route runs all 16 kinds of caller: each refusal has its expected status and code, every 403 is the same byte for byte as a stranger's answer about an unknown payment, and nothing is written. A pull request that adds a route must add its row, or the inventory fails. The payout rows use a real payout, so allowed staff get a real answer, and a member of the paid company is refused on it. The same refusal is proven at the command (P "a member of the payee company cannot release its own payout"; P "Part 10", "refusals") |
| 2 | No second authorization, capture, refund or payout | **Open** | #910 and #912, which it waited for, are merged. It is ticked with their rows of the table "Box 2: rules that can meet" in the completing pull request (#1061). Everything else is proven. A second payout by a retry pressed before the first call has answered (G-COM-002-19, #837): P "a failure is reported while the call has not answered ...: no second payout is asked for or sent", and P "a lost call that was sent twice stays undecided". A second payout after an answer that contradicts a report was lost in a stop (G-COM-002-13 b, #815): P "a failure is reported while the repeat is out, and its answer "it was made" is saved but nobody is told: no retry, then one item from the sweep". A second hold, raise or refund while the first may still succeed is refused, at the request and again before the send (#803): `second-request.integration`, for each of the three. A charge: CR "at most one successful capture, in every order", with two staff at once and the send that races a report. Races: CC (two creations, two authorizations, two advances); PF "D-9" (two raises, two captures, two refunds, two releases); PCR "two replicas reading one capture at once"; P "two staff retrying at once"; RR for reports. Replays: AR "authorizePayment ... once per key" and "review round 2, D"; C and P "FIX-COM-004 Part 4" (a refund and a release replayed after their key was deleted); PF "D-8" (the replay path calls nothing). Over HTTP, a repeat with the same key answers the same and calls the provider once: AR "authorizePayment ... once per key" and AR "capture, refund, release and retry" |
| 3 | An unknown outcome is never success | **Ticked** | API: M "D-11 over HTTP" (the payer and staff read `AUTHORIZATION_PENDING` until a person confirms). Events and audit: PF "D-8", the unknown and invalid cells of raise, capture and refund, and the invalid cells of authorize and release: no success state, fact or audit row. The unknown answer of authorize: C "leaves the payment pending with one reconciliation item" and E "an unclear outcome". Of release: P "an unknown outcome opens one item". Of a second try of a charge: CR "an unknown second answer stops any third try". Disputes: D "a report the provider does not confirm opens and closes nothing" |
| 4 | Each exception kind is resolved through commands only | **Open** | See the next table |
| 5 | No card number, credential or provider secret in a log, event or audit row (a scan test) | **Ticked** | M "D-12" scans the audit rows and events of payments, and the API's log lines, for the test payment method, customer, payment and dispute references, for any run of 13 to 19 digits and for the shapes of a provider key and client secret. WE "FIX-COM-005 D-12: no audit row, event or worker log line of a payment or a payout holds a card number, a key or a provider reference" scans every audit row and event in its database, payouts and the item of an unmatched refund included, and every worker log line, after a provider error that carries such values. Also proven: `reason-text.test` (a reason with a card number is refused); `payment-entry.integration` and `payee-onboarding.integration` (no reference in their audit rows); UI "lists the item with neither a payment nor a payout" (nor in the row of its close); WE (every published event is valid against its closed schema). The payment jobs in WE run with the scripted provider: a hold read after a lost answer, a payout created and evaluated |
| 6 | Staff with the money sign-in capture, refund and release (hand-off FIX-COM-003) | **Ticked** | M, rows `capturePaymentV2`, `retryDeclinedCapture`, `refundPayment`, `releasePayout` and `retryFailedPayout`: one factor, a session that is too old and a sign-in of 20 minutes ago are each refused, and so are the payer, the company's administrator and `ops_agent`; nothing is written. **The second person:** for a disputed payout, D "G-COM-005-4: two people"; for a charge after a doubt, CR "OD-COM-002-05" |
| 7 | Who may confirm (hand-off FIX-COM-006) | **Ticked** | Refusals: M "D-11 over HTTP" and the rows `reconcilePayment` and `reconcilePayout`; R and PW (the payer and a member of the payee company may not confirm); P "who may ask, and when" and P "Part 8" (the same for payouts). The payment's audit row holds `confirmed_by_user_id` (M, R, PF, PW), and so does a payout's, on both ways to confirm (P). The box also names a transition record: `confirmedByUserId` lives there in memory only. The lead ruled on 2026-12-24 that the audit row is the durable record of who confirmed; the ruling is on `main` with #768, `docs/implementation/FIX-COM-002-plan.md`, row 24 of its evidence table. Nothing has to be built. The later confirmations bring their own refusals: CF "never the payer and never a member of the company being paid", CL the same, WH "never the payer, never a member of the company: neither may ask or confirm", P "never the payer or the payee company, only the read the person saw, only the version they saw". Who may ask for a check of the disputes: D "who may ask: never the payer or a member of the paid company; only for a disputed payment, at its version, with a reason", and the row `checkPaymentDisputes` of M |

## Box 2: rules that can meet

Since the box was first read, #795, #811, #814, #821, #823, #836, #858, #869, #877, #888, #900 and #905 each added a way to send money, or to let more money go out. This is every pair that can meet, with one test each. #826 adds no way to send money by itself: its check only lets the release rule pass, and one payout goes out (D "one payout is sent after a check, and a second release is refused"). #900 only stops sends, and #927 only tells people. The three marked **new** were missing and are added here; each was seen to fail with its rule taken out.

| Two rules that meet | Test |
| --- | --- |
| A second try of a charge, and a charge that was made after all | CL "a second try pressed while the provider was being asked: the send is stopped"; CL "once the record showed the charge, no second try is asked or sent, whatever a later read says" |
| Recording that charge, and a report of it | CL "a confirmation and a report of the same charge: recorded once, in either order" |
| A second try of a refund, and a new refund | RF "a new refund for the freed amount and the retry never take more than was charged" |
| A second try of a refund, and the first one paid after all | RF "a report that it was paid, committed after the retry was asked: the new refund is not sent"; CF "sent again already: the read of the first one stops the second before the send, and the first is recorded" |
| A refund asked anew (G-COM-002-23), and the first one paid after all | CF "one of 100.00 that staff asked for before is not sent once the first is recorded" |
| Any further refund beside an earlier one that is not recorded as paid (G-COM-005-13, 2026-12-29) | RC, all of `refund-checks.integration.test.ts`; over HTTP with a provider that counts the money: payment outage drills 17, 18 and 19 |
| Reading a refund that waits, and its send (2026-12-29) | RC "a READ never sends it, however often; SEND_AGAIN sends the same request once" |
| Recording a refund that was paid after all, and a new refund | **new:** CF "a confirmation and a new refund of everything that was free before: never more than was charged" |
| Withdrawing a refund, and its send | RF "a withdraw racing the send that Fixora stops: either order ends with nothing sent and nothing counted twice"; RF "the send holds the request first: the withdraw waits and is refused, the refund is sent once" |
| Withdrawing the second refund, and sending the first one again | **new:** RF "the second one withdrawn, or being withdrawn: the first, reported as paid, is not sent again either" |
| Ending a wrong hold, and a new card | **new:** WH "a confirmation and a new card at once: a new hold is asked for only once the wrong one ended" |
| Ending a wrong hold or holding a new card, and a dispute of that hold | WH "G-COM-005-27: a dispute names the hold %s (own answer lost: %s): the payment cannot end, no new card, and its alert stays"; WH "G-COM-005-27: the dispute comes after the new card was entered and before it is sent: nothing is held" |
| A payout sent again under its own id, and one started again | P "started again, then the provider is too busy: the new request may only be sent again under its own id, and one payout goes out"; P "too busy, sent again under the same id, then refused: the first send may have arrived, so it is not started again" |
| A payout started again, and the old send | P "the old request is just being claimed when Fixora withholds it and staff start again: the old send is stopped, one payout goes out" |
| A payout read as failed, and then retried or started again | P "confirmed failed, then the retry is refused: another person may start it again, until a report says it was paid"; P "confirmed failed, then a report says it was paid: a person is told and nothing is sent again" |
| A payout retried after every attempt was answered and it was reported failed (#869), and any report about it | P "G-COM-005-19: too busy, the repeat is %s, then every order of up to three reports: no retry while an identified payout may have been paid"; P "G-COM-005-19, G-COM-002-20: a "paid" report about %s, still being saved while the allowed retry is claimed: nothing is sent"; for two payouts named for one request (2026-12-27), P "G-COM-005-19: every payout named for the request needs its own failure report" (eight tests: at the button, before the send and in the claim) |
| That payout started again, and any report about it | P "G-COM-005-19: %s, reported failed, the retry refused, then every order of up to three reports: started again only when every attempt answered and all failed" |
| A refund asked for again after a refusal that was also reported as declined (#905), and a report that the first was paid | RA "%s, "declined", asked again, then "paid": nothing is sent"; RA "the report and the second send at the same moment, many times: sent exactly once" |
| A raise, a charge or a refund the provider did not take, and the time (2026-12-28) | `repeat-window.integration`: each of the three just inside and just after the 23 hours, and a second try that does not start the time again |
| A payment that ended without a charge, and news that its hold was charged after all (2026-12-28) | `ended-charge.integration`: before a new card, before the new charge, and between the button and the claim |
| A refund, and a dispute reported before it goes out (#900) | D "the report is being recorded while the refund is about to be sent: the send waits and is stopped" |
| Two people checking a charge whose amount differs, which sets up the payout | PCR "two people at once: one fee and one payout, whichever read decides first" |

**Why the box stays open.** The one way to a second one that was left is closed (point 1). #910 and #912 added a way to free money and are merged. The box is ticked in the completing pull request (#1061), with their rows of the table of pairs.

1. **No time limit (G-COM-005-25).** A raise, a charge or a refund that the provider said it did not take can be sent again by a staff `READ` without a time limit (**G-COM-005-25**, reproduced in the review of #863). It goes out under the same id, but the provider treats an id as the same request for 24 hours only. If the first one did arrive, a second refund can be paid. A payout, a customer record and an account already have a limit of 23 hours for this very reason. **Built 2026-12-28** (part "Four gaps of box 2 and box 4" below): the same limit for these three requests, checked in the claim.
2. ~~A dispute is not read as a charge (G-COM-005-27).~~ Built with H-10, below: a dispute that names the wrong hold counts as a report that it was charged, so the payment cannot end and no new card is held.

**Read as written (2026-12-29).** The box says "no retry, replay or concurrent request", without an exception, so it stays open until every point is closed or the owner says otherwise. Refunds: point 5 of G-COM-005-13 and the send of the third case of G-COM-002-29 are built for test money (last part of this file); the end of such a refund (Z-88) is built for test money too. The sandbox run (Z-63) and the owner's answer on Z-88 are still needed and block live keys. **In plain words: the refund part of box 2 is not met by this change alone. It also needs Z-63 (the sandbox run), Z-88 and G-COM-002-16.** Raises and charges that wait: G-COM-002-16. G-COM-002-26 is not a second refund by Fixora; it blocks live keys too.

## Box 4: the endings of each kind of exception

**What the box says.** Primary Flow step 3 names five exceptions: "unknown payment, reconciliation mismatch, failed payout, dispute, refund request". Each is "resolved through Commerce commands by the named person, audited, with staff two factors and a sign-in within 15 minutes". The lead ruled on 2026-12-24 that "each exception kind" covers every kind, and that the way out is built, not narrowed.

**The line of this box.** This is the engineering lead's reading of the acceptance box (2026-12-25): a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; the part-owner may overrule it.

- A command is needed wherever the record, Fixora's or the provider's own, says clearly what happened.
- Where nobody can know, or a person must first agree a rule, three things must hold: the money stays blocked; the alert stays in sight and cannot be closed while nothing moves the payment; and the way out is owed before live keys.
- The lost customer record and the lost contractor account are not named by the requirement and are not money, so the box does not need them. Their commands exist all the same.

**Every kind that exists** (`RECONCILIATION_KINDS`, 23 since 2026-12-29), read from the code. "Close" is `ResolveReconciliationItem`.

| Kind | What happened | The command that ends it | Proof |
| --- | --- | --- | --- |
| `PROVIDER_OUTCOME_UNKNOWN` | The answer was lost | `ReconcilePayment` or `ReconcilePayout`: `READ`, then `CONFIRM` | PF "an unknown payment"; R "a timeout, a bound read, then a staff confirmation: AUTHORIZED, the item resolved by that person"; CL "an attempt whose answer was lost: its open request is applied, and CONFIRM must name the read"; CF "a refund whose answer was lost keeps the ordinary way: its request is open, and its CONFIRM names no read"; P "READ then CONFIRM: the provider shows the payout, a person confirms it, RELEASED under that person; nothing is sent again" |
| | A payout the provider took and never reported on | The same `READ` and `CONFIRM` | P "(b) released and never reported again: a read of %s, confirmed, moves it to %s" |
| | A raise or refund whose second attempt was declined | A person looks and closes; then a new one may be asked | SR "no answer ever comes: the sweep tells a person once, and closing the item lets the next one through" |
| `PROVIDER_NOT_APPLIED` | The provider did not take a hold | None needed: the payment ends, and a card is entered again. Staff close the alert | UH "the homeowner enters a card again right away; a late report of the first hold gives a person one item, and only the second hold is charged" |
| | It was too busy for a raise, charge or refund | A staff `READ` sends the same request again | CR "a retry the provider did not take is sent again only by a staff READ, after the same check" |
| | It was too busy for a payout | `RepeatPayoutRelease`, a second person | P "the same request goes out under the same id; the payout is released and its item closed by the person who repeated" |
| | It rejected a charge at its only send | `RetryDeclinedCapture` | CR "may be tried again: one new request, the person closes the alert, and the charge works once" |
| | It rejected a refund at its only send | `RetryDeclinedRefund` | RF "sent once, it may be sent again: its item is closed, the new one is sent and paid" |
| | It rejected a payout at its only send | `StartPayoutAgain` | P "%s: a new request, the old item closed, everything audited, and nothing sent before the commit" |
| | It was too busy for a payout, the repeat was refused, and the payout was reported failed (#869) | `RetryFailedPayout`; if that is refused or withheld, `StartPayoutAgain` | P "G-COM-005-19: too busy, the repeat is %s, then the payout is reported failed: every attempt answered, so staff may retry, once"; P "G-COM-005-19: sent once, never answered, reported failed, retried and then %s: not started again; when every attempt answered it is, once" |
| | It refused a refund, and then also reported it as declined (#905) | `RefundPayment` again: it no longer counts | RA "%s, then the report: the amount can be asked for again, once" |
| `PROVIDER_DECLINED` | The card was declined at the charge | `RetryDeclinedCapture` | CR "asks for the same charge on the same hold under a new operation id, after the commit, and the charge works" |
| | The refund was declined | `RetryDeclinedRefund` | RF "replaces the declined one for the same amount under a new operation id, is sent after the commit, and works" |
| `PROVIDER_CALL_NOT_SENT` | A hold was never sent | None needed: the payment ends | UH "a request that was never sent: the sweep ends the payment, and the first attempt can no longer send it" |
| | A second charge or refund was stopped because the first was reported as made | The first is recorded (below); the second refund is taken back with `WithdrawUnsentRefund` | RF "it stops counting, its item is closed, nobody is asked, and it is audited"; CL "a second try that Fixora stopped before the send: the request that was sent is the one to ask about" |
| | A payout was withheld at the last check | `StartPayoutAgain` | D "G-COM-005-9 (D): a payout withheld for a dispute starts again once the contractor won, by another person than the one who closed the alerts" |
| `PROVIDER_ANSWER_CONFLICT` | A charge or refund that ended unpaid was made after all | `READ` of the hold or the refund, then `CONFIRM` | CL "a closed attempt (%s): READ moves nothing; CONFIRM records the charge once"; CF "READ moves nothing; CONFIRM records it once, closes its item and publishes it" |
| | The reports about a payout disagree, and the provider shows one clear result | `READ` of every payout named, then `CONFIRM` | P "paid at the provider: a person confirms it, RELEASED then PAID, the item closed, later reports agree"; P "failed at the provider: FAILED once confirmed; only another person may send it again, under a new id" |
| `PROVIDER_CALL_MISMATCH` | The number of a hold or a charge had already carried another request (a defect). The same kind also exists for a payout and for the record of a customer or a company at the provider; this row does not cover those | `READ`, then `CONFIRM` or `CONFIRM_NOT_TAKEN` by a second person; the cases without a command are named in the last part of this file | HD "%s: gone at the provider, a second person confirms, a new card works"; "%s: no hold under it at the provider, a second person confirms, a new card works"; "the hold stands and was not charged: two people see that, and the charge is tried again once". For a charge the item can stay open to tell of the other request (HD-9) |
| `PROVIDER_ANSWER_CONFLICT` | The answer and the report about a hold disagree | `READ` of the hold, then `CONFIRM` by a second person | HD, the first of these |
| `PROVIDER_FACT_REFUSED` | The provider holds another amount than asked | Staff cancel the hold at the provider; `READ`, then `CONFIRM` ends the payment (#858) | WH "a confirmation and a new card at once: a new hold is asked for only once the wrong one ended"; WH "two people confirm at once: the payment ends once" |
| `CONFIRMATION_REQUIRED` | A report or a read settled a lost answer | `CONFIRM` | R and P, the tests of the first row; two at once: P "FIX-COM-005 Part 2: two staff confirming one read-settled release at once apply it once" |
| `APPLY_CONFLICT` | The payment changed under the answer twice | None needed: the kept answer is applied by the next run | P "the payout changes under the answer twice: one item, the request open, the answer kept and applied later" |
| `SWEEP_ADVANCE_FAILED` | The background job failed on it | It goes on when the cause is gone; staff close the alert | S "review MAJOR-2: an intent the sweep cannot advance is handed to a person and never starves the batch"; P "a good evaluation later holds the payout and leaves the item open for a person" |
| `PROVIDER_DECLINED`, `PROVIDER_NOT_APPLIED`, `PROVIDER_CALL_NOT_SENT` | A refund took nothing and nobody sends it again: the payout waits (G-COM-005-28) | Close, then a person releases the payout | P "refused while its alert is open; once a person closed it, paid in full, once, and the refund stays as it was" |
| `PAYOUT_NOT_CREATED` | The card fee could not be read | None needed: Fixora reads again | PCR "after a person got the item, the fee is read again and the payout is set up once; staff close the item" |
| | The charge shows another amount | `CheckCaptureAgain` | PCR "the amounts are equal now: the fee and the payout are recorded once, the items closed under that person, nothing sent" |
| | The card fee is as large as the contractor's share | Close: nothing is left to pay out (owner, 2026-12-02) | PCR "a later fee as large as the share is recorded, opens an item and sets no payout up" |
| `DISPUTE_OPENED`, `DISPUTE_CLOSED`, `DISPUTE_NOT_RECORDED` | One dispute with one ending. The bank decides | Close, then another person releases the payout | D "FIX-COM-005 Part 2b: only the command of a person outside the job closes a dispute item, once; the dispute and the provider are untouched"; D "the homeowner lost and every item is closed: a person releases it; the payment stays DISPUTED and no refund becomes possible" |
| `PROVIDER_FACT_REFUSED`, `DISPUTE_NOT_RECORDED` | A second dispute, or a changed outcome (G-COM-005-5, G-COM-005-8, #826) | `CheckPaymentDisputes`, then another person releases | D "a second dispute is recorded beside the first, and the payout goes only when both ended won"; D "a changed outcome ends through the check: the provider shows it won, and another person releases". Its button: #850 |
| `HOLD_NOT_RELEASED` | The job ended after work was started, and the hold is kept | `FreeKeptHold`, or `ProposeKeptHoldCharge` and `ConfirmKeptHoldCharge` by two people | `kept-holds.integration` "one person, with a reason: the whole hold is freed once and the case is closed"; "proposed by one, confirmed by another: exactly that amount, the fee on it, and the case is closed" |
| `UNMATCHED_AUTHORIZATION`, `_CAPTURE`, `_REFUND`, `_DISPUTE`, `_PAYOUT` | A report that matches no payment | `ResolveUnmatchedReconciliationItem` | UI "lists the item with neither a payment nor a payout, closes it once with an audit row, and moves nothing else" |
| `PAYEE_NOT_READY` | The provider does not say that a company's account is active, so a payment or a payout was stopped (G-COM-002-7) | None moves money: only the provider's own later answer opens the way. Staff close the item with `ResolveUnmatchedReconciliationItem`; the next stop opens a new one | `payee-status.integration` "the list names the company; staff close it, its own members may not; the next stop opens another" |
| `UNREADABLE_PROVIDER_EVENT` | A genuine report of the provider that Fixora cannot read (G-COM-006-3) | A person looks it up at the provider and closes with `ResolveUnmatchedReconciliationItem`; nothing is concluded from it | `unreadable-events.integration` "staff close it with a reason; an old event stays known and a new one opens a new item" |
| `WORK_ORDER_NOT_CHARGEABLE` | The job ended before the hold was sent | Close: nothing was held | `commands.integration` "FIX-COM-004 review MAJOR-1: a cancelled work order is never charged (G-COM-004-1 a)" |

A refund request is no alert: a person asks for it, and it is audited (PF "a refund request").

**A clear record and no command on `main`: these hold the box open**

| # | Exception | Kind | Brought by |
| --- | --- | --- | --- |
| 1 | A payout whose attempts all answered and that was reported failed, but Stripe's "made" report came before its answer "pending": to a repeat, or to a request sent once whose retry was then refused or withheld (G-COM-005-32). Nothing can pay the contractor. When the answer to the repeat is a "no", staff can start the payout again since 2026-12-27 (G-COM-005-19) | `PROVIDER_NOT_APPLIED` | **Built 2026-12-28:** P "sent once, and the report beat its answer "pending": ... started again, paid once", "sent again, and the report beat its answer ...: staff may retry, once", and four cases that stay refused |
| 2 | A refund that was sent again and paid while a dispute was recorded (G-COM-002-32). The provider says that it paid, and the only alert says that it did not take the request. That alert can be closed, and then nothing tells anybody | `PROVIDER_NOT_APPLIED` | **Built 2026-12-28:** D "sent again and paid while a dispute is being recorded: an item of its own says the money went out" |
| 3 | A charge Fixora withheld because the job was taken back or cancelled: nothing was sent, the card is still held, and the payment waits for good. Its alert can be closed | `WORK_ORDER_NOT_CHARGEABLE` | Built: #910 and #912 give the hold back when no work was started; otherwise staff decide (#1075, last part of this file) |
| 4 | A charge that was declined once, or never sent, whose hold is more than 7 days old (G-COM-005-14): nobody can try again (`HOLD_LAPSED`), and its alert can be closed | `PROVIDER_DECLINED`, `PROVIDER_CALL_NOT_SENT` | **Built 2026-12-28:** `ended-charge.integration`. The payment ends and the homeowner enters a card again |

**Nobody can know, or a person must first agree a rule.** Under the line above the way out is owed before live keys, not for this box. The money is blocked in every row.

| Exception | Register | Stays in sight? |
| --- | --- | --- |
| A lost answer, and the provider shows nothing: hold, raise, charge, refund | G-COM-002-16 | **Built 2026-12-29:** two people end it (last part of this file) |
| A charge whose hold the provider shows as cancelled | G-COM-005-14 | Ended by `CONFIRM` of that read since 2026-12-28 (`ended-charge.integration`); until then it stays in sight |
| A hold whose answer and report disagree, or whose id already carried another request | G-COM-005-29 | **Built 2026-12-29** where the provider's record shows what became of it: two people end it (last part of this file, with the cases that stay closed). Until then it stays in sight: PS "review B-1: a held fact contradicting the call answer Commerce never applied is a conflict; nothing moves (PC-9)"; R "Part 15: the id was claimed with another request (MISMATCH): one item, the request closed, nothing sent under it" |
| A charge whose id already carried another request | G-COM-005-29 | **Built 2026-12-29:** two people record a charge or an end that somebody doubts; a hold that is simply gone needs one person (HD-2). The cases that stay closed are in the last part of this file. Until then: CR "nothing proves what it did: no second try, and its last alert cannot be closed" |
| A charge that was sent more than once and then declined | G-COM-005-12 d | **Built 2026-12-29:** two people end it when the hold still stands uncharged, and the charge can be tried again (last part of this file). Until then: CR "is not proven declined: no second try, and its last alert cannot be closed" |
| A charge of another amount than asked | G-COM-005-16 | Built 2026-12-28 for a job that ended, and 2026-12-29 for every other one (last part of this file): two people record what was charged. What the company is paid for it waits for a named owner. Until it is recorded, yes: CR "a charge: its last alert stays open, by the answer and by a report" |
| A charge tried twice with different fees, and made after all | G-COM-005-21 | Built 2026-12-29: recorded with the fee that the provider names, CL "the provider names the fee it took ..." (two). Only when it names none that fits, yes: CL "nobody can record it: the split would be a guess, and the alert stays open", "a fee that no try asked for is recorded by nobody ..." |
| A charge or refund whose own answer and the provider's record name different amounts | G-COM-005-20 | Built 2026-12-28 for a charge that the record shows exactly as asked: two people. A refund: two people since 2026-12-29 (RS-2). Yes (`CONFIRMATION_WAITING`): CL "the item that says the hold was charged cannot be closed instead of confirmed" |
| A wrong hold that was reported as charged | G-COM-005-15, G-COM-005-24 | When the provider shows it gone, two people end it since 2026-12-28. When it really was charged, still open. Yes, also after the payment ended |
| A refund of another amount, or sent more than once and then refused | G-COM-005-17 | Two people settle it since 2026-12-29 (RS-2, RS-9). **Another amount:** not closable once the provider's record shows it (`CONFIRMATION_WAITING`, RS-11). **Sent more than once and then refused:** closable on purpose: an open alert stops every further refund of the payment (G-COM-002-14), and the refund keeps counting, so never too much goes back |
| A refund shown as paid under a reference that another refund holds | G-COM-005-13, point 6 | Yes (`CONFIRMATION_WAITING`): CF "one refund at the provider is recorded for one refund here only" |
| A refund that was paid while the bank's dispute was being reported (#900 stops the send only when the report comes first) | G-COM-002-26 | **Closable on purpose,** as every refund's alert. No refund can be recorded on a disputed payment, so it stays `REQUESTED`. The payment itself reads `DISPUTED` |
| A refund that was tried twice, could not be reached, or was tried before an earlier one was reported paid | G-COM-002-29 | **Closable on purpose,** for the same reason. The amount keeps counting, so never too much goes back, until two people end it with the provider's record. RA "tried twice, and every item closed: closing alone does not free the amount" |
| A tried refund of a partly refunded payment that is then disputed | G-COM-002-29 | Yes (`INTENT_OPEN`). Only the open item of the dispute holds the send back: D "a real dispute of a partly refunded payment: no single person ends the waiting refund, and it is not sent". Two people end it (G-COM-002-29) |
| A payout in one of the other orders of G-COM-005-19: reported paid and then failed, "made" dated after "failed", a report without our number, an attempt without its answer | G-COM-005-19, G-COM-005-26 | **Built 2026-12-29:** two people settle it on the provider's own record (last part of this file). Where nothing can be read it stays blocked, with an open item (`PAYOUT_STUCK`) |
| A dispute the homeowner won: who bears the loss | G-COM-005-6, the owner with counsel | The payout stays refused. The payment reads `DISPUTED` |
| A payout after a refund the provider could not be reached for, that is unclear, or that was sent more than once | G-COM-005-28, G-COM-002-29 | The payout stays refused (`REFUND_RECORDED`), and its reasons say so |
| A payout after a refund that was really paid: what the contractor's share then is | OD-W6-06, the owner | The payout stays refused (`REFUND_RECORDED`) |
| A dispute the check finds at the provider and no report ever told of (#826) | G-COM-005-5 | The payout stays refused, and the finding is on the payment |
| A payout the provider was too busy for, whose releaser also judged the dispute (#826) | G-COM-005-23 | **Built 2026-12-29:** a third person who judged nothing sends the same request again within 23 hours. After that it stays blocked (`PAYOUT_STUCK`) |
| Finished work that was closed as taken back at the same moment | G-COM-002-27, the opposite order | Yes, and **built 2026-12-28**, last part of this file (W-10): `RetryDeclinedCapture` charges it once the work reads completed |
| A payout of another amount, two paid payouts of one request, a payout nobody can find, or a request key that is lost | G-COM-005-9 | Yes (`INTENT_OPEN` or `PAYOUT_STUCK`): P "G-COM-005-9: a stuck payout never disappears" |

**Found by this reading, and repaired here.** The code let staff close the last alert of a hold whose answer and report disagree, of a hold or charge whose id was already used, and of a charge that only a report or a status read called declined. The payment then waited for good, a new card was refused, and no list showed it. `isLastSignOfStuckRequest` now holds these alerts back (`REQUEST_STUCK`). No state, event, permission or migration changes, and nothing new is sent. Recommended option taken under the part-owner's standing instruction.

| Rule, broken by hand once | Test that failed |
| --- | --- |
| A hold with a conflict is not held back | PS "review B-1", the first of the two |
| A charge that nothing proves free is not held back | CR, 17 tests, among them "after a decline that only a status read showed: the hold was cancelled" |
| A charge that was never sent is held back as well | CR "the call was never sent, and the request is replayed later" |
| A mismatch is held back although the only send was declined | CR "the only send was declined: its alert can be closed, as the retry asks for" |
| Box 2: a reported refund may be sent again | RF "the second one withdrawn, or being withdrawn" |
| Box 2: a refund shown as paid is not in the way of a new one | CF "a confirmation and a new refund of everything that was free before" |
| Box 2: a second payment for a job with a live one is allowed | WH "a confirmation and a new card at once" |

## Primary flow and other lines

| Line | State |
| --- | --- |
| Step 1, the matrix | Built (box 1) |
| Step 2, the failure battery | Built: sections 4.1 and 4.2; duplicate events in CN; the policy version between authorization and capture in PF "D-10"; the raise race in PF "D-9" |
| Step 3, the fallback | Open for the rows above |
| Policy name and version; a missing or placeholder version refuses | Built: PF "D-10"; C and P for no active version |
| Each manual money action records actor, reason, before and after | Built: PF "D-11"; C "G-COM-005-1"; P "Part 10"; CR "is audited with its reason"; UI. A refused second person leaves no trace (G-COM-005-10, before real money) |
| Each job's terminal failure and escalation | Built for the payment sweeps: S and PS "handed to a person", D "a sweep that keeps failing". A payout evaluation that keeps failing five counted times opens an alert (#818, FIX-COM-004) |
| Each key rule broken by hand | Recorded: section 7, P2b-3 and each later section |
| Independent review | Every part on `main` was reviewed and approved, #770 included. The parts not merged are each reviewed before they merge |

## Proven with a stand-in, real path proven where

The Commerce suites replace the other domains by a stand-in, so that each refusal can be scripted. A rule proven only that way says nothing about the real answer. This table names the test that joins the real domains. **RT** is `apps/api/src/commerce-routes.integration.test.ts`: the API's own composition, with the real Service Execution, Fulfillment, Trust & Risk and policies; only the payment provider is scripted.

| What the stand-in answers | Where | Real path |
| --- | --- | --- |
| The policy of a hold, a charge, a refund and a payout | C, CR, P, PF | RT, over HTTP, with the policies active |
| The agreed price at a hold and a charge | C | RT: the agreed price is sent. The refusals (no scope, no price) run with the stand-in only |
| The new price at a raise, and that the change was approved | C, PF "D-9" | RT "an approved scope change raises the hold to the new price ...": refused while the homeowner has not approved, sent with the new price after |
| The rules at a second try of a declined charge | CR | RT, the same test: declined, tried again, taken, the alert closed |
| A company blocked by Trust & Risk | P | RT "a real Trust & Risk block on the company stops its payout, at the evaluation and at the release" |
| An open claim | P | `apps/worker/src/commerce-worker.integration.test.ts`: the real read, open and none |
| The scheduled evaluation of payouts | P, S | WE "G-COM-004-11: the worker's payout job asks the REAL Trust & Risk for the release rule: none, a rule that says no, a rule that says yes" (#860). The real job was refused until then |
| That a payment may be created after the work is completed (OD-COM-004-01) | C | `apps/api/src/payment-after-completion.integration.test.ts` "the work is completed first: the payment is then created, held and charged, for the company that did the work", with the real Fulfillment (#864). It was refused until then |
| Whose job it is, just before a hold and a charge (G-COM-002-22) | C | The same file: "both pressed at once, again and again: a charge is sent once or not at all, and whoever pressed is told which" (#883) |

## What blocks what

**Blocks DONE**

1. ~~The preconditions.~~ Met: FIX-COM-002 (#768) and FIX-COM-004 (#782) are DONE.
2. **Box 2, read as written:** the two refund cases named under "Box 2" above. Done before: the 23-hour limit of G-COM-005-25 for a raise, a charge and a refund is built (2026-12-28), and so is the dispute of G-COM-005-27 (H-10). #910 and #912 are merged; the table of pairs gets their rows in the completing pull request (#1061).
3. **Box 4:** all four rows are built (#1053, #910, #912). #1075 and #1089 bring the payments that no command could move, last part of this file. **Read as written, it stays open after them:** every row of the table "Nobody can know, or a person must first agree a rule" is an exception without a command that ends it. G-COM-005-16 and G-COM-002-16 have their commands since 2026-12-29 (last parts of this file).
4. **First on `main`, all of them (2026-12-29).** #1061 (this requirement), #1062 (FIX-CON-010), #1063 (FIX-TECH-013) and #1064 (FIX-OPSW-008) claim nothing before that:
   - a charge that was reported while the hold is kept (#1089);
   - a further refund only after a check of the earlier one (#1119);
   - a charge of another amount (G-COM-005-16, #1124);
   - which fee was taken (G-COM-005-21, #1131);
   - disputes of an ordinary payment that was partly refunded (G-COM-005-34);
   - news before the first charge (the rest of G-COM-005-24);
   - the price that the person saw (G-COM-005-33).
5. Then, in one last commit: tick boxes 2 and 4, set the status, `node scripts/reconcile.mjs --sync`, and the independent HIGH review of the final head.

**Blocks live keys, not DONE:** G-COM-005-5, -6, -7 (#824), -8, -9, -10, -11, -12 and -13 to -17, -20, -21, -23 to -29 and -32; G-COM-002-12, -16, -20, -27 to -29 and -32; the sandbox runs that ADR-0019 and ADR-0021 ask for; the table of what nobody can know; and a new decision for every rule adopted for test money only.

**Not needed for this requirement:** the payment screen and its buttons (FIX-OPSW-008), Staging, a Stripe account.

**One question for an owner is open, and it blocks live keys** (corrected 2026-12-29, twice; an earlier text said that none blocks this requirement). What the company is paid after a charge of another amount (G-COM-005-16) is a decision of a named owner. Until then the charge is recorded without a fee and without a payout, and that pay waits. The reviewer of the completing pull request judges whether the acceptance boxes can be ticked beside it.

**For the lead to confirm:** OD-W6-08 names "a named engineer" with "the audited staff script". The script reaches every payment command under `/manage/` except `startPayeeOnboarding` (`scripts/staff/staff-call.test.mjs`); its runbook lists none of them yet. The staff commands of the customer record and the account carry no idempotency key, so the script refuses those too. Who holds the role is kept outside this public repository.

## Can it be DONE without Staging or a Stripe account?

**Yes.** The requirement's own words: "Live provider runs (FIX-VS-007 Part 2)" are out of scope, the data changes are "Test data only", and the objective is to "prove, as one battery". No box names Staging or a provider account. The payment screen (FIX-OPSW-008) is out of scope too. What the scripted provider cannot show is how Stripe itself behaves.

# G-COM-005-1 (2026-12-24): every capture carries a reason

Tier HIGH. OD-W6-08 option A (founder round 18) already says every money action carries a reason and an audit record; this closes the one action that did not. No new decision.

| ID | Topic | Decision |
| --- | --- | --- |
| R-1 | The rule | `CapturePayment` takes a required `reason`, read by `reasonText` as `RefundPayment` does (1 to 500 characters, not blank, no control characters), checked before anything is read, written or asked. It is recorded in the `payment.capture` audit row only: not in an event, a log line or the provider call |
| R-2 | The contract | A request property made required is `OAS_BREAKING`, with no exemption; the remedy is a new versioned path (contract README; precedent FIX-TECH-021 D-2, D-3). `capturePaymentV2`, `POST /api/v1/manage/payments/{paymentId}/capture/v2`, body `CapturePaymentRequest` (`expected_version`, `reason`, both required, closed). Same permission, audience, two factors, recent sign-in, idempotency and replay as version 1 |
| R-3 | Version 1 | Retired in place: path, id and schemas stay and it is marked `deprecated`. Its closed body cannot carry a reason, so it always answers `COMMERCE_REQUEST_INVALID` naming `reason` and captures nothing. No client calls it |
| R-4 | Not changed | The amount (still the held price, never from the client), who may capture, and the fee policy. No migration, event, permission or policy |

| Rule | Test |
| --- | --- |
| No capture without a reason | `commands.integration` "G-COM-005-1: a capture without a usable reason is refused before any write or call" |
| The reason is audited | `commands.integration` "G-COM-005-1: the reason is on the capture's audit row and nowhere else" |
| Version 1 captures nothing; version 2 has the full matrix | `commerce-matrix.integration` rows `capturePayment` and `capturePaymentV2`; the "Part 2b over HTTP" journey captures by version 2 |
| The contract requires it | `routes/commerce.test` "G-COM-005-1: version 2 requires a reason; version 1 is deprecated" |

**Broken by hand, each caught and restored.** The reason is not checked: the first test. The reason is not audited: the second. Version 1 is given a reason by the route: the matrix row `capturePayment`.

# G-COM-005-3 (2026-12-24): lock the disputed payment first

Tier HIGH. A change of lock order only: no rule, state, event, contract or migration changes.

| ID | Topic | Decision |
| --- | --- | --- |
| L-1 | The lock | `lockPaymentOfCapture` (was `findPaymentOfCapture`) reads the disputed payment `FOR UPDATE`, before the provider event is inserted. `FOR UPDATE` is the level the save needs, because it sets a column of a unique key. The second report waits, then reads the payment as the first left it |
| L-2 | The lock order | See the table: every path takes a call's record before the payment. A dispute has no call record and takes none later, so it cannot close a circle |
| L-3 | Every joined report (independent review, 2026-12-24) | The first build covered disputes only. Two refund reports on one payment still deadlocked, and a refund report racing the payout creation was refused as a write conflict. `lockPayment` now locks the payment of every report joined to a payment call, after the call's record and before the event is inserted, so the report reads the payment as the other writer left it |
| L-4 | Payout reports | Not locked: they save the payout, never the payment, so the shared lock is never raised to a stronger one. Raced below |
| L-5 | A staff `CONFIRM` | It may insert an item naming the payment before it saves the payment, so it locks the payment first too and checks the version again. No race reproduced a deadlock without this lock; it is kept for the order |

| Path | Takes, in order |
| --- | --- |
| Dispute report | platform receipt, **payment**, event, then rows of its own |
| Capture, authorization or refund report; `ReconcilePayment` `CONFIRM` | call intent, **payment**, then the event or item |
| The advance; the sweeps | (kept fact,) call intent, payment |
| Payout report, release advance, payout sweep, `ReconcilePayout` | release intent, (event: shared lock on the payment,) payout |
| Staff commands on a payment (authorize, capture, refund) | payment, then a new intent of their own |
| `ReleasePayout`, `RetryFailedPayout`, evaluation | payout, then a new release intent of their own |
| Payout creation | payment, then a new payout |
| `ResolveReconciliationItem` | the item's intent, the item |

| Rule | Test |
| --- | --- |
| Neither of two reports is refused | `dispute-facts.integration`: two reports, two closings, two different disputes at once; `commerce-matrix.integration`: two closings over HTTP, both 202 |
| No other path deadlocks with a dispute | `dispute-facts.integration`: races with a refund request, a refund's answer, payout creation and a payout release; the report is never refused |

| No joined report is refused, whatever else writes the payment | `report-races.integration` (12 rounds a pair): a refund report with another refund report, a dispute, another refund's answer, the sweep, a repeated capture report, a staff `READ`, two staff `CONFIRM`s, the payout creation and a payout evaluation; capture reports with the capture's own answer; payout reports with each other, the release's own answer, the evaluation job, a refund report and a dispute |

**Broken by hand, caught and restored.** `FOR UPDATE` removed: two reports at once. The lock of a joined report removed: "two refund reports" (a deadlock) and "a refund report and the creation of the payout" (a write conflict).

**The last two pairs (2026-12-24, its own pull request, tests only).** First left unraced here: a raise of a hold (`AUTHORIZATION_ADJUSTMENT`) and the reports of a payout that was retried. Five tests in `report-races.integration`, 12 rounds each, found no defect, so no product source changes. The kept order above holds for both.

| Raced | Always true |
| --- | --- |
| A raise reported twice, the first hold reported again, and the raise's own answer | One report applied, the others already applied; two holds, no item |
| A raise reported while the sweep applies the report it held | Applied once; the sweep fails nothing |
| A raise reported while staff ask for the capture and read the raise | The report is applied. In every round seen the capture was refused; if it is ever accepted, it must be for the raised amount |
| A staff retry of a failed payout and the failed attempt's report again | The report is accepted; the retry stays open; one payout asked per attempt |
| A retried payout: both attempts' reports, its own answer, the evaluation job, a refund report and a dispute | The second attempt is released, then paid, once; the replaced attempt's reports move nothing and reach a person |

**Broken by hand, caught and restored.**

| Broken | Caught by |
| --- | --- |
| The lock of the release's record | "a retried payout" |
| The locks of the call's record and of the payment, both. With only one removed, the other still protects the raise | "a raise reported twice" |
| The same two locks and the sweep's second try, with a pause before each save so that the two overlap | "a raise reported while the sweep applies the report it held". The pause alone fails nothing |
| The comparison of the hold with the approved price | "a raise reported while staff ask for the capture" |

No break makes the fourth row fail. The staff retry and the failed attempt's report share no row lock, so that test proves only that neither side is refused.

**After the review.** The staff read in the third row may also be refused with `COMMERCE_RECONCILIATION_NOT_APPLICABLE`: it waited for the raise's lock and found the raise settled. That refusal is right, and the first version of the test did not allow it. Both payout tests now also check that the provider is asked for exactly one payout per attempt.

# G-COM-005-2 (2026-12-24): a dispute reported before its capture is recorded

Tier HIGH. OD-W6-07 option A already says a payout with an open dispute is not eligible; this makes it hold when the report comes first. No new state, event or permission. The third review added one item kind to a published event (E-11).

**Corrected after the independent review of 2026-12-24.** The first text said "no new decision". Four choices below are engineering choices that the owner's rule does not state, each on the safe side and each reversible: a report handed to a person holds the payout until that person closes the item (E-5), no refund while a report waits to be joined (E-8), five attempts (E-9) and one day (E-4). They hold for test money and are for the lead to confirm. What a dispute that has ended does to the payout was a real open decision; the end of this section holds the rule adopted for test money.

| ID | Topic | Decision |
| --- | --- | --- |
| E-1 | What is kept | Migration 0149 adds two nullable columns to `commerce.provider_event_facts`: `dispute_stage` and `disputed_reference`, as the verified webhook stated them. Without them a kept dispute could not be matched later. Only a `DISPUTE` fact may hold them. An older row keeps `NULL` and stays with a person |
| E-2 | The payout is refused at once | `hasReportedDispute`: a report recorded on the payment, or naming a charge one of its captures holds (same provider), that nobody has dealt with (E-5). Evaluation, the evaluation job, release and retry then give the existing reason `DISPUTE_RECORDED`. It waits for no job |
| E-3 | The dispute is joined | The provider sweep (every 5 minutes) lists a kept dispute as soon as a capture holds its charge, with no margin, and applies it with the same operation as a live report: `DISPUTED`, `DISPUTE_OPENED`, one item for staff, audited under the sweep's system actor |
| E-4 | No capture yet | The report is not concluded, so a capture recorded later still joins it **while its webhook receipt exists** (planned to be kept 30 days). Without the receipt the fact cannot be rebuilt, and E-10 applies. Past the 10-minute margin each run counts it (`fact_awaiting_capture`). After one day it is counted apart (`fact_awaiting_unmatched_dispute`) and `listFactsAwaitingPerson` lists it, still without concluding it. It has no payment, so it opens no item, and no screen reads that list yet (G-COM-004-9) |
| E-5 | A refused or mistaken report | It moves nothing and a person gets one item, as before. The payout is refused while that item is open; when a staff member closes it with a reason (`ResolveReconciliationItem`, audited) the payout can be evaluated again. A report the provider declines is no dispute and never stops a payout. A report whose outcome is unknown (it states no amount) may be a real dispute, so it does stop the payout until its item is closed |
| E-6 | ADR-0019 PC-7 | The fact is still rebuilt only by `restoreRecordedWebhookFact`, from its one caller, and only with the platform receipt. It now also gives back the stage and the charge the webhook stated |
| E-7 | Lock order | The sweep takes the kept fact, then the payment. No path takes them the other way round |
| E-8 | Refunds | `RefundPayment` is refused (`COMMERCE_PRECONDITION_NOT_MET`, `DISPUTE_REPORTED`) while a report names the charge and is not joined. **Usually** the next run joins it and the payment is `DISPUTED`, from which no refund is allowed. **No receipt, or five failures:** the payment stays `CAPTURED`, and refunds wait until a staff member closes the item. **A report the rules refuse:** the sweep concludes it, so refunds are allowed again from then on, while the payout stays refused until the item is closed. Corrected after the third review. **Superseded 2026-12-25 (G-COM-002-26):** such a report refuses refunds too until its item is closed |
| E-9 | A sweep that fails | A failure on a kept dispute is recorded (`commerce.provider_event_fact_sweep_failures`, migration 0149) and the next run tries again. **A failure counts only when no counted one is within 30 minutes of it**, before or after, so five take at least two hours when the workers' clocks agree, and at least one hour when two clocks disagree (corrected 2026-12-24, review of #744), and one failure recorded by a clock that was ahead cannot stop the count, and neither a short outage nor two runs at once can use them up; the dispute is still tried on every run. At the fifth, a person gets an item on the payment. Every other kind of fact keeps its limit of one attempt |
| E-10 | No receipt | The dispute is never applied. The payment gets an item, and E-5 holds the payout until it is closed |
| E-11 | An item of its own kind (third review) | A dispute Fixora could not record (E-9 at the limit, E-10) opens `DISPUTE_NOT_RECORDED`, not `PROVIDER_FACT_REFUSED`: the dispute may be real. Staff close it only after seeing at the provider that no dispute of the charge is open (`docs/runbooks/payment-dispute-item.md`). The kind is added to `RECONCILIATION_EXCEPTION_CREATED` version 1, as earlier kinds were. **Closing the item can still free the payout of a real dispute:** nothing checks the closer's word; since G-COM-005-4 another person must release |
| E-11a | The card number rule (reviews of #739) | A reason is refused when it holds a card number of a known range and length whose check digit (Luhn) is valid: whole, or in groups of four or more digits split by one to three characters that are no letter and no digit (any run of spaces counts as one). Digits typed against the first group, an expiry typed against the last, and digits of any script count. The short groups of a **hyphenated** date or telephone number never take part; one typed as a single run of digits can, so it is sometimes refused by chance. The refusal carries `details.problem: REASON_LOOKS_LIKE_CARD_NUMBER`; `details` is an open object, so no published body changes. **Refused by chance** (random digits, measured): 5.0% at 16 digits, 13.9% at 20, 23.4% at 24, 35.1% at 30; four groups of four 3.5%; 5-4-4-4 digits 6.1%; six four-digit job numbers 10%, and three five-digit ones with a date 5.9% (added 2026-12-24, review of #744); two compact ten-digit telephone numbers 0.9%; two hyphenated or bracketed ones 0%. **Not detected:** cards in groups of three or fewer digits, cards split by letters or by more than three marks, some rare networks, and everything that is not a card number (bank account, social security, security code, key) |

**Side effect.** A later report about a dispute already recorded (an update, for example) used to be concluded by the sweep as awaiting a person. It is now concluded as already applied, because the payment shows the dispute.

**Limit.** The retry limits (five attempts, 30 minutes between counted ones, one day) are engineering settings, not owner values.

| Rule | Test (`dispute-facts.integration`, titles start "G-COM-005-2") |
| --- | --- |
| Refused at once, joined by the next run, once | "stops the payout at once, and is joined to its payment by the next run" |
| Any order, two sweeps at once | "an opening, an update and a closing all reported early" |
| Never concluded without its capture | "while no capture holds the charge the report stays open and is counted" |
| Racing the capture's answer | "a dispute racing its capture's answer is never lost" |
| A refused report stops the payout until its item is closed | "a report the rules refuse (above the capture; with no amount)", live and joined later |
| An unconfirmed report stops nothing | "a report the provider does not confirm", live and joined later |
| A failure is retried; a person gets it at the limit | "one failure of the sweep is tried again by the next run"; "a sweep that keeps failing hands the dispute to a person" |
| No receipt | "a dispute whose receipt is gone is never applied" |
| One failure recorded by a clock a year ahead does not stop the count (review of #739) | "a clock that was once a year ahead"; `records-repository.integration` |
| Recorded gap: a dispute that names no charge (G-COM-005-7) | "a dispute that names no charge reaches no payment" |
| A reason never holds a card number and is never blank to the eye (#732 review; review of #739) | `reason-text.test`; every command that takes a reason uses the one rule |
| No refund meanwhile | "no refund is taken while a dispute of the charge waits to be joined" |
| Listed after a day, still joined later | "a dispute whose charge never matches is listed for a person after a day" |
| Only its own charge and provider | "a dispute of another charge, or of another provider, stops nothing" |
| Storage and restore | `records-repository.integration` and `restore.integration` (`platform/payments`), "G-COM-005-2" |

**Broken by hand, each caught and restored.** The payout ignores a reported dispute; the sweep never joins; an unmatched dispute is concluded after the margin; the recorder drops the charge; the provider is not compared.

**Broken by hand after the review, each caught and restored.** A declined report counts; a closed item still stops the payout; an open one does not; a failure is not retried; it is retried without a limit; the handover opens no item; a refund is allowed; an unmatched dispute is not listed.

**Broken by hand after the third review, each caught and restored.** Every failure counts; no spacing; the item keeps the old kind; the kind is missing in the event; card shapes, invisible text, or digits split by invisible characters pass.

**Broken by hand after the review of #739, each caught and restored (12).** No check digit; no number ranges; two separators only; no commas; ASCII digits only; no search inside a long group; no expiry on the last group; groups of three count; the rarer cards pass; the refusal does not say why; a clock that was ahead stops the count; every failure dated before the last one counts.

## The payout after a dispute has ended (2026-12-24, its own pull request)

Tier HIGH. **For test money only.** The rule is the amendment of 2026-12-24 in `docs/04-domains/07-commerce.md` ("the payout after a dispute has ended"), decided by a part-owner (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition of 2026-12-24). The owners look at it again with counsel before real money; this blocks live keys. It answers one part of OD-COM-003-03 for testing.

**What was replaced.** This place held a draft of five statements, not in force. The adopted text keeps its first four and is stricter: every report must be recorded, nothing may contradict the result, and every item must be closed. The draft's fifth statement ("judged by the worst of them") is gone, because Fixora records one dispute per payment: any second one keeps the payout refused.

**Example.** A homeowner disputes a $300 repair. The bank decides for the contractor, and staff close both items: a staff member can then release the payout. If the bank decides for the homeowner, the payout waits.

| ID | Topic | Decision |
| --- | --- | --- |
| E-12 | One rule, four checks | `disputeStands` (`dispute-result.ts`, pure) decides statement 2. `evaluatePayoutEligibility` calls it, so evaluation (a person's and the job's), release, retry and the check just before the provider call all use it |
| E-13 | What it reads | `listDisputeReports`: every dispute report joined by the payment, by the charge a capture holds, or by the recorded dispute's reference. The third join adds to the accepted text and can only refuse more: it finds a report that names the dispute and no charge |
| E-14 | Recorded or not | The report's own disposition decides and, for a kept one, the sweep's result. A closed item changes neither |
| E-15 | `hasReportedDispute` | It does not veto a result that stands. It also counts later reports kept with the dispute, such as the return of the money, which the provider sends after a win. E-13 covers every report it counts |
| E-17 | A refusal after a win is not silent | A report that shows the dispute open at or after the win is kept as before, and opens one `PROVIDER_FACT_REFUSED` item. When it came before the win, the item is opened with the closing. An existing kind, so no schema or contract change (G-COM-005-8) |
| E-18 | Two joins kept in `listDisputeReports` | The item is also found through the fact or the sweep, and the report through the payment. Today the other joins find the same rows; both are kept because they can only refuse more |
| E-16 | No migration, event, state or permission | The payment stays `DISPUTED`, and refunds stay refused |

**Limits.**

- The payout must already exist. A payment whose card fee could not be read, or did not fit, has a `PAYOUT_NOT_CREATED` item instead, disputed or not. This rule does not create the payout. Since 2026-12-24 Fixora reads a fee it could not read again, and sets the payout up once it can (rule E); no staff command does it, and a fee or an amount that does not fit stays with staff (G-COM-005-9; cause corrected 2026-12-24).
- A payout withheld at the last check stays `RELEASE_PENDING`, and no command moves it (G-COM-005-9).
- The last check runs just before the call. A report that arrives after it cannot stop that call.
- Whoever closes an item cannot release the payout (G-COM-005-4, next section).

| Rule | Test (`dispute-facts.integration`, "ended disputes"; conditions one by one in `payout-eligibility.test`) |
| --- | --- |
| 2, 6, 7: released by a person, never a job; no refund; 2d: refused while an item is open | "the homeowner lost and every item is closed" |
| 2c: reports that agree, also late | "reports that agree with the result do not refuse it" |
| 1, 3, 4 | "still open"; "closed CLOSED_LOST"; "closed CLOSED_OTHER" |
| 2c, 5: a second dispute, another outcome, an open report dated at or after the closing | "the homeowner lost, then ... is reported" |
| 2b | "a report of the same dispute that names no charge", "... no amount"; "one early report that was never applied" (lost receipt, five failures) |
| 2c: a person is told (E-17) | "a late update after the win", "an update that came first" |
| 2d: each of two items of one report | "one report that opens two items" |
| 7: refunds | "a refund asked before the dispute still refuses it" |
| 7: evaluation, then release | "a dispute joined by the sweep and won" |
| 7: release, then the provider call | "... between the release and the call to the provider" (nothing sent, `PROVIDER_CALL_NOT_SENT`) |
| 7: retry | "a retry of a failed payout reads the dispute again" |

**Broken by hand, each caught and restored (21).** In the rule: a second dispute; the payment state; the outcome; the status; no closing report; an unrecorded report; another dispute's report; an open item; the order in time; the same time; the first closing; each of the two reasons. In the query: a refused report; the sweep's result; a kept report with no payment; the open item; the joins by charge and by reference. In the commands: the check before the call; the reports not read. Four were not caught at first, because another condition refused too; tests that isolate them were added.

**Broken by hand after the review of #740, each caught and restored (7).** A late update tells nobody; an update that came first tells nobody; the same second is not counted; any time counts; any stage counts; any closing is a win; the item is not looked for by its event.

## Two people for a disputed payout (G-COM-005-4, 2026-12-24, its own pull request)

Tier HIGH. Decided by a part-owner (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition "two people for a disputed payout"); the rule is the Commerce amendment of that date. No migration, event or permission, and no change to a published contract: the refusal is a code both operations already list.

| ID | Topic | Decision |
| --- | --- | --- |
| E-19 | One read | `closedDisputeItem` (payment, person) reads the items' recorded closer. A `PROVIDER_FACT_REFUSED` item counts only when its report is about a dispute. An `UNMATCHED_DISPUTE` item, which names no payment, counts when its report is one of the payment's (added with G-COM-004-9) |
| E-20 | Where | `askRelease`, so a release and a retry; after the eligibility rule and before any write. Eligibility needs every dispute item closed, so a close that races the release is either seen or refuses it. Again just before the call, for the person who released |
| E-21 | The answer | `COMMERCE_PRECONDITION_NOT_MET`, `details.precondition: SECOND_PERSON_NEEDED`. A code of its own would be an added error code on two published operations; not needed |

**Limit.** A payout withheld by the check before the call stays `RELEASE_PENDING` (G-COM-005-9).

**Tests** (`dispute-facts.integration`, "G-COM-005-4: two people"): each kind of item; two closers and a third person; an item about something else or another payment; the retry; between the release and the call.

**Broken by hand, each caught and restored (10).** No check at the release, at the retry, or before the call; each of the four kinds not counted; any refused report counted; any payment; any closer.

**Leftovers of the reviews of #739 and #740, built here.** The failure count (E-9), the card number rule (E-11a), and one item instead of two when the sweep joins contradicting reports that all came before the capture: only reports already dealt with are compared, so the second of the two tells a person. **Broken by hand, each caught and restored (5):** reports not joined yet count; only the last failure is compared; the old separators; runs of spaces; digits against the first group.

# A declined charge may be tried again (2026-12-24, its own pull request)

Tier HIGH. Test money only. Part of OD-COM-003-03. Owner's answer: `docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-charge-retry.md`.

**Facts read first (`origin/main` at `0d91290a9`).**

- A declined capture stays `CAPTURE_PENDING` with a `PROVIDER_DECLINED` item. No command leaves that state.
- The chosen provider's adapter answers a card refused on capture as `PROVIDER_REJECTED`, the same as a wrong key or a bad request. So a card refusal cannot be told apart from Fixora's own mistake.
- The provider's public documentation does not say what a refused capture does to the hold, or whether the same hold can be charged again. The command must be safe either way.
- A status read of a capture without a provider reference finds nothing at the chosen provider (ADR-0021 SC-7), so a staff `READ` cannot settle an unknown capture there.
- The Operations case intake keeps one case per payment while it is open. Trust & Risk records one fraud signal for every `PAYMENT_CAPTURE_FAILED` event, and never removes one.

| ID | Topic | Decision |
| --- | --- | --- |
| R-1 | The adapter (its own commit) | A capture answers `DECLINED` only for HTTP 402 with `card_error` whose error names the PaymentIntent being captured. Every other error keeps its answer. ADR-0021 SC-8 row, adopted by the lead for test money |
| R-2 | The command | `RetryDeclinedCapture`, `POST /api/v1/manage/payments/{paymentId}/capture/retry`, body `expected_version` and `reason`. Permission and sign-in of `CapturePayment`. Staff of the contractor company may use it for now, as they may charge (part-owner, 2026-12-24, OD-COM-002-03); never the payer. No job retries |
| R-3 | The state | The payment stays `CAPTURE_PENDING` (`retryDeclinedCapture`), by dated amendment. No arrow is drawn: the machines allow no arrow from a state to itself, and list such an operation with the states it runs in, as for a raise. Not back to `AUTHORIZED`: a raise could then change a hold that may be gone |
| R-4 | A proven decline | Every earlier capture attempt of the payment is resolved and its call record holds the call's own answer `DECLINED`. A decline learned from a status read does not count: it means the hold was cancelled. Otherwise `DECLINE_NOT_PROVEN`. **Corrected after the review of 2026-12-24:** the call's own answer is read with `readPaymentCallStanding` (G-COM-002-14), not from the fact's origin; see below. **Added on the lead's ruling of 2026-12-24:** each attempt was sent exactly once (`attempts` is 1) |
| R-5 | A reported success | Any capture report that is not a decline blocks a retry for good, matched by attempt, by payment or by the hold's reference, joined or not, its item open or closed: `CHARGE_REPORTED` |
| R-6 | Open items | Any open item of the payment that is not a `PROVIDER_DECLINED` one refuses: `RECONCILIATION_ITEM_OPEN` |
| R-6a | A second person (OD-COM-002-05, its own pull request) | Whoever closed an item about any earlier capture attempt, other than a `PROVIDER_DECLINED` one, is refused: `SECOND_PERSON_NEEDED`. Read from the item's recorded closer. Not checked again at the send: a new item about an earlier attempt can then only come from a report that already stops the send (R-5). Not covered: a staff `READ` that sends the same request again |
| R-7 | The hold | Exactly the held amount on the latest hold, which must still be the approved price. Refused 7 days after the hold was first made (`HOLD_LAPSED`): the provider's validity (ADR-0021; a raise does not extend it), not a business rule. A hold the provider ended earlier answers "unexpected state", which stays unknown and goes to a person |
| R-8 | Locks | The earlier attempts, then the payment, then the new attempt. The version is compared under the payment's lock |
| R-9 | The last check | R-4, R-5 and the age of R-7 run again in the transaction that claims the call. If one fails, nothing is sent, the attempt is closed and a person has its open item. The age was added after the independent review: a staff `READ` or a replayed request could send the call days after the press |
| R-10 | The declined item | The staff member who retries closes the open declined item, with their reason in the audit. A declined retry opens a new one |
| R-11 | Events | `PAYMENT_CAPTURE_FAILED` is published for the first declined attempt of a payment only. Otherwise each press would add a fraud signal against the homeowner. A declined retry is seen as its open item. If staff closed the Operations case before, no new case opens |
| R-12 | A late success | A success reported for an attempt recorded as declined opens its own `PROVIDER_ANSWER_CONFLICT` item, even while the declined item is open (before: kept silently with it) |
| R-13 | Database | Migration 0151 adds a rule, it does not only widen: a unique index, at most one open capture request per payment. Existing data cannot break it: until now a payment left `AUTHORIZED` on its only capture request and nothing led back, so none has two; and no deployable composes a payment provider. A violation answers 409 `COMMERCE_WRITE_CONFLICT` |
| R-14 | Text | "The charge did not go through". Nothing says that the bank declined it |

**Invariant.** At most one successful capture for each payment, whatever order the answers and reports arrive in. An unknown answer to any attempt blocks every further attempt.

**A second charge was possible (found by an independent probe, 2026-12-24; corrected).** A report "declined" that named the first attempt arrived while that charge was still out. It settled the call's record, and the old check took the record for the call's own answer. Staff could then send a second charge, and the first could still answer "charged". Who settled the record now decides:

| Settled by | Proof of a decline? | Why |
| --- | --- | --- |
| The call's own answer (`ANSWER`), also when it agrees with an earlier report | Yes | The provider spoke about this very request, and the call is over |
| A report ahead of the answer (`EARLY_EVENT`) | No | The call is still out and may yet answer that it charged |
| A report after the answer was lost (`EVENT`), confirmed by a person or not | No | What the request did is still unknown |
| A staff `READ` (`READ`), confirmed or not | No | As above, and at the chosen provider a declined read means that the hold was cancelled |

At the chosen provider no webhook reports a declined capture (`verifier.ts` maps none), so this order could not happen there today. The rule does not rely on that.

**Not solved here (register).** G-COM-005-12: a success reported for an attempt recorded as declined, and an unknown second attempt at the chosen provider, have no command that finishes the case. G-COM-005-11: the sandbox proof.

**Tests.** `capture-retry.integration` (49 tests, real PostgreSQL, scripted provider) unless named otherwise. Each rule was broken by hand once, caught and restored.

| Rule | Broken by hand | Caught by |
| --- | --- | --- |
| R-1 | The hold not compared; a rejection always; the error type ignored; the HTTP status ignored | `adapter.test` (examples written by hand from the error format, not seen from the provider) |
| R-2 | The payer allowed; the reason not read | "to the payer, without a reason, ..." |
| R-3 | Any payment state | "before any charge was asked, and after it worked" and five more |
| R-4 | No proof asked; a decline from a status read counts | "after an unknown answer" and five more; "after a decline that only a status read showed" |
| R-4, corrected | The first rule again (the fact's origin), at the press and in the claim; any recorded decline counts; the check left out of the claim only | "a report says declined while the first charge is still on its way" (12 cases); "checked again at the send: an earlier decline that is only a report"; "a declined report after the answer was lost" |
| R-4, sent once | `attempts` not read | "a charge that was sent more than once and then declined" (two cases) |
| R-5 | A reported charge ignored; the hold's reference not matched; another provider's reference counts; a conflicting answer not read | "stops every further try for good" (four forms); "a hold of the same reference at another payment provider"; "the attempt's own answer said charged" |
| R-6 | Another open item ignored | "while the alert about an unclear answer is open" |
| R-6a | The person not looked at; any closer counts; the declined alert counts; any alert of the payment counts; only the latest charge looked at | "OD-COM-002-05: ..." (two tests); "while the alert about an unclear answer is open"; "a declined item a staff member closed already does not stop the second try" |
| R-7 | Age ignored; the boundary moved by one; the approved price not compared | "once the hold is seven days old"; "... or its approved price changed" |
| R-8 | The version not compared under the lock | "two staff members press at once" |
| R-9 | No check at the send; no payment lock at the send; the age not checked at the send | "between the press and the send"; "being recorded at the moment of the send"; "the age of the hold is checked again" (both cases) |
| R-10 | The declined item left open; the audit names the first attempt instead of the last | "declined again: one open item, ..." |
| R-11 | The event for every attempt | the same |
| R-12 | The late charge kept with the declined item | "opens an alert of its own" |
| R-13 | An index that is not unique | "the database refuses a second open charge request" |

Two findings from the breaking. The payment lock at the send was first held by no test, so an exact one was added. In R-5 the match by payment is not caught when removed: every report joined to the payment also names an attempt or its hold. It is kept as a second line.

**Not proven.** What the chosen provider really does with a second capture on the same hold (G-COM-005-11): every provider answer here is scripted or an example written by hand.

## Disputes that the reports cannot settle (G-COM-005-5, G-COM-005-8, 2026-12-24, its own pull request)

Tier HIGH. **For test money only.** The rule is the amendment of 2026-12-24 in `docs/04-domains/07-commerce.md` with this name. Three rules in it are lead-adopted at the recommended option under a part-owner's standing instruction of 2026-12-24, not a separate answer; they are looked at again before live keys: the provider's current record may outrank older or same-second reports, only through a staff check (E-24, E-25); whoever asked is refused the release (E-26); test money only.

| ID | Topic | Decision |
| --- | --- | --- |
| E-22 | A second dispute | `openDispute` accepts a payment already `DISPUTED` and keeps its state (`openFurtherDispute`). Item and events are those of any dispute |
| E-23 | An update that says it is closed | The Stripe adapter reads `won`, `lost` and `warning_closed` on an update as the closing (ADR-0021 SC-6, note of 2026-12-24) |
| E-24 | The check | `CheckPaymentDisputes`: asked in the request, read after the commit, recorded under the payment's lock in `commerce.dispute_checks` (append only). New port read `listDisputes`; a list is complete only when read to its end |
| E-25 | What a check outranks | Only the reports it saw. The row keeps when the read started and how many reports from before it were known. A report received later is judged by itself; one received earlier and saved later makes the check no longer stand |
| E-26 | Two people | `closedDisputeItem` also counts whoever asked for any check whose finding was recorded. Read at the release, the retry, the repeat and the start again, and just before the call |
| E-27 | A report that refuses a payout tells a person | Also when it is a second closing dated before the first. After a check, one rule (`checkStands`, the payout's own): an item is opened when the check stood without the report and does not with it, also for a report that agrees with the win but was saved late. If the report comes in while the provider is being read, there is no check yet to compare: the finding is then `NOT_READ`, which the person who asked reads (review of #826). The staff view answers `allows_payout` from the same rule. A report that names a recorded dispute and no known charge is joined to its payment |
| E-28 | No event for a check | Nothing outside Commerce acts on it. The ask is audited (`payment.dispute.check`), the finding is on the staff view |

**Order of the locks.** The read runs in no transaction. The finding is recorded under the payment's row lock, which every dispute report joined to a payment takes before its event is inserted (G-COM-005-3).

**Limits.**

- A dispute the provider lists whose report never arrives stays `UNKNOWN_DISPUTE`; only a report can record it.
- A replayed key reads nothing again, and a process that stops after the commit loses the read. Staff ask again with a new key.
- A report that arrives after the last check before the call cannot stop that call.
- A payout withheld by that last check stays `RELEASE_PENDING` until staff start it again (`StartPayoutAgain`, G-COM-005-9), under the same dispute rules.
- Not run against the Stripe sandbox. Both register entries stay open for that and block live keys.
- The button is on the staff payment page (FIX-OPSW-008, its own pull request).

**Tests.** `dispute-facts.integration` ("G-COM-005-5: a second dispute, and the staff check of every dispute", real PostgreSQL, scripted provider) unless named otherwise.

| Asked for | Test |
| --- | --- |
| A second dispute: recorded, and all must be won | "a second dispute is recorded beside the first ..."; "a second dispute that was lost ..."; "an update of an open second dispute ..." |
| A changed outcome, or an update at the second of the win, ends through the check | "a changed outcome ends through the check ..."; "... ends through the check" (three forms) |
| A report while the provider is being read | "a report received while the provider is being read" (four forms) |
| A report between the check and the release | "a report between the check and the release" (three forms); "a report received before the check and saved after it ..." |
| A payout refused after a check: somebody is always told (review of #826) | "a report during the read ..." (two); "a report that agrees ..., received before the check and saved after its finding" (two forms); "the first closing of a dispute, received before the check ..."; "the sweep joins a report the check had seen", and "... had not seen"; "a report being saved while the finding is made ..." |
| Asked again just before the payout is sent | "... between the release and the call to the provider: nothing is sent" (three forms) |
| Two checks at once | "two checks at once: the one that started last decides ..." |
| Never paid twice | "one payout is sent after a check, and a second release is refused" |
| A list with more than one page, one that changes, one that fails | `payments-stripe/adapter.test`, "listDisputes" |
| A dispute Fixora does not know | the findings other than `ALL_WON`, each refused and shown to staff; `payout-eligibility.test`, "disputeCheckFinding" |
| No provider reference shown | "no provider reference in the staff view, the audit row or the log" |
| Who may ask | "who may ask ..."; `apps/api` `commerce-matrix.integration` |
| The route asks only after its commit, and nobody can send a finding | `apps/api` `routes/commerce.test`, "G-COM-005-5" |

**Broken by hand (45), one at a time, each restored.** The first 36: 34 were caught at once. Nine more after the review of #826, all caught.

- In the rule: a second dispute refused; one win enough; another dispute's reports counted; any finding stands; a report the check did not see; a later report not judged, of an uncovered dispute, of any stage, or not recorded; the same instant counted as before; the check ignored; an open item ignored; an unknown dispute, a missing one, an empty list, an unread list or a loss ignored.
- In the command: the payer or a member of the paid company may ask; the version not compared; any payment state; no audit row; a failed read keeps the older answer; a part of a list used; whoever asked may release; the first check decides instead of the last.
- In the reports: one that names only its dispute not joined; a late one after a check, or a second closing, silent; another dispute's reports compared.
- In the adapter: a long list read once; a dispute listed twice accepted; only the first page read; any inquiry status taken as closed; a list that never ends accepted; the status of an update dropped.

- After the review: the finding made without the payment's lock; a dispute's provider ignored; the finding not corrected for a report during the read; a person told although the payout was refused already; the closing of a win silent; every report counted as seen; the time of the receipt replaced by now; `allows_payout` from the finding alone; the judged report counted twice in the sweep.

Of the first 36, two were not caught at first: another dispute's reports compared, and any inquiry status taken as closed. A test was added for each, and the same break is caught now.

**Joined with the later payout commands (2026-12-25).** No rule of the check changed. Three things follow from the join. E-26 also holds for "send again" (`RepeatPayoutRelease`), for the person who released and the one who repeats, and for "start again" (`StartPayoutAgain`). A payout withheld because of a contradicting report can now start again once a check found every dispute won. The provider port suite covers `listDisputes`: an open dispute is never left out and never shown as won. Tests: "a payout withheld for a contradicting report starts again after a check ..."; ""send again" after a check that ... asked for" (two forms).

**Joined with the refund withdrawal, the recorded charge, the ended hold and the payout reports that name a request (2026-12-25, later).** No rule changed. Each meeting point has a test in `dispute-facts.integration.test.ts`:

- A check never outranks what the provider reported about a payout (G-COM-002-20). A report that names our request only in the payout's own data still stops a start again and "send again" after a check found every dispute won.
- Withdrawing a refund (G-COM-005-13) ends the refund alone. The dispute stays as doubtful as it was, its items stay open, and whoever withdrew the refund has judged no dispute. A payment that ever had a refund still releases no payout (`REFUND_RECORDED`), also when that refund was withdrawn. (Changed 2026-12-28, G-COM-005-28: a refund that provably took nothing no longer counts.)
- A dispute reported before a charge that a person records from the provider's record (G-COM-005-12) joins that charge, and the check asks about it.
- A dispute about a wrong hold that was ended (G-COM-005-15) belongs to no charge of ours. The check is refused (`NOT_DISPUTED`), and the item for an unmatched dispute tells a person.

## A declined refund may be sent again (OD-COM-003-03, 2026-12-24, its own pull request)

Tier HIGH. Lead-adopted (`docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-refund-retry.md`); the rule is the Commerce amendment of that date. One migration, one route, one optional response field; no event and no permission.

| ID | Topic | Decision |
| --- | --- | --- |
| F-1 | A new refund, not a second request for the old one | The provider keeps one record for each operation id, so a new id is needed. It is safe only because the first refund is proven declined |
| F-2 | Proof | `readPaymentCallStanding`: `ownAnswer` is `DECLINED` and `attempts` is 1, and the request is with a person. `attempts` was added to that read |
| F-3 | Reported as paid | `wasRefundReported`, which gives `hasReportedRefund` the references of the call (a repository may not read the provider's record): any report about the operation id that is not a decline, joined or only echoed, applied or not. Also a report that names only the provider's reference: once the sweep joined it (`restored_operation_id`), and before that when the call's own answers or record name that reference at the same provider. Final |
| F-4 | The whole chain | A second and a third refund may follow. F-2 and F-3 are asked of every refund in the chain, or a late report about the first would not stop the third |
| F-5 | `FAILED` | Written in the transaction that writes the new refund. The database allows one replacement for each failed refund (`refunds_replaces_key`), within its payment, and lets a failed refund only go back to `REQUESTED` |
| F-6 | Locks | The declined request, then the payment: the order of a report and of a claim |
| F-7 | A late report | `countFailedRefundAgain` puts the refund back to `REQUESTED`; no second flag is needed, because F-3 already stops every further try. Several such reports share one open item |
| F-8 | Before the call | The claim checks the chain again under the payment's lock |
| F-9 | The published contract | A third value of `status` is a breaking change, and the homeowner app refuses the whole payment on it. So `failed_at`, and only the replacing refund for the payer |
| F-10 | The payee company | Refused, as when a person confirms a provider's answer. Stricter than `RefundPayment`, which allows it while testing (OD-COM-002-03) |

**Limits.** A report that came before the call answered, and names only the provider's reference, is `HELD`. It stops a retry as soon as the answer names the same reference (review of #795, HIGH). Two cases remain: the decline names no reference, or another one than the report, so nothing connects the two and the report stays `HELD` (register G-COM-005-13, point 5, and its sandbox check); and a held report is committed after the claim of the new call. The second is seen by the sweep, which opens an item, but the new refund may be out by then, as with any report that comes after a send. Whether a *different* refund may be asked while an earlier one is unclear is G-COM-002-14, built separately. The rule that another staff member must send a refund after a conflict covers this command only.

**Tests:** `refund-retry.integration` (36): the new refund; what still counts; each refusal; two staff members, a second refund, and a report at the same moment; what the database refuses.

**Broken by hand, each caught and restored (19).** Sent more than once; any answer as proof; reports not read, or read only when joined; the chain; open items; the same person after a conflict; no check before the call; the payment not locked there; a paid report that does not count again, is kept under the declined item, or opens an item each time; a failed refund that still counts; the company; the declined item left open; the version not read again; the payer sees both; the new status published; the old refund not named. **Not caught, on their own (3).** In the chain, reading the reports and reading the status each cover for the other; without both, two tests fail. The refusal while a reported dispute waits has no test here: the first refund is already refused then, so the case cannot be set up in order.

**Added after the review of #795 (a report that names only the reference).** Tests: before the sweep, after it, about a replacing refund, declined first, committed between the retry and the send, another provider, and a record and an answer that name different references. **Broken by hand, caught (6):** the reference; the reference and the sweep's join together; the call's own answers not read; its record not read; a decline counted; the provider not compared. **Not caught, on its own (1):** the sweep's join. The sweep joins such a report by the same reference, so the reference finds it too. It is kept as a second line.

## A refund that was paid although its request was closed (G-COM-005-13, 2026-12-24, its own pull request)

**The case.** Staff refund $50. Stripe declines, so Fixora closes the request and a person gets an item. Later Stripe's own record shows the $50 as paid. Before this change nothing could record it: the refund stayed `REQUESTED` for good.

| # | Decision | Rejected |
| --- | --- | --- |
| C-1 | `ReconcilePayment` serves it, with the same route, permission and actions as every other lost answer | A new command and route |
| C-2 | What the read showed is kept in `platform.payment_closed_call_reads` (migration 0159), append only | Changing the call's row: it keeps the provider's first answer |
| C-3 | `CONFIRM` names the read; the newest one counts | Confirming "whatever is latest": a colleague's newer read would be confirmed unseen |
| C-4 | The request keeps `RECONCILIATION`; the completed refund itself says that the step is recorded (`isStepRecorded`), so later news is compared, not applied | Reopening a request: its resolution is written once |
| C-5 | Reports are judged when confirming: "not paid" received since the read began, by the database's clock, and "paid" with another reference or amount at any time | Judging only open alerts: a person can close those |
| C-6 | The confirmation closes every open item about the request | Leaving an alert open that the confirmation answered |
| C-7 | A finding "not paid" cannot be confirmed: there is nothing to record | A new state for it; that is the declined-refund rule |
| C-8 | A refund shown as paid holds back every other refund of the payment until it is recorded: one check (`earlierRequestInTheWay`, G-COM-002-14), used when staff ask and in the claim | Judging by open alerts: a person can close those |
| C-9 | It holds until a read shows the refund as not paid. A failed read or "nothing" does not lift it | The latest read alone: one failed read would allow a second refund |
| C-10 | A read that shows it paid opens its own alert, and the last one cannot be closed by hand | Counting on the "declined" alert: it does not say the refund was paid |
| C-11 | Another refund that holds the same reference is refused in the refund's own transition, so answers and reports are covered too | A database constraint: every recording takes the payment's version, so two cannot pass at once, and a constraint would fail the transaction that saves the provider's answer instead of telling a person |
| C-12 | The call's own answer is judged as a report is: "made", for another amount or refund, refuses the confirmation. Its amount is kept with it, because the call's record does not show an answer that came after a report settled the call | Judging reports only: one person could confirm $50 although the provider had answered $40 |

**Acceptance mapped to tests.**

- `closed-refund.integration.test.ts` (Commerce): the read moves nothing; the confirmation records and publishes once; the binding to account, payment, amount and currency; everything that does not count; each change between the read and the confirmation; who may confirm; late reports in both directions; two confirmations at once; a confirmation and a contrary report at once; what is refused while the refund waits to be recorded; one provider refund for two refunds; the call's own late answer; the sweep joining a report kept since before the call.
- `calls.integration.test.ts` (payments): what counts, how the read is bound, the latest read, append only.
- `commerce.test.ts` and `commerce-matrix.integration.test.ts` (API): the field, and every kind of person.

**The call's own answer (C-12), broken by hand:** not asked at all, its amount, its reference, and both rules for an answer saved before amounts were kept: each caught and restored. Not caught: skipping an answer that it was not made, which names nothing to compare.

**Not proven.** Whether Stripe ever pays a refund it declined: only its sandbox can show that, before live keys. Fixora cannot see a change that it neither read nor was told about.

**With the declined-refund change** (sending a declined refund again):

- A refund whose record shows it as paid is not sent again (`REFUND_REPORTED_PAID`), when staff ask and in the claim, also if a later read finds nothing.
- If it was replaced already, the read makes it count again (`FAILED` to `REQUESTED`) in the transaction that opens its alert. The new refund is then not sent. If that one was paid too, both are recorded, because both were paid.

**With the kept answers** (G-COM-002-13): a call's own late "succeeded" that was saved and not compared is compared by the next sweep with the refund a person recorded. One that agrees opens nothing; another refund reaches a person once.

## A charge that worked although its attempt reads declined or unknown (G-COM-005-12, 2026-12-24, its own pull request, on the refund part above)

**The case.** Staff charge $300. Stripe says declined, or the answer is lost, but the customer's card was charged. The payment stayed `CAPTURE_PENDING`, the contractor could not be paid, and nothing could record the charge.

| # | Decision | Rejected |
| --- | --- | --- |
| K-1 | The hold is read, by its own reference | Searching for the charge by Fixora's id: at the provider a charge leaves no object of its own |
| K-2 | The last request that was sent answers for all of them | One finding per attempt: one hold can be charged only once, so two findings could both say "charged" |
| K-3 | "Last" is judged by the call records, on the database's clock | The time the request was made: two servers' clocks can disagree |
| K-4 | A lost charge is asked about by its own id first, as before, and then through its hold. Only a confirmation that names the read closes it | A new action for lost charges |
| K-5 | One module for refunds and charges (`provider-record.ts`), one confirmation path | A second copy for charges |
| K-6 | A report about a lost charge that repeats exactly what a person confirmed opens nothing | Sending the same question to a person again |
| K-7 | A cancelled hold is shown and records nothing | Inventing a state (G-COM-005-14) |
| K-8 | The own answer to any request to charge the payment is judged as a report is: "charged", for another amount or hold, refuses the confirmation (as C-12) | Reports only: one person could confirm $125.50 although the provider had answered $40 |

**Acceptance mapped to tests.**

- `closed-charge.integration.test.ts` (Commerce): each kind of attempt recorded once; a second try, sent or stopped; what does not count; each change between the read and the confirmation; who may confirm; the card not asked again, also when the second try is pressed during the read; late reports; two confirmations at once; a confirmation and a report at once.
- `calls.integration.test.ts` (payments): a charge is read only by its hold's reference.

**Broken by hand (25), each caught and restored.** Its own answer: not asked, its amount not compared, and both rules for one saved before amounts were kept. (Asking only the last request is not caught on its own: a second try is allowed only after the first was answered "declined".) Which request is the last one that was sent; an open request, or an answer still expected; what counts as recorded; the hold's reference, amount and kind; reports and alerts about every try; a second try after the hold was shown as charged; the alert closed by hand; the read not named.

**Not proven.** That Stripe shows a captured PaymentIntent the way the hand-written examples do: only its sandbox can show that (G-COM-005-11).

## A refund that was never sent may be withdrawn (G-COM-005-13, 2026-12-24, its own pull request)

| ID | Topic | Decision |
| --- | --- | --- |
| W-1 | Which refunds | Only one whose request is closed and that has no call record. "Never sent" is read from the call record, not from the kind of alert |
| W-2 | A request still open | Refused. It is sent, or stopped, by itself; a second way to stop it would race with the send for no gain |
| W-3 | What it becomes | `FAILED`, as a refund that was replaced. No migration, no new state |
| W-4 | Locks | The request, then the payment. The claim writes its call record before it locks the request, and is undone when the request is closed |
| W-5 | In which states | Also `REFUNDED` and `DISPUTED`, where the refund can be left over |
| W-6 | A report that joined no call (it names our request and another reference) | It is news about money all the same: it stops the withdrawal of the refund that took its place, and every further refund of the payment |

**Tests:** `refund-retry.integration`, "a refund that was never sent is withdrawn" (9): the result and its audit; a refund it replaced, reported as paid under another reference; a report about a withdrawn refund; an item closed before; every refund that was sent; one waiting, reported as paid, completed, or of another payment; who may; the send holding the request first; a withdrawal racing the send that Fixora stops.

**Broken by hand (14), each restored.** Caught: a sent refund, a reported one, one that replaced a reported one, a further refund while a refund that does not count is reported as paid, a waiting one and one already withdrawn accepted; a member of the company; the item left open; the provider asked after all; the refund not marked failed. **Not caught on their own (4).** The payer: the domain rule refuses the payer too. The version is compared twice, before and under the lock, and each covers for the other. The lock on the request: once a request is closed nothing can send it, and a report locks the payment, so the payment's lock is enough. It is kept so that every path takes its locks in one order.

## A refund the provider refused to take may be sent again (G-COM-005-17, 2026-12-24)

| ID | Topic | Decision |
| --- | --- | --- |
| X-1 | Proof | The provider's own refusal at the only attempt (`PROVIDER_REJECTED`), read from the call record. The same rule as for a charge in box 4 |
| X-2 | The open item | Only the refund's own item, of the kind that says it was not taken, is set aside. The retry closes it |
| X-3 | A later report | It gets its own item instead of staying under the one that says "not taken", so a person sees it |

**Tests:** `refund-retry.integration`, "a refund the provider refused to take" (5).

**Broken by hand, each caught and restored:** more than one attempt; its own item still in the way; any item of that kind set aside; a later report hidden under the first item; the refusal not taken as proof. **Not caught on their own (2):** that the answer is a refusal and not "unavailable", and that the request is closed. Each covers for the other; without both, two tests fail.

# Box 4: a rejected charge, and a stuck request that stays in sight (2026-12-25, its own pull request)

Tier HIGH. Test money only. No migration, state, event or permission. Rule: `docs/04-domains/07-commerce.md`, amendment of 2026-12-25 (recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer).

**Example.** Fixora charges Ali's customer $200, and the provider rejects the request because of a setup mistake. No money moved. Before, staff could close the alert, nobody could charge again, and no list showed the payment. Now the alert stays until staff press "Try again" and the charge goes on.

| # | Decision | Rejected |
| --- | --- | --- |
| S-1 | A rejection counts like a decline when it is the call's own answer, its code is `PROVIDER_REJECTED`, and the request was sent exactly once. Read under the same locks, and again just before the send | Accepting "unavailable": the same request can be sent again as it is |
| S-2 | The item of such an attempt is closed by the retry and raises no doubt, so the same person may try again. An item of another kind about it stays a doubt (`RECONCILIATION_ITEM_OPEN`, then `SECOND_PERSON_NEEDED`) | Counting every item of the attempt as settled |
| S-3 | A charge reported for a rejected attempt opens its own item (R-12 widened) | Keeping it silently under the rejection |
| S-4 | `PAYMENT_CAPTURE_FAILED` is published for the first **declined** attempt, also when a rejected one came before it | "The first attempt": a decline after a rejection would never be announced |
| S-5 | The last open item about a hold or charge whose payment still waits cannot be closed (`REQUEST_STUCK`): made for another amount; a rejected charge; a charge sent more than once and then declined or rejected | Every item of the request: a second alert, or a doubt, could then never be settled |
| S-6 | A declined charge sent once and every refund are left alone. (Amended 2026-12-28, Q-5 below: the last item of a declined or never sent charge now stays too.) While an item about a refund is open, no further refund of the payment is possible (G-COM-002-14), so an item that stays would end them for good. The entry for a refund rejected for another reason (G-COM-005-17) needs a way out, not only an alert that stays: an open alert would stop another declined refund of the payment from being sent again | Holding every item of a waiting payment |
| S-7 | Once a charge of any attempt was reported and the payment still waits, the last open item about all its attempts stays (`REQUEST_STUCK`). Decided under the payment's lock | Per request only: a stopped second try has an item of its own, and closing both would hide the payment |

**Tests, and each rule broken by hand once** (`capture-retry.integration` unless named otherwise):

| # | Broken | Test that failed |
| --- | --- | --- |
| S-1 | Any "not applied" counts; the number of sends ignored; a rejection never counts | `untaken-hold`: "the rule is about a hold only ..."; "not when the provider was too busy at the first send and rejected the second"; "may be tried again: one new request ..." |
| S-2 | The rejected item raises a doubt; every item of the attempt counts as settled | "its alert cannot be closed ... the same person may try again and again"; "a doubt about it is closed first ..." |
| S-3 | The report kept silently; an item for every charge "not applied" | "a charge reported for it opens its own alert ..."; `untaken-hold`: "the rule is about a hold only ..." |
| S-4 | No event after a rejected attempt; an event for every decline | "rejected first and declined next: PAYMENT_CAPTURE_FAILED is published once" (both) |
| S-5 | The amount ignored: in all, in the answer, in the report | "a charge: its last alert stays open ..."; "also under an older alert ..."; `proofs`: "a reconciliation mismatch ..." |
| S-5 | Every open item held; the rejected item not held; a doubt held; "sent twice" ignored | "only the last alert stays ..."; "its alert cannot be closed ..."; "a doubt about it is closed first ..."; "is not proven declined ..." |
| S-6 | A charge sent once held as well; the payment's state not read | "a declined item a staff member closed already does not stop the second try"; "once the payment has moved on, its alert can be closed" |

**Review round 1 (2026-12-25).** Refunds of another amount were held back at first; with G-COM-002-14 in force, that ended every further refund of the payment, so S-6 now leaves them out. S-7 is new. Broken by hand, each with a failing test in `capture-retry.integration`: refunds held back again ("a refund is not held back ..."); a reported charge not held, held without any report, or judged per request only; and decided without the payment's lock ("... tried again and then reported: the last of all its alerts stays", both). **Not caught on its own:** the payment's state read a second time under the lock. The same check runs just before it; the second one only matters when the payment moves in between.

The first breaking found two gaps (the answer's amount under an older alert, the payment's state); "also under an older alert ..." and "once the payment has moved on ..." were added for them.

**Part 1 of 2.** A hold of another amount is only kept in sight by this change, not solved: box 4 stays open. This is register entry G-COM-005-15, which comes with the completion evidence (#781), like -16 and -17. Part 2 is the section after this one.

**Changed 2026-12-25.** S-5 now also holds the alert of every charge that was sent and that nothing proves took no money, and of a hold in conflict: "Found by this reading", part "Completion evidence".

**Limits.** A rejected charge can no longer be tried once its hold is 7 days old; its item then stays open (G-COM-005-14 covers a hold that is gone). Items closed before this change are not opened again. A raise of another amount is not covered. No command ends a charge or refund of another amount (G-COM-005-16). The staff list shows the 50 oldest open items, so items that cannot be closed may push newer ones out of sight; to settle with G-COM-005-16, before live keys. Also for G-COM-005-16: staff may close the alert of a charge declined once; when a report that it was charged arrives later and matches no attempt, the payment has no alert of its own, although every further try is refused. The report reaches a person in the list of unmatched reports, which does not name the payment (found by the review of part 1). The button for `retryDeclinedCapture` on the Operations page is a pull request of its own (FIX-OPSW-008).

# Box 4, part 2: a hold of another amount than asked (G-COM-005-15, 2026-12-25, its own pull request)

**The case.** Fixora asks for $300 and the provider holds $280. Part 1 only keeps that payment in sight. This part gives it an end: staff cancel the hold at the provider, `READ`, and `CONFIRM`; the payment ends and the homeowner enters a card again.

| ID | Decision | Rejected |
| --- | --- | --- |
| H-1 | `ReconcilePayment` serves it, on the reads of G-COM-005-13 | A new command, or closing the item: both would rest on a person's word |
| H-2 | Only "cancelled" counts. Still held, charged and failed reads are all nothing | Keeping "charged" as a finding: nobody may record a charge that was never asked for |
| H-3 | The wrong hold must be exactly one, with a reference, by every kept answer (a pending one too) and every report together | Taking the newest report: a second hold would be left behind unseen |
| H-4 | An open request counts only while its answer is lost. The confirmation closes it with a person | Closing it as applied: nothing was applied |
| H-5 | The payment ends by the existing step for a hold that was never taken (`AUTH_FAILED`), with a reason of its own | A new state |
| H-6 | A request whose hold a person confirmed as gone no longer stands in the way of a new card. That is read from the latest read (a newer one that shows the hold again counts) and the items | The item's time alone: request and item change in one transaction and get the same time |
| H-7 | Fixora does not cancel the hold | An automatic cancel: it would be a new kind of call to the provider, not decided |
| H-8 | A charge reported for this hold, before or after the read, refuses the confirmation (`CHARGE_REPORTED`) and every new card for the job. The payment gets an item at once, and the last one cannot be closed | A newer read, or a closed item, clears it: the read never shows a charge of another amount, so the card could be charged twice |
| H-9 | A colleague's read that is newer than the confirmed one and shows nothing opens an item when the payment has ended | Not counting that read: a failed read would then pass as proof that the hold is gone |

**Tests:** `wrong-hold.integration` (38) in Commerce, and in the payments package `calls.integration` ("a hold is read only for being gone").

**Broken by hand, each caught and restored** (`wrong-hold.integration` unless named otherwise):

| # | Broken | Test that failed |
| --- | --- | --- |
| H-1 | The finding not looked at; a report since the read ignored; whoever closed a conflict may confirm | "a person's word alone never ends it ..."; "a report of the hold since the read ..."; "whoever closed an alert ..." |
| H-2 | "Charged" kept as a finding; the read gives a fact; the wrong question asked at the provider | `calls.integration`: "G-COM-005-15: a hold is read only for being gone ..." (all three) |
| H-3 | The call's answer or the reports ignored; two holds accepted; the asked amount accepted | "two different holds, or one of the asked amount ..."; "a hold that only a report told of ..." |
| H-4 | An open request counts always; it is left open | "a hold that only a report told of, its own answer lost ..." |
| H-5 | A payment that no longer waits is read; the items stay open | "READ sees the hold gone and moves nothing ..." |
| H-6 | The new card refused | "a hold that only a report told of, its own answer lost ..." |

**After the first review of part 2 (2026-12-25).** One mistake: a report told of hold A while the request was out, and the request itself then answered "pending" about hold B. Only A was looked at, so the payment could end and a new card be held while B might still be made. Every kept answer now counts (H-3), and the test failed before the change ("the call's own answer is still pending ..."). The staff way of the runbook, a hold cancelled on the provider's dashboard, now has its own tests: reported before and after the read, with the request's own answer kept and lost. H-6 now looks at the latest read instead of the last one that found something. Not covered, before live keys: a second hold reported without the request or the first hold (G-COM-005-15). An answer that cannot be read ("pending" without a reference) counts as lost, as for every other call.

**Joined with part 1.** The last item about a wrong hold cannot be closed by hand (`REQUEST_STUCK`); confirming the read closes it. For a charge that the provider's record shows as made, `CONFIRMATION_WAITING` is answered before `REQUEST_STUCK`, because it names the way out (`closed-charge.integration`).

**Joined with the newer refund and charge steps, and with the rules of G-COM-002-22 and G-COM-002-23 (2026-12-25, later).** No rule of part 2 changed. Whether the provider's record showed a charge is asked in one place, `isChargeReported`; the second copy that the join brought is gone. Two tests are new. Another attempt of the same call answered the asked amount, or something nobody kept the amount of: nothing is read or ended. A job taken back while its payment waits on a wrong hold: the payment still ends, and no new card is held for that company. A cancellation at the provider still reaches this rule as a report about the hold, because only a release that Fixora itself asked for is reported as a release (G-COM-004-1). Broken by hand again after the join, seven rules, each caught: the finding, a report since the read, the amount and the hold another attempt named, the new card after a gone hold, whoever closed a conflict, and the charge the record shows. Later the same day the corrected charge step was joined (G-COM-005-21, `FEES_DIFFER`): a read and what it means are saved together, and the payer and members of the company may no longer ask either, also about a wrong hold (tested here).

**After the independent review (2026-12-25).** Three findings, each reproduced by a test that failed first:

- **A new card refused and nobody told (H-9).** Ana's read showed the hold gone. Bob asked again, Ana confirmed, and Bob's read then failed. The new card was refused, and every item was closed. The payment now gets an open item in the transaction that keeps Bob's read. A read asked before the confirmed one is older news and opens none.
- **A reported charge was not looked at (H-8).** The provider reported the wrong hold as charged. The report names only the hold, so it joined no request: the payment could end and a new card be held. A charge reported without an amount counts too; a declined one does not. The sweep names the payment when the charge was reported before Fixora knew the hold, and opens no second item.
- **A test was missing.** A report that names only the hold, when the request's own answer was lost.

Broken by hand, eleven, each caught by `wrong-hold.integration`: no item for the unclear read; an older read opens one; the confirmation not refused; the new card not refused; the item closable; nobody told at receipt; the sweep not looking at the hold; the sweep opening a second item; a declined charge counting; the holds that answers and reports named not looked at; the hold's reference not looked at. Two of them were first not caught, and their tests were made sharper.

**After the second review (2026-12-25).** Approved. One order is not covered and was not built here: the hold confirmed gone, a new card held, and only then the old hold reported as charged. The new payment can still be charged. It is registered as G-COM-005-24 and blocks live keys.

**A dispute counts as a charge (H-10, G-COM-005-27, 2026-12-25, its own pull request; tier HIGH).** H-8 read charge reports only. A dispute that names the wrong hold proves the same, so `isHoldReportedCharged` asks for it too (`isDisputedCharge`, on the reference kept since migration 0149). Every place that asked before refuses now: the confirmation, a new card when it is asked for and just before it is sent, and the closing of the last alert. Whether a declined charge may be tried again does not ask it: not part of this change. **Rejected:** widening `hasReportedCharge`, which that other rule shares; and an item on the payment for each such dispute, because the unmatched-dispute item exists.

Tests, in `wrong-hold.integration`, six of which failed before the change: "G-COM-005-27: a dispute names the hold ..." (four), "... the dispute comes after the payment ended ...", "... after the new card was entered and before it is sent ...", and "... a dispute of another charge, or one the provider declined, stops nothing" and "... a reference of one provider says nothing about the same one of another".

Broken by hand, four, each caught and restored: the dispute not asked for; any dispute counts; a declined dispute counts; the provider not compared (caught only after the last of these tests was added).

# Four gaps of box 2 and box 4 (G-COM-005-25, -14 with -24, -32 and G-COM-002-32; 2026-12-28)

Tier HIGH, test money only. Each is the recommended option of the register, taken under the part-owner's standing instruction; he may overrule it. No migration, route, permission or event is new.

| # | Decision | Rejected |
| --- | --- | --- |
| Q-1 | A raise, a charge or a refund the provider did not take goes out again for 23 hours after its first claim only: the limit and the function of a payout. Asked in the claim, before every other check, by the database's clock | A check at the button only: a delayed step would send late |
| Q-2 | After that the request is closed with a person, its item stays, and an audit record says why (`REPEAT_WINDOW_OVER`). The `READ` that found it too late goes on to ask the provider's record | Leaving the request open: its item could then never be closed |
| Q-3 | A refund that ends this way still counts against what may be refunded. Nobody withdraws it, because the lead adopted for test money that a refund that was sent is never withdrawn (C-20; no owner was asked). Since 2026-12-29 two people can confirm with the provider's record that it took nothing (G-COM-002-29), and then it no longer counts | A withdrawal built without that answer |
| Q-4 | A payment that waits for its charge ends (`AUTH_FAILED`) by a person only: by `CONFIRM` of a read that shows the hold as cancelled, or, when no charge was ever sent, by closing the last item once the hold is older than seven days. Never when an answer, a report, the provider's record or a dispute says that the hold was charged | Ending it by a job, or on age alone when a charge was sent |
| Q-5 | The last item about any charge of such a payment stays until then, also after one decline and when nothing was sent. A doubt about a proven decline can still be closed, because the retry asks for that; an item that says "declined" is then opened in its place, in the same transaction. This amends S-5 and S-6 | Closing it by hand: nothing would show the payment |
| Q-6 | Once the hold of an ended payment is said to be charged, no other card is held and no other hold is charged for that job. Asked at the button and in the claim, with that payment locked | An item on the second payment only: it stops nothing |
| Q-7 | The strict rule for a payout that failed (G-COM-005-19) holds for a kept answer only when the last one is a "no". Every attempt must still have answered, and every payout that was made must have failed | Dropping the strict rule: a "no" says nothing about an earlier attempt |
| Q-8 | A call sent once whose answer is only kept has answered for itself, so the payout may be started again | |
| Q-9 | When the provider confirms a request that cannot be recorded, and the item of the request says that nothing was taken, a second item says so | Changing the kind of the first item: a kind is fixed (D-5) |
| Q-10 | After the review of `36ada2dd9`: a report that names only the hold of an ended payment locks that payment and opens an item on it, so that staff see why the new payment is refused. All reports that name only the hold share one open item; a report that names the request of the charge opens its own. Added 2026-12-28 with #910: a dispute that names the hold does the same, and the last open item of such a payment cannot be closed (`REQUEST_STUCK`). The page of a payment without a hold says what is true for every way it got there: nothing is held and Fixora has recorded no charge | Only a register entry: staff would see a refusal without a cause |

**Tests,** on real PostgreSQL with the scripted provider: `repeat-window.integration`, `ended-charge.integration`, and the tests named in the table of box 4.

**Expectations that changed:** the two tests that showed the limits of G-COM-005-32 and G-COM-002-32 now show them solved. In `capture-retry.integration`: the item of a declined charge cannot be closed by hand any more (four tests), closing a doubt about a proven decline now leaves an item that says so (two), and a second try that was never sent keeps its item after seven days. In `closed-charge.integration`, a read that shows the hold as cancelled is no longer in the list of reads with nothing to confirm.

**Limits.** What a real provider does after 24 hours, and with a hold it let lapse, is not known (sandbox run). A charge that was already sent when the news of Q-6 comes cannot be stopped. A raise that is too late has no record to ask: a person looks at the hold.

# Box 4: the ways out for a payment that no command could move (2026-12-28)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction, 2026-12-28**; he may overrule it. It follows founder direction 3 (authorized work and materials are protected once work starts) and direction 5 (authority, reason, audit, no duplicates). The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. Migration 0169.

**Example.** The hold is $300. The technician used $80 of parts, and then the job ended. One staff member proposes $80 and names the recorded part. Another one confirms. The card is charged $80 once, and the provider frees the rest.

| Case | Before | Now |
| --- | --- | --- |
| Work was started and not completed (also when the payment ended first, or the work was then paid with another card) | An alert that could be closed after seven days, and no command | The alert stays until staff decide, once: `FreeKeptHold`, or `ProposeKeptHoldCharge` and `ConfirmKeptHoldCharge` by another person |
| The provider answers a release with "it was charged" | The payment stayed `VOID_PENDING` for good | `READ`, then `CONFIRM`: the charge is recorded and can be refunded |
| A release never reached the provider, and the work was completed | The same | A `READ` takes the release back, and the work is charged at the agreed price |
| A false report that the hold of an ended payment was charged | No card could be held for the job again | `READ` by one person, `CONFIRM` by another. Never after a dispute |
| The kept hold of an ended job was reported as charged or disputed: before staff decided, or when that stopped a decided charge | Nobody could free it, charge it or record the charge | `READ` by one person, `CONFIRM` by another. A real charge is recorded as it is; a false report is set aside, and staff decide as usual. Never set aside after a dispute |
| A charge was held back because the job was taken back, and the completion of the work was saved a moment later (G-COM-002-27, the opposite order) | Finished work that no command could charge | `RetryDeclinedCapture` charges it at the agreed price, once |

| # | Decision | Rejected |
| --- | --- | --- |
| W-1 | One open decision for each payment, held by a unique index, beside the lock on the payment | A check in the code only: two staff at once could both pass |
| W-2 | The database holds the limit too: the amount is above zero and at most the limit, which is at most the hold. The approved price is read at the proposal, at the confirmation and shown to both | An amount suggested by Fixora: nobody decided how to value unfinished work |
| W-3 | All other domains are asked again just before the send. Completed work or an open problem report takes the charge back; an answer that is missing sends nothing | Trusting the confirmation: it can be minutes old after a failure |
| W-4 | A lost answer keeps its decision open. A new decision is possible only when every earlier charge certainly took nothing | A second charge after "unknown" |
| W-5 | The evidence is the id of a photo, a recorded part or a visit of this very job. Commerce keeps the kind and the id only | A free text: nobody could check it |
| W-6 | The proposer's words stay in the audit record. The second person reads them there, and that reading is recorded | A copy in a Commerce table, which may hold no free text |
| W-7 | No payout follows from such a charge (invariant 5: the work is not completed). The company sees the decision, and that it is not a payout | Paying the company by a rule nobody decided |
| W-8 | A charge that Fixora never asked for is recorded without a fee, because nobody knows whether one was taken | A guessed fee |
| W-9 | The homeowner sees the charge also when nobody is on the request any more, or a new job took its place. The payment page asks each ended work order for it | Showing it only while a technician is assigned: the person charged would not be told |
| W-11 | The decision ends with the ordinary charge, also when that charge follows a declined decided one. What the homeowner and the company are told is read from the real charge first, and from the decision only while there is none (review of `8e287d54a`) | Ending the decision to free the hold when a charge is found: the record of what staff decided would say something that did not happen |
| W-12 | A decided charge is not sent once anything says that the hold was charged, or it is disputed. The last look is under the lock of the payment, which a report about the hold takes too | Asking the other domains only: they do not know what the provider reported |
| W-13 | A charge that only a report tells of is recorded with the amount the provider shows, also when it is less than the hold, without a fee and without a payout | Only exactly the held amount: a smaller charge would stay without a way out |
| W-14 | Two different people settle such a report, also when it is true. The database holds that, and one recorded charge for each payment | A check in the code only; one person alone, as for a release the provider refused |
| W-15 | A report since the read refuses the confirmation, an older one does not: the provider's own record is newer, and two people looked at it | Every report ever counts: one wrong amount would close the way out for good |
| W-16 | The same two people settle every other payment that waits, when the provider's record and what was said before do not fit together, or a charge of an ended job has another amount. One rule for all requests (`readNeedsTwo`), kept with the read, so one person cannot confirm it afterwards | A command for each case; one person, as for a read that fits |
| W-17 | (Replaced 2026-12-29 by O-1, last part of this file.) A charge of another amount is recorded only where the job ended (G-COM-005-16 keeps the rest) | Recording it for completed work too: it would decide what the company is paid |
| W-18 | A release found done after a lost answer, while something said that the hold was charged, is closed with a person, and the hold itself is read | One person's confirmation: it set the report, and a dispute, aside |
| W-19 | Another hold than the payment's own that was said to be charged stops every confirmation | Letting two people set it aside: they read this hold, not that one |
| W-20 | The homeowner's page keeps the payment of an ended or earlier job in every outcome once a card was held: charged, asked, held, freed, ended, or checked by a person | Showing it only for unfinished work: it left the page as soon as staff recorded an outcome |
| W-21 | The hold has one record at the provider, so its requests share one answer: only the newest read of any of them is confirmed, and a charge that a read showed counts for whatever amount until a newer read or two people settle it | Each request on its own: two reads could say two things about one hold |
| W-10 | A charge that was closed before it was ever sent counts as "took nothing", as an answer "declined" does. So the existing retry is the way out, with all its checks | A command of its own for a very rare case |

**A visit that staff ended after "on the way"** (#980) is the first case too, also when the job was only taken back and somebody else was sent. The new work order has its own payment, and the homeowner's page shows the earlier charge.

**Tests,** on real PostgreSQL with the scripted provider: `kept-holds.integration`; the records in `job-records.integration` and `part-b.integration`; the routes in `commerce-matrix.integration`, `staff-routes.test` and `commerce.test`. In the browser, on answers checked against the published contract: Operations `kept-hold.spec`, homeowner `ho-013-payment-states.spec`, company `con-010-payouts-states.spec`.

**Rules broken by hand once, each caught** (`kept-holds.integration`):

| Rule removed | Test that failed |
| --- | --- |
| Who may decide: a member of the company is let through | "never by or for the homeowner or a member of the company" |
| One person confirms their own proposal | "the second person: never the same one, but where the exception for test surroundings allows it" |
| The limit is the hold alone | "never above the hold, nor above the price the homeowner approved; zero is not a charge; all of it is" |
| Completed work, an unknown start, an open problem report: each let through | "%s: neither proposed nor, when it came later, confirmed" |
| The record is not looked at again at the confirmation | The same test, "the photo was taken away" |
| A hold that was said to be charged | "a report that the hold was charged, or a dispute of it, stops it" |
| A second open decision | "one open decision: a second proposal and a release wait until it is taken back" |
| The proposal is not read again under the lock | "the work is completed while the proposal waits: the ordinary charge wins and the proposal ends" |
| Nothing is asked just before the send; or the problem report is left out | "... between the confirmation and the send: nothing is sent, the hold stands and the decision ended" |
| The whole hold is sent instead of the decided amount | "proposed by one, confirmed by another: exactly that amount, the fee on it, and the case is closed" |
| The alert stays after the charge | The same test |
| A release that the provider answered with "it was charged" is taken back (the rule stands in two places; both removed) | "the work was completed meanwhile: the release is not taken back, so nobody charges the hold a second time" |
| False report: the same person confirms | "one person reads it, another confirms: a new card is held and charged" |
| False report: a dispute is set aside | "never when the charge was disputed, nor when the read shows a charge or nothing" |
| False report: a newer one does not count | "a report after the read refuses the confirmation ..." |
| A charge that was never sent does not count as proven | "G-COM-002-27, the opposite order: ... is asked for again" |
| "It was charged": a report that disagrees does not count | "a report of another amount that names only the hold, before the read: not booked" |

After the review of `8e287d54a`, each written first and failing (F), or a rule that had no test (N):

| Rule removed | Test that failed |
| --- | --- |
| "Charge again" leaves the decided charge, or a newer proposal, open (F) | "a decided charge was declined, the work was completed and charged again in full: ..." |
| The real charge does not come before the decision, for the homeowner; for the company (F) | "staff freed the hold and the provider had charged it: the homeowner and the company are told the real charge" |
| A charge a person looks at is told as going on (F) | The first of these two |
| News that the hold was charged, or a dispute, just before the send does not count (F) | "... between the confirmation and the send: nothing is sent, and a person has it" |
| The payer or a company member sees the records and the proposal (F) | "the payer, or a member of the paid company, sees neither the records nor the proposal and its words" |
| Confirming without an open item; confirming after the hold was replaced (N) | "confirming: the hold must still be kept, and must still be the one the proposal is about" |
| "Not known" about problem reports counts as none (N) | "nobody can say whether a problem report is open: neither proposed nor confirmed" |
| A raise without an answer does not count (N) | "a raise of the hold whose answer was lost: nothing is charged while nobody knows it" |
| An ended payment of the job that was reported as charged does not count (N) | "an ended payment of the same job is reported as charged: the kept hold is not charged as well" |
| Freeing the hold of an ended payment that was reported as charged (N) | "the payment ended meanwhile, and then its hold was reported as charged: ..." |
| A report about the request does not keep a decided charge from being taken back (N) | "a report about the request itself: a decided charge is not taken back any more, although the work was completed" |

Two things were found this way and corrected: a report that named only the hold, with another amount, did not stop the confirmation of a charge; and a check for a dispute of another payment could never matter, because the database allows one payment of a job at a time, so it is gone.

**Expectations that changed**

- `hold-release.integration`: "never once a release was sent, also when it did not reach the provider" now says that it is taken back when the provider certainly did nothing. A newer read that shows the hold as charged now uses another amount than the hold, because the held amount can be confirmed.
- The table of state changes has 18 rows and 15 arrows (16 and 13 before). Retention and schema counts: 13 migrations and 33 tables of Commerce.
- `contractor-payouts.integration`: the answer has one field more, `unfinished_jobs`. The route matrix has 38 rows (33 before), and the list of commands that start work after the commit has two more.
- Operations: a release that the provider answered with "it was charged" now offers a check, where the page said before that no button helps. The words of `SECOND_PERSON_NEEDED` and `HOLD_NOT_RELEASED` name the new commands.
- Architecture test: the list of reads between domains has two more, Commerce to the job's records and to its visits. The graph still has no circle.
- Worker `commerce-held-report.integration`: the report of what stays after an erasure names 33 tables (30 before). It still equals every table of Commerce.
- API contract test: 8 money amounts in the document (5 before), all in the one approved form.
- Operations `charge-again.test`: "charge again" is also shown after a charge that Fixora held back and never sent (`NOT_ASKED`), because the server can accept it now.
- Homeowner `load.test`: a request that nobody works on asks for its work orders too (two calls, one before), and the list of work orders also names the earlier ones.

- `kept-holds.integration`: the payer's own look at the options no longer answers a proposal with a refusal; it answers none. "read, confirmed, recorded once ..." also expects that the homeowner is told of that charge.
- `UnfinishedWorkCharge.charged_for` can be null, and the company's list has one more outcome, `BEING_CHECKED`. Both are new in this change, so no client is older.

The checks before an ordinary first charge (G-COM-005-24) are the last part of this file. A kept hold that was reported as charged is built: W-13 to W-15.

The kept hold that was reported as charged, each rule broken by hand once (`kept-holds.integration`, "the kept hold of an ended job was reported as charged"):

| Rule removed | Test that failed |
| --- | --- |
| The same person may confirm a real charge | "never one person alone, nor the homeowner, nor a member of the paid company: neither reads nor confirms" |
| A report since the read counts | "a report since the read of ...: read once more first" (two) |
| The open decision ends | "reported after the second person confirmed ..."; "a proposal that waits is over ..." |
| Only while the hold is kept; only when something was reported | "nobody asks this way without a report" (while the job goes on: last part of this file) |
| Not while a charge, or a raise of the hold, is unclear | "a charge whose answer is lost ..."; "a raise of the hold whose answer was lost: nobody asks yet" |
| Never more than the hold | "only the read the second person saw, and never one that shows nothing or more than the hold" |
| A confirmed charge is no confirmed "not charged" | "the database itself: never the same person twice, and one recorded charge for each payment" |
| Reports from before a confirmed read do not stop a new decision | "the same after a decided charge was held back: another one can be decided" |
| The homeowner is told; the company is told | "...: one asks, another confirms, and it is recorded without a fee or a payout, then refunded" (two) |

Expectations that changed with it: the table of state changes has 20 rows and 16 arrows (18 and 15 before); a read of a charge of a hold that still stands says so (`{ found: false, holdStands: true }`, only `found: false` before); `reported_charge` has two more fields; the retention list has one more class. The homeowner's words for a charge nobody decided lost the clause "Fixora asked the card provider to free the amount held on your card", because it is not true for a kept hold.

## Every payment that waits (2026-12-28)

What becomes of a payment that no answer settled, for everything the provider can show and everything that was said before. `kept-holds.integration`, "every payment that waits", runs each cell on real PostgreSQL: one person reads, another one confirms, staff close what they may close. It checks the amount, the fee, the payout and the number of calls to the provider as well. "Waits" always means: with an open item that nobody can close away.

| The payment | Hold still there, later lapsed | Gone | Charged as asked | Charged, less | Charged, more | Shows nothing |
| --- | --- | --- | --- | --- | --- | --- |
| A hold of another amount than asked | Ended | Ended | Recorded (A) | Recorded (A) | Recorded (A) | Waits (C) |
| A kept hold; the job ended after a start | Staff decide | Staff decide | Recorded | Recorded | Recorded (B) | Waits (C) |
| A hold that was said to be charged before the job was called off | Staff decide | Staff decide | Recorded | Recorded | Recorded (B) | Waits (C) |
| A charge for work that goes on or was completed: declined, or its answer lost | Ended | Ended | Recorded | Recorded (A) | Recorded (A) | Waits (C) |
| A charge that staff decided: declined, or its answer lost | Staff decide | Staff decide | Recorded | Recorded | Recorded (B) | Waits (C) |
| A hold that Fixora asked to free: refused, answered as charged, or its answer lost | Freed | Freed | Recorded | Recorded | Recorded (B) | Waits (C) |
| A payment that ended without a charge, and a charge was reported since | Ended | Ended | Recorded (A) | Recorded (A) | Recorded (A) | Waits (C) |

The table is the same when nothing was said before, when a charge of that amount was reported, and when one of another amount was reported; the kept hold and the ended payment are in question only after such a report. After a **dispute** the first two columns wait too (D), and the others stay as they are.

Why a cell waits, and what a mark means:

- **(A) Recorded since 2026-12-29 (G-COM-005-16), and the company's pay waits.** Two people record what was charged, without a fee and without a payout. What the homeowner authorized stays the measure: what is above it is owed back and leaves by a refund. What the company is paid is not settled by it; a named owner decides that.
- **(B) More than the hold.** Recorded as well: the money was taken, and only what is recorded can be given back.
- **(C) The provider shows nothing.** Nobody can know, so nobody records anything. A later read can show it. One exception, open to staff on purpose: the provider declined the charge and nothing says that the card was charged, so the same charge may be tried once more.
- **(D) A dispute is never set aside,** because only a charge can be disputed. Once the provider shows the charge, it is recorded and the dispute is joined to it.

**Box 4 is not ticked with this.** The box says: "Each exception kind is resolved by the fallback through commands only." Every cell in which the provider's record is clear has a command now. What is left waits because nobody can know (C), or because a dispute speaks against the record (D); a later read settles both. A first hold, a raise and a refund of which the provider shows nothing are G-COM-002-16, a change of its own. The reviewer of the completing pull request judges the box.

**A first hold whose answer was lost** is not in the table, because Fixora does not know the hold yet. Shown as held as asked, or as not held, one person confirms it. When the provider shows nothing, for example because the request never arrived, it waits (C) until two people end it (G-COM-002-16, built 2026-12-29, last part of this file; the same for a raise, a charge and a refund). Until then the homeowner reads "Waiting for the card provider" and is offered nothing.

**One person is enough in one case.** A read shows a charge, a newer read of the same request shows that hold gone, and nothing else ever said that it was charged: then one person's confirmation ends the payment. The newest record of the provider answers the older one, and no report or answer speaks against it. A charge that was shown under another request of the hold, a report, an answer or a dispute still asks for two people.

Beside the table: a report or an answer that names **another** hold as charged stops every confirmation, and so do two tries with different fees, when the provider's record names no fee that fits one of them (G-COM-005-21). A report that arrives while the job goes on is given to a person by the regular check of unmatched reports, and the hold is not charged until two people settled it (G-COM-005-24, last part of this file).

**Open, each blocks live keys** (register G-COM-004-1, checklist Z-100): the approved words and the legal side of the charge for unfinished work; a message to the homeowner; how the company is paid for it; the support line that takes an objection. **Only the provider's sandbox can show:** that a charge below the hold frees the rest; the answer to a release of a charged hold; a refund of a charge that carried no Fixora fee; what a read shows for a cancelled hold.

## A charge of another amount, for work that goes on or was completed (G-COM-005-16, 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction, looked at again before live keys.** No pay rule is made here: two people record a fact, and the company's pay waits.

| # | Decision | Rejected |
| --- | --- | --- |
| O-1 | Two different people record exactly what the provider shows as charged, for every payment that waits and for one that had ended. One asks, another confirms that read; the rules of points 4a and 4b of the Commerce amendment of 2026-12-28 hold | Leaving it blocked: nothing could be refunded, because only a recorded charge can be |
| O-2 | What the homeowner authorized is the measure. What is above it is owed back, and it leaves only by the ordinary refund | A refund that starts by itself: money would move without a person's decision |
| O-3 | Charged less than authorized: recorded, and nobody is charged again by Fixora | A second charge for the rest |
| O-4 | No fee and no company share is recorded, so no payout can follow, also after a refund. The company sees that its pay waits, and staff read that the commerce lead decides | A share from the wrong amount, or from the approved price: both are pay rules that nobody agreed |
| O-5 | More than the hold is recorded too | Refusing it: the money that was taken could not be given back |
| O-6 | A payment that had ended while a newer one of the job stands is recorded beside it (`beside_live`), owed back whole. It can be refunded or disputed there, never held or charged. The database keeps one payment for each job that can still be held or charged | Ending the newer payment: the homeowner agreed to that one |
| O-7 | The newer payment is not charged until all of the earlier charge was given back for certain: by confirmed refunds, by a dispute that the bank decided for the homeowner (O-10), or both. A refund that is unclear counts as not given back | Trusting a refund that was only asked for: the homeowner could pay twice |
| O-8 | When both could happen at once, a new payment and the recording as the job's own, the database lets one of them through; pressed again, the charge is recorded beside | A check in the code only |
| O-9 | What the charge is for follows what became of the job, asked before any lock, never Commerce's own items or decisions. The regular check asks again and corrects `ENDED` and `APPROVED_PRICE` into each other, with an audit record. An unknown job refuses (`JOB_UNKNOWN`) | Taking an open item about a kept hold as "the job ended": the work can be completed after that, and a review is confirmed only once, so the wrong answer stayed for good |
| O-10 | A dispute that ended `LOST` counts exactly the disputed amount as given back; `WON` or an inquiry leaves it owed and opens the ordinary refund again, with every rule. Until the outcome is clear, nothing moves | Only a refund releases the newer payment: after a dispute nothing could move any more, whatever the bank decided |
| O-11 | When the newer payment was charged before the earlier charge was found, its payout is not held, and other words are shown | Holding it: the company did that work, and that charge was an ordinary one |
| O-12 | A dispute report that came before its charge was recorded counts until the regular check joined it, also when its item was closed with the recording | Counting it as dealt with: a refund could leave beside money that the bank gives back |
| O-13 | A report that was never recorded as a dispute (the rules refused it, or its receipt is gone) leaves the charge undecided, whatever state the payment reads and also after its item was closed. The refund, its repeat, the claim just before the send and the newer payment all ask the same rule (`given-back.ts`) | Closing the item as the answer: one person's word would let money leave that the bank may have given back already |
| O-14 | What settles it, and two reports that contradict each other, is the staff check of the disputes at the provider. The provider's list now names each amount, and what it shows as lost in all is kept (`commerce.dispute_check_returns`). It counts only when the list has every known dispute, all ended, no item about one is open, and no report came after the check | A second person who only confirms what the first one says |
| O-15 | Whoever asked for that check, or closed an item about the dispute, neither asks for the refund nor repeats it | One person alone deciding that money leaves |
| O-15a | Once there is a check, only the latest one decides, also against reports that agree with each other, as for a payout. A check that could not be read leaves the charge undecided until somebody checks again | The reports as the answer when the check does not settle it: the provider may show a dispute that nobody reported |
| O-16 | G-COM-005-34: O-13 to O-15 hold for every charged payment that does not read `DISPUTED` and of which the provider confirmed a dispute report. An ordinary payment that reads `DISPUTED` keeps its rule, no refund | A second set of rules for ordinary payments: two answers to one question |
| O-17 | Of such an ordinary payment, a list read to its end that shows no dispute settles it: nothing was given back. Without that way out a report made by mistake would block the refund for good. It settles nothing once a report said that the bank took the money, or an earlier check may have shown a loss: the provider keeps ended disputes in its list, so an empty one then contradicts what is known | Closing the item as the answer (what G-COM-002-26 allowed until now) |
| O-18 | Once staff asked for a check of such a payment, its payout goes only when the latest check says that nothing was given back. An item names the payout while it waits and stays until then | Letting another person release it after the item was closed: the check already said why not |
| O-19 | G-COM-005-34 (b): when the provider's whole list never shows a dispute that was reported, the highest reported amount of each stays aside, and an ordinary refund of the rest can go, asked for by another person than the one who checked. No new command and no table: it is worked out from the reports and the check | A person who says how the dispute ended: nobody at Fixora can know it, and money could leave twice. Taking the amount as given back: a newer payment would be charged although the homeowner may not have it |

**What each one sees.** The homeowner: what they authorized, what was charged, what is still owed back (only a confirmed refund lowers it), and whom to ask; no date is promised, and no new card is offered while an earlier charge is owed back. While a dispute is undecided no refund is announced. The company: "Pay on hold" for that job, without the amounts. The technician: no payout yet, as before. Staff: the same amounts, the refund, and that the pay waits for the commerce lead.

**Tests:** `ended-charge.integration` (the charge beside a newer payment, the refund that is unclear, the race, every ending of a dispute, several earlier payments, a newer payment charged first), `dispute-result.test`, `kept-holds.integration` "every payment that waits", `other-amount-schema.integration` (the constraints themselves, two sessions at once), `contractor-payouts.integration`; in the browser Operations `kept-hold.spec`, `ho-013-payment-states.spec`, `con-010-payouts-states.spec`.

**Open, blocks live keys:** what the company is paid after such a charge; a refund of another amount (its own change); the wording; the proof with the provider's sandbox. A dispute whose check keeps showing it as open, or not at all, leaves the charge undecided: tell the commerce lead. Disputes of an ordinary payment that was partly refunded are O-16 and O-17 (tests: `dispute-facts.integration` "G-COM-005-34", `dispute-check.spec`).

## Which fee was taken, when a charge was tried with different fees (G-COM-005-21, 2026-12-29)

Tier HIGH, test money only; recommended option under the part-owner's standing instruction.

| # | Decision | Rejected |
| --- | --- | --- |
| F-1 | The read of a charge also keeps the platform fee that the provider's record names on it (`platform.payment_closed_call_fees`, migration 0176) | Asking again at the confirmation: a person confirms exactly the read they saw |
| F-2 | The try that was sent for the charged amount and asked for exactly that fee gives the rule of the split. A try for another amount says nothing, although another rate may have given the same fee | The newest try: it may have taken nothing |
| F-3 | A fee in the record that no try for the charged amount asked for: refused (`FEES_DIFFER`), also when every try was sent at the same rate. No fee in the record: refused only when the tries were sent at different rates; at one rate the charge is recorded by it | Recording the fee that was asked although the provider names another one |
| F-4 | The adapter reads the fee from the charge itself, and reads none when the balance transaction lists its fees and does not name exactly this one | The fee on the payment intent: a later try that failed may have changed it |

**Tests:** `closed-charge.integration` "two tries that carried different fees" (seven), `kept-holds.integration` "tries for different amounts asked for the same fee ...", `calls.integration` "the platform fee of the charge is kept with the read ...", `answers.test`, `adapter.test`. **Open, blocks live keys:** the sandbox proof that the provider names the fee this way (G-COM-005-11).

## News before the first charge (G-COM-005-24, 2026-12-29)

Tier HIGH, test money only. Recommended option taken under the part-owner's standing instruction, looked at again before live keys.

**What was wrong.** The card is held and the work goes on. Something says that this hold was charged already: a report that names only the hold, or a dispute. The first ordinary charge was asked for and sent all the same, because only a second try, and the charge of a kept hold, looked for such news. The provider would most likely refuse it, but Fixora relied on that. Nobody could check the report either, and the homeowner still read "Nothing has been charged".

| # | Decision | Rejected |
| --- | --- | --- |
| N-1 | Every charge asks, at the button and again when the call is claimed, whether anything said that this hold was charged. The payment is locked first, as a report and a dispute lock it: the news is seen, or it comes after the send | Asking only at the button: the news can come in between |
| N-2 | A charge that is stopped this way is closed as not sent and stays with a person | Sending it later by itself |
| N-3 | The way out is the one of a kept hold, also while the job goes on: one person asks the provider, another confirms. Charged: recorded, with what was authorized as the measure (O-1 to O-4). Still on the card: the report is set aside, and the card can be charged. A charge that was already asked for stays owed, and an open item goes on saying so. Gone: the report is set aside and the payment ends, unless the job has ended: staff then decide | A way of its own, with other rules. Closing every item: nobody would be told that the charge is owed, and once the hold ran out nothing could end the payment |
| N-4 | The homeowner reads that a person at Fixora is checking the payment, and that no charge is recorded. A new total is not offered to be held meanwhile; the command refuses it, and a raise that was already asked for is not sent | Saying nothing: "Nothing has been charged" may be untrue |

A dispute is never set aside: when the provider does not show a charge, the payment waits. Until two people settled it the company's payout waits as well, because no charge is recorded.

**Tests:** `kept-holds.integration`, "news that the hold was charged, while the job goes on"; in the browser `ho-013-payment-states.spec`.

## A second refund only after a check at the provider (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Closes point 5 of G-COM-005-13, the open part of G-COM-002-23 and the send of the third case of G-COM-002-29.

**The rule in one line.** What a person saw at the provider counts, not the answer to a request.

| # | Decision | Why |
| --- | --- | --- |
| RC-1 | Before a further refund, every earlier one that was sent and is not recorded as paid needs a check: a staff `READ` of its request, together with the provider's whole list of refunds of the charge | A person looks, once per refund |
| RC-2 | A check is clear only if the request shows nothing paid and the list agrees with the refunds Fixora recorded, with the same reference and amount | Both are needed |
| RC-3 | It counts only if it began after the last moment the provider could still answer the request, and after the provider's newest report of a refund that nothing connects | No waiting time is invented; a later report asks for a new check |
| RC-4 | If the outcome was ever in doubt, another person than the one who checked asks for the refund. Only a refund whose one request the provider itself declined or rejected, with nothing ever saying otherwise, needs no second person. **Code holds the rule of two people, not the database** | Two people where a judgement is needed; an ordinary decline works as the decision of 2026-12-24 says |
| RC-5 | Asked again in the claim, just before the send. If it no longer holds, nothing is sent and the request stays open. The regular check tells a person with an item, and `SEND_AGAIN` sends it once the check is done; before that it is refused with the reason (`EARLIER_REFUND_NOT_CHECKED`) | News can arrive in between. The refund is still owed |
| RC-6 | A list that does not agree opens `PROVIDER_ANSWER_CONFLICT` and stops every further refund of the payment, also when the read itself found something, and also when a recorded refund is not there as recorded | A person must look at the provider |
| RC-7 | `READ` never sends a refund. `SEND_AGAIN` does, for an open request the provider did not take or that was never sent | A question must not move money |
| RC-8 | The checks are kept in `commerce.refund_checks` (migration `0172`), append only, and kept like the other money records until their periods are decided (OD-W6-14) | The rule needs who checked and when |
| RC-9 | A check replaces another one only if it began after the other was kept | Two people can ask at the same time |
| RC-10 | RC-6 is about the payment, not about the refund that was asked about. It ends only when a later list agrees, and then another person than the one who looked asks for the refund. When that refund is recorded as paid by then, its `READ` reads the list again and nothing else (`refund_list_operation_id` for staff), until two different people have seen it agree: one of them may be the person who asked for the refund that waits | Closing an item or confirming one refund says nothing about the others |

**The limit.** What may be refunded counts what Fixora recorded. That rests on RC-2, RC-6 and RC-10.

**Broken by hand (18), each restored.** For RC-4, RC-5, RC-6, RC-9 and RC-10: a test fails for each.

**Open, by area.**

- G-COM-005-13, point 1: only the sandbox run can answer it (Z-63).
- A refund made by hand in the provider's dashboard stops every further refund of the payment. No command records it yet.
- ~~A refund paid with another amount than asked has no command.~~ Closed by the last part of this plan.
- **A recorded refund that later fails at the provider, or is not in its list:** a person has an item, and no further refund of the payment goes out. No command takes the recorded refund back yet, so it ends only when the list agrees again.
- A report of a refund that nothing connects asks for new checks on other payments too, because it cannot be told which payment it is about.
- A read that failed counts as a doubt, so a second person is needed from then on.
- ~~`READ` still sends a raise or a charge again.~~ Closed by the next part.

Tests: RC = `refund-checks.integration.test.ts`.

## A request that never arrived can be ended by two people (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Closes G-COM-002-16 for a first hold, a raise, a charge and a refund.

**The rule in one line.** One person asks the provider, another one confirms what it showed, and only when the request cannot arrive any more.

| # | Decision | Why |
| --- | --- | --- |
| NT-1 | A `READ` sends nothing, for every kind of request. `SEND_AGAIN` is an order of its own | A question must not move money. It completes RC-7 |
| NT-2 | `SEND_AGAIN` never sends a first hold | The homeowner enters the card again; a hold that comes days later surprises them |
| NT-3 | The proof is the provider's own record, one per kind: the customer's whole list of holds, the charge's whole list of refunds (each of them known to Fixora), the hold that still stands uncharged, or the hold that still has its earlier amount, also after an earlier raise | "Not found" by an id is no proof (ADR-0019 PC-5), and a search can lag behind |
| NT-4 | Only a read that began after the 23 hours in which Fixora may send the request, and after its last answer could come, counts (`TOO_EARLY`) | A late arrival is excluded by a limit that exists already. No new time is invented |
| NT-5 | Another person confirms exactly that read. The database holds it too | Two people where a judgement is needed; the check in the program alone could be passed by |
| NT-6 | Refused when anything ever said that the money moved, also after its item was closed (`REPORT_DISAGREES`) | Such a case has a way of its own: `CONFIRM`, or the open points above |
| NT-7 | The request is closed as one that took nothing, and no fact is invented for the provider | A later report still opens an item and stands in the way again |
| NT-8 | A charge or a refund that is ended this way opens a `PROVIDER_NOT_APPLIED` item. Asking for it again closes it; for a refund, one that covers its amount | It is still owed, and nothing else would show it |
| NT-9 | Reads can overlap. One counts only if it began after every read that did not prove it was kept, and a read that is kept after the two people were done opens an item when it shows something of the request. One that only proves nothing opens none | The same as RC-9. A read that shows nothing is no sign, and for a charge its item would stand in the way until the hold ran out |
| NT-10 | For a refund, the read's list of refunds counts as in RC-6 and RC-10. Once the request is ended, its `READ` reads the list again when a list did not agree or an unknown refund was reported since | No dead end, and no further refund on old knowledge |
| NT-11 | A raise is also ended when its hold is gone and was never charged. Its payment ends with it | Whether the raise arrived does not matter then. Otherwise no charge, no new card and no release was possible |
| NT-12 | The confirmation is read after the request's lock, in a statement of its own | A lock that waited sees the locked row as it is now, but another table as it was before |
| NT-13 | The homeowner reads that a refund did not go through and is still owed, until a later refund covers it or a staff member closes the item. Then, and while the bank decides a dispute, only that it did not go through | "Waiting for the card provider" was not true any more |

**Broken by hand, each restored.** The first version said here that NT-4 to NT-6 were all held by tests. That was wrong: a review broke 24 rules, and 14 were caught by no test, because in a full case several signs come together and hide each other. Each sign and each time limit is now asked for alone (`not-taken.test.ts`), and the rest in the full cases. 34 rules were broken again, one at a time, and a test fails for each.

**Open, by area.**

- A raise that did arrive, but whose answer and report were both lost, stays open until the provider reports it or its hold ends.
- A raise that the provider **refused** because its hold is gone leaves the payment as it was. While the job goes on at the new price, nothing ends that payment yet: the hold is not charged, and no new card is asked for.
- A payout that never arrived has its own rules (G-COM-005-9, G-COM-005-19). The same pattern can serve it.
- ~~A refund paid with another amount than asked, or shown under a reference that another refund holds.~~ Closed by the next part.
- Whether the provider's lists are complete after 23 hours can only be seen in its sandbox (Z-63).
- After an incident the provider may still make something later (ADR-0021, amendment of 2026-12-29). Fixora sees it only once it is reported.

Tests: NT = `not-taken.test.ts` and `not-taken.integration.test.ts`; in the browser `never-arrived.spec.ts`.

## A refund that the provider shows otherwise can be settled by two people (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Closes G-COM-005-17, the refund part of G-COM-005-20 and point 6 of G-COM-005-13.

**The rule in one line.** Fixora records what the provider shows, never what somebody types, and the limit for further refunds counts exactly that.

| # | Decision | Why |
| --- | --- | --- |
| RS-1 | A `READ` of a closed refund also keeps a refund that the provider paid with another amount than asked | Before, it was only "nothing", so nobody could act on it |
| RS-2 | Another amount, or exactly the asked one while a report or an earlier answer said something else, is recorded by two people: one asked the provider, another one confirms exactly that read. The database holds it too | A judgement which of two answers is right |
| RS-3 | Exactly the asked amount, and nothing says otherwise: one person, as before | Nothing to judge |
| RS-4 | Two people also need the provider's whole list of refunds from the same read | The other word may be about a second refund |
| RS-5 | Refused when a report since the read says something else, or a newer read exists | Only the newest fact counts |
| RS-6 | The refund keeps what was asked and what was given back. Everything that counts money uses what was given back: the limit, the payment's state, the event, the comparison with the provider's list, the homeowner's page | Then the rest may go, and never more than was charged |
| RS-7 | More than was charged, together with every other refund, is never recorded | Fails closed; a person has the item. The whole charge, given back for a part of it while nothing else was given back, cannot be recorded either: no arrow leads from charged to fully refunded in one step (OD-COM-003-01). The page then offers nothing to confirm; the item stays, and the commerce lead decides |
| RS-8 | A refund that the provider shows as paid under the reference that Fixora recorded for another refund took nothing of its own. Two people end it with `CONFIRM_NOT_TAKEN` (rules NT-4, NT-5, NT-9 and NT-10) | One refund at the provider is one refund here. Money went back once |
| RS-9 | The same way ends a refund that was sent more than once and then declined, when the list shows no paid refund that Fixora does not know | The decline says nothing about the first try; the provider's own list does |
| RS-10 | From then on that reference says nothing about the ended refund. News under any other name still opens an item and stops every further refund | Otherwise the ended refund would stay in doubt for good |
| RS-11 | While a refund paid with another amount waits to be confirmed, its item cannot be closed by hand (`CONFIRMATION_WAITING`), as for one paid as asked | Before, closing it was the only way on. Now it would hide money that went back |
| RS-12 | A declined refund is owed as well, and the payer reads it (`not_paid`), until it is paid, covered or closed. Not while the provider last showed it as still on its way. During a dispute the payer reads that nothing is promised; staff still read that it is owed | Before, an owed refund that was sent again and declined looked as if it were still coming |
| RS-13 | An item names the refund that it is about (`refund_id`, staff only) | A second refund that only waits must not read as owed |
| RS-14 | One rule says what is still owed for refunds that were not paid (`refund-cover.ts`), for the payer's page, the staff page, the items and the commands. A refund that is asked for while others are owed goes against them, the oldest first, and no amount counts for two of them. One that is sent again is paid for itself: it takes the place of an earlier one only as a whole, as it did while it was owed (independent review, 2026-12-29). So one is covered by refunds asked for later that are paid or on their way and give back all of it; by a later one of at least the amount that was not paid either (then that one is owed); or when it was asked for in place of an earlier one that was paid after all. Staff read `covered`, and it cannot be sent again (`REFUND_COVERED`) | Two rules said two things: a refund given back by another one could be sent once more. And when each was judged by itself, one amount that was paid hid two that were owed |
| RS-15 | The item of a covered refund is not closed by itself; the page says to close it | A closed item counts as a person's check, and a cover that fails makes the refund owed again |
| RS-16 | A declined refund stops counting against what can still be refunded once paid refunds gave all of it back, or gave back a part and the one that is asked for now gives the rest. One of which nothing was given back goes on counting: it is sent again instead, or closed as not owed (RS-19). It needs the proof that sending it again needs: declined at its only try, never said to be paid; and whoever closed a conflict about it cannot use this. It is read when staff ask for a refund (with a reason; the audit names it, `declined_refunds_given_back`) and once more under the payment's lock just before the send. Its record does not change | It counted for good, so an amount that is really owed could not go out any more. A step in which staff withdraw it was the other option: the record of 2026-12-24 says that a refund that was sent is never withdrawn |
| RS-17 | A later refund that was not paid and that a person closes as not owed stands in for nothing any more: the earlier one whose place it took is owed again. When the item of that one was closed meanwhile, a new one is opened. The same when the later one was never sent and is withdrawn | Otherwise the earlier amount would be owed and shown nowhere |
| RS-18 | When others gave back a part of a refund, the pages say what is left (`still_owed_amount`). It is not sent again then (`REFUND_PARTLY_COVERED`): staff ask for a new refund of the rest | It is sent again for the same amount only (record of 2026-12-24), and that would give back more than is owed |
| RS-19 | A declined refund that a person closed as not owed stops counting too, under the same proof as RS-16. Its record does not change, and it can still be sent again as long as nothing was given back in its place: then it counts | A refund that was too large and was declined kept the smaller amount, the one that is really owed, from going out (G-COM-002-29) |

**Broken by hand, each restored.** 37 rules, one at a time: 36 made a test fail. The one left compares the currency of a refund that the provider paid with another amount; it cannot fail while only USD exists.

**Open, by area.**

- Two refunds that were not paid can together read as more than the charge, when neither covers the other. What is really given back never is: the limit counts each time.
- When a refund that was asked for with one amount pays less (RS-2), only the two amounts on it say so. Staff ask for the rest as a new refund.
- Which owed refund a new one is for is a rule (the oldest first), not something staff choose. The sum that is owed is right either way.
- G-COM-005-13, points 1 and 4: only the sandbox run can answer point 1 (Z-63); point 4 waits for the charge's own rule (G-COM-005-16).
- A refund that Fixora never asked for, for example one made by hand in the provider's dashboard, has no command. It stops every further refund of the payment.
- A recorded refund that later fails at the provider: built in the next part (G-COM-005-37).
- The other part of G-COM-005-20, a charge, and a fee that is not known (G-COM-005-21) have rules of their own.

Tests: RS = `refund-shown.integration.test.ts`; in the browser `refunds.spec.ts`.

## A refund that fails after it was recorded as paid can be taken back by two people (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** For G-COM-005-37. Follows the part above.

**Seen in the provider's sandbox on 2026-12-29:** a refund was answered as paid and reported as failed more than a minute later. Until now the homeowner went on reading "refunded", and the amount could never be given back again.

**The rule in one line.** A report never changes the record; the provider's own record of that refund, asked for by one person and confirmed by another, does.

| # | Decision | Why |
| --- | --- | --- |
| RF-1 | While the last word is that a recorded refund failed, the homeowner reads that Fixora is checking it (`in_question`), never that the money went back, on every page that shows the payment | The money may not have arrived |
| RF-2 | Meanwhile no other refund of the payment is sent, and the item about it cannot be closed by hand (`CONFIRMATION_WAITING`) before the provider was asked | Otherwise it would hide a refund that never arrived |
| RF-3 | `READ` asks for exactly the recorded refund by its own reference. Any other answer (paid, pending, nothing, another refund) proves nothing | Absence is no proof |
| RF-4 | Another person than the one who asked confirms it (`CONFIRM`). The database refuses the same person twice, and lets a refund leave "paid" only with such a row about exactly that record | A judgement that makes money owed again |
| RF-5 | Refused when a report since the read says that it was paid, or a newer read exists | Only the newest fact counts |
| RF-6 | Then it is a refund that took nothing, with every rule that exists for one: owed, asked for again under the same checks, sent again (`RetryDeclinedRefund`), named by an item, covered by a refund that replaces it. The payment stands where its other refunds leave it | One set of rules, not a second one |
| RF-7 | It is owed since it was taken back. A refund that was paid beside it before does not cover it, and one new refund never covers two that are owed | The cover rule of RS-14 took every later refund for a replacement. Two refunds that both failed would have read as settled by one |
| RF-8 | "Paid after all" later opens an item, counts against the limit again and stops other refunds. A new read and its confirmation record it, not by the person who took it back. Beside a full replacement it can never be recorded above the charge | Never two refunds, never more than was charged |
| RF-9 | A dispute does not stop the record from being put right, and no refund is sent during one | The record must be true while the bank decides |
| RF-10 | Taking a refund back sets aside only what was said about that very refund at the provider. Reports, answers of the call and the provider's list that tell of another one still count against the limit; the item about it stays open, and none is closed while the list does not agree | Another refund may have been paid under the same request |
| RF-11 | No refund is asked for or sent while a recorded refund of the payment is said to have failed, whatever became of the alert (`EARLIER_REFUND_NOT_CHECKED`). Staff check it beside that refund, as in RF-3 | An alert may have been closed before this rule existed |
| RF-12 | While "paid after all" is open, the payer reads that a person checks the refund, not that the card provider is waited for | It is a person who settles it |
| RF-13 | Who may ask for the money again after two people settled a refund is one rule for both commands, OD-COM-002-05. It is not part of this change: it comes with the next one of this requirement, which keeps on the request who confirmed it. **Deadline:** before live keys | One rule in one place, not half of it here |
| RF-14 | An answer "paid" is not recorded once the provider reported that this very refund failed (`applyEstablished`): two people settle it | A repeat under the same id gives the first answer back unchanged (sandbox, 2026-12-29), so it may be older than the report. It was recorded as paid when the report named only the provider's refund and not our request |
| RF-15 | A refund that was answered as paid or pending, was never recorded, and failed afterwards is ended by two people with `CONFIRM_NOT_TAKEN`. The answer proves nothing then; a report that it was paid still does, and refuses it | It counted for good, with no command to end it |
| RF-16 | A repeated report that a refund failed opens no new item once two people settled that it took nothing, nor when it was received before the read that shows the refund as paid. RF-14 also holds for a kept report "paid" | It tells nobody anything new, and an open item stops every further refund |

**What the staff page does.** It names the refund that is in question, asks the provider with one press, and offers the confirmation only to a colleague of whoever asked.

**Open, by area.**

- If the provider never reports that a refund failed, or its report is lost, nothing here notices it (the check of all refunds of a payment would).
- Fixora sends no event that a published `REFUND_COMPLETED` no longer holds. No other domain keeps the amount today.
- A page that shows "refunded" and stays open does not ask again by itself. It shows the change when it is opened again.
- What the real provider does on a connected account (Z-63).

Tests: `refund-failed.integration.test.ts`; in the browser `refunds.spec.ts`; the homeowner's words in `payment-view.test.tsx`.

## A refund given back another way than to the card (G-COM-005-40, 2026-12-29, its own pull request)

**Test money only.** The recommended option, taken under the part-owner's standing instruction. Which way is allowed (for example a bank transfer or a check), and who does it, is an owner's rule and stays open; it is settled before live keys.

**Why.** The card provider can end up not returning a refund to the card. Sending it again does not help then, and the customer is still owed the money. Until now Fixora had no way to record that people gave it back.

| # | Decision | Why |
| --- | --- | --- |
| RO-1 | Fixora moves no money and asks no provider. It records what people did: the day, the amount, a reference and a reason | It must never look like a second way to pay out |
| RO-2 | One person writes it down, another one confirms exactly that record. It counts from the confirmation on, and never before. The database refuses the same person twice | Whoever says that the money went out does not also settle that it did |
| RO-3 | Only for a refund that was really sent, did not go through, and is still owed (`REFUND_NEVER_SENT`, `REFUND_NOT_OWED`), and never for more than is left of it (`MORE_THAN_OWED`). Commands look at that at both steps; the database holds the refund's own amount as the limit | Nothing is given back twice |
| RO-4 | It hangs on the refund that did not go through. That refund stays `REQUESTED`, the payment keeps its state, and no event is published | The provider returned nothing, and the record of the provider's refunds stays true |
| RO-5 | It counts against the charge for good, together with every other refund, whatever becomes of its refund. What is left is given back with a new refund, or recorded in the same way | Together never more than was charged, as far as Fixora can hold it. Not when the provider pays the refund out after all: then the customer can have more, and a person is told (RO-9) |
| RO-6 | It is money the customer has: it lowers what is still owed, closes the refund's item once all of it is given back, and holds the company's payout as a refund does | One set of rules for money that went back |
| RO-7 | Both steps make every check of `RefundPayment`: never the payer or a member of the paid company, no dispute that is not settled, no other refund without an answer, every earlier refund checked at the provider, a sign-in with two factors within 15 minutes. Whoever may not ask for the refund again (OD-COM-002-05) may not write one down | Otherwise it would be a way around them |
| RO-8 | A newer record takes the place of one that nobody confirmed (`OUTSIDE_RECORD_REPLACED`), or it is withdrawn (RO-13); a confirmed one is never changed or taken back | A typing mistake is put right by writing it down again, before it counts |
| RO-9 | "Paid after all" at the provider later records nothing by itself: it opens an item, and people settle it | Only a person can judge what is right then |
| RO-10 | The customer reads the amount and the day, and what is still owed. Staff also read the reference and both people | The customer must be able to check it |
| RO-11 | No way of paying back is asked for or named, and the page tells staff to use only one that was approved (Placeholder) | The rule is the owner's |
| RO-12 | While a record waits for the second person, no refund of that payment is asked for, sent again or sent, whatever its amount (`OUTSIDE_RECORD_WAITING`). It is looked at under the payment's lock, and once more just before a send. And no record is written while a refund of the payment is on its way (`EARLIER_REQUEST_UNDECIDED`) | Fixora cannot tell which money a refund would be, so people first settle the record |
| RO-13 | A record that waits can be withdrawn, with a reason, by whoever wrote it or by another person who may refund: also once its refund is not owed any more. The row stays and reads "withdrawn". A record is decided once: the database holds one decision for it | A wrong record must not hold refunds for ever, and nothing disappears |
| RO-14 | A record that nobody confirmed stays on the page once its refund is not owed any more, and says that it is not counted and that staff check what the customer got. Both refund forms name the record that waits, and name money that was given back another way | It must not vanish while a question is left |
| RO-15 | The customer reads that another refund is for the rest, once one is; only a refund that staff closed with a part left names the way to ask | Nothing is left to ask then |

**Open, by area.** Which way is allowed and who does it. A confirmed record that turns out to be wrong has no command yet; the commerce lead settles it. A refund of which a part was given back another way still counts as a whole against the charge when a further one is asked for: too strict, never too loose (register G-COM-005-40). What becomes of Fixora's fee is G-COM-005-41, next part.

Tests: RO = `refund-outside.integration.test.ts`, `refund-cover.test.ts`, `machines.test.ts`; the pages `refund-offer.test.ts`, `refunds.test.tsx`, `payment-view.test.tsx`; in the browser `refunds.spec.ts`.

## Fixora's fee after a refund that failed (2026-12-30, G-COM-005-41, its own pull request)

**Test money only.** Recommended option under the part-owner's standing instruction.

**The rule in one line.** Staff see what Fixora really kept of its fee, in the provider's own numbers.

| # | Decision | Why |
| --- | --- | --- |
| FE-1 | The fee is read from the provider, never worked out | A share that was returned does not come back by itself when the refund fails |
| FE-2 | It is read only with the provider's list of refunds, when a staff member checks a refund | That is when somebody looks, and it adds no new request to press |
| FE-3 | If it cannot be read, the list of refunds counts all the same, and the page shows the last fee it knows, with its time | The checks before a further refund must not depend on it |
| FE-4 | A reading is kept beside its check and never changed. The one that was asked for last counts | Two readings can overlap |
| FE-5 | Only staff read it. The payer and the company do not | It is about Fixora and the company, and the rule for the company is open |
| FE-6 | No payout, limit or refund uses it | Whether the company gives the share back is an owner's question |

**Open, by area.** Whether and how the company gives that share back: an owner's question, before live keys. The run against the provider's test mode is done by whoever holds that access.

Tests: `refund-failed.integration.test.ts`, `adapter.test.ts`, `testing.test.ts`, `refund-offer.test.ts`; in test mode the case "Fixora's fee of the charge beside its refunds".

## Whoever sets up a company's account does not pay it (2026-12-29, its own pull request)

**Test money only.** OD-COM-002-06, option B, taken as the recommended option under the part-owner's standing instruction. The final rule stays the owner's, before live keys.

**The rule in one line.** No one person both has a hand in where a company's money goes and sends it there.

| # | Decision | Why |
| --- | --- | --- |
| PP-1 | A staff member who starts a company's setup, goes on with an open one, repairs a lost one (confirms or asks again) or asks for another setup address never releases a payout of that company: not the first time, not after a failure, not again. The refusal is `PAYEE_SET_UP_BY_YOU`; any other permitted person can do it | Whoever has the setup address enters the bank account |
| PP-2 | The person is recorded before the provider is asked, in the same transaction as the request | The answer may carry the address, and a lost answer may still have reached them |
| PP-3 | Looking for a lost account does not count | It is a question only and shows no address |
| PP-4 | The database refuses it as well, for a release and for a repeat, as it already does when one person releases and repeats | The rule holds whatever command comes later |
| PP-5 | It holds for good and for this one company; there is no command to lift it | An address may work longer than anybody remembers it |
| PP-6 | The homeowner who pays for the job, should they also be staff, releases and retries no payout of it. Starting again and repeating refused that already | One rule for all four commands |
| PP-7 | Staff read it before they press: each of these forms says that another person will have to send the payouts. On a waiting payout the page tells everybody who cannot send it, beside the button; the server refuses that person (FIX-OPSW-008 D-9) | Nobody should be stuck without knowing why |
| PP-8 | The same thought for refunds (OD-COM-002-05): whoever confirmed that a refund took nothing does not ask for that money again, neither with a new refund nor by sending it again (`SECOND_PERSON_NEEDED`), until later refunds gave it back, also when it was the same refund sent again. The one who only asked the provider may. The page says so before the press | Confirming is the judgement; if it is wrong, the customer is paid twice |
| PP-9 | It holds in the other order too: whoever released a payout of the company, or sent one again, gets no setup address of it, starts none of its setups and repairs none of its accounts (`PAYOUT_SENT_BY_YOU`), and the database refuses it as well. Another staff member does it, and the page says so | Who sent money first and changes the account afterwards has both in hand just the same |
| PP-10 | A release and a setup at the same moment wait for each other (one lock for the company at the provider), and the one that comes second is refused | Neither may miss what the other one is still writing |
| PP-11 | Just before the money is sent, once in the check and once in the claim itself, Fixora looks again at who released and who repeated. If one of them counts as a person who set the company up, nothing is sent, an item says so, and another person starts the payout again | A record from before this rule may name one person for both |

**Already there before this rule.** The migration counts everybody who asked for an account. Who before it only repaired a lost account, or only asked for another address, is in the audit record and not in the new list. A person who both set a company up and released a payout of it before the rule is counted too; a payout of theirs that still waits is not sent (PP-11). No real account exists.

**Open, by area.** No number is invented here.

- **G-COM-005-35:** what Fixora learns when a company's bank account changes later, and what then happens to its payouts.
- **G-COM-005-36:** how many card setups and refused cards one person may have. To be counted, per person: card pages asked for, cards refused. The owner sets for each how many in which time, and what then happens (OD-SEC-002-01). Until then nothing is limited and no number is assumed.
- **A small team.** With only one or two people who can do both, a company's payouts may find nobody who may send them. They then wait and are not lost: each stays in its state, and its page says to those people why they cannot send it, who can, and to tell the commerce lead if nobody can. The way out is to give one more person the right to send payouts, or to let the same one person do every company's setup. The rule has no switch. **It can also stop the setup:** once everybody who may do both has sent this company a payout, nobody can start its setup, repair its account or ask for a new address (PP-9), until one more person gets the right to do it. **To send a payout again needs a third person:** not the one who released it, and not one who set the company up. Refunds need no third person (PP-8): the one who asked the provider sends the money. If that one also read the provider's list since, the one who confirmed reads it once more, and then the other one may ask. With one person only, neither the confirmation nor the refund is possible, and the refund stays shown as owed. Which people these are is the owner's choice (OD-COM-002-06, OD-W6-08).

**Refunds that fail later, in the provider's sandbox.** What a run showed about a refund that fails after it was accepted is recorded in ADR-0021, at RF-14 and RF-15 and at Z-63 and Z-72. Nothing in this part depends on it.

Tests: PP = `not-taken.integration.test.ts` (PP-8), `payout-repository.integration.test.ts` (the rows copied by the migration), `payouts.integration.test.ts`, `payee-onboarding.integration.test.ts`, `payee-account.integration.test.ts`, `payee-setup-address.integration.test.ts`.

## A charge that was sent more than once and then declined (G-COM-005-12 d, 2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Box 4. It widens NT-1 to NT-10 by one case instead of adding a second way.

| # | Decision | Why |
| --- | --- | --- |
| DC-1 | `notTakenStanding` serves a closed charge whose own last answer is a decline that is not proven for every try | The decline says nothing about the earlier try that nobody answered |
| DC-2 | The proof is the hold: still on the card and not charged, read after the 23 hours and after the last possible answer (NT-3, NT-4) | A hold is charged at most once, so it answers for every try |
| DC-3 | A hold that was freed, ran out, was charged or is unclear proves nothing here | No new charge may come from it |
| DC-4 | Any report about the request, or of a charge of the hold, refuses the confirmation (NT-6) | Two words that differ need a person |
| DC-5 | Whoever confirmed does not also charge the card (`SECOND_PERSON_NEEDED`) | As for every doubt about a charge (OD-COM-002-05). The confirmation itself names the person, so it holds for every charge that two people ended, whatever kind of item showed it. It stands against a new request only: when a third person’s request has no answer, the confirmer may press “send again” for it, because that is the same request, under the same number, and not a second charge |
| DC-6 | The page says "the card was not charged", never "it never arrived" | The request did arrive |

Tests: NT, "G-COM-005-12 d"; in the browser `never-arrived.spec.ts`.

# Box 4: a payout whose reports contradict each other (G-COM-005-19, G-COM-005-26; 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction, 2026-12-29** (`docs/01-business/founder-decisions/owner-decision-2026-12-29-payout-outcome-by-two-people.md`); the owner confirms it before live keys. The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. One new table and migration (`commerce.payout_outcome_reviews`), no new event, permission or route.

| # | Rule | Held by | Proven in `payouts.integration`, "two people settle a payout whose reports contradict each other" |
| --- | --- | --- | --- |
| PO-1 | One person reads, another one confirms exactly that read, once | The command, and the table's own checks | "found failed by one person and confirmed by another", "found paid ...", "two people who confirm at the same moment", "the kept check cannot be changed" |
| PO-2 | Neither pays for the job or belongs to the paid company | The command | "a member of the paid company and the payer neither read nor confirm" |
| PO-3 | The read confirmed is the newest of any request of the payout, and nothing was reported since | The command, with every request of the payout locked | "a report since the read, or a newer read, refuses the confirmation"; "an earlier request that a retry replaced" |
| PO-4 | "Paid" only with exactly the asked amount, exactly one paid payout, and no other request that may have paid | The command | "the provider shows it ...: nothing can be confirmed"; "the first payout is reported paid meanwhile" |
| PO-5 | After "failed" nothing is sent by itself; whoever confirmed does not start the retry | The rules of a retry | "found failed by one person ..." |
| PO-6 | An undecided request always has an open item that nobody can close away | `ResolveReconciliationItem`; `ReconcilePayments` | the same, and "the sweep opens one item, once" |
| PO-7 | A retry that was too busy may go out again under its own number, by a second person | `RepeatPayoutRelease` | "an ordinary failure, then the retry finds the provider too busy" |
| PO-8 | `FAILED -> PAID` only as two people found it, with the reference found paid; every other change of a recorded reference is refused | The payout's own guard in the database | "the database lets a failed payout take another reference only as two people found it" |
| PO-9 | Both requests and what became of them stay readable (`outcome`) | The staff view | "the payout takes its reference, both requests stay readable" |
| PO-10 | Two requests that may both have paid: nothing is recorded, or an item opens again | The command; `ReconcilePayments` | "both requests are shown paid"; "the later request is reported paid after the correction" |
| PO-11 | After the correction no retry goes out, also one already asked for | The requests' locks | "the correction and a retry at the same time"; "a retry is already asked" |

**Why the guard of migration 0144 changed.** It lets only a retry clear the payout's recorded reference, so a payout keeps the reference of its last request. When an earlier request is the one that paid, the correction would have recorded the failed request's reference as the paid one, or been refused. The new guard therefore lets `FAILED -> PAID` take another reference, and at the same time demands two people's confirmed check for every such move. The Commerce tables hold that the check names a request of this payout and the reference found paid. **What the database does not hold:** that this payout used the reference in an earlier request. The code holds that: a read asks only about the payouts named for its request and keeps only one of those as paid (test "a read never keeps a payout that was not named for the request"). The guard relies on the confirmed check. The provider call records are platform tables, and no Commerce trigger reads those.

**Read as written, this does not tick box 4.** Still without a command: a request sent more often than payouts are named for it, a payout nobody named, a released one that holds the reference of another one, one of another amount, and two that were paid. Each stays blocked with an open item. The first two may be settled by a complete list of the account's payouts at the provider; that is the next step. The last two need a rule of the owner for the difference.

## A raise or a refund that stays pending (2026-12-30, G-COM-002-16 and G-COM-002-33, its own pull request)

**Test money only.** Recommended option under the part-owner's standing instruction.

**The rule in one line.** Staff can ask the provider about a request that it answered with "pending", and a person confirms what the provider then shows.

| # | Decision | Why |
| --- | --- | --- |
| PE-1 | A refund is asked for by the provider's own number from its answer | The provider named it, so nothing has to be searched for |
| PE-2 | "Paid" and "failed" each wait for a person to confirm that read | A read is never applied by itself (ADR-0019 PC-5a) |
| PE-3 | A refund that failed ends its request as a report of it would, and it is still owed | The steps after it exist already: two people see that nothing was paid, then it is asked for again |
| PE-4 | A raise counts as made only when the hold keeps exactly the asked amount | The provider keeps no record of the raise itself |
| PE-5 | The old amount proves nothing while the raise is pending | It may still be raised |
| PE-6 | A hold that is gone and was never charged ends the raise and its payment, by two people | Nothing can be raised or charged on it any more. Same steps as for a lost raise |
| PE-7 | A report that comes later is only compared | A raise that was confirmed is never recorded twice |
| PE-8 | An ended refund that was shown as pending once is also asked for by that number | Otherwise "not found" would hold back every further refund for good |
| PE-9 | A raise whose answer was lost, and whose hold keeps the new amount, is confirmed in the same way | Until now it waited until its hold ended |

**Open, by area.** What follows when a request stays "pending" for good: an owner's question, before live keys. The sandbox run is part of Z-63.

Tests: `pending-end.integration.test.ts`, `not-taken.integration.test.ts`, `read-offer.test.ts`, `refund-offer.test.ts`, `ask-words.test.ts`, `not-taken.test.ts`, `reads.test.tsx`.

# Box 4: a hold or a charge about which the provider's words do not fit together (G-COM-005-29; 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction; looked at again before live keys.** The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. No migration, state, event, permission or route is new.

**The cases.** The provider's answer and its report about a first hold disagree. Or, through a defect, the number of a hold or a charge had already carried another request, so this one was never sent.

| # | Decision | Why |
| --- | --- | --- |
| HD-1 | The hold itself is read, by its reference, when everything that was ever said about the request names exactly one hold | The hold's own record is newer than both words. With two holds, one that is gone says nothing about the other |
| HD-2 | For a **hold** in doubt: one person reads, and always another one confirms exactly that read. For a **charge** whose number was used: two people for every charge that is shown, for an end after something had said that it was charged, and for "not charged" (`CONFIRM_NOT_TAKEN`). The saved answer of the other request counts as such a word when it succeeded and names this payment's own hold, or none. When its hold is gone and nothing ever spoke of a charge, one person confirms, as for every other charge | Which word is right is a judgement. A hold that is simply gone is none |
| HD-3 | Only a hold shown as cancelled and never charged ends the payment. Standing, not found or no answer: nothing to confirm | The homeowner must not have two holds |
| HD-4 | A hold that a disagreement was about, shown as charged, is recorded by two people as every reported charge | It is this payment's own hold |
| HD-5 | A charged hold of the **other** request under the number is never recorded here (`NOT_CONFIRMABLE`) | Nobody knows whose card it was |
| HD-6 | Nothing names a hold: the rules NT-1 to NT-10 apply, and the read also searches all of this company's own account at the provider for the number (not other accounts). A hold found there, or a search without an answer, is no proof | The other request may have been for another homeowner, whose list Fixora would not see |
| HD-7 | A charge whose number was used is judged by the payment's own hold. Gone: the payment ends. Charged, **with whatever amount, also exactly the one asked, and whatever fee is named**: two people record what was charged, without a fee. Standing: it can be tried again only when the other request's answer was lost, or that request was declined or not taken | Fixora knows the hold and whose it is. This request was never sent, so its fee was never taken |
| HD-8 | Fixora never cancels the hold itself | It may belong to somebody else |
| HD-9 | When a charge whose number was used is settled, its item stays **open** unless the other request took nothing by its one answer, or charged this payment's own hold and that charge is recorded. The decided charge of a kept hold and a report that two people set aside leave it open too. It does not stop a new try or a new card, and a person closes it by hand after looking at the other request | That request may have charged another homeowner's hold, and nothing else would tell of it. The safe option |
| HD-10 | Where the server would always refuse, whatever a new read shows, staff are offered nothing (all of `reported_charge` is null) and the page sends them to the commerce lead. When a charge of the hold was disputed and the read shows none, that read cannot be confirmed, but the provider can be asked again: only `operation_id` is set | A button that never works hides that somebody must decide. The hold may have been charged after the read, and a new read then shows it |

**Without a command, by case.** Each keeps its last item (`REQUEST_STUCK`), and no new card is taken:

- (two different holds, and a conflict that names no hold: built later the same day, the next part;)
- the number was used for a request of another kind;
- the named hold is a valid one of another homeowner. It must not be cancelled, so it never reads as gone. What is owed here needs the engineering lead;
- the other request's hold was charged (HD-5): who gets the money back is a rule for the owner;
- a hold that only the search finds and no report names;
- a charge whose number had carried a charge that succeeded on another hold, unless this payment's own hold is gone;
- a charge whose number had carried a request for a hold, while this payment's own hold still stands, or was charged after that request had made another hold.

These stay blocking before live keys (register G-COM-005-29).

Tests: HD = `hold-in-doubt.integration.test.ts`; the page in `read-offer.test.ts`, `not-taken.test.ts` and `kept-hold.test.tsx`.

# Box 4: every hold of a request is gone (G-COM-005-15; 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction; looked at again before live keys.** The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. One table is new (`commerce.not_taken_read_holds`); no state, event, permission or route is. The staff view has one new field.

**The cases.** Two different holds were named for one request. Or one was told of without its name. Or beside the one known hold another one was reported that names nothing that Fixora knows.

| # | Decision | Why |
| --- | --- | --- |
| EH-1 | The homeowner's whole list of holds since the request is read, not one hold | One hold that is gone says nothing about another |
| EH-2 | The list must show at least one hold of the request, and every hold that was named | Something told of a hold. A list without it is of another customer, or not whole |
| EH-3 | An entry that names no request of Fixora stops it, also when it is gone | Nobody can say what it was for. The safe option; its way out stays open |
| EH-4 | Only "cancelled, and nothing received" is gone. Every other status, also an unknown one, still stands | The homeowner must not have two holds, or pay twice |
| EH-5 | The rules NT-4 to NT-7 apply: 23 hours, a newer read replaces an older one, two people, the payment's lock | The request may still arrive until then |
| EH-6 | What was told of before the read does not refuse it; what came since does | The doubt is what the question answers. Newer news is not in the list |
| EH-7 | A request whose number had carried another one is never served | That one may have been for another homeowner, whose list this is not |
| EH-8 | One person's end of a wrong hold is refused while a stray hold is reported; two people then decide on the list | The payment could end beside a hold that still stands |
| EH-9 | The existing tables and command (`CONFIRM_NOT_TAKEN`, `hold_gone`) are used | The two people and the append-only record are held by the database there already |
| EH-10 | News after the end opens an item, and closing that one lets a new card through. The item that the confirmation closed does not count | The confirmation looked at older news. Without an item the homeowner would be stuck and nobody told |
| EH-11 | After the end a hold that was not seen gone stands in the way by its name, not by the time of its report. The same for the confirmation: every named hold must have been in the list | A report's time is the start of its transaction, which can be before the read. A late report of a hold that was seen gone gets an item as before, and closing it is enough |
| EH-12 | The references of the request's holds in the list are kept with the read, gone or not | A charge or a dispute may name a hold that nothing else named |
| EH-13 | A lost answer and a reported hold that names nothing: "it never arrived" also needs the homeowner's list, with holds of other requests of Fixora only | The hold may be this request's. Somebody else's must not stop the homeowner for good |
| EH-14 | None of this ends a request for a new hold in place of an earlier one; EH-13 applies to it | The hold that counts stays, so no payment ends |
| EH-15 | Closing an item is refused (`VERSION_CONFLICT`) when a report about a hold came after that closing began. The regular check's own item counts too when it is closed | The person has not seen that report. Otherwise no item would be open, every new card would be refused, and staff would have no way out |

**Known limits.** A report that names no request, or tells of a hold without its name, is found by its time only. When its transaction began before the read and is saved after it, the confirmation does not see it. A reported hold that names nothing, told of after the payment ended, does not stop the next card: it can be anybody's, and staff have the item for it. A second hold of a request whose first one was recorded (`APPLIED`), told of after the payment ended, gets only an unmatched item from the regular check; that was so before. A report of a hold that joins an item which is already open, after a person loaded the page and before they close the item, does not change the item's version, so it counts as seen. All four are in the register.

**Without a command:** a hold in this homeowner's own list that names no request of Fixora (EH-3). The last item stays, and no new card is taken. It blocks live keys (register G-COM-005-15), as does the rest of the sandbox proof. The provider's test mode has shown the list with a cancelled hold and one that stands (2026-12-29, `docs/implementation/FIX-COM-006-plan.md`, fourth run); a list of more than one page and a hold that ended by itself were not shown.

**A raise to another amount than asked** has a way on already: the earlier hold stays the recorded one, a person closes the item after a look, and the raise can be asked for again.

Tests: `every-hold.integration.test.ts`; `not-taken.test.ts` (Commerce and Operations); `hold-raise.integration.test.ts` "raised to %s"; the list in the adapter's own tests and the port suite; the page in `never-arrived.spec.ts`.
