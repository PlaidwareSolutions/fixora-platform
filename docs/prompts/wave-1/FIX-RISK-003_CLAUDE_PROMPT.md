# Claude Implementation Prompt - FIX-RISK-003

IMPLEMENT **FIX-RISK-003 - Trust & Risk: state-machine and invariant enforcement**

Wave 1 sequence: **06/21**

## Dependencies

FIX-RISK-001, ADR-0010 Policy engine semantics

Do not start until every dependency is DONE on `main`, ADR-0010 is Accepted, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) is green and merged, ADR-0010 to ADR-0012 are accepted (PR #147), and this sequence (PR #146) is approved and merged. FIX-RISK-002 depends on this requirement; its commands call the transitions built here.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (sections 5, 12, 13, 23, 29, 33)
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
7. Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`), sections 5, 6, 12, 13 and 17
8. ADR-0010 Policy engine semantics (PE-2, PE-7, PE-12 to PE-16, PE-19, OD-0010-1)
9. `platform/policy/README.md` (`readVersion`, placeholders), `platform/errors/README.md`, `platform/database/README.md` (expected-version updates)
10. Implementation record: `docs/implementation/FIX-RISK-001-plan.md`
11. Founder decision FD-14, statement 5 and follow-up F-6
- Authoritative requirement: `docs/requirements/wave-1/FIX-RISK-003.md`
- Relevant approved ADRs

## Objective

Implement the policy version and retention hold state machines and the ADR-0010 invariants as explicit domain operations with stable error codes: immutability after draft, validation against the code definition, separation of duties, effective dating, and the authoring-time scope conflict rule over stored geography paths. Freezing code definitions (PE-17) is FIX-RISK-002's snapshot check, not this requirement's.

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports. The conflict rule compares the versions' stored geography paths only; do not read Home Intelligence data and declare no port (ADR-0010 PE-7; ADR-0011 S4).
- Vendor SDKs behind adapters.
- Business authority stays server-side.
- No secrets in browser/source control.
- Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds, a hold duration or a hold criterion.
- Separation of duties has one exception (ADR-0010 OD-0010-1, decided by the founder on 2026-11-02): in Development only, a sole `platform_admin` may approve their own version with a recorded reason, marked as a self-approval; Staging and Production allow none.
- Material architecture change -> ADR proposal; stop only affected portion.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-RISK-003-risk-state-machines` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH** (rules that gate policy, and therefore authorization and eligibility).
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-RISK-003-plan.md` with the Operating Manual section 3 checklist, kept proportional.

Report:
1. files/packages;
2. owner/boundary;
3. data/migrations: any extra database guard, or none;
4. HTTP/OpenAPI: none; the error codes and their HTTP mapping for the FIX-RISK-005 routes;
5. events/jobs: none;
6. auth/authz/policy: separation of duties as a domain invariant; PE-7 over stored paths;
7. idempotency/concurrency: expected-version transitions; concurrent activation;
8. audit/observability: what each transition returns for the audit record; refusal logs and metrics;
9. failure behavior: every refusal and its code;
10. tests: map every AC-01 to AC-10 to a test or evidence;
11. environment/deployment: none expected;
12. ADR/open decisions: the requirement's Open Decisions table.

End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt the recommended options inside the delegated boundary and proceed (operating model section 2 step 3). Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code. Do not add commands, routes, ports, events or permissions. Amend Trust & Risk specification section 5 (abandonment transitions, hold state machine) and the manifest, citing ADR-0010 and FD-14 F-6. Commit subjects start with `FIX-RISK-003`. Set the requirement row to `IMPLEMENTED / AWAITING MERGE` when the PR is ready.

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

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result. Then run the HIGH-tier review stack (operating model section 3), including `/code-review`, and record the findings and their resolution in the PR body. Run `/security-review` if the change touches data access. After merge, every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Then reconcile on `docs/reconcile-after-FIX-RISK-003` and republish the progress report (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

## Phase 4 - Completion Report

```text
Requirement: FIX-RISK-003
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
