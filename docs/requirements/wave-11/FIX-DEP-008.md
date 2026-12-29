# FIX-DEP-008 - Production promotion/rollback process

**Status:** IN PROGRESS (Part 1 of 2, the written half, on branch `claude/project-thread-ro7bgx`; plan `docs/implementation/FIX-DEP-008-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 02 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). The written half may start in group 1; the first Production promotion waits for FIX-DEP-003 Part 2 and the owner's approval.
**Priority:** P0
**Owner:** platform
**Participating domains:** none (deployment); every domain's migrations pass through it
**Client applications:** - (all five web clients)
**Dependencies:** FIX-DEP-007, FIX-DATA-002, FIX-OBS-001; OD-W11-23 (they gate the written, no-spend half); live: FIX-DEP-003, OD-W11-07, OD-W11-15 (they gate the first Production promotion; the `live:` convention of outline section 2)
**Required reading:** IDS sections 36 and 37; Deployment Manifest sections 14 to 16; `deploy/railway/README.md` ("Release order on Development and Staging", "A bad Staging deployment", "Deliberately not here"); `docs/implementation/FIX-DEP-007-plan.md` (D2, D9, D10, OD-DEP-007-01 to -07); `docs/implementation/FIX-DATA-002-plan.md` (findings M4, M5, M8, M13); `scripts/railway/smoke.mjs`; `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Release to Production only what Staging proved, behind the owner's approval, with database changes applied by a separate migration login, and be able to undo a bad release by a written, rehearsed procedure, so that a deployment never loses or corrupts real data and can always be reversed.

## User / Actor

The owner (approves each promotion; holds the migration credential); the engineering lead (prepares and, per OD-W11-15, executes or cues the promotion and rollback); CI and the read-only smoke check.

## Who Does What

| Engineering | Owner |
| --- | --- |
| The promotion procedure; the migration-login design and the pre-deploy step; the Production smoke check (read-only); the rollback procedure, rehearsed on Staging; the Manifest and IDS wording (M13) | Approves each promotion (OD-W11-15); creates and seals the migration credential; decides the immutable-build question and any registry spend (OD-W11-07); decides whether engineering may roll back alone |

## Preconditions

- The written half: FIX-DEP-007, FIX-DATA-002 and FIX-OBS-001 are DONE on `main`, and OD-W11-23 is adopted with the round (or overruled). The first promotion needs FIX-DEP-003 Part 2.
- OD-W11-07 decided before the promotion design is final; OD-W11-15 before any promotion; OD-W11-23 adopted (or overruled) before the migration step is built.

## Primary Flow

1. Promotion: a commit that is green in CI and has passed the Staging smoke check is promoted to Production after the owner's recorded approval (Manifest section 15). Whether the build is the same artefact or a rebuild of the same commit follows OD-W11-07; either way the Production version is checked against the Staging-tested commit.
2. Migrations: the pre-deploy step uses a separate migration login that owns the schemas; the application login has least privilege (finding M8; "no later than the first Production release", `docs/implementation/FIX-DEP-007-plan.md:27`). Production migrations follow expand/migrate/contract (IDS section 37).
3. The worker migration gate keeps refusing to start on pending migrations; whether a ledger ahead of the build is tolerated in Production is decided here (finding M5; Development and Staging only today, `FIX-DEP-007-plan.md:29`).
4. Smoke: a read-only Production smoke check (the tool refuses `production` today, `scripts/railway/smoke.test.mjs:632`) that never writes business data and reports an unreachable dependency as a failure.
5. Rollback: application rollback by redeploying the previous version; across a migration, roll forward or the planned contract step (`docs/implementation/FIX-DATA-002-plan.md:384`); written as the "Bad deployment rollback" runbook of IDS section 57 and rehearsed on Staging.
6. Release order wording: reconcile Manifest section 14 and IDS section 36 with what Production does (finding M13; OD-DEP-007-03).

## Business Rules / Invariants

- "Production deployment should be reversible" (IDS section 36); "Application deploys must be reversible" (Manifest section 16).
- No destructive migration in the same deployment that introduces new code (IDS section 37).
- A failed or ambiguous smoke check stops further Production promotions until fixed or reverted (the OD-DEP-007-07 rule, extended).
- Feature flags are preferred over emergency branches (IDS section 36).

## Policy Decisions

None.

## Authorization

Promotion and rollback in Production are the owner's (operating model section 6) unless OD-W11-15 delegates part of them.

## API Contracts

None changed. Web clients with a compatible API contract (Manifest section 3).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None new.

## Data Changes

The migration login and its grants (a database role change, created by the owner per OD-W11-15); release configuration.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-DEP-007 record. Each promotion records its commit, the approver and the UTC time.

## Acceptance Criteria

- [x] A promotion without the owner's recorded approval is refused (tested against a fixture). Evidence: `scripts/railway/promote.test.mjs`.
- [x] The pre-deploy step runs with the migration login; the application login cannot run DDL (tested on Staging or a CI database). Evidence: `platform/database/src/least-privilege.integration.test.ts` (a CI database), `cli.test.ts` and `roles.test.ts` beside it.
- [x] The Production smoke check is read-only and turns an unreachable dependency into a failure (tested).
- [ ] The rollback procedure is rehearsed on Staging with a recorded result; across a migration it rolls forward.
- [x] The Manifest and IDS release wording is reconciled (specification amendment, outline section 11). Evidence: the notes of 2026-12-01 in the Deployment Manifest (sections 14 to 16) and the IDS (sections 36, 37 and 57).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Creating Production (FIX-DEP-003, the owner).
- A container registry unless OD-W11-07 chooses it (then an ADR first).
- Blue/green or canary releases.

## Open Decisions

OD-W11-07, OD-W11-15, OD-W11-23; carried OD-DEP-007-03, OD-DEP-007-05, M5, M8, M13.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 0 deployment requirement files: plan approved, independent review (HIGH: infrastructure, migrations), CI on the exact head, manifests, runbook and docs updated, completion record including the first Production promotion and the Staging rollback rehearsal. DONE only by the reconciliation after merge to `main`.
