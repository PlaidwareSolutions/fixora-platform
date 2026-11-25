# FIX-TECH-007 - Record findings

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 06 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API; Diagnosis & AI and Home Intelligence (the brief, read-only)
**Client applications:** Technician
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-005, FIX-TECH-006
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the assigned technician record what they find on site as their own finding, shown apart from the AI hypothesis, so that technician truth is created and kept distinct.

## User / Actor

Approved, active technicians assigned to a visit.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. From the active job and the brief, open `/jobs/:id/findings`.
2. Record, save and review findings; confirm or modify the diagnosis; show the AI hypothesis clearly labelled as not a finding.
3. A save is pending until the server confirms it; show success, pending, rejected and recovery states.

## Business Rules / Invariants

- A technician-confirmed finding is never shown as, or merged into, the AI preliminary diagnosis (invariant 1).
- A draft may be saved offline; the authoritative record is the server's (Technician App Specification section 11; OD-W5-12).
- A refusal by the server (including a suspended assignee, OD-W4-10) is shown with its reason; the client does not guess.
- The diagnostic brief stays out of every cache (specification amendment of 2026-11-15).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`RecordTechnicianFinding` and `GetTechnicianFindings`.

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

- [ ] A finding round-trips and is shown separately from the AI brief.
- [ ] A refused save shows its reason and loses no draft.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Scope, evidence, parts, completion (other rows).
- Offline queue (FIX-TECH-016).

## Open Decisions

OD-W5-12; carried OD-W4-10, OD-W4-15, OD-W4-16.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
