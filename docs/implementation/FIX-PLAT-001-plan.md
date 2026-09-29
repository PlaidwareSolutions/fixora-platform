# FIX-PLAT-001 - Implementation Record

**Requirement:** FIX-PLAT-001 - Typed configuration and environment validation
**Wave / Sequence:** 0 - Platform Foundation / 06 of 41
**Branch:** `req/FIX-PLAT-001` (at `main` commit `99b268a`)
**Plan approved:** 2026-09-29, with the decisions S-1 to S-8 and the guardrails G1 to G8 of section 1.3
**Status:** VERIFIED AND APPROVED; requirement record DONE, merge pending. Implemented and
verified on the branch on 2026-09-29 with the requirement status IN_PROGRESS. The Phase 4 completion
report was reviewed and approved on 2026-09-29; per S-8 the requirement record was then transitioned
to DONE, with its supported acceptance-criteria and Definition-of-Done boxes ticked, after that
review and before the ID-first implementation commit. The commit, the pull request and the merge to
`main` are pending, and the co-founder progress report marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Give every deployable typed, fail-fast configuration with server and public configuration kept
structurally apart, as a foundation later platform requirements extend without editing it. The
package declares the mechanism (typed fields, sections, one aggregated startup error, redacted
secrets, a public contract that cannot carry a secret) and the base runtime identity every
deployable already needs; every other configuration category is declared by its owning requirement.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 13, 14, 20, 23, 30, 31, 33); Claude Build System
Reference (sections 14, 22); Claude Engineering Operating Manual; Repository & Workspace
Specification (sections 2, 4, 6, 8, 9, 11); Day-4 Target Architecture (sections 8.6, 34.4, 37,
38); Initial Deployment Specification (sections 4, 5.6, 24, 25, 29 to 36, 45, 46, 49, 50, 68, 69,
72, 73 and the 2026-09-27 amendment); Railway + Cloudflare Deployment Manifest (sections 6 to 10,
13 to 16); Data Architecture (sections 7, 9, 19, 20, 28 to 33); API & Contract Specification
(sections 4, 6, 28, 29, 33, 34); Client & Experience Architecture Standard (sections 3 to 5, 14,
27 to 32); the requirement, its prompt (both identical to the consolidated references), the Wave 0
execution sequence and manifest, the catalog entry; the requirements that depend on this one
(FIX-PLAT-002, 004, 007, FIX-DATA-001, 004, 005, FIX-SEC-001, FIX-API-001, FIX-DEP-001) and
FIX-PLAT-003, FIX-PLAT-008, FIX-DEP-006, FIX-OBS-001; the FIX-REPO-001 to FIX-REPO-005
implementation records; the co-founder progress report; the workspace validator and its tests; the
architecture suite. No ADR exists. FIX-REPO-003 is merged and its package contract is frozen.

### 1.3 Approved decisions and guardrails (review of 2026-09-29)

