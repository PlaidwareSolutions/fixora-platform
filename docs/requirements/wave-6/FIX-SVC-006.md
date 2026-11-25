# FIX-SVC-006 - Service Execution: price on the technician-confirmed scope version

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 04 of 14 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Added by correction W6-C4 (founder round 18, OD-W6-04 option A). After Wave 5's FIX-SVC-005; before FIX-COM-002 is planned for build.
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution
**Client applications:** - (the technician and homeowner scope screens of Wave 5 show the price through their own follow-ups, set by the plan)
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 (Wave 5); OD-W6-04, OD-W6-23 (the money-representation ADR, accepted first)
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`) sections 3, 5 to 7 and 9; Day-4 Target Architecture journey 4 (section 62); Initial Deployment Specification section 7 (`getApprovedScopeVersion()`); business plan sections 8.7 and 8.10; FIX-SVC-001 to FIX-SVC-005 records; `docs/execution/wave-5/founder-decisions-needed.md` (OD-W5-03, OD-W5-04 and its 2026-11-23 amendment); `docs/execution/wave-6/outline.md` (G-1); `docs/execution/wave-6/founder-decisions-needed.md`

> Draft added by correction W6-C4 (`docs/execution/wave-6/outline.md` section 8). **READY for planning: the owner approved the sequence, OD-W6-01, OD-W6-04 (option A) and this row in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the technician enter the price in the confirmed job scope and in each scope change, held immutably with that scope version, so the homeowner approves that exact price and Commerce reads the approved amount from Service Execution (OD-W6-04 option A).

## User / Actor

The assigned technician (enters the price); the homeowner entitled to approve (OD-W5-05); Commerce (reads).

## Preconditions

- FIX-SVC-002, FIX-SVC-004 and FIX-SVC-005 are DONE.
- The money-representation ADR is Accepted on `main`.

## Primary Flow

1. Write the plan, including the Service Execution specification amendment (sections 3, 7 and 9) and the expand migration on the scope version and scope change.
2. Accept price lines (the plan names their kinds, for example labour and parts, from the business plan's section 8.10 list) on scope confirmation and on a scope change; store them immutably with the version.
3. Show the price with the scope and with the delta the homeowner approves; an approval of a version approves its price.
4. Carry the approved amount on `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` as new event versions, and expose the approved scope version's amount through the public query Commerce calls.

## Business Rules / Invariants

- A price belongs to exactly one immutable scope version; changing a price is a new scope change the homeowner approves (invariants 2 to 4 of the specification).
- The price is technician-confirmed; the AI estimate never becomes a price and is never shown as one (OD-W2-06 stands for the estimate).
- Amounts follow the ADR of OD-W6-23; no floating-point amount.
- A minimum ticket or bound, when the founder names one (FD-12), is a policy check, not a constant; none exists until then.
- Service Execution holds the price only; fees, payee amounts, authorization and capture are Commerce's.

## Policy Decisions

None built; a bound policy is declared only when the founder names one.

## Authorization

Only the assigned, active technician may enter a price (the Wave 5 rules for scope commands); the homeowner reads and approves under OD-W5-05.

## API Contracts

The scope confirmation and scope change requests gain price fields; the scope reads return them; `contracts/api/openapi.yaml` updated. Set by the plan.

## Events Published

New versions of `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` carrying the amount; the plan states how consumers of v1 are handled.

## Events Consumed

None new.

## Background Jobs

None.

## Data Changes

An expand migration in the `service` schema for price lines on the scope version and scope change.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SVC-002 and FIX-SVC-004 records.

## Acceptance Criteria

- [ ] A confirmed scope and a scope change carry immutable price lines; no command edits a recorded price.
- [ ] An approval of a stale version still conflicts and writes nothing.
- [ ] The two events carry the approved amount in their new version and are registered.
- [ ] No AI estimate value reaches a price field or a homeowner screen as a price.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Payment authorization, fees and payouts (Commerce rows).
- Any founder-named minimum ticket or bound (FD-12).
- Price display changes in the Wave 5 client screens beyond what the plan names.

## Open Decisions

OD-W6-23 (accepted 2026-11-24, ADR-0018); the counsel wording of an approval with a price (OD-W6-12); OD-SVC-006-02 (owner: must every confirmed scope carry a price; placeholder: optional, as built); OD-SVC-006-03 (owner: whether household members see the price). OD-SVC-006-01 (the event versions) was raised by the plan and withdrawn on 2026-11-25 as decided by correction W6-C4 (founder round 18).

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
