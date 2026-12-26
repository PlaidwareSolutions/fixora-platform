# FIX-VS-007 - Payment + payout foundation end-to-end

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 16 of 16 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Two parts: CI against the scripted fake, then browsers and Staging in the chosen provider's test mode. Carries the payment-adjustment half of the Phase G gate (W5-C6); the paid-pilot half of the Phase H gate is Wave 11 evidence unless W6-C5 decides otherwise.
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce, Service Execution, Trust & Risk, Customer & Identity, Marketplace Supply
**Client applications:** Homeowner / Technician / Ops (the Ops side is the interim fallback of OD-W6-08, not the Operations app); Contractor for the payout report
**Dependencies:** FIX-COM-001, FIX-COM-002, FIX-COM-003, FIX-COM-004, FIX-COM-005, FIX-RISK-009, FIX-HO-013, FIX-TECH-013, FIX-TECH-021, FIX-CON-010, FIX-VS-006 (Wave 5); FIX-COM-006 (both parts), FIX-SVC-006; OD-W6-08, OD-W6-09, OD-W6-17
**Required reading:** Revised roadmap sections 13 and 14 (Phases G and H); Day-4 Target Architecture journeys 4 and 5; FIX-VS-005 and FIX-VS-006 records; the requirement files above; `docs/execution/wave-6/outline.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the Phase H journey and its six scenarios (transaction, refund, scope change, failed payment, failed payout, reconciliation) end to end in provider test mode, and the payment-adjustment half of the Phase G gate, with every failure ending with a person.

## User / Actor

A homeowner, a technician, a contractor administrator, and the person running the interim fallback.

## Preconditions

- Every dependency is DONE and FIX-VS-006 is DONE.
- Part 2: the provider is chosen (OD-W6-17), its ADR is Accepted, a test-mode account exists for Staging at the owner's cue, and FIX-COM-006 Part 2 is DONE.
- A named person exists for the fallback (OD-W6-08).

## Primary Flow

1. Part 1, server-side in CI against the scripted fake: authorize on scope confirmation, adjust on an approved scope change, capture under OD-W6-03's rule, fee and payee amount under a test policy version, payout eligibility, hold on an open claim, release and paid; a full and a partial refund; a declined authorization; a provider timeout reconciled to its real outcome; a failed payout and its retry; a duplicate, a re-signed and an out-of-order webhook; a reconciliation mismatch reaching a person.
2. Part 2, browsers and Staging in the provider's test mode: the homeowner authorizes in the browser through the provider entry, the technician sees payout status, the contractor administrator sees the payout report; a forced-failure run (a declined card, a failed payout) ends in the interim fallback.
3. Record the audit trail of every money action and the events Wave 7 and Wave 8 will consume.

## Business Rules / Invariants

- Every scenario uses test cards, test payees and test amounts; no live key exists (OD-W6-09).
- No retry or replay creates a second authorization, capture, refund or payout (invariant 2).
- No captured or paid state is set without a provider-backed fact or reconciliation (invariant 6).
- A payout is refused while a claim or dispute is open, a hold applies or the payee is not active (invariant 5).

## Policy Decisions

Uses test policy versions for fee, refund and payout release in Development and Staging only; creates no production value.

## Authorization

Each actor acts only through its own session; a non-payer homeowner, another organization's administrator and a colleague technician are negative-tested.

## API Contracts

No new routes.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

Proves `ReconcilePayments`, `EvaluatePayouts` and `RetryFailedPayout` behave as decided (release by a person under the placeholder).

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-005 and FIX-VS-006 records.

## Acceptance Criteria

- [x] CI run passes for the six roadmap scenarios, the adjustment on scope change, the timeout reconciliation and the three webhook cases.
- [ ] Staging run passes in the browser in provider test mode for the transaction, scope change and refund.
- [ ] Forced-failure run reaches the fallback and is resolved through commands only.
- [ ] A scan of logs, events and audit rows of both runs finds no card data or secret.
- [ ] Completion record states how the paid-pilot half of the Phase H gate is carried (W6-C5) and closes W5-C6.

## Tests

Set by the plan: the slice tests are the acceptance criteria.

**Note 2026-12-25 (Part 1).** Plan: `docs/implementation/FIX-VS-007-plan.md`. Part 1 is the server-side suite `apps/api/src/vs-007-payment-payout.integration.test.ts`; it proves box 1. Boxes 3 and 4 name both runs, so CI alone does not tick them. Part 2 also needs G-HO-013-1 (the homeowner's screen that raises the hold).

**Note 2026-12-25 (repository half).** Tests 8a, 8b and 8c rehearse box 3 in CI (lost answers, a declined refund, a payout reported failed, each ended through staff commands only), and test 12 scans that run for box 4. The text for box 5 is prepared in plan section 10 and not claimed. Boxes 2 to 5 stay open: each needs the Staging run. G-HO-013-1 is built (#868).

## Out of Scope

- Real money, Production and the paid pilot (Wave 11).
- Receipts and notifications (Wave 7).
- The Operations workbench (Wave 8).
- Tax (OD-W6-10).

## Open Decisions

OD-W6-03, OD-W6-05, OD-W6-06, OD-W6-07, OD-W6-08, OD-W6-09, OD-W6-17.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-005 and FIX-VS-006: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
