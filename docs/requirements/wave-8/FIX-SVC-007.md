# FIX-SVC-007 - Service Execution: staff reads of needs-person records and of refused completions

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row (`-`) before sequence 15 of the Wave 8 sequence (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Part of the minimal Operations surface before invited users, with FIX-OPSW-011 (OD-W8-16 A); lands before FIX-OPSW-011 so that its lists are case sources.
**Priority:** P1
**Owner:** service-execution
**Participating domains:** Service Execution
**Client applications:** none directly (consumed by FIX-OPSW-011)
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-FUL-008
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`), sections 7, 8 and 20; `docs/execution/wave-5/founder-decisions-needed.md` (OD-W5-02, the note of 2026-11-25); the FIX-SVC-002, FIX-SVC-004 (D-14) and FIX-SVC-005 records; the FIX-FUL-008 record (H-4); `docs/runbooks/staff-script.md`; `platform/retention/src/registry.ts` (the deferred classes); `docs/execution/wave-8/outline.md` (H-4, H-5, W8-C8); `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-06, OD-W8-12, OD-W8-14)

> Draft written with correction W8-C8 (`docs/execution/wave-8/outline.md` section 8), approved in founder round 23 (2026-11-27) (OD-W8-01 A; `docs/01-business/founder-decisions/founder-round-23.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Carry the two OD-W5-02 option B items no row or follow-up holds: a staff read of the needs-person records (`work-order.creation-needs-person`, `work-order.visit-not-reached`), and a record and staff list of refused completions (completions refused for unconfigured conditions, and a completion refused because no completion policy version is active, `POLICY_UNRESOLVED`, which writes nothing today).

## User / Actor

Staff holding the Service Execution staff permissions (`platform_admin`, and `ops_agent` for cases and queues under OD-W8-03 B, as the plan sets within that answer).

## Preconditions

- Every dependency is DONE.
- OD-W8-14 decided in founder round 23 (2026-11-27) (A): the needs-person records open a case once their owning domain publishes an event for them; one case per subject and kind.
- OD-W8-06 decided (A): identifiers, status and the facts the case needs by default.

## Primary Flow

1. Write `docs/implementation/FIX-SVC-007-plan.md`.
2. A paged, authorized, audited staff read of the needs-person records.
3. A durable record of each refused completion (the refusal reason and the work order, never a homeowner's personal detail), and a paged staff list of them.
4. Where the plan finds it needed for OD-W8-14, the producer-side event Service Execution publishes for a needs-person record or a refused completion (registered in the event catalog, through the outbox), so that FIX-OPS-004 can open a case without reading another schema.

## Business Rules / Invariants

- Read and record only: no route here changes a work order; resolutions go through the existing Service Execution commands (specification section 20).
- A refusal still refuses: recording it does not let the completion through.
- The new record is under a deferred retention class (never purged until counsel and the owner name a period; OD-W8-12).

## Policy Decisions

None new; `POLICY_UNRESOLVED` stays a refusal.

## Authorization

Server-side, the staff factor and session rules (ADR-0014).

## API Contracts

The staff read routes the plan adds to `contracts/api/openapi.yaml` (beside `GET /api/v1/manage/pending-scope-changes` and `GET /api/v1/manage/unconfirmed-rejection-paths`).

## Events Published

Set by the plan (see Primary Flow step 4); none without a catalog entry.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

A table for refused completions, if the plan records them in Service Execution (one migration, number reserved per lane; retention class registered as deferred).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Recording a refusal is idempotent per completion attempt.
- Until FIX-OPSW-011 exists, the named engineer reads these lists through the audited script (OD-W5-02 option A).

## Acceptance Criteria

- [ ] Staff read the needs-person records and the refused completions through the routes; any other principal is refused (negative-tested).
- [ ] A completion refused for an unconfigured condition, and one refused with `POLICY_UNRESOLVED`, each leave exactly one record and change nothing else (tested).
- [ ] Every new table is in the retention registry, deferred.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The staff close, its list of frozen work orders and the `CANCELLED` edge (the Wave 5 follow-up of OD-SVC-003-02, merged as pull request #462).
- The `platform.job_failures` read (FIX-PLAT-009).
- Any fee or refund consequence (round 21, not decided).

## Hand-offs Carried In

- OD-W5-02, the note of 2026-11-25: the needs-person read and the refused-completion list (outline H-4). If the frozen-work-order list leaves out work orders frozen because their technician is not `ACTIVE`, this plan records the gap and returns it to the owner rather than building a second list (outline H-4).
- FIX-SVC-004 D-14: "the audit row is the record until Operations, Wave 8".

## Open Decisions

OD-W8-06 (decided A), OD-W8-12 (retention; counsel), OD-W8-14 (decided A).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan recorded, independent review at tier HIGH (staff reads of service records), CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
