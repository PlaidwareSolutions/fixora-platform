# FIX-PLAT-007 - Implementation Record

**Requirement:** FIX-PLAT-007 - Feature flag foundation
**Wave / Sequence:** 0 - Platform Foundation / 17 of 41
**Branch:** `req/FIX-PLAT-007` (created from `main` commit `296b011`, equal to `origin/main`)
**Status:** PHASE 1 PLAN PROPOSED, awaiting human review. The requirement record stays READY;
nothing is implemented, no test is added or changed, and the co-founder progress report is
untouched.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan; section 2 will hold the Phase 2 implementation record after approval.

## 1. Proposed Plan (Phase 1, 2026-10-08)

### 1.1 Understanding

Give the backend one way to decide whether a piece of software behaviour is switched on for a
given request, so that new workflows can be rolled out by environment, market, trade, cohort or
percentage and rolled back quickly, without that switch ever granting a permission, satisfying
consent or replacing policy. The sources agree on the principles:

- **Flags are release control, not authority.** "Feature flags control rollout/availability of
  software behavior"; "Feature flags MUST NOT replace authorization", "consent", "safety policy"
  (Architecture Constitution section 13); "Use feature flags for rollout, not business-policy
  storage" (Initial Deployment Specification section 38); configuration, policy and flags "MUST
  NOT be conflated" (Day-4 Target Architecture section 37); "Flag cannot replace server
  authz/policy" (Management App Specification section 7).
- **The platform owns flags.** "`platform` may own: ... feature flags" (Initial Deployment
  Specification section 8); "Feature flags | Platform | commands" (Management App Specification
  section 8); `FeatureFlagPlatformModule` (section 6); `platform/feature-flags/` (Repository &
  Workspace Specification section 2).
- **Targeting and storage are only sketched.** "Flags should support: Environment, Market, Trade,
  User/technician cohort, Percentage rollout"; "initial flags can live in PostgreSQL with cached
  reads" (Initial Deployment Specification section 38); `platform.feature_flags` is named in
  section 10 with no columns; no source defines evaluation semantics, defaults, a column model or
  a write path. The Wave 0 exit criterion is "Feature flag resolution works" (section 73).

The requirement depends only on FIX-PLAT-001, and the only write path the documents describe is
the management command surface of FIX-MGMT-006 (Wave 9). So FIX-PLAT-007 delivers the resolution
mechanism (decision D-2): a server-only package `@fixora/platform-feature-flags` with declared
flags, a `FlagSource` port supplying each flag's rollout rules, a pure, deterministic `resolveFlag`
that matches the request's targeting context, applies a stable percentage bucket and is off by
default, a frozen resolution result, and a deterministic in-memory source for tests. Its answer is
a boolean for a code branch and nothing else: no authorisation, policy, consent or eligibility
input accepts it. No table, migration, environment variable, administration, event, audit write,
cache or business flag is introduced.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 12, 13, 16, 17, 21, 23, 31, 33); Claude Build
System Reference (sections 12, 14, 22) and the requirement template; Claude Engineering Operating
Manual (sections 3, 4, 6, 12 to 16, 20, 24); Repository & Workspace Specification (sections 2, 6,
11); Initial Deployment Specification (sections 4, 5.3, 5.5, 5A, 6, 8, 10, 30, 36, 38, 59, 69, 72,
73); Day-4 Target Architecture (sections 36, 37 and the platform-services diagram); Data
Architecture (sections 3, 6, 7, 9, 11, 19, 20); API & Contract Specification (sections 4, 18);
Canonical Event Catalog and registry; Railway + Cloudflare Deployment Manifest (sections 7, 9,
16); Management App Specification (all sections; required reading); the homeowner, technician,
contractor and operations application specifications (section 19) and the Client & Experience
Standard (sections 6, 7, 10, 27, 32, 34); the Intelligence and Growth domain specifications and
manifests (experiments); Holistic Business Capabilities 37 and 44; Master Business Plan sections
10 and 14.1; Revised Roadmap sections 8 and 9; the requirement and its prompt, the execution
sequence and manifest, the catalog entries for FIX-PLAT-007 and FIX-MGMT-006; the FIX-PLAT-001,
FIX-PLAT-005, FIX-PLAT-006, FIX-DATA-002 and FIX-DATA-003 implementation records; the progress
report and its Appendix C; the sources and READMEs of `@fixora/platform-config`,
`@fixora/platform-policy`, `@fixora/platform-database`, `platform/README.md`, `domains/README.md`,
`.env.example`, the workspace validator and its package-list test. No ADR exists.

### 1.3 Baseline verification (2026-10-08)

