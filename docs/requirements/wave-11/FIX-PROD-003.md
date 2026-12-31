# FIX-PROD-003 - Load/performance baseline for critical journeys

**Status:** IN PROGRESS (Part 1, the journeys as load scenarios, and Part 1b, the money of the same run, both on a developer machine and in CI only; Part 2, the baseline on Staging, and Part 3, its findings, wait for Staging access and the pilot volume, OD-W11-10; plan `docs/implementation/FIX-PROD-003-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 06 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** none changed; every domain on the measured journeys is exercised
**Client applications:** - (the API and workers are measured; browser timings as the plan decides)
**Dependencies:** FIX-OBS-002, FIX-DEP-002, FIX-VS-002, FIX-VS-004, FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008; OD-W11-10, OD-W11-16, OD-W11-17
**Required reading:** IDS sections 47, 48, 64 (scaling rules), 65 (AI cost guardrails) and 67 (critical journeys); Deployment Manifest section 17; the app specifications' performance sections ("Numeric SLOs should be finalized with production telemetry rather than invented here", `docs/03-apps/homeowner-app-specification.md:323`); `deploy/railway/README.md` ("Cost control"); `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Know how the critical journeys behave at the pilot's expected volume and a stated margin above it, so that the pilot starts with measured headroom and the first production telemetry the app specifications wait for, without inventing service-level targets.

## User / Actor

The engineering lead (writes and runs the load scenarios); the owner (states the expected pilot volume, OD-W11-10; approves any Production run and any spend above the monitored budget).

## Who Does What

| Engineering | Owner |
| --- | --- |
| Load scenarios for the IDS section 67 journeys, provider test doubles, the measurement and the baseline record; picks the load-generation tool under the dependency rules | States the pilot volume (OD-W11-10); sets any threshold if wanted (OD-W11-17 option B); approves a Production run (OD-W11-16) and any extra hosting spend |

## Preconditions

- Every dependency is DONE (the journeys exist end to end on Staging).
- OD-W11-10 gives a volume; without it the baseline is labelled "engineering test load, not the pilot volume".

## Primary Flow

1. Script each critical journey of IDS section 67 that the pilot uses: diagnose, book and match, technician execution, scope change, payment and payout, Digital Twin update; plus the status stream and the outbox/worker path.
2. Replace external providers (Stytch, AI, payment, email) with their deterministic test doubles under load (OD-W11-17; IDS section 73 item 18).
3. Run on Staging (OD-W11-16) at the stated volume and at a multiple the plan states; record per journey p50 and p95 latency, error rate, queue depth and oldest age, database connections and slow statements, worker throughput (IDS section 47 metrics through FIX-OBS-002).
4. Record the baseline and the first bottleneck found; a bottleneck that would fail the pilot volume becomes a finding with an owner.
5. If the owner approves, one short run on Production before any real user, at the stated volume only.

## Business Rules / Invariants

- No pass/fail threshold unless the owner sets one (app specifications; OD-W11-17).
- No load against a live provider; no real personal data in load fixtures (IDS section 32).
- A load run never writes to a database that holds real data.

## Policy Decisions

Thresholds, if any, are the owner's.

## Authorization

Load accounts are synthetic test accounts with the permissions the journey needs; none is a staff account with power actions.

## API Contracts

None changed.

## Events Published

None new; the journeys publish their own events.

## Events Consumed

None new.

## Background Jobs

None new.

## Data Changes

Synthetic fixtures on Staging, removed after the run.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Each run records its commit, environment, volume, duration and cost readout (`scripts/railway/spend.mjs`).

## Acceptance Criteria

- [x] Each pilot journey has a load scenario that runs against provider doubles (tested in CI at a tiny volume).
  - Evidence (2026-12-31): `apps/api/src/load-journeys.integration.test.ts`, 5 tests, in CI run 52908520623 on `main` at `2101c4f65` (job `integration (api-2)`, green). Which journey is which scenario, and which provider is a double: `docs/implementation/FIX-PROD-003-plan.md`, sections 2, 4 and 8. It shows that the scenarios work, no figure.
- [ ] A baseline record exists per journey with the metrics above, its volume and its environment.
  - If email is switched on by then, the run needs a deterministic double for it (plan section 8).
- [ ] Any bottleneck that would fail the stated pilot volume is a recorded finding with an owner.

## Tests

Set by the plan. The scenarios themselves run in CI at a smoke volume so they stay current.

## Out of Scope

- Setting SLOs (the owner's if ever; the app specifications defer them to production telemetry).
- Autoscaling or new infrastructure (IDS section 64 scaling rules apply; a change is its own decision).
- Load against live providers.

## Open Decisions

OD-W11-10, OD-W11-16, OD-W11-17.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan approved, independent review at the tier the plan assigns, CI on the exact head, the baseline record and the scenarios on `main`, completion record. DONE only by the reconciliation after merge to `main`.
