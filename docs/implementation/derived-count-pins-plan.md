# Derived count pins: plan and implementation record

| Record | |
| --- | --- |
| Kind | Test tooling change (not a catalog requirement) |
| Branch | `chore/derived-count-pins`, from `origin/main` at `681d1505` |
| Asked by | The engineering lead, 2026-11-29: four CI runs lost that day to pull requests that each edited the same one-line total |

## 1. The problem

Several tests pin a total as one hand-written literal on one line, with a comment that grows by a clause per pull request: `apps/api/src/bootstrap.integration.test.ts` (`routes: 270, // ...`), `apps/api/src/api.contract.test.ts` (`expect(published).toBe(267)` under a 30-line comment), `apps/api/src/staff-routes.test.ts` (`toHaveLength(98)`), `domains/customer-identity/src/infrastructure/repositories/seeds.integration.test.ts` (162 permission keys; the links per role), and the drop-ordered table and function lists of `platform/database/src/testing.ts`, where every migration adds its block at the top. Any two pull requests that add a route, key or table edit the same line, so the second to merge conflicts textually and waits another CI run.

## 2. Design

- **P0. One mechanism.** A pin is a committed text file, one name per line, sorted by code point, no duplicates, under the package's `src/pins/`. The test computes the live set and asserts it equals the file; counts are derived from the file. Additions by different pull requests land on different lines, so git merges them cleanly unless they are adjacent in sort order. A pull request that adds or removes a name without the file fails; the file change is in the diff, so the reviewer sees exactly which names changed. The helper `readPins` / `pinnedNames` lives in `@fixora/test-utils` (`./pins`): it refuses an unsorted or duplicated file, and with `FIXORA_UPDATE_PINS=1` it rewrites the file from the live set instead (the one-command updater, run with the affected test). Update mode writes and passes, so the helper refuses it when `CI` is set.
- **P1. API routes** (`apps/api/src/pins/routes.txt`, every `operationId` of `ROUTES`): pinned in the unit test `api.contract.test.ts`; `bootstrap.integration.test.ts` asserts the started line's `routes` equals the length of the same file, so the integration suite needs no literal of its own.
- **P1 note (review of #521).** `bootstrap.integration.test.ts` compares the running server's route _count_ with the length of `routes.txt`, the same strength as the literal it replaces. A same-count swap (one route removed, another added) is caught by the set assertion on the names in `api.contract.test.ts`, which compares `ROUTES` with the file name by name; the integration count needs no strengthening.
- **P2. Published operations:** the literal 267 is replaced by "every route but the pinned unpublished ones" (`apps/api/src/pins/unpublished-operations.txt`, the routes without an authorisation declaration and without a catalog, today the probes and the root), so both the published count and which routes are unpublished stay pinned.
- **P3. Staff routes** (`apps/api/src/pins/staff-routes.txt`): the 98 routes under `/manage`.
- **P4. Permission keys** (`domains/customer-identity/src/infrastructure/repositories/pins/permission-keys.txt`) and **P5. role links** (`.../role-permission-links.txt`, one `role permission` pair per line) replace `toHaveLength(162)` and the per-role link counts; counts per role are derived from the file.
- **P6. Bundled migration tables and functions** (`platform/database/src/testing.ts`): the lists become sorted by name, one per line, and `tearDown` derives the drop order from the foreign keys among the declared tables (a table is dropped only after every declared table that references it; ties keep the declared order; no `CASCADE`, as before). The migration gate already holds the lists equal to the catalogue after the bundled set is applied; its check that the list is in foreign-key order is replaced by a check that the list is sorted and unique, and the teardown it runs proves the derived order works on the full set.
- **Not changed:** `scripts/validate-workspace.packages.test.mjs` already compares a sorted one-per-line `CANONICAL_PACKAGES` list with the live set (no total literal). The authorization matrix (`apps/api/src/authorization-matrix.integration.test.ts`) already lists keys per role, one per line.
- The long per-requirement comments on the hot lines are dropped: the pin files say what exists and git history says who added it.

## 3. Break by hand (per pin)

Add a fake route, key or table: the test fails naming it; add it to the pin file: the test passes; restore both. Recorded in section 4.

## 4. Implementation record

Built on `chore/derived-count-pins` (2026-11-29) from `origin/main` at `681d1505`.

- `@fixora/test-utils/pins` (`packages/test-utils/src/pins.ts`, with its own tests): `readPins`, `sortedNames`, `pinnedNames`. A pin file must be sorted by code point, unique and padded with nothing.
- Pin files: `apps/api/src/pins/routes.txt` (270), `unpublished-operations.txt` (3: `getApiRoot`, `getHealthLive`, `getHealthReady`; published 267 = 270 - 3, as the literal said), `staff-routes.txt` (98); `domains/customer-identity/src/infrastructure/repositories/pins/permission-keys.txt` (162) and `role-permission-links.txt` (163 pairs: contractor_admin 19, homeowner 25, platform_admin 99, technician 20, as the literals said). Each was generated with `FIXORA_UPDATE_PINS=1` and then checked in compare mode.
- `platform/database/src/testing.ts`: both bundled lists sorted (164 tables, 94 functions; the same names as before), `dropOrder` exported and used by `tearDown`; the migration gate checks the derived order against the real foreign keys and the full teardown of the bundled set passes.
- The hot-line comments are dropped (the api contract's 30-line history, the staff count's, the seeds' paragraph and per-role notes, the bootstrap line's); git history keeps them.
- A merge of two branches that each add one route name to `routes.txt` at different sorted positions merges cleanly (checked with git in a scratch repository).

**Updating a pin** (the one command, run with the test that holds it; refused under `CI`):

```text
cd apps/api && FIXORA_UPDATE_PINS=1 ./node_modules/.bin/vitest run src/api.contract.test.ts src/staff-routes.test.ts
cd domains/customer-identity && FIXORA_UPDATE_PINS=1 DATABASE_URL=<own test database> ./node_modules/.bin/vitest run --config vitest.integration.config.ts src/infrastructure/repositories/seeds.integration.test.ts
```

The bundled table and function lists are edited by hand (insert the name at its sorted place); the migration gate fails until they equal the catalogue.

**Break by hand.** Each pin broken, the test run, the file restored, the test run again (integration suites on the local database `fixora_test_donepr` through the integration slot script).

| Break | File | Broken | Restored |
| --- | --- | --- | --- |
| routes: a route the list does not name (line removed) | `apps/api/src/pins/routes.txt` | FAIL | pass |
| routes: a listed route that no longer exists (fake line) | `apps/api/src/pins/routes.txt` | FAIL | pass |
| routes: bootstrap start line vs the list (fake line) | `apps/api/src/pins/routes.txt` | FAIL | pass |
| unpublished operations (fake line) | `apps/api/src/pins/unpublished-operations.txt` | FAIL | pass |
| staff routes (line removed) | `apps/api/src/pins/staff-routes.txt` | FAIL | pass |
| permission keys (fake key) | `domains/customer-identity/src/infrastructure/repositories/pins/permission-keys.txt` | FAIL | pass |
| role links (line removed) | `domains/customer-identity/src/infrastructure/repositories/pins/role-permission-links.txt` | FAIL | pass |
| pin file unsorted (two lines swapped) | `apps/api/src/pins/staff-routes.txt` | FAIL | pass |
| bundled tables: a table the list does not name (entry removed) | `platform/database/src/testing.ts` | FAIL | pass |
| bundled tables: a listed table no migration creates (fake entry) | `platform/database/src/testing.ts` | FAIL | pass |

**Checks.** `packages/test-utils`: typecheck, build, 22 tests pass. `apps/api`: typecheck; unit suite 60 files, 1274 tests pass; integration `bootstrap` and `authorization-matrix` 10 pass. `domains/customer-identity`: typecheck; integration `seeds` 5 pass. `platform/database`: typecheck; unit suite 407 pass; integration `migrations-gate` and `testing` 13 pass. eslint clean on every changed file; prettier clean.

**Not changed:** `scripts/validate-workspace.packages.test.mjs` (already a sorted one-per-line list with no total); the authorization matrices (already one key per line per role). Not run: the other packages' integration suites that also tear down with `BUNDLED_MIGRATION_TABLES`; CI runs them, and the gate's full-set teardown is the same code path.

## 5. Review round of #521 (2026-11-29)

- The pin order is stated as UTF-16 code unit order (JavaScript's default comparison), not code point order; upper case sorts before lower case.
- A CRLF (or CR) file has its own refusal, and `.gitattributes` forces LF for `**/pins/*.txt`.
- On a mismatch the assertion message names the names live but not pinned, those pinned but not live, and the exact `FIXORA_UPDATE_PINS=1 ...` command for that pin, refused in CI.
- In update mode every rewritten file prints one line to stderr (`pin file rewritten (FIXORA_UPDATE_PINS=1): <path>: N added, M removed`), so an exported variable cannot rewrite silently.
- **Why the Customer & Identity pins sit beside their suite:** the workspace validator `scripts/validate-workspace.mjs` (rule `REPO_DOMAIN_LAYOUT`, the check at line 914: "src/<dir>/ is not a domain layer; use domain, application, infrastructure, contracts", from Repository & Workspace Specification section 5) refuses any other top-level directory under a domain's `src/`. `src/pins/` failed it, so the files moved to `src/infrastructure/repositories/pins/`, next to `seeds.integration.test.ts`. Apps have no such rule, so `apps/api/src/pins/` stays.
