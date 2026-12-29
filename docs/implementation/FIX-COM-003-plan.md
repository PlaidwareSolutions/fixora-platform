# FIX-COM-003 - Implementation Record

**Requirement:** `docs/requirements/wave-6/FIX-COM-003.md` (READY; IN PROGRESS on this branch). Review tier HIGH: it decides which money state moves exist, what counts as a provider-backed fact, and when a payout is eligible (invariants 5 and 6).
**Branch:** `req/FIX-COM-003-commerce-state-machine`, worktree `/Users/nawaz/projects/fixora-com003`, from `origin/main` at `0a8b7acf` (FIX-COM-001 merged as migration `0055`). Pushed after the review round (2026-11-25); no pull request yet.
**Early start:** founder round 18 (2026-11-23) approved sequences 01 and 02 alongside Wave 5 once ADR-0018 was accepted (met 2026-11-24). Entry gate 4: OD-W6-03 decided before sequence 02 is planned (met, round 18).
**Decisions that bind (not reopened):** ADR-0010, ADR-0011, ADR-0012 and ADR-0018 Accepted; founder round 18: OD-W6-09 (test money only), OD-W6-02 / FD-11 option B (the contractor sells, Fixora takes a fee, **the payee is the contractor company**), **OD-W6-03** (the card is held when the technician confirms the job on site; the hold rises when extra work is approved; **for the alpha a named staff member presses charge**, option D; later the charge moves after sign-off or a founder-named period, not decided), OD-W6-04 option A (the technician enters the price on the confirmed scope version; the homeowner approves that exact price), OD-W6-05 shape (a percentage, rounded down, deducted from the contractor's share; the percentage open, FD-12), OD-W6-08 option A (a named engineer's audited script; nobody force-sets a state). Lead-adopted: OD-W6-18 option A (only the homeowner who created the request authorizes payment), OD-W6-25 option A (every mismatch reaches a person; nothing corrected automatically). Open, with their placeholders: OD-W6-06 (refunds: staff person only, nothing automatic), OD-W6-07 (payout eligibility and release: no window assumed, nothing releases automatically, an open claim, dispute or hold always blocks), OD-W6-13 (dispute outcome), OD-COM-001-01 (capture equals the approved price).
**Edits:** `domains/commerce/src/domain/state-machines/**` (new: tables, pure operations, tests), `domains/commerce/src/domain/errors/commerce-rule-errors.ts` and its test (new), one Commerce integration suite composing the rules with the FIX-COM-001 repositories, the domain README, `turbo.json` (two test inputs: this plan and the Service Execution specification), one dated amendment note in `docs/04-domains/07-commerce.md` (sections 5 and 6: the mapping of outline A-2 and the answer to A-1; no arrow added), the requirement status line, this plan, and three new entries in the Wave 6 founder register. After the review round (section 12): `savePayment` and `savePayout` in the FIX-COM-001 repositories take only a minted change and check its from-state (no migration), the FIX-COM-001 repository suites mint their probes through a test-only helper, and dated acceptance notes land in `docs/requirements/wave-6/FIX-COM-002.md`, `FIX-COM-005.md` and `FIX-COM-006.md`. **No migration**, no contract, no manifest change, no route, no event, no policy definition, no `apps/**`, no `docs/progress/**`.

## 1. Check before building (facts read on `origin/main` at `0a8b7acf`)

| Step | Finding |
| --- | --- |
| Dependency | FIX-COM-001 merged: migration `0055_commerce-foundation.sql`; `payments.state` holds the 9 states and `payouts.state` the 7 states of specification section 5 (named CHECKs, a parsing test); every child write under the root's version (D-2); one authorization row per confirmed hold of an approved price, numbered (D-7); one fee split, payee share and processing fee per capture (D-9, D-29); refunds `REQUESTED` to `COMPLETED` once, disputes `OPENED` to `RESOLVED` once (D-10); one payout per payee share, created `NOT_ELIGIBLE` (D-11); no trigger on state moves (D-4: "the moves are FIX-COM-003's") |
| Specification section 5 | Payment: `CREATED -> AUTHORIZATION_PENDING -> AUTHORIZED -> CAPTURE_PENDING -> CAPTURED`, `AUTHORIZATION_PENDING -> AUTH_FAILED` (the `\->` sits under `AUTHORIZATION_PENDING`), `CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED`, `CAPTURED -> DISPUTED` (the indented `->` sits under the arrow after `CAPTURED`): **8 edges**. Payout: `NOT_ELIGIBLE -> ELIGIBLE -> HOLD -> RELEASE_PENDING -> RELEASED -> PAID`, `RELEASE_PENDING -> FAILED` (the `\->` sits under `RELEASE_PENDING`): **6 edges**. "Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly" |
| Specification section 6 | Invariants 1 to 6 |
| Specification sections 7, 16, 17 | 15 commands (13 in Wave 6, W6-C7); six jobs; "Financial ambiguity fails closed and creates reconciliation/Ops case. Never infer success from timeout" |
| FIX-COM-001 hand-offs (plan section 7) | (1) one live payment per work order and what follows `AUTH_FAILED`; (2) whether a later hold may be lower, whether a capture may be partial or repeated, capture never above the latest hold, the fee taken on the latest hold's scope version; (3) whether refunds need a failure path; (5) captures per payment; (6) the machines, `SETTLED`/`REVERSED` (A-1), invariant 5's conditions |
| Precedent | FIX-SVC-003 (`docs/implementation/FIX-SVC-003-plan.md`, `domains/service-execution/src/domain/state-machines/`): tables in `transitions.ts`, pure operations returning the change under the version read and `TransitionRecord`s, `machines.test.ts` deriving its expectations from the parsed specification and driving every (state, operation) pair through the real operation, `plan-table.test.ts`, `sources.test.ts`, governed configuration passed in as an input (its D-7), the actor checked before the state (its review m5b), no transition service (its D-2) |
| Claude prompt | None exists for Wave 6. The requirement, the specification, ADR-0018, round 18 and the precedents are the inputs |

Nothing stops the work: every specification edge can be built from a decided source. Where the specification gives a state no exit, or a decided rule leaves a case open, the case is refused with a stable code and registered (section 7); no edge is added.

## 2. Specification section 24 decision list

| Item | For FIX-COM-003 |
| --- | --- |
| aggregate | `Payment` (with its authorizations, captures, refunds, disputes) and `Payout` (FIX-COM-001 D-1) |
| command/query | None. Pure operations the FIX-COM-002 commands call (D-2) |
| state transition | Section 3: 8 payment rows and 6 payout rows, exactly the specification's arrows |
| invariants | Section 5: 1 to 6 as pure rules; the database holds the rest (FIX-COM-001) |
| authorization | None. Operations take an actor only where a decided rule names who acts (D-14) |
| policy | None evaluated. The payout release rule (OD-W6-07) is an input; with none, nothing is eligible (D-11) |
| persistence owner | `commerce`; **no migration** (D-2) |
| sync dependencies | None called. The approved price (Service Execution, FIX-SVC-006), the completion and sign-off facts, the claim and hold facts (Trust & Risk) and the payee status are inputs the caller reads |
| published events | None. Each operation returns `TransitionRecord`s for FIX-COM-004's outbox |
| consumed events | None |
| idempotency | Unchanged: `commerce.aggregate_operations` (FIX-COM-001 D-16); the provider-call record is OD-W6-24's |
| audit | None written; the records carry closed values and ids for FIX-COM-002's audit |
| failure behavior | Stable refusals (D-15); an unknown or unestablished provider outcome never moves a state (D-5) |
| tests | Section 6 |

## 3. Transition tables

The code tables are `domains/commerce/src/domain/state-machines/transitions.ts`; `plan-table.test.ts` reads these rows (columns 1 to 3) and the entry points (column 4) and fails when they differ from the code. `machines.test.ts` parses specification section 5 itself and holds each table's (from, to) pairs **equal** to its arrows. A pair not listed is refused with `COMMERCE_INVALID_STATE_TRANSITION`. Column 4 names the section 7 commands whose handler runs the operation (outline A-2); every name is a section 7 command (a test reads the manifest).

### Payment

