# FIX-COM-002 - Implementation Record (Part 1)

**Requirement:** `docs/requirements/wave-6/FIX-COM-002.md` (READY; IN PROGRESS on this branch). Wave 6, sequence 05 of 15, P0, owner `commerce`. **Two parts; this branch builds Part 1 (the payment side) only** (D-1). Review tier HIGH: it is the first code that asks a payment provider to move money, it decides who may ask, and it carries the provider-call protocol of ADR-0019 into a domain.
**Branch:** `req/FIX-COM-002-commerce-application`, worktree `/Users/nawaz/projects/fixora-wt-com002`, from `origin/main` at `6acb6c13`. Committed locally; not pushed (the lead pushes).
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once. The lead may overturn any decision in review.
**Decisions that bind (not reopened):** ADR-0010, ADR-0011, ADR-0012, ADR-0014 and ADR-0018 Accepted; **ADR-0019 Accepted 2026-11-25 with PC-5a option B** (a person confirms a recovered outcome; OD-W6-17 criteria 12 to 14 remain proposed). Founder round 18: OD-W6-03 (hold at on-site scope confirmation, the hold rises on approved extra work, a named staff member presses charge in the alpha), OD-W6-04 option A (the technician's price on the confirmed scope version), OD-W6-05 shape only (a percentage, rounded down, from the contractor's share; **the percentage is not decided**), OD-W6-08 option A (a named engineer's audited staff actions, two factors within 15 minutes, a reason, an audit row), OD-W6-09 option A (no real money). Lead-adopted: OD-W6-18 A, OD-W6-19 A, OD-W6-25 A. Round 21: OD-SVC-006-02 B (a price may be absent), OD-SVC-006-03 C (only the request's creator sees the price). Open with their placeholders: OD-W6-06, OD-W6-07, OD-W6-13, OD-W6-17, OD-COM-001-01, OD-COM-003-01 to 03.
**Edits (Part 1):** `domains/commerce/src/application/**` (new), `domains/commerce/src/contracts/application.ts` (new `./application` entry), `domains/commerce/src/policies/**` (two declared policies), two repository additions (intents; reconciliation items by payment), the domain manifest (`ports`), migration `0071_commerce-provider-call-intents.sql` (owner `commerce`) and `0072_identity-commerce-permissions.sql` (owner `customer-identity`), `apps/api` (one route module, composition, bootstrap wiring, the test harness), `contracts/api/openapi.yaml` and its generated files, the retention registry (one deferred class), the Wave 6 register (new entries), a dated amendment note in `docs/04-domains/07-commerce.md`, the requirement status line, this plan. No event, no consumer, no job, no client, no `docs/progress/**`.

## 1. Check before building (facts read on `origin/main` at `6acb6c13`)

| Step | Finding |
| --- | --- |
| Commerce domain | `domains/commerce/src/application/` is empty (`.gitkeep`). FIX-COM-001 holds the repositories (`infrastructure/repositories/*.ts`; every child write under the root version, D-2) and `commerce.aggregate_operations` (`operation-repository.ts`, aggregate types `Payment`, `Payout`, `ReconciliationItem`). FIX-COM-003 holds the pure operations (`domain/state-machines/payment-operations.ts`, `payout-operations.ts`), minted changes (`changes.ts`, D-21) and the provider-fact checks (`common.ts` `requireFact`, `onProviderPath`, `ALREADY_APPLIED`). The package exports `.` and `./events` only |
| Payments port (FIX-COM-006 Part 1) | `@fixora/platform-payments`: `callPaymentProvider(database, providers, call, context)` claims, sends and completes in transactions of its own and **refuses inside any transaction** (`isInsideTransaction`); `readPaymentCall(tx, operationId)` replays a recorded result (PC-8); `resolvePaymentCall` settles an open money call from a bound read; a read-settled fact has `needsConfirmation` (PC-5a B). Outcomes `RESULT` (with `replayed`, `conflict`), `MISMATCH`, `IN_PROGRESS`, `RECONCILE`. Results `SUCCEEDED`, `DECLINED`, `PENDING`, `NOT_APPLIED`, `UNKNOWN`. The scripted fake is on `./testing` (test-only) |
| HTTP pipeline | An idempotent route (`idempotency: 'required'`) runs its handler inside the request transaction (`apps/api/src/http/pipeline.ts`), so `callPaymentProvider` cannot run in a handler. `request.afterCommit` registers work that runs after the commit, outside any transaction, on an applied (not replayed) result; a failure is logged and changes nothing |
| Service Execution | `createServiceExecutionFacade({ database }).getApprovedScopeVersion(workOrderId)` (FIX-SVC-006) answers `undefined`, `current: null`, `current.price: null` or the price as `Money` with `changePending`. It gives no technician or payer |
| Parties | Fulfillment's `lookups.requestFacts(id)` (requester, property) and `lookups.technicianOfRequest(id)` (the active assignment's technician row); Supply's facade `technicianAffiliation(technicianId)` (its `contractorId`); Customer & Identity's facade `getOrganizationMemberships(userId)` |
| Policy | Trust & Risk `evaluatePolicy` and `readDecidedPolicyValues` through a port (the FIX-SVC-002 review M4 adapter shape); `POLICY_UNRESOLVED` with `isNoActiveVersion` means no active version |
| Migrations | Latest `0067_payment-provider-calls.sql`; `0068` was reserved for this lane, `0069` taken as the second (stated in the lane brief); renumbered `0071` and `0072` at the merge of 2026-11-27 (section 11), after FIX-RISK-007 took `0068` and `0069` and FIX-CON-009 `0070`. `payments_work_order_idx` is not unique (FIX-COM-003 D-2 hand-off) |
| Claude prompt | None for Wave 6; the requirement and the precedents stand in |

Nothing stops Part 1. No ADR: no technology, deployable or cross-domain rule changes; the ports are depth 1 and acyclic (Commerce reads Service Execution, Fulfillment, Supply, Customer & Identity and Trust & Risk; none reads Commerce).

## 2. Specification section 24 decision list

