# FIX-REPO-003 - Implementation Record

**Requirement:** FIX-REPO-003 - Create shared packages and TypeScript configuration
**Wave / Sequence:** 0 - Platform Foundation / 02 of 41
**Branch:** `req/FIX-REPO-003-shared-tooling`
**Plan approved:** 2026-09-27
**Status:** DONE. Phase 4 review approved and closure review completed 2026-09-27 (see sections 2 and 3)

This record does not override architecture authority. The Master Requirements Catalog is an
authoritative baseline and is not modified by this requirement; completion evidence lives here and
in `docs/requirements/wave-0/FIX-REPO-003.md`.

## 1. Approved Plan

### 1.1 Understanding

Give the monorepo its shared-package layer and its TypeScript and lint baseline: strict shared
TypeScript presets, a shared ESLint configuration, shared test utilities with a Vitest preset, a
foundational shared-types package, and buildable skeletons for the other shared packages named in
the Repository & Workspace Specification. Everything builds, typechecks, lints and tests through
the root commands from FIX-REPO-001 and is consumed through `workspace:` dependencies.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution; Claude Build System Reference; Claude Engineering
Operating Manual; Repository & Workspace Specification sections 2, 3, 4, 6, 10; Client &
Experience Architecture Standard sections 4, 7, 8, 24, 29, 30, 34; Initial Deployment
Specification sections 4 and 5.6; Revised Roadmap package lists; the requirement and its prompt;
the objectives of FIX-PLAT-003, FIX-PLAT-004, FIX-PLAT-008, FIX-EVT-001, FIX-API-002 and
FIX-OBS-002, which will fill the skeletons. No ADRs exist. FIX-REPO-001 is merged and frozen.

### 1.3 Approved decisions (review of 2026-09-27)

1. All eleven packages from the workspace specification, with these canonical names: `tsconfig`,
   `eslint-config`, `test-utils`, `shared-types` (baseline implementation) and `ui`,
   `design-system`, `auth-client`, `api-client`, `event-types`, `validation`, `observability`
   (buildable skeletons).
2. Compiled-package model: `tsc` emits to `dist/`, `exports` points at compiled output. No
   source-export/JIT packages.
3. TypeScript 6.0.3, Vitest 4.1.11, ESLint coverage for `scripts/`.
4. `@fixora/shared-types` takes `@fixora/test-utils` as a devDependency only; runtime graphs stay
   minimal.
5. Skeletons prove structure and buildability only. No auth, API, event, observability,
   validation, UI or design-token contracts are invented; owning requirements define them.
6. No application workspace, domain, platform capability, infrastructure, CI or business logic.
   pwa-core, offline-sync, media-capture and notifications-client are not created.
7. The Master Requirements Catalog and the documentation structure are untouched. No ADR.
8. Root build, typecheck, lint and test must execute meaningful tasks; empty Turborepo runs are
   reported as "0 tasks executed / not yet applicable"; failure-path tests cover package
   structure, naming, dependency protocols, TypeScript strictness and deep imports; FIX-REPO-001
   validation is not weakened.

### 1.4 Toolchain pins added to the pnpm catalog

| Dependency             | Pin     | Role                                                   |
| ---------------------- | ------- | ------------------------------------------------------ |
| typescript             | 6.0.3   | compiler; last JavaScript-based line, TypeScript 7 clean config |
| eslint, @eslint/js     | 10.11.0, 10.0.1 | linter and recommended rules                    |
| typescript-eslint      | 8.70.1  | type-checked TypeScript rules (supports TS below 6.1)  |
| eslint-config-prettier | 10.1.8  | disables formatting rules                              |
| globals                | 17.12.0 | Node.js globals for the node preset                    |
| vitest                 | 4.1.11  | package test runner                                    |
| @types/node            | 24.19.0 | Node 24 type definitions for the node preset           |

TypeScript 7.0.2 is the latest tag but typescript-eslint still caps its supported TypeScript below
6.1 and the TypeScript team recommends 6.0 for tooling; the base preset avoids every option
TypeScript 7 removes so the move is a version bump later.

### 1.5 Architecture gate