| From | Operation | To | Entry points (section 7) | Source and rule |
| --- | --- | --- | --- | --- |
| `CREATED` | `requestAuthorization` | `AUTHORIZATION_PENDING` | `AuthorizePayment` | OD-W6-03 (hold on site at scope confirmation), OD-W6-04 A (the approved price of a scope version), OD-W6-18 A (the payer only); D-6 |
| `AUTHORIZATION_PENDING` | `confirmAuthorization` | `AUTHORIZED` | `RecordProviderEvent`, `AuthorizePayment`, `ReconcilePayment` | A confirmed provider fact (invariant 6, D-5); the confirmed hold is a new authorization row (FIX-COM-001 D-7) |
| `AUTHORIZATION_PENDING` | `failAuthorization` | `AUTH_FAILED` | `RecordProviderEvent`, `AuthorizePayment`, `ReconcilePayment` | A declined provider fact (D-5) |
| `AUTHORIZATION_PENDING` | `endUntakenAuthorization` | `AUTH_FAILED` | `AuthorizePayment`, `ReconcilePayment` | Added 2026-12-24 (owner decision, question I; G-COM-002-2): Fixora's own call record shows that the provider did not take the request, or that it was never sent. No provider fact, no `PAYMENT_AUTHORIZATION_FAILED` |
| `AUTHORIZED` | `requestCapture` | `CAPTURE_PENDING` | `CapturePayment`, `ConfirmKeptHoldCharge` | OD-W6-03 option D: a person presses charge, never a job; OD-COM-001-01 placeholder (exactly the held approved price); D-8 |
| `CAPTURE_PENDING` | `confirmCapture` | `CAPTURED` | `RecordProviderEvent`, `CapturePayment`, `ReconcilePayment` | A confirmed provider fact (invariant 6); one capture per payment (D-8) |
| `CAPTURE_PENDING` | `endUnchargedPayment` | `AUTH_FAILED` | `ReconcilePayment`, `ResolveReconciliationItem` | Added 2026-12-28 (G-COM-005-14, recommended option, test money): the hold ended before it was charged. A person confirms a read that shows it gone, or no charge was ever sent and the hold is older than the provider keeps one. No `PAYMENT_AUTHORIZATION_FAILED` |
| `CAPTURED` | `completeRefund` | `PARTIALLY_REFUNDED` | `RecordProviderEvent`, `RefundPayment`, `ReconcilePayment` | A confirmed provider fact on a requested refund leaving part of the capture unrefunded (D-9) |
| `PARTIALLY_REFUNDED` | `completeRefund` | `REFUNDED` | `RecordProviderEvent`, `RefundPayment`, `ReconcilePayment` | A confirmed provider fact on the refund that brings the refunded total to the captured amount (D-9) |
| `CAPTURED` | `openDispute` | `DISPUTED` | `RecordProviderEvent`, `OpenDispute`, `ReconcilePayment` | The provider's dispute, recorded from a provider fact (D-10) |
| `AUTHORIZED` | `requestAuthorizationRelease` | `VOID_PENDING` | `ReleaseAuthorization`, `FreeKeptHold` | Added 2026-12-25 (G-COM-004-1 step 3; ADR-0023 RH-1, RH-5): the job ended before a charge, so the whole hold is freed. Fixora asks by itself, no person |
| `CAPTURE_PENDING` | `requestAuthorizationRelease` | `VOID_PENDING` | `ReleaseAuthorization`, `FreeKeptHold` | Added 2026-12-25 (same step): only when the charge was held back before it was sent, or the provider did not take it and none is reported |
| `VOID_PENDING` | `confirmAuthorizationRelease` | `VOIDED` | `RecordProviderEvent`, `ReleaseAuthorization`, `ReconcilePayment` | Added 2026-12-25 (same step): a confirmed provider fact about the same hold, in full. A hold that had already lapsed ends here too (RH-9) |
| `VOID_PENDING` | `endRefusedRelease` | `VOIDED` | `ReconcilePayment` | Added 2026-12-28 (G-COM-004-1, FIX-COM-005 box 4; recommended option, test money): the provider refused the release, and a person confirms a read that shows the hold gone. Never once anything said that it was charged |
| `VOID_PENDING` | `withdrawReleaseToHold` | `AUTHORIZED` | `ReleaseAuthorization`, `ReconcilePayment` | Added 2026-12-25 (same step, review of #910): the way back, only while the request was never sent. The work was completed first, so it is charged as usual |
| `VOID_PENDING` | `withdrawReleaseToCharge` | `CAPTURE_PENDING` | `ReleaseAuthorization`, `ReconcilePayment` | Added 2026-12-25 (same review): the same when a charge was asked for before, also when a report says that the card may have been charged |
| `VOID_PENDING` | `confirmReportedCharge` | `CAPTURED` | `ReconcilePayment` | Added 2026-12-28 (FIX-COM-005 box 4; recommended option, test money): the provider answered the release with "the hold was charged", and a person confirms a read that shows exactly the held amount as charged. The charge is recorded without a fee and can be refunded |
| `AUTHORIZED` | `confirmReportedCharge` | `CAPTURED` | `ReconcilePayment` | Added 2026-12-28 (same step, the kept hold of an ended job): a report said that this hold was charged, one person read it at the provider and another confirms exactly that read. Whatever was charged is recorded, never more than the hold, without a fee |
| `CAPTURE_PENDING` | `confirmReportedCharge` | `CAPTURED` | `ReconcilePayment` | Added 2026-12-28 (same rule): when a charge that Fixora asked for certainly took nothing before |
| `CAPTURE_PENDING` | `withdrawKeptHoldCharge` | `AUTHORIZED` | `ConfirmKeptHoldCharge`, `ReconcilePayment` | Added 2026-12-28 (same step): the decided charge of a kept hold is taken back, only while the provider certainly never made it. The work was completed first, or a problem report came in |

Initial `CREATED`. Terminal: `AUTH_FAILED`, `REFUNDED`, `DISPUTED` (the specification gives none of them an exit; section 7, OD-COM-003-03) and `VOIDED`.

Operations that write a child record without moving the payment (no row; each refuses outside the states named, `COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE`): `prepareAuthorizationAdjustment` and `confirmAuthorizationAdjustment` (`AUTHORIZED`; `AdjustAuthorization`, D-7), `prepareRefund` (`CAPTURED`, `PARTIALLY_REFUNDED`; `RefundPayment`, D-9), `completeRefund` when the refund leaves the payment `PARTIALLY_REFUNDED` (`PARTIALLY_REFUNDED`), `resolveDispute` (`DISPUTED`; `ResolveDispute`, D-10), since 2026-12-24 `retryDeclinedCapture` (`CAPTURE_PENDING`; `RetryDeclinedCapture`, OD-COM-003-03, FIX-COM-005 plan R-3), and since 2026-12-28 `requestKeptHoldCharge` (`CAPTURE_PENDING`; `ConfirmKeptHoldCharge` after an earlier charge that took nothing, FIX-COM-005 box 4; before one it is the arrow `requestCapture`). `preparePayment` (`CreatePayment`, D-13) creates the payment in `CREATED`.

### Payout

| From | Operation | To | Entry points (section 7) | Source and rule |
| --- | --- | --- | --- | --- |
| `NOT_ELIGIBLE` | `markPayoutEligible` | `ELIGIBLE` | `EvaluatePayoutEligibility` | Invariant 5: every eligibility input known and favourable under the release rule version (D-11) |
| `ELIGIBLE` | `placePayoutHold` | `HOLD` | `PlacePayoutHold`, `EvaluatePayoutEligibility` | The specification chain passes `HOLD` on the way to release (outline A-2 answered, D-12); OD-W6-07 placeholder: nothing releases automatically |
| `HOLD` | `requestPayoutRelease` | `RELEASE_PENDING` | `ReleasePayout` | OD-W6-07 placeholder: a person releases, never a job; eligibility re-evaluated at release (D-12) |
| `RELEASE_PENDING` | `confirmPayoutRelease` | `RELEASED` | `RecordPayoutStatus`, `ReleasePayout`, `ReconcilePayment` | A confirmed provider fact (invariant 6) |
| `RELEASE_PENDING` | `failPayoutRelease` | `FAILED` | `RecordPayoutStatus`, `ReleasePayout`, `ReconcilePayment` | A declined provider fact |
| `RELEASED` | `confirmPayoutPaid` | `PAID` | `RecordPayoutStatus`, `ReconcilePayment` | A confirmed provider fact (invariant 6) |
| `RELEASED` | `failReleasedPayout` | `FAILED` | `RecordPayoutStatus` | Added 2026-12-02 (owner decision, OD-COM-003-03; FIX-COM-002 Part 10): the provider reports that a released payout failed |
| `FAILED` | `retryPayoutRelease` | `RELEASE_PENDING` | `RetryFailedPayout` | Added 2026-12-02 (same decision): a person asks again, never a job; eligibility re-evaluated as at release |

Initial `NOT_ELIGIBLE`. Terminal: `PAID`. Amended 2026-12-02: `FAILED` is no longer terminal (the two rows above). Earlier text, superseded: "Terminal: `PAID`, `FAILED` (the specification gives `FAILED` no exit; `RetryFailedPayout` has no edge to run, OD-COM-003-03)."

The six section 16 jobs: `ProcessProviderWebhook` runs `RecordProviderEvent`, `ReconcilePayments` runs `ReconcilePayment`, `EvaluatePayouts` runs `EvaluatePayoutEligibility`; `ReleaseEligiblePayouts` is refused by `requestPayoutRelease` (a person only, OD-W6-07 placeholder); `RetryFailedPayout` has no edge (OD-COM-003-03); `SubscriptionRenewalProjection` is out of Wave 6 (W6-C7).

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them; none needs a migration.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-SVC-003 shape: pure functions of the loaded aggregate and explicit inputs. Each returns `{ change, transitions, ... }`: the root change to save under **the version it read** (the FIX-COM-001 compare-and-set; since the review a same-state change when the root does not move, D-22), one `TransitionRecord` per move (aggregate, operation, id, version read, from, to, and the provider fact's source kind and id where a fact caused it: closed values and ids only), and the child input to write, or throws having written nothing. No clock (instants are inputs), no database, imports only `@fixora/money`, `@fixora/platform-errors` and own modules (`sources.test.ts`). **Write order** for FIX-COM-002: save the root change first (its compare-and-set decides a race), then write the child under the version the save returned | Methods on aggregate classes; operations that save; the child first (then the root save needs the bumped version and a stale read is caught one statement later) | FIX-COM-002 loads, calls, saves in one transaction; FIX-COM-004 publishes from the records |
| D-2 | No transition service, no migration | Not built: FIX-COM-002 owns the command shape (FIX-SVC-003 D-2). **No migration**: the requirement allows one only for a missing transition record, and none is missing (the records are the return values; the facts are FIX-COM-001's rows). Every racing move is decided by the aggregate version (section 13): two confirmations of one capture both read version n, one save commits, the other is `VERSION_CONFLICT` (integration suite). The one race without a version, two `CreatePayment`s for one work order, is handed to FIX-COM-002 (section 8) | A partial unique index on the live payment of a work order now (FIX-SVC-003 D-6 did one; here no command creates payments yet) | FIX-COM-002 adds the index or a work-order lock with the first command that creates payments |
| D-3 | The machines are section 5, exactly | 8 payment rows, 6 payout rows, one operation per arrow (`completeRefund` names two arrows from two states). The test parser reads the block as drawn: `\->` branches from the state above whose text covers the backslash; an indented `->` branches from the state that precedes the arrow at the same column on the line above (`CAPTURED -> DISPUTED`); a line's own arrows chain. No business-plan state is added (D-17) | Reading the indented `-> DISPUTED` as continuing `REFUNDED` (the drawing places it under `CAPTURED`; the requirement names `CAPTURED -> DISPUTED`) | Each later edge arrives by dated amendment; the test reads amendments too |
| D-4 | Entry points (outline A-2) | A dispute is a provider object, so `openDispute` has the same three entry points as every provider move (review m7). Section 3 column 4: every move is reached through a named section 7 command. A provider-backed move has three entry points: `RecordProviderEvent` (a webhook, invariant 3 deduplicates it first), the command whose own provider call returned a confirmed or declined answer, and `ReconcilePayment` (the provider's state read back). `AUTH_FAILED`, `CAPTURE_PENDING -> CAPTURED`, both refund moves, `DISPUTED` and the payout's provider moves are provider facts, never a person's command alone | Mapping a move to a job directly (jobs run commands, section 16) | FIX-COM-002 wires each command; FIX-COM-004 maps consumed events to commands |
| D-5 | Provider facts (invariant 6; section 17; Constitution section 23) | Every move into `AUTHORIZED`, `AUTH_FAILED`, `CAPTURED`, `PARTIALLY_REFUNDED`, `REFUNDED`, `DISPUTED`, `RELEASED`, `FAILED` and `PAID`, and the confirmed hold of an adjustment and a dispute's resolution, takes a `ProviderFact`: `outcome` `CONFIRMED`, `DECLINED` or `UNKNOWN`; for a confirmed or declined fact a `source` of kind `PROVIDER_EVENT` (the recorded `provider_events` row id), `PROVIDER_RESPONSE` (the provider's reference from the port's answer to Fixora's own call) or `RECONCILIATION` (the reconciliation item whose provider read established it), the instant it occurred, and optionally the provider's reference and amount. **An `UNKNOWN` outcome never moves anything** and a confirming move given anything but `CONFIRMED` (or a failing move anything but `DECLINED`) refuses with `COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED`, `details.reconciliation_required` true: the state stays pending and FIX-COM-002 opens a reconciliation item (OD-W6-25). A source of any other kind (a person's or a client's say-so) is `COMMERCE_PROVIDER_FACT_REQUIRED`. A fact reporting an amount other than the one the move records is `COMMERCE_AMOUNT_NOT_ALLOWED` (`PROVIDER_AMOUNT_MISMATCH`): ambiguity fails closed. The rules check the fact's shape; that the fact really came from the provider is the port's and the webhook verifier's (FIX-COM-006) | A timeout treated as declined (a hold may exist); a staff "mark captured" (invariant 6) | FIX-COM-006 builds facts from webhooks and port answers; OD-W6-24 defines the unknown-outcome protocol |
| D-6 | Authorization (OD-W6-03, OD-W6-04 A, OD-W6-18 A) | `requestAuthorization(payment, { actor, approvedPrice })` from `CREATED`: the actor is the payment's payer (`PERSON` with the payer's user id; anyone else is `COMMERCE_ACTOR_NOT_PERMITTED`), the approved price `{ scopeVersionId, amount }` is the one Service Execution returns for the confirmed scope version (positive, the payment's currency). It returns the hold to ask the provider for. `confirmAuthorization` takes the same approved price again (Commerce stores no pending hold; the provider-call record is OD-W6-24's) and returns the first authorization row (sequence 1: the database numbers it); `failAuthorization` writes nothing but the state. Work does not wait for authorization (OD-W6-03 placeholder; no Service Execution consumer here) | A job or consumer authorizing on `SCOPE_CONFIRMED` without the homeowner (OD-W6-18 A gives the act to the homeowner) | FIX-COM-002 `AuthorizePayment`; FIX-HO-013 |
| D-7 | The hold rises (OD-W6-03) | `prepareAuthorizationAdjustment` and `confirmAuthorizationAdjustment` in `AUTHORIZED` only, by the payer: the approved price of a scope version **not already held**, strictly **higher** than the latest hold, same currency. The payment stays `AUTHORIZED` throughout (no specification state for a pending adjustment; the earlier hold is still the one the provider confirmed, so the state is true); a confirmed raise appends the next numbered authorization row; an unknown or declined raise writes nothing and the earlier hold stands. **An approved price equal to or lower than the latest hold is refused** (`HOLD_NOT_RAISED`): the founder decided the hold rises; equal or lower is not decided (OD-COM-003-02). Until a raise for the current approved scope version is confirmed, capture is refused (D-8) | A second state machine for adjustments; lowering the hold (undecided) | FIX-COM-002 `AdjustAuthorization` on the homeowner's approval |
| D-8 | Capture (OD-W6-03 option D; OD-COM-001-01 placeholder; hand-off 2) | `requestCapture(payment, { actor, authorizations, currentApprovedPrice, amount })` from `AUTHORIZED`: the actor is a `PERSON` (a job is `COMMERCE_ACTOR_NOT_PERMITTED`: no automatic capture; which person may is FIX-COM-005's), the **latest** hold must be for the current approved scope version at exactly its price (`HOLD_NOT_CURRENT`: a raise still pending or declined, or a newer approval not yet held), and the amount must equal it (`CAPTURE_NOT_HELD_PRICE`). `confirmCapture` from `CAPTURE_PENDING` on a confirmed fact, only when no capture is recorded (`CAPTURE_ALREADY_RECORDED`), returns the capture of exactly the latest hold's amount and names that hold, so the fee is taken on the latest hold's scope version (hand-off 2). A capture before authorization, a second capture, a partial capture and a capture above the hold are refused | Partial or repeated captures (OD-COM-001-01) | FIX-COM-002 `CapturePayment`, then the fee split from the hold `confirmCapture` names |
| D-9 | Refunds (OD-W6-06 placeholder; hand-off 3) | `prepareRefund` in `CAPTURED` or `PARTIALLY_REFUNDED`, by a `PERSON` only (nothing automatic): positive, the payment's currency, and the requested and completed refunds plus this one never above the captured amount (`REFUND_EXCEEDS_REFUNDABLE`). `completeRefund` on a confirmed fact for a `REQUESTED` refund of this payment: from `CAPTURED` it moves to `PARTIALLY_REFUNDED`; from `PARTIALLY_REFUNDED` it moves to `REFUNDED` when the completed total reaches the captured amount and otherwise stays (no move, the completion only). **A single refund of the whole capture from `CAPTURED` is refused at request** (`FULL_REFUND_FROM_CAPTURED`), because section 5 has no `CAPTURED -> REFUNDED` arrow and passing through `PARTIALLY_REFUNDED` for a full refund would record a move that did not happen (OD-COM-003-01, recommended amendment). A declined or unknown refund outcome leaves the refund `REQUESTED` and reaches reconciliation (FIX-COM-001 D-10: no refund failure status exists or is invented) | Two records `CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED` for one refund (a fabricated history entry); an invented `CAPTURED -> REFUNDED` row | The lead adopts OD-COM-003-01 by amendment: one row and one test change |
| D-10 | Disputes (OD-W6-13 open) | `openDispute` from `CAPTURED` only, on a confirmed provider fact: positive amount, not above the captured amount (`DISPUTE_EXCEEDS_CAPTURED`). `resolveDispute` records the resolution of an `OPENED` dispute of this payment on a provider fact; **the payment stays `DISPUTED`** (no arrow leaves it; the outcome and what follows are counsel's and the founder's, OD-W6-13, OD-COM-003-03). A dispute on a `PARTIALLY_REFUNDED` payment has no arrow and is refused; FIX-COM-002 records the provider event and opens a reconciliation item | A dispute from any captured state (no arrow) | An amendment when OD-W6-13 decides |
| D-11 | Payout eligibility (invariant 5; OD-W6-07) | **The release rule's shape is provisional (review m5):** OD-W6-07 and FD-10 are undecided, including what the review period runs from; the shape is replaced when they are decided, and no field presuming the answer is added. `evaluatePayoutEligibility(payout, facts, rule, now)` returns `{ eligible, reasons, rule }` and `markPayoutEligible` refuses with `COMMERCE_PAYOUT_NOT_ELIGIBLE` (`details.reasons`, a closed list in fixed order) unless every reason is absent. **Inputs, each `null` when unknown** (and unknown is never eligible): the payout's own payment, refunds and disputes (Commerce: the payment `CAPTURED`, no refund recorded, no dispute); the work completion fact (`{ completedAt }` or `NOT_COMPLETED`, from `WORK_COMPLETED`); the customer sign-off fact (`{ signedOffAt }` or `NOT_SIGNED_OFF`); an open claim (`boolean`, Trust & Risk); a risk hold (`boolean`, Trust & Risk); the payee active (`boolean`); and the **release rule**, the versioned governed configuration (ADR-0010) FIX-COM-002 reads and passes in: `{ policyName, policyVersion, requireCustomerSignoff, reviewPeriodSeconds }`. The review period runs from the completion instant (FD-10's question: "how long after completion"). **No rule exists today, so nothing is eligible** (`RELEASE_RULE_UNCONFIGURED`): no window, no sign-off requirement and no default is assumed (OD-W6-07, FD-10); Development tests use a test rule. A refund on the payment (apportionment is OD-W6-06) or any dispute blocks | Eligible by default when no rule exists; a window constant; treating `null` as "none" | FIX-COM-002 reads the rule and the facts; the founder's values arrive as a rule version |
| D-12 | Payout moves | `markPayoutEligible` then `placePayoutHold` (the chain passes `HOLD`; FIX-COM-002 runs both in `EvaluatePayoutEligibility`, two records). `requestPayoutRelease` from `HOLD`: a `PERSON` only (`ReleaseEligiblePayouts` is refused: nothing releases automatically, OD-W6-07 placeholder) and **eligibility re-evaluated with fresh facts** (a claim or hold that arrived while held blocks; the payout stays `HOLD`). `confirmPayoutRelease` (optionally writing the provider's payout reference once), `failPayoutRelease`, `confirmPayoutPaid` on provider facts (D-5). A risk hold or claim after release is not modelled: no arrow leaves `RELEASE_PENDING` or `RELEASED` except to `RELEASED`, `FAILED` and `PAID` | Skipping `HOLD` (changes section 5); a job releasing | The founder's release schedule (OD-W6-07 option B) as a later rule |
| D-13 | One live payment per work order (hand-off 1) | `preparePayment(input, paymentsOfWorkOrder)` refuses with `COMMERCE_LIVE_PAYMENT_EXISTS` while any payment of the work order is in a state other than `AUTH_FAILED`: a declined card leads to a new payment (`AUTH_FAILED` is terminal); after a capture, refund or dispute no second payment is decided | A new payment after any terminal state (undecided) | The race guard of D-2 |
| D-14 | Actors | **Review m4:** `requestCapture` and `prepareRefund` also refuse the payment's payer (OD-W6-03 option D names a staff member; fail closed); that the person is staff with a recent sign-in is a FIX-COM-005 acceptance item. `{ kind: 'PERSON', userId }` (a signed-in person acting in their own name) or `{ kind: 'JOB', job }` (a section 16 job). A **relationship discriminator, not a role** (ADR-0012 R2/R6; FIX-SVC-003 D-9): the payer is compared to `payments.payer_user_id`; "a person, not a job" is all the capture, refund and release rules check. Who the person may be (staff, a sign-in within 15 minutes, OD-W6-08) is FIX-COM-005's and FIX-COM-002's authorization. **The actor is checked before the state**, so a wrong actor learns nothing about the state (FIX-SVC-003 review m5b) | Roles in the domain | FIX-COM-002 maps `COMMERCE_ACTOR_NOT_PERMITTED` to the non-participant answer |
| D-15 | Errors | Unchanged in number after the review; the closed precondition list gains `PROVIDER_REFERENCE_MISMATCH` (the first review's `PROVIDER_TIME_BEFORE_REQUEST` was removed by the second, D-26; `DISPUTE_NOT_OPEN` went with D-27, a repeated resolution being already applied), and `details.reconciliation_required` marks every provider-path refusal (D-24). Nine codes, owner `FIX-COM-003`, list `COMMERCE_RULE_ERRORS`: `COMMERCE_INVALID_STATE_TRANSITION` (409; `details` aggregate, from, operation), `COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE` (409; `details` operation, state), `COMMERCE_PRECONDITION_NOT_MET` (409; `details.precondition`, closed list), `COMMERCE_ACTOR_NOT_PERMITTED` (403), `COMMERCE_PROVIDER_FACT_REQUIRED` (409), `COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED` (409; `details` required, outcome, `reconciliation_required`), `COMMERCE_AMOUNT_NOT_ALLOWED` (409; `details.rule`, closed list), `COMMERCE_PAYOUT_NOT_ELIGIBLE` (409; `details.reasons`), `COMMERCE_LIVE_PAYMENT_EXISTS` (409). Messages are fixed text; `details` hold closed values only, never an id or an amount. A malformed argument is a `TypeError` | | FIX-COM-002 lists them in the API contract |
| D-16 | Financial state apart from service state (invariant 4) | No rule reads or writes a work-order state: Service Execution reaches the rules only as facts (an approved price, a completion instant, a sign-off instant). `sources.test.ts` refuses a work-order state name, a `WorkOrderState` type or any Service Execution import in the rules, and no rule returns anything for another domain to apply | Reading `work_orders.state` through a port | FIX-COM-004's consumers turn events into facts |
| D-17 | `SETTLED` and `REVERSED` (outline A-1) | **No amendment now.** `SETTLED` (business plan 9.5) is the provider's settlement of a capture into the payee's account, a provider fact under invariant 1 that no Fixora workflow step waits on in Wave 6; a reconciliation reads it. `REVERSED` (9.6) is a payout taken back after payment; recovery after payout is undecided (FD-11 F-6), so a state for it would invent the rule. Each needs an amendment only when its rule is decided (OD-COM-003-03). `PAYMENT_METHOD_READY`, `NOT_READY` and `PENDING` map onto `CREATED`, `NOT_ELIGIBLE` and `RELEASE_PENDING` and need nothing | Adding either state now | Recorded in the dated amendment (D-18) |
| D-18 | Specification note | A dated amendment of 2026-11-24 in `docs/04-domains/07-commerce.md` records D-3 (the arrows read as drawn), the D-4 mapping, D-5, D-7, D-9 and D-17 as decisions of this requirement, and adds **no arrow** (a test holds the amendments' arrows to none) | Editing section 5 | |
| D-19 | Observability | The rules log and count nothing (FIX-SVC-003 D-15) | | |
| D-20 | Turbo | `turbo.json` adds this plan (`plan-table.test.ts` reads it) and the Service Execution specification (`sources.test.ts` reads its work-order states) to the domain's test inputs, so a change re-runs the tests instead of replaying them from the cache | | |
| D-21 | Minted changes and the from-state (review M3) | Every root change an operation returns is frozen and registered in a module-private `WeakSet` (`changes.ts`, the FIX-ENG-003 pattern) and names its `from` state. `savePayment` and `savePayout` refuse an unminted change (a hand-made one, a copy, an altered one) with a `TypeError` before any statement, and their compare-and-set adds `AND state = $5`, so a minted change computed from a misread aggregate is `COMMERCE_WRITE_CONFLICT` with nothing written. The FIX-COM-001 repository suites mint their persistence probes through `minted.test-support.ts` (test-only, excluded from the build); `sources.test.ts` forbids any reference to it, and to `mintChange` outside the operations, in production code. No migration | A database trigger on legal edges (duplicates the table in SQL, FIX-SVC-003 D-11) | FIX-COM-002 saves exactly what the operations return |
| D-22 | Every operation saves the root under the version read (review M4) | Every payment operation returns a minted `change` carrying the root version read; **`savePayment` and `savePayout` compare the change's own `version`** (second review m-4: the separate `expectedVersion` field was dropped, nothing read it). One that moves no state (`prepareAuthorizationAdjustment`, `confirmAuthorizationAdjustment`, `prepareRefund`, `completeRefund` when it leaves the payment `PARTIALLY_REFUNDED`, `resolveDispute`) returns a same-state change, so the save bumps the root by compare-and-set and every decision taken from the children read (the refundable total, the latest hold) is protected by the root version. **Write order for FIX-COM-002:** read the root, then its children, in one transaction; save `change` under the root version read; then write each child under the version the save returned. Proven by two integration races (two partial refunds whose sum exceeds the capture; a refund racing a dispute) | Relying on the child write's own compare-and-set alone (it holds, but the order would be a convention) | |
| D-23 | The provider amount is mandatory on a money confirmation (review M1) | `confirmAuthorization`, `confirmAuthorizationAdjustment`, `confirmCapture`, `completeRefund`, `openDispute`, `confirmPayoutRelease` and `confirmPayoutPaid` need `fact.amount`: none is `COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED` (`missing: AMOUNT`, `reconciliation_required`); another than the amount asked is `PROVIDER_AMOUNT_MISMATCH`. The row records the provider's amount. The amount asked for a hold is still supplied by the caller (Commerce stores no pending hold): **persisting the asked hold belongs to OD-W6-24's provider-call record** (hand-off) | Trusting the caller's re-supplied price when the provider names none | |
| D-24 | Every refusal on a provider path asks for reconciliation (review M2) | The operations that apply a provider fact run inside `onProviderPath`: any stable refusal (a state, precondition, amount or fact refusal) carries `reconciliation_required: true`, because the provider has acted and Fixora has not followed. A `TypeError` (the caller's bug) passes through. Pinned by one table-driven test over every provider-path operation (`provider-path.test.ts`) | Flagging only fact refusals | FIX-COM-002 opens a reconciliation item on any of them |
| D-25 | Provider object check (review m3; the m1 clock check withdrawn by D-26) | `confirmPayoutRelease` and `confirmPayoutPaid` refuse a fact naming another payout object than the recorded one (`PROVIDER_REFERENCE_MISMATCH`). On the provider path, so it asks for reconciliation | | |
| D-26 | Which clock each row time is (second review MJ-1, lead ruling) | **The two clocks are never compared.** Every row time a confirmation writes is `appliedAt`, the time Fixora applies the fact, from the caller's clock (the same clock as `requestedAt`): `payment_authorizations.authorized_at` (`confirmAuthorization`, `confirmAuthorizationAdjustment`), `payment_captures.captured_at` (`confirmCapture`), `refunds.completed_at` (`completeRefund`), `disputes.opened_at` (`openDispute`), `disputes.resolved_at` (`resolveDispute`). The payout confirmations write no row time (`payouts.state_changed_at` is the database's `now()`). So the CHECKs `completed_at >= requested_at` and `resolved_at >= opened_at` hold by construction, and an `appliedAt` before the request or the opening is the caller's `TypeError`, not a business refusal. The provider's `occurredAt` travels only on the transition record's `fact` as the provider's statement. No FIX-COM-001 column is documented as the provider's time except `provider_events.occurred_at`, which is not repurposed; durable storage of the provider's time for a synchronous answer is a FIX-COM-006 acceptance item | Comparing with a tolerance (a clock skew rule nobody decided); storing the provider's time in the row times (two clocks in one ordering) | |
| D-27 | A fact already applied (second review m-2) | A provider-path operation returns `{ outcome: 'ALREADY_APPLIED' }` (no change minted, no reconciliation flag) when the record already shows the fact: a hold of that scope version, a capture, a completed refund or a dispute with the same provider reference and amount; a resolved dispute; an `AUTH_FAILED` payment for a decline; a payout `RELEASED` or `PAID` (release) or `PAID` (payment) with the payout's own reference and amount; a `FAILED` payout for a decline. A different reference or amount in that state still refuses with the flag. The check is on the recorded row, so a late webhook after a later move (a capture confirmed again after a refund) is also already applied. Every applied result carries `outcome: 'APPLIED'` | A distinct error code (an error invites a retry or a reconciliation item) | FIX-COM-002 acknowledges it and writes nothing |

## 5. Invariants and where each is enforced

| Invariant | Pure rule (this requirement) | Database (FIX-COM-001) |
| --- | --- | --- |
| 1 Provider authoritative for settlement facts; Fixora for its workflow | Provider-backed moves only from a `ProviderFact` (D-5); a fact's amount must equal the recorded one; no settlement state (D-17) | Provider references opaque, written once |
| 2 Externally mutating operations idempotent | Every operation is a pure function of what was read: the same inputs give the same change, and a replayed confirmation after the move is refused by the table (the state moved) and by `CAPTURE_ALREADY_RECORDED`; the operation key is FIX-COM-002's | `aggregate_operations` |
| 3 Webhook ids deduplicated before processing | A `PROVIDER_EVENT` source names the recorded event row, which exists only once | `(provider, provider_event_id)` unique |
| 4 Financial state separate from service state | D-16; `sources.test.ts` | No column or key into `service` |
| 5 Payout eligibility | D-11, D-12: every input known and favourable, the release rule configured, re-checked at release | One payout per share; payout = share less processing fee |
| 6 No direct captured or paid state | D-5: `CAPTURED`, `REFUNDED`, `RELEASED`, `PAID` (and every provider-backed move) only from a confirmed fact; a person's capture or release only reaches the pending state | Since the review (D-21): `savePayment` and `savePayout` take only a change an operation minted (a `TypeError` before any statement otherwise) and apply it only while the row is still in the change's `from` state (`AND state = $5`; otherwise `COMMERCE_WRITE_CONFLICT`). No trigger: the repositories are domain-private |
| AC-2 capture rules | D-8: before authorization (table), second (table and `CAPTURE_ALREADY_RECORDED`), above or below the hold (`CAPTURE_NOT_HELD_PRICE`); refund above captured (`REFUND_EXCEEDS_REFUNDABLE`) | Capture held to the approved price at the fee (`platform_fees_capture_fkey`) |
| Concurrency (section 13) | Every change carries the version read | Compare-and-set on both roots; child writes bump the root version |

## 6. Acceptance criteria mapped to tests

All tests are under `domains/commerce/src`.

| Criterion | Test |
| --- | --- |
| AC-1 Every specified transition has an operation and a passing test; every unspecified one is refused with a stable code | `domain/state-machines/machines.test.ts`: the parsed section 5 arrows (8 and 6) equal each table's (from, to) pairs; the amendments add none; every (state, operation) pair of both machines driven through the real operation with context that satisfies every other rule (9 x 9 payment, 7 x 6 payout), legal exactly where a row exists and otherwise `COMMERCE_INVALID_STATE_TRANSITION`; every (from, to) pair legal or refused; initial and terminal sets; `plan-table.test.ts` (rows and entry points; every entry point a section 7 command) |
| AC-2 A capture before authorization, a second capture and a refund above the captured amount are refused | `invariants.test.ts` ("capture rules" block) and `payment-operations.test.ts` |
| AC-3 An unknown provider outcome cannot reach `CAPTURED`, `REFUNDED`, `RELEASED` or `PAID` | `invariants.test.ts` (invariant 6 block: every provider-backed operation given `UNKNOWN`, `DECLINED` where confirming, a non-provider source, a malformed fact; nothing returned) |
| AC-4 A payout with any eligibility input missing or adverse is not eligible | `payout-eligibility.test.ts`: every input set to each unknown and adverse value with all others favourable gives exactly its reason; every one of the 2^n combinations of favourable or adverse is eligible only when all are favourable; no rule is never eligible; the review period boundary; re-evaluation at release |
| Invariant 4 | `sources.test.ts` |
| Concurrency and composition with the repositories | `infrastructure/repositories/state-machine-rules.integration.test.ts` on real PostgreSQL: the payment from `CREATED` to `REFUNDED` and the payout from `NOT_ELIGIBLE` to `PAID` through the operations and the FIX-COM-001 repositories; two confirmations of one capture race (exactly one wins); a stale change refused with nothing written |
| Stable errors | `domain/errors/commerce-rule-errors.test.ts` |

Break-by-hand: section 10.

## 7. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W6-03 (decided) | Hold on site, rises on approved extra work, a person charges in the alpha | Applied: D-6, D-7, D-8 |
| OD-W6-06 (open) | Refund and cancellation rules | Placeholder applied: refunds by a person only, nothing automatic, never above the captured amount (D-9) |
| OD-W6-07 (open) | Review window, payout eligibility and release | Placeholder applied: no rule, no window and no sign-off requirement assumed; nothing is eligible until a rule version exists; release by a person only; an open claim, dispute or hold always blocks (D-11, D-12) |
| OD-W6-13 (open) | Dispute outcome | `DISPUTED` has no exit; a resolution is recorded and the payment stays `DISPUTED` (D-10) |
| OD-COM-001-01 (open) | May a capture differ from the approved price | Placeholder applied: capture exactly the latest hold of the current approved scope version (D-8) |
| **OD-COM-003-01 (new; lead, specification amendment)** | May section 5 gain `CAPTURED -> REFUNDED` for a single refund of the whole capture | Refused at request (`FULL_REFUND_FROM_CAPTURED`); a full refund is possible only as two or more partial refunds. **Recommendation:** adopt the arrow by dated amendment (a mechanical gap: refunds of the whole amount are plainly intended by `REFUNDED`); one table row and one test expectation change |
| **OD-COM-003-02 (new; founder)** | An approved scope change whose price is equal to or lower than the current hold | Refused (`HOLD_NOT_RAISED`), so capture stays refused (`HOLD_NOT_CURRENT`) and the case reaches a person. Options: (A) an equal price re-uses the hold for the new scope version (an authorization row with no provider call); (B) a lower price captures only the new price (needs OD-COM-001-01 B or C); (C) a lower price is a new scope version the homeowner approves and the hold is released and re-taken |
| **OD-COM-003-03 (new; founder with counsel for disputes)** | States the specification gives no exit or no source: a declined capture (`CAPTURE_PENDING` stays; section 9 has `PAYMENT_CAPTURE_FAILED` but no state), a refund the provider declines (stays `REQUESTED`), a refund the provider completes after the payment became `DISPUTED` (refused, reconciliation; review m2), a dispute after a partial refund (refused), a dispute's outcome (`DISPUTED` stays), a failed payout's retry (`FAILED` is terminal; `RetryFailedPayout` has nothing to run), a payout reversed after payment (`REVERSED`, FD-11 F-6), settlement (`SETTLED`) | Each case stays in its state with a stable refusal and reaches a person through a reconciliation item (OD-W6-08, OD-W6-25); nothing is force-set. Each new arrow is a dated amendment with its decided rule |

Registered in `docs/execution/wave-6/founder-decisions-needed.md`. Nothing is invented.

## 8. Hand-offs

- **FIX-COM-002 (commands), written into its requirement as dated acceptance items (review m6):** authorize the actor before calling a rule (the rules check the actor before the state, but the route's non-participant answer must come first); read the root, then its children, in one transaction, save the minted `change` (the save compares the change's own version), then each child under the version the save returned (D-22); read the approved price of the current approved scope version through the Service Execution port and pass it to `requestAuthorization`, `confirmAuthorization`, the adjustment operations and `requestCapture`; after `confirmCapture`, compute the fee split from the hold `confirmCapture` names with the active fee policy version, failing closed without one (OD-W6-05); **any refusal on a provider path (`details.reconciliation_required`) records the fact and opens a reconciliation item** (OD-W6-25), never a blind retry (OD-W6-24); `ALREADY_APPLIED` is acknowledged with nothing written; a `VERSION_CONFLICT` or `COMMERCE_WRITE_CONFLICT` on a provider path re-reads and re-runs the rule or opens a reconciliation item, and the fact is never dropped (the from-state conflict carries `details.conflict: 'STATE_CHANGED'`); pass Fixora's clock as `appliedAt` (D-26); the one-live-payment race guard (D-2, D-13: migration `0055` has only the non-unique `payments_work_order_idx`, so a partial unique index on `payments (work_order_id) WHERE state <> 'AUTH_FAILED'` or a work-order lock); read the payout release rule (OD-W6-07) and the eligibility facts and pass `null` for anything it cannot read; run `markPayoutEligible` then `placePayoutHold` in `EvaluatePayoutEligibility`; re-read the facts for `ReleasePayout`.
- **The provider-call record (OD-W6-24, built by FIX-COM-006 or FIX-COM-002):** persists the amount asked for each hold, raise, capture and refund, so a confirmation is checked against the recorded ask rather than a re-supplied one (D-23).
- **FIX-COM-004 (events and consumers):** publish from the `TransitionRecord`s; turn `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, `CLAIM_OPENED`, `CLAIM_CLOSED` and `ELIGIBILITY_BLOCK_CREATED` into the facts of D-11 and re-run `EvaluatePayoutEligibility`; never set a state.
- **FIX-COM-005 (authorization), as a dated acceptance item:** the capturing, refunding and releasing person is staff with the money-action sign-in (two factors, within 15 minutes, OD-W6-08); the rules already refuse a job and the payer (D-14); whether a second person confirms stays open.
- **FIX-COM-006 (provider port), as a dated acceptance item:** the provider's own time of a fact is stored durably in its event record (D-26; the rows hold Fixora's applied time); a duplicate delivery of an applied fact is `ALREADY_APPLIED` (D-27); provider facts are built only by the port (verified webhooks, the port's answers, reconciliation reads), as a branded fact type the rules accept, with a test-only builder; an ambiguous answer is `UNKNOWN`; every money confirmation carries the provider's amount (D-23). **Branding is handed off, not built here:** the minting authority is the webhook verifier and the port, which do not exist yet; a mint function with no legitimate production caller would either be unrestricted (worthless) or locked by a scan to a path FIX-COM-006 has not designed.
- **The Wave 6 run sheet (FIX-VS-007), a note only:** one person cannot be both the paying homeowner and the staff operator in a test run (D-14: the payer is refused as the capturing or refunding person).
- **The requirement that decides OD-COM-003-01, 02 or 03:** adds its arrow by dated amendment; `machines.test.ts` then holds the table to it.

## 9. Validation (real numbers)

Re-run after the second review round on the branch head (`origin/main` at `ea1b3792` merged in), with local PostgreSQL 16 (`fixora_test_com003`). No migration, so no placeholder number and no local rename.

| Check | Result |
| --- | --- |
| `pnpm build` | 54 of 54 tasks successful |
| `pnpm lint` | 89 of 89 tasks successful; one pre-existing warning in `homeowner-web`, untouched |
| `pnpm format:check` | all files pass |
| `pnpm typecheck` | 87 of 87 tasks successful |
| `pnpm test:architecture` | 31 tests passed (unchanged) |
| `pnpm run contracts:validate` | OK, 214 operations, unchanged |
| `pnpm run test:contract` | 46 of 46 tasks successful; Commerce contract 1 file, 4 tests (unchanged) |
| `pnpm run events:validate` | OK, 180 catalogued event types, 88 registered contracts, unchanged |
| `pnpm run db:validate` | OK, 61 migrations (0001..0061), unchanged |
| `check-planning-docs.mjs` | OK (147 files) |
| `pnpm run workspace:test` | 1424 of 1424 passed |
| Whole unit step (`pnpm exec turbo run test --concurrency=1`) | 78 of 78 tasks successful; `tests/architecture` library 219 tests (re-run with `--force`: 219 passed) |
| `domains/commerce` unit | 18 files, 420 tests after the second review (403 after the first; 9 files, 62 tests on `main`) |
| `domains/commerce` integration (real PostgreSQL) | 5 files, 66 tests (4 files, 58 on `main`; the FIX-COM-003 suite 8 tests: both machines end to end, the racing capture confirmation, two racing over-refunds, a refund racing a dispute, the from-state check, each race 5 rounds) |
| `packages/money` unit | 5 files, 50 tests (unchanged) |
| Not run | the repository-wide `pnpm test:integration` and `pnpm test:e2e` (other lanes share the cluster; CI runs them); PostgreSQL 18 (CI runs it); `bundles:check` (no client touched) |

**Pins.** None moved: no route, operation, permission, policy, retention class, event, migration or architecture rule is added. `COMMERCE_ERRORS` (FIX-COM-001, 7 codes) is unchanged; `COMMERCE_RULE_ERRORS` holds 9, pinned by its own test. `transaction-required.test.ts` still walks 33 repository methods. `turbo.json` gains two test inputs for `@fixora/domain-commerce`.

## 10. Break-by-hand record

Each rule was broken once by a scripted one-edit mutation of the named file. The named suite was run and failed, and the file was restored; the working tree matched its pre-round state after every round.

- **First round (rows 1 to 47):** 47 of 47 caught after two fixes. Row 33 was re-pointed after Prettier reflowed the plan table. Row 40 was missed at first, because its test compared the table with itself; the expectation is now written out in the test.
- **First review (rows 48 to 64, I-1):**
  - Row 49 was dropped as an equivalent mutant.
  - I-1 was run by hand against the integration suite.
- **Second review (rows 65 to 72, I-2; rows 39 and 61 replaced):**
  - Row 39 now breaks the already-applied resolution. Its old rule, `DISPUTE_NOT_OPEN`, became unreachable and was removed.
  - Row 61 now breaks the Fixora-clock check of D-26. The `PROVIDER_TIME_BEFORE_REQUEST` rule it used to break was withdrawn.
  - Rows 8, 27, 37, 46, 47, 52 and 59 were re-pointed at the refactored code.
  - I-2 was run by hand against the integration suite.
- **Final run on the head:** 71 of 71 scripted rows caught, plus I-1 and I-2.

| # | Rule broken | Suite that failed |
| --- | --- | --- |
| 1 | Row CAPTURED -> DISPUTED removed | `machines`, `plan-table` |
| 2 | Invented row CAPTURED -> REFUNDED (OD-COM-003-01) | `machines` |
| 3 | DISPUTED no longer terminal | `machines` |
| 4 | A refused pair turned into a silent move (moveTarget) | `machines` |
| 5 | UNKNOWN outcome no longer refused as not established (section 17) | `invariants` |
| 6 | The opposite outcome establishes the move | `invariants` |
| 7 | A non-provider source accepted (invariant 6) | `invariants` |
| 8 | A provider amount mismatch ignored (invariant 1) | `invariants`, `provider-path` |
| 9 | A job may press charge (OD-W6-03 option D) | `machines`, `payment-operations` |
| 10 | Capture amount not held to the hold (OD-COM-001-01) | `invariants` |
| 11 | Capture of a scope version not held allowed | `payment-operations` |
| 12 | A second capture recorded (CAPTURE_ALREADY_RECORDED removed) | `invariants` |
| 13 | Refund above the captured amount allowed | `invariants` |
| 14 | Requested refunds not counted against the refundable amount | `invariants` |
| 15 | A full refund from CAPTURED allowed (OD-COM-003-01) | `payment-operations` |
| 16 | A refund that does not finish moves PARTIALLY_REFUNDED to REFUNDED | `machines` |
| 17 | An equal price counts as a raised hold (OD-COM-003-02) | `payment-operations` |
| 18 | A scope version already held may be held again | `payment-operations` |
| 19 | Any person may authorize (OD-W6-18 option A) | `payment-operations` |
| 20 | One-live-payment rule removed (D-13) | `payment-operations` |
| 21 | No release rule counts as configured (OD-W6-07) | `payout-eligibility` |
| 22 | An unknown claim status counts as no claim | `payout-eligibility` |
| 23 | Review period ignored | `payout-eligibility` |
| 24 | Sign-off requirement ignored | `payout-eligibility` |
| 25 | A recorded refund does not block a payout | `payout-eligibility` |
| 26 | A payment not captured does not block a payout | `payout-eligibility` |
| 27 | A job may release a payout (OD-W6-07) | `payout-eligibility` |
| 28 | Release without re-evaluating eligibility | `payout-eligibility` |
| 29 | An inactive payee does not block a payout | `payout-eligibility` |
| 30 | A work-order state named in a rule (invariant 4) | `sources` |
| 31 | A rule imports another domain | `sources` |
| 32 | A state literal assigned outside the tables | `sources` |
| 33 | A plan row changed | `plan-table` |
| 34 | An entry point dropped from the code | `plan-table` |
| 35 | An arrow removed from specification section 5 | `machines` |
| 36 | The state checked before the actor (requestAuthorization) | `payment-operations` |
| 37 | A transition record carries the provider reference | `invariants` |
| 38 | A dispute above the captured amount allowed | `payment-operations` |
| 40 | A raised hold allowed once captured | `machines` |
| 41 | The change carries a version other than the one read | `invariants` |
| 42 | A malformed release rule name accepted | `payout-eligibility` |
| 43 | Raw minor-unit arithmetic in a rule (ADR-0018) | `sources` |
| 44 | An open dispute does not block a payout | `payout-eligibility` |
| 45 | A risk hold does not block a payout | `payout-eligibility` |
| 46 | A declined authorization moves without its fact (fact required removed in failAuthorization) | `invariants` |
| 47 | A payout released on an unknown outcome (confirmPayoutRelease) | `invariants` |
| 48 | A confirmation without a provider amount accepted (review M1) | `provider-path` |
| 50 | A payout confirmation without a provider amount accepted (review M1) | `provider-path` |
| 51 | A provider-path refusal no longer asks for reconciliation (review M2) | `provider-path`, `invariants` |
| 52 | openDispute leaves the provider path (review M2) | `provider-path` |
| 53 | savePayment no longer requires a minted change (review M3) | `repository-minting` |
| 54 | savePayout no longer requires a minted change (review M3) | `repository-minting` |
| 55 | A minted change is no longer frozen (review M3) | `payment-operations` |
| 56 | The save no longer checks the from-state (review M3) | `sources` |
| 57 | A production source mints a change outside the operations (review M3) | `sources` |
| 58 | Production code names the test-only minting helper (review M3) | `sources` |
| 59 | A same-state change carries a version other than the one read (review M4, m-4) | `payment-operations` |
| 60 | A same-state change moves the state (review M4) | `machines`, `payment-operations` |
| 62 | A paid fact naming another payout object applied (review m3) | `provider-path` |
| 63 | The payer may charge their own payment (review m4) | `payment-operations` |
| 64 | openDispute entry points narrowed again (review m7) | `plan-table` |
| 39 | A repeated dispute resolution refused instead of already applied (m-2) | `provider-path`, `payment-operations` |
| 61 | An applied time before the request accepted (MJ-1, Fixora clock) | `provider-path` |
| 65 | The capture row time taken from the provider clock (MJ-1) | `invariants` |
| 66 | The refund completion time taken from the provider clock (MJ-1) | `provider-path`, `payment-operations` |
| 67 | failAuthorization leaves the provider path (m-1) | `provider-path` |
| 68 | The payout provider moves leave the provider path (m-1) | `provider-path` |
| 69 | A capture already applied refused as a mismatch (m-2) | `provider-path`, `invariants` |
| 70 | Already applied ignores the provider reference (m-2) | `provider-path`, `invariants` |
| 71 | A payout already paid ignores reference and amount (m-2) | `provider-path` |
| 72 | A repeated decline refused instead of already applied (m-2) | `machines`, `provider-path` |
| I-1 | `savePayment` no longer checks the from-state (review M3), integration | `state-machine-rules.integration` ("a minted change is applied only to a row still in its from-state") |
| I-2 | The from-state conflict loses its `details.conflict` discriminator (second review m-3), integration | `state-machine-rules.integration` (same test) |

Not broken by hand:
- the integration races: they prove FIX-COM-001's compare-and-set and the D-22 write order, which is FIX-COM-002's protocol;
- the parser plants in `machines.test.ts`: they test the test;
- row 49: an equivalent mutant.

## 11. Completion

Built in the Wave 6 sequence-02 slot under the round-18 early start. Reviewed at tier HIGH (section 12); the review's fixes are in this branch. DONE only by the reconciliation after merge to `main`. After merge nothing is applied anywhere: no migration, no route, no Railway variable, no permission, no event, no contract change; no money moves.

## 12. Review record (tier HIGH, one independent reviewer, 2026-11-25)

No Blocker; four Majors and seven minors; mergeable after fixes. `origin/main` (a docs-only reconciliation, `ea1b3792`) was merged first. Lead rulings were given inline and applied as given.

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | A confirmed hold's amount was not tied to what the provider held: `requireFactAmount` returned early without an amount, and the confirmations took the price from the caller again | D-23: the provider's amount is mandatory on every money confirmation (authorization, raised hold, capture, refund, dispute, payout release and payment). A fact without one is `COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED` (`missing: AMOUNT`, reconciliation required); another amount is `PROVIDER_AMOUNT_MISMATCH`; the row records the provider's amount. Persisting the amount asked is handed to OD-W6-24's provider-call record (section 8; FIX-COM-006 acceptance note). Tests in `provider-path.test.ts`; break-by-hand rows 48 and 50 (row 49 equivalent) |
| M2 | Not every refusal on a provider path asked for reconciliation | D-24: every operation that applies a provider fact runs in `onProviderPath`, so every stable refusal carries `reconciliation_required: true`. One table-driven test covers 13 refusals across every provider-path operation. The section 8 hand-off now reads "any refusal on a provider path opens a reconciliation item". Rows 51 and 52 |
| M3 | A state could be written directly | D-21: changes are minted (frozen, held in a module-private `WeakSet`) and carry `from`. `savePayment` and `savePayout` refuse an unminted change with a `TypeError` before any statement, and save only onto a row still in `from` (`AND state = $5`; otherwise `COMMERCE_WRITE_CONFLICT`). The FIX-COM-001 suites use the test-only `minted.test-support.ts`; a source scan forbids it, and `mintChange` outside the operations, in production code. No migration. Section 5 invariant 6 corrected. Tests in `repository-minting.test.ts`, `sources.test.ts` and the integration from-state test; rows 53 to 58 and I-1 |
| M4 | The refundable total was protected only by convention | D-22: every operation returns a minted change and `expectedVersion`; one that moves no state returns a same-state change, so the root save is a compare-and-set on the version read. The write order is in the hand-off and in FIX-COM-002's acceptance note. Integration races: two partial refunds whose sum exceeds the capture (exactly one commits) and a refund racing a dispute (exactly one commits). Rows 59 and 60 |
| m1 | A completion dated before its request reached a raw constraint error | First fixed with `PROVIDER_TIME_BEFORE_REQUEST`; **withdrawn by the second review (MJ-1)** in favour of D-26 |
| m2 | A refund the provider completes after the payment became `DISPUTED` was missing | Added to OD-COM-003-03 in the register, the plan and the specification amendment; pinned in `provider-path.test.ts` |
| m3 | `confirmPayoutPaid` accepted a fact about another payout object | `PROVIDER_REFERENCE_MISMATCH`, also applied to `confirmPayoutRelease`; row 62 |
| m4 | The payer could charge or refund their own payment | `requireOperator` refuses the payer in `requestCapture` and `prepareRefund`; the staff check is a FIX-COM-005 acceptance note; row 63 |
| m5 | The release-rule shape presumed an undecided anchor | Labelled provisional in D-11, in the code comment and in the OD-W6-07 register entry; no field added; with no rule nothing is eligible (unchanged) |
| m6 | Hand-offs lived only in this plan | Dated acceptance notes added to `FIX-COM-002.md` (authorize first, the write order, the reconciliation mapping, the one-live-payment guard, the release rule), `FIX-COM-005.md` (staff check) and `FIX-COM-006.md` (port-built facts, mandatory amounts, the asked-amount record). **The branded fact type is handed off, not built:** no production minting path exists yet (section 8) |
| m7 | `openDispute` entry points | `RecordProviderEvent` and `ReconcilePayment` added (D-4, section 3); row 64 |

### Second review (tier HIGH, 2026-11-25)

M1 to M4 hold; no Blocker; one new Major and four minors. The branch is draft PR #417. Lead rulings were applied as given.

| Item | Finding | Outcome |
| --- | --- | --- |
| MJ-1 | `PROVIDER_TIME_BEFORE_REQUEST` compared Fixora's clock with the provider's. It would refuse legitimate same-second refunds permanently | D-26: the two clocks are never compared. Every row time a confirmation writes is `appliedAt`, Fixora's clock: `authorized_at`, `captured_at`, `completed_at`, `opened_at`, `resolved_at`; the payout confirmations write none. An `appliedAt` before the request or the opening is a `TypeError`. The provider's `occurredAt` travels only on the transition record's `fact`. The precondition and its code are removed. No FIX-COM-001 column is documented as the provider's time except `provider_events.occurred_at`, which is not repurposed. Durable storage of the provider's time is a FIX-COM-006 acceptance item. Test: a refund the provider dates one second before the request is applied, at Fixora's time. Rows 61, 65 and 66 |
| m-1 | The provider-path table did not cover every operation | Rows for `failAuthorization` (a state refusal and `COMMERCE_PROVIDER_FACT_REQUIRED`), `confirmPayoutRelease` (a state refusal) and `resolveDispute`. A test holds that every provider-path operation has a row. `onProviderPath` now uses `isAppError`. Rows 67 and 68 |
| m-2 | A duplicate confirmation would open a false reconciliation item | D-27: `{ outcome: 'ALREADY_APPLIED' }`, with no change minted and no flag, when the record already shows the fact with the same provider reference and amount. A different reference or amount still refuses with the flag. Applied results carry `outcome: 'APPLIED'`. Tests over all ten provider-path operations; the FIX-COM-002 and FIX-COM-006 notes are updated. Rows 39, 69, 70, 71 and 72 |
| m-3 | A conflict on a provider path could drop the fact | FIX-COM-002 acceptance item: re-read and re-run the rule, or open a reconciliation item, and never drop the fact. The from-state `COMMERCE_WRITE_CONFLICT` now carries `details.conflict: 'STATE_CHANGED'`; a key conflict carries no details. This revises FIX-COM-001 D-19's "no details" for this one case. Row I-2 |
| m-4 | `expectedVersion` duplicated the change's version | Dropped. The saves compare the minted change's own `version` (D-22, the hand-off, FIX-COM-002.md). Row 59 |
| Note | Run sheet | Section 8: one person cannot be both the paying homeowner and the staff operator in a test run |

