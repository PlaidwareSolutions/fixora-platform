# FIX-PLAT-010 - Phase 1 Plan and Implementation Record (feature flag store and governed write path)

**Requirement:** `docs/requirements/wave-9/FIX-PLAT-010.md` (Wave 9, unnumbered row before sequence 13; approved with W9-C4, founder round 27). Review tier **HIGH**: staff authority, a second-person rule, a permission migration, a new platform table that every flagged code path reads, and the API and worker bootstraps.
**Branch / worktree:** `worktree-agent-a5126ca0bd2e83d77`, from `main` at `2fc62d22`. Not pushed; no pull request (the lead pushes).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, adopted and built at once. No founder, legal or commercial value is set: no flag is declared, no state is stored, no new role exists.
**Authority:** founder round 27 (`docs/01-business/founder-decisions/founder-round-27.md`): OD-W9-01 A (the store) and question 7 (a second staff member, different from the proposer, approves every flag change); OD-W9-18 A as adopted (`platform_admin` only, `ops_agent` holds no flag permission, an audit row with reason and expected version per change, rollback as a new version, no canonical event); OD-W8-24 A (power actions); Architecture Constitution section 13; Initial Deployment Specification section 38 ("initial flags can live in PostgreSQL with cached reads"); Data Architecture section 3 (`platform.feature_flags`); ADR-0011 T1, P1; ADR-0012 R11, R12; ADR-0014 decision 3 and its amendment of 2026-11-07 (staff session rules); FIX-API-004 (`VERSION_CONFLICT`); precedents: FIX-PLAT-007 (the resolver, D-3 targeting, D-4 off on failure, findings F-3 and F-8 to F-10), FIX-ID-009 (staff role change: propose, then approve or decline by a second person, migration `0103`), FIX-PLAT-009 (a platform migration with a separate identity permission migration), FIX-ENG-002 (an expected version that is absent for a first version).

## 1. Understanding

FIX-PLAT-007 built `resolveFlag` over a `FlagSource` port, with no store: every flag resolves off. This requirement adds the store, a PostgreSQL `FlagSource` the API and worker bootstraps compose, and the governed write path a Management screen (FIX-MGMT-006) will call. A change is proposed by one `platform_admin` against the version they read, with a reason, and applied only when a second `platform_admin` approves it. A rollback is a new version carrying the previous version's rules. No screen, event or client delivery is built.

### 1.1 Facts from the code (base `2fc62d22`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | A state is `{ flag, version, rules }`; a rule targets only `environment`, `market`, `trade`, `cohort`, with an optional integer percentage 0 to 100 on an enabled rule; at most 1000 rules; the resolver reads a state strictly and resolves off on anything else | `platform/feature-flags/src/state.ts`, `resolve.ts` | The store keeps exactly that shape; the rule reader is reused for writes (`readFlagRules`) and repeated as a database CHECK (D-3) |
| F2 | `defineFlag` refuses any default; no flag is declared anywhere in the applications | `platform/feature-flags/src/define.ts`; `apps/*` | A catalog of declared flags is needed and is empty today (D-5); nothing resolves differently on deploy |
| F3 | The staff role change is proposed, then approved or declined by another person; propose and approve are power actions, decline is not; routes `/role-change-requests/{requestId}/approve` and `/decline`; a CHECK refuses an approver equal to the proposer | `domains/customer-identity/.../role-change.ts`, migration `0103`, `apps/api/src/staff-routes.test.ts` | The same shape here (D-6, D-10, D-12) |
| F4 | `staffAccess` requires two factor kinds and the 8-hour staff session; `{ powerAction: true }` adds a sign-in within 15 minutes; `POWER_ACTIONS` is pinned and is the founder's list, grown under OD-W8-24 A with the founder told | `apps/api/src/http/staff-access.ts`, `staff-routes.test.ts` | Propose and approve are added (OD-PLAT-010-01, told) |
| F5 | Only Customer & Identity writes identity rows | ADR-0012 R11; FIX-PLAT-009 migrations `0083`/`0084` | Two migrations: `0105` (platform) and `0106` (customer-identity) (D-14) |
| F6 | `recordAuditEvent` writes one row in the caller's transaction and needs a correlation from `runWithContext` | `platform/audit/src/record.ts` | Each command writes its audit row in its own transaction (D-6) |
| F7 | The API contract test treats an operation as versioned when `expected_version` is required, and the first version of a message template omits it | `apps/api/src/api.contract.test.ts`; FIX-ENG-002 | `expected_version` is optional (absent: the flag has no state) and otherwise 1 or more (D-7) |
| F8 | The response-schema checker of the contract test does not implement `oneOf` | `apps/api/src/api.contract.test.ts` | The open rollout is a list of at most one (`open_rollouts`), not a nullable `oneOf` (D-11) |
| F9 | Request-time reads that serve another concern run on the decision pool | ADR-0011 T1, P1; `apps/api/src/bootstrap.ts` | The flag source reads on `decisionDatabase` (D-4) |
| F10 | `db:validate` requires contiguous versions; `main` ends at `0104` | `platform/database/src/migrations/validate.ts` | `0105` and `0106`, contiguous on this branch; renumbered by the lead at merge if needed |
| F11 | No system actor writes flags; every step is a staff user | `platform/audit` actor registry | No system-actor registry change |

