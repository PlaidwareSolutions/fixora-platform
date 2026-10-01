# FIX-SEC-001 - Implementation Record

**Requirement:** FIX-SEC-001 - Secret management and browser-bundle guardrails
**Wave / Sequence:** 0 - Platform Foundation / 12 of 41
**Branch:** `req/FIX-SEC-001` (created from `main` commit `4352120`)
**Plan approved:** 2026-09-30, with amendments A to V recorded in section 1.3
**Status:** VERIFIED AND APPROVED; requirement record DONE, merge pending. Implemented and
verified on the branch on 2026-10-01 with the requirement status IN_PROGRESS. The Phase 4
completion report was reviewed and approved on 2026-10-01, with deviation D-1 explicitly approved;
the requirement record was then transitioned to DONE, with all six acceptance-criteria and all five
Definition-of-Done boxes ticked, after that review and before the ID-first implementation commit
(section 2.14). The commit, the pull request and the merge to `main` are pending, nothing is staged
or pushed, and the co-founder progress report is untouched; it marks the requirement DONE only
after merge.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Create the secret and environment conventions of the platform and the automated guardrails that
reject representative leakage: a secret committed to the repository, and server-only
configuration or code reaching a browser bundle. The conventions enforce rules the sources already
state (Architecture Constitution sections 14.6, 20.5, 20.7 and 30; Deployment Manifest sections 9
and 10; Initial Deployment Specification section 29; Repository & Workspace Specification sections
6 and 8; Client & Experience Architecture Standard sections 5 and 30). The guardrails are
repository tooling: a tracked-file scanner, three rules of the architecture suite and a post-build
inspection of browser output. No runtime package, dependency, migration, deployment, CI or
bootstrap change was in scope.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution; Claude Build System Reference; Claude Engineering
Operating Manual; Repository & Workspace Specification; Railway + Cloudflare Deployment Manifest;
Initial Deployment Specification sections 7, 29 to 36, 45, 46, 58, 67 and 68; Day-4 Target
Architecture section 34; Client & Experience Architecture Standard sections 5 and 28 to 30; Data
Architecture section 9; the requirement, its prompt (identical to the consolidated references),
the Wave 0 execution sequence and manifest, the catalog entry; the FIX-REPO-001 to FIX-REPO-005,
FIX-PLAT-001 to FIX-PLAT-003 and FIX-DATA-001 to FIX-DATA-003 implementation records; the
co-founder progress report and its Appendix C; the sources of `@fixora/platform-config`,
`@fixora/platform-errors`, `@fixora/platform-observability`, `@fixora/platform-database` and
`@fixora/architecture-tests`; the workspace validator and the progress-site output guard; the
pinned Next.js build (`lib/static-env.js`, `'use client'` analysis, `instrumentation-client`
support). No ADR exists. FIX-PLAT-001 is merged and its public contract is frozen.

### 1.3 Approved decisions and amendments (review of 2026-09-30)

