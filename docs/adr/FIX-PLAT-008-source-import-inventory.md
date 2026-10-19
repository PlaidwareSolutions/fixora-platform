# FIX-PLAT-008 — Source import inventory and proposed scanner scope

**Evidence status:** Source inspection completed against `main` commit `de8292010eeb003f5c446c702cd220c02ba2a430` (2026-10-12). This is supporting evidence for **proposed** ADR PR #45, not an approved architecture rule, not a CI test pass, and not authorization to implement Phase 2.

## Repository scope and method

The GitHub recursive tree response for that pinned commit was not truncated (995 tree entries). All **164** TypeScript/JavaScript source blobs under the current three backend entry trees and eight current `platform/*/src` trees were fetched and examined for direct module import specifiers, distinguishing runtime, tests and test support. GitHub blobs were inspected for `from '…'`, bare imports, literal `import('…')` and `require('…')` patterns. This was a text-based import review; it does **not** replace execution of the existing TypeScript AST scanner and checks. Multiline or syntactically unusual imports, unresolved aliases, computed module specifiers and untracked local files are limitations; the existing scanner must be run on a checkout to verify these.

| Source class | Files checked | Notes |
| --- | ---: | --- |
| Backend entry files | 3 | `apps/{api,worker,ai-worker}/src/main.ts`; each contains `export {}` only |
| Platform sources excluding test filenames and `test-support` | 82 | Includes three `src/testing.ts` files exported by test-only `./testing` entries |
| Test files with `*.test.*` / `*.spec.*` | 76 | Test-only; commonly import `vitest` |
| Sources under `src/test-support/**` | 3 | `platform/audit` helper and two database helpers |
| **Total** | **164** | No source file in the stated scope was intentionally omitted |

Of the 85 files in the first two rows, **three** are dedicated `src/testing.ts` entrypoints (`platform/auth`, `platform/feature-flags`, `platform/policy`) that must be treated as test-only *targets* for runtime-reachability enforcement. The proposed runtime classification scope therefore comprises **82** actual non-test, non-testing-entry files at this pinned baseline.

## Direct external imports observed

| Path | Source line | Module | Role and proposed treatment |
| --- | ---: | --- | --- |
| `platform/database/src/pg-driver.ts` | 1 | `pg` | Only identified direct runtime provider SDK import in this scope; permit only this exact adapter file under the legacy baseline |
| `platform/database/src/pg-driver.test.ts` | 1 | `pg` | Explicit co-located test file exception, not a general permission for all tests |
| `platform/database/src/test-support/pg-test-admin.ts` | 1 | `pg` | Explicit test utility permission; do not grant the entire package permission |
| Test files (other than the cases above) | varied | `vitest` | Development/test framework; exclude tests from runtime third-party classification, not a production provider SDK |
| Runtime files, e.g. `platform/database/src/cli.ts`, `migrations/files.ts`, `timing.ts`; `platform/feature-flags/src/resolve.ts`; `platform/observability/src/{async-context,context}.ts` | varied | `node:*` | Node.js built-in modules, not external npm SDKs; continue enforcing browser/server restrictions |

No other direct non-workspace, non-builtin third-party import was found among the 82 runtime candidates in the inspected blob contents. No provider SDK imports appeared in the three backend deployable entrypoints. This claim is limited to the pinned **tracked files** and the import patterns examined, not to external dependency internals or hypothetical future code.

## Existing database root exception — human-approved narrow treatment

`platform/database/package.json` exposes `.` only; `src/index.ts` exports `createDatabase`, `src/database.ts` imports `./pg-driver.js`, and `src/pg-driver.ts` imports `pg`. The package is already server-only under `serverOnlyPackageReason` in the current architecture suite. The user approved **preserving this existing server-only root for FIX-PLAT-008** (2026-10-12), with any migration separately justified and authorized.

Proposed exact representation: **do not invent** a `serverEntries: 'legacy-exception-pending-decision'` value. Register `pg` by exact permitted runtime adapter path and explicit test file/helper paths. In the new **dedicated-server-entry exposure** rule only, grandfather the exact tuple `(@fixora/platform-database, '.', existing root-to-pg-driver reachability)` from this pinned baseline. This is **not** a package-wide SDK-import exception: every additional runtime file importing `pg` fails file-level enforcement; browser imports remain blocked by the existing `ARCH_BROWSER_SERVER_IMPORT` and `ARCH_CLIENT_DATABASE_IMPORT` rules. The scope of grandfathering is reviewed on every future change to this package's exports/root dependency graph; any expanded exception or migration requires a separate approval. No general-purpose exception wildcard.