| Gate item               | Answer                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| Files/packages          | eleven `packages/*`, root catalog and lint wiring, validator package contract, docs      |
| Owner/boundary          | repository tooling and shared libraries; no domain, aggregate or business entity        |
| Data/migrations         | none                                                                                     |
| HTTP/OpenAPI            | none                                                                                     |
| Events/jobs             | none                                                                                     |
| Auth/authz/policy       | none                                                                                     |
| Idempotency/concurrency | frozen-lockfile install idempotent; builds and validator deterministic and re-runnable   |
| Audit/observability     | validator stable codes and JSON; catalog and lockfile record every version               |
| Failure behaviour       | strict compiler and lint fail closed; validator exits non-zero; no hollow test passes    |
| Tests                   | 40 validator tests, 23 package tests, live failure demonstrations (section 2.6)           |
| Environment/deployment  | no deployable, no environment variables, no secrets                                      |
| ADR/open decisions      | none required; judgment calls recorded in 1.3 and 2.7                                    |

## 2. Completion Record (2026-09-27)

### 2.1 Files created

| Path                                                   | Purpose                                                        |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| `eslint.config.mjs`                                    | root ESLint config for `scripts/` (node preset)                |
| `packages/tsconfig/` (base, library, node presets, tests, fixtures) | strict TypeScript presets and their failure-path tests |
| `packages/eslint-config/` (index.js, tests, fixtures)   | flat presets `base` and `node`, package-boundary rules, tests |
| `packages/test-utils/` (src, tests)                    | `FakeClock`, `createDeferred`, Vitest preset `./vitest`        |
| `packages/shared-types/` (src, tests)                  | `Brand`, JSON types, `assertNever`, `isRecord`                 |
| `packages/{ui,design-system,auth-client,api-client,event-types,validation,observability}/` | buildable skeletons: manifest, tsconfig pair, eslint config, README, empty entry point |
| `scripts/test-support/workspace-fixture.mjs`           | shared validator test fixture (one definition of a valid workspace) |
| `scripts/validate-workspace.packages.test.mjs`         | 15 package-contract tests                                      |
| `docs/implementation/FIX-REPO-003-plan.md`             | this record                                                    |

### 2.2 Files modified

| Path                                | Change                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| `pnpm-workspace.yaml`               | default catalog with the pins above; `catalogMode: strict`                      |
| `pnpm-lock.yaml`                    | regenerated: 141 packages, 12 importers                                         |
| `package.json`                      | `lint:root` script, lint chain, root devDependencies eslint and eslint-config   |
| `turbo.json`                        | `lint` depends on `^build`; unused `coverage/**` output removed from `test`     |
| `.gitignore`                        | `*.tsbuildinfo`, `.eslintcache`                                                 |
| `scripts/validate-workspace.mjs`    | package contract rules, `lint:root` and `catalogMode: strict` requirements       |
| `scripts/validate-workspace.test.mjs` | uses the shared fixture module; one empty default function removed for lint; tests unchanged |
| `README.md`, `packages/README.md`, `scripts/README.md` | toolchain, package table, command status, new codes    |
| `docs/requirements/wave-0/FIX-REPO-003.md` | status and implementation record                                        |

Not modified: `docs/06-build/master-requirements-catalog.yaml`, `CLAUDE.md`,
`REPO_DOCUMENT_INVENTORY.md`, the numbered `docs/` structure.

### 2.3 Package dependency graph

Runtime dependencies (`dependencies`):

```text
@fixora/eslint-config -> @eslint/js, eslint, eslint-config-prettier, globals, typescript, typescript-eslint (all catalog:)
@fixora/test-utils    -> vitest (catalog:)
all other packages    -> none
```

Internal development dependencies (`devDependencies`, all `workspace:*`):

```text
@fixora/eslint-config -> (none)
@fixora/tsconfig      -> eslint-config
@fixora/test-utils    -> eslint-config, tsconfig
@fixora/shared-types  -> eslint-config, tsconfig, test-utils
skeletons (7)         -> eslint-config, tsconfig
root                  -> eslint-config
```

No cycles. Tooling packages appear only in `devDependencies`, enforced by the validator.

### 2.4 Commands executed and results

| Command                                   | Result                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `pnpm install`                            | exit 0; 12 workspace projects; lockfile sha256 prefix `fcfa25ad1840c05f`                 |
| `pnpm install --frozen-lockfile` (twice)  | exit 0 both; lockfile byte-identical                                                     |
| `pnpm install` (re-resolve)               | exit 0; "Already up to date"; lockfile byte-identical across all four installs           |
| `pnpm build`                              | exit 0; **9 build tasks executed** (tsconfig and eslint-config have nothing to compile)   |
| `pnpm typecheck`                          | exit 0; **9 typecheck tasks executed** plus 1 upstream build                             |
| `pnpm lint`                               | exit 0; validator OK (16 rules, 11 packages); root ESLint clean; **11 package lint tasks** |
| `pnpm format:check`                       | exit 0                                                                                   |
| `pnpm test`                               | exit 0; **40 validator tests pass** (25 FIX-REPO-001, 15 FIX-REPO-003); **4 package test tasks, 23 tests pass** (tsconfig 5, eslint-config 3, test-utils 8, shared-types 7) |
| `pnpm test:architecture`                  | 0 tasks executed / not yet applicable                                                    |
| `pnpm test:integration`, `test:contract`, `test:e2e` | 0 test tasks; the one task Turborepo reports is an upstream `^build`, not a test. Not yet applicable |
| `pnpm db:migrate`, `db:validate`, `contracts:validate`, `events:validate` | not defined (FIX-DATA-002, FIX-API-002, FIX-EVT-001) |

