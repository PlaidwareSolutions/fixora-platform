# FIX-TECH-014 - Credential alerts

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 16 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Independent of Service Execution; may start any time after the entry gates (outline G-14).
**Priority:** P1
**Owner:** platform
**Participating domains:** Marketplace Supply and Trust & Risk through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-001, FIX-SUP-002, FIX-SUP-004, FIX-RISK-010
**Required reading:** Technician App Specification (sections 3, 4, 8, 13, 14); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make credential or eligibility blocks explicit before a technician travels, by showing credential state and alerts in the app.

## User / Actor

Approved technicians.

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. Show credential and eligibility state on Today and in `/credentials`, from the server's answer.
2. Show an alert for an expired, suspended or blocked state; show no lead-time warning unless OD-W5-13 gives one.

## Business Rules / Invariants

- The client holds no eligibility rule; it shows the server's decision.
- Credential documents stay in private storage; the screen shows state, not documents.
- Alerts are in-app until Engagement exists (OD-W5-13).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

Existing Supply and Trust & Risk queries the plan names; no new backend unless the plan finds a gap.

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

- [ ] An expired, suspended or blocked state shows an alert from the server.
- [ ] No lead-time warning appears until OD-W5-13 is decided.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Message channels (Wave 7).
- Credential upload (FIX-CON-005 for the contractor).

## Open Decisions

OD-W5-13.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