| #    | Decision                                                                                                                                                                                                                                                                                                                                                                                           |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1  | Scope (amendment B): documented conventions, a tracked-file representative secret scanner, browser and server architecture guardrails, and a post-build browser-bundle inspection. No runtime security package, no `platform/security` directory, no new dependency, no migration, no deployment provisioning, no CI wiring, no Railway or Cloudflare configuration, no bootstrap change, no HTTP surface |
| S-2  | Scanner (amendments C and E): the git index is the tracked-file set; fail closed when git, the index or a file cannot be read; binary content skipped safely; a finding carries path, line, stable code and pattern name only; never a value, a line or file content; representative, not exhaustive; the supported claim is "no tracked material matches the governed secret-leakage patterns"                                   |
| S-3  | No bypass (amendment D): no content-based exemption for credential-shaped values (no `not-a-real` marker, no placeholder, no other textual fake marker). Every tracked fixture that matched a pattern is refactored so the complete credential is assembled at runtime; scanner tests generate offending files in temporary repositories; no allowlist exists                                                               |
| S-4  | Browser graph (amendments F and H): roots are `'use client'` modules, the `instrumentation-client` entry and every module under `pages/`; static imports and re-exports are followed; type-only imports are exempt; a `'use server'` directive does not stop the walk; only the exports shapes this repository uses are mapped (`./dist/<path>.js` to `src/<path>.ts`); anything unmappable is `ARCH_SCAN_FAILED` |
| S-5  | Server-only targets (amendment G): the root entry of `@fixora/platform-config` (its `public` subpath stays allowed), `@fixora/platform-database`, any workspace package whose `tsconfig.json` extends `@fixora/tsconfig/node.json`, and Node.js built-ins; never a package by its name                                                                                                                  |
| S-6  | Codes (amendment I): `ARCH_BROWSER_SERVER_IMPORT`, `ARCH_BROWSER_ENV_READ`, `ARCH_CLIENT_BUILD_TIME_ENV`; `ARCH_SCAN_FAILED` reused for fail-closed conditions; existing codes preserved; repository-wide scan stays at zero violations                                                                                                                                                              |
| S-7  | `NEXT_PUBLIC_` and `next.config` (amendment J): rejected in web-client source and in a statically recognisable `env` property; conservative; the eight app templates untouched                                                                                                                                                                                                                      |
| S-8  | Bundle check (amendments K and L): `pnpm bundles:check` is a separate post-build command, never part of `pnpm lint`; it rejects `NEXT_PUBLIC_` material, governed credential-pattern material and server-only key names; the key set is a closed baseline (`APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`, `DATABASE_URL`) plus the committed templates, with `NODE_ENV` excluded; missing output fails closed |
| S-9  | Root commands (amendment M): `secrets:scan` and `bundles:check` added; `secrets:scan` wired into the `lint` chain; both added to the validator's required root scripts per the FIX-DATA-002 precedent; `turbo.json` unchanged                                                                                                                                                                      |
| S-10 | Documentation (amendment N): the root README is the canonical written home; secondary READMEs change by one short referential entry; the root template header changes; unrelated documentation is not rewritten                                                                                                                                                                                      |
| S-11 | Findings (amendment O): inherited owners preserved verbatim; no owner assigned by inference; FIX-SEC-001 documents conventions only for the migration credential and database roles                                                                                                                                                                                                                 |
| S-12 | Lifecycle (amendment A): IN_PROGRESS at the start of Phase 2; boxes unchecked until Phase 4 approval; progress report untouched; the expected branch-local progress findings are the two inherited reconciliation-SHA stale findings plus the status and next mismatches caused by IN_PROGRESS                                                                                                        |
| S-13 | Live probe (amendment R): one real client, temporarily; removal proven with git                                                                                                                                                                                                                                                                                                                      |
| S-14 | No ADR (amendment T)                                                                                                                                                                                                                                                                                                                                                                               |

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | three root scripts and a shared pattern module under `scripts/`; five modules in `tests/architecture`; root `package.json`; the validator's root-script list; READMEs; the root template header; this record             |
| Owner/boundary          | security conventions over the whole repository; no domain, aggregate or business entity; no ownership change                                                                                                            |
| Data/migrations         | none                                                                                                                                                                                                                  |
| HTTP/OpenAPI            | none                                                                                                                                                                                                                  |
| Events/jobs             | none                                                                                                                                                                                                                  |
| Auth/authz/policy       | none; no threshold                                                                                                                                                                                                    |
| Idempotency/concurrency | pure functions of the index, the source tree and the build output; re-runnable; temporary fixtures outside the repository                                                                                             |
| Audit/observability     | stable `SECRET_*`, `ARCH_*` and `BUNDLE_*` codes with path, line, specifier, key or pattern name; never a matched value or file content                                                                                |
| Failure behaviour       | fail closed everywhere: exit 2 when git, the index, a file or the build output cannot be read; `ARCH_SCAN_FAILED` for anything the browser graph cannot follow                                                          |
| Tests                   | 35 tooling tests, 38 architecture unit and fixture tests, 3 suite tests, the fixture refactor proven by the unchanged platform and progress-site suites, two live probes                                                 |
| Environment/deployment  | no variable, secret, Railway, Cloudflare, `turbo.json` or CI change; FIX-DEP-006 wires `pnpm lint` and `pnpm bundles:check`                                                                                             |
| ADR/open decisions      | no ADR; findings in section 2.10                                                                                                                                                                                      |