| Item | For FIX-COM-002 Part 1 |
| --- | --- |
| aggregate | `Payment` with its authorizations, captures, fee splits and refunds; `ReconciliationItem` (FIX-COM-001 D-1); the new provider-call intent record (D-3) |
| command/query | `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization`, `CapturePayment`, `RefundPayment`, `ReconcilePayment` (payment calls); `GetPayment`, `GetPaymentStatus`, `GetRefund` (section 3) |
| state transition | Only through the FIX-COM-003 operations; no table, arrow or state is added |
| invariants | 2 (idempotent: the API key and the intent's operation id), 6 (a provider fact or a reconciliation only), the one live payment per work order (D-10) |
| authorization | Route `access` before any transaction (ADR-0011 S5), then the command's own relation check (D-14) |
| policy | `commerce.platform-fee` (OD-W6-05 shape) and `commerce.refund` (OD-W6-06), declared with parameters and no version: capture and refund are refused (D-11, D-12) |
| persistence owner | `commerce` (`0071`); Customer & Identity's permission rows (`0072`, ADR-0012 R11) |
| sync dependencies | Service Execution (approved scope), Fulfillment and Supply (payer, payee), Customer & Identity (the confirmer's organizations), Trust & Risk (policy), all on the decision pool (P1); the payments port (ADR-0019) outside any transaction |
| published events | None (FIX-COM-004). Every move's `TransitionRecord`s go to a transition sink, the pending sink until FIX-COM-004 (D-22) |
| consumed events | None (FIX-COM-004) |
| idempotency | `Idempotency-Key` on every POST (FIX-API-003); the intent's operation id in `commerce.aggregate_operations` and as the provider's operation id (ADR-0019 PC-1) (D-16) |
| audit | One `platform.audit_events` row per person's money command and per confirmation (D-18) |
| failure behavior | Stable codes (D-19); an unclear provider outcome opens a reconciliation item and never retries (D-5); a port failure is the retryable `COMMERCE_PORT_UNAVAILABLE` (S6) |
| tests | Section 6 |

## 3. Commands and queries of Part 1

Every command: the authenticated actor from the route; the route's permission already checked; read every other domain's fact through a port before the first write; load the payment, then its children, in the request transaction; compare `expected_version`; evaluate the policy; run the FIX-COM-003 operation; save the minted change, then each child under the version the save returned; record the intent and its operation id; write one audit row; hand the records to the sink. A provider call runs after the commit (D-2).

| Command (section 7) | Actor (route) | Ask, in the request transaction | After the commit (D-4) |
| --- | --- | --- | --- |
| `CreatePayment` | the request's creator (`POST /api/v1/work-orders/{workOrderId}/payments`) | reads the approved scope (must have a price, D-7) and the parties (D-8); `preparePayment` with every payment of the work order; `createPayment` (state `CREATED`); a racing second creation is refused by the new partial unique index (D-10) | nothing (no provider call) |
| `AuthorizePayment` | the payer, recent sign-in (`POST /api/v1/payments/{paymentId}/authorize`) | the approved price (D-7); the payer's recorded customer reference (D-9); `requestAuthorization` (`CREATED -> AUTHORIZATION_PENDING`); the intent `authorize` of exactly that price | `authorize` through the port; `confirmAuthorization` or `failAuthorization` |
| `AdjustAuthorization` | the payer, recent sign-in (`POST /api/v1/payments/{paymentId}/adjust-authorization`) | the approved price of the newer scope version; `prepareAuthorizationAdjustment` (stays `AUTHORIZED`); the intent `adjustAuthorization` naming the latest hold | `adjustAuthorization`; `confirmAuthorizationAdjustment` (a decline writes nothing, the earlier hold stands) |
| `CapturePayment` | staff, two factors within 15 minutes (`POST /api/v1/manage/payments/{paymentId}/capture`) | `commerce.platform-fee` evaluated (no version: refused, D-11); the current approved price; `requestCapture` (`AUTHORIZED -> CAPTURE_PENDING`); the intent `capture` with the fee policy version and rate | `capture`; `confirmCapture`, then the fee split from that exact version (`recordFeeSplit`) |
| `RefundPayment` | staff, two factors within 15 minutes (`POST /api/v1/manage/payments/{paymentId}/refunds`) | `commerce.refund` evaluated (no version: refused, D-12); `prepareRefund`; the refund row `REQUESTED`; the intent `refund` naming the refund | `refund`; `completeRefund` |
| `ReconcilePayment` (payment calls) | staff, two factors within 15 minutes (`POST /api/v1/manage/payments/{paymentId}/reconcile`) | `READ`: audits the request; `CONFIRM`: reads the recorded result (`readPaymentCall`), applies a fact that settled a lost answer with the staff member as confirmer (PC-5a B) and resolves the item (D-6) | `READ` only: the intent is advanced again, and an open call is settled from a bound read (`resolvePaymentCall`); nothing is applied that needs a person |

| Query (section 8) | Actor (route) | Answer |
| --- | --- | --- |
| `GetPayment` | the payer (`GET /api/v1/payments/{paymentId}`, `getPayment`); staff (`GET /api/v1/manage/payments/{paymentId}`, `getPaymentAsStaff`, its own query) | the payment, its holds, capture, fee split (staff only) and refunds with amounts; staff also see the intents and the open reconciliation items. No provider reference, token or card data |
| `GetPaymentStatus` | the payer (`GET /api/v1/work-orders/{workOrderId}/payment-status`) | the work order's newest payment id, state and version, or none |
| `GetRefund` | the payer and staff (`GET /api/v1/payments/{paymentId}/refunds/{refundId}`) | one refund's amount, status and times |

## 4. Decisions

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | **The split** | **Two parts.** Part 1 (this branch): the commands Fixora starts through the provider on the payment side, the payment half of `ReconcilePayment`, the three payment queries, their routes, permissions and policies. **Part 2** (a later branch, after FIX-COM-004's provider-event recorder): `RecordProviderEvent`, `OpenDispute`, `ResolveDispute` (each applies a recorded webhook, whose `provider_events` row FIX-COM-004 writes); `EvaluatePayoutEligibility`, `PlacePayoutHold`, `ReleasePayout`, `RecordPayoutStatus` and the payout half of `ReconcilePayment`, with the release rule of OD-W6-07; the payout created from a capture (it needs the provider's processing fee, which no port answer carries yet); `GetPayout`, `GetTechnicianEarnings`, `GetReconciliationStatus`, the list queries of outline A-5 and the hold read of A-6; the routes `GET /api/v1/technician/earnings` and `GET /api/v1/contractors/{id}/payouts`; the confirmation of a fact settled by a webhook (its source is a recorded event); and G-COM-002-1. The requirement stays IN PROGRESS | One part (the payout side waits on FIX-COM-004's event record, OD-W6-07 and the processing-fee source; Part 1 depends only on decided rules); payment and payout split by aggregate alone (disputes would land in Part 1 with no webhook record to source them) |
| D-2 | **A provider command in two steps** | The **ask** runs in the route's request transaction under its `Idempotency-Key`: it moves the payment to its pending state (or keeps it, for a raise or a refund), records the intent with its operation id (D-3) and audits; the route answers `202` with the payment and the intent. The **advance** (D-4) is registered with `request.afterCommit`, so it runs only after the ask committed, outside any transaction (ADR-0019 PC-4: the intent is recorded before the call; the call is never in a transaction; the fact is applied in a later transaction of Commerce's own). A replayed key answers the stored `202` and runs nothing, so the provider is called at most once per key; the call record makes the advance itself idempotent. The client reads the outcome with `GetPayment` | Calling inside the request transaction (refused by `callPaymentProvider`; ADR-0019 option B); a route with no request transaction that claims, sends and applies in the handler (loses the FIX-API-003 key unless the shared pipeline gains a new route mode); a queued job (the `payments` queue of PC-11 is FIX-COM-004's) |
| D-3 | **The intent record** (migration `0071`) | `commerce.provider_call_intents`: operation id (primary key, the id the provider receives), payment, command, port operation, the asked amount (ADR-0018 columns), the scope version and the hold it names, the refund it names (no payment method: FIX-COM-001 D-15 keeps none, so the method reference an authorization sends travels in memory from the command to its after-commit call and is never stored; a record-only advance of an authorization reads the call record, and one never recorded is handed to a person, G-COM-002-2), the fee policy name, version and rate a capture took, the asking user, the time, and the resolution (`APPLIED` or `RECONCILIATION` with its item) written once. It is what makes the advance re-runnable with the identical request (the call record's fingerprint, PC-3) and what FIX-COM-004's `ReconcilePayments` sweep reads to find a call with no Commerce step behind it (PC-4). The same operation id is also recorded in `commerce.aggregate_operations` under the payment (the hand-off's wording) | `aggregate_operations` alone (no ask detail; a refund is not an aggregate type); using the refund's id as the operation id (obscure, and no home for the scope version) |
| D-4 | **The advance** (`advancePaymentIntent`) | Reads the intent (its own transaction); if resolved, answers its resolution. Otherwise calls `callPaymentProvider` with the request rebuilt from the intent, then applies in a new transaction: `RESULT` with a fact that needs no person runs the FIX-COM-003 operation with source `PROVIDER_RESPONSE` and `askedUnder` the intent's id, `appliedAt` Fixora's clock (D-26); `APPLIED` and `ALREADY_APPLIED` resolve the intent `APPLIED`; any refusal with `reconciliation_required`, a `conflict`, `UNKNOWN`, `NOT_APPLIED`, `MISMATCH`, or a fact that needs a person opens one reconciliation item and resolves the intent `RECONCILIATION` (or leaves it open for a confirmation); `PENDING` and `IN_PROGRESS` change nothing (a webhook or the sweep follows). A `VERSION_CONFLICT` or `COMMERCE_WRITE_CONFLICT` re-reads and re-runs the rule once, then opens an item: the fact is never dropped. Nothing is retried blindly (PC-5). **Re-sending a call the provider did not take (`PROVIDER_UNAVAILABLE`) is a person's act only** (review round 2, A): the command's own after-commit advance may send it once, a staff `READ` may claim it again as the next attempt, and a replayed key's advance (`noResend`) answers from the record and leaves the intent open. A record-only advance that finds no record opens `PROVIDER_CALL_NOT_SENT` and leaves the intent open (round 2, B1) | Retrying `PROVIDER_UNAVAILABLE` here (the retry belongs to the payments queue, PC-11); applying in the same transaction as the completion (T1) |
| D-5 | **Reconciliation items** | One open item per intent, kind from a closed list in code (`RECONCILIATION_KINDS`): `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_NOT_APPLIED`, `PROVIDER_CALL_MISMATCH`, `PROVIDER_ANSWER_CONFLICT`, `PROVIDER_FACT_REFUSED`, `PROVIDER_DECLINED` (a declined capture or refund, which has no state, OD-COM-003-03), `CONFIRMATION_REQUIRED`, `APPLY_CONFLICT` (a write conflict that a re-read did not cure); the difference is the provider's amount less the asked one when the provider named an amount, otherwise zero. An item that a person's `READ` or `CONFIRM` settles is resolved by that person; a `PROVIDER_UNAVAILABLE` call and an unclear one stay open on the intent, so a person's `READ` can advance them (the next attempt, or a bound read); a terminal one closes the intent as `RECONCILIATION`. Nothing is corrected automatically (OD-W6-25 A) | A free kind per call site |
| D-6 | **`ReconcilePayment` for payment calls** (PC-5, PC-5a option B) | Two actions by staff with a recent two-factor sign-in. `READ` advances the intent again and, if the call is open, settles the call record from a bound read; it never applies a fact that needs a person. `CONFIRM` (no provider call, one transaction) reads the recorded result; a fact with `needsConfirmation` from a provider read is applied with the staff member as `confirmer` and source `RECONCILIATION` (the item's id), the item is resolved by that person, the intent resolved `APPLIED`, and the audit row stores `confirmed_by_user_id`. The confirmer is refused (non-participant) when they are the payer (the rule) or a member of the payee organization (D-14, Customer & Identity read). A fact settled by a webhook (origin `PROVIDER_EVENT`) needs the recorded event as its source: Part 2 | The asking person confirming in the same step (they have not seen the outcome; PC-5a B wants a confirmation of a known fact) |
| D-7 | **The approved price** (FIX-SVC-006 hand-off) | A port in Commerce's vocabulary (`ApprovedScopePort`) over the Service Execution facade, composed on the decision pool (P1; T2: it opens its own transaction, never Commerce's). **Reading of the hand-off "never call the read inside a Commerce transaction"** (asked of the lead; **answered: accepted**, in the review of pull request #449, section 10 below, and confirmed 2026-12-24; `sources.test.ts`, "no cross-domain port is handed a transaction"): the ask runs in the route's request transaction, so the read is made while that transaction is open, on the decision pool, as FIX-SVC-002's commands read Fulfillment (ADR-0011 P1 allows exactly this); it is never handed Commerce's `tx` (a source scan holds it). Moving it before the transaction would need a pre-transaction hook in the shared pipeline. Refused with `COMMERCE_APPROVED_PRICE_UNAVAILABLE`, `details.reason`: `WORK_ORDER_UNKNOWN`, `SCOPE_NOT_CONFIRMED` (`current: null`), `PRICE_NOT_RECORDED` (`price: null`, OD-SVC-006-02 B), `CHANGE_PENDING`; never read as zero. `approvedPrice = { scopeVersionId: current.scopeVersionId, amount: current.price.total }`, the `Money` as returned. Read before the first write; a failed read is `COMMERCE_PORT_UNAVAILABLE`. A client never sends an amount (closed bodies) | Reading `service` tables; a client-supplied amount |
| D-8 | **Payer and payee at creation** | A port `PaymentPartiesPort.partiesOfRequest(serviceRequestId)`: the payer is the request's creator (Fulfillment `requestFacts`, OD-W6-18 A), the payee the contractor company of the active assignment's technician row (Fulfillment `technicianOfRequest`, Supply `technicianAffiliation`; FD-11). No live assignment, no payee: refused (`COMMERCE_PARTIES_UNAVAILABLE`). Stored on the payment once (FIX-COM-001 holds them fixed) | Reading Service Execution's technician (its facade exposes none, and that domain is another lane's) |
| D-9 | **The customer reference** | `AuthorizePayment` uses the payer's recorded `customer_payment_profile_references` row for the composed provider and the `payment_method_reference` the provider's own entry gave the client (an opaque provider reference, never card data). No row: `COMMERCE_PAYMENT_METHOD_NOT_READY`. Creating the customer reference and the payment entry (`createCustomerReference`, `createPaymentEntry`) has no section 7 command: **G-COM-002-1** (Part 2 with an amendment, or FIX-HO-013) | Inventing a command name here |
| D-10 | **One live payment per work order** (FIX-COM-003 D-2, D-13 hand-off) | `0071` adds `payments_live_work_order_key`, a partial unique index on `payments (work_order_id) WHERE state <> 'AUTH_FAILED'`; its violation maps to `COMMERCE_LIVE_PAYMENT_EXISTS`. Tested by racing creations | A work-order advisory lock (no database guarantee) |
| D-11 | **The fee policy** (OD-W6-05 shape) | `commerce.platform-fee` (`domains/commerce/src/policies/platform-fee.ts`, one definition per module with its committed snapshot entry and context schema, `ARCH_POLICY_DEFINITION_SNAPSHOT`), parameter `feeRateBps` (integer, ADR-0018 M-10), no version; declared by both `fixora-api` and `fixora-worker`. `CapturePayment` evaluates it **before any write and before the provider is asked**: no active version, `review`, `deny` or invalid values is `COMMERCE_POLICY_NOT_CONFIGURED` (`details.policy`). An allow stores the policy name, version and rate on the intent, and the split after the capture is computed from exactly them (`recordFeeSplit`, `splitFee` rounding down). No rate exists anywhere in code | A constant; evaluating after the capture (the card would be charged with no fee rule) |
| D-12 | **The refund policy** (OD-W6-06 placeholder) | `commerce.refund`, parameter `staffRefundsAllowed` (boolean), no version: every refund is refused (`COMMERCE_POLICY_NOT_CONFIGURED`). A version that allows lets a staff person (two factors, within 15 minutes) refund a stated amount with a reason; nothing is automatic; no fee is kept | Allowing staff refunds with no version (the requirement: refused with no active refund policy) |
| D-13 | **Release policy** | Part 2 (OD-W6-07) | |
| D-14 | **Authorization** (ADR-0012) | Seven keys (`0072`): `payment.read`, `payment.create`, `payment.authorize`, held by the `homeowner` role and checked on the caller's own user resource (as the identity self-service and notification keys are), and `payment.capture`, `payment.refund`, `payment.reconcile`, `payment.staff-read` (platform keys held by `platform_admin`). **No household role holds a payment key: ADR-0012 R15** ("no household role implies payment authority"; an `authorized_payer` household role needs an ADR amendment, OD-0012-1). Payer authority is the request's creator's: every homeowner command and query checks the actor is the payer (OD-W6-18 A, OD-SVC-006-03 C). A technician and a contractor administrator hold no payment key (Part 2's earnings and payouts). Every refusal, including an unknown payment, answers as the Authorizer's deny (`AUTH_FORBIDDEN`), byte for byte (the FIX-SVC-002 review m1 rule). Capture, refund and reconcile are staff power actions (`staffAccess`, recent sign-in), added to the pinned `POWER_ACTIONS` as the founder's own rule (round 18, OD-W6-08 option A: every money action needs two factors within 15 minutes); authorize and adjust need a recent sign-in (OD-W6-18 A) and join `HOMEOWNER_RECENT_ROUTES` | Property-typed keys held by household owner and member (the first build: it breaks R15, caught by `identity-authorization.integration.test.ts`); role names in code |
| D-15 | **Routes** | Section 3: ten operations. `GET /api/v1/payments/{id}` and `POST /api/v1/payments/{id}/authorize` are the API specification's section 13 paths. **Capture is `POST /api/v1/manage/payments/{id}/capture`**, not section 3's illustrative `/api/v1/payments/{id}/capture`: every staff route lives under `/manage` (`apps/api/src/staff-routes.test.ts` holds that no route outside it declares a staff rule), and the capture is a staff action (OD-W6-03 option D). The others are the fallback's (`/api/v1/manage/...`) or the discovery read the homeowner app needs (`/work-orders/{id}/payment-status`). Every body is closed: no `amount` on create, authorize, adjust or capture, no card field anywhere (`routes/commerce.test.ts` walks the published schemas) | Keeping the illustrative path and widening the staff-route rule (a security pin) |
| D-16 | **Idempotency** | Every POST is idempotent (`Idempotency-Key`); every money command carries `expected_version` (FIX-API-004) except `CreatePayment`; the intent's operation id (a fresh uuid) is recorded under the payment in `aggregate_operations` and sent to the provider | |
| D-17 | **Concurrency** | One payment's commands are decided by the root compare-and-set (FIX-COM-003 D-22): two asks on one version, one commits, the other is `VERSION_CONFLICT` with no intent and no provider call. The advance's apply re-reads (D-4). Routes opt in to the bounded serialization retry | |
| D-18 | **Audit** | One row per person's command: `payment.create`, `payment.authorize`, `payment.authorization.adjust`, `payment.capture`, `payment.refund` (with the reason), `payment.reconcile.read`, `payment.reconcile.confirm` (with `confirmed_by_user_id`); actor, payment id, state and version before and after, the intent's operation id; no amount, reference or token. The automatic application of a provider answer is not a person's action: it is recorded on the intent (resolution and time) and in the transition records | An audit row with a system actor for each answer (no registered Commerce system actor exists; adding one is FIX-COM-004's with its consumers) |
| D-19 | **Errors** | New list `COMMERCE_APPLICATION_ERRORS` (owner `FIX-COM-002`): `COMMERCE_REQUEST_INVALID` (400), `COMMERCE_IDEMPOTENCY_MISMATCH` (409), `COMMERCE_PORT_UNAVAILABLE` (503), `COMMERCE_PROVIDER_NOT_CONFIGURED` (503: no provider composed, OD-W6-17), `COMMERCE_POLICY_NOT_CONFIGURED` (409), `COMMERCE_APPROVED_PRICE_UNAVAILABLE` (409), `COMMERCE_PARTIES_UNAVAILABLE` (409), `COMMERCE_PAYMENT_METHOD_NOT_READY` (409), `COMMERCE_INTENT_NOT_FOUND` (404), `COMMERCE_RECONCILIATION_NOT_APPLICABLE` (409). Provider failure codes never reach a client: they become reconciliation items | |
| D-20 | **DTOs and privacy** | Amounts as the ADR-0018 wire object; ids, states, versions and Fixora times; never a provider reference, token, address or card field; the fee split to staff only. Logs carry the operation, the aggregate id and the result code only | |
| D-21 | **Composition** | `composeCommerceApplication` on the `./application` entry. In `fixora-api` **no payment provider is composed** (OD-W6-17, OD-W6-09): every command that would call one refuses with `COMMERCE_PROVIDER_NOT_CONFIGURED` before any write; tests compose the scripted fake through the test harness only | A development fake in the deployable (the fake is test-only by lint and `ARCH_DEPLOYABLE_TESTING_IMPORT`) |
| D-22 | **Events** | None published (FIX-COM-004). The application takes a `TransitionSink`; until FIX-COM-004 the pending sink records nothing. The records are returned to the caller and to tests | |
| D-23 | **Observability** | Counter `commerce.commands` (operation, result, error code); one log line per command outcome with the aggregate id and no amount or reference | |
| D-24 | **Specification note** | A dated amendment in `docs/04-domains/07-commerce.md` records D-2 to D-4 (the intent record and the two steps) and D-7; it adds no state, arrow or event | |
| D-25 | **Manifest** | `domains/commerce/manifest.yaml` gains `ports` (Service Execution `GetApprovedScopeVersion`, Fulfillment `GetServiceRequest`, Supply `GetTechnician`, Customer & Identity `GetOrganizationMemberships`, Trust & Risk `EvaluatePolicy` (command) and `GetPolicyVersion`) | |

## 5. Invariants and where each is enforced

| Rule | Where |
| --- | --- |
| Every externally mutating command is idempotent | the route's `Idempotency-Key`; the intent's operation id, recorded before the call and sent as the provider's key; `callPaymentProvider` answers a repeated operation from its record |
| The authorized amount equals the approved amount the server reads | D-7; closed bodies; `requireRecordedAsk` in the rules |
| An unknown outcome leaves the payment pending with a reconciliation item | D-4, D-5 |
| Provider failure codes never reach a client | D-4, D-19 |
| Fee from one policy version, stored with it | D-11 |
| Refunds and manual finance actions audited, staff with two factors within 15 minutes | D-14, D-18 |
| No captured or paid state without a provider-backed operation or reconciliation | FIX-COM-003 rules (invariant 6), called only with port-minted facts |

## 6. Acceptance criteria mapped to tests

All Commerce tests are under `domains/commerce/src/application/`; API tests under `apps/api/src/`.

| Criterion | Test |
| --- | --- |
| Idempotent: a replay returns the prior result and calls the provider at most once | `commands.integration.test.ts` ("idempotency": the advance twice, one provider call; the same operation id twice); `commerce-routes.integration.test.ts` (the same `Idempotency-Key` twice: one `202`, replayed, one provider call; for the authorization, and for capture, refund, payout release and retry, while the provider's answer is out and after it) |
| A provider timeout leaves the payment pending with an item; a later read settles it | `reconcile.integration.test.ts` (`PROVIDER_OUTCOME_UNKNOWN`: `AUTHORIZATION_PENDING`, one item; `READ` settles the call; `CONFIRM` by staff moves to `AUTHORIZED`; the payer, a job and a payee member refused as confirmer) |
| A client amount is ignored or refused; the authorized amount equals the approved amount | `commerce-routes.integration.test.ts` (an `amount` field refused `400`); `commands.integration.test.ts` (the ask is the approved price; no price, no confirmed scope, a pending change and an unknown work order refused) |
| Capture, refund (and release, Part 2) refused with no active policy | `commands.integration.test.ts` ("policy": no version, nothing written, no provider call); `commerce-routes.integration.test.ts` (capture through the real Trust & Risk: no version) |
| A non-payer, another organization's administrator and a technician are refused with the non-participant answer | `commerce-routes.integration.test.ts` ("matrix": body equal to the Authorizer's deny) |
| No route accepts or returns card data | `commerce-routes.test.ts` (the contract schemas of every Commerce operation hold no card, security code, bank or token field; bodies closed) |
| Hand-off FIX-COM-003: actor before rule; root then children in one transaction; save then children; `reconciliation_required` opens an item; `ALREADY_APPLIED` writes nothing; conflicts re-read or open an item; Fixora's clock; one live payment | `commands.integration.test.ts` and `concurrency.integration.test.ts` |
| Hand-off FIX-SVC-006: the port, `approvedPrice` as returned, the four refusals, never inside a Commerce transaction, the payer's first-price authorization bound to its scope version | `commands.integration.test.ts`; `sources.test.ts` (no facade call inside `database.transaction` or a command's `tx`); the decision pool: `commerce-routes.integration.test.ts` (a hold and a capture finish with one request connection left) and `apps/api/src/bootstrap.integration.test.ts` (the real start-up) |
| Hand-off FIX-COM-006: `callPaymentProvider` only, never in a transaction (source scan); intent recorded first, the same id as `askedUnder`; apply later, replay after a crash; `needsConfirmation` only with a staff confirmer; every outcome mapped; who may confirm; the refund's own ask; a refused second fact becomes an item | `sources.test.ts`; `commands.integration.test.ts` ("crash between completion and apply"); `reconcile.integration.test.ts` |
| Declined authorization | `commands.integration.test.ts` (`AUTH_FAILED`, a new payment may follow) |
| Concurrent commands on one payment; stale version; duplicate request | `concurrency.integration.test.ts`; `commerce-routes.integration.test.ts` |

## 7. Open decisions and placeholders in force

| Id | Placeholder applied here |
| --- | --- |
| OD-W6-05 (percentage open) | No fee policy version: capture refused (D-11) |
| OD-W6-06 (open) | No refund policy version: refunds refused; when one exists, staff only, with a reason (D-12) |
| OD-W6-07 (open) | Part 2 |
| OD-W6-09, OD-W6-17 | No provider composed in any deployable: provider commands refused (D-21); the scripted fake in tests only |
| OD-W6-18 A, OD-W6-19 A, OD-SVC-006-03 C | Only the request's creator creates, authorizes, raises and reads the payment with its amounts |
| OD-W6-25 A | Every unclear outcome is an item a person resolves |
| OD-COM-001-01, OD-COM-003-01 to 03 | As FIX-COM-003 built them: capture exactly the held approved price; no single full refund from `CAPTURED`; a non-raising change refused; states without an exit stay |
| OD-SVC-006-02 B | No price on the scope version: nothing to create or authorize (D-7) |
| **G-COM-002-1 (new; lead, catalog or amendment)** | The customer reference and the payment entry (`createCustomerReference`, `createPaymentEntry`) have no section 7 command; until one is added, authorization needs a recorded customer reference (D-9) |
| **G-COM-002-2 (new; lead, with OD-COM-003-03)** | An authorization whose call was never sent (the after-commit step lost) or that the provider did not take (`PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`) leaves the payment `AUTHORIZATION_PENDING`: no payment method is kept to send it again, and no arrow returns to `CREATED`. Handed to a person (`PROVIDER_CALL_NOT_SENT`, `PROVIDER_NOT_APPLIED`). Remedy options: an arrow `AUTHORIZATION_PENDING -> AUTH_FAILED` on a recorded not-applied call (then a new payment), or the homeowner re-entering the method |
| **OD-COM-002-01 (new; product mechanic, lead may adopt)** | Who creates the payment: (A) the request's creator from the app (built), (B) the `SCOPE_CONFIRMED` consumer (FIX-COM-004), (C) staff. Recommendation A now, B with FIX-COM-004 |
| **OD-COM-002-02 (new; founder, with OD-W6-06)** | A refund's reason: free text recorded in the audit only (built), or a closed code list (the founder's). No code list is invented |

## 8. Out of scope

Part 2 (D-1); events, consumers and jobs (FIX-COM-004); the concrete provider (FIX-COM-006 Part 2); memberships (W6-C7); tax (OD-W6-10); the Operations workbench (FIX-OPSW-008); every client screen.

## 9. Implementation record (Part 1)

**Built.** `domains/commerce/src/application/` (ports; runtime; the ask of `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization`, `CapturePayment`, `RefundPayment`; the advance; `ReconcilePayment` `READ` and `CONFIRM`; the queries `getPayment`, `getPaymentAsStaff`, `getPaymentStatus`, `getRefund`; seven permissions), `src/contracts/application.ts` (the `./application` entry), `src/policies/platform-fee.ts` and `refund.ts` (snapshot entries and context schemas committed), the intent repository and the items of a payment, `COMMERCE_APPLICATION_ERRORS` (ten codes), migrations `0071_commerce-provider-call-intents.sql` (owner `commerce`) and `0072_identity-commerce-permissions.sql` (owner `customer-identity`), the manifest's six ports, `apps/api` (`routes/commerce.ts`, ten operations; `composition/commerce.ts`; bootstrap wiring with **no provider composed**; the harness option), `apps/worker` (the two policies declared), `contracts/api/openapi.yaml` (ten operations, fifteen schemas) and the regenerated artefacts, one deferred retention class, the register entries OD-COM-002-01, OD-COM-002-02 and G-COM-002-1, and the dated amendment of 2026-11-27.

**Pins moved.** API operations 223 to 233 (published access routes 220 to 230); staff routes 71 to 75; `POWER_ACTIONS` +3 (capture, refund, reconcile: OD-W6-08 A); `HOMEOWNER_RECENT_ROUTES` +2 (authorize, adjust); declared policies 13 to 15 (API and worker); policy-context schema files +2; the declared port graph +6; Commerce retention classes 14 to 15 (worker deferred list +1); `BUNDLED_MIGRATION_TABLES` +1 and functions +1; commerce tables in the migration gate 14 to 15; Commerce repositories 6 to 7 and methods 33 to 39; the boundary scan's platform allowlist +5 abstractions; migrations 0067 to 0069.

**Checks** (local PostgreSQL 16 `fixora_test_com002`, Redis database 15; 2026-11-27): `pnpm build` 55 of 55; `pnpm typecheck` 91 of 91; `pnpm lint` 93 of 93 (one warning already on main, `homeowner-web`); `pnpm format:check` clean; `pnpm test:architecture` 33 of 33; `pnpm events:validate` OK (180 types, unchanged); `pnpm db:validate` OK, 69 migrations (0001..0069); `check-planning-docs.mjs` OK (164 files); `pnpm workspace:test` 1449 of 1449; the unit step (`turbo run test`) 82 of 82 tasks (Commerce 463, `apps/api` 1081, architecture library 224, Trust & Risk 814, worker 95, retention 61); `test:contract` 49 of 49 tasks; `contracts:validate` 233 operations. Integration, `turbo run test:integration --concurrency=1`: the whole set ran once (54 of 57 tasks green; the three red were this branch's own pins, since fixed), then the affected packages again: Commerce 99 of 99 (21 files), Customer & Identity 311 of 311, `apps/api` 79 of 80 files then the Commerce route suite alone 5 of 5 (756 passed, 1 todo in all), `platform/database` 57, `platform/retention` 11, worker 75; every other package as in the whole run (Trust & Risk 579, Service Execution 231, Fulfillment 414, Supply 135, Home 229, Diagnosis 200, Engagement 118, payments 28, AI worker 82 and 2 skipped). The contract baseline note: `origin/main` moved during the lane (#445, FIX-HO-012, adds `can_approve_scope_change`), so `contracts:validate` and the api-contract test report `OAS_BREAKING` for properties this branch never touched; against the branch base (`--baseline 6acb6c13`) the contract is valid (233 operations). The lead's resync resolves it.

**Break-by-hand** (each restored; the named suite failed): unit U1 a provider call inside a transaction callback (`sources.test.ts`), U2 a fee rate outside the basis-point bounds (`policies.test.ts`), U3 a direct port call (`sources.test.ts`), U4 an `amount` on the authorize request and a card field in the payment response (`routes/commerce.test.ts`, 8 tests); integration I1 `expected_version` ignored, I2 capture without the fee policy, I5 a missing price read as an amount, I8 the operation key not recorded, I9 a refused provider fact not handed to a person (`commands.integration.test.ts`); I3 a read-settled fact applied without a person, I4 a payee member confirming, I6 an unclear outcome closed at once (`reconcile.integration.test.ts`); I7 the live-payment index dropped (`concurrency.integration.test.ts`). 13 of 13 caught.

## 10. Review fix round (2026-11-27; PR #449, APPROVE WITH FIXES)

The lead's rulings: the decision-pool price read (D-7), the `/manage` capture path (D-15; now a dated note in the API specification), the three `POWER_ACTIONS`, and the homeowner-role keys narrowed to the creator (D-14) are accepted; the unaudited application of an answer and the pending sink are accepted with the guard and gap below.

| Finding | Change |
| --- | --- |
| M1 (a deadline or a stop strands a committed intent; a replay ran no hook) | An opt-in route step `afterReplay` (`apps/api/src/http/router.ts`, `pipeline.ts`): declared only by an idempotent route, run after a REPLAYED key has been answered, outside any transaction, logged and inert on failure. No other route declares it, so no other domain's behaviour changes. The five Commerce provider commands declare it: the replay names the intent in its stored `data.request`, and its body is the first attempt's, so the authorization's method reference is in memory again; the advance is idempotent through the call record. Registered G-COM-002-4 (an unresolved intent with no item is invisible until FIX-COM-004's sweep); the sweep and the transition writer are preconditions for composing a provider (Commerce amendment, register) |
| M2 (two concurrent advances could open a second, orphaned item) | `IntentRepository.lockIntent` (`SELECT ... FOR UPDATE`) at the start of the apply transaction, the not-sent path, the conflict fallback and `ReconcilePayment` (READ and CONFIRM); `linkReconciliationItem` returning `linked: false` is `COMMERCE_WRITE_CONFLICT` (the advance re-reads once) |
| MINOR-1 | The fee parameter is `feeRateBps` (ADR-0018 M-10), in the code, the snapshot and the tests |
| MINOR-2 | In a CONFIRM an actor refusal (`COMMERCE_ACTOR_NOT_PERMITTED`) propagates as the refusal; the intent stays open and no fact is marked refused |
| MINOR-3 | `composeCommerceApplication` refuses `providers` with the pending sink (start-up refusal); the API test harness passes its own test writer. Registered G-COM-002-3 |
| MINOR-4 | The register's summary line names OD-COM-002-01 to 03 and G-COM-002-1 to 4 |
| MINOR-5 | No payee-company check on capture or refund; registered OD-COM-002-03 beside OD-W6-08's second-person question |
| NOTE (allow-list mutation survived) | `routes/commerce.test.ts` calls the authorize handler with an `amount` and expects `COMMERCE_REQUEST_INVALID` (`fields: ['amount']`) before any command |
| NOTE (is the body stored?) | No. `platform.idempotency_records` keeps the SHA-256 request fingerprint (`request_hash`) and the response snapshot only (`platform/idempotency/src/http.ts`, migration `0004`); the 202 snapshot holds the payment DTO and the intent's operation id, never the method reference |

Tests added: `apps/api/src/http/after-replay.test.ts` (a first attempt past its deadline commits without its hooks, the replay runs the route step once, an applied attempt runs no replay step, a route without the step runs nothing; refused on a non-idempotent route); `routes/commerce.test.ts` (the allow-list; the replay advance of authorize with its body's reference and of READ with its person; a replay naming no intent does nothing); `reconcile.integration.test.ts` (the advance racing a staff READ, two READs at once, each five rounds: exactly one item; a further advance after the resolution adds none; a refused confirmer below the command's payer check); `compose-guard.test.ts`. "Deadline then replay advances exactly once" is held at the pipeline (the after-replay test) and at the route (the replay advance), and the advance is idempotent (`commands.integration.test.ts`: the advance twice calls the provider once); an end-to-end timing test over HTTP is not built (the harness has no way to drop the first attempt's hooks deterministically).

### Review round 2 (2026-11-27; APPROVE, with a last small round)

| Item | Change |
| --- | --- |
| A (a replay re-sent an unavailable call) | `advancePaymentIntent` takes `noResend`; the route's replay passes it for the four commands (a replayed `READ` is the person's own and keeps its re-send). With `noResend` a recorded `NOT_APPLIED` answers from the record and the intent stays open; a never-claimed call is still sent and a recorded one replayed. Tests: `commands.integration.test.ts` ("a replay never re-sends": the replay sends nothing and leaves the intent open; a staff READ sends it again as the next attempt; the replay sends a never-claimed call once) |
| B1 (READ ahead of the first call's claim) | The not-sent path opens its item without resolving the intent. `ReconcilePayment` is unchanged (the intent lock keeps one item; a CONFIRM finds nothing to confirm). Test: `reconcile.integration.test.ts` (READ first, then the first call's answer: one item, `AUTHORIZED`, intent `APPLIED`); the two-READs race now expects the intent open. No state-machine change |
| B2 | `routes/commerce.test.ts` pins the five operations that declare `afterReplay` |
| C | FIX-COM-004 requirement: a dated hand-off making the transition writer and the sweep of unresolved intents its acceptance before any provider is composed; register G-COM-002-4 updated |
| D | `commerce-routes.integration.test.ts`: the harness's statement hook holds the intent's insert past a 4-second deadline, the first attempt answers `503 API_REQUEST_TIMEOUT`, its transaction commits the intent with no provider call, the replay with the same key answers the stored `202` and makes exactly one call, a further replay none |


## 11. Merge with main (2026-11-27)

Merged `b6e86ecd` (main at `bd597d20` with FIX-RISK-007, plus FIX-CON-009 Part 1). FIX-RISK-007 took `0068` and `0069` and FIX-CON-009 `0070`, so this branch's migrations are renumbered **`0071_commerce-provider-call-intents.sql`** and **`0072_identity-commerce-permissions.sql`** (file names, first header lines, `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` comments, code comments, the retention registry and README, and this record; the earlier sections' measured figures stay as measured). Conflicts were resolved keeping both sides; every count is the sum of both. The policy snapshot keeps main's entries in main's order with the two Commerce entries after them; the hashes are those `ARCH_POLICY_DEFINITION_SNAPSHOT` computes (it passed unchanged).

Pins after the merge: published access routes 234 (`api.contract.test.ts`); started routes 237 and declared policies 16 (`apps/api` bootstrap integration); declared policies 16 (`apps/worker` bootstrap integration); staff routes 78; `POWER_ACTIONS` 21 entries; `HOMEOWNER_RECENT_ROUTES` 9; identity permissions 149, role links `contractor_admin` 19, `homeowner` 23, `platform_admin` 89, household links 34 (`seeds`, `authorizer` integration); API contract 237 operations; migrations 72 (0001..0072); declared ports 34; policy-context schema files 16 (README excluded); commerce tables 15; intent repository methods 40 over 7 repositories.

One order-dependent assertion found by the merge run was fixed: with the test clock fixed, the authorization and the raise share `asked_at`, so the round-2 test now finds the raise's intent by its operation id.

# FIX-COM-002 - Plan and Implementation Record (Part 2)

**Branch:** `claude/project-thread-rd8831`, from `origin/main` at `2fc62d22`. Review tier **HIGH** (money, staff power actions, audit; operating model section 13.3). No migration, no system actor, no permission row, no event.
**Binding:** ADR-0012 (R4, R15), ADR-0014, ADR-0019 (PC-5a option B, PC-7, PC-9), founder round 18 (OD-W6-08 option A), OD-W6-25 option A, the Part 1 decisions above, FIX-COM-004 Parts 1 and 2. Owner standing rule (2026-12-01): recommended options adopted and reported.

## P2-1. Check before building (facts read on `origin/main` at `2fc62d22`)

| Item | Fact |
| --- | --- |
| G-COM-004-8 | `closeItem` runs only inside `ReconcilePayment` `READ`/`CONFIRM` on an OPEN intent; `ReconcilePayment` refuses a resolved intent. An item whose intent is already resolved, and every unlinked item (`reconciliation_item_operations`), stays `OPEN` for ever |
| D-6 remainder | `ReconcilePayment` `CONFIRM` refuses a fact whose origin is not `PROVIDER_READ` (`NOT_A_READ`). The FIX-COM-004 Part 2 recorder opens `CONFIRMATION_REQUIRED` for a webhook fact that settles a lost answer and names `CONFIRM` as its path, so such a fact could never be confirmed |
| The rules | `establishFact` binds a `PROVIDER_EVENT` source to the evidence's event id and a `RECONCILIATION` source to a `PROVIDER_READ` origin (FIX-COM-006 review C6); the confirmer rule does not depend on the source |
| Repository | `resolveReconciliationItem` (versioned `OPEN` to `RESOLVED`, `resolved_by_user_id`), `loadProviderEvent(provider, eventId)`, `listIntentsForPayment`, `lockIntent` exist; nothing new is needed |

