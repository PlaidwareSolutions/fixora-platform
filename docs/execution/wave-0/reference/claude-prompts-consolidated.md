# FIXORA
# Wave 0 Claude Implementation Prompts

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


---

# Claude Implementation Prompt - FIX-REPO-003

IMPLEMENT **FIX-REPO-003 - Create shared packages and TypeScript configuration**

Wave 0 sequence: **02/41**

## Dependencies

FIX-REPO-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Repository & Workspace Specification
7. Client & Experience Architecture Standard
- Authoritative requirement: `docs/requirements/wave-0/FIX-REPO-003.md`
- Relevant approved ADRs

## Objective

Create shared package skeletons and strict TypeScript/lint configuration.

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
Requirement: FIX-REPO-003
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


---

# Claude Implementation Prompt - FIX-REPO-002

IMPLEMENT **FIX-REPO-002 - Create eight deployable app workspaces**

Wave 0 sequence: **03/41**

## Dependencies

FIX-REPO-001, FIX-REPO-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Repository & Workspace Specification
7. Initial Deployment Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-REPO-002.md`
- Relevant approved ADRs

## Objective

Create five client and three backend application workspaces as buildable skeletons.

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
Requirement: FIX-REPO-002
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


---

# Claude Implementation Prompt - FIX-REPO-004

IMPLEMENT **FIX-REPO-004 - Implement domain package skeletons and manifests**

Wave 0 sequence: **04/41**

## Dependencies

FIX-REPO-001, FIX-REPO-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. 13 Domain Architecture Specifications
7. Architecture Constitution
- Authoritative requirement: `docs/requirements/wave-0/FIX-REPO-004.md`
- Relevant approved ADRs

## Objective

Create all 13 domain package skeletons, public boundaries and manifests.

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
Requirement: FIX-REPO-004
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


---

# Claude Implementation Prompt - FIX-REPO-005

IMPLEMENT **FIX-REPO-005 - Implement architecture dependency tests**

Wave 0 sequence: **05/41**

## Dependencies

FIX-REPO-004

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Architecture Constitution
7. Repository & Workspace Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-REPO-005.md`
- Relevant approved ADRs

## Objective

Enforce domain ownership/import rules with architecture tests.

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
Requirement: FIX-REPO-005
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


---

# Claude Implementation Prompt - FIX-PLAT-001

IMPLEMENT **FIX-PLAT-001 - Typed configuration and environment validation**

Wave 0 sequence: **06/41**

## Dependencies

FIX-REPO-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture
7. API & Contract Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-001.md`
- Relevant approved ADRs

## Objective

Implement typed fail-fast configuration with server/public separation.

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
Requirement: FIX-PLAT-001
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


---

# Claude Implementation Prompt - FIX-PLAT-003

IMPLEMENT **FIX-PLAT-003 - Stable error taxonomy and error middleware**

Wave 0 sequence: **07/41**

## Dependencies

FIX-REPO-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-003.md`
- Relevant approved ADRs

## Objective

Implement stable application errors and standard API error envelope.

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
Requirement: FIX-PLAT-003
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


---

# Claude Implementation Prompt - FIX-PLAT-002

IMPLEMENT **FIX-PLAT-002 - Structured logging and correlation context**

Wave 0 sequence: **08/41**

## Dependencies

FIX-PLAT-001, FIX-PLAT-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
7. Canonical Event Architecture
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-002.md`
- Relevant approved ADRs

## Objective

Implement structured logging and correlation/causation context across HTTP and async boundaries.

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
Requirement: FIX-PLAT-002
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


---

# Claude Implementation Prompt - FIX-DATA-001

IMPLEMENT **FIX-DATA-001 - Provision PostgreSQL and logical schemas**

Wave 0 sequence: **09/41**

## Dependencies

FIX-PLAT-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
7. 13 Domain Architecture Specifications
- Authoritative requirement: `docs/requirements/wave-0/FIX-DATA-001.md`
- Relevant approved ADRs

## Objective

Create the approved PostgreSQL logical schemas.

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
Requirement: FIX-DATA-001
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


---

# Claude Implementation Prompt - FIX-DATA-002

IMPLEMENT **FIX-DATA-002 - Migration framework and validation**

Wave 0 sequence: **10/41**

## Dependencies

FIX-DATA-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-DATA-002.md`
- Relevant approved ADRs

