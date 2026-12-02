# FIX-TECH-016 - Offline mutation queue

**Status:** DONE
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 17 of 24 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-001, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-010, FIX-TECH-012, FIX-API-003, FIX-API-004
**Required reading:** Technician App Specification (sections 7, 11, 14, 17, 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`; API and Contract Specification section 15; Client Experience Standard sections 12 to 14, 26

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let a technician keep working in poor connectivity by queuing only allowlisted operations, each replayed with an operation id and expected version and re-validated by the server.

## User / Actor

Approved technicians.

## Preconditions

- Every dependency is DONE.
- OD-W5-12 is decided or the placeholder is built.

## Primary Flow

1. Define the allowlist by operation type: draft finding updates, non-authoritative notes, evidence metadata, completion checklist progress.
2. Queue each with `operation_id`, `operation_type`, `operation_version`, entity id, expected entity version and creation time (Client Experience Standard section 13).
3. Replay the normal endpoints with the operation id as the idempotency key (API section 15, option A); do not add the batching endpoint until replay is burdensome.
4. Show every pending operation to the Sync Center (FIX-TECH-017).

## Business Rules / Invariants

- Never queue: job acceptance where an offer may have changed, arrival where policy requires a live assignment, final scope confirmation, customer scope approval, payment actions, eligibility-sensitive transitions, final completion where evidence or policy must be validated.
- On replay the server authenticates, re-authorizes, re-evaluates policy, validates the entity version, enforces idempotency, returns COMMITTED, CONFLICT, REJECTED or RETRYABLE_FAILURE, and audits material actions.
- Conflicts on scope, payment, assignment, safety or eligibility go to review and are never merged silently.
- Local data is minimized and its retention is OD-W5-12 and OD-W5-11; the brief is never persisted.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

Replay of the FIX-SVC-002 routes; whether replay needs a server-side change is set by the plan.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Local pending-operation envelopes only; non-authoritative.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Parts

Set by `docs/implementation/FIX-TECH-016-plan.md` (sections 7 and 9). This requirement **stays IN PROGRESS after the Part 1 merge**; it is DONE only when every part below is merged or the lead closes a gated part by ruling.

- **Part 1 (pull request #463):** the queue mechanism and the one operation type a recorded decision allows and a server command exists for: `service.record_finding` (the replay of `recordTechnicianFinding`, read as "draft finding updates": lead ruling of 2026-11-27, owner to confirm, register G-TECH-016-0). Offline Save on the findings screen is queued, replayed once with its key and version, and its answer shown; offline Accept refuses and keeps nothing. Only findings not yet answered are stored on the device.
- **Part 2 (ruled 2026-11-27, G-TECH-016-3 option A; delivered on branch `req/FIX-TECH-016-part2-appointment-taps`, plan section 10):** the appointment's en-route and arrival taps refuse offline and keep nothing (FIX-TECH-005 D5 is withdrawn): a tap while the device says it is offline is refused in place ("Nothing was sent and nothing is kept on this device"), nothing is sent on reconnect or on the next open, and a tap the Wave 4 build queued on a device is deleted unsent and the screen says so. Accepting a job offer, also on the never-queue list, refuses offline the same way; and by the lead's ruling of the review (G-TECH-016-4) no offer response, accept or decline, is ever sent without a tap: a stored one (an older build's offline attempt, or an online send whose answer was lost) is shown as not confirmed when the offer is opened and is sent, with the same key, only by the person's "Check with Fixora" after the offer is read again and only while it is still offered (plan section 10.7). Online taps are otherwise unchanged, including the same-key check of an answer lost while online. Every other technician write was checked (plan section 10.4); those left are registered (G-TECH-016-4), not changed.
- **Part 3 (evidence metadata with the photo held on the device): not built for the alpha.** OD-TECH-016-01 is decided, option A for the alpha (founder round 31, 2026-11-29): "Photos are added only while online; nothing of a photo is kept on a technician's device." **Ask again:** "To be asked again, with counsel, before the paid pilot." Part 3 is built only if that later answer allows a photo on the device.
- **Part 4 (non-authoritative notes and completion-checklist progress): nothing queued for the alpha.** Lead rulings of 2026-11-30 (below); G-TECH-016-1 and G-TECH-016-2 stay registered, marked "ruled for the alpha: nothing queued", not closed.

**Decisions and rulings of 2026-11-29 and 2026-11-30 (recorded 2026-11-30).**

- **OD-TECH-016-01, founder round 31 (2026-11-29), owner decision:** "option A for the alpha. Photos are added only while online; nothing of a photo is kept on a technician's device. To be asked again, with counsel, before the paid pilot." (`docs/01-business/founder-decisions/founder-round-31.md`). The placeholder that was in force (nothing of a photo on the device) is now the decided behaviour for the alpha.
- **G-TECH-016-1, lead ruling (session A, 2026-11-30):** no notes queue for the alpha. No Service Execution note record exists and none is added now; the offline allowlist stays `service.record_finding` only. **Revisit:** together with OD-TECH-016-01, before the paid pilot.
- **G-TECH-016-2, lead ruling (session A, 2026-11-30):** no checklist-progress queue for the alpha. It stays tied to G-TECH-012-2 (the founder's list of checklist items), which is not answered. **Revisit:** when G-TECH-012-2 is answered.
- The two lead rulings are product mechanics under the owner's adopt-and-report rule. They are not owner decisions and they may be reopened.

**Where the criteria stand once Part 2 merges** (restated 2026-11-30 after founder round 31 and the lead rulings above; each criterion has exactly one status; this is not a statement that the requirement is complete, and its status is decided by the lead at reconciliation):

- **AC-1 "Each allowlisted operation queues offline and replays exactly once after reconnect":**
  - draft finding updates (`service.record_finding`, G-TECH-016-0): built (evidence: unmocked `tests/e2e/src/specs/tech-016-offline-queue.spec.ts` "AC-1, AC-4"; unit `apps/technician/src/lib/offline-replay.test.ts`; plan section 4 and 8.2 B2, B7).
  - evidence metadata: not applicable under OD-TECH-016-01 option A (founder round 31) for the alpha; revisit when OD-TECH-016-01 is asked again, with counsel, before the paid pilot.
  - non-authoritative notes: ruled nothing-to-queue under the lead ruling of 2026-11-30 (G-TECH-016-1); revisit together with OD-TECH-016-01 before the paid pilot.
  - completion checklist progress: ruled nothing-to-queue under the lead ruling of 2026-11-30 (G-TECH-016-2); revisit when G-TECH-012-2 (the founder's list of checklist items) is answered.
- **AC-2 "A non-allowlisted operation is refused offline and never queued":** built (evidence: unit `lib/offline-queue.test.ts` and `lib/offline-taps.test.ts`; unmocked `tech-016-offline-queue.spec.ts` "AC-2" and `tech-016-appointment-taps.spec.ts`; plan sections 4, 8.2 B1 and B6, 10.3 and 10.6 B1, B5). The actions kept as an unresolved send and never sent without a tap (reschedule, cancel, the availability save, the visit time) are not on the never-queue list and stay registered (G-TECH-016-4).
- **AC-3 "A stale-version replay returns a conflict and keeps the local draft":** built (evidence: unmocked `tech-016-offline-queue.spec.ts` "AC-3"; unit `lib/offline-replay.test.ts`; plan sections 4, 8.2 B3 and 9 MAJOR-1).
- **AC-4 "Pending operations survive reload and are cleared on sign-out":** built (evidence: unmocked `tech-016-offline-queue.spec.ts` "AC-1, AC-4" and "AC-4"; unit `lib/offline-queue.test.ts`; plan sections 4 and 8.2 B4, B5).
- **Part 2 criterion (the appointment taps):** built (evidence: unmocked `tech-016-appointment-taps.spec.ts`; mocked `tech-005-enroute.spec.ts`; unit `lib/offline-taps.test.ts` and `lib/action-intents.test.ts`; plan sections 10.3 and 10.6 B1 to B4, B6).

Three of AC-1's four kinds are deferrals for the alpha with a named revisit point, not met criteria. **The requirement stays IN PROGRESS;** whether those deferrals let the row close for the alpha is the lead's call at reconciliation.

**Hand-off from FIX-TECH-017 (2026-11-29):** the Sync Center (`/sync`, `apps/technician/src/components/sync-center.tsx`, `lib/sync-center.ts`) lists the queue through `OfflineQueue.list` and the replayer's answer log (`Replayer.answers`), and draws no row for a type that is not queued. When Part 3 or Part 4 adds an allowlisted type, it also adds that type's rows (its words, its last try, its review in `reviewOf`) and its page of the specification amendment; until then nothing of a photo, a note or checklist progress appears there.

**Closed 2026-12-01 (reconciliation after train 3; founder round 32, `docs/01-business/founder-decisions/founder-round-32.md`):** DONE with the deferrals named above: nothing of a photo is kept on the device (OD-TECH-016-01, asked again with counsel before the paid pilot), and notes and completion-checklist progress are not queued offline (the lead rulings on G-TECH-016-1 and G-TECH-016-2, which stay registered and are asked again with OD-TECH-016-01 and G-TECH-012-2). The lines above that say the requirement stays IN PROGRESS describe it before that decision.

## Acceptance Criteria

Part 1, the queue and the finding replay:

- [ ] Each allowlisted operation queues offline and replays exactly once after reconnect.
- [ ] A non-allowlisted operation is refused offline and never queued (met for every action of the findings, scope, scope-change, evidence, parts and completion screens by Part 1, and for the en-route and arrival taps and the job-offer acceptance by Part 2, where a stored offer response is also never sent without a tap).
- [ ] A stale-version replay returns a conflict and keeps the local draft (on the screen and in the form, in memory only: the device keeps nothing of it, review fix round MAJOR-1).
- [ ] Pending operations survive reload and are cleared on sign-out.

Part 2, the appointment taps (G-TECH-016-3 option A):

- [ ] "I'm on my way" and "I've arrived" tapped while the device says it is offline send nothing and keep nothing; a tap already queued on a device by the Wave 4 build is dropped, never sent.

Parts 3 and 4: written if their gate is reopened (OD-TECH-016-01 before the paid pilot; G-TECH-016-1 with it; G-TECH-016-2 with G-TECH-012-2).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Sync Center screen (FIX-TECH-017).
- The batching endpoint.
- Full offline replication of history.

## Open Decisions

OD-W5-11, OD-W5-12. OD-TECH-016-01 decided for the alpha (founder round 31, option A; ask again with counsel before the paid pilot). G-TECH-016-1 and G-TECH-016-2 registered, ruled for the alpha: nothing queued (lead, 2026-11-30).

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