### 2.5 Acceptance criteria evidence

- **AC-01 apps consume shared packages through workspace dependencies.** Proven at package
  level: every package consumes `@fixora/tsconfig` (tsconfig `extends`) and `@fixora/eslint-config`
  (lint) through `workspace:*`; `@fixora/shared-types` consumes the compiled
  `@fixora/test-utils/vitest` preset from `dist/` through `workspace:*`. pnpm resolves each as a
  `link:` to the sibling package. App-level consumption is verified when FIX-REPO-002 creates
  the app workspaces.
- **AC-02 Constitution satisfied.** No service, database, queue, domain, event, API, deployable,
  vendor SDK or secret introduced; shared code is browser-safe by default.
- **AC-03 deliberate violation caught.** Section 2.6.
- **AC-04 applicable root checks green.** build, typecheck, lint, format:check and test all
  exit 0 with real tasks. CI itself is FIX-DEP-006.
- **AC-05 config and docs updated, no secret.** Catalog, lockfile, turbo, ignore files and
  READMEs updated; no environment variable or credential added.
- **AC-06 completion report.** This section and the requirement file.

### 2.6 Deliberate failure-path evidence

| Violation                                                          | Caught by                                                | Result                          |
| ------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------- |
| package not private, not ESM, no exports map                       | validator `REPO_PACKAGE_NOT_PRIVATE` / `TYPE_MODULE` / `EXPORTS_MISSING` | tests + live run, exit 1 |
| unscoped or nameless package, package outside approved layout      | validator (FIX-REPO-001 rules, unchanged)                | tests                           |
| internal dependency pinned by version or `workspace:^`             | validator `REPO_PACKAGE_INTERNAL_DEP_PROTOCOL`           | tests + live run, exit 1        |
| external dependency outside the catalog                            | validator `REPO_PACKAGE_EXTERNAL_DEP_PROTOCOL`           | tests + live run, exit 1        |
| test-utils as a runtime dependency                                 | validator `REPO_PACKAGE_TOOLING_DEP_NOT_DEV`             | tests + live run, exit 1        |
| tsconfig not extending the shared presets; missing scripts         | validator `REPO_PACKAGE_TSCONFIG_EXTENDS` / `SCRIPT_MISSING` | tests                       |
| unchecked index access, `undefined` into optional property         | `@fixora/tsconfig` library preset: TS2322, TS2375        | tests + live `tsc`, exit 2      |
| relative import without `.js` extension                            | `@fixora/tsconfig`: TS2835                               | tests + live `tsc`, exit 2      |
| deep import into another package's `src/` or `dist/`               | `@fixora/eslint-config`: `no-restricted-imports`         | tests + live `eslint`, exit 1   |
| console output and explicit `any` in a package                     | `@fixora/eslint-config`: `no-console`, `no-explicit-any` | tests                           |

### 2.7 Deviations from the approved plan

- `turbo.json` lost the unused `coverage/**` output on the `test` task to silence a Turborepo
  warning; coverage configuration belongs to whoever introduces it.
- `scripts/validate-workspace.test.mjs` now imports its fixture from
  `scripts/test-support/workspace-fixture.mjs` so the FIX-REPO-001 and FIX-REPO-003 tests share
  one definition of a valid workspace. Its 25 tests are unchanged and the fixture was extended,
  not relaxed. One empty default arrow function was replaced to satisfy the shared lint rules.
- The validator's stable-code prefix remains `FIX-REPO-001` as its origin marker; the README
  documents which codes FIX-REPO-003 added.

### 2.8 Unresolved issues and follow-ups

- Move to TypeScript 7 once typescript-eslint and Next.js support it; the presets are already
  7-clean.
