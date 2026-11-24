# FIX-FUL-009 - Marketplace Fulfillment: automatic matching in the worker

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 21 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner), Marketplace Supply, Trust & Risk, Home Intelligence (read ports, as composed in `apps/api` today)  
**Client applications:** none (`apps/worker`)  
**Dependencies:** FIX-FUL-004, FIX-FUL-005, FIX-SUP-006  
**Required reading:** `docs/implementation/FIX-FUL-004-plan.md` (D-11, H-2, H-3); `apps/worker/src/fulfillment-config.ts`; `apps/api/src/composition/fulfillment.ts`; the guard `fulfillment-eligibility-assembly.test.ts`; ADR-0011; revised roadmap section 12 (the Wave 4 exit gate: "automated matching"); `docs/execution/wave-4/exit-readiness-plan.md` gap G-9 and decision D-7

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

A booking reaches eligible technicians' offer lists by itself, and an unanswered offer moves to the next candidate or to a person, without staff pressing buttons; the staff commands remain the fallback.

## User / Actor

The registered Fulfillment matching job actor.

## Preconditions

- A lead ruling on where the shared eligibility assembly lives (an ADR only if it needs a new package boundary).

## Primary Flow

1. Write the plan with that ruling.
2. Move the cross-domain eligibility assembly into one module both deployables compose; widen guard F8 to "assembled once, in this module".
3. Compose the real candidate pool, policy port and technician port in `fixora-worker`; replace the `FULFILLMENT_MATCHING_WIRED` constant with a per-environment switch (off by default; set in the manifests; on for Staging at the lead's cue).
4. Prove `MatchServiceRequest` and `DispatchRetry` in the real worker against PostgreSQL and Redis.

## Business Rules / Invariants

- A worker that cannot decide still defers or escalates to a person; it never assigns on an unknown answer.
- One assembly of eligibility, never two.

## Policy Decisions

Reads the decided matching, scheduling and freshness versions.

## Authorization

The worker acts as its registered actor through the domain's commands.

## API Contracts

None.

## Events Published

The existing matching events, now from the worker.

## Events Consumed

The existing `service_requested` and offer-expiry paths.

## Background Jobs

`MatchServiceRequest`, `DispatchRetry` (live); `ExpireJobOffers` (unchanged).

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As FIX-FUL-004. The staff commands stay as the fallback (OD-W4-01).

## Acceptance Criteria

- [ ] With the switch on, a booking reaches the technician's offer list within the job interval, with no staff call.
- [ ] With the switch off, the jobs log `deferred` exactly as today.
- [ ] The guard proves one assembly.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Notifications (Wave 7); new ordering factors; production.

## Open Decisions

None blocking. D-7 lead-adopted in round 20: automatic matching is wired for the exit, the staff commands stay as the fallback. The lead's ruling on where the shared assembly lives is made in the plan.

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, manifests updated, completion record. DONE only by the reconciliation after merge to `main`.
