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
| F5 | Only Customer & Identity writes identity rows | ADR-0012 R11; FIX-PLAT-009 migrations `0083`/`0084` | Two migrations: `0106` (platform) and `0107` (customer-identity) after the review-round renumbering (D-14) |
| F6 | `recordAuditEvent` writes one row in the caller's transaction and needs a correlation from `runWithContext` | `platform/audit/src/record.ts` | Each command writes its audit row in its own transaction (D-6) |
| F7 | The API contract test treats an operation as versioned when `expected_version` is required, and the first version of a message template omits it | `apps/api/src/api.contract.test.ts`; FIX-ENG-002 | `expected_version` is optional (absent: the flag has no state) and otherwise 1 or more (D-7) |
| F8 | The response-schema checker of the contract test does not implement `oneOf` | `apps/api/src/api.contract.test.ts` | The open rollout is a list of at most one (`open_rollouts`), not a nullable `oneOf` (D-11) |
| F9 | Request-time reads that serve another concern run on the decision pool | ADR-0011 T1, P1; `apps/api/src/bootstrap.ts` | The flag source reads on `decisionDatabase` (D-4) |
| F10 | `db:validate` requires contiguous versions; `main` ends at `0104` | `platform/database/src/migrations/validate.ts` | Built as `0105`/`0106`; renumbered `0106`/`0107` when `main` took `0105` during review (section 6, Migration numbering) |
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
| D-8 | **Rollback** | A ROLLBACK rollout copies the rules of version `current - 1` and, once approved, is version `current + 1` (OD-W9-18 A, OD-W8-22). With fewer than two versions it is `FEATURE_FLAG_TRANSITION_NOT_ALLOWED`. A rollback always restores `current - 1`, whatever that version was: rolling back a rollback therefore re-applies the rules the first rollback replaced (an undo of the undo), and never walks further back. To return to an older version, propose a change with that version's rules | Deleting the newest version; rollback to an arbitrary version (not asked; can be added) |
| D-9 | **Error codes** | `FEATURE_FLAG_REQUEST_INVALID` 400, `FEATURE_FLAG_REASON_REQUIRED` 422, `FEATURE_FLAG_NOT_DECLARED` 404, `FEATURE_FLAG_ROLLOUT_NOT_FOUND` 404, `FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED` 409, `FEATURE_FLAG_SECOND_PERSON_REQUIRED` 409, `FEATURE_FLAG_TRANSITION_NOT_ALLOWED` 409, plus `VERSION_CONFLICT`. A unique or guard violation that a race reaches is translated to the same codes | Generic `CONFLICT` codes |
| D-10 | **Authorization** | Three permissions bound to no resource type: `feature-flag.read`, `feature-flag.propose`, `feature-flag.decide`, declared in `apps/api` (owner `FIX-PLAT-010`), seeded by `0106` and linked to `platform_admin` only (`ops_agent` and every customer role hold none). All four routes declare `staffAccess`; propose and approve are power actions (OD-W8-24 A; registered as OD-PLAT-010-01, founder told); decline is not | One key for all; `ops_agent` reading the list (not decided) |
| D-11 | **Staff list** | `createFlagReads().listFeatureFlags()`: every declared flag in key order with owner, description, version (0 when none), rules, `updated_at` and `open_rollouts` (at most one; F8). One transaction on the request pool that runs SELECTs only (the database package has no READ ONLY mode; nothing is written). Not audited: it holds no personal data | An audited read (nothing personal is shown) |
| D-12 | **Routes and composition** | `GET /api/v1/manage/feature-flags` (`listFeatureFlags`), `POST .../{flagKey}/rollouts` (`proposeFeatureFlagRollout`, the specification's `{id}`: a flag's identifier is its key), `POST .../{flagKey}/rollouts/{rolloutId}/approve` and `/decline` (named as the role change's). Mutations are idempotent and run in the request transaction. Composed in `apps/api/src/composition/feature-flags.ts`; the bootstrap log line gains `declared_flags` and `flag_source` | `/manage/flags` (the screen path, F-10); a PATCH on the flag (no second person) |
| D-13 | **Retention** | Neither table is registered with `platform/retention`: they are the flag history, as audit and policy records are; a contract test asserts it | A retention period (none decided; OD-W9-21 covers Wave 9 records) |
| D-14 | **Migrations** | Two files, `0106` (owner `platform`: the tables, guards, function) and `0107` (owner `customer-identity`: the permissions; first numbered `0105`/`0106`), as FIX-PLAT-009 did, because R11 forbids a platform migration from writing identity rows. Expand-only, no rows in `0105` | One file (asked "preferably", but it would write identity rows from a platform migration) |
| D-15 | **No event, no delivery** | No canonical flag event (OD-W9-18 A: the audit row suffices); no client delivery of resolved flags (F-13 stays open) | `FEATURE_FLAG_CHANGED` (option B, not adopted) |
| D-16 | **Eligibility at approval (review item 1; closes G-PLAT-010-1)** | As the staff role change (FIX-ID-009 review m-2, m-A): in the approval transaction, after the second-person check, the approver's own `feature-flag.decide` grant is share-locked and re-read (`FEATURE_FLAG_APPROVER_INELIGIBLE`, 409, if it ended) and the proposer must still hold `feature-flag.propose` through an active platform staff role on an `ACTIVE`, not erased account (`FEATURE_FLAG_PROPOSER_INELIGIBLE`, 409; the rollout stays PROPOSED for a decline). The flag package declares the port `FlagStaffGrants`; Customer & Identity answers it through its composition-root entry (`application.staffGrants.lockActiveStaffGrant(tx, userId, permission)`, the same locked query as the role change's checks); `apps/api` binds it to the two flag permissions. No cross-domain repository import; the facade is not used because the check runs in the caller's transaction (ADR-0011 T2) | Leaving the gap to FIX-MGMT-006; reading identity tables from the platform package (R11) |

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
- **G-PLAT-010-1 (engineering): resolved in review (D-16).** The approval re-checks the proposer's `feature-flag.propose` grant and locks the approver's `feature-flag.decide` grant through a Customer & Identity port.
- **Hand-off to FIX-MGMT-006:** the screen calls the four routes; the list's `open_rollouts` holds the rollout to approve or decline; a 409 `VERSION_CONFLICT` carries `current_version` for a reload; `FEATURE_FLAG_PROPOSER_INELIGIBLE` means the rollout can only be declined. A rollback always restores the version before the current one (D-8): offered on a flag whose current version is itself a rollback, it re-applies the rules that rollback replaced, so the screen should say which version's rules it will restore (`restores_version`) before the proposer confirms. Turning a flag off is not instant (see the owner note in section 6).
- **Hand-off to any flag owner:** declare the flag with `defineFlag` and add it to `apps/api/src/flag-definitions.ts` always: the routes use the API's catalog, so a flag absent there cannot be listed, proposed or approved and stays off everywhere. Add it to `apps/worker/src/flag-definitions.ts` too when worker code resolves it. It resolves off until a rollout is approved.