## Objective

Establish source-controlled migrations and validation.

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
Requirement: FIX-DATA-002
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


---

# Claude Implementation Prompt - FIX-DATA-003

IMPLEMENT **FIX-DATA-003 - Repository transaction foundation**

Wave 0 sequence: **11/41**

## Dependencies

FIX-DATA-002, FIX-REPO-004

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
7. Architecture Constitution
- Authoritative requirement: `docs/requirements/wave-0/FIX-DATA-003.md`
- Relevant approved ADRs

## Objective

Implement transaction/repository infrastructure for atomic state + outbox + audit.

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
Requirement: FIX-DATA-003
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


---

# Claude Implementation Prompt - FIX-SEC-001

IMPLEMENT **FIX-SEC-001 - Secret management and browser-bundle guardrails**

Wave 0 sequence: **12/41**

## Dependencies

FIX-PLAT-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-SEC-001.md`
- Relevant approved ADRs

## Objective

Create secret/environment conventions and automated leakage guardrails.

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
Requirement: FIX-SEC-001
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


---

# Claude Implementation Prompt - FIX-PLAT-004

IMPLEMENT **FIX-PLAT-004 - Authentication provider abstraction and auth context**

Wave 0 sequence: **13/41**

## Dependencies

FIX-PLAT-001, FIX-PLAT-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Customer & Identity Domain Specification
7. API & Contract Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-004.md`
- Relevant approved ADRs

## Objective

Create replaceable authentication-provider abstraction and normalized auth context.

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
Requirement: FIX-PLAT-004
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


---

# Claude Implementation Prompt - FIX-PLAT-005

IMPLEMENT **FIX-PLAT-005 - Authorization/permission framework**

Wave 0 sequence: **14/41**

## Dependencies

FIX-PLAT-004

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Customer & Identity Domain Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-005.md`
- Relevant approved ADRs

## Objective

Implement deny-by-default server authorization primitives.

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
Requirement: FIX-PLAT-005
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


---

# Claude Implementation Prompt - FIX-SEC-003

IMPLEMENT **FIX-SEC-003 - Audit event foundation**

Wave 0 sequence: **15/41**

## Dependencies

FIX-DATA-003, FIX-PLAT-004

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
7. Operations Domain Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-SEC-003.md`
- Relevant approved ADRs

## Objective

Implement append-oriented audit records for privileged/material changes.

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
Requirement: FIX-SEC-003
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


---

# Claude Implementation Prompt - FIX-PLAT-006

IMPLEMENT **FIX-PLAT-006 - Policy engine foundation**

Wave 0 sequence: **16/41**

## Dependencies

FIX-DATA-003, FIX-SEC-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Trust & Risk Domain Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-006.md`
- Relevant approved ADRs

## Objective

Implement version-aware policy evaluation and decision records without hardcoded unresolved thresholds.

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
Requirement: FIX-PLAT-006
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


---

# Claude Implementation Prompt - FIX-PLAT-007

IMPLEMENT **FIX-PLAT-007 - Feature flag foundation**

Wave 0 sequence: **17/41**

## Dependencies

FIX-PLAT-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Management App Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-007.md`
- Relevant approved ADRs

## Objective

Implement feature flags separately from policy/authorization.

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
Requirement: FIX-PLAT-007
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


---

# Claude Implementation Prompt - FIX-PLAT-008

IMPLEMENT **FIX-PLAT-008 - Provider adapter conventions**

Wave 0 sequence: **18/41**

