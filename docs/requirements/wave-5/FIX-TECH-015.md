# FIX-TECH-015 - PWA install/update behavior

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 19 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). After the offline queue (FIX-TECH-016): the update strategy must migrate or safely reject pending local state.
**Priority:** P1
**Owner:** platform
**Participating domains:** None (client only)
**Client applications:** Technician
**Dependencies:** FIX-TECH-001, FIX-HO-001, FIX-TECH-016
**Required reading:** Technician App Specification (sections 1, 11, 17 to 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`; Client Experience Standard sections 9 to 11, 32

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make the technician app installable and update-safe: manifest, service worker, versioned caches and an update that never interrupts a critical workflow.

## User / Actor

Approved technicians.

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. Add the web app manifest, icons and the service worker with the default cache policy of Client Experience Standard section 10.
2. Expose app name, version, build id, deploy time and the supported API contract range.
3. Detect a new build, decide whether the current workflow can safely reload, notify when action is needed, version caches, preserve compatible drafts and safely reject incompatible pending state.

## Business Rules / Invariants

- Never blindly cache payment state, scope approvals, eligibility or policy decisions, privileged responses or signed media URLs.
- A new service worker never silently interrupts a critical workflow.
- The diagnostic brief is not cached (specification amendment of 2026-11-15).
- Update failures are telemetry (section 11, item 7).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

None.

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

- [ ] The app installs and reports its version and build.
- [ ] A new build with a pending queue does not reload until safe, and incompatible pending state is rejected visibly.
- [ ] The cache never holds the items listed as never cached (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Push notifications (Wave 7).
- The homeowner PWA (FIX-HO-018, Wave 7).

## Open Decisions

None new; carried the brief cache rule.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
