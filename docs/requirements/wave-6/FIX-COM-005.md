# FIX-COM-005 - Commerce: authorization, policy, audit and failure tests

**Status:** DONE
**Wave:** 6 - Commerce
**Sequence:** 09 of 17 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Before any screen (the Wave 4 and 5 convention).
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce, Customer & Identity, Trust & Risk
**Client applications:** - (the interim fallback of OD-W6-08 is exercised)
**Dependencies:** FIX-COM-002, FIX-COM-004, FIX-ID-005, FIX-RISK-002; OD-W6-08
**Required reading:** Commerce Domain Specification sections 15, 17, 20 and 22; Architecture Constitution sections 15 and 23; ADR-0012, ADR-0014; FIX-FUL-005 and FIX-SVC-005 records (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove, as one battery, that every Commerce route and job is authorized, policy-versioned, audited, idempotent and fail-closed, and that a person can resolve each financial exception through the interim fallback without editing a table.

## User / Actor

Every actor of FIX-COM-002 as positive and negative cases; the named person of the fallback.

## Preconditions

- FIX-COM-002 and FIX-COM-004 are DONE.
- OD-W6-08 is decided; a named person exists for the fallback.

## Primary Flow

1. Build the authorization matrix: every route against every role of ADR-0012, own and other household or organization, recent and stale sign-in.
2. Build the failure battery of specification section 22: provider unavailable, rejected, unknown outcome and invalid response at each mutating step; duplicate, re-signed and out-of-order webhooks; duplicate event delivery; concurrent capture, refund and payout release; policy version changes between authorization and capture.
3. Prove the fallback: each exception (unknown payment, reconciliation mismatch, failed payout, dispute, refund request) is resolved through Commerce commands by the named person, audited, with staff two factors and a sign-in within 15 minutes.

## Business Rules / Invariants

- Financial ambiguity fails closed and reaches a person (section 17).
- No path sets a captured or paid state directly (invariant 6; Constitution section 15 rule 7).
- Every manual finance action records actor, reason, before and after (section 15).

## Policy Decisions

Proves that each decision records the policy name and version (section 14) and that a missing or placeholder version refuses.

## Authorization

The matrix is the subject of this requirement.

## API Contracts

No new routes unless the fallback needs one the plan names.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

Proves each job's terminal failure and escalation.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The subject of this requirement; set by the plan following the FIX-FUL-005 and FIX-SVC-005 records.

## Acceptance Criteria

- [x] The matrix passes for every route; every refusal returns the non-participant answer where the specification requires it.
- [ ] No retry, replay or concurrent request creates a second authorization, capture, refund or payout.
- [x] An unknown outcome is never reported as success, in the API, the event stream or the audit.
- [ ] Each exception kind is resolved by the fallback through commands only.
- [x] No log line, event or audit row contains a card number, payment credential or provider secret (a scan test).

Evidence, box by box: plan part "Completion evidence" (`docs/implementation/FIX-COM-005-plan.md`).

**The two open boxes are not met, and stay open (2026-12-30).** An owner decided to close this requirement for test money only, with these two recorded as not met (`docs/01-business/founder-decisions/owner-decision-2026-12-30-payment-safety-closed-for-test-money.md`). Their wording is unchanged. A second card hold, refund or payout is still possible in rare cases, and some problem cases have no command that ends them. The plan part names the cases by their register number. An owner accepted two further cases on 2026-12-31, about card holds and about the amount still owed; the decision record quotes the words. Real payments stay off until everything on the "before live keys" list is solved (`docs/execution/wave-11/paid-pilot-readiness-checklist.md`, section 13).

**The hold of a job that ended (box 4), decided 2026-12-28:** recommended option, confirmed by the part-owner on 2026-12-28, test money only. A card hold is released by itself only when work never started, also when the technician was already on the way; in every other case a person decides (`docs/01-business/founder-decisions/owner-decision-2026-12-28-card-hold-only-before-work.md`). Real money stays a separate decision.

## Hand-off from FIX-COM-003 (2026-11-25)

Acceptance item added by the FIX-COM-003 review (`docs/implementation/FIX-COM-003-plan.md`, D-14). It adds to the criteria above.

- [x] The person who captures, refunds or releases a payout is staff with the money-action sign-in (two factors, within 15 minutes, OD-W6-08). The FIX-COM-003 rules already refuse a job and the payment's payer; the staff check is this requirement's. Whether a second person confirms stays open. (Decided 2026-12-24 for a disputed payout: two people.)

## Tests

Set by the plan: the battery is the acceptance criteria. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Operations workbench (FIX-OPSW-008, Wave 8).
- Live provider runs (FIX-VS-007 Part 2).

## Open Decisions

OD-W6-06, OD-W6-08, OD-W6-18.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE in the pull request that completes it (owner decision of 2026-11-29; earlier text: "DONE only by the reconciliation after merge to `main`").

## Hand-off from FIX-COM-006 (2026-11-25, third review)

- [x] **Who may confirm (ADR-0019 PC-5a option B; FIX-COM-006 third review Maj4).** The `confirmer` of a fact that settles a lost answer, on payments and payouts alike, is Fixora staff with a recent step-up sign-in (ADR-0014: two factors within 15 minutes), never the payer and never a member of the payee organization (the contractor company being paid). The domain rules already refuse a job and the payer; the staff, step-up and payee-membership checks need the Customer & Identity and Supply reads that only the application layer makes, so they are FIX-COM-002's to call and this requirement's to prove in its authorization matrix and audit tests. The persisted audit row and transition record store `confirmedByUserId`.

## Part 1 and Part 2 (lead scope decision, 2026-12-01)

Part 1 is built on the scope that exists on `main` (plan `docs/implementation/FIX-COM-005-plan.md`, section 0, a recorded deviation: FIX-COM-002 and FIX-COM-004 are still IN PROGRESS, waiting on OD-W6-17, OD-W6-05 and OD-COM-003-03). Part 2 adds the cases of payout creation (G-COM-002-6), `RecordPayoutStatus`, `PAYOUT_PAID` and the payout sweep (G-COM-002-8), `RetryFailedPayout` (OD-COM-003-03) and dispute events and resolution (G-COM-004-7) when they land. This requirement stays IN PROGRESS until Part 2. Update 2026-12-24: the dispute cases are written (Part 2b; plan section P2b), and `RetryFailedPayout` was covered by FIX-COM-002 Part 10. What remains is in plan part "Completion evidence". Update 2026-12-25: FIX-COM-002 and FIX-COM-004 are DONE. Update 2026-12-30: Part 2 is built; closed for test money by the owner's decision above.
