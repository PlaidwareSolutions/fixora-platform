# FIX-PLAT-009 - Staff reads of platform records: audit events and job failures

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row (`-`) before sequence 18 of the Wave 8 sequence (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). "Audit last among the reads": it changes a platform package every domain writes to, so it waits for a quiet slot.
**Priority:** P1
**Owner:** platform
**Participating domains:** none written. Platform capabilities `platform/audit` and `platform/outbox` (read only); Customer & Identity (authorizer)
**Client applications:** none directly (consumed by FIX-OPSW-012 and FIX-MGMT-013)
**Dependencies:** FIX-SEC-003, FIX-EVT-003, FIX-ID-005; OD-W8-08
**Required reading:** the FIX-SEC-003 record (the audit writer, `platform/audit`); the FIX-EVT-003 record (`platform.job_failures`); the FIX-ID-005 record (staff authorization); ADR-0012, ADR-0014; Architecture Constitution sections 20 and 21; `docs/execution/wave-5/founder-decisions-needed.md` (OD-W5-02, the note of 2026-11-25); `docs/execution/wave-8/outline.md` (G-3, H-4, W8-C4); `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-08)

> Draft written with correction W8-C4 (`docs/execution/wave-8/outline.md` section 8), approved in founder round 23 (2026-11-27) (OD-W8-01 A; `docs/01-business/founder-decisions/founder-round-23.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give authorized staff a server read of `platform.audit_events` and of `platform.job_failures`: the audit package has no read and `job_failures` has no route today (outline G-3), while FIX-OPSW-012 and FIX-MGMT-013 need the audit read and OD-W5-02 option B needs the read of exhausted deliveries.

## User / Actor

Staff holding `platform_admin` (OD-W8-08 A).

## Preconditions

- Every dependency is DONE.
- OD-W8-08 decided in founder round 23 (2026-11-27) (A): audit history is readable by `platform_admin` only, and every read writes its own audit row.

## Primary Flow

1. Write `docs/implementation/FIX-PLAT-009-plan.md`: the read ports in `platform/audit` and `platform/outbox`, the filters (by subject identifier, actor, action, time window; the plan names them), paging, and the staff routes.
2. An authorized, paged, audited read of `platform.audit_events`.
3. An authorized, paged, audited read of `platform.job_failures` (exhausted jobs and deliveries), the OD-W5-02 option B item.
4. Declare the routes' permissions in the identity permission seed (held by `platform_admin`).

## Business Rules / Invariants

- Read only: no route edits or deletes an audit row or a job failure.
- Every audit read is itself audited (OD-W8-08 A).
- What a row shows follows OD-W8-06 A: identifiers, actions and times by default; no personal detail beyond what the row already summarizes (Operations Domain Specification section 15: "Audit payloads summarize change without copying unnecessary sensitive content").

## Policy Decisions

None.

## Authorization

Server-side: `platform_admin` only (OD-W8-08 A; `ops_agent` holds no audit read); the staff factor and session rules of ADR-0014.

## API Contracts

The staff read routes the plan adds to `contracts/api/openapi.yaml`, with stable error codes.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None, unless the plan needs a read index (then a migration, stated in the plan).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- The read never blocks the audit writer or the outbox; the plan states the query bounds.
- No secret or token appears in a returned row.

## Acceptance Criteria

- [ ] A `platform_admin` reads audit events and job failures through the routes, paged and filtered; each read writes an audit row (tested).
- [ ] Any other principal, including `ops_agent`, is refused (negative-tested).
- [ ] No route writes, edits or deletes an audit row or a job failure.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The screens (FIX-OPSW-012, FIX-MGMT-013).
- A retention period for audit rows (counsel and the owner).

## Hand-offs Carried In

- OD-W5-02 option B (the note of 2026-11-25): a staff read of `platform.job_failures` (outline H-4).
- Outline G-3: `platform/audit` is write-only.

## Open Decisions

OD-W8-08 (decided A).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan recorded, independent review at tier HIGH (staff authority and audit data), CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
