# FIX-COM-004 - Commerce: canonical events and consumers

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 08 of 16 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). After FIX-RISK-009, whose claim events it consumes (W6-C2).
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce, Service Execution, Trust & Risk, Marketplace Supply (consumer named by W6-C6), Customer & Identity (account erasure)
**Client applications:** -
**Dependencies:** FIX-COM-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-API-005, FIX-SVC-004 (Wave 5), FIX-RISK-009, FIX-RISK-010
**Required reading:** Commerce Domain Specification sections 9, 10, 16 and 17; Canonical Event Catalog; API and Contract Specification section 22; `platform/webhooks/README.md`; `platform/idempotency/README.md` ("Webhook receipts"); `platform/retention/src/registry.ts` (`webhook-receipt-marker`); ADR-0011, ADR-0017; FIX-FUL-004 and FIX-SVC-004 records (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Write Commerce's canonical events through the transactional outbox, consume the Service Execution and Trust & Risk events of section 10 idempotently, apply verified provider webhooks once, and run the payment and payout jobs of section 16 on the isolated `payments` queue.

## User / Actor

System: outbox dispatcher, consumers, the webhook handler and jobs.

## Preconditions

- FIX-COM-002 and FIX-RISK-009 are DONE; Wave 5's FIX-SVC-004 is DONE.
- The seventeen Commerce events are catalogued and `pending` in the registry; versions and payloads are set by the plan.

## Primary Flow

1. Register payload schemas and examples for the fifteen non-membership events (`PAYMENT_CREATED`, `PAYMENT_AUTHORIZED`, `PAYMENT_AUTHORIZATION_FAILED`, `PAYMENT_CAPTURED`, `PAYMENT_CAPTURE_FAILED`, `REFUND_REQUESTED`, `REFUND_COMPLETED`, `DISPUTE_OPENED`, `DISPUTE_RESOLVED`, `PAYOUT_ELIGIBLE`, `PAYOUT_HELD`, `PAYOUT_RELEASED`, `PAYOUT_PAID`, `PAYOUT_FAILED`, `RECONCILIATION_EXCEPTION_CREATED`) and attach an outbox row to each transition record of FIX-COM-003.
2. Consume `SCOPE_CONFIRMED`, `SCOPE_CHANGE_APPROVED`, `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, `CLAIM_OPENED`, `CLAIM_CLOSED` and `ELIGIBILITY_BLOCK_CREATED` with `consumeOnce`; what each one does follows OD-W6-03 and OD-W6-07 (for example, `CLAIM_OPENED` places a payout hold).
3. Handle `POST /webhooks/payments/<provider>` with the port's verifier and `receiveOnce`, record the normalised `ProviderEvent`, and apply it through `RecordProviderEvent` asynchronously (`ProcessProviderWebhook`; API specification section 22).
4. Implement `ReconcilePayments`, `EvaluatePayouts`, `ReleaseEligiblePayouts` and `RetryFailedPayout` with idempotency, retry, timeout, backoff, terminal failure and Ops escalation; `SubscriptionRenewalProjection` is out (W6-C7).
5. Close the cross-domain hand-offs W6-C6 assigns here: Commerce's participation in account erasure (ADR-0017) and Service Execution's `PAYMENT_AUTHORIZED` consumer only if OD-W6-03 makes authorization a prerequisite to work.

## Business Rules / Invariants

- Events are appended in the transaction of the state change.
- A provider webhook is verified, deduplicated by the provider's event id and normalised before it affects any workflow (invariant 3; Constitution section 14 rule 5, section 15 rule 4).
- A webhook that arrives before the API call that caused it, out of order or for an unknown payment is recorded and reconciled, never applied out of order; the plan names the ordering field.
- Payout release is never automatic under the placeholder (OD-W6-07); a job evaluates eligibility and reports.
- A reconciliation mismatch creates a `ReconciliationItem` and `RECONCILIATION_EXCEPTION_CREATED`; nothing is corrected automatically (OD-W6-25).
- Consumers create no hidden cross-domain write access.

## Policy Decisions

None new; jobs read policy values from versions.

## Authorization

The webhook route is authenticated by its verifier only. Consumers and jobs act as registered system actors (ADR-0012).

## API Contracts

The webhook route `/webhooks/payments/<provider>` (FIX-COM-006 composes the verifier). No client route.

## Events Published

The fifteen listed above (v1).

## Events Consumed

`SCOPE_CONFIRMED`, `SCOPE_CHANGE_APPROVED`, `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, `CLAIM_OPENED`, `CLAIM_CLOSED`, `ELIGIBILITY_BLOCK_CREATED`.

## Background Jobs

`ProcessProviderWebhook`, `ReconcilePayments`, `EvaluatePayouts`, `ReleaseEligiblePayouts`, `RetryFailedPayout`, on the `payments` queue. Set by the plan.

## Data Changes

Outbox and dedupe rows; event contracts under `contracts/events/commerce/`; the registry entries move from `pending` to `registered`. The `webhook-receipt-marker` retention class stays deferred until FIX-COM-006 Part 2 binds a provider's redelivery horizon.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification, the provider-call ADR and the FIX-FUL-004 and FIX-SVC-004 records.

## Acceptance Criteria

- [x] Each event is written in the same transaction as its state change (atomicity test).
- [x] A duplicate, a re-signed changed body and an out-of-order webhook each change state at most once and correctly.
- [x] Duplicate delivery of each consumed event changes nothing.
- [x] An open claim holds the related payout; its close lifts only that hold.
- [ ] Each job has a documented idempotency, retry and terminal-failure behaviour and an Ops escalation.
- [x] The W6-C6 hand-offs are closed or explicitly handed on with their reason.

Evidence, box by box, 2026-12-24 (all 16 boxes of this file): plan part "Completion evidence" (`docs/implementation/FIX-COM-004-plan.md`). An open box there names what is missing.

## Hand-off from FIX-SVC-006 (2026-11-25)

Acceptance items added by the FIX-SVC-006 review (`docs/implementation/FIX-SVC-006-plan.md`, section 6). They add to the criteria above; nothing above is changed.

- [x] `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` are published at version 2 with `approved_total` (the ADR-0018 M-7 object, `null` for an unpriced version; version 1 is no longer published). A Commerce consumer reads `approved_total` from version 2, or reads the price through the facade read `GetApprovedScopeVersion` by the event's scope version id; it never recomputes a total and treats an unknown version as unknown (Canonical Event Catalog section 25).

## Tests

Set by the plan, against the scripted fake and the test verifier. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Receipts and notifications (Engagement, Wave 7).
- The Operations consumer of `PAYMENT_CAPTURE_FAILED` (Wave 8).
- Fraud-signal consumption of `PAYMENT_CAPTURED` (FIX-RISK-011).
- Membership events and jobs (W6-C7).

## Open Decisions

OD-W6-03, OD-W6-07, OD-W6-14, OD-W6-16, OD-W6-25.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Hand-off from FIX-COM-006 (2026-11-25, second review)

Acceptance items added by the FIX-COM-006 Part 1 reviews (`docs/implementation/FIX-COM-006-plan.md`, section 11; ADR-0019, accepted by the owner on 2026-11-25). They add to the criteria above.

- [x] The recorder of `paymentWebhookRoutes` writes `commerce.provider_events` with the fact's `occurredAt` as `occurred_at` and the provider's event id the `PROVIDER_EVENT` source names, in the receipt's transaction, and applies the fact; it never opens a second database transaction there (second review B1).
- [x] **Held facts (ADR-0019 PC-7; second review M3).** A fact whose ask is `HELD` (a webhook that arrived before the call's completion committed, the common case) is kept with its event record, not turned into a reconciliation item at once. When the call's completion has committed, the held fact is joined again with `rejoinPaymentFact` and, if it agrees with the answer, superseded (the rules answer `ALREADY_APPLIED`); only a fact still unjoined after the call is settled, or disagreeing with it, becomes a reconciliation item. Expected noise: one held fact per webhook that beats its call's completion, joined within one sweep.
- [x] **The sweep `ReconcilePayments` (ADR-0019 PC-4, M4).** It finds a provider-call record that is answered but has no Commerce transition (the command crashed between the completion and its own transaction), and applies or reconciles it through `readPaymentCall`; it also re-joins held facts and calls `resolvePaymentCall` for unknown calls. It runs on the `payments` queue (PC-11).
- [ ] A refund or reversal made directly on the provider's own dashboard is never recorded automatically: its webhook joins no Fixora ask and always reaches a person (ADR-0019 PC-7).

## Hand-off from FIX-COM-006 (2026-11-25, third review)

- [x] **Re-settling a lost settlement (ADR-0019 PC-7, third review Maj3).** The after-commit settlement of a lost answer can be lost (Fixora stops between the receipt's commit and the step, or the step fails). The sweep `ReconcilePayments` runs `settleFromRecordedEvent` of `@fixora/platform-payments` again for every recorded provider event whose fact is matched to a call still open; it is idempotent (`NOT_OPEN` once done).
- [ ] **Never a new operation over a recorded step (ADR-0019 PC-5).** The sweep and the staff procedure never offer "start a new operation" for a call while a Commerce transition exists for that operation id.
  - **Note 2026-12-24 (confirmed by the engineering lead).** This is about a call whose outcome is unclear or still open. After a **proven** failure, a retry that a person starts is a new decision with its own operation. It is not a repeat over a recorded step: the failed call keeps its record and nothing in it changes. Example: `RetryFailedPayout` (owner, 2026-12-02).
  - **Open again 2026-12-24.** `main` still allows a new operation without that proof in one case: G-COM-002-19 (pull request #837). The other, G-COM-002-14, is closed by #803, on `main` since 2026-12-25 (see the completion evidence in `docs/implementation/FIX-COM-004-plan.md`).
- [x] **Held captures and raises.** A held fact about a capture or a raised authorization whose webhook did not echo Fixora's operation id can never re-join (a reference alone is refused for these subjects); it always becomes a reconciliation item. Expected until criterion 13 (OD-W6-17) is confirmed for the chosen provider.

## Hand-off from FIX-COM-006 (2026-11-25, final check)

- [x] **The reconciliation sweep before the webhook address (FIX-COM-006 final check m5).** The `ReconcilePayments` sweep (re-settling from recorded provider events, re-joining held facts, resolving unknown calls) is a hard dependency: FIX-COM-006 Part 2 does not switch on `/webhooks/payments/<provider>` until it is DONE, because an after-commit settlement cut off by a crash or a shutdown is redone only by it.

## Hand-off from FIX-COM-002 (2026-11-27, review)

Acceptance items added by the FIX-COM-002 Part 1 review (`docs/implementation/FIX-COM-002-plan.md`, section 10; register G-COM-002-3 and G-COM-002-4). They add to the criteria above.

- [x] **Both before any provider is composed.** This requirement's acceptance covers (1) the transition writer: the outbox writer of the Commerce `TransitionSink`, composed in place of the pending sink (`composeCommerceApplication` refuses a provider without one), with each applied provider answer audited under a registered Commerce system actor; and (2) the sweep of unresolved intents: `ReconcilePayments` finds every `commerce.provider_call_intents` row with no resolution past a margin (no call record, an answered call with no Commerce step, or an open call) and advances or reconciles it through the FIX-COM-002 advance, never re-sending a call the provider did not take without a person. No deployable composes a payment provider until both are merged.
