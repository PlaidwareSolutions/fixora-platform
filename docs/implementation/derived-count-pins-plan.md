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
- **P2. Published operations:** the literal 267 is replaced by "every route but the pinned unpublished ones" (`apps/api/src/pins/unpublished-operations.txt`, the routes without an authorisation declaration and without a catalog, today the probes and the root), so both the published count and which routes are unpublished stay pinned.
- **P3. Staff routes** (`apps/api/src/pins/staff-routes.txt`): the 98 routes under `/manage`.
- **P4. Permission keys** (`domains/customer-identity/src/pins/permission-keys.txt`) and **P5. role links** (`.../role-permission-links.txt`, one `role permission` pair per line) replace `toHaveLength(162)` and the per-role link counts; counts per role are derived from the file.
- **P6. Bundled migration tables and functions** (`platform/database/src/testing.ts`): the lists become sorted by name, one per line, and `tearDown` derives the drop order from the foreign keys among the declared tables (a table is dropped only after every declared table that references it; ties keep the declared order; no `CASCADE`, as before). The migration gate already holds the lists equal to the catalogue after the bundled set is applied; its check that the list is in foreign-key order is replaced by a check that the list is sorted and unique, and the teardown it runs proves the derived order works on the full set.
- **Not changed:** `scripts/validate-workspace.packages.test.mjs` already compares a sorted one-per-line `CANONICAL_PACKAGES` list with the live set (no total literal). The authorization matrix (`apps/api/src/authorization-matrix.integration.test.ts`) already lists keys per role, one per line.
- The long per-requirement comments on the hot lines are dropped: the pin files say what exists and git history says who added it.

## 3. Break by hand (per pin)

Add a fake route, key or table: the test fails naming it; add it to the pin file: the test passes; restore both. Recorded in section 4.

## 4. Implementation record

(Filled in after the build.)
