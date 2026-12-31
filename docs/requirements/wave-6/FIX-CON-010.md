# FIX-CON-010 - Earnings/payout reporting

**Status:** DONE
**Wave:** 6 - Commerce  
**Sequence:** 15 of 17 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`); moved out of Wave 3 by correction W3-C3 (founder round 8, 2026-11-08)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Later domains through the API  
**Client applications:** Contractor  
**Dependencies:** FIX-CON-001, FIX-CON-003, FIX-CON-009, FIX-COM-002, FIX-COM-004, FIX-COM-005 (correction W6-C1, applied 2026-11-23); OD-W6-20 (lead-adopted 2026-11-23 under the owner's standing delegation, option A: own-organization payout amounts and statuses, exportable as CSV), in place of OD-W3-05  
**Required reading:** Contractor App Specification; Client Experience Standard; FIX-HO-001 record (shell, generated client, session, E2E harness); ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: the Wave 6 sequence, this row at position 13, was approved by the owner in founder round 18 on 2026-11-23 (`docs/01-business/founder-decisions/founder-round-18.md`), and correction W6-C1 applied its real dependencies. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned.

## Business Objective

As the catalog title. Moved from Wave 3 to Wave 6 (W3-C3), after Commerce. Commerce remains financial truth.

## User / Actor

Contractor administrators.

## Primary Flow

1. An administrator of the company opens `/payouts`, reads the company's payouts and the jobs whose pay is not an ordinary payout, and can save the list as a CSV file (`docs/implementation/FIX-CON-010-plan.md`).

## Business Rules / Invariants

- Commerce remains financial truth.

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

Written 2026-12-24 from `docs/implementation/FIX-CON-010-plan.md` section 3, adopted by the lead (OD-W6-20 option A; OD-W3-12 is superseded by the move to Wave 6). Nothing is added to that section.

- [x] A contractor administrator reads their own company's payouts, in every state, with amounts, newest first and bounded with `has_more`; a company with none recorded gets an empty list.
- [x] Another company's payouts are never listed, and the answer holds only the named fields.
- [x] Only the company's administrator may read it: a technician of the company, another company's administrator, an unknown company, a homeowner and staff are refused (403).
- [x] The screen shows the status in words, the amounts and the empty state; a list that could not be read again is shown as not current, with its export withdrawn; there is no payout action.
- [x] The CSV holds exactly the rows shown, quoted, with the injection guard.
- [x] Browser specs prove it: a mocked one held to the contract (every state, empty, a failed re-read, the refusal, the export file, 360 px, accessibility) and an unmocked one (the administrator, and a technician refused).

**Open, not decided by these criteria:** G-CON-010-1 (whether another role in the company may read the report) and G-CON-010-2 (the export is logged by the client only), both in `docs/execution/wave-6/founder-decisions-needed.md`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Until 2026-12-24 this read: "Everything until OD-W3-12 is answered." That question ended with the move to Wave 6.

## Open Decisions

None that a criterion waits for. OD-W3-12 ended with the move to Wave 6, and OD-W6-20 took the place of OD-W3-05 here.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier STANDARD (presentation). DONE is set in the completing pull request (owner decision 2026-11-29).
