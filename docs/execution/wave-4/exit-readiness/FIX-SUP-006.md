# FIX-SUP-006 - Marketplace Supply: operability for dispatch (trades and skills, staff skill change, the technician's own availability)

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch (proposed in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Sequence:** PROPOSED (lane B, first)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply (owner of the `supply` schema), Customer & Identity (permission seed)  
**Client applications:** Technician (availability route, only if the route changes); staff through the audited script (OD-W4-01)  
**Dependencies:** FIX-SUP-002, FIX-SUP-004, FIX-SUP-005, FIX-TECH-004, FIX-ID-005  
**Required reading:** Marketplace Supply Domain Specification (`docs/04-domains/04-marketplace-supply.md`) sections 6 to 8 and the amendments of 2026-11-08 to 2026-11-23; `docs/implementation/FIX-SUP-001-plan.md` D-12; `docs/implementation/FIX-SUP-002-plan.md` D14; `docs/implementation/FIX-CON-007-plan.md`; `docs/implementation/FIX-TECH-004-plan.md`; OD-W4-11; migration `0032_identity-supply-permissions.sql`; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-3, G-5 and decision D-5

> DRAFT from the Wave 4 exit-readiness plan (owner decision of 2026-11-24, Option A). Not in the catalog yet. No trade, skill or credential list is seeded or invented: codes are entered as data by staff, from the founder's answer (D-2a).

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

- [ ] Staff create a trade and a skill through the script; `ListTrades` shows the trade; no SQL is used.
- [ ] An active technician gains a skill only through the independent staff command; a contractor administrator is still refused `SUPPLY_SKILLS_LOCKED`.
- [ ] A technician reads and saves their own availability through the technician app against the real server; another technician's record is refused.
- [ ] The Supply matrix is updated and green.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The trade list itself (OD-W2-03).
- A Management screen (FIX-MGMT-003, Wave 8) or a contractor skill picker.

## Open Decisions

D-5 (lead-adoptable), D-2a (data only).

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts, matrix, specification amendment and staff script updated, completion record. DONE only by the reconciliation after merge to `main`.