## 5. Out of scope

The Management screen (FIX-MGMT-006). Client delivery of resolved flags (FIX-PLAT-007 F-13). A flag event. AI rollout (FIX-DIAG-011). Any real flag. Exposure telemetry.

## 6. Implementation record

Built on `worktree-agent-a5126ca0bd2e83d77` from `2fc62d22`, not pushed. Every decision of section 2 was built as written.

### What changed

- **`platform/feature-flags`**: `catalog.ts` (new); `state.ts` exports `MAX_FLAG_RULES` and `readFlagRules`; `store.ts` entry and `store/` (`errors.ts`, `repository.ts`, `commands.ts`, `reads.ts`, `postgres-source.ts`, unit and integration tests); `package.json` exports `./store`, new dependencies, `test:integration`; integration vitest config; README.
- **Migrations**: `0111_platform-feature-flags.sql` (owner `platform`), `0112_identity-feature-flag-permissions.sql` (owner `customer-identity`); `platform/database/src/testing.ts` bundled tables and functions.
- **`apps/api`**: `routes/feature-flags.ts`, `composition/feature-flags.ts`, `flag-definitions.ts` (new); `ApiDomains.featureFlags`; bootstrap builds the catalog first and composes the source on the decision pool; test harnesses; `feature-flags.integration.test.ts` (new); contract catalog, matrix and pins.
- **`apps/worker`**: `flag-definitions.ts` (new); bootstrap builds the catalog and composes the source after the migration gate.
- **Contract**: four operations and six schemas in `contracts/api/openapi.yaml`; generated artefacts and `@fixora/api-client` regenerated.
- **Customer & Identity**: seed test forbids `feature-flag.` for `ops_agent`; repository pins. Review round: `application/queries/staff-grants.ts` (`lockActiveStaffGrant`) and `CustomerIdentityApplication.staffGrants` on the composition-root entry, over the role change repository's locked grant query (D-16).
- **Retention**: contract test asserts the flag tables are unregistered.
- **Docs**: OD-PLAT-010-01 and G-PLAT-010-1 registered (G-PLAT-010-1 resolved in review); dated amendment of the API & Contract Specification section 18; the requirement IN PROGRESS. `pnpm-lock.yaml` importer entries edited offline (`pnpm install --frozen-lockfile` passes).