## 2. Completion Record (2026-10-01)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                               | Purpose                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/secret-patterns.mjs`                                                      | the eight `SECRET_*` codes, the eleven governed content patterns, the template, file-name and binary rules shared by the scanner and the bundle check                                                               |
| `scripts/scan-secrets.mjs`                                                         | the tracked-file scanner behind `pnpm secrets:scan`: git index listing, name and content rules, value-free findings, `--root`, `--json`, exit 0/1/2                                                                 |
| `scripts/check-browser-bundles.mjs`                                                | the post-build inspection behind `pnpm bundles:check`: the five `BUNDLE_*` codes, the baseline key set, template-derived keys, `--client`, exit 0/1/2                                                               |
| `scripts/test-support/secret-samples.mjs`                                          | one runtime-assembled sample per content pattern, shared by the tooling tests                                                                                                                                      |
| `scripts/secret-patterns.test.mjs`, `scan-secrets.test.mjs`, `check-browser-bundles.test.mjs` | 35 tests: every pattern, self-match freedom, template rules, name rules, binary handling, temporary git repositories per code, fail-closed conditions, value-free output, baseline protection, missing output |
| `tests/architecture/src/lib/server-only.ts`                                        | the evidence-based server-only classification of a target                                                                                                                                                         |
| `tests/architecture/src/lib/browser-graph.ts`                                      | directive detection, path-based roots, relative and workspace resolution, the browser-bound walk with fail-closed failures                                                                                        |
| `tests/architecture/src/lib/rules/browser-server-import.ts`                        | `ARCH_BROWSER_SERVER_IMPORT`                                                                                                                                                                                      |
| `tests/architecture/src/lib/rules/browser-env.ts`                                  | `ARCH_BROWSER_ENV_READ` and `ARCH_CLIENT_BUILD_TIME_ENV`                                                                                                                                                          |
| `tests/architecture/src/lib/{server-only,browser-graph}.test.ts`, `rules/{browser-server-import,browser-env}.test.ts` | 38 unit and fixture tests (section 2.8)                                                                                                                                              |
| `docs/implementation/FIX-SEC-001-plan.md`                                          | this record                                                                                                                                                                                                       |

### 2.2 Files modified

| Path                                                                                                       | Change                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                                                                             | scripts `secrets:scan` and `bundles:check`; `lint` runs `secrets:scan` as its second step                                                                                                                                         |
| `scripts/validate-workspace.mjs`                                                                           | `REQUIRED_ROOT_SCRIPTS` gains the two commands (FIX-DATA-002 precedent); rule count unchanged at 34                                                                                                                              |
| `tests/architecture/src/lib/{constants,workspace,violation,index}.ts`, `rules/index.ts`, `test-support/fixture.ts` | the Node preset, config package and Next.js constants; `tsconfigPreset`, `nodeOnly` and `exportsTargets` on every discovered package; three codes; three rule registrations; the `configPackageFiles()` fixture helper |
| `tests/architecture/src/lib/{workspace,violation,resolve}.test.ts`                                         | preset and exports-target tests; the code list; the hand-built package helper                                                                                                                                                    |
| `scripts/progress-site/output-guard.test.mjs`, `build.test.mjs`                                            | credential-shaped samples assembled at runtime from parts; assertions unchanged; `output-guard.mjs` untouched                                                                                                                    |
| 14 platform test files (`platform/config` 3, `platform/database` 9, `platform/errors` 2)                   | each fake connection URL now interpolates a module constant for its password; the runtime values are identical, so every leak assertion still checks the same string; no runtime source changed                                   |
| `README.md`                                                                                                | the "Secrets and environment" section (canonical home), the architecture-tests paragraph, the root-command rows                                                                                                                  |
| `scripts/README.md`, `tests/README.md`, `tests/architecture/README.md`                                     | scanner and bundle-check sections with code tables; the three codes and the browser model with its limits                                                                                                                        |
| `apps/README.md`, eight `apps/*/README.md`, `platform/README.md`, `platform/config/README.md`, `platform/observability/README.md` | one short referential entry each                                                                                                                                                                                 |
| `.env.example`                                                                                             | header: the conventions are set by FIX-SEC-001 and checked by `pnpm secrets:scan`                                                                                                                                                 |
| `docs/requirements/wave-0/FIX-SEC-001.md`                                                                  | status IN_PROGRESS; implementation record; boxes unchecked                                                                                                                                                                       |

