# Claude Implementation Prompt - FIX-RISK-002

IMPLEMENT **FIX-RISK-002 - Trust & Risk: command/query application layer**

Wave 1 sequence: **09/21**

## Dependencies

FIX-RISK-001, FIX-RISK-003, FIX-API-003, FIX-API-004, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern

Do not start until every dependency is DONE on `main`, ADR-0010 and ADR-0011 are Accepted, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) is green and merged, ADR-0010 to ADR-0012 are accepted (PR #147), and this sequence (PR #146) is approved and merged. Call the FIX-RISK-003 transitions; do not reimplement them. Trust & Risk declares no port in Wave 1 (ADR-0011 S4). The authoring routes are FIX-RISK-005's.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (sections 3, 5, 9, 10, 12, 13, 20, 21, 23, 29, 33)
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
7. Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`), sections 7, 8, 11, 13, 14 and 17
8. ADR-0010 Policy engine semantics (PE-2 to PE-6, PE-12, PE-15, PE-17, PE-18, PE-20 to PE-25, Verification) and ADR-0011 Cross-domain call pattern (S3, S4, T2, P1)
9. `platform/policy/src/source.ts` and the in-memory source of `@fixora/platform-policy/testing`
10. `platform/policy/README.md`, `platform/auth/README.md`, `platform/audit/README.md`, `platform/database/README.md`
11. Implementation records: `docs/implementation/FIX-RISK-001-plan.md`, `FIX-RISK-003-plan.md`, `FIX-API-003-plan.md`, `FIX-API-004-plan.md`, `FIX-ID-002-plan.md` (if merged)
12. Founder decision FD-14, statements 3 and 8 and follow-up F-6
- Authoritative requirement: `docs/requirements/wave-1/FIX-RISK-002.md`
- Relevant approved ADRs

## Objective

Implement the Trust & Risk commands and queries: the policy version lifecycle including `ApprovePolicyVersion`, `EvaluatePolicy` as the one persisted path for a gating policy decision, retention hold placement and release, and the queries; the `PolicySource` adapter and its port contract suite; the code-definition intake and snapshot; and the facade for the other domains. No HTTP route here. Declare no business policy and enter no value.

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports. One domain schema per transaction (ADR-0011). The facade never takes or joins a caller's `Transaction`. Trust & Risk declares no port: facts from other domains arrive in the context snapshot or as command input.
- Vendor SDKs behind adapters.
- Business authority stays server-side. Every command declares its permission; the FIX-RISK-005 routes authorize with it before the command runs. Never branch on a role name.
- No secrets in browser/source control.
- Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds. Do not create a policy version or value in a migration, seed or test fixture outside the commands (ADR-0010 PE-21).
- No automated rule places or releases a hold; when a hold applies is a legal decision.
- Source failures, persist failures, moved ancestors and missing versions fail closed.
- `EvaluatePolicy` is idempotent within one attempt only: a fresh operation identifier per handler run, never derived from the HTTP idempotency key (ADR-0011 S3).
- Material architecture change -> ADR proposal; stop only affected portion.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-RISK-002-risk-application-layer` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH** (authorization, privileged administration, decisions that gate other domains).
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-RISK-002-plan.md` with the Operating Manual section 3 checklist, kept proportional.

Report:
1. files/packages, including the facade, the `PolicySource` adapter and the contract suite in `@fixora/platform-policy/testing`;
2. owner/boundary: commands, queries, the facade operations; no ports;
3. data/migrations: none expected, or the expand-only addition and why;
4. HTTP/OpenAPI: none (FIX-RISK-005);
5. events/jobs: none (FIX-RISK-004);
6. auth/authz/policy: permission keys with resource types and intended holder `platform_admin` (ADR-0012 R11), `EvaluatePolicy` semantics (PE-22, PE-25), the adapter's resolution (PE-3 to PE-6), definition intake and the frozen-definition snapshot (PE-17), and the three further checks this requirement owns: `ARCH_POLICY_PURITY` (PE-23), the policy-version write-repository import rule (PE-12) and the policy-context schema contract test (PE-25);
7. idempotency/concurrency: expected versions, the `EvaluatePolicy` operation identifier (ADR-0011 S3), decision-pool use during a synchronous call (P1);
8. audit/observability: audit per command, logs, metrics;
9. failure behavior: each fail-closed path;
10. tests: map every AC-01 to AC-13 to a test or evidence;
11. environment/deployment: none expected;
12. ADR/open decisions: the requirement's Open Decisions table.

End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt the recommended options inside the delegated boundary and proceed (operating model section 2 step 3). Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code. Update the manifest (commands, queries, operations; no `ports`), the `platform/policy` README and `source.ts` comment, the domain README and Trust & Risk specification sections 7, 8 and 11 (citing ADR-0010, ADR-0011 and FD-14 F-6). Commit subjects start with `FIX-RISK-002`. Set the requirement row to `IMPLEMENTED / AWAITING MERGE` when the PR is ready.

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

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result. Then run the HIGH-tier review stack (operating model section 3), including `/code-review` and `/security-review`, and record the findings and their resolution in the PR body. After merge, every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Then reconcile on `docs/reconcile-after-FIX-RISK-002` and republish the progress report (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

## Phase 4 - Completion Report

```text
Requirement: FIX-RISK-002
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