| #   | Decision                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1 | `PUBLIC_*` is the canonical public prefix. Public values are runtime configuration read by the server process, never `NEXT_PUBLIC_*` build-time substitution. FIX-PLAT-001 defines and validates the public contract only; React/browser delivery is not implemented here |
| S-2 | Package name `@fixora/platform-config` at `platform/config`                                                                                                                                                                                                          |
| S-3 | No new external dependency; zod is not adopted merely because it exists transitively in the lockfile                                                                                                                                                                 |
| S-4 | Package, templates and documentation only; no `instrumentation.ts` or startup wiring in the five clients; startup call sites stay with their owning bootstrap requirements                                                                                            |
| S-5 | Base server runtime fields, all required, no defaults: `APP_ENV` (development, staging, production), `NODE_ENV` (development, test, production), `SERVICE_NAME` (non-empty text, from the environment, not a code constant), `SERVICE_VERSION` (non-empty text). Public base field: `PUBLIC_APP_ENV` (development, staging, production), required |
| S-6 | The proposed `APP_ENV=production` requires `NODE_ENV=production` invariant is not implemented (no authoritative source states it); no cross-field validator mechanism was kept                                                                                        |
| S-7 | The eight per-application READMEs are updated by one entry each                                                                                                                                                                                                       |
| S-8 | Lifecycle: IN_PROGRESS through Phases 2 and 3; DONE plus supported boxes only after Phase 4 approval and inside the ID-first implementation commit; the progress report is untouched on this branch                                                                     |
| G1  | Strict structural separation between the server entry point and `/public`; a browser consumer gains no route to server configuration APIs through the public export                                                                                                   |
| G2  | `SecretValue` is defence in depth, not permission to log; documentation states that secrets must not be logged; error output, summaries and serialisation never expose secret values                                                                                  |
| G3  | `reveal()` stays explicit and limited to consumers that actually need the value                                                                                                                                                                                       |
| G4  | No architecture-test exception, allowlist entry or weakened rule                                                                                                                                                                                                      |
| G5  | The worker bootstrap gap, `@fixora/validation` ownership, catalog discrepancies and other open findings are not resolved                                                                                                                                              |
| G6  | No database, Redis, R2, auth/provider, feature-flag, business-policy or commercial configuration field                                                                                                                                                                |
| G7  | No provider-specific configuration                                                                                                                                                                                                                                    |
| G8  | `.env.example` files contain names and comments only; no real or realistic credential                                                                                                                                                                                 |

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | one workspace package under `platform/config`; nine environment templates; READMEs; validator snapshot; lockfile importer; this record                          |
| Owner/boundary          | `platform/config`; no domain, aggregate or business entity; no ownership change                                                                                 |
| Data/migrations         | none; configuration is never stored                                                                                                                             |
| HTTP/OpenAPI            | none; `CONFIG_*` codes are startup errors, not API errors (FIX-PLAT-003 owns the taxonomy)                                                                        |
| Events/jobs             | none                                                                                                                                                            |
| Auth/authz/policy       | none; policy thresholds and feature flags are not environment configuration (Constitution section 13)                                                            |
| Idempotency/concurrency | pure function of the injected source; no singleton, no cache, no I/O; frozen results; repeated loads equal                                                       |
| Audit/observability     | one `ConfigError` with every finding (stable code, section, key, owner, expected shape, never a value); a value-free summary of set, defaulted and absent keys    |
| Failure behaviour       | fail closed: definition problems before any read, all missing and malformed keys together; the package never exits the process                                   |
| Tests                   | 52 unit, type-level and negative tests; three live probes against the built output (section 2.6)                                                                 |
| Environment/deployment  | names `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`, `PUBLIC_APP_ENV`; no Railway, Cloudflare or `turbo.json` change; no build task reads them         |
| ADR/open decisions      | no ADR required (Constitution section 31 not triggered; exact names are delegated to Wave 0 by Deployment Manifest section 7); findings in section 2.8           |

## 2. Completion Record (2026-09-29)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                                                     | Purpose                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/config/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | package `@fixora/platform-config`: library preset (no Node.js types), entry points `.` and `./public`, scripts `build`, `typecheck`, `lint`, `test`; no runtime dependency |
| `src/error.ts`                                                                                           | the seven `CONFIG_*` codes, `ConfigFinding`, `formatFinding`, `ConfigError` carrying every finding                                                        |
| `src/secret.ts`                                                                                          | `SecretValue`: `reveal()` only; `toString`, `toJSON`, `util.inspect` and `toStringTag` redacted; no own properties                                        |
| `src/fields.ts`                                                                                          | `ConfigField` with `optional()`, `withDefault()`, `secret()`; constructors `field.string`, `field.enum`, `field.integer`, `field.boolean`; `FieldValue` type |
| `src/section.ts`                                                                                         | `PUBLIC_PREFIX`, `defineSection` (rejects `PUBLIC_` keys), `definePublicSection` (requires the prefix, rejects secrets), compile-time key guards           |
| `src/load.ts`                                                                                            | one-pass loader: duplicate section and key checks before reading, aggregated findings, frozen values, secrets wrapped, value-free summary                   |
| `src/server.ts`, `src/public-loader.ts`                                                                  | `loadServerConfig` (always the server runtime section) and `loadPublicConfig` (always the public runtime section), typed composition of further sections  |
| `src/environments.ts`, `src/summary.ts`                                                                  | the environment enumerations; `ConfigKeySummary` and `ConfigSummary` types                                                                                |
| `src/sections/runtime.ts`, `src/sections/public-runtime.ts`                                              | the base sections of S-5                                                                                                                                  |
| `src/index.ts`, `src/public.ts`                                                                          | the server and public entry points; the public entry re-exports no server API                                                                             |
| `src/*.test.ts`, `src/sections/runtime.test.ts`                                                          | 52 tests (section 2.6)                                                                                                                                    |
| `docs/implementation/FIX-PLAT-001-plan.md`                                                               | this record                                                                                                                                               |

### 2.2 Files modified

