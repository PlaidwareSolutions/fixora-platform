# Claude Implementation Prompt - FIX-RISK-004

IMPLEMENT **FIX-RISK-004 - Trust & Risk: canonical events and consumers**

Wave 1 sequence: **14/21**

## Dependencies

FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, ADR-0012 Role vocabulary

Do not start until every dependency is DONE on `main` and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) is green and merged, ADR-0010 to ADR-0012 are accepted (PR #147), and this sequence (PR #146) is approved and merged. FIX-DATA-007 provides the worker scheduler the housekeeping job uses. FIX-HOME-004 owns the event-registry fields `pii_classification` and `retention_class`; fill them for these events and do not redefine them. Append the job's system actor `trust-risk.policy-effective-date-activation` (kind `job`) to the FIX-ID-001 system-actor registry.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (sections 6, 21, 23, 29, 30)
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
7. Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`), sections 9, 10 and 16
8. Canonical Event Catalog (`docs/05-platform/canonical-event-catalog.md`), sections 3, 7, 10, 19 and 24
9. ADR-0010 Policy engine semantics (PE-4, PE-16, PE-20), ADR-0011 Cross-domain call pattern (T3, E1), ADR-0012 Role vocabulary (system-actor registry)
10. `contracts/events/README.md`, `contracts/events/registry.json`, `platform/outbox/README.md`, `apps/worker/README.md`
11. Implementation records: `docs/implementation/FIX-RISK-002-plan.md`, `FIX-DATA-007-plan.md`, `FIX-EVT-001-plan.md`, `FIX-EVT-002-plan.md`, `FIX-EVT-003-plan.md`
12. Founder decision FD-14, statement 8
- Authoritative requirement: `docs/requirements/wave-1/FIX-RISK-004.md`
- Relevant approved ADRs

## Objective

Register `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED` v1. Write them through the outbox in the same transaction as the change and its audit record. Add the `PolicyEffectiveDateActivation` housekeeping job on the FIX-DATA-007 scheduler, as a registered system actor. Record that Trust & Risk consumes no event in Wave 1.

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required. No new scheduler: use FIX-DATA-007's.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports.
- Vendor SDKs behind adapters. The job runs on the in-process FIX-DATA-007 scheduler, with no queue.
- Business authority stays server-side.
- No secrets in browser/source control.
- Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds. Do not set an outbox retention window; FIX-DATA-007 applies FD-14 statement 8.
- Payloads carry identifiers, states, reason categories and policy references only; no context, no personal data.
- No consumer is added, and no event other than the two is registered.
- Material architecture change -> ADR proposal; stop only affected portion.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-RISK-004-risk-events` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH** (the event-delivery path and a system actor that changes state).
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-RISK-004-plan.md` with the Operating Manual section 3 checklist, kept proportional.

Report:
1. files/packages;
2. owner/boundary;
3. data/migrations: none expected, or an index on `effective_to`;
4. HTTP/OpenAPI: none;
5. events/jobs: payload fields, schemas and examples; the job's schedule registration, batch and timeout conventions from FIX-DATA-007;
6. auth/authz/policy: the job's system-actor entry and the allow list on its retire operation;
7. idempotency/concurrency: retried requests, repeated runs, the job racing a command;
8. audit/observability: job audit rows, run logs, metrics;
9. failure behavior: outbox failure, invalid payload, per-version job failure;
10. tests: map every AC-01 to AC-12 to a test or evidence;
11. environment/deployment: any scheduler variable the job needs, with no secret;
12. ADR/open decisions: the requirement's Open Decisions table.

End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt the recommended options inside the delegated boundary and proceed (operating model section 2 step 3). Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code. Update the event registry, schemas and examples, `src/contracts/events.ts`, the system-actor registry, the manifest and README, and Trust & Risk specification section 16 (citing ADR-0010 PE-16). Commit subjects start with `FIX-RISK-004`. Set the requirement row to `IMPLEMENTED / AWAITING MERGE` when the PR is ready.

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

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result. Then run the HIGH-tier review stack (operating model section 3), including `/code-review` and `/security-review`, and record the findings and their resolution in the PR body. After merge, every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Then reconcile on `docs/reconcile-after-FIX-RISK-004` and republish the progress report (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

## Phase 4 - Completion Report

```text
Requirement: FIX-RISK-004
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
