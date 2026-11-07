# FIX-TECH-001 - Authentication and technician context

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 11 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** Marketplace Supply and Customer & Identity through the API  
**Client applications:** Technician  
**Dependencies:** FIX-HO-001, FIX-SUP-002, FIX-ID-005, ADR-0013, ADR-0014, FIX-ID-007  
**Required reading:** Technician App Specification; Client Experience Standard; FIX-HO-001 record; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Give `apps/technician` its shell, sign-in and technician context.

## User / Actor

Technicians.

## Primary Flow

1. Build the shell on FIX-HO-001's patterns.
2. Show onboarding status and credential alerts.

## Business Rules / Invariants

- Technician session 12 hours (OD-HO-001-04).

## Policy Decisions

None in the client.

## Authorization

Server-side.

## API Contracts

Generated client only.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] A signed-in technician sees their own status.
- [ ] A blocked technician sees why, by reason code.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Offers and schedule.

## Open Decisions

OD-W3-07

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (authentication). DONE only by the reconciliation after merge.
