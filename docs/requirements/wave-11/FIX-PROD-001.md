# FIX-PROD-001 - Production backup restore drill

**Status:** IN PROGRESS (Part 1 of 2, preparation, on branch `req/FIX-PROD-001-restore-guards`: the drill's rules for Production, proven locally, and the recovery section with every number "Not set"; Part 2, the live drill, waits for Production and OD-W11-05; plan `docs/implementation/FIX-PROD-001-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 04 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`).
**Priority:** P0
**Owner:** platform (recovery)
**Participating domains:** none (data platform); every schema is restored
**Client applications:** -
**Dependencies:** FIX-DEP-003, FIX-DEP-008, FIX-DATA-006; OD-W11-05, OD-W11-16
**Required reading:** IDS sections 55 to 57; Deployment Manifest section 19; `docs/runbooks/postgresql-restore.md`; `docs/runbooks/restore-drill.md`; `docs/runbooks/r2-deletion-and-recovery.md`; `docs/implementation/FIX-DATA-006-plan.md` (D2 to D12, OD-DATA-006-01 to -07); `scripts/recovery/restore-drill.mjs` and `restore-drill-rules.mjs`; counsel brief question 6 (`docs/01-business/founder-decisions/counsel-brief-2026-11.md`); `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove that Production's database can be brought back from a real provider backup, measure how long it takes, and record the owner's recovery targets, so that "A backup is not considered valid until restoration is tested" (IDS section 55) is met before paid production (Deployment Manifest section 19).

## User / Actor

The engineering lead (runs the drill at the owner's cue); the owner (turns backups on, approves each destructive step, sets RPO, RTO, frequency and retention).

## Who Does What

| Engineering | Owner | Counsel |
| --- | --- | --- |
| Extends the drill to restore a provider backup into a scratch target; times it; runs the post-restore checks; drafts the production-readiness specification's recovery section with "Not set" values | Turns on backups and PITR and pays (OD-W11-05); approves each Production step (OD-W11-16); writes the numbers into the specification | How long backups may keep erased data and what happens after a restore (OD-DATA-006-05, through OD-W11-14) |

## Preconditions

- Every dependency is DONE; Production has provider backups switched on (OD-W11-05) and at least one backup exists.
- The drill runs before any real user's data is in Production, or, if later, with the owner's approval of each step (OD-W11-16).

## Primary Flow

1. Extend the drill's accepted environments to include Production for a restore into a scratch target only (today `production` is refused, `scripts/recovery/restore-drill-rules.mjs:33`); never in place.
2. Restore the latest provider backup (and, if PITR is on, a chosen point) into the scratch target; run the existing post-restore checks (ledger version, table count and row totals, `migrate --plan`) and drop the scratch target, each live step recorded.
3. Time the restore end to end as the RTO input; record what an RPO would have been from the backup's time (`docs/implementation/FIX-DATA-006-plan.md:103`: the logical drill is "not an RTO").
4. Draft the recovery section of the production-readiness specification (W11-C4), IDS section 56 tiers listed, every number "Not set" until the owner sets it.
5. Review the drill's standing approval for test environments ("reviewed at FIX-PROD-001", `docs/runbooks/restore-drill.md:20`).
6. Record R2's Production protection as OD-W11-05 decides (`docs/runbooks/r2-deletion-and-recovery.md:34`).

## Business Rules / Invariants

- Never restore over the live database; never copy Production data out of Production (IDS section 32).
- Redis is rebuilt, never restored (IDS section 55; `postgresql-restore.md`).
- No number is compared against a target unless the owner has set it.
- The deletion-after-restore gap is listed, not closed here (FIX-PROD-005).

## Policy Decisions

RPO, RTO, frequency, retention: the owner's (OD-W11-05). Deleted data in backups: counsel's.

## Authorization

Every Production step is the owner's or approved by the owner (operating model section 6; OD-W11-15).

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

A scratch database created and dropped inside Production's PostgreSQL service; the drill log.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-DATA-006 record (marked scratch databases only, each run recorded).

## Acceptance Criteria

- [ ] A provider backup of Production is restored into a scratch target and checked; the scratch target is dropped (evidence recorded).
- [ ] The restore duration is recorded as the RTO input; the production-readiness specification's recovery section exists with the owner's values or "Not set". The section exists (`docs/05-platform/production-readiness-specification.md`); the duration waits for a real backup.
- [ ] The drill refuses an in-place restore and any target that is not marked scratch (tested). The rules are written and tested on containers (`scripts/recovery/restore-drill.test.mjs`, `production-restore.integration.mjs`). Not ticked: a real drill of Production exists only with Part 2, and this is read again then.
- [ ] The test-environment standing approval is reviewed and its outcome recorded.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Failure drills of other dependencies (FIX-PROD-004).
- Re-applying erasures after a restore (FIX-PROD-005, after counsel).
- A second region or disaster-recovery site.

## Open Decisions

OD-W11-05, OD-W11-16; carried OD-DATA-006-03, -04, -05, -06.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 0 recovery requirement (FIX-DATA-006): plan approved, independent review (HIGH: destructive data operation), CI on the exact head, runbooks and the specification draft updated, completion record with the live evidence. DONE only by the reconciliation after merge to `main`.
