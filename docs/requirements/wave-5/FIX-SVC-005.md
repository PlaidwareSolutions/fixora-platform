# FIX-SVC-005 - Service Execution: authorization, policy, audit and failure tests

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 05 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution
**Client applications:** -
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-ID-005, FIX-RISK-002
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`); Marketplace Fulfillment Domain Specification (boundary); Data Architecture Specification; ADR-0010, ADR-0011, ADR-0012; FIX-FUL-001 to FIX-FUL-005 records (the pattern); `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the authorization matrix, policy versions, audit, failure and duplicate-delivery behaviour of the domain, so it is safe to put technicians and homeowners on its endpoints.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-SVC-002 and FIX-SVC-004 are DONE.
- OD-W5-02 is decided (the fallback test).

## Primary Flow

1. Build the authorization matrix: every route against every actor kind (assignee, colleague, other company, homeowner creator, other homeowner, staff roles, no session) with enumeration resistance compared byte for byte.
2. Test policy-version behaviour: no active policy, a changed version, an unknown answer.
3. Test audit: every approval, rejection, override and manual action leaves a summary without copying sensitive content.
4. Test failure and duplicate-delivery paths, and the interim fallback of OD-W5-02 resolving a stuck work order through the same commands.

## Business Rules / Invariants

- Each key rule is broken by hand once and the named test must fail.
- The matrix has two-way inventories so a new route without a row fails the build.
- The suspended-but-assigned behaviour is recorded as the founder's open input (OD-W4-10; FIX-VS-004 GAP-1, GAP-2), not decided here.

## Policy Decisions

Reads the policies of FIX-SVC-002; creates none.

## Authorization

Tests the authorization built in FIX-SVC-002; adds none unless the matrix finds a gap, which is fixed in the owning requirement or recorded.

## API Contracts

No new routes.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

Proves the FIX-SVC-004 jobs fail and retry safely.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-FUL-002 records.

## Acceptance Criteria

- [ ] The matrix covers every route and every actor kind and fails when a row is missing.
- [ ] No-policy, stale-policy and unknown-answer cases fail closed.
- [ ] Audit rows exist for each material action.
- [ ] A forced failure reaches the interim fallback of OD-W5-02.

## Tests

The acceptance criteria are the tests; the plan lists them. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- New behaviour (earlier requirements).
- Screens.

## Open Decisions

OD-W5-02; carried OD-W4-10.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 and Wave 4 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Acceptance note 2026-11-25 (handed on by the FIX-SVC-004 review)

Recorded by FIX-SVC-004 (`docs/implementation/FIX-SVC-004-plan.md`, D-11 and hand-off H-7). Founder round 17 decided OD-W5-06 option A: "no expiry and no automatic outcome: a pending change stays pending and surfaces to a person". FIX-SVC-004 builds no `StaleScopeChangeReminder` (option A has no staleness window to act on), so the decided half "surfaces to a person" has no carrier yet. This requirement carries it with the OD-W5-02 path it already tests:

- [ ] A person running the OD-W5-02 path can find every work order whose scope change is pending (`SCOPE_CHANGE_PENDING`) through the existing staff reads or one staff list added for it, and the forced-failure test includes a pending change that reaches that person. No time limit or reminder is applied (none is decided).
- [ ] The section 16 jobs this file's "Background Jobs" names do not exist in Wave 5 (FIX-SVC-004 D-11); what is proved instead is the runtime contract of the two consumers (FIX-SVC-004 plan section 5). Their escalation target, the minimal Operations action surface of OD-W5-02 option B, does not exist yet and is due before invited users.

## Scope note 2026-11-25 (FIX-SVC-005 review)

"API Contracts: No new routes" is read together with the acceptance note above, which allows "one staff list added for it": this requirement adds exactly one route, `GET /api/v1/manage/pending-scope-changes` (`listPendingScopeChanges`, `work-order.staff-read`), and no other (`docs/implementation/FIX-SVC-005-plan.md` F-4).