- Vitest 5 makes Vite a required peer; upgrade as a controlled dependency update.
- React and Next.js TypeScript and ESLint presets arrive with FIX-REPO-002.
- `@fixora/validation`: documentation/governance gap. No requirement in the Master Requirements
  Catalog or the Wave 0 sequence explicitly owns its substantive implementation (FIX-PLAT-001,
  FIX-DATA-002, FIX-EVT-001 and FIX-API-002 validate other concerns). Implementation is deferred
  until an owner is assigned through the requirements process; the catalog was not modified.
- Later requirements that add root commands (`db:*`, `contracts:validate`, `events:validate`)
  must add them to `REQUIRED_ROOT_SCRIPTS` in the validator.

### 2.9 Security, privacy and observability

No secrets, tokens, credentials or environment variables. `@fixora/tsconfig/library.json` keeps
Node.js globals out of shared code by default, so browser bundles cannot pick up server-only
APIs by accident. The validator reports stable codes, paths and JSON. The pnpm catalog and
lockfile record every dependency version once; pnpm's supply-chain minimum release age remains at
its default.

### 2.10 Git status

Branch `req/FIX-REPO-003-shared-tooling`. Review approved 2026-09-27. Nothing committed or pushed,
per review instruction.
Modified: `.gitignore`, `README.md`, `package.json`, `packages/README.md`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, `scripts/README.md`, `scripts/validate-workspace.mjs`,
`scripts/validate-workspace.test.mjs`, `turbo.json`, `docs/requirements/wave-0/FIX-REPO-003.md`.
Untracked: `eslint.config.mjs`, the eleven `packages/*` directories,
`scripts/test-support/`, `scripts/validate-workspace.packages.test.mjs`, this record.

### 2.11 Recommended next requirement

Commit the change set as `FIX-REPO-003 create shared packages and TypeScript configuration`, then
begin sequence 03, FIX-REPO-002 (eight deployable app workspaces), which depends on FIX-REPO-001
and FIX-REPO-003.

## 3. Closure Review (2026-09-27)

### 3.1 Validation package ownership

Searched the Master Requirements Catalog (Markdown and YAML), the Wave 0 execution sequence, the
Revised Roadmap, the Initial Deployment Specification and the Client & Experience Architecture
Standard. No requirement explicitly owns the substantive implementation of `@fixora/validation`.
The requirements whose titles contain "validation" own other concerns: FIX-PLAT-001 (typed
configuration), FIX-DATA-002 (migrations), FIX-EVT-001 (event schemas), FIX-API-002 (OpenAPI). The
Client Standard section 21 asks clients to use shared validation schemas but names no owner.
Conclusion: substantive implementation is deferred with no assigned Wave 0 owning requirement.
`packages/validation/README.md` and its entry-point comment now state exactly that. No requirement
ID was invented and the catalog was not modified. Recorded as a governance gap for resolution
through the requirements process.

### 3.2 Internal tooling dependency edges

Each edge was checked against the file that consumes it. All three are required for the owning
package's own repository mechanics and were kept; none is a runtime dependency.

| Edge (devDependency)                            | Consumed by                                   | Mechanics |
| ----------------------------------------------- | --------------------------------------------- | --------- |
| `@fixora/tsconfig` -> `@fixora/eslint-config`   | `packages/tsconfig/eslint.config.js` imports `node` | lint      |
| `@fixora/test-utils` -> `@fixora/tsconfig`      | `packages/test-utils/tsconfig.json` extends `node.json` | typecheck, build |
| `@fixora/test-utils` -> `@fixora/eslint-config` | `packages/test-utils/eslint.config.js` imports `node` | lint      |

### 3.3 Final internal dependency graph

```text
runtime dependencies (internal): none
peerDependencies (internal):     none

devDependencies (workspace:*):
  @fixora/eslint-config -> (none)
  @fixora/tsconfig      -> @fixora/eslint-config
  @fixora/test-utils    -> @fixora/eslint-config, @fixora/tsconfig
  @fixora/shared-types  -> @fixora/eslint-config, @fixora/tsconfig, @fixora/test-utils
  @fixora/ui, design-system, auth-client, api-client, event-types, validation, observability
                        -> @fixora/eslint-config, @fixora/tsconfig
  root (fixora)         -> @fixora/eslint-config
```

Acyclic: eslint-config is a source, edges only point towards it, and Turborepo's task graph (which
would reject a cycle) builds and caches all tasks.

### 3.4 Changes made by the closure review

- `packages/validation/README.md` and `packages/validation/src/index.ts`: ownership statement
  corrected to "deferred, no assigned Wave 0 owning requirement".
- `docs/requirements/wave-0/FIX-REPO-003.md`: status DONE, governance gap recorded.
- This record: status, follow-ups and this section.
No dependency, code or configuration change was needed.
