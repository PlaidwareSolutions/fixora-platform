# Claude Implementation Prompt - FIX-EVT-003B

IMPLEMENT **FIX-EVT-003B - Events: redispatch of a job lost from Redis after publication**

Wave 2 sequence: **carried in (merges before FIX-VS-002; delivered before the first invited users)**

## Dependencies

FIX-EVT-003, FIX-ID-004

Do not start until every dependency is DONE on `main` and every named ADR is Accepted on `main`, and the Wave 2 entry gates of `docs/execution/wave-2/execution-sequence.md` hold. The owner approved one early start on 2026-11-03 (lane A: FIX-DIAG-001 and FIX-DIAG-003 only); this item is not part of it. If a dependency is not met, stop and report which.

**Start analysis:** CANNOT START before FIX-ID-004 is DONE on `main`: the consumer runner and the worker are the code this item changes.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Repository & Workspace Specification
6. FIX-EVT-003 requirement (Redis Usage line); `docs/implementation/FIX-ID-004-plan.md` section 1.11 (finding N) and section 2.5; decision D13 of the same plan
7. FD-14 statement 8 (`docs/01-business/founder-decisions/`)
8. `docs/execution/wave-2/execution-sequence.md` and `docs/execution/wave-2/founder-decisions-needed.md` (section 1, decision of 2026-11-03, item 2)
- Authoritative requirement: `docs/requirements/wave-2/FIX-EVT-003B.md`

## Objective

Stop an event being lost because Redis lost its job after the dispatcher had marked the outbox row published. Close open limitation N of the FIX-ID-004 plan before the first invited users.

## Non-Negotiable Rules

- One monorepo; five clients and three backend deployables. No new deployable, database, queue or domain dependency. A new service needs an ADR.
- No cross-domain table write or repository/infrastructure import; state changes only through the owning domain's operations (ADR-0011).
- Critical events use the transactional outbox; consumers are idempotent (`consumeOnce`).
- Do not change event payloads, registry entries or consumer business rules.
- Do not invent values: the retention window is FD-14 statement 8 (30 days); any other number is a named placeholder in configuration, recorded in the plan.
- No event payload, job payload or personal data in a log, record or analytics event; event ids only.
- Material architecture change (Constitution section 31) means an ADR proposal; stop only the affected portion.
- Do not edit specifications or the catalog: write proposed amendments in the plan.

## Phase 1 - Plan Before Code

Follow operating model section 2:

1. Confirm eligibility as above.
2. Create `req/FIX-EVT-003B-<slug>` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-EVT-003B-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. Review tier: **STANDARD**.
4. The plan covers the Primary Flow, the acceptance criteria mapped to tests, the files and packages expected to change, the shared-file ownership with any requirement running at the same time, and a numbered decision list (recommended option, alternatives, what adopting it permits). The detection rule, sweep interval and publication mark are decided there.
5. Validate the plan against the Constitution and the accepted ADRs.
6. Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption. A decision that changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, label the PR `needs-owner`, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires, then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-EVT-003B`. Set the requirement to `IN PROGRESS` in the progress report when implementation starts and to `IMPLEMENTED / AWAITING MERGE` when the PR is ready (Operating Manual section 24).

## Phase 3 - Verify

Run every applicable root command at the final commit (operating model section 4), staging new files first so `pnpm secrets:scan` sees them:

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration --concurrency=1      (needs DATABASE_URL and REDIS_URL)
pnpm test:contract
pnpm events:validate
pnpm contracts:validate
pnpm build
pnpm bundles:check
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

If a command does not exist or does not apply, say so with the reason; never fabricate a pass. Commit and push the verified state. Run the review stack for the tier (operating model section 3), resolve or record every finding, and merge only under section 2 step 8. After a merge that touches a deployable's watched paths, run the smoke check (`node scripts/railway/smoke.mjs`) for Development and Staging, once per batch.

## Phase 4 - Completion Report

```text
Requirement: FIX-EVT-003B - Events: redispatch of a job lost from Redis after publication
Status:
Review tier:
Implemented:
Files changed:
Migrations:
API/contracts:
Events/jobs:
Tests/results:                 (per acceptance criterion: test name and result)
Deployment/config:
Security/privacy:
Observability:
Open decisions:                (register ID, owner, what it blocks)
ADR created/needed:
Proposed specification or catalog amendments: (catalog row for the proposed ID, correction C-6)
Follow-ups:
Progress report:               updated for this requirement on the branch | not affected (reason)
```

The branch never marks the requirement DONE. DONE is set by the reconciliation after the merge.
