# FIX-SUP-006 - Marketplace Supply: operability for dispatch (trades and skills, staff skill change, the technician's own availability)

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 15 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply (owner of the `supply` schema), Customer & Identity (permission seed)  
**Client applications:** Technician (availability route, only if the route changes); staff through the audited script (OD-W4-01)  
**Dependencies:** FIX-SUP-002, FIX-SUP-004, FIX-SUP-005, FIX-ID-005, FIX-TECH-004  
**Required reading:** Marketplace Supply Domain Specification (`docs/04-domains/04-marketplace-supply.md`) sections 6 to 8 and the amendments of 2026-11-08 to 2026-11-23; `docs/implementation/FIX-SUP-001-plan.md` D-12; `docs/implementation/FIX-SUP-002-plan.md` D14; `docs/implementation/FIX-CON-007-plan.md`; `docs/implementation/FIX-TECH-004-plan.md`; OD-W4-11; migration `0032_identity-supply-permissions.sql`; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-3, G-5 and decision D-5

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

Staff can create the trades and skills the pilot uses and give a technician a skill, and a technician can set their own availability, so a real technician can be matched on Staging without SQL.

## User / Actor

Platform staff (named, second factor); the technician (their own availability).

## Preconditions

- D-5 adopted.

## Primary Flow

1. Write the plan.
2. `CreateTrade` and `CreateSkill`: staff commands under `/api/v1/manage/`, opaque codes, idempotent, audited, no update or delete; added to the staff script's catalogue.
3. A staff command that replaces the skills of a technician in `REVIEW` or later, by a person independent of the technician's company (the invariant-4 check), with a recorded reason; contractor administrators stay locked from review on (FIX-SUP-002 D14).
4. The technician's own availability: a self-scoped read and replace for the caller's own technician row (a technician-self permission granted to the `technician` role, or a self route), proving the row is the caller's; the Supply matrix rows change from deny to allow for the technician's own record only, and stay deny for another technician's record.
5. Supply specification amendments; contract; the authorization matrix; the staff script.

## Business Rules / Invariants

- Codes match the existing opaque-code pattern; a duplicate code is a conflict, not a second row.
- A skill change after review never bypasses independence and always carries a reason.
- Availability stays supply intent (invariant 5): it assigns nothing.

## The pilot trades and the codes staff enter

The pilot trades are HVAC, plumbing and electrical (founder round 20, D-2a; OD-W2-03's trade list). The codes are an engineering choice: stable, opaque, upper case, matching `^[A-Z][A-Z0-9_]{0,63}$`, never renamed once entered (a renamed trade is a new code):

| Trade (founder's name) | `trade_code` | First skill, `skill_code` |
| --- | --- | --- |
| HVAC | `HVAC` | `HVAC_SERVICE` |
| Plumbing | `PLUMBING` | `PLUMBING_SERVICE` |
| Electrical | `ELECTRICAL` | `ELECTRICAL_SERVICE` |

**Created by staff, not seeded.** The Supply specification does not seed reference data: migration `0029_supply-foundation.sql` creates `supply.trades` and `supply.skills` as "opaque codes, no seed", FIX-SUP-001 D-12 says the lists "arrive as data", and the FIX-CON-007 amendment adds `ListTrades` over "the trades held as data ... with no seed". So no migration inserts these rows: staff enter them through `CreateTrade` and `CreateSkill` in each environment (Development and Staging now, Production at its own time), each call audited. One skill per trade is the starting point; finer skills wait for a founder or counsel reason (the per-trade licence, credential and insurance requirements are OD-W3-02 and OD-W3-03, still with counsel, and are not encoded here).

## Policy Decisions

None.

## Authorization

New staff permissions for reference data and the post-review skill change (platform staff only); a technician-self availability permission. Set by the plan.

## API Contracts

Three or four new operations; set by the plan.

## Events Published

Set by the plan (no event is invented for reference data unless the specification names one).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

A permission seed migration; no table change expected.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As FIX-SUP-002 and FIX-SUP-005: operation ids, audit rows for every write, version checks.

## Acceptance Criteria

- [ ] Staff create the three pilot trades and their first skills through the script; `ListTrades` shows them; no SQL and no seed migration is used.
- [ ] An active technician gains a skill only through the independent staff command; a contractor administrator is still refused `SUPPLY_SKILLS_LOCKED`.
- [ ] A technician reads and saves their own availability through the technician app against the real server; another technician's record is refused.
- [ ] The Supply matrix is updated and green.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The trade list itself (OD-W2-03).
- A Management screen (FIX-MGMT-003, Wave 8) or a contractor skill picker.

## Open Decisions

None blocking. D-2a decided (founder round 20: HVAC, plumbing, electrical); D-5 lead-adopted (round 20). OD-W3-02 and OD-W3-03 stay with counsel.

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts, matrix, specification amendment and staff script updated, completion record. DONE only by the reconciliation after merge to `main`.
