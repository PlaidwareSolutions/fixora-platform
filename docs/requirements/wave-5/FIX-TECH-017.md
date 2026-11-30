# FIX-TECH-017 - Reconnect/conflict Sync Center

**Status:** IN PROGRESS (Part 1: every operation the app can hold today; criterion 1 waits on FIX-TECH-016 Parts 3 and 4 for photos, notes and checklist progress)
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 18 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** None (client only)
**Client applications:** Technician
**Dependencies:** FIX-TECH-016
**Required reading:** Technician App Specification (sections 4, 5, 7, 11, 14, 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`; Client Experience Standard sections 12, 13, 26

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show every pending upload, mutation and conflict in one place and walk the technician through reconnect and conflict review, so unsynced work is never hidden.

## User / Actor

Approved technicians.

## Preconditions

- FIX-TECH-016 is DONE.

## Primary Flow

1. Open `/sync`: list pending, committed, rejected and conflicted operations with their time and entity.
2. On reconnect, reauthenticate and replay; on a conflict, fetch current state, explain what changed, preserve the local draft and offer reapply or review.
3. Escalate with a support path where a person can resolve it (specification section 14).

## Business Rules / Invariants

- Conflicts affecting money, scope, safety or assignment are escalated, never silently resolved (Client Experience Standard section 26).
- The client does not overwrite server state; the server decides.
- No unsynced item is hidden from the Sync Center.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

Reads the server state the queue replays against; no new route unless the plan finds a gap.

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

- [ ] Every pending operation appears and clears on commit.
- [ ] A conflict shows current state, keeps the draft and offers review.
- [ ] A conflict on scope or assignment cannot be resolved without a server decision.

## Parts

Set by `docs/implementation/FIX-TECH-017-plan.md` ("Status of this row" and section 0), on the lead's ruling of 2026-11-29 (session A). This requirement **stays IN PROGRESS after Part 1 merges**; nothing in this file or the plan marks it DONE.

- **Part 1 (this build):** the Sync Center (`/sync`) for every operation the app can hold today: the offline queue's one allowlisted type (`service.record_finding`), the unresolved sends of the job, appointment and offer stores, and the answers held in this tab's memory. Criteria 2 and 3 are met; criterion 1 is met for everything the app can hold today.
- **Later (waits on FIX-TECH-016 Parts 3 and 4):** evidence metadata with photos held on the device (OD-TECH-016-01, founder), non-authoritative notes (G-TECH-016-1) and completion-checklist progress (G-TECH-016-2). Each appears in the Sync Center when its part adds it to the queue. Until then criterion 1 ("every pending operation appears") is not met for those kinds, because they cannot be pending.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The queue (FIX-TECH-016).
- Operations workbench views (Wave 8).

## Open Decisions

OD-W5-12.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.

## Hand-off from FIX-TECH-016 (2026-11-27)

Recorded by FIX-TECH-016 Part 1 (`docs/implementation/FIX-TECH-016-plan.md`, sections 2 and 9); not a change to this requirement's body.

- **A replay that finishes while the person is on another screen says nothing until the findings screen of that job is opened.** The app replays the queue on reconnect and at sign-in whatever screen is open; the answer is held in that tab's memory (`Replayer.take`, dropped at sign-out and on reload) and shown once on the job's findings screen. A conflict or a refusal is no longer on the device (its words exist only in that memory), so if the person reloads or opens another tab before visiting the findings screen, the words are lost. The Sync Center should surface answers as they arrive (`Replayer.onResult`) on any screen.
- The store to list is `fixora.technician.offline-queue.v1` through `OfflineQueue.list(ownerId)` and `subscribe`; it holds only `QUEUED` entries. Conflicted and refused operations are never stored, so "rejected and conflicted operations" of this requirement's primary flow can come only from the replayer's answers in memory, unless a decision allows keeping them on the device.