### Pinned inventories moved

Counts against `main` at `a5a81d0e` (the second review-round merge); this requirement adds the same +4 routes, +4 staff routes, +3 keys and +3 links on any base.

| Pin | Where | Old | New |
| --- | --- | ---: | ---: |
| API routes | `apps/api/src/pins/routes.txt` | 309 | 313 |
| Staff routes under `/manage` | `apps/api/src/pins/staff-routes.txt` | 134 | 138 |
| Founder power actions | `POWER_ACTIONS`, `apps/api/src/staff-routes.test.ts` | 30 | 32 |
| Permission keys | `domains/customer-identity/.../pins/permission-keys.txt` | 183 | 186 |
| Role-permission links (`platform_admin`) | `.../pins/role-permission-links.txt` | 204 (118) | 207 (121) |
| Bundled migration tables and functions | `platform/database/src/testing.ts` | | + 2 tables, + 3 functions |
| Platform-role matrix | `authorization-matrix.integration.test.ts` | | + the three keys for `platform_admin` |

### Break-by-hand (scripted edit, named test run, file restored and hash checked)

| # | Mutation | Failed as expected |
| --- | --- | --- |
| B1 | approve's proposer check removed (`commands.ts`) | store "second person" (database error instead of `FEATURE_FLAG_SECOND_PERSON_REQUIRED`) |
| B2 | `feature_flag_rollouts_second_person_check` made `CHECK (true)` | store "second person" (the table accepted a self-approval) |
| B3 | propose's expected-version check removed | store "expected version" (stale proposal accepted) |
| B4 | `community` allowed by `feature_flag_rules_valid` | store "targeting" (the table accepted it) |
| B5 | the identity migration (then `0106`, now `0107`) also links the keys to `ops_agent` | API "AC-4: anonymous, no role, homeowner and ops_agent" (200 instead of 403) |
| B6 | `{ powerAction: true }` removed from approve | `staff-routes.test.ts` "exactly the founder power actions" |
| B7 | propose's declared-flag check removed | store "only declared flags" |
| B8 | the source's declared-flag check removed | `store.test.ts` source test (an undeclared flag was read) |
| B9 | the source caches a failure as no state | `store.test.ts` source test (resolved instead of rejecting) |
| B10 | the append-only guard disabled | store "versions are append-only" |
| B11 | the version-sequence guard disabled | store "versions are append-only" |

After B5 the unmutated API flag, authorization-matrix and seed suites were rerun and pass; `git status` showed only the intended changes.

Review round (same method; N6 rebuilt Customer & Identity before the run and again after the restore, because `apps/api` loads its built entry):