## 2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| D-1 | **Where the store lives** | A second entry `@fixora/platform-feature-flags/store` in the existing package (tables, commands, reads, the PostgreSQL source). The root entry stays dependency-light (`@fixora/shared-types` only) so any package can declare and resolve a flag; `./store` adds `platform-database`, `platform-audit`, `platform-errors`. It authorises nothing | A new package (one concept split in two); the store in `apps/api` (the worker needs the source too) |
| D-2 | **State table** | `platform.feature_flags (flag, version, rules, rollout_id, created_at)`, primary key `(flag, version)`; append-only and gap-free by trigger (`feature_flags_append_only`, `feature_flags_version_sequence`); a composite foreign key `(rollout_id, flag, version)` to the rollout's `(id, flag, applied_version)`, so no state exists that a second person did not approve. The current state is the highest version | A mutable single row per flag (no history, no rollback); a history table beside a current row (two truths) |
| D-3 | **Rollout table and targeting** | `platform.feature_flag_rollouts`: kind `CHANGE`/`ROLLBACK`, `base_version`, `rules`, `restores_version`, status `PROPOSED`/`APPROVED`/`DECLINED`, proposer, decider, `applied_version`. CHECKs: decided fields only on a decision, second person (`decided_by <> proposed_by` on approval), applied version only on approval, rollback names what it restores; one open rollout per flag (partial unique index); a guard trigger refuses delete, identity changes and a second decision. `platform.feature_flag_rules_valid(jsonb)` repeats F1 as a CHECK, so the five dimensions hold even for a write that bypasses the code. No free text: the reason is the audit row's | Rules checked only in code; a reason column (free text kept twice) |
| D-4 | **PostgreSQL source** | `createPostgresFlagSource({ database, catalog })`, composed on the decision pool by both bootstraps: an undeclared flag is `undefined` with no read; a success is cached for `FLAG_CACHE_TTL_MS` (30 s, an implementation bound); a failure throws and is never cached, so `resolveFlag` answers off (`source-unavailable`, FIX-PLAT-007 D-4); concurrent lookups of one flag share one read | No cache (a read per flagged request); caching failures (an outage outlives itself); a notification-driven cache (not needed at 30 s) |
| D-5 | **Only declared flags** | `createFlagCatalog(definitions)`: only `defineFlag` results, no duplicate key, key order. Each bootstrap builds it from its own `flag-definitions.ts` (empty today) before anything opens. Commands refuse an undeclared key (`FEATURE_FLAG_NOT_DECLARED`); the source and the list never read one. A state of a key no package declares is never listed or resolved | Storing any key (states for flags no code reads); a database list of flags (two declarations) |
| D-6 | **Second person** | `proposeFlagRollout` records a PROPOSED rollout; `approveFlagRollout` by a different user applies it as `base_version + 1`; `declineFlagRollout` closes it (the proposer may withdraw). Each command takes the caller's transaction, serialises per flag with `pg_advisory_xact_lock`, and writes one audit row (`platform.feature_flag.propose`/`.approve`/`.decline`, resource `feature_flag_rollout`, the reason, the expected and applied versions, the rule count and a SHA-256 of the canonical rules) | Self-approval with a delay; approval by any staff role |
| D-7 | **Expected version and reason** | `expected_version` is the version read, 1 or more; absent only when the flag has no state (F7). A stale one is `VERSION_CONFLICT` with `details.current_version`; it is checked again at approval (a flag that moved after the proposal is refused, the rollout stays PROPOSED for a decline). A reason is required on each step: non-blank, at most 1000 characters, no control characters | `expected_version: 0` for a first version (refused by the contract test's versioned rule); checking only at proposal |
| D-8 | **Rollback** | A ROLLBACK rollout copies the rules of version `current - 1` and, once approved, is version `current + 1` (OD-W9-18 A, OD-W8-22). With fewer than two versions it is `FEATURE_FLAG_TRANSITION_NOT_ALLOWED` | Deleting the newest version; rollback to an arbitrary version (not asked; can be added) |
| D-9 | **Error codes** | `FEATURE_FLAG_REQUEST_INVALID` 400, `FEATURE_FLAG_REASON_REQUIRED` 422, `FEATURE_FLAG_NOT_DECLARED` 404, `FEATURE_FLAG_ROLLOUT_NOT_FOUND` 404, `FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED` 409, `FEATURE_FLAG_SECOND_PERSON_REQUIRED` 409, `FEATURE_FLAG_TRANSITION_NOT_ALLOWED` 409, plus `VERSION_CONFLICT`. A unique or guard violation that a race reaches is translated to the same codes | Generic `CONFLICT` codes |
| D-10 | **Authorization** | Three permissions bound to no resource type: `feature-flag.read`, `feature-flag.propose`, `feature-flag.decide`, declared in `apps/api` (owner `FIX-PLAT-010`), seeded by `0106` and linked to `platform_admin` only (`ops_agent` and every customer role hold none). All four routes declare `staffAccess`; propose and approve are power actions (OD-W8-24 A; registered as OD-PLAT-010-01, founder told); decline is not | One key for all; `ops_agent` reading the list (not decided) |
| D-11 | **Staff list** | `createFlagReads().listFeatureFlags()`: every declared flag in key order with owner, description, version (0 when none), rules, `updated_at` and `open_rollouts` (at most one; F8). One read-only transaction on the request pool. Not audited: it holds no personal data | An audited read (nothing personal is shown) |
| D-12 | **Routes and composition** | `GET /api/v1/manage/feature-flags` (`listFeatureFlags`), `POST .../{flagKey}/rollouts` (`proposeFeatureFlagRollout`, the specification's `{id}`: a flag's identifier is its key), `POST .../{flagKey}/rollouts/{rolloutId}/approve` and `/decline` (named as the role change's). Mutations are idempotent and run in the request transaction. Composed in `apps/api/src/composition/feature-flags.ts`; the bootstrap log line gains `declared_flags` and `flag_source` | `/manage/flags` (the screen path, F-10); a PATCH on the flag (no second person) |
| D-13 | **Retention** | Neither table is registered with `platform/retention`: they are the flag history, as audit and policy records are; a contract test asserts it | A retention period (none decided; OD-W9-21 covers Wave 9 records) |
| D-14 | **Migrations** | Two files, `0105` (owner `platform`: the tables, guards, function) and `0106` (owner `customer-identity`: the permissions), as FIX-PLAT-009 did, because R11 forbids a platform migration from writing identity rows. Expand-only, no rows in `0105` | One file (asked "preferably", but it would write identity rows from a platform migration) |
| D-15 | **No event, no delivery** | No canonical flag event (OD-W9-18 A: the audit row suffices); no client delivery of resolved flags (F-13 stays open) | `FEATURE_FLAG_CHANGED` (option B, not adopted) |

## 3. Test matrix

| Criterion | Test | Where |
| --- | --- | --- |
| AC-1: a `platform_admin` proposes a change with an expected version and a reason; it applies only when approved | propose then approve: version 1, resolved on by the source, two audit rows with reason and versions; listed with its version | `platform/feature-flags/src/store/store.integration.test.ts` "propose then approve"; `apps/api/src/feature-flags.integration.test.ts` "AC-1, AC-2" |
| AC-2: a second person, never the proposer, approves | the proposer's approve is `FEATURE_FLAG_SECOND_PERSON_REQUIRED` (command) and the CHECK refuses it in the table; a second admin's approve succeeds | store "second person"; API "AC-1, AC-2" |
| AC-3: a stale expected version is refused | `VERSION_CONFLICT` with `current_version`, at proposal and at approval; nothing written | store "expected version"; API "AC-3" |
| AC-4: only `platform_admin` | anonymous 401; no role, homeowner, `ops_agent` 403 on all four routes; nothing written; one factor kind refused everywhere; an old sign-in refused on propose and approve only | API "AC-4" (two tests) |
| Rollback as a new version | rollback restores version 1's rules as version 3; refused with one version | store "rollback"; API "rollback ... decline" |
| Declared only; no default stored | an undeclared key `FEATURE_FLAG_NOT_DECLARED` and never read; no row after migration; no default column | store "only declared flags", "no default is stored"; `catalog.test.ts`; `store.test.ts` source test |
| Five dimensions | a `community` target, a percentage above 100 or not an integer, and a percentage on a disabled rule refused by code and CHECK | store "targeting"; API "only declared flags; the path grammar and the five targeting dimensions" |
| Append-only, decided once, one open rollout | guard triggers and the partial unique index | store "versions are append-only", "decline", "one open rollout" |
| Source behaviour | cached for its time, one shared read, failure resolves off and is not cached | store "the source caches"; `store.test.ts` "never reads an undeclared flag, never caches a failure" |
| Statement scope | every statement touches only the two tables; no domain or auth import | `store.test.ts` |
| Seed and matrix | the three keys exist, only `platform_admin` holds them, `ops_agent` holds no `feature-flag.` key | `seeds.integration.test.ts`; `authorization-matrix.integration.test.ts` |
| Contract and staff pins | four operations, error codes, power actions | `api.contract.test.ts`, `staff-routes.test.ts`, `contracts:validate` |
| Retention | flag tables unregistered | `platform/retention/src/registry.contract.test.ts` |

## 4. Open decisions, gaps and hand-offs

Registered in `docs/execution/wave-9/founder-decisions-needed.md`, section 5.

- **OD-PLAT-010-01 (owner; told under OD-W8-24 A):** propose and approve are power actions. Built as A.
- **G-PLAT-010-1 (engineering):** the approval does not re-check that the proposer still holds `feature-flag.propose` (the role change does, FIX-ID-009 m-2). The platform package may not read identity tables; closing it needs an identity port composed by `apps/api`. No founder decision.
- **Hand-off to FIX-MGMT-006:** the screen calls the four routes; the list's `open_rollouts` holds the rollout to approve or decline; a 409 `VERSION_CONFLICT` carries `current_version` for a reload.
- **Hand-off to any flag owner:** declare the flag with `defineFlag` and add it to `apps/api/src/flag-definitions.ts` and/or `apps/worker/src/flag-definitions.ts`; it resolves off until a rollout is approved.

## 5. Out of scope

The Management screen (FIX-MGMT-006). Client delivery of resolved flags (FIX-PLAT-007 F-13). A flag event. AI rollout (FIX-DIAG-011). Any real flag. Exposure telemetry.

## 6. Implementation record

Built on `worktree-agent-a5126ca0bd2e83d77` from `2fc62d22`, not pushed. Every decision of section 2 was built as written.

### What changed

- **`platform/feature-flags`**: `catalog.ts` (new); `state.ts` exports `MAX_FLAG_RULES` and `readFlagRules`; `store.ts` entry and `store/` (`errors.ts`, `repository.ts`, `commands.ts`, `reads.ts`, `postgres-source.ts`, unit and integration tests); `package.json` exports `./store`, new dependencies, `test:integration`; integration vitest config; README.
- **Migrations**: `0105_platform-feature-flags.sql` (owner `platform`), `0106_identity-feature-flag-permissions.sql` (owner `customer-identity`); `platform/database/src/testing.ts` bundled tables and functions.
- **`apps/api`**: `routes/feature-flags.ts`, `composition/feature-flags.ts`, `flag-definitions.ts` (new); `ApiDomains.featureFlags`; bootstrap builds the catalog first and composes the source on the decision pool; test harnesses; `feature-flags.integration.test.ts` (new); contract catalog, matrix and pins.
- **`apps/worker`**: `flag-definitions.ts` (new); bootstrap builds the catalog and composes the source after the migration gate.
- **Contract**: four operations and six schemas in `contracts/api/openapi.yaml`; generated artefacts and `@fixora/api-client` regenerated.
- **Customer & Identity**: seed test forbids `feature-flag.` for `ops_agent`; repository pins.
- **Retention**: contract test asserts the flag tables are unregistered.
- **Docs**: OD-PLAT-010-01 and G-PLAT-010-1 registered; dated amendment of the API & Contract Specification section 18; the requirement IN PROGRESS. `pnpm-lock.yaml` importer entries edited offline (`pnpm install --frozen-lockfile` passes).

### Pinned inventories moved

| Pin | Where | Old | New |
| --- | --- | ---: | ---: |
| API routes | `apps/api/src/pins/routes.txt` | 306 | 310 |
| Staff routes under `/manage` | `apps/api/src/pins/staff-routes.txt` | 131 | 135 |
| Founder power actions | `POWER_ACTIONS`, `apps/api/src/staff-routes.test.ts` | 30 | 32 |
| Permission keys | `domains/customer-identity/.../pins/permission-keys.txt` | 180 | 183 |
| Role-permission links (`platform_admin`) | `.../pins/role-permission-links.txt` | 201 (115) | 204 (118) |
| Bundled migration tables and functions | `platform/database/src/testing.ts` | | + 2 tables, + 3 functions |
| Platform-role matrix | `authorization-matrix.integration.test.ts` | | + the three keys for `platform_admin` |

### Break-by-hand (scripted edit, named test run, file restored and hash checked)

| # | Mutation | Failed as expected |
| --- | --- | --- |
| B1 | approve's proposer check removed (`commands.ts`) | store "second person" (database error instead of `FEATURE_FLAG_SECOND_PERSON_REQUIRED`) |
| B2 | `feature_flag_rollouts_second_person_check` made `CHECK (true)` | store "second person" (the table accepted a self-approval) |
| B3 | propose's expected-version check removed | store "expected version" (stale proposal accepted) |
| B4 | `community` allowed by `feature_flag_rules_valid` | store "targeting" (the table accepted it) |
| B5 | `0106` also links the keys to `ops_agent` | API "AC-4: anonymous, no role, homeowner and ops_agent" (200 instead of 403) |
| B6 | `{ powerAction: true }` removed from approve | `staff-routes.test.ts` "exactly the founder power actions" |
| B7 | propose's declared-flag check removed | store "only declared flags" |
| B8 | the source's declared-flag check removed | `store.test.ts` source test (an undeclared flag was read) |
| B9 | the source caches a failure as no state | `store.test.ts` source test (resolved instead of rejecting) |
| B10 | the append-only guard disabled | store "versions are append-only" |
| B11 | the version-sequence guard disabled | store "versions are append-only" |

After B5 the unmutated API flag, authorization-matrix and seed suites were rerun and pass; `git status` showed only the intended changes.

### Validation (on this branch, local PostgreSQL and Redis)

| Gate | Result |
| --- | --- |
| `platform/feature-flags` unit / integration | 37 passed (7 files) / 14 passed |
| `apps/api` unit and contract | 1393 passed (64 files) |
| `apps/api` integration: `feature-flags`, `authorization-matrix`, `platform-records`, `bootstrap` | 6 passed; 19 passed (3 files) |
| `apps/worker` unit / `bootstrap.integration` | 102 passed (15 files) / 7 passed |
| `platform/database` unit / `migrations-gate.integration` | 407 passed (25 files) / 11 passed |
| `platform/retention` | 82 passed (9 files) |
| Customer & Identity `seeds.integration` | 6 passed |
| `turbo test` for `api-client` and `domain-customer-identity` (with dependencies) | 21 tasks successful |
| lint and typecheck (feature-flags, api, worker, database, customer-identity, retention, api-client) | 54 tasks successful |
| `pnpm format:check` | clean |
| `pnpm run db:validate` | OK, 106 migrations |
| `pnpm run contracts:validate` | OK |
| `pnpm test:architecture` | 36 passed |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `node --test scripts/*.test.mjs` | 303 passed before the status line changed; after it, 302 passed and 1 failed: `progress-metrics.test.mjs` "the committed report agrees with a fresh computation" (`PROGRESS_STATUS_MISMATCH`: FIX-PLAT-010 is now IN PROGRESS and the report is not synced). The builder may not edit `docs/progress/**`; the lead runs `node scripts/reconcile.mjs --sync` |
| `check-planning-docs.mjs` | OK (232 files) |

Not run: the other `apps/api` and domain integration suites and the e2e suites (targeted runs only, by the builder rule).

### Known limits

- A change reaches every process within `FLAG_CACHE_TTL_MS` (30 s) of its approval, not at once.
- G-PLAT-010-1 (section 4).

### Migration numbering

`main` ends at `0104`; `0105` and `0106` are contiguous on this branch and `db:validate` passes. If another lane merges a migration first, the lead renames both files and their header lines at merge.
