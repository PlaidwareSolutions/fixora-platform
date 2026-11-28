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

Written from `docs/implementation/FIX-CON-009-plan.md` section 4 (OD-W5-15 option A, decided 2026-11-16; OD-W3-12 is superseded by the move to Wave 5).

Part 1, the server read:

- [ ] A contractor administrator reads `GET /api/v1/contractors/{contractorId}/job-report` for their own company: the live assignments, the ended assignments by each closed reason and the work orders in each closed state, over every technician row of the company in any status, with `as_of`. Counts and closed statuses only: no identifier other than the company's own, no name, homeowner, area, amount, rate, ranking, comparison or per-technician figure.
- [ ] Another company's rows never change the counts.
- [ ] Each owning domain counts its own rows behind its own entry (Supply names the rows, Fulfillment counts assignments, Service Execution counts work orders); no cross-domain table read or repository import.
- [ ] Authorization is server-side under `contractor.job-report.read`, held by `contractor_admin` only: a technician of the company, another company's administrator or technician, a removed member, a homeowner, a signed-in person with no role, staff and an unknown company each get the one 403 `AUTH_FORBIDDEN`; anonymous 401; a malformed id 400; nothing is written.
- [ ] A failed owner read fails the request and no partial report is returned; an id list over the engineering bound of 1,000 technician rows is refused, never truncated.
- [ ] The OpenAPI contract and the generated client carry the operation.

Part 2, the screen (after the lead's go-ahead):

- [ ] `/contractor/jobs` in the contractor app shows exactly the server's counts and statuses, the time they were read, and the loading, empty, error and forbidden states; a technician-role person sees no entry and the forbidden state without a request; browser specs (an unmocked journey and a mocked states spec) prove it.

**Part 2 delivered on branch `req/FIX-CON-009-part2-screen` (2026-11-27; `docs/implementation/FIX-CON-009-plan.md`, "Part 2").** The screen is at `/jobs` (the contractor app's routes carry no `/contractor` prefix; the specification calls its routes illustrative; amendment of 2026-11-27 in the Contractor App Specification). Evidence: `apps/contractor/src/lib/job-report.test.ts`, `apps/contractor/src/components/job-report.test.tsx`, `apps/contractor/src/lib/org-context.test.ts`, `tests/e2e/src/specs/con-009-jobs-live.spec.ts` (unmocked) and `tests/e2e/src/specs/con-009-jobs-states.spec.ts` (mocked, every 2xx body held to the contract). With Part 1 merged (#453) and this part, **every acceptance criterion above is met**; nothing of the requirement remains open, so reconciliation may mark it DONE once this part is merged. The 1,000-technician-row bound reaches the screen as the server's 500, shown as the error with a retry, never as zeros; a distinct message for it would need a server code (not in the contract, not needed by a criterion).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Any rate, score, ranking, comparison or amount, and any per-technician figure (OD-W5-15 option A).
- A job list, a job detail, a date range or period, and exports.
- Payout reports (Commerce).
- A staff reading of the report: a staff grant, if wanted, comes with the Wave 8 Operations work.
- A read projection (gap G-CON-009-1).
- Part 2 (the screen) is out of scope of the Part 1 pull request.
- On the screen: any total, share, chart or per-technician breakdown of the counts (OD-W5-15 option A).

## Open Decisions

None open. OD-W5-15 (decided 2026-11-16, option A) answers the measures; OD-W3-12 is superseded by the move to Wave 5 (correction W3-C3). Gap G-CON-009-1 is in `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
