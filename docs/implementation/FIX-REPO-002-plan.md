# FIX-REPO-002 - Implementation Record

**Requirement:** FIX-REPO-002 - Create eight deployable app workspaces
**Wave / Sequence:** 0 - Platform Foundation / 03 of 41
**Branch:** `req/FIX-REPO-002-create-app-workspaces` (created from `main` commit `c4c74b7`)
**Plan approved:** 2026-09-27
**Status:** DONE. Implemented and verified 2026-09-27; review approved and closure pass completed 2026-09-28 (see section 3). Not yet committed or merged; the co-founder report shows IMPLEMENTED / AWAITING MERGE until the implementation commit is reachable from `main`.

This record does not override architecture authority. The Master Requirements Catalog is an
authoritative baseline and is not modified by this requirement; completion evidence lives here and
in `docs/requirements/wave-0/FIX-REPO-002.md`.

## 1. Approved Plan

### 1.1 Understanding

Create the five client and three backend application workspaces under `apps/` as buildable
skeletons that consume the shared packages of FIX-REPO-003, so every later requirement has a real
build target. No product feature, server, database, queue, deployment or business decision is
introduced. The 13 domains remain logical modules of the future modular monolith inside `apps/api`.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution; Claude Build System Reference; Claude Engineering
Operating Manual; Repository & Workspace Specification; Initial Deployment Specification (sections
2 to 7, 5A, 24 to 35, 45 to 49, 68 to 74 and the 2026-09-27 amendment); Day-4 Target Architecture
(sections 8, 47, 48, 55 to 58 and the amendment); Client & Experience Architecture Standard
(sections 2 to 14, 24, 29 to 36); the five application specifications (application decision and
Claude guidance sections); Railway + Cloudflare Deployment Manifest (Markdown and YAML); the two
machine-readable source-of-truth files; the requirement, its prompt, the Wave 0 execution sequence
and manifest, the catalog entry; the FIX-REPO-001 and FIX-REPO-003 records; the objectives and
acceptance criteria of FIX-REPO-004, FIX-REPO-005, FIX-PLAT-001, FIX-PLAT-003, FIX-API-001,
FIX-API-002, FIX-OBS-001, FIX-SEC-001, FIX-DATA-005, FIX-DEP-001 and FIX-DEP-006 to draw the
boundary. No ADRs exist. FIX-REPO-001 and FIX-REPO-003 are merged and frozen.

### 1.3 Approved decisions (review of 2026-09-27)

| #   | Decision                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Directories `apps/homeowner`, `apps/technician`, `apps/operations`, `apps/contractor`, `apps/management`, `apps/api`, `apps/worker`, `apps/ai-worker` (amended authoritative names; not `homeowner-pwa`)           |
| D2  | Packages `@fixora/homeowner-web`, `@fixora/technician-web`, `@fixora/operations-web`, `@fixora/contractor-web`, `@fixora/management-web`, `@fixora/api`, `@fixora/worker`, `@fixora/ai-worker`                    |
| D3  | Catalog pins in 1.4, accepted only if they satisfy the existing Node, pnpm, TypeScript, ESLint and repository constraints; no silent downgrade or substitution. Verified by install, build, typecheck, lint          |
| D4  | New `@fixora/tsconfig/next.json` extending `base.json`; backend deployables reuse `node.json`                                                                                                                  |
| D5  | New `next` preset exported from `@fixora/eslint-config/next`; no jsx-a11y                                                                                                                                       |
| D6  | Clients are minimal buildable skeletons with static identifying content only                                                                                                                                   |
| D7  | Backend deployables are process skeletons with no fake server, consumer or hollow `start`/`dev`                                                                                                                 |
| D8  | Applications declare `"exports": {}`; automated validation rejects importable applications and any dependency on an application                                                                                 |
| D9  | Only dependencies the skeleton actually imports are declared                                                                                                                                                   |
| D10 | Deterministic `next dev` ports 3001 to 3005 in application order                                                                                                                                              |
| D11 | Validator rules for the canonical eight, identity, kind/preset, closed exports, dependency direction and environment template. Deployment-manifest cross-check only with existing tooling; otherwise a follow-up |
| D12 | Header-only per-application `.env.example`; no variable names                                                                                                                                                  |
| D13 | No application tests created merely for counts; validator and preset failure-path tests are the coverage                                                                                                        |
| D14 | Modified: record the known stale-SHA governance defect; do not modify `progress-metrics.mjs` or reporting governance; the branch copy of the report may show IN PROGRESS                                          |

