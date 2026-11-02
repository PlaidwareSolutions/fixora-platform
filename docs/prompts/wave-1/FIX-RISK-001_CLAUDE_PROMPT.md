# Claude Implementation Prompt - FIX-RISK-001

IMPLEMENT **FIX-RISK-001 - Trust & Risk: schema, aggregate and repository foundation**

Wave 1 sequence: **03/21**

## Dependencies

FIX-PLAT-006, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001, ADR-0010 Policy engine semantics

Do not start until every dependency is DONE on `main`, ADR-0010 is Accepted, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) is green and merged, ADR-0010 to ADR-0012 are accepted (PR #147), and this sequence (PR #146) is approved and merged. FIX-ID-001 matters here: it fixes the domain migration layout and the real-database repository test pattern this requirement reuses. Do not define either.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (sections 3, 5, 7, 12, 13, 20, 29, 30, 31, 33)
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
7. Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`)
8. ADR-0010 Policy engine semantics
9. `platform/policy/README.md`, `platform/policy/src/source.ts`, `platform/database/README.md`, `domains/README.md`
10. Implementation records: `docs/implementation/FIX-PLAT-006-plan.md` (D-2 to D-6, findings P-1 to P-15), `FIX-DATA-003-plan.md` (M2, T9), `FIX-ID-001-plan.md`, `FIX-DEP-001-plan.md` (PostgreSQL 16 in CI, 18 on Railway)
11. Founder decision FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), statements 2, 3 and 5, follow-ups F-3 and F-6
- Authoritative requirement: `docs/requirements/wave-1/FIX-RISK-001.md`
- Relevant approved ADRs

## Objective

Create the `risk` schema, and the Trust & Risk aggregates and repositories for policy definitions, versions (with the stored geography path of ADR-0010 PE-2), values, decisions and retention holds. Seed no policy and no value. The `PolicySource` adapter and its contract suite are FIX-RISK-002's.

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports. Other domains' identifiers are plain references with no cross-schema foreign key.
- Vendor SDKs behind adapters.
- Business authority stays server-side.
- No secrets in browser/source control.
- Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds. No policy version, value or decision is inserted by a migration or seed (ADR-0010 PE-21).
- Do not invent when a legal or claim hold applies, or a hold duration (FD-14 F-6 criteria are legal).
- Each version stores its full geography path, fixed at creation; a malformed path or a trade node is refused (ADR-0010 PE-2).
- Do not touch the `PolicySource` port or its README (FIX-RISK-002).
- Material architecture change -> ADR proposal; stop only affected portion.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-RISK-001-risk-foundation` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH** (migrations; data that gates authorization and policy).
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-RISK-001-plan.md` with the Operating Manual section 3 checklist, kept proportional.

Report:
1. files/packages;
2. owner/boundary: what stays internal to `domains/trust-risk`;
3. data/migrations: tables, columns, check constraints, immutability triggers, the exclusive-activation guard (exclusion constraint with `btree_gist` or a locked check, checked on PostgreSQL 16 and 18), indexes;
4. HTTP/OpenAPI: none;
5. events/jobs: none;
6. auth/authz/policy: the scope value object and stored path (PE-2); no permission;
7. idempotency/concurrency: the decision operation identifier; the version column; concurrent activation;
8. audit/observability: actor columns;
9. failure behavior: forbidden update and delete, malformed scope path, placeholder stored unchanged;
10. tests: map every AC-01 to AC-13 to a test or evidence;
11. environment/deployment: migration gate on Development and Staging; no new variable expected;
12. ADR/open decisions: the requirement's Open Decisions table; any difference between ADR-0010 as accepted and the rule numbers cited.

End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt the recommended options inside the delegated boundary and proceed (operating model section 2 step 3). Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code. Do not add commands, routes, events, permissions or transition rules (FIX-RISK-002 to FIX-RISK-005). Update the domain manifest and README, `platform/database/README.md`, and Trust & Risk specification section 3 for the hold entity (citing FD-14 F-6). Commit subjects start with `FIX-RISK-001`. Set the requirement row to `IMPLEMENTED / AWAITING MERGE` when the PR is ready.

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

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result. Then run the HIGH-tier review stack (operating model section 3), including `/code-review` and `/security-review`, and record the findings and their resolution in the PR body. After merge, every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Then reconcile on `docs/reconcile-after-FIX-RISK-001` and republish the progress report (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

## Phase 4 - Completion Report

```text
Requirement: FIX-RISK-001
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