Not modified: every runtime source under `platform/*/src` (test files excepted, above),
`platform/database/migrations`, `scripts/progress-site/output-guard.mjs`, `packages/**`,
`domains/**`, every `apps/*` source and `next.config.ts`, the eight `apps/*/.env.example`,
`pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json`, `.gitignore`, the Master Requirements
Catalog, every architecture and governance document, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`.
No ADR file. No dependency added; the lockfile is byte-identical.

### 2.3 Scanner design

`pnpm secrets:scan` lists the git index (`git ls-files -z --cached`, so staged files count), reads
the working-tree content of every indexed path, skips binary content (a NUL byte within the first
8000 bytes) and applies, per line, the eleven governed content patterns and, for `.env.example`
files, the template rules. File names are judged on their own. Findings print as
`CODE [path:line] pattern name`; the JSON result has the same fields and nothing more.

| Code                             | Raised when                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECRET_ENV_FILE_TRACKED`        | a tracked `.env` or `.env.<suffix>` other than `.env.example`                                                                                   |
| `SECRET_KEY_FILE_TRACKED`        | a tracked `.pem`, `.key`, `.p12` or `.pfx`                                                                                                      |
| `SECRET_TEMPLATE_VALUE`          | a template line that is not blank, a comment, or an empty `KEY=` assignment                                                                     |
| `SECRET_TEMPLATE_BUILD_TIME_KEY` | a template names a `NEXT_PUBLIC_` key                                                                                                           |
| `SECRET_PRIVATE_KEY_BLOCK`       | a private-key block header                                                                                                                      |
| `SECRET_CREDENTIAL_URL`          | a `postgres`, `postgresql`, `redis`, `rediss`, `mysql`, `mongodb` or `amqp` URL whose user-info carries a user name and a password (RFC 3986 characters) |
| `SECRET_PROVIDER_TOKEN`          | AWS access key identifier, GitHub token, payment provider secret key, Slack token, Google API key, SendGrid API key, Anthropic API key, JSON web token, npm registry auth token |
| `SECRET_SCAN_FAILED`             | git unavailable, index unreadable, or an indexed file unreadable; exit 2                                                                        |

Scope and limits, stated in the README as well: representative, not exhaustive; no entropy or
generic assignment heuristic; git history not scanned; the content of an indexed path is read
from the working tree; a credential in a format outside the list is not found; a clean run means
that no tracked material matches the governed patterns and never that no secret exists. The user-info
character set follows RFC 3986, so a placeholder such as an angle-bracketed word is not a
credential URL by syntax; that is a pattern definition, not a content-based exemption, and the
only "fake" marker the scanner recognises is none.

### 2.4 Browser-boundary model and server-only targets

For every package that extends the Next.js preset, roots are the files whose directive prologue
contains `'use client'`, the `instrumentation-client` entry at the package root or under `src/`,
and every module under `pages/` or `src/pages/`. From each root the graph follows every static
import, re-export, `import =`, `import()` and `require()` with a literal specifier that is not
type-only, inside the client and into workspace packages through their exports maps. A `.js`
specifier stands for its TypeScript source; a bare specifier tries every source extension and an
index file; a stylesheet, JSON or other non-module import is skipped; a `'use server'` directive
on an intermediate module does not stop the walk; third-party modules are not entered.

Server-only targets, judged by evidence and never by name: the root entry of `platform/config`
(the `public` subpath allowed, and a path into the package judged as the package), `platform/database`,
any workspace package whose `tsconfig.json` extends `@fixora/tsconfig/node.json`
(`platform/observability`, `platform/database` and the three backend deployables today), and
Node.js built-ins.

Workspace export resolution maps only this repository's shapes: a string target, a subpath with a
string or a `default`/`import` conditions object, or top-level conditions for `"."`;
`./dist/<path>.js` becomes `src/<path>.ts` or `.tsx`. A package without an exports map, a subpath
without a readable target, a target that maps to no source file, or a relative module that does
not exist is `ARCH_SCAN_FAILED` at the importing line, reported by both browser rules.

### 2.5 Bundle check