Issues confirmed by the review: I1 amended names govern; I2 stale-SHA is a known governance
follow-up, not solved here; I3 resolved by D8; I4 worker bootstrap gap recorded, no owner invented;
I5/I6 validate real Next.js behaviour and stop before weakening compiler guarantees; I7 telemetry
handling is a deployment/CI follow-up; I8 NestJS, Prisma, Tailwind and shadcn are not adopted; I9
catalog metadata discrepancy recorded, catalog untouched; I11 repository pnpm/Node path only.

### 1.4 Catalog pins added (`pnpm-workspace.yaml`)

| Dependency                | Pin    | Role                                                       | Published  |
| ------------------------- | ------ | ---------------------------------------------------------- | ---------- |
| next                      | 16.3.6 | client framework for the five web clients (Turbopack)      | 2026-09-22 |
| react, react-dom          | 19.3.0 | UI runtime required by Next.js 16                          | 2026-09-09 |
| @types/react              | 19.3.0 | React types; also devDependency of the two preset packages | 2026-09-09 |
| @types/react-dom          | 19.3.0 | React DOM types                                            | 2026-09-09 |
| @next/eslint-plugin-next  | 16.3.6 | Next.js lint rules behind the `next` preset                | 2026-09-22 |
| eslint-plugin-react-hooks | 7.1.1  | React hooks rules (declares ESLint 10 support)             | 2026-04-17 |

All resolved under `catalogMode: strict`, the pinned pnpm 12.6.0 and Node 24.21.0, TypeScript 6.0.3
and ESLint 10.11.0 with no downgrade or substitution. The compatibility guardrail of D3 held.

### 1.5 Architecture gate

| Gate item               | Answer                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| Files/packages          | eight `apps/*` workspaces, two shared presets, catalog pins, validator rules, docs                          |
| Owner/boundary          | repository; no domain, aggregate or business entity. The 13 domains stay logical modules of `apps/api`     |
| Data/migrations         | none                                                                                                       |
| HTTP/OpenAPI            | none; no server, route or health endpoint (FIX-API-001, FIX-OBS-001)                                       |
| Events/jobs             | none                                                                                                       |
| Auth/authz/policy       | none; no privileged surface                                                                                |
| Idempotency/concurrency | frozen-lockfile install idempotent; builds, validator and type generation deterministic and re-runnable    |
| Audit/observability     | validator stable codes and JSON; catalog and lockfile record every version; no runtime telemetry yet       |
| Failure behaviour       | strict compiler and lint fail closed; validator exits non-zero; skeletons have no hollow start/dev scripts  |
| Tests                   | 15 new validator tests, 3 tsconfig preset tests, 2 ESLint preset tests, live failure demonstrations          |
| Environment/deployment  | header-only `.env.example` per app; no variable names, no secrets, no Railway or Cloudflare configuration   |
| ADR/open decisions      | none required; Next.js is the specification's baseline for clients; judgment calls in 1.3 and 2.7          |

## 2. Completion Record (2026-09-27)

