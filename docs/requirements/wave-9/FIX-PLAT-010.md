# FIX-PLAT-010 - Feature flag store and governed write path

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** unnumbered row (`-`) before sequence 13 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Starts early in lane C (depends only on merged work) and precedes FIX-MGMT-006.
**Priority:** P1
**Owner:** platform
**Participating domains:** none (platform)
**Client applications:** - (used by FIX-MGMT-006)
**Dependencies:** FIX-PLAT-007, FIX-DATA-002, FIX-DATA-003, FIX-SEC-003, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0012, ADR-0014; OD-W9-18
**Required reading:** `platform/feature-flags/README.md`; `docs/implementation/FIX-PLAT-007-plan.md` (discrepancies 2 to 6, findings F-3 to F-13); Initial Deployment Specification section 38; Architecture Constitution section 13; API and Contract Specification (`/api/v1/manage/feature-flags`); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Draft written with correction W9-C4 (`docs/execution/wave-9/outline.md` section 8), approved in founder round 27 (2026-11-28) (OD-W9-01 A; `docs/01-business/founder-decisions/founder-round-27.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give the flags declared in code a durable, versioned, audited state that authorized staff can change and roll back, so that a rollout no longer needs a deployment. Today "no table, migration or environment variable" exists (`platform/feature-flags/README.md`, finding F-3), by the owner's rule of 2026-11-02: "No database-backed feature-flag store in Wave 1" (`docs/execution/wave-1/execution-sequence.md` line 17; `docs/implementation/FIX-DIAG-007-plan.md` line 218, "no flag store (a founder rule)"). This row adds the store that rule kept out of Wave 1, so it exists only if the founder approves it (OD-W9-01, question 1 of the Wave 9 round).

## Primary Flow

1. A `platform.feature_flags` store (Initial Deployment Specification section 38: "can live in PostgreSQL with cached reads") holding versioned flag states in the shape `resolveFlag` reads (`{ flag, version, rules }`).
2. A PostgreSQL `FlagSource` composed by the API and worker bootstraps; an unreadable store resolves off (FIX-PLAT-007 D-4).
3. Governed write commands with an expected version, a reason and an audit row; a second staff member, different from the proposer, approves every flag change (founder round 27); only `platform_admin` may write (the operations-agent role holds no flag permission); rollback as a new version.
4. Routes `GET /api/v1/manage/feature-flags` and `POST /api/v1/manage/feature-flags/{id}/rollouts` (closes F-10's naming note).

## Business Rules / Invariants

- A flag never replaces authorization, consent or safety policy (Constitution section 13 rules 1 to 3); a state can only target the five dimensions of FIX-PLAT-007 D-3.
- Only flags declared in code can hold state; no default value is ever stored.

## Out of Scope

The Management screen (FIX-MGMT-006); client delivery of resolved flags (F-13) unless the plan adds it; AI rollout (FIX-DIAG-011).

## Open Decisions

OD-W9-01 (the store itself, approved in founder round 27), OD-W9-18 (adopted A; the second person decided in founder round 27).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
