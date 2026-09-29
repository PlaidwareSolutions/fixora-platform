# FIX-REPO-005 - Implementation Record

**Requirement:** FIX-REPO-005 - Implement architecture dependency tests
**Wave / Sequence:** 0 - Platform Foundation / 05 of 41
**Branch:** `req/FIX-REPO-005-architecture-dependency-tests` (created from `main` commit `ab83bd4`)
**Plan approved:** 2026-09-28, with the decisions and guardrails of section 1.3
**Status:** VERIFIED AND APPROVED; requirement record DONE, merge pending. Implemented and
verified on the branch on 2026-09-28. The Phase 4 completion report was reviewed and approved on
2026-09-28; per decision D10 the requirement record was transitioned to DONE after that review and
before the ID-first implementation commit. The commit, the pull request and the merge to `main` are
pending, and the co-founder progress report marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Turn the root command `pnpm test:architecture`, until now a task graph that executed nothing, into
a gate that fails on the dependency and ownership rules the authoritative sources already define:
Architecture Constitution sections 3, 14 and 30; Repository & Workspace Specification sections 6
and 14; Initial Deployment Specification sections 7 and 35; Data Architecture sections 4 and 29.
No new dependency policy is created. Where a source is ambiguous or a prerequisite is missing, the
item is recorded as a decision or a follow-up rather than encoded as a rule.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution; Claude Build System Reference; Claude Engineering Operating
Manual; Repository & Workspace Specification; Day-4 Target Architecture sections 6, 10, 55 to 58;
Initial Deployment Specification sections 4, 6, 7, 34, 35, 67, 68, 73; Data Architecture sections
3, 4, 29, 32; Client & Experience Architecture Standard sections 4, 30, 33; the requirement, its
prompt, the execution sequence and manifest, the catalog entry; FIX-DEP-006; the FIX-REPO-001 to
FIX-REPO-004 implementation records; the co-founder progress report; the FIX-REPO-004 validator,
its tests, fixture builder, the shared presets and the domain packages. No ADR exists.
FIX-REPO-004 is merged and its public contract (validator exports, domain package shape) is frozen.

### 1.3 Approved decisions and guardrails (review of 2026-09-28)

| #   | Decision                                                                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Workspace package `@fixora/architecture-tests` at `tests/architecture`, standard compiled-package shape (`build`, `typecheck`, `lint`, `test`) plus `test:architecture`; `exports` is `{}`; node preset; the validator is not touched                                          |
| D2  | Parse with the pinned TypeScript compiler API only, syntax level, no module or type resolution; dependency-cruiser, madge and eslint-plugin-boundaries are not adopted                                                                                                   |
| D3  | The rule set is exactly section 1.4                                                                                                                                                                                                                                  |
| D4  | Inter-domain wiring is not decided here and no ADR is created on this branch. An import of another domain's public entry points is permitted by Workspace Specification section 6 and participates in the dependency graph; the validator's package-level ban stays; the cyclic synchronous relationships of three domain specifications remain an unresolved architecture decision outside FIX-REPO-005 |
| D5  | A domain may import `packages/*` entry points. Section 6 lists platform abstractions but not packages; the FIX-REPO-003 package documentation treats shared packages as consumable by domains. Recorded as a specification ambiguity (section 2.8)                            |
| D6  | The third-party allowlist for domain `src/` starts empty; additions are made by the owning requirement with a comment naming it; provider SDKs are never added; FIX-PLAT-008 governs adapters                                                                          |
| D7  | Enforced now under a distinct code, `ARCH_FOUNDATION_DOMAIN_IMPORT`: imports from `platform/*` or `packages/*` into any `@fixora/domain-*` package, public entry points included. `ARCH_DOMAIN_INTERNAL_IMPORT` stays specific to bypassing a domain's public boundary        |
| D8  | The suite invokes the workspace validator, so `pnpm test:architecture` alone covers the manifests item of Initial Deployment Specification section 35                                                                                                                  |
| D9  | Turborepo task `test:architecture` gains `dependsOn: ["^build"]` and `cache: false`                                                                                                                                                                                    |
| D10 | Requirement status stays IN_PROGRESS through implementation and verification. After the completion report is reviewed and approved, and before the implementation commit: status DONE, supported acceptance-criteria and Definition-of-Done boxes ticked, record aligned. The co-founder progress report is not updated on this branch |
| D11 | Permanent fixture tests are the automated evidence; a temporary live probe is run as supplementary evidence and fully removed, verified with git                                                                                                                       |
| G1  | FIX-REPO-004 structural validation stays where it lives; FIX-REPO-005 invokes it and neither duplicates nor relocates it                                                                                                                                              |
| G2  | No new domain dependency policy beyond the approved rules                                                                                                                                                                                                             |
| G3  | The scanner covers the import forms of the plan and fails closed on parse or scan failures; it is not a general-purpose JavaScript dependency analyzer                                                                                                                 |
| G4  | No business logic, domain implementation, migration, endpoint, event, job, infrastructure or deployment configuration                                                                                                                                                 |

