# FIX-DIAG-010 - Diagnosis & AI: the reviewer names the bookable trade on a published result

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch (proposed in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Sequence:** PROPOSED (lane C, before FIX-FUL-006)  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI (owner), Marketplace Supply (trade read port)  
**Client applications:** none (the reviewer uses the staff script, OD-W2-05; the Operations review screen follows its own row)  
**Dependencies:** FIX-DIAG-005, FIX-DIAG-007, FIX-SUP-006 (trades exist to validate against; `ListTrades` exists since FIX-CON-007)  
**Required reading:** Diagnosis & AI Domain Specification amendments A-20, A-27 to A-30, A-51; Marketplace Supply Domain Specification amendment of 2026-11-09 (FIX-CON-007, `ListTrades`); OD-W4-12 (`docs/execution/wave-4/founder-decisions-needed.md`); `docs/implementation/FIX-HO-008-plan.md` H-1; `docs/execution/wave-4/exit-readiness-plan.md` gap G-2 and decision D-2b

> DRAFT from the Wave 4 exit-readiness plan (owner decision of 2026-11-24, Option A). **Conditional on D-2b = "the reviewer names it".** Not in the catalog yet. No trade list is invented: the trade is an opaque code that must exist in Supply's reference data.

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

D-2a (the list), D-2b (this design) of the exit-readiness plan.

## Definition of Done

Plan approved, independent review at tier STANDARD, CI on the exact head, contracts and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