Verification ran on macOS with system Node v26.4.0 and global pnpm 9.15.9; pnpm switched itself to
12.6.0 and executed every script with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                                                              | Purpose                                                                                            |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `apps/{homeowner,technician,operations,contractor,management}/` (`package.json`, `tsconfig.json`, `eslint.config.js`, `next.config.ts`, `src/app/layout.tsx`, `src/app/page.tsx`, `.env.example`, `README.md`) | five Next.js client skeletons: one root layout, one static placeholder page, `reactStrictMode`, `poweredByHeader: false` |
| `apps/{api,worker,ai-worker}/` (`package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `src/main.ts`, `.env.example`, `README.md`) | three backend process skeletons compiled with `tsc`; entry point exports nothing; no `start`/`dev`  |
| `packages/tsconfig/next.json`, `test/fixtures/next-clean/`, `test/fixtures/next-strict-violation/`               | Next.js client preset and its pass/fail compile fixtures                                           |
| `packages/eslint-config/next.js`, `test/fixtures/next-clean/`, `test/fixtures/next-violation/`                    | `next` lint preset (`./next` entry) and its pass/fail fixtures                                     |
| `scripts/validate-workspace.apps.test.mjs`                                                                        | 15 tests: approved set, positive runs, one deliberate violation per rule, CLI exit code             |
| `docs/implementation/FIX-REPO-002-plan.md`                                                                        | this record                                                                                        |

### 2.2 Files modified

| Path                                                             | Change                                                                                                                              |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml`                          | catalog pins of 1.4; lockfile regenerated: 20 importers, +77 packages; one peer suffix changed on `@vitest/mocker` (`@types/node` now visible) |
| `.gitignore`                                                     | `next-env.d.ts` (generated by `next build` and `next typegen` at the app root)                                                       |
| `packages/tsconfig/package.json`, `README.md`, `test/presets.test.js` | export `./next.json`; `@types/react` devDependency for TSX fixtures; three new tests; documentation                                |
| `packages/eslint-config/index.js`, `package.json`, `README.md`, `test/config.test.js` | `**/.next/**` in the shared ignores; preset list comment; `./next` export; plugin dependencies; `@types/react` devDependency; two new tests |
| `scripts/validate-workspace.mjs`                                 | `APPROVED_DEPLOYABLES`, `DEPLOYABLE_TSCONFIG_PRESET`, seven `REPO_APP_*` rules (23 rules total)                                     |
| `scripts/test-support/workspace-fixture.mjs`                     | fixture now contains the eight deployables (`deployablePackage`, `DEPLOYABLE_PATHS`)                                                |
| `scripts/validate-workspace.test.mjs`, `scripts/validate-workspace.packages.test.mjs` | canonical workspace list grows from 11 to 19; two assertions widened to the larger fixture; no rule weakened               |
| `scripts/progress-metrics.test.mjs`                              | one snapshot assertion (`next === 'FIX-REPO-002'`) made state-independent; see 2.7                                                  |
| `README.md`, `apps/README.md`, `packages/README.md`, `scripts/README.md` | applications table and ports, command status, application contract, validator codes                                        |
| `docs/requirements/wave-0/FIX-REPO-002.md`                       | status IN_PROGRESS, acceptance evidence, implementation record                                                                       |
| `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`                | branch-scoped update: FIX-REPO-002 IN PROGRESS, next FIX-REPO-004, gaps recorded; see 2.10                                          |

Not modified: `docs/06-build/master-requirements-catalog.yaml`, the deployment manifest, `turbo.json`,
root `.env.example`, `scripts/progress-metrics.mjs`, `CLAUDE.md`, every architecture and governance
document.

### 2.3 Workspace dependency graph

```text
clients (5)      dependencies:    next, react, react-dom                                   (catalog:)
                 devDependencies: @fixora/tsconfig, @fixora/eslint-config                  (workspace:*)
                                  typescript, eslint, @types/react, @types/react-dom       (catalog:)
backend (3)      dependencies:    none
                 devDependencies: @fixora/tsconfig, @fixora/eslint-config, typescript, eslint, @types/node
@fixora/eslint-config  + dependencies @next/eslint-plugin-next, eslint-plugin-react-hooks; + devDependency @types/react
@fixora/tsconfig       + devDependency @types/react (fixtures only)

Direction: apps -> packages only. No workspace depends on an app (validator REPO_APP_AS_DEPENDENCY).
No app depends on another app. The FIX-REPO-003 graph among packages is unchanged and acyclic.
```

### 2.4 Commands executed and results

| Command                                                           | Result                                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                                    | exit 0; 20 workspace projects; lockfile regenerated                                                                                         |
| `pnpm install --frozen-lockfile` (twice)                          | exit 0 both; "Lockfile is up to date"; sha256 prefix `71bf46de27c849d4` identical                                                           |
| `pnpm build`                                                      | exit 0; **17 tasks** (9 packages with `tsc`, 3 backend deployables with `tsc`, 5 clients with `next build`)                                 |
| `pnpm typecheck`                                                  | exit 0; **18 tasks** (17 typecheck plus one upstream build); clients run `next typegen` first                                               |
| `pnpm lint`                                                       | exit 0; validator OK (23 rules, 19 workspace packages); root ESLint clean; **19 package lint tasks** (20 tasks with one upstream build)      |
| `pnpm format:check`                                               | exit 0                                                                                                                                      |
| `pnpm test`                                                       | exit 0; **66 tooling tests** (25 FIX-REPO-001, 15 FIX-REPO-003, 15 FIX-REPO-002, 11 progress-metrics); **28 package tests** (tsconfig 8, eslint-config 5, test-utils 8, shared-types 7) |
| `git diff --check`                                                | exit 0                                                                                                                                      |
| `turbo run build --filter=<app>` for each of the eight             | exit 0 each; "1 successful, 1 total" (AC-01)                                                                                                |
| build hygiene                                                     | sha256 over all `apps/*/{package.json,tsconfig.json,next.config.ts}` identical before and after `pnpm build`; only ignored output written     |
| `pnpm test:architecture`                                          | 0 tasks executed / not yet applicable                                                                                                       |
| `pnpm test:integration`, `test:contract`, `test:e2e`               | the one task reported is an upstream `^build`, not a test. Not yet applicable                                                              |
| `pnpm db:migrate`, `db:validate`, `contracts:validate`, `events:validate` | not defined; exit 1 (FIX-DATA-002, FIX-API-002, FIX-EVT-001)                                                                        |
| smoke: `next start` on the built homeowner client, `GET /`        | HTTP 200; body contains `<h1>Fixora homeowner-web</h1>`; no `x-powered-by` header; server stopped                                            |
| `node scripts/progress-metrics.mjs --check`                       | OK on this branch (IN PROGRESS 1, next FIX-REPO-004). On `main` the pre-existing `PROGRESS_REPORT_STALE` remains; see 2.10                   |

### 2.5 Acceptance criteria evidence

- **AC-01 all eight deployables build independently.** Eight filtered Turborepo builds each exit 0
  (2.4); `pnpm build` runs all 17 build tasks. Clients build with Next.js 16.3.6 under the strict
  preset without any relaxation; their generated route types typecheck.
- **AC-02 Constitution satisfied.** No service beyond the eight of section 27, no database, queue,
  domain, event, API, vendor SDK or secret. Clients hold no state, cache, auth or fetch; business
  authority stays server-side (sections 16 and 17). The 13 domains remain logical modules (section
  4). A ninth deployable is rejected automatically (section 31).
- **AC-03 deliberate violation caught.** Section 2.6.
- **AC-04 applicable root checks green.** build, typecheck, lint, format:check, test and
  `git diff --check` all exit 0 with real tasks. CI itself is FIX-DEP-006.
- **AC-05 config, manifests and docs updated, no secret.** Catalog, lockfile, ignore file, READMEs
  and eight header-only `.env.example` templates; no variable name, value or credential anywhere in
  the change set; the deployment manifest and catalog are untouched.
- **AC-06 completion report.** This section and the requirement file.

### 2.6 Deliberate failure-path evidence

| Violation                                                                 | Caught by                                                    | Result                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------- |
| ninth application directory `apps/scheduler`                              | validator `REPO_APP_UNAPPROVED` ("requires an ADR")          | test + live CLI run, exit 1  |
| approved deployable deleted                                               | validator `REPO_APP_MISSING`                                 | test + live run, exit 1      |
| `apps/homeowner` renamed to the pre-amendment `@fixora/homeowner-pwa`     | validator `REPO_APP_NAME`                                    | test + live run, exit 1      |
| deployable exposing an entry point, or with no `exports` at all           | validator `REPO_APP_EXPORTS_OPEN` (+ `REPO_PACKAGE_EXPORTS_MISSING`) | tests + live run, exit 1 |
| shared package or deployable depending on a deployable                    | validator `REPO_APP_AS_DEPENDENCY`                           | tests + live run, exit 1     |
| backend deployable extending `next.json`; client extending `node.json`; no tsconfig | validator `REPO_APP_TSCONFIG_PRESET`                | tests + live run, exit 1     |
| deployable without `.env.example`                                         | validator `REPO_APP_ENV_TEMPLATE_MISSING`                    | test + live run, exit 1      |
| React component with a type-only import written without `import type`, an unchecked index and an `undefined` optional | `@fixora/tsconfig/next.json`: TS1484, TS2322, TS2375 | test + live `tsc`, exit 2 |
| hook called conditionally; raw `<img>`                                    | `@fixora/eslint-config/next`: `react-hooks/rules-of-hooks` (error), `@next/next/no-img-element` (warning) | test + live `eslint` |

Control: an unmodified fixture passes with 23 rules; the repository passes with 19 workspace packages.

### 2.7 Deviations from the approved plan

1. **Client `typecheck` runs `next typegen` first.** The plan left this conditional. `tsc` passes
   with or without generated types, so the generation step (about one second) was adopted to make
   route-type validation deterministic regardless of build state.
2. **Deployment-manifest cross-check not implemented (D11 guardrail).** The existing YAML reader
   handles only `pnpm-workspace.yaml`; validating the manifest's `services` list would need a new
   parser. The canonical mapping is explicit in `APPROVED_DEPLOYABLES` (with Railway service names
   for messages and documentation) and cross-validation is recorded as a follow-up in 2.8.
3. **`scripts/progress-metrics.test.mjs` touched.** Its real-repository test asserted
   `next === 'FIX-REPO-002'`, a snapshot that fails the moment any requirement becomes IN_PROGRESS,
   which section 24 requires at implementation start. The assertion now restates the rule (first
   NOT STARTED sequence row whose dependencies are DONE). `progress-metrics.mjs` and the reporting
   governance are unchanged (D14). Flagged for the reviewer; trivially revertible.
4. **`.gitignore` gained `next-env.d.ts`.** Planned as conditional; Next.js 16.3.6 writes it at the
   app root on `next build` and `next typegen`. The committed `tsconfig.json` files were not
   rewritten (checksums identical before and after build).
5. **`**/.next/**` added to the shared ESLint ignores** in `index.js` rather than only in the `next`
   preset, matching `.gitignore` and `.prettierignore`, which already treat `.next/` as output.
6. **FIX-REPO-001 and FIX-REPO-003 validator tests widened, not weakened.** The shared fixture now
   contains the eight deployables, so the two assertions listing fixture packages and the canonical
   repository list were updated (11 to 19 workspaces). Every original rule and negative test is
   unchanged.
7. **Fixture hygiene.** The `next.json` fixtures set `incremental: false` so `tsc` writes no
   `tsbuildinfo` into fixture directories; `@types/react` was added as a devDependency of the two
   preset packages so TSX fixtures typecheck and lint with type information.
8. **Client `tsconfig.json` includes `next.config.ts`** so the configuration file is typechecked and
   linted with type information.
9. **Progress report "as of" SHA refreshed to `c4c74b7`.** The branch copy must name the commit it
   was created from, and `758c5e8` was no longer that commit. This is the existing per-branch
   convention, not a change to SHA semantics; the pre-existing stale condition on `main` is
   recorded, not repaired (2.10).

### 2.8 Unresolved issues, gaps and follow-ups

- **Worker and AI-worker bootstrap ownership (I4).** No Wave 0 requirement explicitly owns the
  process bootstrap (start script, queue consumer loop, graceful shutdown) of `fixora-worker` or
  `fixora-ai-worker`; FIX-EVT-003, FIX-DATA-005 and FIX-OBS-001 each add a piece, and nothing in
  Wave 0 gives the AI worker work. Both skeletons have no `start` script until an owner is assigned
  through the requirements process. No owner invented.
- **Progress checker exact-SHA rule (I2).** `--check` fails on `main` with `PROGRESS_REPORT_STALE`
  because pull request #4's merge advanced `main` to `c4c74b7` while the merged report cites
  `758c5e8`; every reconciliation merge recreates this. Governance follow-up (Operating Manual
  section 24); not a FIX-REPO-002 failure and not solved here.
- **Snapshot assertions in governance tests.** The remaining real-repository test "FIX-REPO-001
  and FIX-REPO-003 are merged DONE; FIX-REPO-002 is not DONE" will need updating in the post-merge
  reconciliation once FIX-REPO-002 merges. Same class of brittleness as deviation 3.
- **Deployment-manifest cross-validation.** Validate `APPROVED_DEPLOYABLES` against
  `docs/06-build/railway-cloudflare-deployment-manifest.yaml` (`source`, `type`) once a manifest
  reader exists; owner: the deployment requirements (FIX-DEP-001) or repository governance.
- **Next.js telemetry (I7).** `next build` reports anonymous usage to Vercel unless
  `NEXT_TELEMETRY_DISABLED=1`; CI configuration belongs to FIX-DEP-006.
- **Railway start configuration for clients.** `next start` honours `PORT`; output mode
  (`standalone` with `outputFileTracingRoot` in a monorepo) and build/start commands per service are
  FIX-DEP-001 decisions.
- **Turborepo strict environment mode.** Next.js builds currently need no environment variables;
  when FIX-PLAT-001 introduces public build-time variables, `turbo.json` must declare them.
- **Lint warning severity for clients.** Next.js core-web-vitals rules report warnings, which
  `eslint .` does not fail on. Whether clients adopt `--max-warnings 0` is for the first client
  feature requirement.
- **Catalog metadata (I9).** The Master Requirements Catalog lists `deps: '-'` for FIX-REPO-002
  while the requirement file and sequence name FIX-REPO-001 and FIX-REPO-003. Catalog untouched.
- Carried over: bump the Node pins to the 26.x LTS line after 2026-10-28; TypeScript 7 once
  typescript-eslint supports it; requirements adding `db:*`, `contracts:validate` and
  `events:validate` add them to `REQUIRED_ROOT_SCRIPTS`.

### 2.9 Security, privacy and observability

No secrets, tokens, credentials or environment variable names exist in the change set; the eight
`.env.example` files are comments only. Browser bundles contain a static page and nothing else:
no configuration, no fetch, no storage. `poweredByHeader: false` removes the framework banner from
client responses (verified in the smoke test). No vendor SDK is imported anywhere; Next.js and
React are client delivery frameworks, not business-capability vendors. No runtime telemetry exists
yet (FIX-PLAT-002, FIX-OBS-002); the validator reports stable codes, paths and JSON, and the catalog
and lockfile record every version once. `next build` telemetry to Vercel is noted in 2.8.

### 2.10 Progress report

Updated on this branch per Operating Manual section 24 (branch rule): FIX-REPO-002 was shown as IN
PROGRESS during implementation and, after the review of 2026-09-28, as IMPLEMENTED / AWAITING MERGE
in the snapshot, recent-requirements table, Wave 0 detail, current-development section and metrics
(the executive dashboard shows IN PROGRESS, its only vocabulary for unmerged work); Next is
FIX-REPO-004; DONE stays 2 / 41 and 2 / 208; Last Completed stays FIX-REPO-003;
no change-log row (starting a requirement is not a milestone); Appendix C records the catalog
metadata gap, the worker bootstrap gap and the exact-SHA checker condition. The header and claims
block cite `c4c74b7`, the `main` commit this branch was created from.
`node scripts/progress-metrics.mjs --check` exits 0 on this branch. The failure on `main`
(`PROGRESS_REPORT_STALE`, report cites `758c5e8`, `main` is `c4c74b7`) is pre-existing and
independent of this requirement.

### 2.11 Git status

Branch `req/FIX-REPO-002-create-app-workspaces`. Nothing committed or pushed, per instruction.
Modified: `.gitignore`, `README.md`, `apps/README.md`, `packages/README.md`, `scripts/README.md`,
`pnpm-lock.yaml`, `pnpm-workspace.yaml`, `packages/eslint-config/{index.js,package.json,README.md,test/config.test.js}`,
`packages/tsconfig/{package.json,README.md,test/presets.test.js}`, `scripts/validate-workspace.mjs`,
`scripts/validate-workspace.test.mjs`, `scripts/validate-workspace.packages.test.mjs`,
`scripts/test-support/workspace-fixture.mjs`, `scripts/progress-metrics.test.mjs`,
`docs/requirements/wave-0/FIX-REPO-002.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`.
Untracked: the eight `apps/*` directories, `packages/tsconfig/next.json` and its two fixtures,
`packages/eslint-config/next.js` and its two fixtures, `scripts/validate-workspace.apps.test.mjs`,
this record.

### 2.12 Recommended next step

Commit the change set as `FIX-REPO-002 create eight deployable application workspaces`, open the
pull request, and after merge run the post-merge freshness step of Operating Manual section 24
before FIX-REPO-004 begins.

## 3. Closure Review (2026-09-28)

### 3.1 Governance test change verified (deviation 3)

The real-repository test in `scripts/progress-metrics.test.mjs` named "next requirement follows
the execution sequence and dependency completion" previously asserted one literal:
`metrics.next === 'FIX-REPO-002'`. That tested the state of the repository at the moment the test
was written, not the rule: it passed whenever the answer happened to be FIX-REPO-002, even had the
selection logic been broken, and it failed the moment any requirement legitimately became
IN_PROGRESS, which section 24 requires at implementation start.

The replacement derives the expectation from the rule itself for whatever state the repository is
in: it parses the Wave 0 execution sequence from the working tree, filters to rows whose lifecycle is
NOT STARTED and whose dependencies are all merged DONE, asserts that at least one such row exists
(so the check is never vacuous), asserts that `metrics.next` is the first of them, and asserts that
`next` is neither DONE nor IN PROGRESS. It is at least as strong as the old assertion in the only
respect the old one had (in the pre-FIX-REPO-002 state it still yields FIX-REPO-002) and stronger
as an invariant: it catches a selection regression that ignores dependency completion, skips
sequence order, or returns a started requirement, in every repository state. Its one shared
element with the implementation, the sequence parser and lifecycle classification, is covered by
the dedicated unit tests in the same file. Coverage was not removed; the change is retained.

### 3.2 Lifecycle transition and the checker

Setting the requirement file to DONE on this branch while `main` still reads READY and no
implementation commit exists classifies FIX-REPO-002 as IMPLEMENTED / AWAITING MERGE:
`node scripts/progress-metrics.mjs` reports "awaiting merge (branch-local): FIX-REPO-002",
"in progress: none", "next: FIX-REPO-004", DONE 2, and `--check` exits 0 against the branch copy of
the report. No circular dependency arises before the commit. Two pre-existing conditions will
surface only after merge and belong to the post-merge reconciliation step, not to this
requirement: the exact-SHA rule (I2), and the real-repository test "FIX-REPO-001 and FIX-REPO-003 are
merged DONE; FIX-REPO-002 is not DONE", whose literal expectation becomes false exactly when the
requirement merges and cannot be made true earlier without asserting a merge that has not happened.

### 3.3 Final validation (after the closure edits)

`pnpm install --frozen-lockfile` (lockfile up to date, sha256 prefix `71bf46de27c849d4`),
`pnpm build` (17 tasks), `pnpm typecheck` (18 tasks), `pnpm lint` (validator 23 rules, 19
workspaces; 19 package lint tasks), `pnpm format:check`, `pnpm test` (66 tooling tests, 28 package
tests), `git diff --check`: all exit 0. Negative validation re-run: the seven validator fixture
demonstrations each exit 1 with their stable code and the control passes; the `next.json` fixtures
compile clean and fail with TS1484, TS2322, TS2375; the `next` lint fixtures pass clean and report
`react-hooks/rules-of-hooks` (error) and `@next/next/no-img-element` (warning).

### 3.4 Security and hygiene

`apps/` contains exactly the eight approved directories plus its README; no other `apps/`
directory exists outside `node_modules` and the temporary misplacement under
`packages/eslint-config/apps` during implementation left nothing behind. No `.next/`,
`next-env.d.ts`, `dist/`, `tsbuildinfo` or `node_modules` path is tracked or visible to git; each
is confirmed ignored. The nine `.env.example` files contain no assignment. No secret-like value
appears in any created or modified file, and no `.env`, `.env.local` or `.env.production` exists
in the tree.

### 3.5 Unrelated-file review

Every file in the diff serves FIX-REPO-002 directly or is minimum supporting work it caused: the
governance test change (3.1), the widened FIX-REPO-001/003 validator tests (deviation 6), the
`.next` ignore in the shared lint preset (deviation 5), the `.gitignore` line, and the lockfile
peer-suffix churn produced by pnpm. No genuinely unrelated change was found.

### 3.6 Proposed commit subject

`FIX-REPO-002 create eight deployable application workspaces`
