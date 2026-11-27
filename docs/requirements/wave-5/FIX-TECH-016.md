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

## Acceptance Criteria

- [ ] Each allowlisted operation queues offline and replays exactly once after reconnect.
- [ ] A non-allowlisted operation is refused offline and never queued.
- [ ] A stale-version replay returns a conflict and keeps the local draft.
- [ ] Pending operations survive reload and are cleared on sign-out.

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
