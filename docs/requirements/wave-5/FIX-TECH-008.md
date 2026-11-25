# FIX-TECH-008 - Confirm scope

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 07 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the technician confirm or revise the proposed scope so that work starts only on a server-confirmed scope version.

## User / Actor

Approved, active technicians assigned to a visit.

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. From findings, open `/jobs/:id/scope` and show the current proposed scope and its version.
2. Confirm it, or revise it and confirm; show the server-confirmed scope version.
3. Offer start of work only when the server says the scope state allows it.

## Business Rules / Invariants

- Final scope confirmation needs live server validation; it is not queued offline (Technician App Specification section 11).
- Technician confirmation is required before work (OD-W5-03 placeholder); the AI result alone never commits scope (roadmap Phase G invariant).
- The screen shows no price or amount (OD-W5-04).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`ConfirmScope`, `StartWork`, `GetCurrentScope`, `GetScopeHistory`.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] Scope confirmation round-trips and shows the immutable version.
- [ ] Work cannot be started while the server reports no valid scope.
- [ ] A stale version produces a conflict view, never a silent overwrite.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Scope change (FIX-TECH-009).
- Price and payment (Wave 6).

## Open Decisions

OD-W5-03, OD-W5-04.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