### 1.4 Rule set

| Code                                   | Rule                                                                                                                                                  | Authority                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `ARCH_DOMAIN_INTERNAL_IMPORT`          | Nothing outside a domain imports its `domain/`, `application/` or `infrastructure/` layers, `src/` or `dist/`; only the exports-map entry points, from apps and other domains alike. Type-only imports count | Constitution 3.4; Workspace Spec 6; Deployment Spec 7.2 and 35; Data Architecture 29           |
| `ARCH_DOMAIN_CYCLE`                    | No circular dependency between domain packages, over import edges (public entry points included) plus package.json dependencies                       | Constitution 30; Deployment Spec 7.6 and 35; Workspace Spec 14                                |
| `ARCH_DOMAIN_EXTERNAL_IMPORT`          | `domains/*/src` imports no third-party module; own internals, other domains' entry points, platform and shared packages and Node.js built-ins are permitted; governed allowlist, empty | Workspace Spec 6 allowed list; Constitution 14.1 and 30; Deployment Spec 35; manifests `forbidden_dependencies: vendor-sdk` |
| `ARCH_FOUNDATION_DOMAIN_IMPORT`        | `platform/*` and `packages/*` import no domain package, public entry points included                                                                   | Workspace Spec 6 closed allowed list (D7)                                                     |
| `ARCH_CLIENT_DATABASE_IMPORT`          | A web client (deployable extending the Next.js preset) imports nothing from `platform/database`; activates when FIX-DATA-001 creates it; proven by fixture | Workspace Spec 6 forbidden `client -> database`; Constitution 16 and 17                       |
| `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE` | A relative import never leaves its own workspace package                                                                                              | Workspace Spec 4 and 10; FIX-REPO-003 package contract                                        |
| `ARCH_WORKSPACE_INVALID`               | `scripts/validate-workspace.mjs` passes, invoked through its CLI contract (`--root`, `--json`); one violation per finding                               | Deployment Spec 35 (manifests); FIX-REPO-004 record 2.8                                       |
| `ARCH_SCAN_FAILED`                     | Fail closed: unreadable manifest, file not parsed, syntax error, non-literal specifier, unknown `@fixora/*` name, no domain package, no source file, validator unable to run | Constitution 23; Operating Manual 18                                                          |

### 1.5 Architecture gate

| Gate item               | Answer                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Files/packages          | one workspace package under `tests/architecture`; Turborepo task change; lockfile; READMEs; snapshot test; this record                                        |
| Owner/boundary          | repository foundation; enforces existing boundaries; no ownership change                                                                                     |
| Data/migrations         | none                                                                                                                                                         |
| HTTP/OpenAPI            | none                                                                                                                                                         |
| Events/jobs             | none                                                                                                                                                         |
| Auth/authz/policy       | none; no surface; no threshold                                                                                                                               |
| Idempotency/concurrency | pure function of the source tree; re-runnable; no state; temp fixtures outside the repository                                                                |
| Audit/observability     | stable codes with path, line and specifier; Vitest reporter, one test per rule; validator JSON echoed on failure                                              |
| Failure behaviour       | exit 1 on any violation; `ARCH_SCAN_FAILED` on anything unanalysable; `passWithNoTests` false                                                                |
| Tests                   | 59 unit and fixture tests, 9 suite tests, live probe (section 2.6)                                                                                           |
| Environment/deployment  | none; no env var, secret, Railway or Cloudflare change; FIX-DEP-006 wires `pnpm test:architecture`                                                           |
| ADR/open decisions      | inter-domain wiring unresolved outside this requirement (D4); section 2.8                                                                                    |