| Check                                       | Result                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `git checkout main && git pull --ff-only`   | already up to date                                                                                                                               |
| `git rev-parse HEAD` / `origin/main`        | both `296b01165ef25c2870c881698f7fbf850d57d2f9` (merge of pull request #34, the FIX-PLAT-006 reconciliation)                                    |
| working tree                                | clean; branch `req/FIX-PLAT-007` created                                                                                                         |
| `node scripts/progress-metrics.mjs`         | catalog 208; DONE 16, IN PROGRESS 0, NOT STARTED 192, BLOCKED 0; last completed FIX-PLAT-006; next FIX-PLAT-007                                  |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites `59df19c`, `main` is `296b011`); the known reconciliation loop |

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-PLAT-007.md`)

| Field              | Value                                                                                                                                                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status             | READY                                                                                                                                                                                                                                                                                           |
| Wave / sequence    | 0; 17 of 41; P0                                                                                                                                                                                                                                                                                 |
| Owner              | `platform/flags`                                                                                                                                                                                                                                                                                |
| Dependencies       | FIX-PLAT-001 (requirement, sequence and manifest agree; DONE)                                                                                                                                                                                                                                   |
| Required reading   | Management App Specification                                                                                                                                                                                                                                                                    |
| Business objective | "Implement feature flags separately from policy/authorization"                                                                                                                                                                                                                                 |
| Rules              | "Redis/cache/service-worker state is not authoritative"; "Privileged/security/material configuration changes are auditable"; "If a library/vendor is not fixed, prefer an interface and test fake"; "Platform tables belong in `platform`"                                                    |
| Acceptance         | AC-01 rollout behaviour can vary without changing authority; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report |
| Definition of Done | acceptance criteria pass; applicable checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden decision                                                                                                                |
| Out of scope       | Wave 1+ journeys; production Railway; thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                                                                                       |
| Template gap       | the requirement has no "Feature Flags" section although the requirement template defines one (F-11)                                                                                                                                                                                           |

### 1.5 Discrepancy table

| #   | Topic                         | Source A                                                                                                                       | Source B                                                                                                                                                                    | Proposed interpretation                                                                                                                                                                                  | Human approval |
| --- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | Package location              | Requirement owner `platform/flags`                                                                                             | Workspace Specification 2, Initial Deployment Specification 4, `platform/README.md`: `platform/feature-flags/`                                                              | the approved directory: `platform/feature-flags`, `@fixora/platform-feature-flags`; `platform/flags` is an ownership label (F-2)                                                                       | **yes (D-1)**  |
| 2   | Storage                       | Initial Deployment Specification 10 and 38: `platform.feature_flags`, "can live in PostgreSQL with cached reads"; database README and FIX-DATA-002/003 records hand the table to FIX-PLAT-007 | Requirement depends only on FIX-PLAT-001; no column model, write path or administration exists before FIX-MGMT-006 (Wave 9); "No direct-database operational bypass" | the resolution mechanism and a `FlagSource` port now; the table, its write commands and the PostgreSQL source arrive with the requirement that delivers the write path (F-3)                            | **yes (D-2)**  |
| 3   | Environment configuration     | Initial Deployment Specification 30 lists a "feature flags" configuration category; Deployment Manifest 7 names `FEATURE_FLAG_*` | `platform/config` README: "feature flags are not environment configuration"; configuration loads once at start-up and cannot change at runtime                             | no flag value is an environment variable; no configuration section is declared (F-3)                                                                                                                   | **yes (D-2)**  |
| 4   | Targeting dimensions          | Initial Deployment Specification 38: environment, market, trade, cohort, percentage                                            | Management App 7: environment, market, cohort, percentage; Holistic 44: community; Day-4 37: market, trade, percentage                                                       | environment, market, trade, cohort and percentage, the union of the authoritative lists; community and client version not dimensions (F-5)                                                            | **yes (D-3)**  |
| 5   | Default and failure behaviour | none specified                                                                                                                 | requirement: "never convert ambiguity to success"; Constitution 12.2                                                                                                        | off: no state, no matching rule, no subject for a percentage rule, or a failing source all resolve off, with the reason recorded; an undeclared flag is a programming error                            | **yes (D-4)**  |
| 6   | AI model rollout              | Initial Deployment Specification 38 and Day-4 37 use `AI_MODEL_V2`, `NEW_AI_MODEL MarketA = 10%` as flags                      | Management App 4 and 8: AI rollout is a separate surface owned by Diagnosis & AI with "versioned config"; API `/manage/ai-rollouts`                                         | not decided here; the mechanism can gate code paths only (F-6)                                                                                                                                         | no             |
| 7   | Experiments                   | Holistic 44: flags allow "experiments"                                                                                         | Intelligence owns `Experiment`, `ExperimentAssignment`; Growth owns `ExperimentVariant`                                                                                     | flags gate code; variant assignment and measurement stay with those domains (F-7)                                                                                                                      | no             |
| 8   | Catalog metadata              | Catalog: owner `platform`, deps `-`                                                                                            | Requirement: `platform/flags`, FIX-PLAT-001                                                                                                                                 | follow the requirement; extend the catalog rows (F-1)                                                                                                                                                   | no (precedent) |

### 1.6 Current-state inventory

| Area                        | State                                                                                                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/feature-flags/`   | does not exist; `platform/README.md` row "not yet created, FIX-PLAT-007"                                                                                               |
| `@fixora/platform-config`   | load-once typed configuration; field kinds string, enum, integer, boolean; no flag section; README: "feature flags are not environment configuration"                |
| `@fixora/platform-policy`   | the mechanism-plus-port pattern (FIX-PLAT-006) this requirement mirrors                                                                                               |
| Database                    | migrations `0001`, `0002`; no `platform.feature_flags`; the database README lists "feature flags FIX-PLAT-007" among future `platform` tables                         |
| Environment templates       | `.env.example` comment: "Later requirements add their own variables (... feature flags FIX-PLAT-007 ...)"; no `FEATURE_FLAG_*` line                                  |
| Events                      | no flag event; `flag_changed` is a management analytics name only                                                                                                     |
| Management surface          | FIX-MGMT-006 "Feature flag management", Wave 9, not started                                                                                                            |