## Dependencies

FIX-REPO-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Architecture Constitution
7. Ecosystem Domain Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-PLAT-008.md`
- Relevant approved ADRs

## Objective

Define provider adapter conventions and test fakes.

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
Requirement: FIX-PLAT-008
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


---

# Claude Implementation Prompt - FIX-EVT-001

IMPLEMENT **FIX-EVT-001 - Canonical event registry and schema validation**

Wave 0 sequence: **19/41**

## Dependencies

FIX-REPO-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Canonical Event Architecture & Catalog
- Authoritative requirement: `docs/requirements/wave-0/FIX-EVT-001.md`
- Relevant approved ADRs

## Objective

Create event registry, envelope schema and validation tooling.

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
Requirement: FIX-EVT-001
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


---

# Claude Implementation Prompt - FIX-EVT-002

IMPLEMENT **FIX-EVT-002 - Transactional outbox**

Wave 0 sequence: **20/41**

## Dependencies

FIX-DATA-003, FIX-EVT-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Canonical Event Architecture & Catalog
7. Data Architecture Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-EVT-002.md`
- Relevant approved ADRs

## Objective

Implement transactional outbox persistence.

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
Requirement: FIX-EVT-002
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


---

# Claude Implementation Prompt - FIX-EVT-004

IMPLEMENT **FIX-EVT-004 - Consumer idempotency/dedupe foundation**

Wave 0 sequence: **21/41**

## Dependencies

FIX-DATA-003, FIX-EVT-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Canonical Event Architecture & Catalog
- Authoritative requirement: `docs/requirements/wave-0/FIX-EVT-004.md`
- Relevant approved ADRs

## Objective

Implement event-id consumer dedupe/idempotency helpers.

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
Requirement: FIX-EVT-004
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


---

# Claude Implementation Prompt - FIX-DATA-005

IMPLEMENT **FIX-DATA-005 - Redis namespace/cache/lock foundation**

Wave 0 sequence: **22/41**

## Dependencies

FIX-PLAT-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-DATA-005.md`
- Relevant approved ADRs

## Objective

Establish Redis namespaces for BullMQ/cache/locks only.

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
Requirement: FIX-DATA-005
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


---

# Claude Implementation Prompt - FIX-EVT-003

IMPLEMENT **FIX-EVT-003 - Outbox dispatcher and retry visibility**

Wave 0 sequence: **23/41**

## Dependencies

FIX-EVT-002, FIX-EVT-004, FIX-DATA-005

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Canonical Event Architecture & Catalog
- Authoritative requirement: `docs/requirements/wave-0/FIX-EVT-003.md`
- Relevant approved ADRs

## Objective

Implement worker outbox dispatch with retries/backoff/failure visibility.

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
Requirement: FIX-EVT-003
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


---

# Claude Implementation Prompt - FIX-API-001

IMPLEMENT **FIX-API-001 - API server and /api/v1 routing foundation**

Wave 0 sequence: **24/41**

## Dependencies

FIX-PLAT-001, FIX-PLAT-002, FIX-PLAT-003, FIX-PLAT-004

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-API-001.md`
- Relevant approved ADRs

## Objective

Create API server, `/api/v1`, request context and middleware composition.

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
Requirement: FIX-API-001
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


---

# Claude Implementation Prompt - FIX-API-002

IMPLEMENT **FIX-API-002 - OpenAPI contract pipeline**

Wave 0 sequence: **25/41**

## Dependencies

FIX-API-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-API-002.md`
- Relevant approved ADRs

## Objective

Establish OpenAPI source and validation/generation gate.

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
Requirement: FIX-API-002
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


---

# Claude Implementation Prompt - FIX-API-003

IMPLEMENT **FIX-API-003 - Idempotency middleware/store**

Wave 0 sequence: **26/41**

## Dependencies

FIX-API-001, FIX-DATA-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
7. Data Architecture Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-API-003.md`
- Relevant approved ADRs