| Path                                                             | Change                                                                                                                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.env.example`                                                   | repository-wide reference: naming rules, the five names with comments, empty assignments                                                               |
| `apps/{api,worker,ai-worker}/.env.example`                       | `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` with comments; the startup call's owner named                                                  |
| `apps/{homeowner,technician,operations,contractor,management}/.env.example` | `APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`, `PUBLIC_APP_ENV` with comments; `NODE_ENV` documented as set by Next.js, not assigned              |
| `platform/README.md`                                             | capability table with `config/` implemented, the `@fixora/platform-<dir>` naming convention, the platform package contract and the section pattern      |
| `apps/README.md`, `README.md`                                    | environment-template rule and the `platform/` layout row                                                                                                |
| `apps/*/README.md` (eight)                                       | the "not here" entry now states that typed configuration exists and who owns the startup call                                                           |
| `scripts/validate-workspace.packages.test.mjs`                   | canonical package snapshot grows from 33 to 34 (`platform/config`); no rule changed                                                                     |
| `pnpm-lock.yaml`                                                 | one importer; no external dependency added or changed                                                                                                   |
| `docs/requirements/wave-0/FIX-PLAT-001.md`                       | status IN_PROGRESS; implementation record                                                                                                                |

Not modified: `scripts/validate-workspace.mjs`, `tests/architecture/**` (rules, allowlist,
constants), `packages/**`, `domains/**`, `apps/*` sources and manifests, `pnpm-workspace.yaml`
(catalog unchanged), `turbo.json`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, the Master
Requirements Catalog, every architecture and governance document. No ADR file.

### 2.3 Public API

Server entry `@fixora/platform-config`: `loadServerConfig`, `defineSection`, `runtimeSection`,
`field`, `ConfigField`, `SecretValue`, `ConfigError`, `CONFIG_CODES`, `formatFinding`,
`PUBLIC_PREFIX`, `APP_ENVIRONMENTS`, `NODE_ENVIRONMENTS`; types `ServerConfig`,
`LoadServerConfigInput`, `LoadedServerConfig`, `RuntimeConfig`, `Section`, `SectionValues`,
`FieldMap`, `FieldValue`, `FieldOptions`, `IntegerOptions`, `Presence`, `ConfigSource`,
`ConfigCode`, `ConfigFinding`, `ConfigSummary`, `ConfigKeySummary`, `AppEnvironment`,
`NodeEnvironment`.

Public entry `@fixora/platform-config/public`: `loadPublicConfig`, `definePublicSection`,
`publicRuntimeSection`, `field`, `ConfigField`, `ConfigError`, `CONFIG_CODES`, `formatFinding`,
`PUBLIC_PREFIX`, `APP_ENVIRONMENTS`; types `PublicConfig`, `LoadPublicConfigInput`,
`LoadedPublicConfig`, `PublicRuntimeConfig`, `PublicSection`, `PublicField`, `PublicFieldMap`,
`PublicKey`, `SectionValues`, `FieldValue`, `FieldOptions`, `IntegerOptions`, `Presence`,
`ConfigSource`, `ConfigCode`, `ConfigFinding`, `ConfigSummary`, `ConfigKeySummary`,
`AppEnvironment`. It exposes no `defineSection`, `loadServerConfig`, `runtimeSection`,
`SecretValue` or `NODE_ENVIRONMENTS`; `public.test.ts` holds both export lists.

Workspace dependency graph: `platform/config` has no runtime dependency; `devDependencies` are
`@fixora/eslint-config`, `@fixora/test-utils`, `@fixora/tsconfig` (`workspace:*`) and `eslint`,
`typescript`, `vitest` (`catalog:`). Nothing depends on it yet. The architecture scan sees 34
packages (8 apps, 13 domains, 11 packages, 1 platform, 1 test suite), 184 source files, 329 import
edges, 0 failures, 0 violations; the 85 edges that originate in `platform/config` are 75 relative,
8 external (vitest and the tooling config imports) and 2 workspace (`@fixora/eslint-config` from
`eslint.config.js`, `@fixora/test-utils/vitest` from `vitest.config.ts`).

### 2.4 Commands executed and results

| Command                                                  | Result                                                                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install`                                           | exit 0; 35 workspace projects; "Already up to date"; lockfile gains one importer                                                                       |
| `pnpm install --frozen-lockfile`                         | exit 0                                                                                                                                                 |
| `pnpm lint`                                              | exit 0; validator OK (34 rules, 34 workspace packages); root ESLint clean; 35 lint tasks                                                                |
| `pnpm format:check`                                      | exit 0                                                                                                                                                 |
| `pnpm typecheck`                                         | exit 0; 33 tasks                                                                                                                                       |
| `pnpm test`                                              | exit 0; 220 tooling tests; 139 package tests (tsconfig 8, test-utils 8, shared-types 7, eslint-config 5, architecture-tests 59, platform-config 52)     |
| `pnpm test:architecture`                                 | exit 0; 9 suite tests pass; 0 violations                                                                                                               |
| `pnpm build`                                             | exit 0; 32 tasks                                                                                                                                       |
| `pnpm test:integration`, `test:contract`, `test:e2e`     | exit 0; the one task each reports is the upstream `@fixora/test-utils` build. 0 test tasks executed / not yet applicable                                 |
| `pnpm db:validate`, `contracts:validate`, `events:validate` | `Command "<name>" not found` (exit 1); owned by FIX-DATA-002, FIX-API-002, FIX-EVT-001                                                              |
| `git diff --check`                                       | clean (after removing the trailing spaces from the status line, as FIX-REPO-005 did)                                                                    |
| `node scripts/progress-metrics.mjs --check`              | `PROGRESS_REPORT_STALE` (twice, the recorded post-merge condition of `main` at `99b268a` against a report citing `446eaf7`), `PROGRESS_STATUS_MISMATCH` and `PROGRESS_NEXT_MISMATCH` (this branch's record reads IN_PROGRESS while the report is untouched). All expected under S-8 and cleared by the post-merge reconciliation |

### 2.5 Acceptance criteria evidence

See the Implementation Record in `docs/requirements/wave-0/FIX-PLAT-001.md`.

### 2.6 Deliberate failure-path evidence

Permanent, in the 52 tests:

| Violation or failure                                                                                                        | Caught by                                                             |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| empty source: all four runtime keys reported together                                                                       | `CONFIG_MISSING` x4 (`server.test.ts`)                                |
| empty string for a required key                                                                                             | `CONFIG_MISSING` (`load.test.ts`)                                     |
| `APP_ENV=prod`, whitespace-only `SERVICE_NAME`, non-integer, out-of-range, `yes` for a boolean, unknown enum                | `CONFIG_INVALID` with the expected shape and never the value          |
| a malformed secret value                                                                                                    | `CONFIG_INVALID`; the message does not contain the value              |
| `DATABASE_URL` declared in a public section                                                                                 | `CONFIG_PUBLIC_KEY_PREFIX` at runtime; `@ts-expect-error` at compile time |
| a `secret()` field with a `PUBLIC_` key in a public section                                                                 | `CONFIG_PUBLIC_SECRET` at runtime; `@ts-expect-error` at compile time  |
| a `PUBLIC_` key in a server section                                                                                         | `CONFIG_SERVER_KEY_PUBLIC` at runtime; `@ts-expect-error` at compile time |
| two sections named alike; a composed section named `runtime`; a key declared by two sections; a runtime key redeclared     | `CONFIG_DUPLICATE_SECTION`, `CONFIG_DUPLICATE_KEY` before any value is read |
| a server key (`DATABASE_URL`, `AUTH_PROVIDER_SECRET`, `SERVICE_NAME`, `APP_ENV`) present in the source of `loadPublicConfig` | never emitted; the serialised public config contains none of them     |
| the public entry point exporting a server API                                                                               | exact export-list assertion for both entry points                     |
| `SecretValue` through `String()`, `Array.join`, `JSON.stringify` (nested and in arrays), the `util.inspect` hook, `Object.entries`, `Object.assign` | `[REDACTED]` or nothing; the value appears only through `reveal()`  |
| mutation of a loaded configuration                                                                                          | `TypeError` (frozen)                                                  |

Supplementary live probes against the built `dist/` output (run, not committed):

- A: `loadServerConfig({ source: {} })` threw `ConfigError` with the four `CONFIG_MISSING` lines
  shown in section 2.4's format, each naming the owner FIX-PLAT-001.
- B: `console.log(new SecretValue('probe-not-a-real-secret-1a2b3c'))` printed `[REDACTED]`;
  `console.log('%s', secret)`, `JSON.stringify({ nested: secret })` and `String(secret)` printed
  `[REDACTED]`, `{"nested":"[REDACTED]"}` and `[REDACTED]`; `reveal()` returned the value.
- C: the built public entry exports exactly the ten public names; `'loadServerConfig' in m` and
  `'SecretValue' in m` are both `false`.

### 2.7 Deviations from the approved plan

- **`url` field kind not shipped.** The plan listed five descriptor kinds. The library preset
  (`lib: ["es2024"]`, `types: []`) declares no `URL` type; adding a global declaration or Node.js
  types would have compromised the browser-safe preset for the sake of a kind no base field needs.
  Four kinds ship (`string`, `enum`, `integer`, `boolean`); the URL kind is added here by the first
  requirement that needs it (FIX-DATA-001 for `DATABASE_URL` is the likely one).
- **No cross-field validator mechanism** (S-6). The plan's `invariants` hook was dropped entirely
  rather than kept empty.
- **Loader result shape.** `loadServerConfig` and `loadPublicConfig` return `{ config, summary }`
  instead of a separate `summarizeConfig(config)` function, so the summary needs no hidden registry.
- **`CONFIG_SERVER_KEY_PUBLIC` added.** The plan named six codes; the symmetric guard (a server
  section never declares a `PUBLIC_` key) was added to keep the separation strict in both
  directions (G1).
- **Property names are the environment keys** (`config.runtime.APP_ENV`), with no camel-case
  mapping, so a use site always shows the variable it depends on.
- **Status line trailing whitespace.** `git diff --check` flags an added line ending in spaces, so
  the status line lost the two trailing spaces the template carries, as FIX-REPO-005 did.
- `SERVICE_NAME` is validated as non-empty text only; it is not checked against the eight approved
  Railway service names, which live in the validator (a script, not importable by a package) and
  would otherwise be duplicated.

### 2.8 Unresolved findings and follow-ups

- **Startup call sites.** FIX-API-001 wires `loadServerConfig` into `fixora-api`. The worker and
  AI-worker bootstrap gap recorded by FIX-REPO-002 is unchanged and unowned; their templates name it.
  The five Next.js servers gain their call, and the browser delivery of the public configuration,
  with the client requirement that first consumes a value (S-1, S-4).
- **Browser import gate.** A web client must not import the server entry; the rule belongs to
  FIX-SEC-001 (Constitution section 30; FIX-REPO-005 README). Nothing was added to the architecture
  suite here (G4).
- **Deployment Manifest section 9 versus Next.js.** The manifest's `PUBLIC_*` names are now the
  contract; Next.js still inlines any `NEXT_PUBLIC_*` variable at build time, which the templates
  and README say must not be relied on. Enforcing that is FIX-SEC-001 territory.
- **Turborepo strict environment mode.** No build task reads a variable, so `turbo.json` declares
  none; the FIX-REPO-002 follow-up stays open until a build-time read appears.
- **Specification ambiguity.** Workspace Specification section 6 lists neither
  `platform -> packages` nor a platform package naming convention. The package avoids the edge (no
  runtime dependency on `packages/*`) and `platform/README.md` records `@fixora/platform-<dir>` as
  the convention set here. Owner: specification governance.
- **Catalog metadata.** The Master Requirements Catalog lists owner `platform` and no dependency for
  this requirement; the requirement file states `platform/config` and FIX-REPO-003. Catalog
  untouched (G5).
- **`@fixora/validation`** remains unowned; `@fixora/platform-config` is not a general validation
  library and does not fill that gap (G5).
- **Progress checker.** `--check` on `main` is stale after the reconciliation merge, the recorded
  condition; not a FIX-PLAT-001 matter.

### 2.9 Security, privacy and observability

No secret, token or credential exists in the change set; the nine templates carry names and
comments with empty assignments, and the test fixtures use values that name themselves as not real.
Secret fields load as `SecretValue`, which redacts every implicit conversion and yields its value
only through `reveal()`; the README states that this is defence in depth and that secrets must
never be logged (G2, G3). Error messages and summaries never contain a value of any field. The
package performs no I/O, has no network access, exposes no HTTP surface and emits no console output.
Findings carry stable codes with section, key, owner and expected shape; the summary reports set,
defaulted and absent keys for the startup log of FIX-PLAT-002.

### 2.10 Git status

Implemented on branch `req/FIX-PLAT-001` from `main` `99b268a`; nothing committed or pushed, per
instruction. Lifecycle: implementation and verification happened on the branch on 2026-09-29 with
the status IN_PROGRESS; the requirement record was transitioned to DONE and its boxes ticked after
the human review of the completion report on 2026-09-29 and before the implementation commit (S-8).
Modified: `.env.example`, `README.md`, `apps/README.md`, eight `apps/*/.env.example`,
eight `apps/*/README.md`, `platform/README.md`, `pnpm-lock.yaml`,
`scripts/validate-workspace.packages.test.mjs`, `docs/requirements/wave-0/FIX-PLAT-001.md`.
Untracked: `platform/config/` (27 files), this record.

Progress report: not updated on this branch (S-8); reconciled after merge.

### 2.11 Recommended next step

The record and the completion report were reviewed and approved on 2026-09-29 and the DONE
transition is applied. Remaining: commit as `FIX-PLAT-001 implement typed configuration and
environment validation`, open the pull request, merge, and run the post-merge reconciliation of
Operating Manual section 24 before FIX-PLAT-003 (sequence 07).
