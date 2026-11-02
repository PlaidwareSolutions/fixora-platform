# Claude Implementation Prompt - FIX-RISK-005

IMPLEMENT **FIX-RISK-005 - Trust & Risk: authorization, policy, audit and failure tests**

Wave 1 sequence: **17/21**

## Dependencies

FIX-RISK-002, FIX-RISK-003, FIX-RISK-004, FIX-HOME-006, FIX-ID-005, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary

Do not start until every dependency is DONE on `main`, ADR-0010 to ADR-0012 are Accepted, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) is green and merged, ADR-0010 to ADR-0012 are accepted (PR #147), and this sequence (PR #146) is approved and merged. Its job's system actor (FIX-RISK-004) is tested here. The authoring routes read the FIX-HOME-006 geography query in the API layer, and the matrix runs against the FIX-ID-005 `Authorizer`.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (sections 12, 13, 20, 21, 23, 29, 30)
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
7. Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`), sections 6, 15, 17, 18 and 22
8. ADR-0010 Policy engine semantics (PE-2, PE-3, PE-9, PE-15, PE-18 to PE-25, Consequences for FIX-RISK-005), ADR-0011 Cross-domain call pattern (S4, P1, S5, S6, Verification), ADR-0012 Role vocabulary (R9, R11, R12, R16, Verification)
9. API & Contract Specification (`docs/05-platform/api-contract-specification.md`) section 18 (Management API Surface), `platform/auth/README.md`, `platform/audit/README.md`, `apps/api/README.md`
10. Implementation records: `docs/implementation/FIX-RISK-002-plan.md`, `FIX-RISK-003-plan.md`, `FIX-RISK-004-plan.md`, `FIX-HOME-006-plan.md`, `FIX-ID-005-plan.md`, `FIX-PLAT-005-plan.md` (finding Z-8), `FIX-SEC-003-plan.md`
11. Founder decision FD-14, statement 3 and follow-ups F-3 and F-6
- Authoritative requirement: `docs/requirements/wave-1/FIX-RISK-005.md`
- Relevant approved ADRs

## Objective

Add the Trust & Risk authoring routes under `/api/v1/manage/`, which read Home Intelligence's geography query in the API layer and call the FIX-RISK-002 commands. Prove that Trust & Risk denies by default and refuses without writing. Show that policy administration is held by `platform_admin` only and separated between two people in Staging and Production, with the Development-only self-approval of a sole `platform_admin` (ADR-0010 PE-19, OD-0010-1, decided by the founder on 2026-11-02; the approval route reads the sole-holder fact from the FIX-ID-005 facade query), that every material action is audited with internal actor identifiers only, and that every policy failure stops the action. Fix inside Trust & Risk any gap the tests expose.

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports. Role-permission grants are Customer & Identity data: list each permission with its resource type and intended holder `platform_admin` (ADR-0012 R11) and apply them through a Customer & Identity migration or command, reviewed as a Customer & Identity change; Trust & Risk code never writes `identity` tables. Trust & Risk declares no port (ADR-0011 S4).
- Vendor SDKs behind adapters.
- Business authority stays server-side; permissions, never role names. Every route declares `access` (ADR-0011 S5). A `market` assignment grants nothing in Wave 1 (ADR-0012 R9).
- No secrets in browser/source control.
- Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds, an exception to separation of duties, or who may place a legal or claim hold.
- Policy versions in tests are created through the commands, never seeded (ADR-0010 PE-21).
- Material architecture change -> ADR proposal; stop only affected portion.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-RISK-005-risk-authorization-tests` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH** (authorization, audit, privileged administration).
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-RISK-005-plan.md` with the Operating Manual section 3 checklist, kept proportional.

Report:
1. files/packages;
2. owner/boundary: what is tested here and what belongs to FIX-ID-005 and FIX-VS-001;
3. data/migrations: none in `risk`; the Customer & Identity permission rows for `platform_admin`;
4. HTTP/OpenAPI: the authoring routes, their bodies, responses and errors, with 401, 403 and 404 on every route; the geography read from FIX-HOME-006;
5. events/jobs: none new;
6. auth/authz/policy: resources per route, the permission table (hold permissions as an open founder decision), the 404 rule for holds and decisions;
7. idempotency/concurrency: `Idempotency-Key` and `expected_version` on the routes, and the cases under test;
8. audit/observability: the coverage and content assertions, hold-read auditing;
9. failure behavior: every fail-closed path under test;
10. tests: map every AC-01 to AC-17 to a test or evidence;
11. environment/deployment: none expected;
12. ADR/open decisions: the requirement's Open Decisions table.

End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt the recommended options inside the delegated boundary and proceed (operating model section 2 step 3). Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code: the authoring routes, the tests, and any Trust & Risk fix a test exposes, each with a regression test. Update OpenAPI, `apps/api/README.md` and the domain README. Commit subjects start with `FIX-RISK-005`. Set the requirement row to `IMPLEMENTED / AWAITING MERGE` when the PR is ready.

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

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result. Then run the HIGH-tier review stack (operating model section 3), including `/code-review` and `/security-review`, and record the findings and their resolution in the PR body. After merge, every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Then reconcile on `docs/reconcile-after-FIX-RISK-005` and republish the progress report (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

## Phase 4 - Completion Report

```text
Requirement: FIX-RISK-005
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
