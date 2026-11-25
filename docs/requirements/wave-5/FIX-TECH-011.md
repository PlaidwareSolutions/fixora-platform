# FIX-TECH-011 - Parts recording

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 12 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the technician record parts used or planned on the work order, as append-friendly history that later feeds the home's record asynchronously.

## User / Actor

Approved, active technicians assigned to a visit.

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. Open `/jobs/:id/parts`; record a part (what the specification and plan allow), review the list, record "none" explicitly where the plan allows.
2. Show the server-confirmed entry; a correction is a new entry, not an edit of history.

## Business Rules / Invariants

- Installed parts are append-friendly history (invariant 6).
- The screen records no price or cost (OD-W5-04).
- Part fields beyond what the specification states are set by the plan with Home Intelligence (A-7).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`RecordInstalledPart`, `RecordWorkTask`.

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

- [ ] A part round-trips and appears in the list after server confirmation.
- [ ] A correction appends and never rewrites a prior entry.
- [ ] No price field exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Parts pricing (Wave 6).
- Digital Twin learning (FIX-VS-008, Wave 7).

## Open Decisions

OD-W5-04.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.

## Note 2026-11-25 (planning, FIX-TECH-011 plan)

Recorded by the plan (`docs/implementation/FIX-TECH-011-plan.md`) with the lead's ruling on its D-3; the text above is unchanged.

- **Built:** the parts screen records installed parts (description, quantity, optional maker, model and serial number) through `RecordInstalledPart`, lists every part from a new technician read `GetInstalledParts` (`GET /api/v1/technician/work-orders/{workOrderId}/parts`), and corrects a part by a new entry that supersedes it.
- **"Record 'none' explicitly" is not built:** no command or field records that no parts were used; the screen says "No parts are recorded on this job" as a statement of what the server holds (gap G-TECH-011-2).
- **"Used or planned" is built as used only:** the server records installed parts only (gap G-TECH-011-3).
- **`RecordWorkTask` is not built here:** no read of tasks exists and a part needs no task (gap G-TECH-011-4).
