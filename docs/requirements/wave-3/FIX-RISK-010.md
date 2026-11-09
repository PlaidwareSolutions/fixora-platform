# FIX-RISK-010 - Trust & Risk: eligibility blocks

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 06 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** Trust & Risk; Marketplace Supply consumes its events  
**Client applications:** none  
**Dependencies:** FIX-RISK-002, FIX-RISK-004, FIX-SUP-004  
**Required reading:** Trust & Risk Domain Specification; Constitution section 12; ADR-0010, ADR-0011; `docs/execution/wave-3/outline.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Give hard eligibility a recorded block that takes effect before any ranking, and that Supply can read as `CLEAR`, `BLOCKED` or unknown.

## User / Actor

Trust & Risk, reacting to `CREDENTIAL_EXPIRED` and to authorised people.

## Primary Flow

1. Create and clear blocks with reason codes.
2. Publish `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED`.
3. Answer a block query for Supply.

## Business Rules / Invariants

- A block outranks any ranking (Constitution section 12).
- Could carry a revoked credential if OD-SUP-003-01 takes option B.

## Policy Decisions

Versioned, no invented threshold.

## Authorization

Server-side, staff only.

### Permission keys (ADR-0012 R11; set by the plan, migration `0035`)

| Key | Resource type | Holder |
| --- | --- | --- |
| `risk.eligibility-block.create` | none | `platform_admin` |
| `risk.eligibility-block.clear` | `eligibility_block` | `platform_admin` |
| `risk.eligibility-block.read` | none | `platform_admin` |

## API Contracts

As the plan states.

## Events Published

`ELIGIBILITY_BLOCK_CREATED`, `ELIGIBILITY_BLOCK_CLEARED`.

## Events Consumed

`CREDENTIAL_EXPIRED`.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] An expired credential creates a block.
- [ ] An unreadable block state makes Supply refuse.
- [ ] Clearing is audited.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Manual overrides (FIX-RISK-012).

## Open Decisions

OD-SUP-003-01

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (eligibility decisions). DONE only by the reconciliation after merge.
