# FIX-TECH-017 - Reconnect/conflict Sync Center

**Status:** DONE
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

**Closed 2026-12-01 (reconciliation after train 3; founder round 32, `docs/01-business/founder-decisions/founder-round-32.md`):** DONE with the deferrals named above: no pending upload exists because nothing of a photo is kept on the device (OD-TECH-016-01, asked again with counsel before the paid pilot), and notes and completion-checklist progress are not queued offline (the lead rulings on G-TECH-016-1 and G-TECH-016-2, which stay registered and are asked again with OD-TECH-016-01 and G-TECH-012-2), so the Sync Center has no row for them. The lines above that say the requirement stays IN PROGRESS describe it before that decision.

## Acceptance Criteria

- [ ] Every pending operation appears and clears on commit.
- [ ] A conflict shows current state, keeps the draft and offers review.
- [ ] A conflict on scope or assignment cannot be resolved without a server decision.

## Parts

Set by `docs/implementation/FIX-TECH-017-plan.md` ("Status of this row" and section 0), on the lead's ruling of 2026-11-29 (session A). This requirement **stays IN PROGRESS after Part 1 merges**; nothing in this file or the plan marks it DONE.

- **Part 1 (this build):** the Sync Center (`/sync`) for every operation the app can hold today: the offline queue's one allowlisted type (`service.record_finding`), the unresolved sends of the job, appointment and offer stores, and the answers held in this tab's memory. Criteria 2 and 3 are built; criterion 1 is built for everything the app can hold today (statuses below).
- **Later (only if a decision below is reopened):** evidence metadata with photos held on the device, non-authoritative notes and completion-checklist progress. None of them can be pending for the alpha (2026-11-30 entry below), so the Sync Center has no row for them. Each appears in the Sync Center if and when its FIX-TECH-016 part adds it to the queue.

**Decisions and rulings of 2026-11-29 and 2026-11-30 (recorded 2026-11-30).**

- **OD-TECH-016-01, founder round 31 (2026-11-29), owner decision:** "option A for the alpha. Photos are added only while online; nothing of a photo is kept on a technician's device. To be asked again, with counsel, before the paid pilot." (`docs/01-business/founder-decisions/founder-round-31.md`).
- **G-TECH-016-1, lead ruling (session A, 2026-11-30):** no notes queue for the alpha; no Service Execution note record exists and none is added now; the offline allowlist stays `service.record_finding` only. **Revisit:** together with OD-TECH-016-01, before the paid pilot.
- **G-TECH-016-2, lead ruling (session A, 2026-11-30):** no checklist-progress queue for the alpha; it stays tied to G-TECH-012-2 (the founder's list of checklist items), which is not answered. **Revisit:** when G-TECH-012-2 is answered.
- The two lead rulings are product mechanics under the owner's adopt-and-report rule. They are not owner decisions and they may be reopened. Both gaps stay registered, marked "ruled for the alpha: nothing queued", not closed.

**Where the criteria stand once Part 1 merges** (restated 2026-11-30; each criterion has exactly one status; this is not a statement that the requirement is complete, and its status is decided by the lead at reconciliation):

- **Criterion 1 "Every pending operation appears and clears on commit":**
  - queued findings (`service.record_finding`) and the unresolved sends of the six intent stores: built (evidence: unit `apps/technician/src/lib/sync-center.test.ts` and `lib/offline-replay.test.ts`; unmocked `tests/e2e/src/specs/tech-017-sync-center.spec.ts` "AC-1"; mocked `tech-017-sync-center-states.spec.ts` "kept sends of every store are listed"; plan sections 4, 7.2 B5, B6 and 9.3).
  - pending uploads (photos and evidence metadata): not applicable under OD-TECH-016-01 option A (founder round 31) for the alpha; revisit when OD-TECH-016-01 is asked again, with counsel, before the paid pilot.
  - non-authoritative notes: ruled nothing-to-queue under the lead ruling of 2026-11-30 (G-TECH-016-1); revisit together with OD-TECH-016-01 before the paid pilot.
  - completion checklist progress: ruled nothing-to-queue under the lead ruling of 2026-11-30 (G-TECH-016-2); revisit when G-TECH-012-2 (the founder's list of checklist items) is answered.
- **Criterion 2 "A conflict shows current state, keeps the draft and offers review":** built (evidence: unmocked `tech-017-sync-center.spec.ts` "AC-2"; unit `reviewOf` in `lib/sync-center.test.ts`; plan sections 4 and 7.2 B1, B7).
- **Criterion 3 "A conflict on scope or assignment cannot be resolved without a server decision":** built (evidence: mocked `tech-017-sync-center-states.spec.ts` both "AC-3" tests; unit `reviewOf` in `lib/sync-center.test.ts`; plan sections 4 and 7.2 B1, B2).

Three of criterion 1's kinds are deferrals for the alpha with a named revisit point, not met criteria. **The requirement stays IN PROGRESS.**

**Hand-off to the Sync Center (2026-11-30).** The "pending upload" part of criterion 1 is empty by decision (OD-TECH-016-01 option A for the alpha): nothing of a photo is on the device, so there is nothing to list. Notes and checklist progress are ruled nothing-to-queue (G-TECH-016-1, G-TECH-016-2). When any of these is revisited and a type is added to the queue, the Sync Center gets its row then (its words, last try and review), as plan hand-off H-1 already says; H-1 stays.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The queue (FIX-TECH-016).
- Operations workbench views (Wave 8).

## Open Decisions

OD-W5-12. OD-TECH-016-01 decided for the alpha (founder round 31, option A; ask again with counsel before the paid pilot). G-TECH-016-1 and G-TECH-016-2 registered, ruled for the alpha: nothing queued (lead, 2026-11-30).

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.

## Hand-off from FIX-TECH-016 (2026-11-27)

Recorded by FIX-TECH-016 Part 1 (`docs/implementation/FIX-TECH-016-plan.md`, sections 2 and 9); not a change to this requirement's body.

- **A replay that finishes while the person is on another screen says nothing until the findings screen of that job is opened.** The app replays the queue on reconnect and at sign-in whatever screen is open; the answer is held in that tab's memory (`Replayer.take`, dropped at sign-out and on reload) and shown once on the job's findings screen. A conflict or a refusal is no longer on the device (its words exist only in that memory), so if the person reloads or opens another tab before visiting the findings screen, the words are lost. The Sync Center should surface answers as they arrive (`Replayer.onResult`) on any screen.
- The store to list is `fixora.technician.offline-queue.v1` through `OfflineQueue.list(ownerId)` and `subscribe`; it holds only `QUEUED` entries. Conflicted and refused operations are never stored, so "rejected and conflicted operations" of this requirement's primary flow can come only from the replayer's answers in memory, unless a decision allows keeping them on the device.