## Human-approved scope of the proposed classification rule (implementation gated)

1. Non-test, non-test-support, non-testing-export-target source files in `apps/api/src/**`, `apps/worker/src/**`, and `apps/ai-worker/src/**`.
2. The same source-file definition in `platform/{audit,auth,config,database,errors,feature-flags,observability,policy}/src/**`. `platform/adapters/src/**` joins automatically only after that workspace package is approved and created.
3. `*.test.*`, `*.spec.*`, `src/test-support/**`, and files resolved from the package's `./testing` export are **not** eligible as runtime dependencies, but remain checked by a separate test-only SDK permission or runtime-reachability rule.
4. A non-test runtime external module must be either an SDK with **one or more named exact runtime adapter files** in the owned package or an explicitly classified non-provider library. Classifications are keyed by external package root (`pg`, `@scope/name`); literal subpaths are covered, with a documented exception if necessary. Each classification names its introducing requirement, owner and reason. Node.js built-ins and `@fixora/*` workspace packages are not external libraries.
5. The `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` file-level restriction remains repository-wide **for known/registered SDK names**. The scoped unknown-library rule above is confined to the named roots; this is **not** blanket third-party allowlisting across the repository.
6. For **new** concrete adapters, require `./server` exports in both Node.js-preset and other capability packages, with no import or re-export path from root or testing exports to SDK or secret configuration. The exact database baseline above is the only proposed legacy exposure grandfathering.
7. Reject runtime reachability of test-only targets by any package/self/relative/re-export path. Use the existing `browser-graph.ts` `resolveRelativeModule` and `resolveWorkspaceEntry` helpers for paths and emitted-JS-to-TS resolution, and `scanWorkspace` import edges; add explicit test fixtures for each import form, cycles and unresolvable entries. Imported types are considered in SDK ownership enforcement; browser bundle traversal can continue to exempt type-only imports in accordance with FIX-SEC-001. Nonliteral import expressions that the scanner can see are `ARCH_SCAN_FAILED`.
8. New rules must include negative and positive fixtures, report locations and failure codes, and compare a pinned baseline. No implementation until the ADR and Phase 2 gates pass.

**Not covered:** vendor internals in `node_modules`, untracked files, computed loader calls beyond the scanner's supported forms, files outside listed roots for the *new* unknown-external-module policy. Existing domain, test, secret and browser policies stay unchanged.

## Reproduce and validate

From a fresh local checkout of the pinned `main` SHA with dependencies installed:

```bash
git switch main && git pull --ff-only
git rev-parse HEAD
pnpm test:architecture
pnpm run workspace:validate
pnpm run secrets:scan
```

Use `git grep -n -E "from ['\"]pg['\"]|import\\(['\"]pg['\"]|require\\(['\"]pg['\"]" -- platform apps` as a **quick text cross-check** and consult the architecture scanner's AST output for true source-wide coverage. Record the actual exit codes, `git status --short`, check logs, scan findings and pinned SHA before asserting a passing baseline. Do not silently interpret missing results as success.

## Review gate

This historical source inventory supports the **proposed, unmerged** provider-boundary ADR. The user separately approved the scoped scanner policy, the exact covered backend/platform roots, dedicated server entries for new adapters and the narrow legacy database treatment on 2026-10-12. Those planning decisions do not accept or merge the whole ADR, authorize the implementation, or validate new scanner fixtures. The recorded source scan is pinned to `de8292010eeb003f5c446c702cd220c02ba2a430`, not the later trusted `main` `822857e0751dff49b96f1ec2852a7fe8f3966f21` used by the October 18 evidence-backed OpenAI review. Refresh the inventory and run new-rule AST fixtures as separate Phase 2 validation, following formal ADR acceptance and human Phase 2 approval. A green independent review never grants Phase 2 authorization, and a `blocked` review must not enter the automatic Claude revision loop. A green independent Phase 1 review never grants Phase 2 authorization, and a `blocked` review must not enter the automatic Claude revision loop.
