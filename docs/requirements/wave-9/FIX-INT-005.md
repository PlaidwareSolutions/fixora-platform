# FIX-INT-005 - Intelligence Platform: authorization, policy, audit and failure tests

**Status:** READY
**Wave:** 9 - Growth + Intelligence
**Sequence:** 11 of 16 (approved, founder round 25 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** intelligence
**Participating domains:** Intelligence Platform
**Client applications:** -
**Dependencies:** FIX-INT-002, FIX-INT-004, FIX-ID-005, FIX-RISK-002
**Required reading:** Intelligence Platform Domain Specification sections 13 to 22 (`docs/04-domains/12-intelligence.md`); Architecture Constitution sections 21, 23 and 25; ADR-0012; the FIX-ENG-005 requirement file (the pattern); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 25 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 25 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove, before any dashboard or AI rollout screen uses the Intelligence routes, that only authorized staff can read analytics, that no read exposes a person, that projections rebuild faithfully, and that analytics failure never touches the business.

## User / Actor

Engineers and reviewers; the actors of the authorization matrix.

## Preconditions

- FIX-INT-002 and FIX-INT-004 are DONE.

## Primary Flow

1. Authorization matrix for every Intelligence route and actor kind, deny by default; negative tests for each cell.
2. PII-minimization proof: a scan of every table and route response for media, free text, contact data and addresses; small-group suppression at the boundary of OD-W9-15.
3. Rebuild proof: drop and rebuild each projection from the same events; the result equals the original (invariant 6).
4. Failure isolation: a failing Intelligence consumer or job, a full table, or a slow query never delays a diagnosis, booking, work order or payment path (section 17).
5. Consent proof: a case without the AI training and evaluation consent never gets an evaluation; a withdrawal excludes later evaluations and, until counsel says yes to de-identified retention, deletes the person's existing evaluation records (OD-W9-14, founder round 25)
6. Audit proof: `DefineMetric` and `RebuildProjection` are audited with actor and reason.

## Business Rules / Invariants

- "Analytics cannot mutate transactional domain truth" (invariant 1): an architecture test proves no Intelligence module imports another domain's command surface.

## Policy Decisions

None.

## Authorization

The matrix of step 1.

## API Contracts

No new routes; contract tests for FIX-INT-002's routes.

## Events Published

None new.

## Events Consumed

Duplicate-delivery battery over FIX-INT-004's consumers.

## Background Jobs

Failure and retry tests for FIX-INT-004's jobs.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Concurrency test for a rebuild racing new events. Ops fallback per OD-W9-24.

## Acceptance Criteria

- [ ] The authorization matrix is complete and every refused cell is tested.
- [ ] The PII scan passes and fails when a forbidden column or field is added by hand.
- [ ] Rebuild equality and failure isolation are tested.

## Tests

As above. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Dashboards (FIX-MGMT-011); AI rollout (FIX-MGMT-007, FIX-DIAG-011).

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W9-14, OD-W9-15, OD-W9-24.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns (HIGH proposed: privacy of derived data), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