## P2-2. Decisions

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| P2-D1 | **The split of the remainder** | **Part 2 (this branch):** the person's side of reconciliation that FIX-COM-004 Part 2 left owed: `ResolveReconciliationItem` (G-COM-004-8) and the `CONFIRM` of a webhook-settled fact (D-6's Part 2 half). **Part 3 (later):** disputes (`RecordProviderEvent`, `OpenDispute`, `ResolveDispute`; G-COM-004-7), payouts (`EvaluatePayoutEligibility`, `PlacePayoutHold`, `ReleasePayout`, `RecordPayoutStatus`, the payout half of `ReconcilePayment`, OD-W6-07), the payout and earnings reads and routes, G-COM-002-1. The requirement stays IN PROGRESS | Everything of D-1's Part 2 at once (payouts wait on OD-W6-07 and the processing-fee source; disputes on G-COM-004-7; the reconciliation half depends on neither and closes a gap the recorder opened) |
| P2-D2 | **`CONFIRM` of a webhook-settled fact** | A fact with origin `PROVIDER_EVENT` is confirmed with source `PROVIDER_EVENT` naming Commerce's own `provider_events` row of that event (looked up by `(provider, event id)`, the provider being the origin's `payments.<provider>`); the rules bind it to the evidence. No row: `COMMERCE_RECONCILIATION_NOT_APPLICABLE` `EVENT_NOT_RECORDED`, nothing written. Any other origin: `NOT_CONFIRMABLE`. Everything else is Part 1's `CONFIRM` (the confirmer rules, the item, the audit, which gains `provider_event_id`) | A `RECONCILIATION` source for both (the rules refuse it: C6 binds it to a read); trusting the call record's fact without Commerce's record (the recorder writes it in the receipt's transaction, so its absence is a defect) |
| P2-D3 | **`ResolveReconciliationItem`** (OD-W6-25 A: a person resolves; OD-W6-08 A) | Staff command on `payment.reconcile` (no new key or migration), a staff power action (two factors within 15 minutes, `POWER_ACTIONS` pin), a reason (as `ReconcilePayment`). Order: the payer and any member of the payee organization are refused (non-participant, before the item is read); the item's linked intent, if any, is locked `FOR UPDATE` (as every advance locks it) and an OPEN intent is refused `INTENT_OPEN` (it is settled by `READ`/`CONFIRM`, which close it); the item must belong to the payment (`COMMERCE_RECONCILIATION_ITEM_NOT_FOUND` otherwise); `expected_version` is the item's; an item not OPEN is `RESOLVED`. It writes the item's `OPEN` to `RESOLVED` by the person and one audit row `payment.reconciliation-item.resolve` (reason, item, kind, operation id); no payment change, no event (section 9 names none) | A new `payment.reconciliation.resolve` key (an identity migration for the same holders); the payment's version as `expected_version` (the payment does not change); a system resolution of items a webhook settled (a section 17 change; the G-COM-004-8 noise remedy stays with FIX-OPSW-008) |

## P2-3. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| A webhook-settled lost answer is applied only by a staff `CONFIRM`, sourced from the recorded event; the item closes by that person | `provider-webhook.integration.test.ts` "Part 2: a staff CONFIRM applies a webhook-settled lost answer ..." |
| The payer and a payee-company member may not confirm it | "Part 2: the payer and a member of the payee company may not confirm ..." |
| No recorded event, no confirmation | "Part 2: a webhook fact with no Commerce record of its event is never confirmed" |
| An item on an open call is refused; a settled one is resolved once by staff, audited, nothing else moves; stale version, payer, payee member refused | "Part 2: ResolveReconciliationItem closes an item a webhook settled; nothing else moves" |
| An unlinked conflict item is resolved; another payment's or an unknown item is not found | "Part 2: ResolveReconciliationItem closes an unlinked conflict item ..." |
| The route is staff only, a power action, published | `apps/api` `commerce-routes.integration.test.ts` (staff 404 on an unknown item, 400 without a reason, household owner and technician refused), `routes/commerce.test.ts` (no card data, eleven operations), `staff-routes.test.ts` and the pins, `api.contract.test.ts` |

## P2-4. Implementation record

