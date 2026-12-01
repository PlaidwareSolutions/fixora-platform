# FIX-MGMT-002 - Plan and Implementation Record (Market and service-region management)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-002.md` (Wave 8, sequence 08 of 30, P0; owner platform; client Management; dependencies FIX-MGMT-001, FIX-HOME-006, both DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management), from `main` at `2fc62d22`.
**Review tier:** STANDARD (operating model section 13.3: a screen over existing routes; no authorization, audit, money or personal-data change). The requirement's own Definition of Done names HIGH; it was drafted before section 13 (owner decision 2026-12-01) replaced the two tiers, and the lane brief sets STANDARD for screens over existing routes. One independent review pass; blockers and majors fixed.
**Decision rule:** every decision below is the recommended option (owner's standing rule of 2026-11-30 and of 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (`apps/management/README.md`: built and proven on stubs; no administrator uses real data before FIX-SEC-005 Part 3 and OD-W8-13); OD-W8-09 placeholder (no create or activate control); OD-W8-11 (a) with no minimum named (no waitlist count); OD-W8-26 A (section 15 names, identifiers and categories only; axe; Chromium only, G-MGMT-001-3); OD-W8-20 A (no polling).
**Server, contract, migration, event:** none. Client only: no route, operation, permission, table, event or configuration key is added; no count pin moves.

## 1. Facts verified in the code (base `2fc62d22`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `listMarkets` (`geography.read`) returns every market with its regions (sorted ZIP list, coverage version, `OPEN`/`CLOSED`, version) and their communities; no paging | contract `MarketListResponse`; `geography-queries.ts` | One read feeds the whole screen |
| F2 | The six commands take `expected_version` and answer `VERSION_CONFLICT` with `details.current_version` on a stale version; `updateMarket` takes `display_name` and/or `time_zone` (one required; the zone must be in the server runtime's IANA list); `updateServiceRegionCoverage` takes the full list (five-digit items; empty clears; a ZIP of another region is `HOME_POSTAL_CODE_COVERED`); open/close refuse the current state (`HOME_SERVICE_REGION_TRANSITION_INVALID`) | `geography-commands.ts`; contract | D-4, D-6, D-7 |
| F3 | None of the seven is a staff power action (`POWER_ACTIONS`, `apps/api/src/staff-routes.test.ts`); every `/manage` route applies the staff second factor and 8-hour session | `staff-routes.test.ts` | No recent sign-in is asked; the second-factor refusal replaces the screen |
| F4 | `geography.read` and `geography.manage` are declared with no resource type and granted to `platform_admin` only (migration 0018); `ops_agent` holds neither | `0018_identity-home-geography-permissions.sql`; `0102` | Page gate and navigation key `geography.read`; a contract test ties both keys to the seed |
| F5 | The coverage command records the region's market on every home with no market whose ZIP the region now covers (in the same transaction, audited per home); a recorded market is never changed; re-applying the current list is the documented repair for homes created before their ZIP was covered (M5) | `home-market-after-coverage-change-plan.md` M1 to M5 | D-7: "Apply the current list again" |
| F6 | No geography command body has a reason field; the commands are audited with before and after summaries | contract; `geography-commands.ts` | G-MGMT-002-1 |
| F7 | No command creates a market or region or changes a market's status | contract | OD-W8-09: nothing offered |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route, gate and navigation | `/manage/markets` (specification section 5). The page mounts only for a holder of `geography.read` (`GeographyOnly`, the Operations page-gate form of founder round 32); a "Markets" navigation entry and a home link follow the same key. The shell now passes the server's permission list to screens (`ShellState.permissions`). Presentation only (ADR-0012 R19) | Widening the shell's entry permission |
| D-2 | Calls | A shared Management command layer (`src/lib/commands/`) with the Operations mechanics: the generated client, renewal once (never on `AUTH_RECENT_SIGN_IN_REQUIRED`), one `Idempotency-Key` per submission from the in-memory draft store (reused on a retry of the same body, new when the body changes, forgotten on success), the person-bound retry. `src/lib/geography/geography-api.ts` makes the seven calls; the BFF forwards those seven (the scan holds the list equal to the calls). Later Management rows reuse the layer | Copying the Operations files per screen; moving them into `@fixora/staff-shell` (another lane's package, a wider change) |
| D-3 | Reads | `listMarkets` on open, on tab visible, on back online, after every command and on "Read the markets again"; the latest read wins. A failed re-read keeps what is shown, says so and switches actions off; actions wait while a read is in flight | Polling (OD-W8-20 A) |
| D-4 | Forms | Market name and time zone (a select of the browser's IANA zones, the current zone always offered; only changed fields sent), region name, open or close (the one move the state allows), coverage, re-apply, community name. Each form is keyed by its record's version (and the region's state), so a re-read that changes it starts the form again and closes an open confirmation. Mutation controls are not rendered while the shell says actions are not allowed (offline or the access re-check failed; specification section 11) | Free-text time zone |
| D-5 | Confirmation | Every command through one `ActionPanel`: the effect stated first (names before and after; the ZIP counts and the serviceability effect of open and close; FD-01 named for opening), fields locked while confirming, nothing sent until "Confirm" | A modal dialog |
| D-6 | Refusals | `src/lib/commands/refusals.ts` (the base: staff rules, client states, `VERSION_CONFLICT`, deny by default) and `src/lib/geography/refusals.ts` (the five `HOME_*` codes the routes declare, held equal to the contract by a test). The code is read, never the message. `refetch` reads again and resends nothing | Server prose |
| D-7 | Coverage | The textarea accepts ZIPs separated by spaces, commas, semicolons or lines; anything not five digits is named and blocks the send; the statement lists the added and removed ZIPs before "Confirm" and the server's answer lists them after, with the new coverage version (AC-2). "Apply the current list again" sends the list on screen unchanged, as plan M5's repair, with its effect stated. The server does not report how many homes received a market; the screen says so | Computing the homes affected on the client (it holds no property data) |
| D-8 | Waitlist demand | Not shown, not called, not forwarded (`src/lib/geography/demand.ts`, a pinned seam): OD-W8-11 (a) with no minimum named | Showing counts above an invented minimum |
| D-9 | Create and activate | No control (OD-W8-09 placeholder, F7); the screen says why | |
| D-10 | Tests | Unit: coverage parsing and diff, the calls through the real client (paths, bodies, keys, retry), refusals against the contract, the demand seam, the page gate, the seed and contract ties, the scans. Browser: `e2e/geography-stub.ts` (stateful, real-shaped: versions, `HOME_POSTAL_CODE_COVERED`, the state rule, idempotent replay, bearer, key and closed body fields checked) and `e2e/specs/markets.spec.ts` with axe | Mocking in the page |
| D-11 | Analytics (OD-W8-26 A) | Through the redacting reporter only: `markets_opened`, `market_configuration_changed` (`<action>:ok`, the section 15 name), `market_action` errors and `markets_load_failed` with the correlation id. No id, name, ZIP or zone | A vendor |
| D-12 | Reason (specification section 17) | The screen states the change and asks for confirmation; it does not ask for a reason, because no geography command accepts one and a reason that is not recorded would mislead (G-MGMT-002-1) | A reason field that is discarded |

None of D-1 to D-12 is a Constitution section 31 trigger (no ADR): a client of existing routes.

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 Every geography operation from the screen against the stubbed API | browser "every geography operation can be done from the screen (AC-1)" (paths, bodies, versions, one key each) and the coverage test; `geography-api.test.ts` "every command goes to its route ..." |
| AC-2 A coverage change shows the added and removed ZIPs before it is sent and the server's answer after | browser "a coverage change shows the added and removed ZIPs ... (AC-2); re-apply (M5)"; `coverage.test.ts` |
| AC-3 No create or activate control; no demand count | browser "lists the markets ... no create, activate or demand control (AC-3); axe"; `markets-screen.test.tsx`; `demand.test.ts` |
| Versions and refusals | browser "a version conflict reads the markets again ..." and "a ZIP of another region ..."; `refusals.test.ts`; `geography-api.test.ts` |
| Online-only | browser "offline: no change control is offered; back online the markets are read again first" |
| Gate and seed | browser "a person admitted to the shell without geography.read ..."; `markets-screen.test.tsx`; `access.test.ts`; `seed.contract.test.ts` "the markets screen: permissions and operations" |

## 4. Open decisions and gaps (Wave 8 register, by id)

- **G-MGMT-002-1** (lead): no geography command records a reason (specification section 17). Placeholder: statement and confirmation only.
- Carried, unchanged: OD-W8-09 (no create or activate), OD-W8-11 (no demand count), G-MGMT-001-3 (one browser), rule R-1.

## 5. Implementation record

Built as decided. Added: `src/lib/commands/` (command layer, base refusals, `useAction`, `useDraft`, `useCommandDeps`), `src/lib/geography/` (calls, bodies, coverage, refusals, demand seam, time zones, `useMarkets`), `src/components/common/` (action panel, refusal notice, R-1 notice), `src/components/geography/` (screen, forms, ZIP list), `src/components/require-permission.tsx`, `src/components/management-home.tsx`, the page `src/app/manage/markets/page.tsx`, the navigation entry, the seven forwarded operations, styles; the browser stub and spec.

### Checks run on this branch

- `turbo run lint typecheck test --filter=@fixora/management-web`: pass; management unit 223 of 223 (25 files).
- `next build` of the app; the whole management browser suite 36 of 36 (Chromium; `markets.spec.ts` 8 of 8).
- Architecture suite whole (`@fixora/architecture-tests`): 251 of 251.
- `prettier --check` clean on the app.
- Not run: integration suites (no package with database or API tests changed), the whole-repository battery (CI on the exact head), a second browser (G-MGMT-001-3), a recorded screen-reader pass (OD-W8-26 A; before live use, with FIX-SEC-005 Part 3).

### Break-by-hand

| # | Break | Named test that failed |
| --- | --- | --- |
| B1 | The page gate admits without `geography.read` | `markets-screen.test.tsx` "without geography.read ..." |
| B2 | `parseZips` keeps a four-digit entry | `coverage.test.ts` "names every entry that is not five digits ..." |
| B3 | `HOME_POSTAL_CODE_COVERED` removed from the geography table | `refusals.test.ts` "maps every Home Intelligence code ..." |
| B4 | `submit` no longer forgets the key on success | `geography-api.test.ts` "a command that succeeded forgets its key ..." |
| B5 | Mutation controls rendered while offline | browser "offline: ..." |

### Independent review (STANDARD, of `9531353d`) and fix round

No blocker. Major 1 (the completion record was not in the reviewed commit) was already answered by the next commit (`974f4af4`: plan, README, register, DONE and ledger row). The tier stays STANDARD as recorded at the top. Minors and nits, all adopted:

| Item | Change | Test |
| --- | --- | --- |
| 2 | The change forms show only when the server's list holds `geography.manage` (a reader sees the markets only) | browser "a holder of geography.read without geography.manage ..." |
| 3 | When actions come back (online again, or the access re-check answers after a failure) the markets are read again before edits are offered | browser "offline: ..." (now holds the re-read and asserts the controls stay off until it answers) |
| 4 | Re-applying the current list keeps a list typed in the replace field; replace and re-apply keep separate keys | `geography-api.test.ts` "replacing and re-applying keep separate keys" |
| 5 | Focus moves to the statement when a confirmation opens and back to "Review and confirm" on "Go back" | |
| 6 | Field labels and panel titles name their market, region or community | the browser tests select by the new labels |
| 7 | The component test names no longer claim what the browser proves; a 503 retried by the runner keeps its key | `geography-api.test.ts` "a 503 is retried by the runner with the same key ..." |
| Nits | No nested live region; one screen-level stale notice instead of one per panel; heading levels without skips | axe on the screen |

Counts after the round: management unit 225 of 225; the whole management browser suite 37 of 37.

CI on the first ready head failed `scripts/market-time-zone-source.test.mjs` (FIX-HOME-006 AC-02: no source outside the seed and tests names the launch time zone): the browser stub and spec used it as fixture data. They now use another zone; `node --test scripts/*.test.mjs` 302 of 302 and `markets.spec.ts` 9 of 9 after the change.