## 2. Completion Record (2026-09-28)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                                   | Purpose                                                                                                  |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `tests/architecture/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | package `@fixora/architecture-tests`: node preset, closed exports, scripts `build`, `typecheck`, `lint`, `test` (`vitest run src/lib`), `test:architecture` (`vitest run src/suite`) |
| `src/lib/constants.ts`                                                                 | workspace directories and kinds, ignored directories, source extensions, web-client preset, database package directory |
| `src/lib/workspace.ts`, `source-files.ts`                                              | package discovery (name, kind, exports subpaths, dependency names, web client by preset); deterministic file listing |
| `src/lib/imports.ts`                                                                   | TypeScript compiler-API parse; static import, re-export, `import type`, `import =`, `import()` in value and type positions, `require()`; syntax errors and non-literal specifiers as problems |
| `src/lib/resolve.ts`, `scan.ts`, `graph.ts`                                            | specifier classification (relative with containing package, built-in, workspace plus subpath, unknown workspace, external); the scan with fail-closed failures; Tarjan cycles |
| `src/lib/rules/*.ts`, `rules/index.ts`, `rules/shared.ts`                              | the six import-level rules and their registry                                                            |
| `src/lib/validator.ts`, `allowlist.ts`, `violation.ts`, `util.ts`, `index.ts`          | validator bridge, empty governed allowlist, codes and formatting, helpers                                |
| `src/lib/test-support/fixture.ts`                                                      | temporary-workspace builder: three domains, a web client, a backend deployable, `platform/database`, `platform/audit`, `packages/shared` |
| `src/lib/*.test.ts`, `src/lib/rules/*.test.ts`                                         | 59 tests: extractor forms, resolver classes, discovery, scan failures, cycles, one clean and one violating fixture per rule, validator bridge |
| `src/suite/architecture.test.ts`                                                       | the repository-wide suite: scan completeness, thirteen domains, one test per rule, validator             |
| `docs/implementation/FIX-REPO-005-plan.md`                                             | this record                                                                                              |

### 2.2 Files modified

| Path                                          | Change                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `turbo.json`                                  | `test:architecture`: `dependsOn: ["^build"]`, `cache: false`                                               |
| `pnpm-lock.yaml`                              | one importer (`tests/architecture`); no external dependency added or changed                              |
| `scripts/validate-workspace.packages.test.mjs`| canonical package snapshot grows from 32 to 33 (`tests/architecture`); test title names the suite; no rule weakened |
| `README.md`                                   | layout row for `tests/`, root-command row for `pnpm test:architecture`, new "Architecture tests" section  |
| `tests/README.md`                             | suite table, root commands, cache rationale                                                                |
| `domains/README.md`                           | boundary enforcement now names the suite; cross-domain paragraph records the D4 position and the two domain rules |
| `docs/requirements/wave-0/FIX-REPO-005.md`    | implementation record; status DONE and boxes ticked after the completion-report review (D10)               |

Not modified: `scripts/validate-workspace.mjs` and its other tests, `packages/eslint-config`,
`packages/tsconfig`, every `domains/*`, `apps/*` and `packages/*` package source, `platform/`,
`contracts/`, `pnpm-workspace.yaml`, the Master Requirements Catalog, the canonical event registry,
every architecture and governance document, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`.

### 2.3 Workspace dependency graph

```text
tests/architecture   dependencies:    none
                     devDependencies: @fixora/eslint-config, @fixora/test-utils, @fixora/tsconfig (workspace:*)
                                      @types/node, eslint, typescript, vitest (catalog:)
                     depended on by:  nothing (exports {})