**Built.** `domains/commerce/src/application/commands/reconcile.ts` (`recordedEventOf`, the `PROVIDER_EVENT` source in `CONFIRM`, `resolveReconciliationItemCommand`); `contracts/application.ts` (`commands.resolveReconciliationItem`); `apps/api/src/routes/commerce.ts` (the route), the route and staff-route pins; `contracts/api/openapi.yaml` (the operation, `ResolveReconciliationItemRequest` and `Response`; `reconcilePayment`'s description) and the generated artefacts; the Commerce amendment of 2026-12-01; the register (G-COM-004-8 built).

**Checks** (2026-12-01; PostgreSQL 16, Redis 7, local): `turbo run typecheck lint` on commerce and api 42 of 42; Commerce unit 544, contract 5, integration 14 files 182 tests; `apps/api` `routes/commerce.test.ts`, `staff-routes.test.ts`, `api.contract.test.ts` 818; `commerce-routes.integration.test.ts` 7 of 7.

**Break-by-hand** (each applied, the named test failed, restored; 5 of 5): BH-1 the `INTENT_OPEN` refusal removed (the resolve test fails); BH-2 the payer and payee checks removed from the resolve (the resolve test fails); BH-3 the `CONFIRM` source always `RECONCILIATION` (the webhook CONFIRM test fails: the rules refuse it); BH-4 the missing event row tolerated (the no-record test fails); BH-5 an item of another payment accepted (the unlinked-item test fails).

## P2-5. Review fix round (independent HIGH review: no blocker, one major, four minors, two notes)

| Finding | Change |
| --- | --- |
| MAJOR-1 (a webhook about an intent handed to a person was `KEPT` against its item even after a person resolved that item, so a late provider settlement reached nobody) | The recorder (`provider-webhook.ts`, `onIntentWithPerson`): an intent resolved `RECONCILIATION` whose item is still `OPEN` keeps the fact with it as before; once the item is resolved (or there is none), the fact opens an unlinked item of its own naming the event (`PROVIDER_ANSWER_CONFLICT`, or `PROVIDER_OUTCOME_UNKNOWN` for an unknown fact), disposition `RECONCILIATION`; nothing is applied (PC-9) |
| MINOR-1 (an unlinked item was resolved without its operation's intent lock, and its audit row named no operation) | The command also reads the operation an unlinked item was recorded for (`reconciliation_item_operations`, new repository read `operationOfItem`), locks that intent `FOR UPDATE` first (so an advance reusing the OPEN item under that lock and the resolve run one after the other) and names it in the audit row |
| MINOR-2 (the audit row lacked the item's versions and event) | The row carries `item_version_before`, `item_version_after` and the item's `provider_event_id` |
| MINOR-3 (the recorded event of a `CONFIRM` was not cross-checked) | The event Commerce recorded must name this payment, else `EVENT_NOT_RECORDED` (defence in depth; the rules bind the fact to its ask) |
| MINOR-4 (test gaps) | Added: MAJOR-1 (resolve a declined capture's item, then a late confirming webhook opens a new OPEN item and nothing moves), MINOR-1 (the unlinked item's audit names its operation, event and versions), MINOR-3 (an event row of another payment is refused). Not added: an Idempotency-Key replay (the platform's replay of a stored 200 is the FIX-API-003 mechanism, covered there; the route runs no after-commit step); `NOT_CONFIRMABLE` (no minted fact needing a person has an origin other than a read or an event; the branch is defensive) |
| NOTE-1 | The resolve operation's Idempotency-Key text no longer mentions a provider; the `COMMERCE_RECONCILIATION_NOT_APPLICABLE` description lists the reasons now answered (`NOT_A_READ` is gone). `kind` stays an open string, as the staff payment view's items |
| NOTE-2 | Accepted as planned: section 9 names no event for a resolution; a later Operations queue reads item status |

**Results** (2026-12-01): `turbo run typecheck lint` commerce and api green; Commerce unit 545 (the repository walk pin 52 to 53), contract 5, integration 14 files (provider-webhook 31); `apps/api` route, staff-route and contract tests 818; prettier clean.

**Break-by-hand of the round** (3 of 3): BH-R1 the MAJOR-1 branch off (the late fact `KEPT` again: the MAJOR-1 test fails); BH-R2 the unlinked item's operation not read (the MINOR-1 test fails); BH-R3 the payment cross-check off (the no-record test fails on the other payment's row).

### Re-review round (no blocker or major; one minor, three notes)

| Finding | Change |
| --- | --- |
| MINOR (a late decline repeating the decline the item was opened for became a `PROVIDER_ANSWER_CONFLICT`) | `onIntentWithPerson`: a `DECLINED` fact about an intent whose resolved item is `PROVIDER_DECLINED` is kept with that item; the MAJOR-1 test delivers the same decline again under a new event id (`KEPT`, no new item). BH-R4: the branch off, the MAJOR-1 test fails |
| NOTES | One item per distinct late event (grouping by operation is the Operations queue's, G-COM-004-6); the Part 3 sweep must route a re-joined fact about a `RECONCILIATION` intent through the same branch (recorded for FIX-COM-004 Part 3); a foreign item id briefly locks the other payment's intent before `ITEM_NOT_FOUND` (staff only; accepted) |

# FIX-COM-002 - Plan and Implementation Record (Part 3: payout evaluation and release)

**Branch:** `local/payouts`, worktree `/home/claude/wt-payouts`, from `origin/main` at `25777ada` (FIX-COM-004 Part 3, #567, merged). Committed locally; not pushed (the lead pushes). Migrations, provisional (renumbered by the queue if another lane merges first, operating model 13.6): **`0117_commerce-payout-release.sql`** (owner `commerce`) and **`0118_identity-payout-permissions.sql`** (owner `customer-identity`). No system-actor registry change (P3-D13). Review tier **HIGH**: it asks the payout provider to move money, it decides who may ask, two staff power actions, a migration and permissions.
**Plan gate:** removed by the owner (2026-10-31); the owner's standing rule of 2026-12-01 adopts the recommended option of every decision below (**lead-adopted**); the lead may overturn any of them in review. Founder values stay placeholders.
**Binding:** **OD-W6-07 option A (founder round 34, 2026-12-01, item 2):** a payout is eligible once the work is complete and there is no open claim, no open dispute, no risk hold, and the payee is active; a person releases each eligible payout; nothing releases automatically; option B is not decided; test money only (OD-W6-09). ADR-0011 (T1, T2, P1, S5), ADR-0012 (R4, R15), ADR-0014, ADR-0018, ADR-0019 (PC-1, PC-3, PC-4, PC-5, PC-5a option B, PC-8), OD-W6-08 option A, OD-W6-17 (no provider chosen: none composed in any deployable), OD-W6-21 option A, the Part 1 and Part 2 decisions above, FIX-COM-003 D-11 and D-12, FIX-COM-004 Parts 1 to 3.

## P3-1. Check before building (facts read on `origin/main` at `25777ada`)

| Item | Fact |
| --- | --- |
| Who owns what | FIX-COM-002 owns the commands `EvaluatePayoutEligibility`, `PlacePayoutHold`, `ReleasePayout`, `RecordPayoutStatus` and the query `GetPayout` (primary flow 2 and 3; P2-D1 moved them to "Part 3 (later)"). FIX-COM-004 owns the payout events (`PAYOUT_ELIGIBLE`, `PAYOUT_HELD`, `PAYOUT_RELEASED`, `PAYOUT_PAID`, `PAYOUT_FAILED`) and the jobs `EvaluatePayouts`, `ReleaseEligiblePayouts`, `RetryFailedPayout` (its primary flow 1 and 4; its P2-D1 and P3-D13: "with FIX-COM-002 Part 2 and OD-W6-07"). FIX-COM-005 owns the matrix and the failure battery. This part is recorded here, with a pointer in the FIX-COM-004 record |
| The rules (FIX-COM-003) | `evaluatePayoutEligibility`, `markPayoutEligible`, `placePayoutHold`, `requestPayoutRelease` (a person only: `requirePerson`, eligibility re-evaluated with fresh facts), `confirmPayoutRelease`, `failPayoutRelease`, `confirmPayoutPaid` exist and are pure. The release rule they take is the provisional shape `{ policyName, policyVersion, requireCustomerSignoff, reviewPeriodSeconds }`; with none, nothing is eligible (`RELEASE_RULE_UNCONFIGURED`). Any refund or dispute recorded, or a payment not `CAPTURED`, is not eligible |
| Payout creation | `commerce.payouts` (0055) needs a payee share (`payee_amounts`, written by the fee split after a capture under a `commerce.platform-fee` version, OD-W6-05: no percentage) **and a processing fee row** (`processing_fees`: "the amount the provider reports for this capture (FIX-COM-006 learns it); never computed here"). `recordProcessingFee` has no caller: no port answer carries a processing fee (`MoneyCallAnswer` of `capture` has status, reference, amount and time only), and no provider is chosen (OD-W6-17). So **no payout can be created** in any environment |
| The payout port | `MarketplacePayoutProvider.createPayout({ operationId, payeeReference, amount })` (a money operation, subject `PAYOUT_RELEASE`, through `callPaymentProvider`); `getPayeeStatus`, `getPayoutStatus` reads; the scripted fake scripts each. **Commerce stores no payee provider reference** (no table names one; the payer's `customer_payment_profile_references` is the payer's only) |
| Facts Commerce already holds | `serviceFactsOf(workOrderId)` (`WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`), `openClaimHoldsOf(workOrderId)` (`CLAIM_OPENED` minus `CLAIM_CLOSED`), the payment's refunds and disputes |
| Risk hold | Trust & Risk's public `createEligibilityBlockStateReader` (`GetEligibilityBlockState`, FIX-RISK-010 D-9): `CLEAR`, `BLOCKED` or `UNKNOWN` for one to four subjects (a technician and its `contractor`), in a transaction of its own on the pool it is built with, never throwing. The `ELIGIBILITY_BLOCK_CREATED` consumer records nothing (G-COM-004-2) |
| Intents | `commerce.provider_call_intents` (0071) is payment-shaped (`payment_id NOT NULL`, commands and operations by CHECK) and both sweeps read it as payment calls; a payout call there would be advanced by the payment advance |
| The pipeline | An idempotent route runs its handler inside the request transaction; `afterCommit` and `afterReplay` run outside any (Part 1 D-2, review M1). A provider call or read is never made inside a transaction (T1; `callPaymentProvider` refuses) |
| Errors | `COMMERCE_PAYOUT_NOT_FOUND` and `COMMERCE_PAYOUT_NOT_ELIGIBLE` exist; no new code is needed |

No ADR: no technology, deployable, queue or vendor; the new ports are depth 1 over public entries and acyclic (Commerce reads Trust & Risk, as it already does for policy).

## P3-2. Decisions

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| P3-D1 | **Scope: what can be built now** | **Built:** the release rule as a declared policy (P3-D2); the eligibility inputs of OD-W6-07 A from owning-domain reads and Commerce's own consumed facts (P3-D3); the payee's recorded provider reference (P3-D4); `EvaluatePayoutEligibility` (`NOT_ELIGIBLE -> ELIGIBLE -> HOLD`) as a staff command and route (P3-D5); `ReleasePayout` as a staff power action that records the provider-call intent before the call (P3-D6) and its after-commit advance on the fake provider (P3-D7); the four payout events that now have producers (P3-D9); the staff payout read (P3-D11); two permissions (P3-D10). **Blocked, with fail-closed placeholders:** payout creation (G-COM-002-6: the processing-fee source; OD-W6-17, OD-W6-05); the payee onboarding command (G-COM-002-7, OD-W6-21); everything after the release call that a later provider fact settles: `RecordPayoutStatus`, `PAYOUT_PAID`, the payout half of `ReconcilePayment`, a sweep of payout intents (G-COM-002-8); `RetryFailedPayout` (`FAILED` has no exit, OD-COM-003-03); `ReleaseEligiblePayouts` (OD-W6-07 A: nothing releases automatically; it is not built at all, P3-D8); the `EvaluatePayouts` job (P3-D12) | Waiting for payout creation (the decided rule and the person's release can be built and proven against test payouts now); inventing a processing fee (a founder and provider value) |
| P3-D2 | **The release rule** (OD-W6-07 A; FIX-COM-003 hand-off "read as a versioned governed configuration") | A declared policy **`commerce.payout-release`** (`domains/commerce/src/policies/payout-release.ts`), parameters `requireCustomerSignoff` (boolean) and `reviewPeriodSeconds` (integer, at least zero), **no version**, declared by `fixora-api` and `fixora-worker` like the fee and refund policies. With no active version nothing is eligible (`RELEASE_RULE_UNCONFIGURED`, the rule's existing reason) and every release is refused (`COMMERCE_PAYOUT_NOT_ELIGIBLE`). **The version that carries option A is `{ requireCustomerSignoff: false, reviewPeriodSeconds: 0 }`** (founder round 34: "eligible once the work is complete"; no window is named); it is entered, approved by a second person and activated per environment by the owner, like every policy version (ADR-0010). Reading note: the register's option A says "the conditions above", whose question lists sign-off; the founder round record, which is higher in the authority order, lists completion without sign-off, and option C is "payout only after sign-off". The parameter keeps either reading a version, not code. Option B's window is a later version and a new decision; no automatic release exists to switch on | A constant rule in code (no policy name or version on the decision record, Commerce section 14); a parameter-free policy (the sign-off reading and B's window would need code changes); a policy that refuses any window (B is the founder's to decide, through a version) |
| P3-D3 | **The eligibility inputs** (invariant 5; OD-W6-07 A; G-COM-004-2; G-COM-004-3) | Read fresh at each evaluation and each release, never copied. **Work complete:** Commerce's own `WORK_COMPLETED` record of the work order (`serviceFactsOf`); none recorded is **unknown** (`WORK_COMPLETION_UNKNOWN`, never "not completed": G-COM-004-3). **Sign-off:** the `CUSTOMER_SIGNED_OFF` record; none is unknown; it counts only if the version requires it. **Open claim:** Commerce's claim-hold record (`openClaimHoldsOf`); any hold in force blocks. **Open dispute:** the payment's own dispute rows; any dispute blocks (a disputed payment is also not `CAPTURED`, and `DISPUTED` has no exit). Any refund recorded blocks too (the share after a refund is OD-W6-06's, unchanged FIX-COM-003 rule). **Risk hold (G-COM-004-2 remedy, the synchronous read):** Trust & Risk's `GetEligibilityBlockState` on the payee (`contractor`, the payout's payee organization): `BLOCKED` is a hold, `CLEAR` none, `UNKNOWN`, a failure or no port composed is unknown (never eligible). An eligibility block is read as a payout risk hold because it is the only risk hold Trust & Risk has; the stricter reading fails closed. **Payee active:** P3-D4. The read is made on the decision pool while the request transaction is open (ADR-0011 P1, as the approved-price read, Part 1 D-7); the reader never joins Commerce's transaction | Recording `ELIGIBILITY_BLOCK_CREATED` as a hold (it could never be lifted: `ELIGIBILITY_BLOCK_CLEARED` is not consumed, G-COM-004-2); reading Trust & Risk's claims table (a cross-domain read); treating a missing completion fact as "not completed" (the fact may predate the consumer) |
| P3-D4 | **Payee active and the payee reference** (OD-W6-21 A: a person starts the provider's hosted onboarding for each test payee) | New table **`commerce.payee_provider_references`** (`0117`): the provider's opaque payee identifier of one contractor company per provider (`payee_organization_id`, `provider`, `provider_payee_reference`, `recorded_at`), append only, unique per payee and provider, `CONFIDENTIAL`. A row is recorded once the person who ran the hosted onboarding saw the provider account active; **the payee is active exactly when its row exists**, otherwise `PAYEE_NOT_ACTIVE`. It is also the `payeeReference` `createPayout` sends. **No command writes it** (section 7 names none; the payer precedent G-COM-002-1): the writer is a repository method used by tests only, registered **G-COM-002-7**. A payee the provider restricts after its row was recorded is seen only by the provider's own refusal of the payout (a decline: `FAILED`); a status read at evaluation (`getPayeeStatus`) is the remedy once a provider is chosen (G-COM-002-7) | Reading `getPayeeStatus` in the request transaction (a provider read inside a transaction, T1); reading it only in the advance (the payout would already be `RELEASE_PENDING`, which has no way back); Supply's technician `PAYMENT_PENDING` confirmation (it is about a technician, not the contractor company that is paid, FD-11) |
| P3-D5 | **`EvaluatePayoutEligibility`** | Staff command, route **`POST /api/v1/manage/payouts/{payoutId}/evaluate`** (`evaluatePayoutEligibility`), key `payout.evaluate`, a staff power action (two factors within 15 minutes, like every staff POST: OD-W6-08 A), idempotent, `expected_version` the payout's. Only from `NOT_ELIGIBLE` (other states: `COMMERCE_INVALID_STATE_TRANSITION`). The rule version is read (no version: the evaluation runs with no rule and reports `RELEASE_RULE_UNCONFIGURED`), the inputs are read (P3-D3) and evaluated. **Eligible:** `markPayoutEligible` (`ELIGIBLE`, `PAYOUT_ELIGIBLE`), then `placePayoutHold` (`HOLD`, `PAYOUT_HELD`) in the same transaction (FIX-COM-003 D-12: an eligible payout waits held for a person). **Not eligible:** nothing moves; the answer lists the reasons. One audit row per evaluation either way (`payout.eligibility.evaluate`: the reasons, the rule's name and version, before and after) | A job that evaluates (P3-D12); staying in `ELIGIBLE` (the specification chain passes `HOLD`, and the release rule moves only from `HOLD`); refusing a not-eligible evaluation with an error (the person needs the reasons, and nothing changed) |
| P3-D6 | **`ReleasePayout`: the ask** (OD-W6-07 A: a person releases each payout) | Staff power action, route **`POST /api/v1/manage/payouts/{payoutId}/release`** (`releasePayout`), key `payout.release`, idempotent, `expected_version`, a `reason` (audit only, as a refund's, OD-COM-002-02). In the request transaction: no provider composed is `COMMERCE_PROVIDER_NOT_CONFIGURED` before any write (OD-W6-17); an unknown payout `COMMERCE_PAYOUT_NOT_FOUND` (staff see a missing record as missing); **a member of the payee company is refused** (`AUTH_FORBIDDEN`, as a confirmation's, ADR-0019 PC-5a; OD-COM-002-03 asks the owner for capture and refund and is extended to the release; the refusal is the fail-closed placeholder); the rule version and the inputs are read again, fresh; `requestPayoutRelease` (a person, eligibility re-evaluated; not eligible is `COMMERCE_PAYOUT_NOT_ELIGIBLE` with the reasons) moves `HOLD -> RELEASE_PENDING`; the release intent is recorded with a fresh operation id (P3-D7) and in `commerce.aggregate_operations` under the payout; one audit row `payout.release` (reason, operation id, rule name and version). The route answers `202` and runs the advance after the commit; a replayed key runs the advance again (`afterReplay`, Part 1 review M1), never a second ask | Releasing inside the request (T1); a job that releases (OD-W6-07 A); a release without the fresh re-evaluation (a claim opened while the payout was held must keep it held) |
| P3-D7 | **The release intent and its advance** (ADR-0019 PC-1, PC-3, PC-4, PC-8; T1) | New table **`commerce.payout_release_intents`** (`0117`): operation id (the id the provider receives), payout, amount (ADR-0018 columns, the payout's amount), the payee reference row the call sends, the rule name and version that allowed it, the asking person, `asked_at`, and the resolution (`APPLIED` or `RECONCILIATION` with its reconciliation item) written once; what was asked is fixed (a guard trigger). A separate table, so neither payment sweep reads a payout call as a payment call. **The advance** (`advancePayoutRelease`), outside any transaction: reads the intent; resolved answers its resolution; otherwise `callPaymentProvider` with `createPayout({ operationId, payeeReference, amount })` rebuilt identically from the intent (so a repeated advance never sends twice, PC-3, PC-8); then, in a new transaction under the intent's lock: a confirmed answer that needs no person runs `confirmPayoutRelease` (`RELEASED`, `PAYOUT_RELEASED`, the provider's payout reference written once) and a declined one `failPayoutRelease` (`FAILED`, `PAYOUT_FAILED`), each with `askedUnder` the intent's id, the intent resolved `APPLIED` and the answer audited under `commerce.provider-answer` (`payout.provider-answer.apply`); `PENDING` and `IN_PROGRESS` wait; a call the provider did not take, a mismatch, a conflict, an unclear outcome, a fact that needs a person, a refused fact or a repeated write conflict opens **one** reconciliation item naming the payout and its payment (`RECONCILIATION_EXCEPTION_CREATED`) and nothing is retried (OD-W6-25 A). A replay (`afterReplay`) never re-sends a call the provider did not take (Part 1 round 2, A) | Reusing `provider_call_intents` (payment-shaped; both sweeps would misread it); retrying an unavailable call automatically (a money call without a person) |
| P3-D8 | **Nothing releases automatically** | The only caller of `requestPayoutRelease` is `releasePayoutCommand`, reached only from the staff route with the authenticated person; no job, consumer or sweep reaches it, and the rule itself refuses a non-person actor. **`ReleaseEligiblePayouts` is not built**: under option A it would have nothing to do but report, and a job holding a release path is exactly what A forbids. Held by a source scan (`sources.test.ts`, P3-5 delta 1: one caller; no job module imports the payout commands) | A reporting-only `ReleaseEligiblePayouts` now (it can report nothing until payouts exist, P3-D12) |
| P3-D9 | **Events** (FIX-COM-004's, built here because their producers are) | Registered at version 1, `CONFIDENTIAL`, retention `delivered-outbox-event`, aggregate `Payout`: **`PAYOUT_ELIGIBLE`** (`markPayoutEligible`), **`PAYOUT_HELD`** (`placePayoutHold`), **`PAYOUT_RELEASED`** (`confirmPayoutRelease`), **`PAYOUT_FAILED`** (`failPayoutRelease`). Payload: `payout_id`, `payment_id`, `payee_organization_id`, `amount` (ADR-0018 M-7 object), `payout_state`; `occurred_at` the payout's `state_changed_at`. Never a provider reference, a fee, a reason or a payee reference. `requestPayoutRelease` is `NO_EVENT` (section 9 names no event for a pending ask, as `requestCapture`). **`PAYOUT_PAID` stays `pending`** and `confirmPayoutPaid` stays `PART_2`: its only source is a later provider fact (G-COM-002-8), and a schema with no writer is a guess (FIX-COM-004 D-4) | Registering `PAYOUT_PAID` now; an event for the release request (none is catalogued) |
| P3-D10 | **Authorization** (ADR-0012) | Two keys in `0118`: `payout.evaluate`, `payout.release` (platform keys, `platform_admin` only, the spec names no other role); both staff power actions (`POWER_ACTIONS` +2). The staff read takes the existing `payment.staff-read` (the same staff holders; no third key) | A contractor or technician key (OD-W6-20 A: payout status reads for them are `GetTechnicianEarnings`, not built here) |
| P3-D11 | **Staff read** | `GET /api/v1/manage/payouts/{payoutId}` (`getPayoutAsStaff`, `payment.staff-read`): the payout (ids, amount, share, processing fee, state, version, times) and its release intents (operation id, resolution, item). No provider reference or payee reference | |
| P3-D12 | **`EvaluatePayouts` job** | **Built by Part 9 (2026-12-02, below).** Earlier text: **Not built now.** No payout can exist in any environment (G-COM-002-6), so the job would find nothing; and run from `fixora-worker` it needs the composition of the policy and block-state ports there. It is built with payout creation, under the same command (`evaluatePayoutEligibility` with a system actor), and is never a release | Wiring an empty job now |
| P3-D13 | **Actors** | No new system actor: the release's after-commit advance writes under `commerce.provider-answer`, whose registry description is "applies a provider's answer to Fixora's own call after the command committed" (D-5); evaluations and releases are a person's | A payout-specific actor (a registry bump for the same role) |
| P3-D14 | **Composition** | `fixora-api` composes the block-state port over Trust & Risk's reader on the decision pool, and declares `commerce.payout-release`; `fixora-worker` declares the policy. **No provider is composed** (OD-W6-17): evaluation runs (every payout would be `PAYEE_STATUS`- or rule-blocked anyway), release refuses before any write | |
| P3-D15 | **Retention, specification, register** | Two deferred retention classes, `commerce-payee-provider-reference` (`CONFIDENTIAL`) and `commerce-payout-release-intent` (`CONFIDENTIAL`), blocked by OD-W6-14. A dated Commerce amendment (sections 7, 9, 11, 14, 15). Register: OD-W6-07 built; G-COM-004-2 built (the read); G-COM-004-3 half built (missing facts unknown; the Trust & Risk claim read stays open); new G-COM-002-6, G-COM-002-7, G-COM-002-8; OD-COM-002-03 extended | |

## P3-3. Acceptance mapped to tests

| Criterion | Test |
| --- | --- |
| Eligible only when complete, no open claim, no dispute (and no refund), no risk hold, payee active, rule version active; each condition alone blocks; unknown blocks | `payouts.integration.test.ts` "evaluation" (one case per condition; risk `UNKNOWN`; no completion fact; no rule) |
| An eligible payout moves to `HOLD` with `PAYOUT_ELIGIBLE` and `PAYOUT_HELD` in its transaction; a not-eligible one moves nothing; each evaluation audited | `payouts.integration.test.ts` (corrected 2026-12-24: the worker test also named here was never in the repository; the payout events through the real outbox: `docs/implementation/FIX-COM-004-plan.md`) |
| Release: a person only, recent two-factor staff, the payee's member refused, re-evaluated with fresh facts (a claim opened while held refuses), refused with no rule version | `payouts.integration.test.ts` "release"; `apps/api` `commerce-routes.integration.test.ts` |
| Record before send: the intent and the operation key are committed before the call; the call carries the intent's id; a repeated advance sends once | `payouts.integration.test.ts` "advance" (the fake counts sends; a hook sees the intent row before the call) |
| Confirmed: `RELEASED`, `PAYOUT_RELEASED`, audited under the system actor; declined: `FAILED`, `PAYOUT_FAILED`; unavailable, unknown, needs-a-person: one item, nothing moves, nothing re-sent | `payouts.integration.test.ts` "advance" |
| No automatic path | `sources.test.ts` (P3-5 delta 1) |
| No provider composed: release refused before any write | `payouts.integration.test.ts` |
| Policy holds no value | `policies.test.ts` |
| Routes, permissions, pins, contract | `routes/commerce.test.ts`, `staff-routes.test.ts`, `api.contract.test.ts`, identity seeds and authorizer pins |

## P3-4. Register (Part 3)

| Id | Entry |
| --- | --- |
| OD-W6-07 | Decided (round 34, A). Built: the rule as a policy with no version (P3-D2); the evaluation and the person's release. Option B open |
| G-COM-004-2 | Built: the payee's eligibility blocks are read synchronously as the risk hold (P3-D3) |
| G-COM-004-3 | Half built: a missing completion or sign-off fact is unknown. Open: Trust & Risk's own read of a work order's non-closed claims (a facade read, owner the lead) for claims opened before the consumer was deployed; not reachable while no payout exists |
| **G-COM-002-6 (new; lead, with OD-W6-17 and OD-W6-05)** | No payout is created: a payout needs the capture's processing fee, which the provider reports and no port answer carries (no provider chosen), and a payee share, which needs a fee policy version (the percentage is open). **Placeholder:** nothing creates a payout; tests build one through the repositories. **Remedy:** the chosen provider's capture answer (or a balance read) carries the fee; FIX-COM-006 Part 2 normalises it; a step after `confirmCapture` records it and creates the payout `NOT_ELIGIBLE`; `EvaluatePayouts` follows (P3-D12) |
| **G-COM-002-7 (new; lead, with OD-W6-21)** | No command records a payee's provider reference (OD-W6-21 A: a person runs the hosted onboarding); the payee is active exactly when its reference is recorded, so a payee restricted later is seen only by the provider's refusal. **Remedy:** an onboarding command (`onboardPayee` through the port, a section 7 amendment) and a `getPayeeStatus` read at evaluation outside any transaction, before any real payout |
| **G-COM-002-8 (new; lead)** | After the release call, a later provider fact about the payout reaches a person only: no `RecordPayoutStatus` (a payout webhook joins no payment intent and is kept, G-COM-004-6), no payout half of `ReconcilePayment` (`READ`/`CONFIRM`), no sweep of unresolved payout intents (a crash between the ask and the advance strands an intent with no item until a replayed key), `PAYOUT_PAID` pending. **Precondition before any payout provider is composed** (as G-COM-002-4 was for payments) |
| OD-COM-003-03 | Unchanged: `FAILED` has no exit, so `RetryFailedPayout` is not built |
| OD-COM-002-03 | Extended: a member of the payee company is refused as the releaser too (placeholder) |

## P3-5. Implementation record

**Built.** Migration `0117_commerce-payout-release.sql` (`commerce.payee_provider_references`, `commerce.payout_release_intents` with its guard trigger) and `0118_identity-payout-permissions.sql` (`payout.evaluate`, `payout.release`, `platform_admin` only). Commerce: `policies/payout-release.ts` and its context schema; `application/commands/payout-commands.ts` (`EvaluatePayoutEligibility`, `ReleasePayout`, `GetPayout` staff view, the eligibility reads); `payout-advance.ts` (the after-commit release advance); `infrastructure/repositories/payout-release-repository.ts`; the outbox writer's payout rows; the four payout events; `PayoutRiskPort`. `fixora-api`: the three routes, the risk adapter over `createEligibilityBlockStateReader` (decision pool), the policy declared (also in `fixora-worker`). OpenAPI (321 operations) and the generated client; the policy snapshot; four event schemas and examples, registry rows `registered`; two deferred retention classes; the Commerce amendment of 2026-12-01; the register (OD-W6-07, G-COM-004-2, G-COM-004-3, OD-COM-002-03, new G-COM-002-6 to 8); the FIX-COM-004 pointer.

**Deltas from the plan.** (1) The source scans of P3-D8 live in the existing `sources.test.ts` (a new `describe`), not a new `payout-sources.test.ts`. (2) The event payloads are proven by `payouts.integration.test.ts` over a recording outbox (exact five fields) and by `pnpm events:validate` (the examples against the schemas); no payout reaches the real outbox in `apps/worker` or `apps/api` because no command creates a payout (G-COM-002-6). (3) The route checks are unit tests in `routes/commerce.test.ts` (after-commit only, replay with `noResend`, body allow-list, each route's key and recent sign-in), not `commerce-routes.integration.test.ts`. (4) The runtime field is `payoutRecords`, not `payouts`, so the scan that forbids `.payouts.` (the provider port) keeps holding. (5) A bug the integration suite caught: the advance first passed the raw provider fact to the FIX-COM-003 rule, which takes the fact with its source (review C6); fixed before commit.

**Checks** (2026-12-01; PostgreSQL 16, Redis 7, local): typecheck and lint of commerce, api, worker, api-client; Commerce unit 563, integration 16 files 243 (payouts 25); `apps/api` unit 1443 (69 files), integration 106 files 937 passed, 41 skipped, 1 todo, with 7 failures fixed by a matrix pin and a missing worker build and the 7 files re-run green (65); `apps/worker` unit 119, integration 108; customer-identity unit 217, integration 353; trust-risk unit 1222; platform/database unit 407, integration 65; platform/retention 82; architecture 36; `validate-workspace` OK; `db:validate` OK (115 migrations); `contracts:validate` OK; `events:validate` OK (139 registered contracts); `reconcile --sync --dry-run` OK.

**Break-by-hand** (each applied, the named test failed, restored; 12 of 12): completion fact assumed (the completion-unknown case); claims ignored (claim case and the release re-evaluation); disputes ignored (dispute case); risk read as clear (both risk cases and the later-block release); payee always active (payee case); payee-member check removed (member case); a default rule with no version (no-version case); the intent not recorded (every advance case); the replay's no-resend removed (the stopped-advance replay case); a sweep naming `requestPayoutRelease` (the source scan); the release advance run in the handler (the after-commit route test); release not a power action (the power-action pin); the release route under `payment.staff-read` (the route key pin, added in this round after the first attempt was not caught).

**Status.** FIX-COM-002 is not complete (G-COM-002-6 to 8, `RecordPayoutStatus`, `EvaluatePayouts`); it stays IN PROGRESS.

## P3-6. Part 3 HIGH review (PR #579, independent HIGH review: changes requested; two majors, three minors)

| Finding | Fix | Test |
| --- | --- | --- |
| 1 (major: the first send of `createPayout` never re-checked eligibility, so a release whose after-commit advance never ran, then a claim, dispute, refund or risk hold, then a replayed key, sent money) | `payout-advance.ts` `withholdIfNotEligible`, as the payment advance's `withholdIfNotChargeable`: immediately before a call is sent (no call recorded, or a re-send of one the provider did not take), outside the send, the release rule (`releaseRuleOf`, for the person who asked) and the facts (`eligibilityFactsOf`, with the risk port) are read again and `evaluatePayoutEligibility` runs. No longer eligible: nothing is sent, one item `PROVIDER_CALL_NOT_SENT` (an existing kind, so the registered `reconciliation_exception_created.v1` enum is unchanged) and the intent resolved `RECONCILIATION` (ADR-0019 PC-5a, PC-9: a person decides). A read that fails: nothing is sent, the item opens and the intent stays open (fail closed); a later advance re-checks before any send and keeps the same item. The payout stays `RELEASE_PENDING` for a person (G-COM-002-8) | `payouts.integration.test.ts`: release, the advance skipped, a claim opened, a replay (`noResend`): `callCount` 0, no call record, one item, intent resolved; the same for a dispute and a risk hold; an unreadable rule (nothing sent, intent open), then readable: sent once, one item. `sources.test.ts`: the payout send site is preceded by the re-check |
| 2 (major: a payout item named no operation, so `ResolveReconciliationItem` never refused `INTENT_OPEN` for it and staff could close it while the release intent was open) | `openItem` records the item's operation (`recordItemOperation`, as `openUnlinkedItem`); `ResolveReconciliationItem` (composed with the payout runtime) locks a release intent found by that operation `FOR UPDATE` (as the advance locks it) and refuses `INTENT_OPEN` while it is unresolved; its payout must be the item's payment's | `payouts.integration.test.ts`: an unknown outcome's item names its operation and is refused `INTENT_OPEN`; a not-taken call's item (intent resolved) is closed |
| 3 (minor: the release reads facts under READ COMMITTED without a lock) | Not changed beyond finding 1: a payment row lock would serialise refunds and disputes only, never a claim hold or a Trust & Risk block (other rows, another domain), and would add a lock order with the payment advances. The pre-send re-check of finding 1 sees any of them that committed before the send; the window between that read and the provider call is inherent to T1 | Finding 1's tests |
| 4 (minor: no uniqueness of a payout's release intent) | `0117`: `payout_release_intents_payout_key UNIQUE (payout_id)` replaces the plain index. Not partial: a payout leaves `HOLD` once and `FAILED` has no exit (OD-COM-003-03), so a resolved ask still stands for its payout; a retry is a later decision. The composite foreign key for the amount was not added (it needs a new unique key on `commerce.payouts`, an existing table) | `payouts.integration.test.ts`: a second ask for one payout is refused by `payout_release_intents_payout_key`; `schema.integration.test.ts`: the unique index is pinned |
| 5 (minor: "a replay never re-sends it" could not fail for its stated reason: the intent was already resolved) | Renamed to what it proves (the intent is resolved; a later replay answers that resolution); the no-re-send of an open intent stays proven by the stopped-advance replay test | n/a |

**Results** (2026-12-01; PostgreSQL 16, Redis 7, local): `db:validate` OK (116 migrations); Commerce unit 563, integration 249 (payouts 31); platform/database integration 72; `apps/api` unit 1443, bootstrap and authorization-matrix integration 10; architecture 287; `contracts:generate` current; eslint and prettier clean on the changed files.

**Break-by-hand** (4 of 4; each applied, the named tests failed, restored): the re-check's result ignored (the four finding-1 tests); `recordItemOperation` removed from `openItem` (the finding-2 test); the `INTENT_OPEN` refusal for a release intent removed (the finding-2 test); the unique constraint removed (the second-ask test and the index pin).

## P3-7. Follow-up: two overlapping advances (HIGH, money; 2026-12-01)

**Defect.** Two advances of one intent may overlap: the after-commit step and an idempotent replay. Advance A finds the ask still sendable and sends it. Advance B finds it no longer sendable and closes the intent as not sent. B's close is the payout's `PROVIDER_CALL_NOT_SENT` or the payment's `WORK_ORDER_NOT_CHARGEABLE`. A's answer then meets a resolved intent and is dropped, so money can move while the item says "not sent". Both advances had the defect: `withholdIfNotEligible` in `payout-advance.ts` and `withholdIfNotChargeable` in `advance.ts`.

**Claim order (checked).** `callPaymentProvider` commits the claim in a transaction of its own before it dispatches (ADR-0019 PC-3). Two interleavings remain:

- **(a) A claims before B closes.** B's close must see A's claim.
- **(b) B closes after A's eligibility read but before A's claim.** A must not send. A re-check in B alone does not cover this order.

**Fix.** The two checks below hold each other's lock (the intent's `FOR UPDATE`), so one of them always sees the other:

1. **B's close re-reads the call record.** The closing transaction re-reads the call record under the intent's lock (`callRecordedSince`). A call now recorded, in flight or answered, keeps the intent open, opens no item and answers `WAITING` (`IN_PROGRESS`). A's answer is then applied to the open intent; after a crash the sweep or a person applies it. A retryable `NOT_APPLIED` record does not stop the close, because the provider did not take that call.
2. **A's claim re-checks the intent.** `callPaymentProvider` takes an option, `beforeSend(tx)`. It runs inside the claim's transaction, only when the claim will be dispatched, and before the claim commits. The Commerce check (`intentStillOpen`) locks the intent and throws `SendWithheld` if the intent is resolved. The claim then rolls back, nothing is recorded or sent, and the advance answers the resolution.

ADR-0011 T1 is unchanged: the check reads and locks Commerce's own row and writes nothing. `README.md` of `@fixora/platform-payments` records the option.

**Tests** (deterministic interleavings, with port stand-ins and a paused provider method):

- `payouts.integration.test.ts` and `commands.integration.test.ts` each test both orders. In order (a), B answers `WAITING`, the intent stays open with no item, A applies, the payout ends `RELEASED` or the capture ends `CAPTURED`, and the provider is called once. In order (b), B closes, A answers `RESOLVED`, the provider is never called and no call is recorded.
- `platform/payments` `calls.integration.test.ts`: a throwing `beforeSend` sees its own claim. The claim is invisible outside and rolled back, with no amount row and no send. A passing check sends once, and a replay does not run the check.

**Break-by-hand** (5 of 5; each applied, the named test failed, then restored):

- the re-check removed from each close (the order (a) test of that advance);
- `beforeSend` dropped from each advance (the order (b) test of that advance);
- `beforeSend` run after the claim committed (the payments test).

**Results** (PostgreSQL 16, Redis, local):

| Suite | Result |
| --- | --- |
| Builds of platform, domains, packages and apps | OK |
| Commerce unit | 563 |
| Commerce integration | 253 |
| `platform/payments` unit | 72 |
| `platform/payments` integration | 37 |
| `apps/api` unit | 1491 |
| Architecture | 287 |
| `platform/api-contract` unit | 77 |
| eslint and prettier on the changed files | clean |

**HIGH review of this follow-up (2026-12-01): the code is correct; four changes were requested, each made in a later commit:**

| Item | Change | Test |
| --- | --- | --- |
| MEDIUM: the hook is not in ADR-0019 | An amendment note under PC-4: the hook runs only on DISPATCH, inside the claim and before its commit; it reads and locks only; a throw rolls back the claim; the lock order; why T1 holds. The ADR index does not list amendments, so it is unchanged | n/a |
| LOW: nothing enforces that the hook writes nothing | `beforeSend` receives a narrowed handle. It runs a plain `SELECT` only (no `WITH`, no `SELECT ... INTO`) and is sealed once the hook returns | payments `calls.integration.test.ts`: an `UPDATE`, a data-modifying `WITH` and `SELECT ... INTO` are refused with no claim left; a kept handle is sealed |
| LOW: no test of the contended order at the payments level | A probe table stands in for a domain row. A second connection holds its lock, the claim's `beforeSend` waits on it (seen in `pg_stat_activity`), and the claim's row is not visible. The second connection then closes the row and commits | the same file: the claim rolls back, no call row or amount exists, and the provider is never called |
| LOW: a person may close an item while a call is in flight | Procedure below | n/a |

**Procedure.** Before a person resolves a `WORK_ORDER_NOT_CHARGEABLE` or `PROVIDER_CALL_NOT_SENT` item whose intent was left open, they check the call record of its operation first, because a concurrent advance may have sent the call.

**Break-by-hand** (each applied, the named tests failed, then restored):

- `beforeSend` run in a transaction after the claim commits: both payments P3-7 tests fail, the contended one because the claim's row is visible while the hook waits;
- the read-only check removed: the narrowed-handle test fails.

No requirement status changes.

---

# Part 4: payout creation after a confirmed capture (G-COM-002-6; 2026-12-02)

## P4-1. Check before building (facts read on `origin/main` at `767a8bd8`, with FIX-COM-006 P2-D3 parts 1 and 2 stacked)

- **What exists.** `commerce.processing_fees` (one per capture, `processing_fees_capture_key`) and `commerce.payouts` (one per payee share, `amount = share - fee`, never zero or negative) since migration 0055; `recordProcessingFee` and `createPayout` in the repositories; the capture's fee split (`recordFeeSplit`) written with `confirmCapture`. Nothing calls `recordProcessingFee` or `createPayout` outside tests.
- **Where the fee comes from.** ADR-0021 SC-3 item 4: Stripe's card fee of a direct charge is on the charge's balance transaction (`stripe_fee`). The capture's own answer carries it since P2-D3 part 1, but a capture is applied on four paths (the call's answer, a webhook, the provider sweep's read, a person's confirmation) and three of them never see that answer; the balance transaction can also lag the capture.
- **No migration is needed.** No new table, column or constraint.

## P4-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P4-D1 | **One path for every capture** | A sweep finds each capture that has a provider reference and no processing fee, reads the provider's record by that reference, records the fee and creates the payout. It serves all four capture paths and a lagging fee alike | A hook on the capture's own answer (misses three paths; a second code path beside the sweep that would still be needed) |
| P4-D2 | **The fee read is a port read** | `readCaptureProcessingFee(providers, { providerReference }, context)` in `@fixora/platform-payments`: a bound `CAPTURE` status read by reference whose answer may carry `processingFee` (0 to the captured amount, same currency, only on a succeeded capture). It answers `null` unless the record is a succeeded capture of that reference showing its amount and fee. It moves no money, settles no call record and mints no fact. The Stripe adapter asks for `latest_charge.balance_transaction` on the by-reference capture read only | A new port method (the existing read carries it); a provider-specific type crossing the port |
| P4-D3 | **What is recorded, in one transaction** | Only when the provider's record shows exactly the amount Commerce recorded for the capture: the processing fee (the provider's number, never computed), then the payout from the capture's recorded payee share, `NOT_ELIGIBLE`, with an audit row `payout.create` under the system actor. A stale payment version rolls the transaction back; the next run reads again | Recording a fee from a record that shows another amount |
| P4-D4 | **Fail closed, to a person** | One reconciliation item of the new kind `PAYOUT_NOT_CREATED` per payment, and no payout, when: the provider's record shows another amount or currency (difference: provider less Fixora; no fee recorded); the payee share does not exceed the fee (the fee is recorded, it is a fact; difference: share less fee; who carries that loss is FD-11 follow-up F-6, open); the fee is still unreadable, or the read still fails, 24 hours after the capture (engineering constant). A payment holding such an item is not read again | Paying out zero or a negative amount; charging anyone the shortfall (F-6 is the owner's); reading a stuck capture every five minutes for good |
| P4-D5 | **Where it runs** | `jobs.createCapturePayouts` on the application; `fixora-worker`'s payments runner calls it in the same `commerce.reconcile-provider-facts` job, after the provider sweep, within the same bound and under the same registered system actor (`commerce.reconcile-provider-facts`). At most 100 captures a run, oldest first. With no provider composed it reads nothing and reports so | A new queue job, trigger and system-actor registry entry for one more pass of the same provider-reading job |
| P4-D6 | **Nothing becomes eligible or is released here** | The payout is created `NOT_ELIGIBLE`. `EvaluatePayoutEligibility` and `ReleasePayout` stay a person's (OD-W6-07 A). No payout event exists for a creation, so none is published | Evaluating in the same step (the `EvaluatePayouts` job, P3-D12, is the next part) |
| P4-D7 | **Contract change** | `PAYOUT_NOT_CREATED` joins the `kind` enum of `RECONCILIATION_EXCEPTION_CREATED` v1 and `RECONCILIATION_KINDS`, held equal by the existing contract test (as `WORK_ORDER_NOT_CHARGEABLE` was added) | A kind in code only (refused at the outbox) |

## P4-3. Acceptance mapped to tests

| Behaviour | Test |
| --- | --- |
| The fee is recorded and the payout created `NOT_ELIGIBLE` once; a bound read by reference; no call sent; audit under the system actor; a second run reads nothing | Commerce `payout-creation.integration.test.ts` |
| Fee not shown yet: nothing written, read again; past the margin one item, then never read again | the same file |
| Another amount: nothing recorded, one item with the difference | the same file |
| Share equal to or below the fee: fee recorded, no payout, one item (F-6) | the same file |
| Provider failure: nothing written, counted, retried; past the margin one item | the same file |
| No reference, another provider's capture, no provider composed, stop signal, batch bound | the same file |
| The answer's fee is read exactly: 0 to the amount, Money, only a succeeded capture's | payments `answers.test.ts` |
| `readCaptureProcessingFee`: the reading, the four "not known yet" answers, a failure is a failure, refused before any call | payments `testing.test.ts` |
| Stripe: the by-reference capture read expands the balance transaction and returns `stripe_fee`; no fee when it is not ready; a hold's read asks for none | adapter `adapter.test.ts` |
| The read never runs inside a transaction and only the sweep names it | Commerce `sources.test.ts` |
| The worker's payments job runs the sweep and logs counts only | worker `commerce-worker.integration.test.ts` |

## P4-4. Still open

- **F-6** (who carries the loss when the share does not exceed the fee): such a capture has its fee recorded, no payout and one item.
- **A `PAYOUT_NOT_CREATED` item has no retry command.** A person resolves it by hand; a capture handed over as unreadable is not read again. A retry is a follow-up with G-COM-002-8. **Changed 2026-12-24 (G-COM-005-9, rule E):** it is read again until its payout is set up (`G-COM-005-9-fee-read-again-plan.md`).
- **Not reachable in any environment yet:** no provider is composed (`PAYMENT_PROVIDER` unset) and no fee version is active (P2-O5), so no capture exists.
- **Next:** `RecordPayoutStatus`, the payout half of the sweep and `PAYOUT_PAID` (G-COM-002-8); the `EvaluatePayouts` job (P3-D12). FIX-COM-002 stays IN PROGRESS.

---

# Part 5: a payout fact from a webhook is applied (G-COM-002-8, first half; 2026-12-02)

## P5-1. Check before building (Part 4 stacked under this)

- **The release's own answer is `PENDING`.** ADR-0021 SC-7: `createPayout` answers `PENDING` with the payout's reference; `payout.created` (`PAYOUT_RELEASE`, with the echoed key) and `payout.paid`, `payout.failed` or `payout.canceled` (`PAYOUT_PAID`, joined by the payout's reference) settle it. So with Stripe the after-commit advance always leaves the release intent open, and only a webhook can move the payout on.
- **What happened to those facts before.** The webhook recorder looked for a payment intent under the fact's operation id, found none (a release intent is another table) and kept the fact. Nothing applied it; no payout could reach `RELEASED` or `PAID` from a webhook.
- **The rules exist.** `confirmPayoutRelease`, `failPayoutRelease` and `confirmPayoutPaid` (FIX-COM-003) take a fact with a `PROVIDER_EVENT` source; `PAYOUT_PAID` was catalogued and pending.

## P5-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P5-D1 | **Where** | The webhook recorder (`ProcessProviderWebhook`), in the receipt's transaction: a payout fact with a recorded ask locks the release intent under that operation id, as a payment fact locks its payment intent. `applyPayoutFact` in `payout-facts.ts` decides | A second route or recorder |
| P5-D2 | **Open intent** | `PAYOUT_RELEASE` is applied as the advance applies the call's answer: confirmed `RELEASED` (the reference written once), declined `FAILED`; the intent resolves `APPLIED`; audited `payout.provider-answer.apply` under the webhook's system actor. A fact that contradicts the call's own recorded answer is never applied (`PROVIDER_ANSWER_CONFLICT`) | A webhook overruling the call's answer (PC-9) |
| P5-D3 | **Applied intent** | `PAYOUT_PAID` confirmed moves the `RELEASED` payout to `PAID`. The same fact again changes nothing. A release fact is compared and never applied | |
| P5-D4 | **Everything else reaches a person, and nothing moves** | One reconciliation item naming the payout, the event and the operation: an unknown fact or one that needs confirmation (the open intent stays open with it); a rule refusal (`PROVIDER_FACT_REFUSED`); a paid or failed report about a payout whose release is not applied yet (`PROVIDER_FACT_REFUSED`, `PROVIDER_DECLINED`; the intent is handed over); a failure reported after the release (`PROVIDER_DECLINED`: `RELEASED` has no exit to `FAILED`, OD-COM-003-03); any disagreement with what was applied (`PROVIDER_ANSWER_CONFLICT`). An intent already with a person keeps a later fact with its open item, or opens an item of its own once that item is resolved | Applying a paid report to a payout not yet `RELEASED` in one step; inventing a `RELEASED -> FAILED` move |
| P5-D5 | **`PAYOUT_PAID` version 1 is registered** | The same five fields as the other payout events (`payout_state: PAID`); the sink's row for `confirmPayoutPaid` announces it | |

## P5-3. Acceptance mapped to tests

Commerce `payouts.integration.test.ts`, "Part 5": created then paid (`RELEASE_PENDING -> RELEASED -> PAID`, both moves and audit rows under the webhook actor, repeats change nothing); a declined release (`FAILED`); a paid report with another amount (one conflict item, still `RELEASED`); a failure after release (one `PROVIDER_DECLINED` item); a paid report before the release is applied (handed over; the later created report is kept with that item); a created report with another amount (refused, handed over). `outbox-sink.test.ts`: `confirmPayoutPaid` announces `PAYOUT_PAID`. `events:validate`: 155 registered contracts.

## P5-4. Still open (the rest of G-COM-002-8)

- **A held payout fact** (a webhook that arrived before its call was recorded) is re-joined by the provider sweep to payment intents only; a held payout fact is handed to a person by that sweep.
- **No sweep of unresolved release intents**, and **no person's `READ` or `CONFIRM` for a payout item**: an item opened here is closed with `ResolveReconciliationItem` only.
- These stay a precondition of composing a payout provider (`PAYMENT_PROVIDER=stripe`), with the `EvaluatePayouts` job (P3-D12). FIX-COM-002 stays IN PROGRESS.

---

# Part 6: the sweep of unresolved payout releases (G-COM-002-8, second piece; 2026-12-02)

## P6-1. Check before building (Part 5 stacked under this)

A release whose after-commit step never ran stayed `RELEASE_PENDING` with no item until someone replayed the same key. A release the provider answered `PENDING` waited for a webhook with no bound. The payment half of `ReconcilePayments` (`sweep.ts`) already solves both for payment intents, record-only.

## P6-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P6-D1 | **Record-only advance** | `advancePayoutRelease` takes `recordOnly`: no provider is needed or called and only Fixora's call record is read. Never claimed: one `PROVIDER_CALL_NOT_SENT` item, the intent open, nothing sent. Answered with no Commerce step: applied through the FIX-COM-003 rule, audited under the job's actor. Still `PENDING`: one `PROVIDER_OUTCOME_UNKNOWN` item, the intent open so a late webhook is still applied. Everything else as the advance | The sweep sending the release (a payout is released by a person only, OD-W6-07 A) |
| P6-D2 | **Where it runs** | `reconcilePayoutReleasesSweep` runs inside the existing `commerce-reconcile-payments` job, after the payment half, with the same margin (10 minutes), batch and actor (`commerce.reconcile-payments`). Its outcome keys carry the prefix `payout_`. No new job or registry entry | A separate scheduled job |
| P6-D3 | **A failed advance** | One failed attempt hands the intent to a person (`SWEEP_ADVANCE_FAILED`), as the payment half does | Retrying it at the head of every batch |

## P6-3. Acceptance mapped to tests

Commerce `payouts.integration.test.ts`, "Part 6": a release never sent (left alone within the margin; then one item, nothing sent, intent open, not examined again); an answered call applied from the record under the job actor; a call still `PENDING` past the margin (one unknown-outcome item, intent open); the sweep runs with no provider composed.

## P6-4. Still open (the rest of G-COM-002-8)

- The provider sweep does not re-join a held payout fact to its release.
- No person's `READ` or `CONFIRM` for a payout item (a bound `getPayoutStatus` read; a staff confirmation of a fact that needs one).
- `EvaluatePayouts` (P3-D12). FIX-COM-002 stays IN PROGRESS.

---

# Part 7: a held payout fact is re-joined by the provider sweep (G-COM-002-8, third piece; 2026-12-02)

## P7-1. Check before building (Part 6 stacked under this)

A payout webhook that arrives before its release call is recorded is kept `HELD`. Pass A of `ReconcileProviderFacts` restores a held fact and, once it joins a recorded call, locks the payment intent under that operation id. A payout fact names a release intent, which is another table, so the sweep found nothing and wrote `AWAITING_PERSON` (`NO_INTENT`); the payout stayed `RELEASE_PENDING` until the record-only sweep opened an unknown-outcome item.

## P7-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P7-D1 | **Where** | In pass A's decision, under the fact's lock: when no payment intent holds the operation id and the fact is about a payout, the release intent is locked (`lockPayoutRelease`) and the fact goes through `applyPayoutFact`, the same function the webhook recorder uses (Part 5), source the recorded event, actor `commerce.reconcile-provider-facts` | A second sweep; a copy of the rules |
| P7-D2 | **Settlement first, unchanged** | The sweep's existing step settles the call record from the recorded fact before Commerce decides (PC-7), for payout facts as for payment facts | |
| P7-D3 | **Without the payout runtime** | The sweep takes the payout runtime as an optional third argument (the composition passes it). Without it a payout fact goes to a person as before (`NO_INTENT`) | A hard dependency of the payment sweep on payouts |

## P7-3. Acceptance mapped to tests

Commerce `payouts.integration.test.ts`, "Part 7": the created report ahead of its call (held at receipt; after the call answers `PENDING` the sweep applies it: `RELEASED`, the reference written, one move and one audit row under the sweep's actor, no item; a second run changes nothing and nothing is sent again); a paid report held ahead of the release (one `PROVIDER_FACT_REFUSED` item, the intent handed over, nothing moves). The test delivery helper now writes the platform receipt, as the route does.

## P7-4. Still open (the rest of G-COM-002-8)

- No person's `READ` or `CONFIRM` for a payout item (a bound `getPayoutStatus` read; a staff confirmation of a fact that needs one).
- `EvaluatePayouts` (P3-D12). FIX-COM-002 stays IN PROGRESS.

---

# Part 8: a person reads or confirms a release call (`ReconcilePayout`; G-COM-002-8, last piece; 2026-12-02)

## P8-1. Check before building (Part 7 stacked under this)

- A release whose call ended unknown, or whose lost answer a webhook or a read settled, opens one item and stays open (Parts 3, 5 and 6). `ResolveReconciliationItem` refuses an item whose release is still open (`INTENT_OPEN`), and nothing else could settle it: the payout stayed `RELEASE_PENDING` for good.
- `ReconcilePayment` (FIX-COM-002 D-6) is the pattern: `READ` after the commit, `CONFIRM` by a staff member through the FIX-COM-003 rules. `confirmPayoutRelease` and `failPayoutRelease` already take a confirmer.
- `resolvePaymentCall` (platform payments) reads any money call bound to its operation, a payout through `getPayoutStatus`. It settles only a call whose outcome is unknown or whose lease lapsed; a call the provider answered `PENDING` is not open to it.

## P8-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P8-D1 | **Command and route** | `ReconcilePayout`: `POST /api/v1/manage/payouts/{payoutId}/reconcile`, body `expected_version` (the payout's), `operation_id`, `action` (`READ` or `CONFIRM`), `reason`. Permission `payment.reconcile`, staff, a power action (two factors, a sign-in within 15 minutes), as `reconcilePayment`. Never the payer of the payment, never a member of the payee company, for both actions | A second permission; folding payouts into the payment route (its path and version are the payment's) |
| P8-D2 | **`READ` sends nothing** | Audited in the request; after the commit `advancePayoutRelease` runs with `read`: Fixora's call record is read as the sweep reads it. Never claimed: one `PROVIDER_CALL_NOT_SENT` item, the intent open. Unknown: the provider's record is read bound to that call, with the payee's account as its scope; what it settles goes through the advance's rule, so a read-settled fact keeps its item for `CONFIRM` and nothing moves. A read the provider cannot answer settles nothing. It writes under the person who asked | A `READ` that re-sends `createPayout` (a payout is released by `ReleasePayout` only, OD-W6-07 A) |
| P8-D3 | **`CONFIRM`** | Under the release intent's lock: the call record must hold a confirmed or declined fact that needs a person. The source is Commerce's record of the webhook for this payout's payment, or the reconciliation item for a read. `confirmPayoutRelease` or `failPayoutRelease` runs with the person as confirmer: `RELEASED` or `FAILED`, the intent `APPLIED`, the item resolved by that person, the move handed over under that person. A fact the rules refuse moves nothing and hands the intent over (`result: RECONCILIATION`) | Setting a state by hand |
| P8-D4 | **Refusals** | `COMMERCE_PROVIDER_NOT_CONFIGURED` with no provider composed; `COMMERCE_PAYOUT_NOT_FOUND`; `COMMERCE_INTENT_NOT_FOUND` when the operation is not this payout's release; `COMMERCE_RECONCILIATION_NOT_APPLICABLE` with `RESOLVED`, `OPEN` (still unknown), `NOTHING_TO_CONFIRM`, `NOT_CONFIRMABLE`, `EVENT_NOT_RECORDED` | |
| P8-D5 | **Audit** | `payout.reconcile.read` and `payout.reconcile.confirm`, each with the reason and the operation id; the confirmation adds the item, the confirmer, the result and the provider event when a webhook is the source. No amount or provider reference | |
| P8-D6 | **A replayed key** | A replayed `READ` reads again under the same person and sends nothing; a replayed `CONFIRM` runs nothing | |

## P8-3. Acceptance mapped to tests

- Commerce `payouts.integration.test.ts`, "Part 8": `READ` then `CONFIRM` (`RELEASED` under the person, the item resolved by that person, both audit rows, nothing sent again, a second `CONFIRM` refused); a declined read then `CONFIRM` (`FAILED`); a read that settles nothing or that the provider cannot answer (`CONFIRM` refused `OPEN`, nothing moves); a `READ` of a release never sent (one item, no provider call); refusals (another payout's operation, a stale version, an unknown action, a payee member, a pending call).
- API `routes/commerce.test.ts`: `READ` answers 202 and reads after the commit under the person, `CONFIRM` answers 200 with no step, a replay reads again; the route takes no amount. `commerce-matrix.integration.test.ts`: the eighteenth row (staff with two factors and a recent sign-in only). Pins: `routes.txt`, `staff-routes.txt`, `power-actions.txt`. OpenAPI: `reconcilePayout`, `ReconcilePayoutRequest`, `result` on `PayoutCommandResponse`; 390 operations.

## P8-4. Still open

- **A release the provider answered `PENDING` and never reported on** (register G-COM-002-10): `READ` cannot settle it, because the platform's bound read settles only an unknown call (ADR-0019 PC-5). The sweep hands it to a person after 10 minutes and a late webhook is still applied. Reading a pending call by its reference needs an ADR-0019 amendment. **Built 2026-12-24: Part 13.**
- `EvaluatePayouts` (P3-D12). FIX-COM-002 stays IN PROGRESS.

---

# Part 9: the `EvaluatePayouts` job (P3-D12; 2026-12-02)

## P9-1. Check before building (facts read on `origin/main` after Part 8, #662)

- Part 4 creates each payout `NOT_ELIGIBLE` and nothing evaluated it but a person, one payout at a time (`EvaluatePayoutEligibility`, P3-D5). FIX-COM-004 lists the job `EvaluatePayouts` (its primary flow 4); P3-D12 deferred it to "with payout creation".
- The evaluation needs the release rule (the declared policy `commerce.payout-release`, read from Trust & Risk) and the payee's block state (Trust & Risk). `fixora-worker` composed neither for Commerce: both adapters lived in `apps/api` only.
- OD-W6-07 option A: a person releases each payout. `requestPayoutRelease` refuses a non-person actor, and `sources.test.ts` holds that no job reaches it.

## P9-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P9-D1 | **Where it runs** | Inside the `commerce.reconcile-payments` job of `fixora-worker`, after the payment and payout sweeps of the same run, under that job's actor (`commerce.reconcile-payments`). A run the earlier sweeps report interrupted does not start it. Its counts join the run summary with the prefix `evaluation_` | A new queue job and trigger (a second schedule for the same cadence); the `reconcile-provider-facts` job (it reads the provider; this job reads Fixora's records only) |
| P9-D2 | **What one evaluation does** | One transaction per payout: load it (moved meanwhile: counted `evaluation_already_evaluated`), read the inputs of P3-D3, evaluate. **Eligible:** `markPayoutEligible` then `placePayoutHold`, saved on the version read, `PAYOUT_ELIGIBLE` and `PAYOUT_HELD` handed to the outbox, one audit row `payout.eligibility.evaluate` with the rule's name and version, under the job's actor. **Not eligible:** nothing moves and nothing is written; the reasons are counted (`evaluation_reason_<reason>`) | An audit row for each not-eligible pass (one row per payout per run, for nothing that changed; the person's command still audits its own evaluation) |
| P9-D3 | **The rule is asked last** | The other inputs are evaluated first with no rule; only a payout they all hold for asks Trust & Risk for the rule version. No active version: `RELEASE_RULE_UNCONFIGURED`, nothing moves. **2026-12-25 (G-COM-004-11):** the rule is first read without a decision record; a recorded decision is asked only for a payout about to be held | Asking the policy for every payout on every run |
| P9-D4 | **It never releases** | The job ends at `HOLD`. It imports no release path; the source scan of P3-D8 still holds one caller of `requestPayoutRelease` | A `ReleaseEligiblePayouts` job (OD-W6-07 A) |
| P9-D5 | **Batches** | `listPayoutsAwaitingEvaluation`: payouts in the machine's initial state by id, 100 a run, after the id the last run stopped at. The position is kept in memory only: a restart or another replica starts from the first again, which repeats an evaluation and changes nothing. A batch shorter than the limit ends the walk; the next run starts from the first | A stored cursor (a table for a position that is safe to lose) |
| P9-D6 | **Failures** | A write conflict is counted (`evaluation_conflict`) and the payout is looked at on a later run. Any other error is counted `evaluation_failed`, logged by code with no id, and fails the run after the batch finishes; one payout's failure does not stop the others. An unreadable block state is such a failure: the payout stays `NOT_ELIGIBLE` | Stopping the batch at the first error |
| P9-D7 | **Worker composition** | `fixora-worker` builds Commerce's policy and risk-hold ports from the Trust & Risk facade on its decision pool, with the declared policies it already holds. Without them (a test composing no evaluation) the ports fail closed as before | Importing the API's composition modules into the worker |

## P9-3. Acceptance mapped to tests

- Commerce `payouts.integration.test.ts`, "Part 9": an eligible payout is held under the job's actor with both events and the audit row; a payout whose inputs do not hold stays put and the reasons are counted; no rule version; an unreadable risk hold is a counted failure and the payout stays; batches walk by id, start again after the end, and stop before a run when asked.
- Worker `commerce-worker.integration.test.ts`: the job's summary carries `evaluation_examined`; with the Trust & Risk reads composed a created payout is held by a job run; an interrupted run. **Corrected 2026-12-24 (G-COM-004-11):** the first two were run, the held payout was not: that test had no payout, so it did not show that Trust & Risk refused the job's actor. `commerce-events.integration.test.ts`, "G-COM-004-11", now runs the job over a real payout with the real Trust & Risk.
- `transaction-required.test.ts`: 64 repository methods. `sources.test.ts`: no state literal in the repository (the query binds the machine's initial state).

## P9-4. Still open

- G-COM-002-10 (a pending release never reported on), G-COM-002-7 (payee onboarding), F-6 and OD-COM-003-03 (`FAILED` has no exit, so no `RetryFailedPayout`). FIX-COM-002 stays IN PROGRESS.

---

# Part 10: a staff member retries a failed payout (`RetryFailedPayout`; owner decision 2026-12-02)

## P10-1. Check before building (facts read on `origin/main` after Part 9, #681)

- The owner decided on 2026-12-02 (decision card, 16:19 UTC; `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 1): a staff member retries a failed payout, with a reason; two factors and a recent sign-in; audited; nothing retries by itself.
- `FAILED` had no exit, and a payout reached it only when the release call itself was declined. With the chosen provider that is the rare case: `createPayout` answers `PENDING` (ADR-0021 SC-7), `payout.created` moves the payout to `RELEASED`, and a bank's refusal arrives later as `payout.failed`, a `PAYOUT_PAID` fact with outcome `DECLINED`. Part 5 handed that to a person and left the payout `RELEASED` (or `RELEASE_PENDING` when it arrived first). So the payouts that fail in practice could not reach the state the decision retries from.
- A payout held one release request for good (`payout_release_intents_payout_key`, migration 0117) and its provider reference was written once (`payouts_guard`, migration 0055). A retry is another payout object at the provider, with its own reference.

## P10-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P10-D1 | **The arrows** | Two arrows by dated amendment to the Commerce specification: `FAILED -> RELEASE_PENDING` (`retryPayoutRelease`, entry point `RetryFailedPayout`) and `RELEASED -> FAILED` (`failReleasedPayout`, entry point `RecordPayoutStatus`). `FAILED` is no longer terminal. A payout reported failed before its release was applied takes the existing `RELEASE_PENDING -> FAILED` | Retrying from `RELEASED` or `RELEASE_PENDING` directly (the payout would be asked for again while the record says it may still pay); a new payout row per attempt (a payout is the one amount owed for one capture) |
| P10-D2 | **Why `RELEASED -> FAILED` belongs to this decision** | It is the engineering consequence that makes the decision usable: without it the provider's own failure report never produces a `FAILED` payout. It moves no money and sends nothing; it records a verified provider fact, as `confirmPayoutPaid` does, and publishes `PAYOUT_FAILED`. Reported to the owner with this part | Leaving the report with a person only (the retry would have nothing to run on) |
| P10-D3 | **`PAID` stays terminal** | A failure reported after the payout was `PAID` moves nothing and opens one `PROVIDER_DECLINED` item. What follows is not decided (register, OD-COM-003-03) | `PAID -> FAILED` (a paid-then-returned payout is a recovery question, FD-11 F-6) |
| P10-D4 | **The command** | `RetryFailedPayout`: `POST /api/v1/manage/payouts/{payoutId}/retry`, body `expected_version` and `reason`, permission `payout.release` (a retry is a release asked again), staff, a power action. It is the release's own ask with another from-state: provider composed, never a member of the payee company, the rule and the facts read again (`COMMERCE_PAYOUT_NOT_ELIGIBLE`), a person only. A new release request with a new operation id is recorded in the request transaction; the provider is asked after the commit by the same advance; a replayed key never re-sends. Audit `payout.release.retry` with the reason, the new operation id, the one it retries and the rule version | A new permission; reusing the failed request's operation id (the provider would answer with the failed payout, ADR-0019 PC-1) |
| P10-D5 | **A replaced attempt** | Its request stays resolved, with its own call record. A report joined to it moves nothing: a repeated release decline is `ALREADY_APPLIED`; anything else opens one `PROVIDER_ANSWER_CONFLICT` item. The attempts of a payout are ordered by `asked_at`, then the row's creation time | Letting the rules compare the old report with the payout (the payout now belongs to the later attempt) |
| P10-D6 | **The provider reference** | The retry clears the payout's provider reference, so the new attempt's answer records its own; the failed attempt's reference stays on its provider call record. The database allows a recorded reference to change in this one move only (`FAILED -> RELEASE_PENDING`, to `NULL`) | Keeping the failed reference (every report of the new payout would be refused as about another payout object) |
| P10-D7 | **Migration 0144** | "One release request per payout" becomes "one open release request per payout" (a partial unique index); an index for a payout's attempts in order; `commerce.payouts_guard()` replaced with the exception of P10-D6. No column, no table | |

## P10-3. Acceptance mapped to tests

- Machines (`machines.test.ts`, `plan-table.test.ts`): the table equals section 5 plus the two amendment arrows; every (state, operation) pair runs through the real operation; `RetryFailedPayout` is a command the amendment adds; the FIX-COM-003 plan table holds both rows.
- Commerce `payouts.integration.test.ts`, "Part 10": a released payout reported failed is `FAILED` and announced, a repeat changes nothing; a failure after `PAID` reaches a person; a payout reported failed before its release was applied; the retry (new operation id, reference cleared, audited, nothing sent in the request, the provider asked once more after the commit, then `RELEASED` and `PAID` under the new reference); reports about the replaced attempt; an open claim refuses the retry; refusals (not failed, a payee member, a system actor, no reason, a stale version); two staff at once; the database clears a reference only on the retry move; one open request per payout.
- `sources.test.ts`: only `payout-commands.ts` names `retryPayoutRelease`, with a person; nothing else names the retry command.
- API `routes/commerce.test.ts`: the route answers 202, asks after the commit, a replay never re-sends, no amount in the body, permission `payout.release` with a recent sign-in. `commerce-matrix.integration.test.ts`: the nineteenth row. Pins `routes.txt`, `staff-routes.txt`, `power-actions.txt`. OpenAPI `retryFailedPayout`; 403 operations.

## P10-4. Still open

- A payout the provider reports failed after `PAID` (P10-D3); a release the provider did not take, which stays `RELEASE_PENDING` with a person's item and is not `FAILED`; G-COM-002-10; G-COM-002-7. FIX-COM-002 stays IN PROGRESS.


---

# Part 11: a staff member starts a contractor company's provider onboarding (`StartPayeeOnboarding`; owner decision 2026-12-02)

## P11-1. Check before building (facts read on `origin/main` after Part 9, with Part 10 on its branch)

- The owner decided on 2026-12-02 (decision card, 16:19 UTC; `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 3: G-COM-002-7, OD-W6-21 option A confirmed): a staff member starts the provider's hosted onboarding for each contractor company. No contractor screen exists yet; one is needed before real payouts.
- `commerce.payee_provider_references` (migration 0117) holds a payee's provider account, and the payee is active exactly when its reference is recorded. Only tests wrote it (G-COM-002-7). A payment's card entry (`PreparePaymentEntry`) and every payout read it, so no company could take a card or a payout.
- The payments port already carries `onboardPayee` (`{ operationId, payeeOrganizationId }`, answering the payee reference and the provider's hosted address with its validity), a mutating operation that runs through the provider-call record (ADR-0019 PC-1 to PC-4). The Stripe adapter withholds it until the connected-account configuration is decided (`DEPLOYED_PAYEE_ONBOARDING = null`, `platform/payments-stripe/src/compose.ts`), so this part runs end to end against the scripted provider only.
- Marketplace Supply's facade answers `contractorExists(contractorId)`; the payee organization is the contractor company (FD-11).

## P11-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P11-D1 | **The command** | `StartPayeeOnboarding`, a section 7 command by dated amendment. A staff member names a contractor company and gives a reason. The company's account at the provider is created once, its reference recorded as the payee reference, and the hosted onboarding address answered to the staff member, who passes it to the company | A contractor's own screen (not decided; the owner's statement names it as later work); recording a reference a person typed (a typed reference is unverified) |
| P11-D2 | **The company exists** | Read through a new port, `PayeeCompanyPort.contractorExists`, composed in `fixora-api` over Supply's facade on the decision pool. Not composed, or a failure: `COMMERCE_PORT_UNAVAILABLE`. Not a contractor company: `COMMERCE_PAYEE_NOT_FOUND` (404) | Trusting the path id (an account at the provider for an id that is no company) |
| P11-D3 | **The ask** | New table `commerce.payee_onboarding_intents` (migration 0146): the operation id the provider receives, the company, the provider, who asked and when, and a resolution written once (`RECORDED`, `NOT_APPLIED`). At most one open ask per company and provider. Recorded and committed before the call (PC-4). No reference and no address is kept in it | Reusing `provider_call_intents` (a payment's table, keyed by payment); no ask (a crash between the call and the record would leave an account nobody knows of) |
| P11-D4 | **Transactions and the call** | As `PreparePaymentEntry`: the command takes no caller transaction, opens short ones of its own (each writes `commerce` and the `platform` audit only), and calls `callPaymentProvider` with none open. An unavailable provider leaves the ask open and the next request claims the same operation id again (PC-3); a refusal closes the ask and a later request asks anew; an unclear outcome, or a conflicting answer, holds the company for a person and nothing is sent again (PC-5, PC-9) | A request transaction with an after-commit step (the answer carries the hosted address, which is never stored, so it must be answered by the request that made the call) |
| P11-D5 | **Route and permission** | `POST /api/v1/manage/payees/{organizationId}/onboarding`, body `reason`, answer 201. No `Idempotency-Key` and no stored replay: the command is safe to repeat on its own terms and the address must not be stored. A new staff permission `payee.onboard`, held by `platform_admin` (migration 0147, a Customer & Identity migration, ADR-0012 R11). A power action: two factors and a sign-in within 15 minutes | Reusing `payout.release` (creating a company's provider account is another act than sending a payout) |
| P11-D6 | **Refusals** | `COMMERCE_PAYEE_NOT_FOUND` (404), `COMMERCE_PAYEE_ALREADY_ONBOARDED` (409, the reference is recorded), `COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE` (503, retryable: the provider did not take the call, or another request is in flight), `COMMERCE_PAYEE_ONBOARDING_HELD` (409: an earlier request is unclear), `COMMERCE_PROVIDER_NOT_CONFIGURED`. Every refusal other than the provider's comes before any write or call | |
| P11-D7 | **The address** | Answered once, by the request whose call the provider answered. Never stored, logged or audited (PC-8). A request answered from the call record (an earlier request created the account and stopped before recording it) records the reference and answers `onboarding: null` | Storing the address for a later read (a short-lived capability to enter a company's bank and identity details) |
| P11-D8 | **Audit and retention** | Audit rows on resource type `payee`: `payee.onboarding.ask` (with the reason), `payee.onboarding.record`, `payee.onboarding.close`; the company, the provider label, the operation id and the resolution only. One deferred retention class, `commerce-payee-onboarding-intent` (`CONFIDENTIAL`), blocked by OD-W6-14 as every commerce record; the schema refuses delete and truncate | |

## P11-3. Acceptance mapped to tests

- Commerce `payee-onboarding.integration.test.ts` (real PostgreSQL, scripted provider), nine tests: the first request creates the account once, records the reference, answers the address only, calls outside any transaction and audits without reference or address; a company with its account is refused before any write; two first requests at once create one account; provider unavailable (ask open, same operation id next time); unknown outcome (held, nothing sent again); rejected (ask closed, a new id next time); an answered call never recorded (recorded from the call record, no second send, no address); a provider that answers no address; every refusal before any write or call (unknown company, bad reason, bad id, Supply down or not composed, no provider, a system actor).
- `sources.test.ts`: `payee-onboarding.ts` is a provider caller, never inside a transaction, and sends exactly `onboardPayee`. `commerce-application-errors.test.ts`: sixteen codes. `retention.test.ts`, `schema.integration.test.ts`, `erasure-held-report.test.ts`: the twenty-sixth table, its class and its marked columns.
- API `routes/commerce.test.ts`: no request transaction, no idempotency record, `payee.onboard` with two factors and a recent sign-in, a closed body, the published answer holds no reference or key. `commerce-matrix.integration.test.ts`: the twentieth row. `authorization-matrix.integration.test.ts`: `payee.onboard` is `platform_admin` only. Pins `routes.txt`, `staff-routes.txt`, `power-actions.txt`, and the identity pins. OpenAPI `startPayeeOnboarding`; 404 operations.

## P11-4. Still open

- **Stripe is not switched on for onboarding.** The adapter withholds `onboardPayee` until the connected-account configuration is decided (asked of the owner on 2026-12-02). Until then the route answers `COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE` in a Stripe deployment.
- **A new hosted address for a company that already has its account** (the first one lapsed, or the company did not finish): the port had no operation for it. Built 2026-12-25 for test money: G-COM-002-11 (a).
- **An unclear onboarding call has no staff close** (the company stays held): register G-COM-002-11, as G-COM-002-9 for the payer's customer reference.
- **The payee's status at the provider is not read at evaluation** (`getPayeeStatus`; the second half of G-COM-002-7's remedy): a company that has its account and has not finished onboarding counts as active until the provider declines. **Built 2026-12-29** (P3-D4 replaced: only the provider's own recent answer `ACTIVE` counts; ADR-0021, amendment of that date).
- No contractor screen (the owner's statement 3). FIX-COM-002 stays IN PROGRESS.

---

# Part 12: disputes recorded from the provider's reports and handled by staff (owner decision 2026-12-02, OD-W6-13)

## P12-1. Check before building (facts read on the Part 11 branch)

- The owner decided on 2026-12-02 (decision card, 16:19 UTC; `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 2): staff handle each dispute and no evidence is sent automatically. The record's consequence line says "`ResolveDispute` is built as a staff command that records the provider's outcome".
- The rules `openDispute` and `resolveDispute` (FIX-COM-003 D-10) accept only a confirmed `DISPUTE` fact minted by the payments package (invariant 6). A staff command holds no such fact, and `restoreRecordedWebhookFact` may have one production caller, the provider sweep (ADR-0019 PC-7 amendment, condition 4). So a staff command cannot run either rule without an ADR-0019 amendment or a FIX-COM-003 rule change.
- The webhook recorder kept every dispute fact with no payment (G-COM-004-7). Since FIX-COM-006 P2-D3 the live fact carries the dispute's stage and the disputed charge's reference; the kept fact row stores neither.
- The Stripe verifier named the disputed charge by `charge` (`ch_`) first, while Commerce records a capture under the PaymentIntent's reference (`pi_`): no dispute would have found its payment.
- `DISPUTE_OPENED` and `DISPUTE_RESOLVED` were `pending` in the registry and the outbox sink refused `Payment:openDispute`. `commerce.disputes` had no outcome.

## P12-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P12-D1 | **Who records the outcome** | The provider's verified report records it, in the webhook receipt's transaction with the live fact. A staff member handles each case at the provider and closes its reconciliation item with `ResolveReconciliationItem` and a reason. This differs from the wording of the owner record ("a staff command that records the provider's outcome"); a dated note is added to the record and the difference is told to the owner | A staff command that types the outcome (it has no provider fact; it needs an ADR-0019 PC-7 amendment for a second restore caller, or a rule change in FIX-COM-003) |
| P12-D2 | **Finding the payment** | `findPaymentOfCapture(provider, disputedReference)` (renamed `lockPaymentOfCapture` on 2026-12-24, it now locks the payment, G-COM-005-3): the payment whose capture holds the disputed charge's reference. The provider event row names that payment. No capture holds it, or the report names no charge: the fact stays `KEPT`, as before | Matching by amount or time |
| P12-D3 | **Opening** | The first report of a dispute, whatever its stage, runs `openDispute`: the `CAPTURED` payment is `DISPUTED`, the dispute is recorded, `DISPUTE_OPENED` is published, and one `DISPUTE_OPENED` reconciliation item naming the event is opened for a staff member | Opening only on the provider's "created" report (reports arrive in any order) |
| P12-D4 | **Closing** | A closing report runs `resolveDispute` and records the outcome on the dispute: `WON`, `LOST` or `OTHER` (migration 0148, one nullable column, written once with the resolution). `DISPUTE_RESOLVED` is published and one `DISPUTE_CLOSED` item is opened. The payment stays `DISPUTED` (no arrow leaves it, OD-COM-003-03). A closing report that arrives first opens and resolves in one receipt | Moving the payment on an outcome (not decided: OD-COM-003-03, FD-11 F-6) |
| P12-D5 | **Everything else** | Another report about a recorded dispute is kept with the payment. What the rules refuse (the payment is not `CAPTURED`, the amount exceeds the capture, a second dispute, no amount, another outcome for a resolved dispute) opens one `PROVIDER_FACT_REFUSED` item and moves nothing. The same closing again is already applied | |
| P12-D6 | **Events** | `DISPUTE_OPENED` and `DISPUTE_RESOLVED`, version 1, registered: payment, work order, dispute id, amount, the payment state, and the outcome on the resolution. No provider reference. Actor: the webhook recorder | |
| P12-D7 | **What staff see** | The staff payment read lists the payment's disputes (id, amount, status, outcome, times; never the provider's reference) beside its reconciliation items | A new dispute screen (Operations work, FIX-OPSW rows) |
| P12-D8 | **No evidence** | No call to the provider exists for a dispute (ADR-0021 SC-11). Audit rows `payment.dispute.open` and `payment.dispute.resolve` under the webhook recorder | |
| P12-D9 | **The disputed charge in the Stripe verifier** | The PaymentIntent's reference first, the charge's as the fallback | |
| P12-D10 | **The webhook endpoint's API version** | The verifier accepts `2026-11-18.endive` (`STRIPE_WEBHOOK_API_VERSION`): Stripe's endpoint form offers the account's current version and not `2026-10-28.endive` (owner, 2026-12-02). Requests stay on the pinned SDK's `2026-10-28.endive`. Every Endive version after the first is additive only (Stripe's changelog, read 2026-12-02) | Moving the SDK (the registry install was not possible in the build session; a later change may align both) |

## P12-3. Acceptance mapped to tests

- Commerce `dispute-facts.integration.test.ts` (real PostgreSQL, scripted provider), seven tests: the first report opens the dispute, publishes `DISPUTE_OPENED`, opens one item naming the event and audits; later reports that close nothing are kept; each closing stage records its outcome, publishes `DISPUTE_RESOLVED`, opens the closing item, and a staff member closes both items with a reason; the same closing again changes nothing; a closing that arrives first; every refusal reaches a person and moves nothing; a dispute with no capture stays kept.
- `outbox-sink.test.ts`: both events from the dispute as recorded. `public.contract.test.ts`: fifteen published events. `schema.integration.test.ts`: the `outcome` column. `transaction-required.test.ts`: sixty-five methods.
- Stripe `verifier.test.ts`: the disputed reference is the PaymentIntent's, the charge's when no PaymentIntent is named; events of the endpoint's version are accepted and others refused.
- OpenAPI `StaffPaymentResponse.disputes`; the reconciliation event schema lists the two new kinds.

## P12-4. Still open

- **A dispute whose payment cannot be found reaches a person only as a kept record** (G-COM-004-9 covers it).
- **Who carries a chargeback loss** (FD-11 F-6) and **every exit from `DISPUTED`** (OD-COM-003-03) are not decided. A payout of a disputed payment is not held or reversed by this part.
- **Counsel's answer on evidence** (OD-W6-13) can widen this.
- If the owner wants a staff member to type the outcome, that is an ADR-0019 PC-7 amendment or a FIX-COM-003 rule change.

---

# Part 13: a payout the provider never reported on (G-COM-002-10; ADR-0019 PC-5, amendment 2026-12-24)

Tier HIGH. The rule is the approved amendment text, with the correction of 2026-12-24 to condition 1 (review M1); nothing here adds to it. The decision record is `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, statement 1.

## P13-1. Check before building

Each gap was first shown by a failing test on the old code (15 failed):

- A release answered `PENDING` and never reported on is handed to a person after 10 minutes, and that person could do nothing: `READ` settles only an unknown call.
- A payout `RELEASED` and never reported paid was handed to nobody.
- A `payout.paid` report ahead of `payout.created` handed the release over for good; the later `created` report then applied nothing and the payout stayed `RELEASE_PENDING`.

## P13-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P13-D1 | **Where the answer is kept** | `platform.payment_payout_reads` (migration 0150), one append-only row per read: the call, the finding (`PAID`, `FAILED`, `NOTHING`) and its times. The call's own row is not changed by the read, so a later webhook needs no person because of it (condition 6) | Settling the call row by `READ` (`needsConfirmationFor` would then treat every later webhook as a lost answer) |
| P13-D2 | **What counts** | `readSilentPayout`: paid, or failed or canceled, with exactly the recorded reference and the asked amount. Everything else, a failed read included, is kept as `NOTHING` and replaces an earlier finding. A differing amount is an answer that counts for nothing, never a server error | Keeping an earlier finding when a newer read is unclear |
| P13-D3 | **Which read is the latest** | The one that started last, on the database's clock, so a slow old read never replaces a newer one | The one written last |
| P13-D4 | **Who may ask, and when** | `ReconcilePayout` `READ`, unchanged in who, reason, two factors, recent sign-in and route. `mayAskAboutPayout` checks condition 1: the latest attempt, and either the release open and handed to a person with its call `PENDING`, or the payout `RELEASED` with its call `PENDING` or `SUCCEEDED` (both hold the provider's reference). No job calls it | A new route |
| P13-D5 | **`CONFIRM`** | Applies the latest read's finding under the release's lock and the version the person saw. Paid: released if it was not, then paid, two moves in one transaction, each published. Failed: failed, and the payout can be retried as before. The item is closed by that person. It names the read by its id (`provider_read_id`), so nobody confirms an answer they did not see (review M3). Refused: `NOTHING_TO_CONFIRM`, `READ_REPLACED`, `REPORT_DISAGREES`, `RESOLVED`. The item is the release's own when that is open, whatever its kind, so there is never a second one beside it (review L1) | Letting the person name the result |
| P13-D6 | **A report that disagrees** | Before the confirmation, it moves nothing, opens one `PROVIDER_ANSWER_CONFLICT` item and blocks `CONFIRM`. The release stays as it is, so a person may read again; a newer read that agrees with the report can be confirmed. A report held or kept elsewhere under the same reference blocks too. **A paid report that arrives while a failure was reported and not applied moves nothing either**, whatever a read found (review H1): it may be older news, and `PAID` is final. The other order is the ordinary one | Resolving the release (nobody could read again) |
| P13-D7 | **A paid report first** | On the open release it is applied as released, then paid. No person is needed: it is the ordinary webhook flow | Handing it over |
| P13-D8 | **A released payout nobody reports on** | `ReconcilePayments` opens one `PROVIDER_OUTCOME_UNKNOWN` item, once, when a payout has been `RELEASED` for 7 days with no paid or failed report. It asks the provider nothing. **7 days is an engineering setting**, not an owner value: longer than a bank transfer over a weekend and than the provider's own days of webhook retries | Listing every released payout |
| P13-D9 | **What staff see** | `provider_read` (`id`, `found`, `read_at`) on each release request of the staff payout read; `null` when nobody asked. Never a reference | |

## P13-3. Acceptance mapped to tests

- Commerce `payouts.integration.test.ts`, "G-COM-002-10": both cases asked and confirmed, paid and failed; answers that count for nothing; the latest answer replacing the earlier; a webhook before, during and after the read, agreeing and disagreeing; refusals; the sweep handing a silent released payout to a person once. "Part 5": a paid report before the created one. `payouts.integration.test.ts`, "Part 7": the same report held ahead of its call.
- Payments package `calls.integration.test.ts`, "G-COM-002-10": findings, answers that count for nothing, order by start, only an accepted payout call, append only.
- `provider-path.test.ts`: `releasePaidPayout` obeys the amount rules and asks reconciliation when refused.
- OpenAPI `PayoutReleaseRequestStatus.provider_read` and the optional `ReconcilePayoutRequest.provider_read_id` (a published request may not gain a required property; the command requires it where it applies).
- Review findings: the tests whose titles start "review H1", "review M1", "review M3" and "review L1". The second review added "only the latest attempt can be asked about" and "a read named on an ordinary confirmation is refused"; each check was broken by hand and caught.

**Broken by hand, each caught and restored.** Thirteen: the disagreement check on an open release, and on a released payout; the kept report at `CONFIRM`; asking before a release is handed over; asking about a released payout; the paid-first move; the version check after the lock; the sweep telling a person once, and its margin; the amount and the reference compared; the latest read by its start; an unclear read kept. The version check, the once-only sweep and the reference comparison were not caught at first; each now has a test. **After the review, five more:** the waiting failure ignored; only `PENDING` calls asked about; a replaced read confirmed; no read named; the release's own item ignored.

## P13-4. Limits

- Corrected after the review (M1): the first text listed a release settled by a read as not covered. It is covered; see the correction to ADR-0019 PC-5, condition 1.
- A payout returned by the bank after it was recorded as paid cannot be retried and goes to a person (OD-COM-003-03), as the part-owner was told.
- If a report keeps disagreeing with every read, nothing can be confirmed and a person reconciles the two at the provider (PC-9). No command ends that case, and once staff close the items nothing raises it again: G-COM-002-12, blocks live keys.
- FIX-COM-002 stays IN PROGRESS.

---

# Part 14: a payout answer that arrives late, and a write conflict that lasts (2026-12-24)

Tier HIGH (money). Closes the evidence gaps of two hand-off lines of the requirement: "A `VERSION_CONFLICT` or `COMMERCE_WRITE_CONFLICT` on a provider path" and "A confirmation refused after an applied decline". Test money only. No migration, no new permission, no published contract field.

## P14-1. Check before building (read on `main` at 0d91290a9)

- **The payment side is complete.** `answerOnResolvedIntent` compares a call's own answer with what a webhook applied meanwhile and opens one `PROVIDER_ANSWER_CONFLICT` item.
- **The payout side was silent.** `applyPayoutOutcome` returned `RESOLVED` for a resolved release and told nobody, whatever the answer said.
- **A second payout was possible.** A failure report arrives while the release call is still on its way: the payout is `FAILED`. The provider's own answer then says the payout was made. `RetryFailedPayout` checks the state, the rule, the facts and that no earlier request is open; none of these knows about the contradiction. So staff could retry and the provider would be asked for a second payout. The same held when the contradicting success came as a webhook: an item was opened, but it did not stop a retry. **The rules did not guarantee it, so a guard is needed.**
- **`APPLY_CONFLICT` had no test**, on either side. The code re-reads and re-runs the rule once, then opens an item and leaves the request open.
- **A `PENDING` answer was called a conflict.** `createPayout` answers `PENDING` (ADR-0021 SC-7). When the provider's report settled the call record first, the payments package compared "pending" with "succeeded" and reported a conflict. The payout side never showed it, because it was silent. Speaking up without correcting this would open a false item in the ordinary flow.

## P14-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P14-D1 | **An answer on a resolved release** | Compared under the release's lock, as the payment side does. One `PROVIDER_ANSWER_CONFLICT` item when the payments package reports a conflict (whatever the resolution), or, for an applied release, when the provider says it did not take the call, or when its own final answer does not agree with the payout. The payout's state is never changed and nothing is sent. An agreeing answer and an unknown one stay quiet; `PENDING` follows P14-D6. An open item of that kind for the same call is not doubled | Applying the later fact (PC-9: nothing picks one of the two) |
| P14-D2 | **What "agrees" means** | The latest attempt: the payout rules are asked and only "already applied" agrees. An attempt a retry replaced: it ended in failure, so only a decline agrees; the payout now belongs to the later attempt | Comparing a replaced attempt with the payout |
| P14-D3 | **The guard, smallest form** | While any request of the payout has an open `PROVIDER_ANSWER_CONFLICT` item, `RetryFailedPayout` is refused (`COMMERCE_PRECONDITION_NOT_MET`, `EARLIER_ANSWER_IN_CONFLICT`). It is read again before a send, and once more inside the claim, because the item can open after the retry committed. Before the send it comes ahead of an unanswered eligibility read (`UNKNOWN`), which would leave the request waiting. When it is found: nothing is sent and the new request is closed with a `PROVIDER_CALL_NOT_SENT` item, as for any other fact that changed after the release. A person who has checked closes the conflict item, and may then retry | An eligibility reason (a published list, and it would describe the job, not the request); leaving the new request open (closing the conflict item because the first payout DID pay would then let a repeated key send the second) |
| P14-D4 | **A pending answer in the payments package** | "Pending" is not a result, so it does not disagree with a settled one; another reference, or another amount when both carry one, still does (ADR-0019 PC-9, clarification 2026-12-24). This is how `contradictsRecordedAnswer` already reads a pending record, and how an unknown answer is already read | Leaving it (a false item, and a blocked retry, in the ordinary flow) |
| P14-D5 | **`APPLY_CONFLICT`** | No code change. One test each for a payment and a payout, with a real competing write committed between the read and the save, both times. When the request was resolved between the second try and the item, nothing more is compared: the call record already held the answer, so the report that resolved it was compared with it then (`contradictsRecordedAnswer`) | A mocked repository |
| P14-D6 | **A pending answer on an applied release** (review of #762, MAJOR 1) | It names the payout the provider took. The latest attempt is compared with the reference on the payout. A retry clears that reference, so a replaced attempt is compared with every report applied to it, when it was received (`commerce.provider_event_facts`) or later by the provider sweep (`commerce.provider_event_fact_sweeps`). Another reference, or nothing recorded to compare with, opens the item | Staying quiet when nothing is recorded: the other payout may still pay, and a false item only delays |

## P14-3. Acceptance mapped to tests

- Commerce `payouts.integration.test.ts`, "Part 14: the call answers after a report was applied": a failed report then the answer that it was made, and a created and paid report then a declined answer, each with the call record settled before and after the answer; agreeing, pending and unknown answers; a call the provider did not take; the answer landing after the retry committed; an answer that agrees with a replaced attempt; a success reported after the failure.
- The same block, added by the review of #762: a pending answer about another payout and about the same one, for both report subjects, settled first and not, before and after a retry; a conflict that opens between the last check and the claim, also when a person closes it at once; an open conflict while the claims read has no answer; a lost call staff read and confirmed, then its late answer agrees; the answer to a release already with a person.
- The same file, "Part 14: a write conflict that lasts": two conflicts open one item and lose no answer; one conflict only is re-run and applied. `commands.integration.test.ts`, "Part 14": the payment side.
- Payments package `calls.integration.test.ts`, "FIX-COM-002 Part 14": a pending answer after a settlement, by reference and by amount, including an amount after a report without one.

**Broken by hand, 24 rules, 23 caught and restored:** the comparison never run; a reported conflict ignored; a call not taken ignored; a replaced attempt's final answer compared with the payout; a second item opened; an answer compared on a release already with a person; the origin of the fact not checked; the retry not refused; only the last attempt looked at; the check not repeated before the send; the check placed after the unanswered read; the check not repeated in the claim; a withheld send whose conflict a person just closed; a pending answer counted as a conflict, never compared (in the package, and on the payout), and its amount compared with none; a pending answer on a replaced attempt compared with the payout, always quiet, and compared with a refused report; the payout rule run once only; a lasting conflict closing the request, for a payout and for a payment. **One not caught:** "nothing recorded to compare with" read as agreeing. It is kept as the side that does not pay.

**Correction (review of #762).** An earlier text said the origin check could not be reached. It can: the lease lapses, staff read and confirm, then the late answer agrees. Without the check a false item opens. It is now tested.

**Second correction (follow-up to #762; G-COM-002-24).** An earlier text said that no sequence reaches "nothing recorded to compare with". One did: a failed report without the operation id is held while the call is out; the provider answers "pending" about the same payout and that is saved; before Commerce compares, the sweep applies the report and staff retry. The report kept `HELD`, so nothing was found, and a false item held the retry back. Reports the sweep applied are now counted, and that sequence is a test. A report that names no payout still opens an item, now also tested. With both kinds of report counted, no sequence is known that finds nothing.

Five more rules broken by hand, all caught: swept reports not counted; swept reports of any call counted; a report the sweep found already applied counted; a report refused when received counted; a report that names no payout read as agreeing.

## P14-4. Limits

- An answer that contradicts a report only **after** the retry was sent cannot stop it: the money request has left. A person is told. The claim reads the conflict last, so the window that remains runs from that read to the send: a conflict committed in between is not seen.
- The conflict can be lost, and a second payout sent, when the process stops or the database fails around the comparison. The payment side has the same gap. Registered as **G-COM-002-13, which blocks live keys**. Built 2026-12-24 on its branch: `docs/implementation/G-COM-002-13-plan.md`.
- A payout whose retry was closed before the send stays `RELEASE_PENDING` with a person, as every withheld release does (P10-4).
- A second failure report about a replaced attempt already opened a `PROVIDER_ANSWER_CONFLICT` item (P10-D5). Such an item now also holds a retry back until a person closes it. This errs on the side of not paying.
- If the created report and a failure report both arrive before the call's own answer, the record cannot tell the first report from the answer, so a harmless item may open and hold the retry until a person closes it. Rare, and on the side of not paying.
- One staff member may close the conflict item and then retry alone. Whether that needs a second person was decided for disputes only: owner question **OD-COM-002-04**.
- FIX-COM-002 stays IN PROGRESS.

# Part 15: an unclear customer-record or onboarding request reaches a person (G-COM-002-9, G-COM-002-11 b; 2026-12-24)

Tier HIGH. Part 14 is the late payout answers (pull request #762). Written need: the acceptance box "`MISMATCH`, `IN_PROGRESS`, `RECONCILE`, a `conflict` result, ... each map to a stable code and, where the provider may have acted, a reconciliation item". Size: no migration, no published contract change and no event change. No owner value and no ADR change: ADR-0019 PC-5 already says that such a call goes to a person. **Second half, a pull request of its own:** the staff commands that end such a request.

## P15-1. Check before building

Two provider calls move no money but keep a request open: creating a payer's customer record (`PreparePaymentEntry`) and creating a company's account (`StartPayeeOnboarding`). When the outcome was unclear, the payer or company was refused from then on, no reconciliation item was opened, and no command could end it. A `MISMATCH` answered an internal error with no stable code.

## P15-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P15-D1 | **What opens an item** | An unknown or unreadable answer and a call past its lease: `PROVIDER_OUTCOME_UNKNOWN`. An answer that disagrees with the call record: `PROVIDER_ANSWER_CONFLICT`. An id claimed with another request: `PROVIDER_CALL_MISMATCH`. One item per request, opened under the request's lock and recorded with its operation. The answer is `COMMERCE_PAYMENT_ENTRY_HELD` or `COMMERCE_PAYEE_ONBOARDING_HELD`, for a `MISMATCH` too | New item kinds: consumers built before them would refuse the event |
| P15-D2 | **While the item is open** | The next request is refused before any provider call and records nothing. **One thing is still recorded: the first call's own answer, when it arrives late.** It is the truth, and dropping it would lose it. A late success stores the reference and ends the request; a late refusal ends the request without one. The item stays open for a person either way, and after a late refusal no new request is sent until that person closes it. Before this, a request after a conflict read the call record and stored its reference, so no person ever decided (ADR-0019 PC-9) | Calling again and relying on the call record |
| P15-D3 | **The event** | A customer-record item belongs to a payment and is announced by `RECONCILIATION_EXCEPTION_CREATED` version 1. An onboarding item has no payment, and version 1 requires one, so **it is not announced yet**: only the staff member who asked sees the refusal. No staff list shows an item without a payment today, the log line holds its kind only, and the list in pull request #761 shows neither the company nor the operation. Staff need the company there (G-COM-002-11 b). It is announced once version 2 is read by the deployed worker (G-COM-004-9) | Naming a payment the item is not about |
| P15-D4 | **Closing the item alone** | `ResolveReconciliationItem` refuses the item of an open customer-record request (`INTENT_OPEN`): the payer would stay refused with nothing showing it. Until the second half is built, nothing in Fixora ends such a request; it fails closed | Letting the item close and opening another at the next request |
| P15-D5 | **An unclear `createPaymentEntry`** | Opens no item (lead ruling, 2026-12-24): every request makes a new entry under a new id, nothing waits for the old one and no money moves (G-COM-002-1 D-9). The answer is `COMMERCE_PAYMENT_ENTRY_UNAVAILABLE` | An item for every timeout of a card form |

**Limits.**

- A request whose process stopped, and that nobody repeats, opens its item only when someone asks again.
- Nothing closes an onboarding item, even after its request has ended: `ResolveReconciliationItem` needs a payment. After a late refusal the company therefore stays refused (G-COM-002-11 b).
- Finding a payer's last request has no index of its own. It runs only when that payer has no customer record for the company and no open request.

## P15-3. Acceptance mapped to tests

- `payment-entry.integration.test.ts`, "Part 15 (G-COM-002-9)": one item however often the payer asks, also at once; the announcement; `MISMATCH`; the conflict; `ResolveReconciliationItem` refused. The test of an unclear entry holds P15-D5.
- `payee-onboarding.integration.test.ts`, "Part 15 (G-COM-002-11 b)": the same for a company, with no payment on the item and no event.
- `reconcile.integration.test.ts` and `payouts.integration.test.ts`, "Part 15": a `MISMATCH` of a hold and of a payout opens one `PROVIDER_CALL_MISMATCH` item, closes the request and sends nothing.

**Broken by hand, each caught and restored (16):** for a customer record and for an onboarding, no item for an unclear answer, for a call past its lease and for a conflict, a plain error for a `MISMATCH`, and the next request not refused by the open item; an item opened at every request; an item for a request already resolved; an item not announced; `ResolveReconciliationItem` closing the item; and the kind or the closing of a money call's `MISMATCH`. Two of the onboarding breaks were not caught at first; tests were added.

**After the independent review (2026-12-24; approved, three minor findings), six more, each caught and restored:** a call still on its way answered as held (both calls); the onboarding request's lock removed, with eight requests at once; an onboarding request ended meanwhile not checked; and a new request sent after a late refusal while the item is open (both calls). The late answers, success and refusal, have a test for each call.

---

# Part 16: completion evidence (2026-12-24)

**FIX-COM-002 is DONE with this pull request.** This part lists the proof of each of the 26 acceptance boxes. All 26 are ticked, each proven by a named test on `main` or in this pull request. Rows 9, 23 and 26 were the last: they waited for #815 (a contradicting answer is never lost) and #837 (no payout retry before the earlier payout is settled). Of the requirements this one depends on, only FIX-COM-006 is not DONE; what is needed of it is its Part 1, the payments port, which is on `main`. **DONE is for test money only:** P16-1 lists what must be settled before live keys.

**What changed since the first version:** box 10 is ticked, because #762 is on `main`. Box 26 stayed open after #762: later reviews found that the item could be lost, and that a second request could be sent. #815 and #837 closed both, and it is ticked now. Rows 1, 2, 4, 10, 19, 23 and 26 and section P16-1 are corrected.

Test files are in `domains/commerce/src/application/commands/` unless a path is given. "Rules" is `domains/commerce/src/domain/state-machines/provider-path.test.ts`, "routes" is `apps/api/src/commerce-routes.integration.test.ts`, "matrix" is `apps/api/src/commerce-matrix.integration.test.ts`, "route units" is `apps/api/src/routes/commerce.test.ts`.

| # | Box | Proof |
| --- | --- | --- |
| 1 | Idempotent; the provider called at most once | Routes: "authorizePayment: ... once per key" and "review round 2, D: ... makes exactly one provider call". `concurrency`: "two advances of one intent at once: the provider is called once and the hold written once". `proofs`, "D-9": two captures, refunds and releases, one call each. Over HTTP: "capture, refund, release and retry: the same key replayed over HTTP answers the same and calls the provider once" (#810). A raise and the second try of a declined charge are proven below HTTP only. At the command and the route: `commands`: "the replay path answers from the record, sends nothing and leaves the intent open"; `payouts`: "a replayed key whose first advance stopped after a call the provider did not take never re-sends it"; route units: "a replayed release re-runs its advance with noResend", "a retry answers 202 ... and a replay never re-sends" and "a replayed READ re-runs a read advance by the same person"; the test "the afterReplay set is pinned" lists every provider command, the second try of a declined charge (#770), the new read of a charge (#830) and the repeat of a payout (#814) included |
| 2 | A timeout stays pending with an item; a later read settles it | A hold: `commands`: "leaves the payment pending with one reconciliation item, and a repeated advance calls nothing"; `reconcile`: "a timeout, a bound read, then a staff confirmation: AUTHORIZED". A raise, a charge and a refund (added here): `commands`: "FIX-COM-002 Part 16: a lost $step waits with one item". A payout: `payouts`: "READ then CONFIRM: the provider shows the payout, a person confirms it". **Limit: with the scripted provider,** which is what the requirement's section "Tests" asks for ("against the scripted fake of the payments port"). The Stripe adapter answers "not found" to every read of a raise or a charge by its operation id (`platform/payments-stripe/src/adapter.ts`, `getPaymentStatus`; ADR-0021 SC-7), so there a read never settles those two: see P16-1 |
| 3 | A client's amount is refused; the hold equals the approved price | Routes: "authorizePayment: an amount from the client is refused". Route units: "the authorize body allow-list itself refuses an amount". `commands`: "the ask holds exactly the approved price" |
| 4 | No fee, refund or release policy: refused | `commands`: "with no active fee policy the capture is refused" and "with no active refund policy every refund is refused". `capture-retry`: "to the payer, without a reason, with a stale version, with no fee rule and with no provider". `payouts`: "no active commerce.payout-release version: nothing is eligible" |
| 5 | A non-payer, another company's administrator and a technician get the non-participant answer | Routes: "a household member, the technician, another company administrator and a stranger answer like the Authorizer deny on every payment route". Matrix: 26 routes by 16 kinds of caller, the payout rows on a real payout |
| 6 | No card data in or out | Route units: "no card, bank, credential or token field in or out", for every operation. Matrix: "D-12" |
| 7 | The actor is authorized before a rule runs | `commands`: "anyone but the creator is the non-participant answer, before the price is looked at". Matrix: every denied cell |
| 8 | Root, then children, in one transaction, under the version the save returned | `domains/commerce/src/infrastructure/repositories/payment-repository.integration.test.ts`: "saved by compare-and-set", "each bumps it", and each "a stale version ... writes nothing". `commands`: "a non-payer, a stale version ... are refused with nothing written" |
| 9 | A refusal on a provider path records the fact and opens an item; a repeat writes nothing | The first answer to an open request: `commands`: "the provider answering another amount than the asked one is refused and reaches a person". Rules, "review M2": every refusal asks for reconciliation. **An answer that contradicts a recorded one (#815):** it is kept in the transaction that completes the call (`platform/payments/src/calls.integration.test.ts`: "an answer that contradicts a settled row is kept with the completion, and a replay still shows it until it is marked"), and one item opens also when the process stops or the database fails before the comparison: `provider-webhook`: "a charge reported made, then declined, and ...: the sweep tells a person once"; `payouts`: "a failed report, then "it was made", and ...: no retry, then one item from the sweep"; `second-request`, for a hold, a raise and a refund: "a report that settled the call, then "succeeded" and a stop". The other order: `second-request`: "its own "succeeded" is saved and the process stops, then a decline is reported: one item". A repeat: `provider-webhook`: "a webhook repeating an answer already applied ... is ALREADY_APPLIED". **Limit:** a contradicting answer from before #815 was never kept (P16-1) |
| 10 | A write conflict re-reads or opens an item | `commands`: "Part 14: the payment changes under the answer twice". `payouts`, "Part 14: a write conflict that lasts (APPLY_CONFLICT)": "the payout changes under the answer twice" and "one conflict only". The sweep: `provider-sweep`: "review m-6: a write conflict is decided once more, then handed to a person". A webhook: the receipt rolls back, so the provider delivers it again: `apps/api/src/payments-webhook.integration.test.ts`: "a throwing recorder rolls the receipt back and runs no hook" |
| 11 | Fixora's clock is `appliedAt`; the clocks are never compared | Rules, "second review MJ-1": "every row time a confirmation writes is appliedAt" and "a refund the provider dates one second BEFORE the request is applied". That the application passes Fixora's clock: `commands`: "the ask holds exactly the approved price and calls nothing; the advance calls the provider once and applies its answer" |
| 12 | One live payment per work order under concurrency | `concurrency`: "two creations of one work order: exactly one payment (the partial unique index)" |
| 13 | The release rule is versioned; unknown facts are passed as unknown | `payouts`: "no active commerce.payout-release version", the cases of "not eligible (%s), nothing moves", and "no risk port composed: the risk hold is unknown, never clear". `proofs`, "D-10" |
| 14 | The approved-price port, in the manifest and on the decision pool | `domains/commerce/manifest.yaml` (`GetApprovedScopeVersion`). `apps/api/src/composition/commerce.test.ts`: "createApprovedScopeAdapter". The decision pool is read from the composition (`apps/api/src/bootstrap.ts`, `serviceExecutionFacade`); routes: "the approved price is read on the decision pool, never on a connection of the request pool" |
| 15 | The approved price passed as returned | `commands`: "the ask holds exactly the approved price", "an approved scope change raises the hold to the new approved price" and "a person captures exactly the held approved price" |
| 16 | No approved price is refused, never read as zero | `commands`: "no approved price is refused, never read as zero" (`SCOPE_NOT_CONFIRMED`, `PRICE_NOT_RECORDED`, `CHANGE_PENDING`) and "an unknown work order is the non-participant answer" |
| 17 | The read never runs inside a Commerce transaction | **Lead ruling, confirmed 2026-12-24:** the read may run while the route's request transaction is open. It uses the separate decision pool in its own transaction and is never handed Commerce's `tx` (ADR-0011 T2 and P1). `sources.test.ts`: "no cross-domain port is handed a transaction" |
| 18 | Only the creator authorizes, with a recent sign-in, for one scope version | Routes: "authorizePayment: ... a stale sign-in is refused". `commands`: "a non-payer ... refused". `domains/commerce/src/domain/state-machines/payment-operations.test.ts`: "a newer approved scope not yet held ... refuses the capture" |
| 19 | Every provider call through `callPaymentProvider`, outside a transaction | `sources.test.ts`: "only the advance and the provider sweep name the provider orchestrator, and never inside a .transaction( callback" and "no module reaches a port method directly". The scan did not know the read of a silent payout (Part 13); it does now |
| 20 | The ask is recorded first and its id is the call's; another ask's fact is refused | `payouts`: "the intent is recorded before any call". Rules: "the ask must be the one Commerce asked under" and "the asked operation is compared on every fact" |
| 21 | Applied in a later transaction; a crash replays the same result | `commands`: "a crash between the completion and the apply: the next advance replays the record and calls nothing (PC-8)" |
| 22 | A lost answer is applied only with a confirmer | Rules: "PC-5a option B (second review Maj1): a fact settling a lost answer needs an operator argument". `provider-webhook`: "a fact that settles a lost answer waits for a person on the intent item" |
| 23 | Each unclear result has a stable code and an item | **On `main`:** `MISMATCH`: `reconcile`, `payouts`, `payment-entry` and `payee-onboarding`, tests "Part 15". `IN_PROGRESS`: `sweep`: "a call still in flight within its lease is waiting, never an item". `RECONCILE`: `commands`: "leaves the payment pending with one reconciliation item". `UNRESOLVED`: `reconcile`: "a read that finds another amount does not settle the call". `NOT_RESOLVABLE`: no money call gets it, and only money calls are read. A `conflict`: `provider-webhook`: "PC-9: an answer disagreeing with an early webhook already applied reaches a person". `HELD`, a report that matches no payment: `unmatched-items`: "report that joins nothing opens one ... item after the margin", for each kind of report (#772). A `conflict` whose comparison was lost still reaches a person (#815): row 9. **Nothing is retried blindly:** a payout retry waits until the earlier payout is settled (#837): `payouts`, "G-COM-002-19": "a failure is reported while the call has not answered ...: no second payout is asked for or sent", "the call never answers ...", "a lost call that was sent twice stays undecided" and "the failure names one payout and the call's own answer ... another ...: no retry, also once a person closed the item" |
| 24 | Who may confirm | `reconcile`: "the payer and a member of the payee company may not confirm". Matrix: "D-11 over HTTP: ... weak staff sessions and the payee member are refused", which also reads `confirmed_by_user_id` from the audit row. Payouts: `payouts`: "refusals: another payout, a stale version, an unknown action, a call answered with nothing to confirm" (a member of the payee company is refused) and "READ then CONFIRM: the provider shows the payout, a person confirms it" (the person is on the audit row); matrix: the row `reconcilePayout`. **Lead ruling, 2026-12-24:** the audit row is the durable record of who confirmed. No table of transitions exists and none is added for this: the transition record holds `confirmedByUserId` in memory only. This is the engineering lead's reading of the acceptance box, a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; the part-owner may overrule it. It answers the same box of FIX-COM-005 |
| 25 | A refund's completion uses its own ask | `commands`: "a staff refund of part of the capture, against its own recorded ask" |
| 26 | A confirmation refused after an applied decline becomes an item, never a retry | The item opens: `payouts`: "Part 14: the call answers after a report was applied"; `provider-webhook`: "PC-9: an answer disagreeing with an early webhook already applied reaches a person", "review MAJOR-1: the answer arrives before the after-commit settlement and disagrees: one item" and "review MAJOR-2: a raise declined by its answer, then confirmed by a webhook: one item, the hold unchanged". When the process stops between saving the answer and comparing it: the tests of #815 in row 9. **Never a retry:** the retry is refused, also after the item is closed: the tests of #837 in row 23. A second hold, raise or refund is refused while the first may still succeed (#803): `second-request`, for each of the three, before and after each kind of late answer (Part 17) |

**Broken by hand on 2026-12-24, 13 rules, all caught and restored.** Box 2: the item left open after the confirmation. Box 10: the request closed when the conflict lasts; the rule not run again for a payout. Box 13: no answer about a risk hold read as clear. Box 16: a pending price change accepted. Box 19: the read of a silent payout inside a transaction. Box 22: a read applied without a person. Box 23: an unclear call left waiting with no item; a `MISMATCH` left open. Box 25: another refund completed than the one asked. Box 26: a reported conflict ignored; a later answer not compared; the same for a payout.

## P16-1. Known when this requirement completes

None of these is needed by a box, except where it says so. **"Nobody" means that no pull request was open for it on 2026-12-24.**

| What | Register | State |
| --- | --- | --- |
| **A raise or refund whose answer is lost, and that the provider does not know, can never be ended.** A lost raise always ends here with Stripe, because a read never finds a raise | G-COM-002-16; built 2026-12-29 (FIX-COM-005 plan) | Two staff members |
| **A charge whose answer is lost** has the same end with Stripe, unless a report arrives | G-COM-005-12; blocks live keys | Being built: a staff read of the hold (2026-12-25) |
| A contradicting answer from before #815 was never kept and cannot be found again. No alert fires when the sweep itself does not run: its limit is not set | G-COM-002-13, OD-DATA-007-01; the limit is owed before live keys | Nobody |
| No payment could be created once the work was completed, and one on a work order whose job was taken over could name the next company | G-COM-002-21; blocks live keys until merged | Built 2026-12-25, its own pull request |
| A payment made before a job was taken from the company could still be held and charged | G-COM-002-22; blocks live keys until merged | Built 2026-12-25 (`G-COM-002-22-plan.md`), its own pull request |
| A charge can land on a job that was taken back during the call; giving it all back takes two refunds | G-COM-002-27; blocks live keys; built 2026-12-30, its own pull request: a person gets an item | Staff |
| Nobody is told when a report names a second payout of the same request. No box needs it: no rule refuses that report, it is kept | G-COM-002-20 (registered in #837); blocks live keys | Nobody |
| A refund of a closed or cancelled job was recorded and never sent | G-COM-002-23; blocks live keys until merged | Built, its own pull request: a refund no longer asks about the job, and a second refund is not sent once a report says that the first may have been paid |
| A refused refund that is later reported as declined can never be asked for again | G-COM-002-25; blocks live keys until merged | Built 2026-12-25 (`G-COM-002-25-plan.md`), its own pull request |
| A refund is still sent when the payment becomes disputed after staff asked for it | G-COM-002-26; blocks live keys until merged | Built 2026-12-25 (`G-COM-002-26-plan.md`), its own pull request |
| A payout whose reports and reads never agree can drop out of sight | G-COM-002-12; blocks live keys | Nobody; needs an owner's answer |
| An unclear customer record or onboarding stays blocked with its item; no staff command ends it | G-COM-002-9, G-COM-002-11 (b); block live keys | #827 (part 1); the two staff commands follow it |
| A contractor company whose hosted address has lapsed cannot get a new one | G-COM-002-11 (a) | Built for test money, 2026-12-25 (`G-COM-002-9-plan.md`, section 7). The Stripe adapter still withholds it |
| A stuck payout stays visible (#778). Only one the provider was too busy for, or that could not be reached, has a command: a second person sends it again within 23 hours (#814). No command moves the others | G-COM-005-9, G-COM-005-19; blocks live keys | #811 (refused or withheld) |
| A payout withheld because Trust & Risk gave no answer: only the person who released can repeat it, with the same key | G-COM-005-9, item 3; blocks live keys | Nobody |
| A payout that was not set up is read again when the card fee could not be read (#794, on `main`). A fee that is never readable leaves the contractor unpaid | G-COM-005-9, rule E; blocks live keys | Nobody for the rest |
| A declined refund cannot be sent again. It reaches a person | OD-COM-003-03 | #795 |
| A refund recorded as declined, which the provider shows as paid, cannot be recorded as paid | G-COM-005-13 (registered in #795) | #821 |
| A read that fails gives a warning and a count, but no alert | G-COM-002-5 | G-COM-002-31 for the worker's own reads; nobody for a staff `READ` |
| ~~A payee the provider restricts later is not seen until its payout is declined~~ Read since 2026-12-29 (ADR-0021, amendment of that date; Commerce specification, amendment of that date) | G-COM-002-7 | Nobody |
| An onboarding item is not announced | G-COM-004-9 | On `main` (#772) |

**Settled since the first version:** after a stop, a refund whose own answer says it was made gets a conflict item beside the "declined" one (G-COM-002-17, #815: `second-request`, "refund: a report that settled the call, then "succeeded" and a stop"); a homeowner may enter a card again when the provider did not take the hold (G-COM-002-2, #787); staff may try a declined charge again (#770); a staff refund works once a refund rule is active (#809).

**Test money only.** No deployable composes a live provider.

# Part 17: no second hold, raise or refund while the first may still succeed (G-COM-002-14, item 2; 2026-12-24)

Tier HIGH (money). Test money only. No migration, no new permission, no published contract field. It uses `readPaymentCallStanding` of the payments package (ADR-0019 PC-9, clarification 2026-12-24).

## P17-1. Check before building

Run on `main` at 1ada59e00 with the scripted provider and a real test database: after a declined report, a second hold, raise or partial refund was sent in 48 of 48 cases (16 each), before and after the first call's own late "succeeded", and also while an open conflict item said the two disagreed. A late "succeeded" opened no item for a refund when the call record was not settled first, and a late "pending" under another reference opened none for any of the three.

## P17-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P17-D1 | **What clears an earlier request** | Never sent; applied success; the call's own answer that it took nothing, at its only attempt; or, for a request that has ended, an item about it that a person closed once the call could no longer answer, with none open. Everything else is in the way | Trusting a declined report (it is what let the second request out); trusting a lookup that finds nothing |
| P17-D2 | **Only one attempt** | A second attempt's decline says nothing about the first attempt, so it does not clear the request (G-COM-005-9) | Reading the last answer only |
| P17-D3 | **Where a hold is looked for** | On every payment of the work order: a new card means a new payment | The payment itself, which never has an earlier hold |
| P17-D4 | **Twice** | At the request, and in the claim just before the send. A request held back there stays open and nothing is sent; the sweep hands it to a person | Closing it at once with an item, as a payout retry does: once the earlier request is cleared, a repeated key may still send this one |
| P17-D5 | **A late "pending"** | Another reference than the report's opens the conflict item. The same reference opens none, because news can arrive out of order, but the request still counts as undecided | An item for every pending answer |
| P17-D6 | **A call that never answers** | The sweep opens one `PROVIDER_OUTCOME_UNKNOWN` item past the margin, unless one about the request is open. It looks back seven days, page by page, at every ended request that was reported declined or had an item. A request sent twice and then declined gets its item in the transaction that applies the decline | Ending the wait by time alone |
| P17-D7 | **A person's check** | Closing an item counts only when the call could no longer answer at that moment: its lease had ended, or its caller had already recorded that it got no answer. If it was closed earlier, the sweep opens a new one | Counting any closed item |
| P17-D8 | **A success reported and applied** | Does not hold back the next partial refund: it counts against the charge under the same lock | Waiting for the call's own answer |
| P17-D9 | **A saved success beside a reported decline** (review of #803, HIGH 1) | Not proof. The report ended the request as declined; the call's own "succeeded" is saved first and compared in a second transaction. Between the two, or when the process stops there, the next request is refused | Waiting for the conflict item, which does not exist yet |
| P17-D10 | **Who closed the item, and when** (same review, MEDIUM 3) | Only a closing after the request ended is a person's check. The transaction that applies the call's own answer closes the item it settles in the name of whoever pressed READ, and that is no check of an earlier attempt. All times are the database's (`updated_at`), never the server's clock | Comparing the server's time with the database's |

The homeowner sees the message the app already shows for this error code. A decline that is the call's own answer still lets them enter another card at once (part-owner's answer of 2026-12-24).

## P17-3. Acceptance mapped to tests

- `second-request.integration.test.ts`: for a hold, a raise and a refund, with the call record settled by the report and not: refused before the late answer and after each kind of late answer; one item; allowed after a person's check; at once after the call's own decline; the sweep's item when no answer comes; a contradicting report between the request and the send (hold and raise). Also: an item closed too early; a second attempt; the refund limit after a reported success, and two refunds at once.
- `report-races.integration.test.ts`: five races between two open refunds of one payment. The rule now prevents that start, so they are set up as asked before it.

- Payments package `calls.integration.test.ts`, "G-COM-002-14": until when an answer is possible, for a call that gave up, one past its lease and one settled by a read; the answer of an earlier attempt never speaks for the latest one.

**Broken by hand, 26 rules at first, each caught and restored:** an open conflict ignored; an undecided request let through; an applied success not accepted, or accepted only with the call's own answer; "pending" read as nothing taken; the attempts not counted; the call's own decline not enough; an answer still expected ignored; a second open item ignored; an item closed too early counted; no item needed; a hold looked for on its own payment only; the check left out at each of the four requests and before the send; a late "succeeded" and a late "pending" elsewhere that tell nobody; every late "pending" a conflict; the sweep telling nobody, or twice when two run at once; and in the package, the attempt not compared, the end of the lease used for every call, an early report ending the wait, and the time of a read used past the lease. Five were not caught at first; tests were added.

**After the review of #803 (2026-12-24), all 26 again and eight more, each caught and restored:** a saved "succeeded" taken as proof beside a reported decline; the advance's own closing counted as a check; a person's CONFIRM not counted; the server's clock used instead of the database's; a request sent twice that tells nobody, or tells twice; the sweep reading its first page only, or only requests a report declined. One of the 26 (an answer still expected ignored) became impossible to break: with one clock for both times, a closing after the last possible answer already implies it, so that condition was removed. Tests: `second-request.integration.test.ts` and `earlier-requests.test.ts`.

## P17-4. Limits

Those of the register entry G-COM-002-14. The payout retry is item 3 there: Part 18. FIX-COM-002 stays IN PROGRESS.

# Part 18: a payout is retried only once the earlier one is settled (G-COM-002-19, OD-COM-002-04; 2026-12-25)

Tier HIGH (money). Test money only. No migration, no new permission, no published contract field.

## P18-1. Check before building

With the payout code of `main` at 4b99c112e: a release is asked, a report says the payout failed, staff retry, and the first call then answers that it paid. The second payout was sent in both orders, with the call record settled by the report first and not. The conflict item opened only afterwards.

## P18-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P18-D1 | **What settles an earlier payout** | Never sent; the call's own answer (a refusal only at its only attempt; since G-COM-005-19 also when every attempt has its own kept answer and the provider reported the failure); or, when no answer can come any more, the provider's report that it failed, if it was sent once | Trusting the report while the call may still answer |
| P18-D2 | **A call that never answers** | Its reported failure counts once its lease has ended. The report is the provider's own statement about that payout. For a hold a person must check as well (P17-D1), because there the homeowner asks again; here staff ask, with a reason | Waiting for ever; trusting a lookup that finds nothing |
| P18-D3 | **"Pending" or "succeeded", then a failure** | The ordinary way a payout fails: it settles the request | Treating "pending" as undecided, as for a refund |
| P18-D4 | **Reports that speak against the failure** | Refused, also after the item is closed: paid after the last reported failure, or made although the call itself was declined (since G-COM-005-19: unless that payout failed later, and never when it was paid). In the order the provider dates them, and separately for each payout reference: a request can turn out to have two. The rule of G-COM-005-9 (pull request #811), with the reference added. The payouts the call's own answers name count too, from the kept answers of G-COM-002-13 (review of #837, HIGH). Since 2026-12-27 (G-COM-005-19), after several attempts, each payout named by an own "declined" needs its own failure report, and a request sent more often than the two or more payouts named for it refuses | Letting a person's closing allow it |
| P18-D5 | **Who closed the conflict** | May not retry (OD-COM-002-04, option B) | One person doing both |
| P18-D6 | **Where** | At the request, before the send and in its claim, as Part 14. A request held back there is closed with an item | At the request only |
| P18-D7 | **A known failure reported again** | Already applied when the same report, for the same call and the same reference, was applied. Before, it held back a good retry | Comparing the state only |

## P18-3. Acceptance mapped to tests

- `payouts.integration.test.ts`, "G-COM-002-19" and "OD-COM-002-04": the proof in both orders; a call that never answers; one sent twice; a payout reported as paid after its failure, at the request, before the send and in the claim; one declined by its own call and reported as made; one paid first and failed later, which may be retried; a second payout of the same request reported paid or made, before and after the failure, or named by the call's own answer; one cause opens one item; the person who closed the conflict, at the request and before the send; which failure counts as applied.
- `report-races.integration.test.ts`: the known failure reported again at the moment of the retry, and after it.
- The Part 14 tests that pressed retry before the first call had answered now let that call count as lost first. It is the only way left for an answer to arrive after the retry.

**Broken by hand:** each rule, one at a time; the pull request lists the result.

## P18-4. Limits

Those of the register entry G-COM-002-19. Starting a refused or withheld payout again (`StartPayoutAgain`, Part 20) calls the same check. FIX-COM-002 stays IN PROGRESS.

# Part 19: a payout report without a request is recognised by its payout (G-COM-002-20, part 1; 2026-12-25)

Tier HIGH (money). Test money only. No migration, no new permission, no published contract field.

## P19-1. Check before building

Two payouts of one request were reported failed. A "paid" report about the second one followed, without the request's id. It was held, joined to nothing, and the retry was allowed. A database run on pull request #823 sent the second payout in the same order with one payout. The Stripe verifier passes no request id when the event names no request key (ADR-0021 SC-5).

## P19-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P19-D1 | **When such a report is about a request** | It names, at the same provider, exactly a payout that a kept own answer, the call's record or a report with the request's id named | Company, amount or time: they do not prove whose payout it is (part 3 of the register entry) |
| P19-D2 | **What it does** | It counts in the check of Part 18 like a report with the id: "paid" refuses, a later "failed" about the same payout allows. It never moves a payout (PC-7) | Counting only "paid", which would refuse for ever |
| P19-D3 | **What a person sees** | The provider sweep opens one `PROVIDER_ANSWER_CONFLICT` item that names the payout, or joins the open one. Closing it does not free the retry, and who closed it may not retry (OD-COM-002-04) | `UNMATCHED_PAYOUT`, which names nothing |
| P19-D4 | **When** | The check sees the report as soon as it is recorded; the item follows once the report has been held for the sweep's margin (10 minutes) | An item at the receipt: most held reports are joined within one run |

## P19-3. Acceptance mapped to tests

- `payouts.integration.test.ts`, "G-COM-002-20": at the request and in the claim of the send; a payout named by a report, or only by the call's own contradicting answer; the later failure that ends it; one item, on the payout, that does not free the retry; a payout known for another contractor payout or for none.
- `calls.integration.test.ts` of the payments package, "G-COM-002-20": the call that named a provider object.

**Broken by hand:** each rule, one at a time; the pull request lists the result.

## P19-4. Limits

Part 3 of the register entry G-COM-002-20; part 2 is Part 21 below. The lookup reads every payout report of the database, as Part 18's did; it is slow at volume. FIX-COM-002 stays IN PROGRESS.

# Part 20: staff start a refused or withheld payout again (`StartPayoutAgain`; G-COM-005-9, rules C and D; 2026-12-24)

## P20-1. Check before building

A payout whose last release request was refused or withheld stays `RELEASE_PENDING`. Release, retry and the read of the provider's answer were all refused, so no command moved it. The rules are in the register, G-COM-005-9. Test money only.

## P20-2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P20-D1 | **The command** | `StartPayoutAgain`, `POST /api/v1/manage/payouts/{payoutId}/start-again`, on the same ask as the release and the retry, so every check is the same code. The payout keeps its state and its version moves; a screen that is out of date is refused | A new arrow; the ordinary retry for a payout that is not `FAILED` |
| P20-D2 | **What the earlier requests must have proven** | One function, `earlierRequestsRefuse`, asked at the press, in the check before the send and in the claim. It calls Part 18's `earlierPayoutInTheWay` (reports, own answers, who closed a conflict) and adds its own stricter rule for every request, once one of them ended without moving the payout: that one must have moved nothing (`movedNothing`), because Part 18 also accepts one that the provider was too busy to take. For a request whose payout failed the stricter rule is that its call answered for itself; one that never did refuses (G-COM-005-26). **Changed 2026-12-25 (G-COM-005-19):** a decline or refusal after several attempts may count, by Part 18's rule. **Changed 2026-12-27:** also when a report settled the call while the repeat was out, if every attempt has its own kept answer; not for a call sent once (G-COM-005-32) | A list of conditions in each place |
| P20-D3 | **C and D in one payout** | Every request is judged by itself: never sent, or settled as C says. **Lead-adopted 2026-12-24 at the recommended option, under the part-owner's standing instruction; not a separate answer.** The register's two lists, read strictly, left such a payout stuck for good although no money can have left | Both cases refused |
| P20-D4 | **A provider report blocks D too** | The register names it for C only. A report about a payout that Fixora never sent means that something is unclear. **Lead-approved 2026-12-24** | D as the register lists it |
| P20-D5 | **The old item** | Closed by the command, under the person. Left open, a late report about the replaced request would only be kept with it, and nobody would be told | Leaving it for a person to close |
| P20-D6 | **The ordinary retry** | Asks the same function. The stricter rule of P20-D2 applies only when an earlier request ended without moving the payout, which only happens after this command; every other retry has the rules of Part 18 | The stricter rule for every retry |
| P20-D8 | **"Send again" (`RepeatPayoutRelease`)** | Asks the same function, `earlierRequestsRefuse`, at the button, before the send and in the claim. A payout started again can be too busy at the provider and then be sent again, so the requests before it must still meet both rules | Only the rules of Part 18, which let an older request pass that never answered for itself |
| P20-D7 | **No migration** | The database already allows one open request per payout (0144), and the audit row names the replaced request | A column that names it |

**Limits.**

- A request that is still open is refused, also one that was never sent (item 3 of G-COM-005-9). Nothing here ends it.
- A payout that the provider was too busy to take is question A, not this command.
- A report that Fixora cannot link to the payout does not stop it (G-COM-004-9).
- The staff payment screen has no button for it yet.

**A stuck payout that a person confirmed as failed** (`G-COM-005-9-read-stuck-plan.md`, section 3). Its request counts as settled here too (`payoutFailureConfirmed`), whatever its call record says, so another person can retry it. Once a later report says anything but "failed", it no longer counts, also after a person closed the alert about it. "Send again" stays stricter: after any report about the payout it is refused.

## P20-3. Acceptance mapped to tests

- `payouts.integration.test.ts`, "G-COM-005-9 (C, D)": both rules, both mixed chains, a chain with "send again" (`RepeatPayoutRelease`), a failed payout before a refusal, each refusal, two people at once, news after the press and inside the claim, and both orders of a race with a send that is claiming the old request.
- `dispute-facts.integration.test.ts`, "G-COM-005-9 (D)": a payout withheld for a dispute, the contractor wins, and only another person than the one who closed the alerts starts it again.
- `commerce-matrix.integration.test.ts`: the route for every kind of person.

## P20-4. Rules broken by hand

Each rule was removed on its own and the payout tests of P20-3 were run; at least one failed each time, and the rule was put back. **Not caught on their own (2):** "at its only attempt", for a refusal and for a decline. Part 18's own check refuses a request that was sent twice as well; this one is a second line.

- What counted as settled when this was built (changed by G-COM-005-19, see P20-D2): a refusal at its only attempt; "refused" and not "too busy"; a decline at its only attempt; an answer of the call's own.
- Every earlier request is asked, not the last one only; the last one must be closed.
- A report about a request that made no payout refuses. A report about a declined one refuses unless it also says declined. A report that a failed payout was paid refuses, unless the failure is newer. Another payout reported under the same request is judged by its own reports, and must have failed last (added after the second look). Each also after the alert is closed (added after the review of #811, which showed that closing it was enough to start again). A report that names only the provider's payout counts too (Part 19).
- The payer of the job is refused.
- The second person after a closed conflict, also when the item names only the request.
- The lock on the earlier requests; the checks at the press, before the send and inside the claim.
- The closing of the old item; the state; the provider's reference on the payout (a unit test).

An open conflict has no rule of its own here: `earlierAnswerInConflict` refuses it first, in all three places. A first version repeated it, and breaking the copy changed no test, so the copy was removed.

# Part 21: a payout report that names our request in its own data (G-COM-002-20, part 2; ADR-0021, amendment 2026-12-25)

Tier HIGH (money). Test money only. Migration 0160: one nullable column. No new permission, no published contract field.

## P21-1. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P21-D1 | **Where it is kept** | A column of its own, `provider_event_facts.named_request` | `echoed_operation_id`: the sweep joins and applies by that one |
| P21-D2 | **What it may do** | Count in the check before a retry (Parts 18 and 19), and name the request in the item. A "failed" report ends only the stop of the same payout | Applying the report |
| P21-D3 | **When it is not believed** (the part about the key and the recorded call changed 2026-12-30 by G-COM-005-56: such a name is kept, and proves nothing) | `UNCLEAR` is stored: not an operation id, another one than the key's or the recorded call's, unknown, or a request of a company with another provider account | Dropping it: the sweep would later join the report as if nothing disagreed |
| P21-D4 | **Who checks what** | The adapter reads it. The payments package refuses the join when it disagrees, at the receipt and in the sweep. Commerce compares the account, because it knows the company | Parsing Stripe's references in Commerce |
| P21-D5 | **A report still being saved while a retry is sent** | The claim of the send first locks every request of the payout, oldest first. A payout report that joins no call locks the requests it speaks about (by the echoed id, its own data, or a known payout) until it is saved. So the claim waits and then sees the report. Not covered: two unsaved reports about an unknown payout (P21-3) | A lock on the payout row: every report would wait for every other |

**A stuck payout (G-COM-005-9).** A report that names the request only this way, and did not fail, ends a failure that a person confirmed, and a stuck request with such a report is neither read nor confirmed: a read never asks about a payout that only this data links to us. One that failed changes nothing.

## P21-2. Acceptance mapped to tests

- `verifier.test.ts`: which events, which values, and that no other event is read.
- `restore.integration.test.ts`, `webhook-facts.test.ts`: it joins nothing; a disagreement stops the join at the receipt, when joined again and in the sweep.
- `payouts.integration.test.ts`, "G-COM-002-20 part 2": at the request and in the claim; the item; never applied while the release is open; another company's request; a report that joins by its payout and agrees or disagrees.
- `records-repository.integration.test.ts`: the column and its checks.
- `payouts.integration.test.ts`, "a person asks about a stuck payout": the two rules for a stuck payout.
- `payouts.integration.test.ts`, "still being saved while the retry is claimed": five kinds of report, on a real database; and a send and three reports queued behind the older request, in both orders of arrival: no deadlock. With either side's lock order reversed, this test fails.

**Broken by hand:** each rule, one at a time; the pull request lists the result.

## P21-3. Limits

- An ordinary "paid" report is no longer applied by itself when somebody changed the payout's metadata at Stripe. A person gets it.
- A report about a payout that Fixora does not know, which names nothing or whose number was edited at Stripe (part 3).
- A report that Stripe delivers after the claim committed cannot stop that send; a person gets an item. So does a call's own late answer saved during the claim: the payments package saves it without the request's lock (P14-4).
- Two reports about an unknown payout, neither committed: the first carries our number, the second ("paid") names nothing. The second finds no request to lock, so the send goes out and the item comes afterwards.
- A payout that a report links to one request while its data names a request of another payout of the same company: both retries are refused, and the item is on one payout only (register, G-COM-002-20).
- A payout known only from the call's record, not from an answer or a report, is not locked when the report's own data disagrees with it.
- A stuck payout with a "paid" report that only this data links to it has no command: it stays with a person, under its open item. G-COM-005-9 stays open for it.
- FIX-COM-002 stays IN PROGRESS.

# Part 22: a payout report that names nobody (G-COM-002-20, part 3; 2026-12-29)

Based on the design adopted on 2026-12-25 (register, G-COM-002-20). Recommended option taken under the part-owner's standing instruction. Test money only.

| # | Decision | Why |
| --- | --- | --- |
| P22-D1 | The payments port carries `payoutAccount` for every payout report; a request named without an account stays refused | The adapter knows the account; only Commerce knows the company |
| P22-D2 | The recorder keeps the company's own reference row on the fact, never the account's text | One place holds account ids; no copy that can differ |
| P22-D3 | The rule is a step of `earlierPayoutInTheWay`, after what the reports say about the requests themselves | One rule for the retry, the start again, the repeat and the claim |
| P22-D4 | "Not older" is counted from the first request that was sent before, less five minutes. A request that is sent again counts itself; a first send does not | A request that never left cannot have paid; two clocks differ |
| P22-D5 | A report whose item no person has closed yet holds, also before the background job opened the item | The gap between report and item must not let a payout go |
| P22-D6 | A lock on the company, taken after the locks of the requests, by the recorder of an unjoined payout report and by the claim | A report that is still being saved is seen; one order, so neither waits for the other in a circle |
| P22-D7 | The item's company comes from the report. The list names it, and its members cannot close the item | Closing it lets a payout to that company go |
| P22-D8 | The rule of G-COM-005-23 is built in the same pull request | Without it, a payout whose releaser closed the item could not be sent by anybody until the 23 hours end |

**Tests:** `payouts.integration.test.ts`, "G-COM-002-20 part 3", and the tables "every order of up to three reports", in which a report without a request now comes from the company's account; `records-repository.integration.test.ts` (migration 0188); the payments port and the Stripe verifier.

**Limits.** Reports recorded before migration `0188` name no company and hold nothing. A payout somebody makes in Stripe's dashboard holds that company's repeated payouts until a person has looked. FIX-COM-002 stays IN PROGRESS.

**Wording.** The staff texts of this part (the item `UNMATCHED_PAYOUT`, the refusals `PAYOUT_REPORT_UNMATCHED` and `JUDGED_AT_UNKNOWN_TIME`, and the note on the payout page) are plain wording for staff only. Taken as approved under the part-owner's standing instruction for routine items. No customer reads them.