`pnpm bundles:check` reads `apps/<client>/.next/static` for each approved web client (the
validator's deployable table, kind `web`), skips binary files, and rejects a server-only key name
as a whole word (`BUNDLE_SERVER_KEY`), the `NEXT_PUBLIC_` prefix (`BUNDLE_BUILD_TIME_KEY`) and any
governed content pattern (`BUNDLE_CREDENTIAL_MATERIAL`). The key set is the baseline `APP_ENV`,
`SERVICE_NAME`, `SERVICE_VERSION`, `DATABASE_URL` (the runtime section of FIX-PLAT-001 and the
database section of FIX-DATA-001) plus every key the root template and the client's template name,
minus `PUBLIC_*` keys and `NODE_ENV`. A client without output is `BUNDLE_OUTPUT_MISSING` and an
unreadable file `BUNDLE_SCAN_FAILED`, both exit 2. Only `.next/static` is read.

### 2.6 Root commands and documentation

`pnpm secrets:scan` and `pnpm bundles:check` exist; `pnpm lint` runs the scanner second;
`pnpm bundles:check` runs after `pnpm build` and is not part of `lint`. The validator's required
root scripts include both. The root README section "Secrets and environment" states every
convention of amendment N; `scripts/README.md` and `tests/architecture/README.md` carry the code
tables and the limits; the other READMEs point at them.

### 2.7 Commands executed and results

| Command                                     | Result                                                                                                                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`            | exit 0; lockfile up to date, unchanged                                                                                                                                                                                     |
| `pnpm lint`                                 | exit 0; validator OK (34 rules, 37 packages); `FIX-SEC-001 OK` (678 indexed files, 0 binary skipped, 11 patterns); root ESLint clean; 42 tasks                                                                             |
| `pnpm format:check`                         | exit 0                                                                                                                                                                                                                     |
| `pnpm typecheck`                            | exit 0; 40 tasks                                                                                                                                                                                                           |
| `pnpm test`                                 | exit 0; 255 tooling tests (220 + 35); 644 package tests: tsconfig 8, eslint-config 5, test-utils 8, shared-types 7, architecture-tests 107 (69 + 38), platform-config 52, platform-errors 47, platform-observability 69, platform-database 341 |
| `pnpm test:architecture`                    | exit 0; 13 suite tests (10 + 3); 0 violations                                                                                                                                                                              |
| `pnpm db:validate`                          | exit 0; 1 migration, unchanged                                                                                                                                                                                             |
| `pnpm exec turbo run build --force`         | exit 0; 35 tasks, 0 cached (full rebuild of every package and the five clients)                                                                                                                                             |
| `pnpm bundles:check`                        | exit 0; `FIX-SEC-001 OK` for 5 web clients (45 files, 0 binary skipped)                                                                                                                                                    |
| `pnpm workspace:test`                       | exit 0; 255 tests                                                                                                                                                                                                          |
| `pnpm secrets:scan`                         | exit 0; `FIX-SEC-001 OK` (678 indexed files)                                                                                                                                                                               |
| `pnpm progress-site:test`, `progress-site:build` | exit 0; 126 tests; 4 files written, 21 sections                                                                                                                                                                       |
| `git diff --check`                          | clean                                                                                                                                                                                                                      |
| `pnpm test:integration`                     | not applicable to this implementation (no runtime database code changed) and not run: its safety contract requires a dedicated scratch PostgreSQL named by `DATABASE_URL`, which was not available; without one it fails closed with exit 1, reporting that `DATABASE_URL` must name the dedicated integration-test database. No passing result is claimed |
| `pnpm test:contract`, `pnpm test:e2e`       | exit 0; the five tasks each reports are upstream `^build` tasks; 0 test tasks executed / not yet applicable                                                                                                                 |
| `pnpm contracts:validate`, `events:validate` | `Command not found` (exit 1); owned by FIX-API-002 and FIX-EVT-001                                                                                                                                                       |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the expected set: `PROGRESS_REPORT_STALE` twice (report cites `8fc99be`, `main` is `4352120`), `PROGRESS_STATUS_MISMATCH` (in progress: FIX-SEC-001) and `PROGRESS_NEXT_MISMATCH` (the branch-local IN_PROGRESS record moves the mechanical next). No other finding |

Because the scanner reads the git index and nothing may be staged on this branch, the fifteen new
files are outside its scope until they are committed; a scratch script (not committed) applied the
same name and content rules to every untracked file and found nothing. After the commit, `pnpm lint`
covers them.

### 2.8 Deliberate failure-path evidence

Permanent, in the tests (temporary directories and repositories, nothing committed):

| Violation or failure                                                                                                                                    | Caught by                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| a tracked `.env`, a tracked `.env.local`, a tracked `.pem`                                                                                              | `SECRET_ENV_FILE_TRACKED`, `SECRET_KEY_FILE_TRACKED`                                |
| a template line with a value, a spaced assignment, an `export`, a bare key, a quoted value; a `NEXT_PUBLIC_` key in a template                          | `SECRET_TEMPLATE_VALUE`, `SECRET_TEMPLATE_BUILD_TIME_KEY`                           |
| every one of the eleven content patterns in a tracked file, with path and line; every listed URL scheme, case-insensitively                             | `SECRET_PRIVATE_KEY_BLOCK`, `SECRET_CREDENTIAL_URL`, `SECRET_PROVIDER_TOKEN`         |
| JSON and human output of a scan never contain the matched value or the offending line                                                                   | asserted on both outputs                                                            |
| a binary file carrying a token is skipped and counted; a non-git directory; an indexed file missing from the working tree                              | counted; `SECRET_SCAN_FAILED`, exit 2                                               |
| no pattern matches its own source text; runtime-assembled and interpolated fixtures are not matched; prose, URLs without a password, lockfile hashes pass | negative controls                                                                   |
| a use-client module importing the server config entry (the `/public` entry allowed); a path into `platform/config`                                     | `ARCH_BROWSER_SERVER_IMPORT`                                                         |
| a transitive import through a local hook into a Node-preset package; the walk into a shared package reaching the database package; a `'use server'` module importing the database package | `ARCH_BROWSER_SERVER_IMPORT` at the reached file, naming root and importer |
| the `instrumentation-client` entry importing the server config entry; a `pages/` module importing `node:fs`                                            | `ARCH_BROWSER_SERVER_IMPORT`                                                         |
| a type-only import of a server-only target; a third-party import; a server component importing server config; a backend deployable                     | clean                                                                               |
| a missing relative module; a workspace subpath without a readable exports target; an exports target that maps to no source file                        | `ARCH_SCAN_FAILED`, in both browser rules                                            |
| `process.env.X`, `process['env'].X` and `const { env } = process` in a use-client module and in a module reached from it; a server module reading it    | `ARCH_BROWSER_ENV_READ`; clean                                                       |
| a `NEXT_PUBLIC_` key as a string literal, an identifier and a template text in a web client; an `env` property in `next.config`; the same in a backend deployable or a package | `ARCH_CLIENT_BUILD_TIME_ENV`; clean                                     |
| a baseline server key in browser output with templates that omit it, and with no template at all; a template-derived key; `PUBLIC_APP_ENV`, `NODE_ENV` and a longer identifier containing a key | `BUNDLE_SERVER_KEY`; clean                                        |
| `NEXT_PUBLIC_` in browser output; an assembled AWS key in browser output, never echoed; a binary font skipped; no `.next/static`                        | `BUNDLE_BUILD_TIME_KEY`, `BUNDLE_CREDENTIAL_MATERIAL`, counted, `BUNDLE_OUTPUT_MISSING` exit 2 |

Live probes (amendment R), run in `apps/homeowner` and fully removed:

- Probe A: a `'use client'` component importing the server entry of `@fixora/platform-config` and
  `node:fs`, reading `process.env.SERVICE_NAME` and naming `NEXT_PUBLIC_PROBE`. Root
  `pnpm test:architecture` exited 1 with exactly the three new tests failing:
  `ARCH_BROWSER_SERVER_IMPORT` twice (lines 2 and 3), `ARCH_BROWSER_ENV_READ` (line 6) and
  `ARCH_CLIENT_BUILD_TIME_ENV` (line 6), each naming the file, the root and the reason; the ten
  other tests passed.
- Probe B: a `'use client'` component rendering the literal `SERVICE_NAME` and
  `process.env.NEXT_PUBLIC_PROBE`, imported by the page. The suite flagged the source
  (`ARCH_BROWSER_ENV_READ`, `ARCH_CLIENT_BUILD_TIME_ENV`). A real `next build` with
  `NEXT_PUBLIC_PROBE=probe-sentinel-value` set succeeded, and `pnpm bundles:check` on that client
  exited 1 with `BUNDLE_SERVER_KEY [...] SERVICE_NAME`. The key name `NEXT_PUBLIC_PROBE` appeared
  in no static file while its inlined value appeared in one: the bundle check cannot see an
  inlined key by name, so `ARCH_CLIENT_BUILD_TIME_ENV` on the source is the primary guard and the
  bundle check is defence in depth, as documented.
- A first attempt at probe B used a `.js` suffix on the relative import, which the Next.js
  bundler does not resolve; the build failed before producing output and the attempt was repeated
  with an extensionless import.
- After removal: the probe files deleted, `page.tsx` restored with `git checkout`, the client
  rebuilt (`Compiled successfully`), `pnpm bundles:check` clean for all five clients,
  `git status` under `apps/` listing only the nine README edits, `git diff --stat apps/*/src`
  empty, no untracked file under `apps/`, and no probe string in the static output.

### 2.9 Deviations from the approved plan

- **D-1 Fixture refactor scope.** The Phase 1 plan named two progress-site tests; the no-bypass
  amendment (D) removed the credential-URL exemption, and the RFC user-info pattern found
  credential-shaped literals in 14 platform test files as well (`platform/config` 3,
  `platform/database` 9, `platform/errors` 2), not the 4 the Phase 1 grep had shown. Amendment D
  directs that such fixtures be refactored rather than exempted, so each literal now interpolates
  a module constant for its password; the runtime strings are identical and every leak assertion
  still checks the same value. No runtime source under `platform/` changed. Amendment S names
  "platform/config source" and the others as untouched; this record reads that as runtime source
  and lists the test files explicitly for review. **Approved at the Phase 4 review on 2026-10-01**:
  the no-bypass rule requires credential-shaped tracked fixtures to be assembled at runtime rather
  than exempted, only test files changed, no platform runtime source changed, runtime fixture
  values and behavioural assertions remain equivalent, and the scanner is clean without an
  allowlist or bypass.
- **D-2 Shared test samples.** The runtime-assembled samples live in
  `scripts/test-support/secret-samples.mjs` instead of inside a test file, so that importing them
  does not re-run another file's tests.
- **D-3 Credential URL character set.** The user-info part of the credential-URL pattern uses the
  RFC 3986 `userinfo` characters rather than "anything but `@`, `/` and whitespace". This is a
  pattern definition: a URL whose password contains a brace or an angle bracket is not one a driver
  accepts. It is not a content-based exemption, and the only placeholder it leaves unmatched in the
  repository is an angle-bracketed word in a merged implementation record.
- **D-4 `ARCH_SCAN_FAILED` reported twice.** Both browser rules compute the browser graph and both
  report its failures, so an unmappable import appears under two suite tests. Chosen so that each
  rule fails closed on its own.
- **D-5 Destructuring read.** `const { env } = process` is treated as a `process.env` read in
  addition to property and element access, which the plan had not listed.

### 2.10 Unresolved findings and follow-ups

Inherited owners are copied verbatim; nothing is reassigned.

- **SEC-1 Catalog metadata.** The Master Requirements Catalog lists owner `platform` and no
  dependency for this requirement; the requirement file states `security` and FIX-PLAT-001.
  Catalog untouched. Owner: requirements governance (as recorded for every prior row).
- **SEC-2 Browser import gate** (recorded by FIX-PLAT-001 and the FIX-REPO-005 README for
  FIX-SEC-001): resolved to the extent of static import analysis by `ARCH_BROWSER_SERVER_IMPORT`;
  the limits are documented.
- **SEC-3 `NEXT_PUBLIC_*` inlining** (recorded by FIX-PLAT-001 for FIX-SEC-001): resolved for
  web-client source, templates and built output by `ARCH_CLIENT_BUILD_TIME_ENV`,
  `SECRET_TEMPLATE_BUILD_TIME_KEY` and `BUNDLE_BUILD_TIME_KEY`; an inlined key survives only as its
  value, so the source rule is the primary guard.
- **SEC-4 Fixture literals.** Resolved by D-1; no allowlist exists.
- **SEC-5 Two pattern lists in `scripts/`.** The progress-site output guard keeps its
  report-specific list (emails, Cloudflare identifiers, assignment heuristics); the scanner has its
  own. Recorded, not unified; no owner assigned.
- **SEC-6 Migration credential and database roles** (FIX-DATA-002 finding M8; FIX-DATA-001 D4;
  FIX-DATA-003 T7). Not delivered: FIX-SEC-001 documents least privilege and environment separation
  as deployment responsibilities and provisions nothing. Owners as recorded: "FIX-DEP-001,
  FIX-DEP-002 and FIX-SEC-001 for the migration credential" and the connection-policy row.
- **SEC-7 Server-component prop leakage.** A value a server component passes to a client component
  as a prop is invisible to import analysis and absent from static files. Documented limitation;
  unresolved; no owner assigned.
- **SEC-8 Git history** is not scanned. Outside delivered scope; no owner assigned.
- **SEC-9 Third-party scanner selection** remains outside delivered scope; no dependency was
  adopted. No owner assigned.
- **SEC-10 `NODE_ENV`** is excluded from the bundle key set because Next.js substitutes it and it
  is not a secret. Resolved implementation decision.
- **SEC-11 Deployment Manifest section 9** names four further `PUBLIC_*` keys not yet declared;
  their owning requirements declare them.
- **SEC-12 Progress checker on the branch.** The status and next mismatches are intrinsic to the
  IN_PROGRESS record and are the expected condition of amendment A.
- **SEC-13 CI wiring** of `pnpm lint` (with the scanner) and `pnpm bundles:check` after the build
  remains FIX-DEP-006.
- **SEC-14 Inlined values in bundles.** Probe B shows that a value inlined at build time appears in
  browser output without its key name; the bundle check sees it only when it matches a credential
  pattern. Documented limitation; no owner assigned.
- **SEC-15 Scanner scope on an unstaged branch.** The scanner reads the index, so files that are
  neither tracked nor staged are not scanned until they are; on this branch a scratch script
  supplied that evidence. Recorded; no mechanism added.
- The worker and AI-worker bootstrap remains unowned and `@fixora/validation` remains unowned, as
  recorded since FIX-REPO-002 and FIX-REPO-003.

### 2.11 Security, privacy and observability

No secret, token, credential or environment value exists in the change set; every fixture that
must look like a credential is assembled at runtime from parts, and every committed fake value
names itself. The scanner, the bundle check and the architecture rules print paths, lines,
specifiers, key names, pattern names and stable codes, never a matched value, an offending line or
file content; this is asserted by tests on both the JSON and the human output. The scripts read
the working tree, the git index and build output, spawn git and nothing else, use no network and
write only to temporary directories during tests. No runtime code, HTTP surface, log line or
error definition was added; logging and error redaction stay with FIX-PLAT-002 and FIX-PLAT-003.
Non-claims, stated in the README: the scanner is representative, git history is not scanned, the
browser model is static with documented limits, the bundle check is post-build defence in depth,
and none of this is a substitute for rotating a credential that was ever exposed.

### 2.12 Git status

Implemented on branch `req/FIX-SEC-001` from `main` `4352120`; nothing staged, committed or
pushed, no pull request. 45 tracked files modified and 15 files untracked (2,299 lines), plus this
record. Lifecycle: implementation and verification happened on the branch on 2026-10-01 with the
status IN_PROGRESS; the requirement record was transitioned to DONE and its eleven boxes ticked
after the human approval of the completion report on 2026-10-01 and before the implementation
commit (section 2.14). The progress report is untouched (amendment A).

### 2.13 Recommended next step

The record and the completion report were reviewed and approved on 2026-10-01 and the DONE
transition is applied. Remaining: commit as
`FIX-SEC-001 implement secret management and browser-bundle guardrails`, open the pull request,
merge, and run the post-merge reconciliation of Operating Manual section 24, which derives the next
requirement mechanically from the merged evidence.

### 2.14 Phase 4 approval and lifecycle finalization (2026-10-01)

- Phase 4 human review approved the implementation on 2026-10-01; deviation D-1 was explicitly
  approved on the grounds recorded in section 2.9.
- Lifecycle finalization changed exactly two files: `docs/requirements/wave-0/FIX-SEC-001.md`
  (status DONE, 6 of 6 acceptance-criteria and 5 of 5 Definition-of-Done boxes ticked, record
  wording) and this record. No implementation, test, tooling or other documentation file changed.
- Proof: before the lifecycle edits, a SHA-256 fingerprint was taken of the combined tracked diff
  excluding the two lifecycle files and of each of the 44 other modified tracked files and the 15
  untracked files; the same fingerprint taken after the edits matched in full.
- Final verification evidence is section 2.7, unchanged by this step; `git diff --check`,
  `pnpm secrets:scan`, `pnpm test:architecture` and `pnpm format:check` were re-run after the
  edits and passed. The PostgreSQL integration suite was not applicable to this implementation and
  was not run, for the reason stated in section 2.7; no passing result is claimed.
- Expected progress-check findings on the branch after the DONE transition, per the lifecycle
  evidence model (a DONE record without a reachable ID-first commit is "awaiting merge"):
  `PROGRESS_REPORT_STALE` twice (the report cites `8fc99be`, `main` is `4352120`),
  `PROGRESS_STATUS_MISMATCH` (awaiting merge: FIX-SEC-001) and `PROGRESS_NEXT_MISMATCH`. The
  progress report was not modified to make the branch-local check pass.
- Nothing staged, committed or pushed; no pull request.
