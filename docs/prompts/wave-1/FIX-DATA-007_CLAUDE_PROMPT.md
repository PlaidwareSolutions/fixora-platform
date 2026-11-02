# Claude Implementation Prompt - FIX-DATA-007

IMPLEMENT **FIX-DATA-007 - Retention registry and scheduled expiry job**

Wave 1 sequence: **02/21**

## Dependencies

FIX-DATA-002, FIX-DATA-003, FIX-API-003, FIX-EVT-003, FIX-ID-001, ADR-0012 Role vocabulary

Do not start until every dependency is DONE on `main` and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) is green and merged, ADR-0010 to ADR-0012 are accepted (PR #147), and this sequence (PR #146) is approved and merged. ADR-0012 names `retention-expiry` as this requirement's system actor. FIX-ID-001 owns the system-actor registry and the migration layout: append only the `retention-expiry` entry, and number migrations after the latest on `main`. Once FIX-ID-001 has merged this requirement may run beside the first requirements of lanes B and C.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (sections 3, 7, 10, 13, 20, 21, 22, 31, 33)
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
7. FD-14 Data Retention, Deletion and Media Consent (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), statement 8 and follow-up F-2
8. Data Architecture Specification (sections 9, 12, 13, 25)
9. Initial Deployment Specification (sections 60, 62, 63)
10. Deployment Manifest (section 18)
11. ADR-0012 Role vocabulary (system-actor registry); ADR-0011 Cross-domain call pattern ("Retention expiry"); ADR-0010 Policy engine semantics (OD-0010-2: no policy record is purged)
12. `apps/worker/README.md`, `platform/idempotency/README.md`, `platform/outbox/README.md`, `platform/observability/README.md`
13. Implementation records: `docs/implementation/FIX-API-003-plan.md` (D6), `FIX-EVT-003-plan.md`, `FIX-EVT-004-plan.md` (marker horizon), `FIX-API-005-plan.md` (webhook markers), `FIX-DATA-006-plan.md` (OD-DATA-006-05)
- Authoritative requirement: `docs/requirements/wave-1/FIX-DATA-007.md`
- Relevant approved ADRs

## Objective

Build a retention registry and a scheduled expiry job in `fixora-worker` that applies FD-14 statement 8: HTTP idempotency keys at 30 days first, delivered outbox rows at 30 days after delivery and resolved job failure records at one year, with consumer and webhook markers registered as deferred. Own the minimal scheduler the job needs; do not build the consumer runner (FIX-ID-004).

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required. No scheduler service: the job runs inside `fixora-worker`.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports. The job never deletes rows itself; each class's expiry operation lives in the package that owns the table.
- Vendor SDKs behind adapters. BullMQ and the Redis client stay behind `@fixora/platform-queues`.
- Business authority stays server-side.
- No secrets in browser/source control.
- Use only the retention windows FD-14 statement 8 sets. Do not invent a window, a redelivery horizon, an alert threshold, an audit retention period or a hold rule. Consumer and webhook markers stay unexpired.
- Never expire `platform.audit_events`, unpublished or parked outbox rows, or open failure records.
- Material architecture change -> ADR proposal; stop only affected portion.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-DATA-007-retention-expiry` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH** (migrations, destructive data operations, personal data in stored HTTP responses).
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-DATA-007-plan.md` with the Operating Manual section 3 checklist, kept proportional.

Report:
1. files/packages, including where the registry and the scheduler live;
2. owner/boundary: which package owns each class's expiry operation;
3. data/migrations: run-state table, `job_failures.resolved_at`, indexes, backfills, lock risk;
4. HTTP/OpenAPI: the idempotency window text only;
5. events/jobs: no event; the scheduler loop and the job;
6. auth/authz/policy: the `retention-expiry` system actor (ADR-0012) and the actor check of each operation;
7. idempotency/concurrency: duplicate-run lock, `SKIP LOCKED` batches, expired HTTP records;
8. audit/observability: audit per batch, run records, metrics, logs;
9. failure behavior: per-class failure, failure records, shutdown;
10. tests: map every AC-01 to AC-19 to a test or evidence;
11. environment/deployment: new variables, `.env.example` files, `deploy/railway/development.json` and `staging.json`;
12. ADR/open decisions: the requirement's Open Decisions table.

End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt the recommended options inside the delegated boundary and proceed (operating model section 2 step 3). Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code. Update machine-readable contracts/manifests when affected. Commit subjects start with `FIX-DATA-007`. Set the requirement row to `IMPLEMENTED / AWAITING MERGE` when the PR is ready.

## Phase 3 - Verify

Run every applicable repository command at the final commit, after staging new files:

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration
pnpm test:contract
pnpm db:validate
pnpm contracts:validate
pnpm events:validate
pnpm build
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result. Then run the HIGH-tier review stack (operating model section 3), including `/code-review` and `/security-review`, and record the findings and their resolution in the PR body. After merge, every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Then reconcile on `docs/reconcile-after-FIX-DATA-007` and republish the progress report (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

## Phase 4 - Completion Report

```text
Requirement: FIX-DATA-007
Status:
Implemented:
Files changed:
Migrations:
API/contracts:
Events/jobs:
Tests/results:
Deployment/config:
Security/privacy:
Observability:
Open decisions:
ADR created/needed:
Follow-ups:
Progress report: updated | not affected (reason) - see Operating Manual section 24
```

Do not mark DONE unless Definition of Done is satisfied. DONE is set by the reconciliation PR after merge, never by this branch.