## Objective

Implement durable idempotency-key handling.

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
Requirement: FIX-API-003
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


---

# Claude Implementation Prompt - FIX-API-004

IMPLEMENT **FIX-API-004 - Optimistic concurrency/version conflict standard**

Wave 0 sequence: **27/41**

## Dependencies

FIX-API-001, FIX-DATA-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-API-004.md`
- Relevant approved ADRs

## Objective

Implement expected-version optimistic concurrency convention.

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
Requirement: FIX-API-004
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


---

# Claude Implementation Prompt - FIX-API-005

IMPLEMENT **FIX-API-005 - Inbound webhook verification/dedupe framework**

Wave 0 sequence: **28/41**

## Dependencies

FIX-API-001, FIX-PLAT-008, FIX-DATA-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
7. Ecosystem Domain Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-API-005.md`
- Relevant approved ADRs

## Objective

Create verified/deduped inbound webhook framework with async processing.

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
Requirement: FIX-API-005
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


---

# Claude Implementation Prompt - FIX-API-006

IMPLEMENT **FIX-API-006 - SSE foundation for selected status streams**

Wave 0 sequence: **29/41**

## Dependencies

FIX-API-001, FIX-PLAT-005

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. API & Contract Specification
7. Client & Experience Architecture Standard
- Authoritative requirement: `docs/requirements/wave-0/FIX-API-006.md`
- Relevant approved ADRs

## Objective

Create authorized SSE foundation with reconnect/refetch semantics.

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
Requirement: FIX-API-006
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


---

# Claude Implementation Prompt - FIX-DATA-004

IMPLEMENT **FIX-DATA-004 - R2 private object metadata and signed access**

Wave 0 sequence: **30/41**

## Dependencies

FIX-PLAT-001, FIX-PLAT-008

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-DATA-004.md`
- Relevant approved ADRs

## Objective

Implement private R2 metadata plus signed upload/read abstractions.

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
Requirement: FIX-DATA-004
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


---

# Claude Implementation Prompt - FIX-OBS-001

IMPLEMENT **FIX-OBS-001 - Health/live/readiness endpoints**

Wave 0 sequence: **31/41**

## Dependencies

FIX-API-001, FIX-DATA-001, FIX-DATA-005

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Initial Deployment Specification
7. Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-OBS-001.md`
- Relevant approved ADRs

## Objective

Implement liveness/readiness and dependency-aware readiness.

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
Requirement: FIX-OBS-001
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


---

# Claude Implementation Prompt - FIX-OBS-002

IMPLEMENT **FIX-OBS-002 - Metrics/error tracking/tracing abstraction**

Wave 0 sequence: **32/41**

## Dependencies

FIX-PLAT-002

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Claude Engineering Operating Manual
- Authoritative requirement: `docs/requirements/wave-0/FIX-OBS-002.md`
- Relevant approved ADRs

## Objective

Create vendor-neutral metrics/tracing/error-reporting abstractions.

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
Requirement: FIX-OBS-002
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


---

# Claude Implementation Prompt - FIX-OBS-003

IMPLEMENT **FIX-OBS-003 - Business workflow health metrics foundation**

Wave 0 sequence: **33/41**

## Dependencies

FIX-OBS-002, FIX-EVT-003

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Operations Domain Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-OBS-003.md`
- Relevant approved ADRs

## Objective

Implement initial workflow-health metrics conventions.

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
Requirement: FIX-OBS-003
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


---

# Claude Implementation Prompt - FIX-SEC-002

IMPLEMENT **FIX-SEC-002 - WAF/rate-limit/Turnstile baseline**

Wave 0 sequence: **34/41**

## Dependencies

FIX-API-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-SEC-002.md`
- Relevant approved ADRs

## Objective

Define/apply non-production WAF/rate-limit/Turnstile baseline.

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
Requirement: FIX-SEC-002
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


---