```

The graph of FIX-REPO-002 to FIX-REPO-004 is unchanged and acyclic. The scan of the repository
sees 33 packages (8 apps, 13 domains, 11 packages, 1 test suite), 161 source files and 244 import
edges (129 relative, 50 external, 36 workspace, 29 built-in; 228 static imports, 16 re-exports),
0 failures and 0 violations. The 13 edges that originate in domain packages are the
`eslint.config.js` imports of `@fixora/eslint-config`.

### 2.4 Commands executed and results

| Command                                   | Result                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                            | exit 0; 34 workspace projects; "Already up to date" for external packages; lockfile gains one importer               |
| `pnpm lint`                               | exit 0; validator OK (34 rules, 33 packages); root ESLint clean; 34 package lint tasks                               |
| `pnpm format:check`                       | exit 0                                                                                                              |
| `pnpm typecheck`                          | exit 0; 32 tasks                                                                                                    |
| `pnpm test`                               | exit 0; 220 tooling tests; 87 package tests (test-utils 8, tsconfig 8, eslint-config 5, shared-types 7, architecture-tests 59) |
| `pnpm test:architecture`                  | exit 0; 2 tasks (upstream `test-utils` build, the suite); 9 suite tests pass                                         |
| `pnpm build`                              | exit 0; 31 tasks                                                                                                    |
| `pnpm test:integration`, `test:contract`, `test:e2e` | 0 test tasks; the one task Turborepo reports is an upstream `^build`. Not yet applicable                  |
| `pnpm db:migrate`, `db:validate`, `contracts:validate`, `events:validate` | not defined (`Command not found`); owned by FIX-DATA-002, FIX-API-002, FIX-EVT-001          |
| `git diff --check`                        | clean                                                                                                               |

### 2.5 Acceptance criteria evidence

See the Implementation Record in `docs/requirements/wave-0/FIX-REPO-005.md`.

### 2.6 Deliberate failure-path evidence

Permanent, in the unit tests (temporary workspaces, nothing committed):

| Violation                                                                                                     | Code                                   |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| domain imports another domain's `infrastructure/repositories`; app imports a domain's `src/` or `dist/`; type-only import of a domain layer; relative path into another domain; domain without an exports map | `ARCH_DOMAIN_INTERNAL_IMPORT`          |
| two domains importing each other's public entry points; a three-domain cycle; a package.json dependency closing a cycle; a chain is not a cycle | `ARCH_DOMAIN_CYCLE`                    |
| third-party module, scoped or not, in domain `src/`; permitted when allowlisted; tooling files outside `src/` and non-domain packages are not concerned; the committed allowlist is empty | `ARCH_DOMAIN_EXTERNAL_IMPORT`          |
| platform package importing a domain entry point; shared package importing a domain events entry point or reaching in by path | `ARCH_FOUNDATION_DOMAIN_IMPORT`        |
| web client importing `platform/database` by name or by path; another platform package is not concerned; the backend deployable may import it | `ARCH_CLIENT_DATABASE_IMPORT`          |
| relative import into another package; relative import out of every package                                     | `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE` |
| fixture workspace rejected by the real validator; fake validators that crash, print no JSON, answer without shape or without findings; findings mapped with code, message and path | `ARCH_WORKSPACE_INVALID`, `ARCH_SCAN_FAILED` |
| no domain package; no source file; unreadable manifest; syntax error; non-literal `import()`/`require()`; unknown `@fixora/*` name | `ARCH_SCAN_FAILED`                     |

Live probe (D11), supplementary, run and fully removed:

- Run A: six probe files in the repository (a Commerce command importing a Service Execution
  repository and a third-party module; Commerce and Service Execution importing each other's public
  entry points; `apps/api` importing a Commerce `src/` path; `packages/shared-types` importing
  Commerce; `apps/homeowner` importing `packages/shared-types/src` by relative path). Root
  `pnpm test:architecture` exited 1 with 5 of 9 suite tests failing: `ARCH_DOMAIN_INTERNAL_IMPORT`
  (two violations), `ARCH_DOMAIN_CYCLE`, `ARCH_DOMAIN_EXTERNAL_IMPORT`, `ARCH_FOUNDATION_DOMAIN_IMPORT`,
  `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`, each naming path, line and specifier.
- Run B: `domains/commerce/package.json` given a dependency on `@fixora/domain-service-execution`.
  The suite, run in its package, exited 1 with
  `ARCH_WORKSPACE_INVALID [domains/commerce/package.json]: REPO_DOMAIN_DEPENDENCY: ...`. Through the
  root command the same change fails earlier with exit 2: Turborepo schedules a build of the newly
  declared dependency for the `^build` edge and that build cannot resolve the phantom import. Either
  way the change is rejected.
- After removal: `git status --porcelain` lists only the intended changes and no source file
  containing `probe` exists under `apps/`, `domains/` or `packages/`.

### 2.7 Deviations from the approved plan

- `.jsx` is scanned in addition to the seven extensions listed in Phase 1.
- `import('x')` in a type position is recognised as a seventh form; a specifier that is not a
  string literal fails closed instead of being skipped (guardrail 3).
- D7 is implemented as `ARCH_FOUNDATION_DOMAIN_IMPORT` exactly as worded in the review.
- `scripts/validate-workspace.packages.test.mjs` was extended by the new package, the same
  supporting change FIX-REPO-004 made for the domains; it was not in the Phase 1 file list.
- `domainExternalImportRule` accepts an optional allowlist argument so the allowlist behaviour is
  testable; the committed list is the module constant and is empty.
- The package's unit tests run under `pnpm test`, because the validator requires a `test` script
  wherever test files exist; the repository suite runs only under `pnpm test:architecture`.
- A relative path into another domain is reported by two rules (`ARCH_DOMAIN_INTERNAL_IMPORT` and
  `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`), as the Phase 1 table implied; both are correct.

### 2.8 Unresolved findings and follow-ups

- **Inter-domain wiring (D4).** Not decided. The suite permits an import of another domain's
  public entry points and rejects cycles; the validator's package-level ban stays. The cyclic
  synchronous dependencies in the Service Execution, Marketplace Fulfillment, Commerce, Customer &
  Identity and Trust & Risk specifications remain as recorded by FIX-REPO-004. Inter-domain wiring remains an unresolved architecture decision outside FIX-REPO-005. No ADR was created by this requirement. If resolving the wiring model meets the Architecture Constitution's ADR criteria, it must be handled through that process by the owning work.
- **Specification ambiguity (D5).** Workspace Specification section 6 lists `domain -> platform
  abstractions` but not `domain -> packages`; the suite allows `packages/*` entry points from
  domains, following the FIX-REPO-003 package documentation. Owner: specification governance.
- **Not enforced here, with owners.** Cross-domain table access: FIX-DATA-003, once repositories
  exist. Provider SDKs in applications and controllers: FIX-PLAT-008 (adapter conventions) and
  FIX-API-001; no provider is selected (Constitution section 33), and the allowlist mechanism is
  ready. Browser-bundle secrets: FIX-SEC-001. Unregistered event schemas: FIX-EVT-001. CI wiring:
  FIX-DEP-006, whose gate command is `pnpm test:architecture`.
- **Turborepo scheduling.** `test:architecture` depends on `^build`; Turborepo also schedules the
  `build` of dependencies of packages that do not define the task (observed in probe run B). Harmless
  today; FIX-DEP-006 should expect it.
- **Catalog metadata.** The Master Requirements Catalog lists owner `platform` and no dependencies
  for this requirement; the requirement file says `repository` and FIX-REPO-004. Catalog untouched.
- **`SERVICE_REQUEST_CANCELLED`** and the validator's transitional `EVENT_REGISTRY_PATH` are
  unchanged from FIX-REPO-004.

### 2.9 Security, privacy and observability

No secrets, tokens, credentials or environment variables. The suite reads source text and
manifests, spawns only the repository's own validator with the running Node binary, uses no
network, and writes only to temporary directories outside the repository during unit tests.
Violations carry stable codes, paths, lines and specifiers; the validator's findings are echoed
with their own codes. The package exports nothing and is never a runtime dependency.

### 2.10 Git status

Implemented on branch `req/FIX-REPO-005-architecture-dependency-tests`; nothing committed or
pushed, per instruction. Modified: `README.md`, `domains/README.md`, `pnpm-lock.yaml`,
`scripts/validate-workspace.packages.test.mjs`, `tests/README.md`, `turbo.json`,
`docs/requirements/wave-0/FIX-REPO-005.md`. Untracked: `tests/architecture/`, this record.
Lifecycle: implementation and verification happened on the branch on 2026-09-28; the requirement
record was transitioned to DONE and its boxes ticked after the human review of the completion
report on 2026-09-28 and before the implementation commit (D10).

Progress report: not updated on this branch (D10); reconciled after merge.
`node scripts/progress-metrics.mjs --check` on this branch reports `PROGRESS_REPORT_STALE` (the
report on `main` cites `aeb8611` by the recorded reconciliation rule while `main` is `ab83bd4`),
`PROGRESS_STATUS_MISMATCH` and `PROGRESS_NEXT_MISMATCH` (this branch's requirement record reads
IN_PROGRESS while the report is untouched). All three are expected under D10 and clear in the
post-merge reconciliation.

### 2.11 Recommended next step

The record and the completion report were reviewed and approved on 2026-09-28 and the DONE
transition is applied. Remaining: commit as `FIX-REPO-005 implement architecture dependency tests`,
open the pull request, merge, and run the post-merge reconciliation of Operating Manual section 24
before FIX-PLAT-001.
