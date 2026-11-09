# FIX-RISK-012 - Trust & Risk: manual overrides

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 08 (approved 2026-11-07)  
**Priority:** P1  
**Owner:** trust-risk  
**Participating domains:** Trust & Risk  
**Client applications:** none directly  
**Dependencies:** FIX-RISK-010, FIX-RISK-013, ADR-0014  
**Required reading:** Trust & Risk Domain Specification; ADR-0010, ADR-0014; `docs/execution/wave-3/outline.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Let an authorised person override an eligibility outcome with a full record, and never a contractor for themselves.

## User / Actor

Authorised staff.

## Primary Flow

1. Record actor, authority, reason, before and after.
2. Require a recent sign-in for credential overrides (ADR-0014, 15 minutes).
3. Refuse a person acting for the contractor concerned.

## Business Rules / Invariants

- Invariant 4 applies to overrides.
- Reinstatement after suspension meets OD-SUP-003-02 here.

## Policy Decisions

As the plan states.

## Authorization

Staff permission plus recent sign-in.

### Permission keys (ADR-0012 R11; set by the plan, migration `0037`)

| Key | Resource type | Holder |
| --- | --- | --- |
| `risk.manual-override.create` | none | `platform_admin` |
| `risk.manual-override.read` | none | `platform_admin` |

The route `POST /api/v1/manage/eligibility-blocks/{blockId}/override` is a staff power action (two factors, the staff session age and a sign-in within 15 minutes). No route calls the bare `ClearEligibilityBlock`.

## API Contracts

As the plan states.

## Events Published

None (plan D-11): the clear publishes `ELIGIBILITY_BLOCK_CLEARED`; `MANUAL_OVERRIDE_RECORDED` stays pending.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Every override is audited with before and after.
- [ ] A stale sign-in is refused.
- [ ] A contractor person is refused.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The review tool (OD-W3-11).

## Open Decisions

OD-SUP-003-02, OD-W3-11

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (privileged action). DONE only by the reconciliation after merge.
