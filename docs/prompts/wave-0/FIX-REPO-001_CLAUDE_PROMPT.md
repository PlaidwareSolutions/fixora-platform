# Claude Implementation Prompt - FIX-REPO-001

IMPLEMENT **FIX-REPO-001 - Initialize pnpm/Turborepo monorepo**

Wave 0 sequence: **01/41**

## Dependencies

None - root foundation task.

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Repository & Workspace Specification
7. Architecture Constitution
- Authoritative requirement: `docs/requirements/wave-0/FIX-REPO-001.md`
- Relevant approved ADRs

## Objective

Create the root pnpm/Turborepo workspace, pinned toolchain files, root scripts and baseline folder structure without business features.

## Non-Negotiable Rules

- One monorepo.
- No new deployable/database/queue/domain dependency unless explicitly required.
- 13 domains remain modular-monolith modules.
- No cross-domain table writes or repository/infrastructure imports.
- Vendor SDKs behind adapters.
- Business authority stays server-side.
- No secrets in browser/source control.
- Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds.
- Material architecture change -> ADR proposal; stop only affected portion.

## Phase 1 - Plan Before Code

Report:
1. files/packages;
2. owner/boundary;
3. data/migrations;
4. HTTP/OpenAPI;
5. events/jobs;
6. auth/authz/policy;
7. idempotency/concurrency;
8. audit/observability;
9. failure behavior;
10. tests;
11. environment/deployment;
12. ADR/open decisions.

Validate against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code. Update machine-readable contracts/manifests when affected.

## Phase 3 - Verify

Run every applicable repository command:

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
```

If a command does not exist yet because this task precedes its creation, state that explicitly. Never fabricate a passing result.

## Phase 4 - Completion Report

```text
Requirement: FIX-REPO-001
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
```

Do not mark DONE unless Definition of Done is satisfied.
