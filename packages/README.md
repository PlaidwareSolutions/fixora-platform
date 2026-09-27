# packages/

Shared internal libraries consumed by apps, domains and platform code: ui, design-system,
auth-client, api-client, event-types, validation, observability, shared-types, eslint-config,
tsconfig, test-utils (Repository & Workspace Specification section 2).

Package names use the `@fixora/` scope and are not published externally (specification
section 4). `scripts/validate-workspace.mjs` enforces the scope.

Populated by **FIX-REPO-003**. Nothing in this directory is created by FIX-REPO-001.
