# FIX-TECH-016 - Offline mutation queue

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 17 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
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
- **Part 3 (gated on OD-TECH-016-01, founder, privacy):** evidence metadata, with the photo held on the device under the founder's rule. Not built while the placeholder (nothing of a photo on the device) stands.
- **Part 4 (gated on G-TECH-016-1 and G-TECH-016-2):** non-authoritative notes and completion-checklist progress, each once a server record exists.

**Where the criteria stand once Part 2 merges.** Met: AC-2 ("A non-allowlisted operation is refused offline and never queued") for every technician action on the never-queue list, the en-route and arrival taps and the job-offer acceptance included, and no offer response is sent without a tap (the actions still attempted offline and kept as an unresolved send, reschedule, cancel, the availability save and the visit time, are never sent without a tap and are not on the list: G-TECH-016-4); AC-3 and AC-4 for the one allowlisted type; the Part 2 criterion below. AC-1 ("Each allowlisted operation queues offline and replays exactly once after reconnect") is met for the allowlist as it stands in code (`service.record_finding`, G-TECH-016-0), but Primary Flow step 1 defines the allowlist as four types ("draft finding updates, non-authoritative notes, evidence metadata, completion checklist progress") and three of them are not built: evidence metadata waits on the founder (OD-TECH-016-01) and notes and checklist progress wait on server records that do not exist (G-TECH-016-1, G-TECH-016-2). **The requirement therefore stays IN PROGRESS after Part 2 merges.** By the rule above it can be DONE without Parts 3 and 4 only if the lead closes each gated part by ruling; nothing in this record closes or drops them.

**Hand-off from FIX-TECH-017 (2026-11-29):** the Sync Center (`/sync`, `apps/technician/src/components/sync-center.tsx`, `lib/sync-center.ts`) lists the queue through `OfflineQueue.list` and the replayer's answer log (`Replayer.answers`), and draws no row for a type that is not queued. When Part 3 or Part 4 adds an allowlisted type, it also adds that type's rows (its words, its last try, its review in `reviewOf`) and its page of the specification amendment; until then nothing of a photo, a note or checklist progress appears there.

## Acceptance Criteria

Part 1, the queue and the finding replay:

- [ ] Each allowlisted operation queues offline and replays exactly once after reconnect.
- [ ] A non-allowlisted operation is refused offline and never queued (met for every action of the findings, scope, scope-change, evidence, parts and completion screens by Part 1, and for the en-route and arrival taps and the job-offer acceptance by Part 2, where a stored offer response is also never sent without a tap).
- [ ] A stale-version replay returns a conflict and keeps the local draft (on the screen and in the form, in memory only: the device keeps nothing of it, review fix round MAJOR-1).
- [ ] Pending operations survive reload and are cleared on sign-out.

Part 2, the appointment taps (G-TECH-016-3 option A):

- [ ] "I'm on my way" and "I've arrived" tapped while the device says it is offline send nothing and keep nothing; a tap already queued on a device by the Wave 4 build is dropped, never sent.

Parts 3 and 4: written when their gate opens.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Sync Center screen (FIX-TECH-017).
- The batching endpoint.
- Full offline replication of history.

## Open Decisions

OD-W5-11, OD-W5-12.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
