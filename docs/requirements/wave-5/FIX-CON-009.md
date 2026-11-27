# FIX-CON-009 - Job/performance reporting

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change  
**Sequence:** 15 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`); moved out of Wave 3 by correction W3-C3 (founder round 8, 2026-11-08)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Later domains through the API  
**Client applications:** Contractor  
**Dependencies:** FIX-CON-001, FIX-CON-003, FIX-FUL-002, FIX-FUL-004, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 (correction W5-C4, applied 2026-11-16); OD-W5-15 (decided 2026-11-16, round 17: counts and statuses of own-organization work only)  
**Required reading:** Contractor App Specification; Client Experience Standard; FIX-HO-001 record (shell, generated client, session, E2E harness); ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: the Wave 5 sequence, this row at position 15, was approved by the owner in founder round 17 on 2026-11-16 (`docs/01-business/founder-decisions/founder-round-17.md`), and correction W5-C4 applied its real dependencies. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned.

## Business Objective

As the catalog title. **Cannot be finished in Wave 3.** It reads assignments and completed work.

## User / Actor

Contractor administrators.

## Primary Flow

1. Proposed: move to Wave 5 (W3-C3), or keep an empty-state screen (OD-W3-12).

## Business Rules / Invariants

- It reads assignments and completed work.

## Policy Decisions

None.

## Authorization

Server-side.

## API Contracts

Waits for the later domain.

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

- [ ] Written when OD-W3-12 is answered.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Everything until OD-W3-12 is answered.

## Open Decisions

OD-W3-12

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