### 1.7 Requirement dependency audit

| Kind                          | Value                                                                                                                                                         | Status      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Declared                      | FIX-PLAT-001                                                                                                                                                  | DONE        |
| Declared but unused under D-2 | FIX-PLAT-001: no configuration section is declared, because flag values are not environment configuration; it stays correct as the convention any later flag-provider adapter setting would follow (recorded, metadata unchanged) | DONE |
| Implied, runtime              | `@fixora/platform-errors` only if a code is needed (D-6), `@fixora/shared-types`                                                                              | DONE        |
| Not declared, needed only under D-2 (b) | FIX-DATA-001 to FIX-DATA-003 for a table and a PostgreSQL source                                                                                    | DONE        |
| Downstream                    | FIX-MGMT-006 (Wave 9 flag administration); every client and backend rollout; FIX-OBS-002 (exposure telemetry)                                                | not started |

### 1.8 Ownership and architecture analysis

| Question                | Answer                                                                                                                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package          | new `@fixora/platform-feature-flags` at the approved `platform/feature-flags` (D-1)                                                                                                                        |
| Who owns flag data      | the platform (Initial Deployment Specification 8; Management App 8); under D-2 (a) the data arrives through the `FlagSource` the bootstrap composes, and its persistence arrives with the write path       |
| May import it           | backend handlers and domain application layers that branch on a rollout                                                                                                                                    |
| Must not import it      | browser-bound code (server-only); `@fixora/platform-auth` and `@fixora/platform-policy` never consume it, and it imports neither                                                                           |
| It must not import      | any domain; `@fixora/platform-auth`, `@fixora/platform-policy`, `@fixora/platform-database`, `@fixora/platform-config`; any vendor SDK                                                                    |
| Speculative abstractions not introduced | multivariate flags, experiments, client delivery, a cache, an administration API, a flag registry service, a vendor adapter, audit writes, events, exposure logging                         |

### 1.9 Findings and hand-off audit

Inherited owners are copied verbatim from Appendix C; nothing is reassigned or resolved in Phase 1.

| ID   | Finding                                                                                                                                                                                                                    | Current owner                        | FIX-PLAT-007 responsibility                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------- |
| F-1  | Catalog: owner `platform`, deps `-` (extends the catalog rows)                                                                                                                                                             | Requirements governance              | recorded                                                       |
| F-2  | Requirement owner `platform/flags` is not the approved directory `platform/feature-flags`                                                                                                                                  | none                                 | D-1                                                            |
| F-3  | Storage is described three ways (a `platform.feature_flags` table, a `FEATURE_FLAG_*` environment category, and "not environment configuration"), and no requirement before FIX-MGMT-006 delivers a write path for the table | none                                 | D-2; the table owner stays to be assigned                      |
| F-4  | No source defines a flag column model, evaluation semantics, defaults or percentage bucketing                                                                                                                              | none                                 | D-3, D-4, D-5 as implementation choices                        |
| F-5  | Targeting dimensions differ across four documents                                                                                                                                                                          | none                                 | D-3                                                            |
| F-6  | AI model rollout appears both as a flag and as a separate Diagnosis & AI surface                                                                                                                                           | none                                 | not decided                                                    |
| F-7  | Experiments are owned by Intelligence and Growth while flags are described as enabling experiments                                                                                                                         | none                                 | not decided; flags gate code only                              |
| F-8  | The management flag journey has no approval or audit step, while the management security section audits "all material changes" and the requirement makes "material configuration changes" auditable                    | none                                 | not resolved; no write path here                               |
| F-9  | No canonical flag event exists; `flag_changed` is an analytics name                                                                                                                                                        | none                                 | no event                                                       |
| F-10 | The management route is `/manage/flags` while the API is `/api/v1/manage/feature-flags`                                                                                                                                    | none                                 | recorded                                                       |
| F-11 | The requirement lacks the template's "Feature Flags" section                                                                                                                                                              | none                                 | recorded                                                       |
| F-12 | "Feature-flag exposure" telemetry is required by every application specification and has no Wave 0 owner                                                                                                                 | none                                 | the resolution result carries what exposure telemetry needs    |
| F-13 | No client delivery of resolved flags is defined (no endpoint, no `PUBLIC_*` key)                                                                                                                                           | none                                 | none delivered                                                 |
| F-14 | The flag examples `AUTO_DISPATCH` and `DIY_RECOMMENDATIONS` sit next to eligibility and policy rules ("Never relax hard eligibility silently"; "DIY eligibility" is policy)                                              | none                                 | the flag only gates availability; no example flag is seeded    |
| F-15 | Initial Deployment Specification 72 lists no flag deliverable while sections 69 and 73 require one                                                                                                                         | none                                 | recorded                                                       |
| M10  | `platform.configuration_values` unowned                                                                                                                                                                                    | Requirements process                 | not used                                                       |

### 1.10 Scope

**In scope**

- `@fixora/platform-feature-flags`: `defineFlag`, the `FlagState` rule model, the `FlagSource` port,
  `resolveFlag`, the frozen `FlagResolution`, and a deterministic `createInMemoryFlagSource` on a
  test-only entry (AC-01).
