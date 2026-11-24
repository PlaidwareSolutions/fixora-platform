# FIX-DIAG-010 - Diagnosis & AI: the reviewer names the bookable trade on a published result

**Status:** IN PROGRESS (built on `req/FIX-DIAG-010-reviewer-trade`; plan `docs/implementation/FIX-DIAG-010-plan.md`)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 17 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI (owner), Marketplace Supply (trade read port), Marketplace Fulfillment (the booking route now takes the trade from the published result and `trade_code` in the booking request became optional: the only server-side enforcement of "a result with no trade offers no booking", so it was built here; plan D-9)  
**Client applications:** none (the reviewer uses the staff script, OD-W2-05; the Operations review screen follows its own row)  
**Dependencies:** FIX-DIAG-005, FIX-DIAG-007, FIX-SUP-006  
**Required reading:** Diagnosis & AI Domain Specification amendments A-20, A-27 to A-30, A-51; Marketplace Supply Domain Specification amendment of 2026-11-09 (FIX-CON-007, `ListTrades`); OD-W4-12 (`docs/execution/wave-4/founder-decisions-needed.md`); `docs/implementation/FIX-HO-008-plan.md` H-1; `docs/execution/wave-4/exit-readiness-plan.md` gap G-2 and decision D-2b

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

A published result says which trade a technician needs, so the homeowner can book without having to name a trade.

## User / Actor

The named reviewer (platform staff).

## Preconditions

- At least one trade exists in Supply (FIX-SUP-006, data from D-2a).

## Primary Flow

1. Write the plan.
2. `ConcludeHeldCaseWithResult` and `CompleteHumanReview` accept an optional `trade_code`; the command checks it exists through a Supply read port (an unknown code is refused with a stable code; Supply unavailable is a retryable refusal; nothing is stored on either).
3. The code is stored on the recommendation record and exposed on `GetPreliminaryResult` as an opaque `trade_code` (additive).
4. Diagnosis specification amendment; contract; staff script catalogue (`describe` shows the field).

## Business Rules / Invariants

- No trade list in Diagnosis; Supply owns trades.
- A result with no trade offers no booking.
- The AI path sets no trade (it stays unpublishable outside tests, A-51).

## Policy Decisions

None.

## Authorization

Unchanged: the named reviewer only.

## API Contracts

Two request bodies gain an optional field; one response gains an optional field.

## Events Published

The existing result event may carry the code if its contract allows an additive field; set by the plan.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

An additive nullable column on the recommendation record (expand-only migration).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As the existing conclude commands; the audit row records the code.

## Acceptance Criteria

- [ ] A reviewer's result carries a trade that exists; an unknown code is refused and writes nothing.
- [ ] `GetPreliminaryResult` exposes the code to the household only.
- [ ] Existing results (no trade) are unchanged.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Choosing the trade list (OD-W2-03).
- Per-trade intake.

## Open Decisions

None blocking. D-2a decided (founder round 20: HVAC, plumbing, electrical, created in Supply by FIX-SUP-006); D-2b lead-adopted (round 20: the reviewer names the trade).

## Definition of Done

Plan approved, independent review at tier STANDARD, CI on the exact head, contracts and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