# Claude Implementation Prompt - FIX-DEP-006

IMPLEMENT **FIX-DEP-006 - CI pipeline and protected main branch**

Wave 0 sequence: **35/41**

## Dependencies

FIX-REPO-001, FIX-REPO-005

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Repository & Workspace Specification
7. Claude Engineering Operating Manual
- Authoritative requirement: `docs/requirements/wave-0/FIX-DEP-006.md`
- Relevant approved ADRs

## Objective

Implement required CI gates and protected-main expectations.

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
Requirement: FIX-DEP-006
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


---

# Claude Implementation Prompt - FIX-DEP-001

IMPLEMENT **FIX-DEP-001 - Create Railway Development project and ten resources**

Wave 0 sequence: **36/41**

## Dependencies

FIX-REPO-002, FIX-PLAT-001, FIX-DATA-001, FIX-DATA-005

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Railway + Cloudflare Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-DEP-001.md`
- Relevant approved ADRs

## Objective

Create Railway Development topology with ten resources.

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
Requirement: FIX-DEP-001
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


---

# Claude Implementation Prompt - FIX-DEP-004

IMPLEMENT **FIX-DEP-004 - Configure Cloudflare DNS/TLS/WAF routing**

Wave 0 sequence: **37/41**

## Dependencies

FIX-DEP-001, FIX-SEC-002

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Railway + Cloudflare Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-DEP-004.md`
- Relevant approved ADRs

## Objective

Configure non-production Cloudflare DNS/TLS/routing/WAF.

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
Requirement: FIX-DEP-004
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


---

# Claude Implementation Prompt - FIX-DEP-005

IMPLEMENT **FIX-DEP-005 - Configure environment-isolated private R2**

Wave 0 sequence: **38/41**

## Dependencies

FIX-DEP-001, FIX-DATA-004

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Deployment Manifest
7. Data Architecture Specification
- Authoritative requirement: `docs/requirements/wave-0/FIX-DEP-005.md`
- Relevant approved ADRs

## Objective

Configure environment-isolated private R2.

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
Requirement: FIX-DEP-005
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


---

# Claude Implementation Prompt - FIX-DEP-002

IMPLEMENT **FIX-DEP-002 - Create Railway Staging project and ten resources**

Wave 0 sequence: **39/41**

## Dependencies

FIX-DEP-001, FIX-DEP-005

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Railway + Cloudflare Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-DEP-002.md`
- Relevant approved ADRs

## Objective

Create isolated Railway Staging topology matching Development.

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
Requirement: FIX-DEP-002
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


---

# Claude Implementation Prompt - FIX-DEP-007

IMPLEMENT **FIX-DEP-007 - CD staging promotion and smoke checks**

Wave 0 sequence: **40/41**

## Dependencies

FIX-DEP-002, FIX-DEP-004, FIX-DEP-006, FIX-OBS-001

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Deployment Manifest
7. Claude Engineering Operating Manual
- Authoritative requirement: `docs/requirements/wave-0/FIX-DEP-007.md`
- Relevant approved ADRs

## Objective

Implement Staging promotion/deployment and smoke checks.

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
Requirement: FIX-DEP-007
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


---

# Claude Implementation Prompt - FIX-DATA-006

IMPLEMENT **FIX-DATA-006 - Backup/restore runbook and restore drill framework**

Wave 0 sequence: **41/41**

## Dependencies

FIX-DEP-002, FIX-DATA-002

Do not start if a dependency is incomplete unless its public contract is explicitly frozen.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Build System Reference
4. Fixora Repository & Workspace Specification
5. Fixora Claude Engineering Operating Manual
6. Data Architecture Specification
7. Deployment Manifest
- Authoritative requirement: `docs/requirements/wave-0/FIX-DATA-006.md`
- Relevant approved ADRs

## Objective

Create backup/restore runbook and non-production restore drill framework.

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
Requirement: FIX-DATA-006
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