- Unit, structural and negative tests, including the AC-01 rollout-without-authority test and a
  deliberate fail-open probe (AC-01, AC-03).
- Documentation: the package README, `platform/README.md`, the root README row, the one
  `.env.example` comment that says FIX-PLAT-007 adds variables if D-8 is approved, this record
  (AC-05, AC-06).
- The workspace snapshot line and the lockfile importer.

**Out of scope**

- The `platform.feature_flags` table, a migration, a PostgreSQL source and write commands (D-2).
- Environment variables or a configuration section for flag values.
- Flag administration, approval, audit of flag changes, events, exposure telemetry, caching,
  client delivery, multivariate flags, experiments, AI model rollout, a vendor service.
- Any real flag, including `AUTO_DISPATCH`, `DIY_RECOMMENDATIONS` or `AI_MODEL_V2`.

### 1.11 Design: files

| Path                                                                                                     | Action | Purpose                                                                                     |
| -------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------- |
| `platform/feature-flags/package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | create | `@fixora/platform-feature-flags`, Node.js preset; entries `.` and `./testing`; runtime dep `@fixora/shared-types` (plus `@fixora/platform-errors` only if D-6 adds a code) |
| `src/definition.ts`                                                                                      | create | `defineFlag`, `isFlagDefinition`                                                            |
| `src/state.ts`                                                                                           | create | `FlagState`, `FlagRule`, `FlagTarget`, internal strict reading                              |
| `src/source.ts`                                                                                          | create | the `FlagSource` port                                                                       |
| `src/resolve.ts`                                                                                         | create | `resolveFlag`, `FlagContext`, `FlagResolution`, the stable bucket                           |
| `src/index.ts`, `src/testing.ts`                                                                         | create | root entry; test-only `createInMemoryFlagSource`                                            |
| `src/*.test.ts`                                                                                          | create | section 1.15                                                                                |
| `scripts/validate-workspace.packages.test.mjs`                                                           | modify | one line, `'platform/feature-flags'`, after `'platform/errors'` (D-9)                       |
| `pnpm-lock.yaml`                                                                                         | modify | the new importer only                                                                       |
| `platform/README.md`, `README.md`                                                                        | modify | the `feature-flags/` row and a contract bullet; the layout row                              |
| `.env.example`                                                                                           | modify | only if D-8: the comment no longer lists feature flags among later variables               |
| `docs/requirements/wave-0/FIX-PLAT-007.md`, this record                                                  | modify | lifecycle (D-10); the record                                                                 |

### 1.12 Design: public API

**`defineFlag({ key, owner, description })`**

- Declared once by the owning domain or requirement. `key`: upper-snake-case, as the documents'
  examples (`NEW_SCOPE_CHANGE_UI`), at most 64 characters. Returns a frozen definition; a mistaken
  declaration is a `TypeError` at module load. A flag has no default value of its own: it is off
  unless a rule turns it on (D-4).

**`FlagState`** (supplied by a source)

- `{ flag: string; version: string; rules: readonly FlagRule[] }`, where
  `FlagRule = { target: FlagTarget; enabled: true; percentage?: number } | { target: FlagTarget; enabled: false }`
  and `FlagTarget = { environment?; market?; trade?; cohort? }` (D-3). A rule matches when every
  attribute it names equals the request context's attribute; attributes it does not name match
  anything. Rules are evaluated in the order the source supplies them and the first match wins, so
  no specificity rule is invented; the source orders them. `percentage` is an integer from 0 to
  100, a rollout knob and not a business threshold.

**`FlagSource`** (the port)

- `{ name; flagState(flag: string, at: Date): Promise<FlagState | undefined> }`. The source
  composed by the bootstrap; the in-memory source ships for tests only (D-2).

**`resolveFlag({ flag, context }, { source, clock? }): Promise<FlagResolution>`**

- `context: { environment, market?, trade?, cohort?, subject? }`, where `subject` is a stable
  identifier used only for percentage bucketing.
- Order: argument validation (`TypeError` for an undeclared flag or invalid context); ask the
  source once; no state, an invalid state, or a source failure resolves **off** with reason
  `no-state`, `invalid-state` or `source-unavailable` (D-4); otherwise the first matching rule
  decides: `enabled: false` is off (`rule-off`); `enabled: true` without a percentage is on
  (`rule-on`); with a percentage, the subject's stable bucket (D-5) below the percentage is on,
  otherwise off (`percentage`), and no subject is off (`no-subject`); no matching rule is off
  (`no-match`).
- Returns a frozen `FlagResolution { flag, version?, enabled, reason, evaluatedAt }`, which also
  carries what exposure telemetry needs (F-12). Nothing is cached, logged or persisted.

**Stable bucket (D-5)**

- `bucket = first 4 bytes of SHA-256("<flag>:<subject>") as an unsigned integer, mod 100`:
  deterministic per flag and subject, independent across flags, and with no randomness or clock.

### 1.13 Design: errors and authority separation

No error code is defined (D-6): resolution never throws for a data or source problem, because the
safe answer is off and the reason is recorded; only programming errors throw (`TypeError`).
Authority separation is structural and tested: `resolveFlag` returns a plain boolean-bearing
record that no `authorize` or `evaluatePolicy` input accepts; the package imports neither
`@fixora/platform-auth` nor `@fixora/platform-policy`; and the AC-01 test shows that turning a
flag on changes the code path taken while a denied authorisation stays denied.

### 1.14 Design: observability and security

No log line, metric, event, cache or audit write (D-7). Client delivery, exposure telemetry
(FIX-OBS-002) and flag administration with its audit (FIX-MGMT-006) are left to their owners. A
subject identifier is used only to compute a bucket and is not stored in the result. Flags hold no
secret and no business threshold.

### 1.15 Test matrix

| Evidence               | Proves                                                                                                                                                                                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolve.test.ts`      | **AC-01**: a test-only flag is on for market A and off for market B, so the code path changes, while a fixture `authorize` with a denying authoriser denies the same actor in both cases; percentage rollout is deterministic per subject and roughly proportional over many subjects; rule order decides; **AC-03 / off by default**: no state, invalid state, source failure, no matching rule, no subject all resolve off with their reasons; undeclared flags and invalid contexts are `TypeError`; no caching |
| `definition.test.ts`, `state.test.ts` | declaration rules; strict reading of states and rules                                                                                                                                                                                                                                 |
| `testing.test.ts`      | the in-memory source                                                                                                                                                                                                                                                                                     |
| `index.test.ts`        | exports; runtime dependencies (no auth, policy, database or config package); Node.js preset                                                                                                                                                                                                             |
| `pnpm test:architecture` | the new package passes every rule                                                                                                                                                                                                                                                                      |
| Integration, contract, E2E | not applicable under D-2 (a)                                                                                                                                                                                                                                                                         |

AC/DoD mapping: AC-01 `resolve.test.ts`; AC-02 section 1.20 and the architecture suite; AC-03 the
off-by-default tests and a Phase 2 fail-open probe; AC-04 the root checks; AC-05 the READMEs, no
configuration, contract or manifest affected, no secret; AC-06 section 2.

### 1.16 Security, privacy and failure analysis

| Risk                                   | Control                                                                                              |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A flag granting authority              | no authority input accepts a resolution; no import between the packages; AC-01 test                  |
| A missing or broken flag enabling code | off on every unknown or failing path, with the reason recorded                                      |
| Non-deterministic rollout              | stable hash per flag and subject; no randomness, no clock                                            |
| Stale state                            | nothing cached; every call asks the source                                                           |
| Data leakage                           | the subject is not kept in the result; no secrets or thresholds in flags                             |
| Browser exposure                       | Node.js preset; `ARCH_BROWSER_SERVER_IMPORT`                                                         |

### 1.17 Change impact

New workspace package (lockfile importer, workspace snapshot line); READMEs; one template comment
if D-8. No migration, table, configuration section, environment variable, Turbo change, endpoint,
event, CI, Railway or Cloudflare change. Progress report untouched on the branch.

### 1.18 Expected untouched paths

Every other package's source and tests; `platform/database/**` including migrations;
`platform/config`; `platform/auth`; `platform/policy`; `domains/**`; `contracts/**`;
`tests/architecture/**`; `turbo.json`; `pnpm-workspace.yaml`; root `package.json`; every
`apps/*/.env.example`; `docs/progress/**`; `docs/06-build/**`; `docs/execution/**`; `docs/adr/**`.

### 1.19 Open decisions requiring human approval

| #    | Decision                                                                                                                                                                                                                                                                                                                         | Recommendation                                                                                                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | Package at the approved `platform/feature-flags` (`@fixora/platform-feature-flags`), treating `platform/flags` as an ownership label                                                                                                                                                                                             | approve (FIX-PLAT-005 precedent)                                                                                                                                                                                          |
| D-2  | **Storage.** (a) resolution mechanism and `FlagSource` port only; the `platform.feature_flags` table, its write commands and the PostgreSQL source arrive with the requirement that delivers the write path; (b) add the table now as migration `0003` with a PostgreSQL source and no write path other than SQL, which needs FIX-DATA-001 to FIX-DATA-003 and real-database evidence and leaves flags changeable only by direct database edits; (c) environment variables, which contradicts "flags are not environment configuration" and cannot change at runtime | (a): it needs only the declared dependency, avoids a table no command can maintain, and follows the FIX-PLAT-006 pattern; the table's owner is recorded as open (F-3)                                                     |
| D-3  | Targeting: environment, market, trade, cohort and a percentage; exact equality per named attribute; first matching rule wins in the order the source supplies                                                                                                                                                                   | approve; no specificity rule is invented                                                                                                                                                                                 |
| D-4  | Off by default: no state, invalid state, a failing source, no matching rule and a percentage rule without a subject resolve off with a recorded reason; resolution never throws for data or source problems; an undeclared flag or invalid context is a `TypeError`                                                           | approve: off is the existing behaviour, so ambiguity never enables new code                                                                                                                                                |
| D-5  | Percentage bucketing by SHA-256 of `"<flag>:<subject>"`, first four bytes, mod 100                                                                                                                                                                                                                                                | approve                                                                                                                                                                                                                   |
| D-6  | No error code                                                                                                                                                                                                                                                                                                                    | approve; a later write path defines its own                                                                                                                                                                              |
| D-7  | No logging, metrics, events, caching, audit writes or client delivery                                                                                                                                                                                                                                                            | approve                                                                                                                                                                                                                   |
| D-8  | Correct the one `.env.example` comment that says FIX-PLAT-007 adds environment variables, which becomes inaccurate under D-2 (a); alternative: leave it and record only                                                                                                                                                         | correct it (comment only, no assignment line)                                                                                                                                                                             |
| D-9  | Add `'platform/feature-flags'` to `scripts/validate-workspace.packages.test.mjs`                                                                                                                                                                                                                                                  | approve (precedent)                                                                                                                                                                                                       |
| D-10 | Lifecycle: READY through Phases 1 to 3; DONE and the boxes only after Phase 4 approval, in the ID-first commit `FIX-PLAT-007 implement feature flag foundation`; progress report untouched                                                                                                                                       | approve (precedent)                                                                                                                                                                                                       |
| D-11 | No ADR: no vendor, technology, deployable or ownership change                                                                                                                                                                                                                                                                    | approve; selecting a third-party flag service later would need an adapter and possibly an ADR                                                                                                                            |

### 1.20 Architecture gate (prompt Phase 1 items)

| Item                    | Answer                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Files/packages          | section 1.11                                                                                                                                                 |
| Owner/boundary          | `platform/feature-flags`; flag data platform-owned, supplied through the port                                                                               |
| Data/migrations         | none under D-2 (a)                                                                                                                                           |
| HTTP/OpenAPI            | none                                                                                                                                                         |
| Events/jobs             | none                                                                                                                                                         |
| Auth/authz/policy       | none consumed or affected; flags never grant authority (Constitution 13)                                                                                    |
| Idempotency/concurrency | resolution is pure given the state, context and clock; nothing is written                                                                                   |
| Audit/observability     | no write here; the result carries what exposure telemetry needs                                                                                             |
| Failure behaviour       | off by default on every unknown or failing path, with a reason                                                                                              |
| Tests                   | section 1.15                                                                                                                                                 |
| Environment/deployment  | none                                                                                                                                                         |
| ADR/open decisions      | no ADR; D-1 to D-11                                                                                                                                          |
| Constitution check      | 3 and 30 (platform-owned, no domain import), 13 (flags distinct from policy, configuration and authority), 17.3 (no client authority), 23 (safe default), 33 |

### 1.21 Phase 1 validation (2026-10-08)

Only this record was created. `git status --short` shows it as the single untracked file;
`git diff --check` is empty; `pnpm format:check` passes; `pnpm secrets:scan` passes over 760
indexed files and the scanner's `scanContent` over this untracked record finds nothing (SEC-15);
`node scripts/progress-metrics.mjs` reports DONE 16, IN PROGRESS 0, NOT STARTED 192, BLOCKED 0,
next FIX-PLAT-007; `--check` reports exactly the two inherited `PROGRESS_REPORT_STALE` findings.
The requirement record stays READY. Nothing is staged, committed or pushed; no pull request.

### 1.22 Approved amendments (review of 2026-10-08)

| #     | Amendment                                                                                                                                                                                                                                                       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AM-1  | D-1: `platform/feature-flags`, `@fixora/platform-feature-flags`; no `platform/flags` directory; terminology follows the approved directory                                                                                                                      |
| AM-2  | D-2 option (a): the resolution mechanism and the `FlagSource` port only; no `platform.feature_flags` table, no migration `0003`, no environment-variable implementation, no database dependency; F-3 stays open                                              |
| AM-3  | D-3 to D-11 approved as proposed; D-8 corrects only the identified `.env.example` comment                                                                                                                                                                      |
| AM-4  | Flags remain release controls: nothing in the package authorises, consents or establishes safety or business policy; the package does not import or depend on the authorisation or policy packages, and the AC-01 test demonstrates independence with a local stand-in rather than a dependency |
| AM-5  | A flag declaration carries no default value; the resolver's off-by-default behaviour is the only safety rule                                                                                                                                                  |
| AM-6  | Source-supplied rule order is preserved; first match wins; no specificity algorithm                                                                                                                                                                            |
| AM-7  | Percentage evaluation is stable per flag and subject with no randomness; a percentage rule without a subject resolves off; invalid state, source failure, no matching rule and the other specified paths resolve off with an explicit reason                   |
| AM-8  | The result record is frozen and carries the exposure information of the plan; no telemetry pipeline, persistence, write command, client delivery, event, audit, cache, logging or error code                                                                  |
| AM-9  | The Phase 2 fail-open probe shows that a changed implementation cannot turn an invalid or missing state into `enabled` without a test failing                                                                                                                  |
| AM-10 | F-1 to F-15 stay recorded with no invented owner; F-4, F-5, F-8, F-12, F-13 and F-15 are not resolved by new governance, targeting, telemetry or delivery semantics; requirement READY; progress report untouched; stop after Phase 2                           |

## 2. Phase 2 Implementation Record (2026-10-08)

Implemented on `req/FIX-PLAT-007` from `main` `296b011` under section 1.22. Verification ran on
Windows with LF checkouts, pnpm 12.6.0 and Node v24.21.0.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/feature-flags/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | `@fixora/platform-feature-flags`: Node.js preset; entries `.` and `./testing`; runtime dependency `@fixora/shared-types` only |
| `src/definition.ts` | `defineFlag`, `isFlagDefinition`, `MAX_FLAG_KEY_LENGTH` (64), `FlagDefinition`; a declaration carrying `default`, `defaultValue` or `enabled` is refused (AM-5) |
| `src/state.ts` | `TARGET_ATTRIBUTES` (`environment`, `market`, `trade`, `cohort`), `FlagTarget`, `FlagRule`, `FlagState`; internal strict `readFlagState` that never throws |
| `src/source.ts` | the `FlagSource` port |
| `src/resolve.ts` | `resolveFlag`, `rolloutBucket`, `RESOLUTION_REASONS`, `FlagContext`, `FlagResolution` |
| `src/index.ts`, `src/testing.ts` | root entry (7 runtime exports); test-only `createInMemoryFlagSource` |
| `src/*.test.ts` (five files) | 28 tests (section 2.4) |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `.env.example` | D-8: the comment no longer lists feature flags among later variables; comment only, no assignment line |
| `scripts/validate-workspace.packages.test.mjs` | one line, `'platform/feature-flags'`, after `'platform/errors'` |
| `pnpm-lock.yaml` | the `platform/feature-flags` importer only (+28 lines) |
| `platform/README.md` | the `feature-flags/` row and a "Release control through `@fixora/platform-feature-flags`" contract bullet |
| `README.md` | the `platform/` layout row adds FIX-PLAT-007; the remaining lines of the change are Prettier table padding |

Untouched: migrations (still `0001`, `0002`) and every database test; `platform/auth`,
`platform/policy`, `platform/audit`, `platform/config`; `domains/**`; the architecture suite;
`turbo.json`; every environment variable; the requirement record (READY); historical
implementation records; the progress report and tooling.

### 2.3 Design as built

As section 1.12 with the amendments of section 1.22. `resolveFlag` validates its arguments
(`TypeError` before the source is asked), asks the source once at the clock's time, and resolves
off with an explicit reason on a source throw or rejection (`source-unavailable`), no state
(`no-state`) and a state that is not exactly a valid state of the flag (`invalid-state`). Otherwise
the first rule, in the order the source supplied, whose every named attribute equals the context
decides: `rule-off`, `rule-on`, or for a percentage rule `percentage` when a subject is present
(on when `rolloutBucket` is below the percentage) and `no-subject` (off) when it is not; no match
is `no-match`, with the version. The bucket is SHA-256 of `flag:subject`, first four bytes modulo
100, with no randomness. The frozen `FlagResolution` carries `flag`, `version` when a valid state
was read, `enabled`, `reason` and `evaluatedAt`, never the subject. Nothing is cached, persisted,
logged, emitted or audited; no error code is defined.

AM-4: the package imports neither `@fixora/platform-auth` nor `@fixora/platform-policy`, and
`index.test.ts` asserts that neither (nor `-database`, nor `-config`) is a dependency. The AC-01
test demonstrates independence with a local stand-in authorisation function that takes no flag
input.

### 2.4 Tests and the fail-open probe

`@fixora/platform-feature-flags`: 5 files, 28 tests, all passing:

- `resolve.test.ts` 15:
  - AC-01: a handler's code path varies by market while the stand-in authority is identical in
    both markets, for both an allowed and a denied actor; the frozen resolution record.
  - Targeting on all four attributes, and first-match source order with no specificity.
  - Percentage: a stable bucket in 0..99, independent across flags; on exactly when the bucket is
    below the percentage, with repeat stability over 1000 subjects; 0 and 100 percent; no subject
    resolves off.
  - AC-03: off for no state, a source rejection and a synchronous throw, fifteen malformed states
    (including a hostile proxy), and no rule or no matching rule; the reason list.
  - Programming errors are a `TypeError` before any lookup; no caching, so a rollback applies at
    once.
- `definition.test.ts` 3, `state.test.ts` 2, `testing.test.ts` 3, `index.test.ts` 5.

No integration, contract or E2E test applies.

One test fixture was corrected during implementation: a hostile proxy whose `get` trap also threw
on `then` made `Promise.resolve` reject, so the case resolved `source-unavailable` (off, and
correct) rather than reaching the state reader. The trap now leaves `then` alone, and the case
resolves `invalid-state`.

Fail-open probe (AM-9), each edit restored and proven byte-identical by SHA-256 (`6bac783330dfc52c5193489498dd97afa63898292db6068496a8f4b8ea7256cb` before and after):

- making no state and invalid state resolve `enabled` failed 2 tests;
- making a source failure resolve `enabled` failed 1 test.

A changed implementation cannot turn a missing, invalid or unreachable state into `enabled` without a test failing.

### 2.5 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm install` | lockfile gains the `platform/feature-flags` importer only |
| `pnpm lint` | passed: validator 34 rules / 41 packages / 0 findings; `secrets:scan` OK (760 indexed files); 48 tasks |
| untracked/modified secret check | `scanContent` over the 23 untracked or modified files: 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 46 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 806 package tests, 805 passing; `@fixora/platform-feature-flags` 28 of 28; the one failure is the pre-existing Windows-only `resolve.test.ts` |
| `pnpm test:architecture` | passed, 13 of 13 |
| `pnpm exec turbo run build --force` | passed, 39 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: 2 migrations (`0001..0002`), unchanged |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` / `--check` | DONE 16, next FIX-PLAT-007; exactly the two inherited `PROGRESS_REPORT_STALE` findings |

Findings F-1 to F-15 stand as recorded in section 1.9, with no owner invented; F-3 (the flag store)
and F-4, F-5, F-8, F-12, F-13 and F-15 remain open, and nothing here creates governance,
targeting, telemetry or delivery semantics for them (AM-10).

### 2.6 Lifecycle and git state

Requirement record READY; 0 of 11 boxes ticked. Branch `req/FIX-PLAT-007` at `296b011`, no commit.
Modified: five tracked files (51 insertions, 13 deletions). Untracked: `platform/feature-flags/`
(17 files) and this record. Nothing staged, committed or pushed; no pull request. Stopped before
Phase 3.

### 2.7 Phase 3 verification (2026-10-08)

Phase 2 was approved without changes, including the hostile-proxy fixture correction and the root
README table padding. Under D-2 (a) there is no persistence, HTTP or event boundary, so no database
or container was used. The checks below were run afresh rather than copied from Phase 2.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed |
| `pnpm lint` | passed: validator 34 rules / 41 packages / 0 findings; `secrets:scan` OK (760 indexed files); 48 tasks |
| untracked/modified secret check | `scanContent` over the 23 untracked or modified files: 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 46 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 806 package tests, 805 passing; `@fixora/platform-feature-flags` 28 of 28; the one failure is the pre-existing Windows-only `resolve.test.ts` of `tests/architecture` |
| `pnpm test:architecture` | passed, 13 of 13 |
| `pnpm exec turbo run build --force` | passed, 39 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm exec turbo run db:validate --force` | passed: 2 migrations (`0001..0002`), unchanged |
| `pnpm test:integration` (root, no `DATABASE_URL`) | `@fixora/platform-feature-flags` defines no integration task; the audit and database suites fail closed by design, as before |
| `pnpm test:contract`, `pnpm test:e2e` | no package defines either task |
| `pnpm contracts:validate`, `pnpm events:validate` | do not exist yet (`Command not found`) |
| boundary search of `platform/feature-flags/src` (non-test) | imports only `@fixora/shared-types` and `node:crypto`; no `pg`, `@fixora/platform-auth`, `-policy`, `-database`, `-config`, `-audit`, `-observability` or domain; no `process.env`, `console`, timer, `fetch` or randomness |
| root README, whitespace-insensitive diff | 2 lines: the `platform/` row and its table separator; the rest is padding |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` / `--check` | DONE 16, next FIX-PLAT-007; exactly the two inherited `PROGRESS_REPORT_STALE` findings |

**Verbose package run.** `@fixora/platform-feature-flags` passes 28 of 28 across five files:
`resolve.test.ts` 15, `definition.test.ts` 3, `state.test.ts` 2, `testing.test.ts` 3,
`index.test.ts` 5.

**Evidence by review item.**

1. **AC-01: targeting and independence from authorisation.**
   - The code path varies by market while the stand-in authority is identical for an allowed and a
     denied actor.
   - A rule matches only when every attribute it names equals the context.
   - `index.test.ts` asserts that no authorisation, policy, database or configuration package is a
     dependency.
2. **Off by default.** Every one of these resolves off with an explicit reason:
   - no state (`no-state`);
   - a rejection or a synchronous throw from the source (`source-unavailable`);
   - fifteen malformed states, including a hostile proxy (`invalid-state`);
   - no rules, or no matching rule (`no-match`, with the version);
   - a percentage rule with no subject (`no-subject`).

   A declaration carrying a default is refused.
3. **Deterministic bucketing.** The bucket is stable, falls in 0..99 and is independent across
   flags. Over 1000 subjects, the result is on exactly when the bucket is below the percentage, and
   the same on every repeat. 0 percent is always off and 100 percent always on.
4. **Source order.** With the same rules in two orders, the first match wins each time (`rule-off`,
   then `rule-on`); no specificity is applied.
5. **Frozen result.** The resolution is frozen and its keys exclude the subject.

**Fail-open probes, re-run afresh.** Each edit was made on its own, then restored and proven
byte-identical by SHA-256 (`6bac783330dfc52c5193489498dd97afa63898292db6068496a8f4b8ea7256cb`
before and after). Afterwards 28 of 28 passed.

| Probe | Result |
| --- | --- |
| no state resolves `enabled` | 1 test failed |
| invalid state resolves `enabled` | 1 test failed |
| source failure resolves `enabled` | 1 test failed |
| percentage with no subject resolves `enabled` | 1 test failed |

**Consumer check.** A scratch script outside the repository imported the built
`platform/feature-flags/dist` (`index.js` and `testing.js`) as a consumer would, and passed 17 of 17
checks:

- market targeting and all-attribute matching, with stand-in authority unchanged;
- every off path;
- refusal of a default;
- the bucket recomputed independently from the documented formula (SHA-256 of `flag:subject`, first
  four bytes modulo 100), equal for 2000 subjects, with repeatable percentage decisions;
- first match in both rule orders;
- a frozen, immutable result whose keys and serialisation carry no trace of the subject.

**Lifecycle and git state.**

- Findings: F-1 to F-15 stand as recorded in section 1.9, with no owner invented; F-3 and F-4, F-5,
  F-8, F-12, F-13 and F-15 remain open.
- Requirement record: READY, 0 of 11 boxes ticked.
- Branch: `req/FIX-PLAT-007` at `296b011`, no commit.
- Modified: five tracked files (51 insertions, 13 deletions).
- Untracked: `platform/feature-flags/` (17 files) and this record.
- Nothing is staged, committed or pushed, and there is no pull request.

Stopped before Phase 4.