| # | Mutation | Failed as expected |
| --- | --- | --- |
| N1 | approve's proposer-eligibility check removed (`commands.ts`) | store "eligibility at approval" (the approval succeeded) |
| N2 | approve's approver-grant lock removed | store "eligibility at approval" (the decide-grant check never ran: the recorded calls lack it) |
| N3 | the composition binds the proposer check to `true` | API "D-16: a proposer whose staff role was revoked" (200 instead of 409) |
| N4 | approve declares `feature-flag.propose` instead of `feature-flag.decide` | `routes/feature-flags.test.ts` "each route requires exactly its own permission" |
| N5 | decline audits as `platform.feature_flag.approve` | store "decline" (the decline's audit row) |
| N6 | Customer & Identity `lockActiveStaffGrant` answers true with no grant (`>= 0`) | API "D-16: a proposer whose staff role was revoked" (200 instead of 409) |

### Validation (on this branch after the review fixes, the merge of `origin/main` at `a5a81d0e` and the renumbering to `0106`/`0107`; local PostgreSQL and Redis)

| Gate | Result |
| --- | --- |
| `platform/feature-flags` unit / integration | 38 passed (7 files) / 15 passed |
| `apps/api` unit and contract | 1405 passed (66 files) |
| `apps/api` integration: `feature-flags`, `authorization-matrix`, `platform-records`, `bootstrap` | 26 passed (4 files; `feature-flags` 7) |
| Customer & Identity unit / `seeds` and `role-change` integration | 217 passed (21 files, before the second merge) / 18 passed (2 files) |
| `platform/database` unit / `migrations-gate.integration` | 407 passed / 11 passed |
| `apps/worker` unit / `bootstrap.integration` | 102 passed (15 files) / 7 passed |
| lint and typecheck (feature-flags, api, worker, customer-identity, api-client, with dependencies) | 50 tasks successful |
| `pnpm format:check` | clean |
| `pnpm run db:validate` | OK, 107 migrations (0001..0107) |
| `pnpm run contracts:generate` / `contracts:validate` | regenerated / OK |
| `pnpm test:architecture` | 36 passed |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `node scripts/scan-secrets.mjs` | OK (after the review fix below) |
| `node --test scripts/*.test.mjs` | 302 passed, 1 failed: `progress-metrics.test.mjs` "the committed report agrees with a fresh computation" (`PROGRESS_STATUS_MISMATCH`: FIX-PLAT-010 is IN PROGRESS and the report is not synced). The builder may not edit `docs/progress/**`; the lead runs `node scripts/reconcile.mjs --sync` |
| `check-planning-docs.mjs` | OK (235 files) |

First round (before review, base `2fc62d22`): `platform/retention` 82 passed; not rerun, nothing it covers changed.

Not run: the other `apps/api` and domain integration suites and the e2e suites (targeted runs only, by the builder rule).

### Known limits

- A change reaches every process within `FLAG_CACHE_TTL_MS` (30 s) of its approval, not at once.
- **Note for the owner: a flag is not an instant kill switch.** Turning a flag off is a change like any other: one `platform_admin` proposes it, a second approves it (each signed in within 15 minutes), and each process then picks it up within 30 seconds. With two admins at hand that is minutes, not seconds; with one, it cannot happen. An emergency stop that needs one person or takes effect at once is not built and would need a founder decision (it would relax round 27's second person).

### Migration numbering

Built as `0105` and `0106` when `main` ended at `0104`. During the review round `main` merged `0105_identity-operations-manual-action-permissions.sql` (FIX-OPS-002), so a duplicate version would have broken `db:validate` and every database suite: the two files were renamed to `0106_platform-feature-flags.sql` and `0107_identity-feature-flag-permissions.sql` (the file name and the header line only; no SQL changed). `db:validate` passes with them contiguous. If another lane merges a migration first, the lead renames them again at merge.

## 7. Review record (tier HIGH)

Independent review of commit `db117396`: no BLOCKER or MAJOR; six MINOR items, all fixed in follow-up commits on this branch.

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | G-PLAT-010-1 left open: the approval did not re-check the proposer's grant (FIX-ID-009 m-2) or lock the approver's (m-A) | D-16: the `FlagStaffGrants` port, answered by Customer & Identity's composition-root entry (`application.staffGrants.lockActiveStaffGrant`, the role change's locked grant query), bound in `apps/api`; two codes `FEATURE_FLAG_PROPOSER_INELIGIBLE` and `FEATURE_FLAG_APPROVER_INELIGIBLE` (409) in the route, contract and spec amendment. Tests: store "eligibility at approval" (stub port), API "D-16" (real port, a revoked proposer), `store.test.ts` (the commands refuse to compose without the port). Broken by hand N1, N2, N3, N6. Register entry marked resolved |
| 2 | No test pinned each route's required permission | `apps/api/src/routes/feature-flags.test.ts`: list `feature-flag.read`, propose `feature-flag.propose`, approve and decline `feature-flag.decide`, the power-action flag and the staff rules per route. Broken by hand N4 |
| 3 | The decline's audit row was not asserted | store "decline" asserts actor, reason, resource and both summaries; API "rollback ... decline" asserts the row over the real pipeline. Broken by hand N5 |
| 4 | Rollback-of-a-rollback semantics undocumented | D-8, README and the FIX-MGMT-006 hand-off: a rollback always restores `current - 1`, so rolling back a rollback re-applies the rules it replaced |
| 5 | D-11 said "read-only transaction" (it is a plain one); the flag-definitions hand-off said "and/or" | D-11 and the `reads.ts` comment state a plain transaction running SELECTs only (no READ ONLY mode exists); the hand-off requires the API catalog for every governable flag |
| 6 | A kill switch is not instant | Owner note in section 6 (Known limits) and the README: a second person's approval plus up to 30 s |

Also found while re-running the gates: the secret scanner refused the store suite's unreachable-database URL (`user:password@` form), which the first round missed because the file was not yet tracked; the URL now carries no password. After the fixes the branch merged `origin/main` twice. The second merge (to `a5a81d0e`) conflicted in `bootstrap.ts`, `routes/index.ts` and the two route pins: the code kept both sides; the pins (now 313 routes and 138 staff routes) and the generated contract artefacts were regenerated, not hand-merged. That merge brought `main`'s own `0105` (FIX-OPS-002), so this branch's migrations moved to `0106`/`0107` (section 6, Migration numbering) rather than staying at `0105`/`0106` as the review asked: a duplicate version fails `db:validate`.

### Re-review (tier HIGH): no BLOCKER or MAJOR; two test gaps closed

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | The composed `FlagStaffGrants` port was not unit-tested: a swap of the two permissions would pass every suite whose users hold both keys | `composeFlagStaffGrants` extracted in `apps/api/src/composition/feature-flags.ts`; `composition/feature-flags.test.ts` spies on `lockActiveStaffGrant` and asserts the approver check asks for `feature-flag.decide` and the proposer check for `feature-flag.propose`, in the caller's transaction. Broken by hand R1 (the two keys swapped) |
| 2 | `application.staffGrants.lockActiveStaffGrant` had no Customer & Identity test | `domains/customer-identity/src/application/queries/staff-grants.integration.test.ts` (5 tests, real PostgreSQL, bundled migrations): an ACTIVE `platform_admin` holds both flag keys and not an unknown one; a revoked assignment, a SUSPENDED account and a PENDING_VERIFICATION account are false; a customer role (`homeowner`) is false even for a key it holds; a malformed id or an undeclared permission is a `TypeError`. Broken by hand R2 (the `staff` kind filter removed), R3 (the `ACTIVE` status filter removed), R4 (the `revoked_at IS NULL` filter removed) |

Inherited minor, recorded and not changed: the grant query share-locks the role assignment rows (`FOR SHARE OF ra`) but not the `identity.users` row, so a suspension or erasure of the proposer's account that commits while an approval is in flight is not serialised against it (the approval reads the account as it was). This is the staff role change's own query (FIX-ID-009 review m-2, m-A) reused unchanged, so the two checks behave alike; tightening it (adding `u` to the lock) belongs to both, in a Customer & Identity change.

Migrations: per the lead, no further merge of `main` and no rename on this branch; they stay `0106`/`0107` here and the lead renumbers them at merge.

**At merge (2026-12-01).** `main` had taken `0106`/`0107` (FIX-RISK-011), `0108` (FIX-GROW-001) and `0109`/`0110` (G-PLAT-EVT-REDELIVER-1, #555), so the lead renamed the two files to `0111_platform-feature-flags.sql` and `0112_identity-feature-flag-permissions.sql` (file name, header line and the references in the store suite and README; no SQL changed) and regenerated the contract artefacts after merging `origin/main`.

