# A home's market after a coverage change - Implementation Record

**Origin:** FIX-VS-004 Staging run, 2026-11-26 (`docs/implementation/FIX-VS-004-plan.md` section 10.6, finding 1): a home created before its ZIP code was covered by a service region never gets a market, so a booking offer from a published diagnosis result is `null` for good and nothing tells the homeowner why. On Staging the first test home (ZIP 77407) is in this state.
**Owner domain:** `home-intelligence`. No other domain changes.
**Branch:** `fix/home-market-after-coverage-change`, from `main` `0103ad12`, worktree `/Users/nawaz/projects/fixora-wt-homemarket`.
**Changes a recorded decision:** FIX-HOME-006 plan decision D2 ("a coverage change does not re-resolve existing properties") and the FIX-HOME-006 Alternative Flow "An administrator replaces a region's ZIP list". The specification amendment of 2026-11-26 is part of this lane (section 5), under the lead's delegated authority for specification amendments.
**Decision rule:** the owner removed the per-requirement plan approval (2026-10-31); every choice below is engineering inside the delegated boundary. No founder, legal or commercial value is chosen here.

## 1. Facts verified in the code

| # | Fact | Where |
| --- | --- | --- |
| F1 | `home.properties.market_id` is written only by `recordPropertyMarket`, called by `CreateProperty` and by `UpdatePropertyAddress` (through `runOnProperty` with `resolveMarket: true`). | `domains/home-intelligence/src/application/commands/command-support.ts` (`recordPropertyMarket`, `runOnProperty`), `property-commands.ts` |
| F2 | The resolution: an `ACTIVE` market whose `country_code` equals the address country and one of whose regions, **open or closed**, covers the address's five-digit ZIP; otherwise `null`. Only a US address has a ZIP (`addressZipCode`: ZIP or ZIP+4). | `geography-repository.ts` `RESOLVE_MARKET_SQL`; `domain/value-objects/geography.ts` `addressZipCode` |
| F3 | `setPropertyMarket` writes the column with one `UPDATE` and no version bump: the market is derived data outside the FIX-HOME-003 aggregate (FIX-HOME-006 D2). | `geography-repository.ts` `SET_PROPERTY_MARKET_SQL` |
| F4 | The region and community of a property are derived on read, and only **within the recorded market** (`r.market_id = p.market_id`). A property with `market_id IS NULL` therefore has no region even when its ZIP is covered. | `geography-repository.ts` `PROPERTY_GEOGRAPHY_SQL` |
| F5 | `UpdateServiceRegionCoverage` replaces the list, bumps `coverage_version` and `version`, keeps the list in the append-only history and writes one audit row with sizes only. It touches no property ("recorded property markets are not re-resolved (D2)"). | `geography-commands.ts`, `replaceCoverage` |
| F6 | Booking availability is decided at request time from Home Intelligence's live property read: `createBookingAreaReader` takes `geography.service_region_id ?? geography.market_id`; with both `null` the policy scope is empty and the `RegionTimeZonePort` has no region, so `getBookingOffer` answers `{ booking_offer: null }` and `createServiceRequest` cannot book. Nothing outside Home Intelligence stores a copy of a property's market or region. | `apps/api/src/composition/booking-area.ts`; `apps/api/src/routes/fulfillment.ts` (`getBookingOffer`, `createServiceRequest`) |
| F7 | `UpdatePropertyAddress` publishes `PROPERTY_UPDATED` because the **address** changed (`changed: ['address']`), not because the market changed; the market rides in the envelope `market_id`. The payload enum is `address` or `status` only, and `property_version` must name the aggregate version, which a market write does not bump. | `home-events.ts` `propertyUpdatedEvent`; `contracts/events/home-intelligence/property_updated.v1.schema.json` |
| F8 | No consumer of `PROPERTY_UPDATED` exists. The only consumer of a Home property event is Customer & Identity's `PROPERTY_CREATED` consumer, which grants household access and reads no market. Diagnosis & AI and Marketplace Fulfillment hold no property market (their own events carry `market_id: null`). | `git grep` over `domains/` and `apps/`; `domains/customer-identity/src/application/commands/property-created-consumer.ts` |
| F9 | Other ways a ZIP could start resolving: a market becoming `ACTIVE` (no command changes a market's status; `UpdateMarket` sets name and time zone only); a region created with coverage (no command creates a region; only migration `0017` seeds one); opening a region (resolution ignores open or closed, F2). So in today's code the only operation that makes a ZIP start resolving is `UpdateServiceRegionCoverage`. | `geography-commands.ts`; `git grep "INSERT INTO home.service_regions\|UPDATE home.markets"` |
| F10 | The address command locks the property row (`saveProperty`: `SELECT ... FOR UPDATE`) before it resolves the market, and holds the lock to commit. The coverage command locks the region row first. | `property-repository.ts`; `geography-commands.ts` `onRegion` |
| F11 | Replacing a region's coverage with the list it already has is accepted today: it records the next coverage version and audits it. | `replaceCoverage` |

## 2. Decisions

| ID | Topic | Adopted | Alternatives rejected, and why |
| --- | --- | --- | --- |
| M1 | Which properties a coverage replacement re-resolves | In the same transaction, after the new list is stored: every property with `market_id IS NULL`, not `ARCHIVED`, with a US address whose five-digit ZIP is **in the region's coverage after the change**, gets the market of that region when the market is `ACTIVE` and of the address country (the F2 rule, restricted to this region). Properties that already have a market keep it, whatever the change (D2 otherwise stands). | **Only the ZIPs newly added by this change** (the lead's leaning): the stuck homes of today sit in ZIPs that are already covered (Staging's 77407), so they would be reachable only by removing the ZIP and adding it back, two versions with a window in which every home of that ZIP loses its region. Taking the whole resulting list costs nothing more (the set is still bounded by one region's coverage and by `market_id IS NULL`) and makes a re-application of the same list the repair path (M4). **Re-resolve every property of the region, including recorded markets:** the mass rewrite D2 excludes, and a removed ZIP would strip markets from homes with history. **Include archived properties:** an archived property refuses every mutation (FIX-HOME-003 amendment), and booking refuses it anyway. |
| M2 | Concurrency (rewritten in the review fix round of 2026-11-26) | **(a) Address change during the re-resolution.** Two statements: first lock the candidate rows (`FOR UPDATE OF p`), then one `UPDATE` restricted to the locked ids that re-checks every condition. Under READ COMMITTED the second statement takes a fresh snapshot, so an address change that committed while the coverage command waited is seen. **(b) Row lock order.** Candidates are locked `ORDER BY p.created_at, p.id`, the order of the only other multi-row locker of `home.properties` (`SELECT_PROPERTIES_SQL`, `FOR SHARE`, the homeowner's list read); every other property lock is a single row. The first draft locked by id, and review reproduced a 40P01 against a list read (two homes of one household whose earlier-created one has the larger id); the draft's claim of no cycle was wrong. **(c) A home created or moved into a ZIP while a coverage change adding it is uncommitted** (write skew: the property command resolves from a snapshot without the new coverage, and the coverage re-resolution cannot see the uncommitted home). Closed with transaction-scoped advisory locks per ZIP: `replaceCoverage` takes `pg_advisory_xact_lock` on each ZIP it **adds** (new list minus the list it replaces, read under the region row lock), ascending, one statement each, before it stores the list; `CreateProperty` and `UpdatePropertyAddress` take `pg_advisory_xact_lock_shared` on the address ZIP before any row lock of their own (the address command before it loads the property), and `recordPropertyMarket` takes it again (re-entrant) before it resolves. Only added ZIPs: for a ZIP that stays covered the property command already sees committed coverage, and for a removed ZIP either outcome equals a serial order that D2 allows (the home keeps a market it resolved first). Whichever side gets the lock first, the other waits and its later statement sees the committed result, so the home ends with the market in both orders. **Key:** a single bigint `hashtextextended('home.zip-coverage:' \|\| zip, 0)`, the form the repository's other transaction locks use (Customer & Identity registration, the fulfillment technician calendar); `hashtextextended` is stable across PostgreSQL versions because hash partitioning stores its values. A collision with another key only makes two unrelated transactions wait for each other; the lock decides no data. **(d) No cycle, by acquisition order.** Coverage: region row, then the added ZIPs (exclusive, ascending), then coverage rows, then candidate property rows (`created_at, id`). Create: ZIP (shared), then its own new row (invisible to others). Address: ZIP (shared), then the property row. Reads: property rows only (`FOR SHARE`, same order). A property command waits on a ZIP lock only while it holds no property row, and it never waits on a region row or a second ZIP, so it cannot be part of a cycle with a coverage change; two coverage changes take ZIPs in one ascending order and property rows in one order; a reader takes rows only, in the same order. | **One `UPDATE ... FROM` joining the address:** on a lock wait PostgreSQL re-checks the property row but not the joined address row. **Document the write skew and rely on re-applying:** the lead asked to close it. **Lock every ZIP of the new list:** the same correctness with more lock-table entries per change. **Two-int keys with the ZIP as the second key:** collision-free, but a classid would need its own registry beside the migration lock's derived keys; the hashed form matches the repository's convention. **SERIALIZABLE for the property commands:** a platform-wide isolation change. |
| M3 | Event | **None.** The re-resolution writes the derived column only, as `recordPropertyMarket` does, and publishes no event. `PROPERTY_UPDATED` cannot carry it: its `changed` enum is `address` or `status` and its `property_version` names an aggregate change that did not happen (F7). No consumer needs it (F8), and booking reads the market live (F6). The property's next event carries the new `market_id` in its envelope, as FIX-HOME-006 rule 9 says. No new canonical event is needed, so none is proposed. | **`PROPERTY_UPDATED` with `changed: ['market']`:** a v1 schema change and a catalog change for a consumer that does not exist, and a fake version step. **A new event:** the catalog has none and nothing would consume it; if a projection of a property's market is ever built, its requirement adds the event to the catalog (open question Q1). |
| M4 | Audit | One audit row per property whose market was recorded: action `home.property.market.record`, resource `property:<id>`, the acting user (the administrator), before `{ market_id: null }`, after `{ market_id, service_region_id, coverage_version }`. Identifiers only: no ZIP, no address. The region's own coverage audit row is unchanged (sizes only), so existing audit readers are not affected. The rows are written after the region's row, in the same transaction. | **A count in the region's summary only:** no trace from a property to the change that gave it its market. **No audit:** `market_id` decides bookability, so a change of it must be traceable to an actor (Constitution audit rules; FIX-HOME-006 Audit Requirements). |
| M5 | Existing stuck homes (Staging) | No migration and no new staff operation. A `platform_admin` re-applies the region's current list through `UpdateServiceRegionCoverage` with its current `expected_version`; M1 gives every stuck home of the region its market, one audit row each. Recorded as the next coverage version (F11), so the repair is itself versioned and audited. | **A backfill migration:** it would write markets without an actor or audit row, in every environment, at deploy time; the requirement says Backfill: none. **A dedicated "re-resolve" staff command:** a new operation, route, permission and OpenAPI entry for what the existing command now does. |
| M6 | Idempotency and replays | The coverage command keeps its `Idempotency-Key` and `expected_version`. A replay with the same key returns the stored response and runs nothing. A stale version is `VERSION_CONFLICT` before any write. A second application with a new key finds no null-market candidate, so it writes no property and no property audit row. | - |
| M7 | Log and response | The command's response and OpenAPI schema are unchanged. The domain log line keeps its shape. | Add a count to the response: a contract change no client needs. |
| M8 | What is not covered | A market becoming `ACTIVE` and a region created with coverage: no operation does either today (F9). The requirement that adds a market-status or region-creation command must apply the M1 rule in that command (follow-up HMC-F2). Removing a ZIP from coverage keeps recorded markets (D2 unchanged); the region derivation already becomes `null` for those homes. | - |

| M9 | Known limits (review fix round) | Every coverage change scans `home.property_addresses` (no index serves `left(postal_code, 5)`), and it writes one audit row per recorded home while it holds those homes' row locks, so a `GetProperty` of such a home (`FOR SHARE`, including the booking-area read) waits until the coverage change commits. Acceptable at pilot scale: the scan reads a few hundred rows today, and the writes are bounded by the null-market homes of one region. It would need an expression index on `left(postal_code, 5)` for US addresses (a `home-intelligence` migration) once `property_addresses` holds about 100,000 rows, and batching once one change could record more than about 1,000 homes; both are engineering limits, not product values. | - |
| M10 | Homes with no household | A home whose `household_id` is NULL (the account deleted, FD-14) still qualifies and gets its market, as `UpdatePropertyAddress` would. A conscious choice: the market is derived from the address, the audit row holds identifiers only, and nothing is offered to anyone from it. | Exclude them: a special case with no rule behind it. |

None of M1 to M10 is a Constitution section 31 trigger: no new deployable, technology, vendor, schema owner, table or event. No ADR. No migration.

## 3. Acceptance criteria and tests

| AC | Statement | Test |
| --- | --- | --- |
| AC-1 | A null-market property whose ZIP is in the new coverage gets the region's market, and its geography names the region. | `apps/api/src/home-geography.integration.test.ts` "amendment of 2026-11-26: a coverage change records the market of homes created before their ZIP was covered ..." |
| AC-2 | A property with a market is untouched (no write, no audit row). | Same test (a home created while covered keeps its market and gets no row) and the existing "D2" test (a removal keeps the market) |
| AC-3 | A null-market property whose ZIP is not in the list is untouched. | Same test |
| AC-4 | A non-US address with a five-digit postal code equal to a covered ZIP, an address-less property and an archived property are untouched. | Same test |
| AC-5 | One `home.property.market.record` audit row per recorded property, by the administrator, with identifiers only (no ZIP, no address); the region's audit row is unchanged; no outbox row is appended. | Same test, and the FIX-HOME-005 audit inventory `apps/api/src/home-audit.integration.test.ts` (19 actions) |
| AC-6 | A stale coverage command writes nothing; a replay with the same key writes nothing new; a re-application with a new key writes no property and no property audit row. | Same test |
| AC-7 | Re-applying the same list reaches a home whose ZIP was already covered (the Staging case). | `home-geography.integration.test.ts` "amendment of 2026-11-26 (plan M5): re-applying the current list ..." |
| AC-8 | At the level where booking availability is decided, a home created before its ZIP was covered has no booking offer, and after the coverage change it has one. | `apps/api/src/fulfillment-booking-offer.integration.test.ts` "amendment of 2026-11-26 (FIX-VS-004 finding 1): a home created before its ZIP was covered has no offer ..." |
| AC-11 | A coverage re-resolution and a homeowner list read of two homes whose id order and creation order disagree finish without a deadlock (review finding 1). | `geography.integration.test.ts` "review finding 1 ..." (a third session holds the earlier home so both lockers queue in a known order; with the id order the test fails with the retryable deadlock error) |
| AC-12 | A home created or moved into a ZIP during an uncommitted coverage change ends with the market, in both commit orders, and a moving candidate home does not deadlock (review finding 2). | `domains/home-intelligence/src/application/commands/coverage-race.integration.test.ts` (four tests, two real transactions each) |
| AC-9 | The repository's two statements: candidates are locked and re-checked (a concurrent address move is seen); a market not `ACTIVE` records nothing; ZIP+4 is read as its ZIP; no aggregate version step; a home in a ZIP of a second region of the same `ACTIVE` market is left to that region (review finding 3). | `domains/home-intelligence/src/infrastructure/repositories/geography.integration.test.ts`, the two "amendment of 2026-11-26" tests |
| AC-10 | The command calls the re-resolution after the coverage write and audits each result. | `domains/home-intelligence/src/application/commands/geography-commands.test.ts` (new; recording repository) |

All the repository's root checks for a backend change run at the final commit (section 6).

## 4. Out of scope and follow-ups

- **HMC-F1 (follow-up):** an address edit screen in the Homeowner client, so a homeowner can correct a ZIP (FIX-VS-004 finding 1, second half). `UpdatePropertyAddress` already re-resolves the market.
- **HMC-F2 (follow-up):** whichever requirement first adds a market-status change or a region-creation command applies the M1 rule in it.
- **HMC-F3 (note):** a homeowner whose ZIP is in no region still sees "booking not available" with no reason (FIX-VS-004 finding 4 is the related placeholder text). Telling the homeowner why is client and copy work, not this lane.

## 5. Specification amendment (2026-11-26)

Written as an amendment of 2026-11-26 following the FIX-VS-004 Staging finding, in:

- `docs/04-domains/02-home-intelligence.md`: a dated amendment section (section 7, `UpdateServiceRegionCoverage`; section 15, the new audit action);
- `docs/requirements/wave-1/FIX-HOME-006.md`: the Alternative Flow on replacing a region's ZIP list and the Data Changes "Backfill" line, each with a dated note;
- `docs/implementation/FIX-HOME-006-plan.md`: a dated amendment note under D2.

The domain README, the OpenAPI operation description (and its generated copy) and the code comment of `UpdateServiceRegionCoverage` change with it.

## 6. Implementation record

Commits on `fix/home-market-after-coverage-change`: the plan `a9c19f2d`; the implementation and its unit test `770c5dd9`; repository integration tests `89842081`; API integration tests `ee419c95`; the booking-offer test `891426cc`; the specification amendment and documents `6f01be66`; a lint fix `7e86f5b5`; amendment wording kept out of the manifest transcription reader `42f5a301`; this record follows.

**Files.** `domains/home-intelligence/src/infrastructure/repositories/geography-repository.ts` (`recordCoveredPropertyMarkets`, `LOCK_UNRESOLVED_COVERED_SQL`, `RECORD_COVERED_MARKETS_SQL`); `domains/home-intelligence/src/application/commands/geography-commands.ts` (the `follow` step of `onRegion`, `PROPERTY_MARKET_RECORD_ACTION`, comments); `geography-commands.test.ts` (new); `geography.integration.test.ts`; `apps/api/src/home-geography.integration.test.ts`; `apps/api/src/fulfillment-booking-offer.integration.test.ts`; `contracts/api/openapi.yaml` and `contracts/generated/api/openapi.json` (description only); the documents of section 5; the domain README. No migration, no manifest change, no new event, route or permission.

**Deliberate-break checks** (each run after a commit and then restored with `git checkout`): (1) replacing the lock-then-update pair with one joined `UPDATE` made the repository test "an address change committed while the re-resolution waited is seen" fail (it recorded a market for a home that had moved); (2) skipping the re-resolution in the command made the booking-offer test and both API amendment tests fail (3 failed, 15 passed).

**Checks at `42f5a301`** (local, PostgreSQL 16 on port 5432, database `fixora_test_homemkt`, Redis database 11):

| Command | Result |
| --- | --- |
| `pnpm typecheck` | exit 0, 90 of 90 tasks |
| `pnpm lint` | exit 0, 92 of 92 tasks (includes `workspace:validate` and the secrets scan) |
| `pnpm format:check` | exit 0 |
| `pnpm test:architecture` | 33 passed |
| `pnpm test` | exit 0; `workspace:test` 1,449 of 1,449; Home Intelligence unit suite 343 passed; 81 of 81 tasks |
| `pnpm contracts:validate` | OK, 223 operations, artefacts current, baseline compared |
| `pnpm test:contract` | exit 0, 48 of 48 tasks |
| `pnpm events:validate` | OK, 182 catalogued event types, 111 registered contracts |
| `pnpm db:validate` | OK, 67 migrations (`0001..0067`) |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK, 162 files |
| `pnpm test:integration --concurrency=1` | exit 0, 56 of 56 tasks, 3,348 tests passed (`api` 749, `domain-home-intelligence` 222, `domain-marketplace-fulfillment` 414, others unchanged) |

Not run: `pnpm test:integration:recovery`, the PostgreSQL 18 run and the E2E suites (no restore path, migration or client changed); CI on the pushed head is the full gate.

### 6.1 Review fix round (2026-11-26)

Independent review verdict: approve with minor fixes. Lead rulings: no event (M3) and archived homes left out (M1) stand.

| # | Finding | Fix | Proof | Commits |
| --- | --- | --- | --- | --- |
| 1 | Candidates were locked by id while `listProperties` locks `created_at, id` (`FOR SHARE`): a 40P01 between a list read and a coverage change | `LOCK_UNRESOLVED_COVERED_SQL` locks `ORDER BY p.created_at, p.id`; it and `SELECT_PROPERTIES_SQL` are the only multi-row lockers of `home.properties`. M2 (b) corrected | `geography.integration.test.ts` "review finding 1": a third session holds the earlier-created home (larger id) so both lockers queue in a known order (waits observed in `pg_stat_activity`); with the id order restored by hand it fails with the retryable deadlock error, with the fix it passes | `1e79aba3`, `9a2e6118` |
| 2 | Write skew: a home created or moved into a ZIP while the coverage change is uncommitted stays without a market | Per-ZIP transaction advisory locks (M2 (c), (d)): exclusive on the added ZIPs in `replaceCoverage`, shared on the address ZIP in `CreateProperty`, `UpdatePropertyAddress` (before the property is loaded) and `recordPropertyMarket` | `coverage-race.integration.test.ts`, four tests with two real transactions: coverage first, creation first, an address move, and a moving home that is itself a candidate (no deadlock). With the locks removed by hand the first three fail; with the address command's early lock removed the fourth fails (deadlock, then time-out) | `95ae1f64`, `6570164c`, `7b1ea986` |
| 3 | Changing the region filter to always-true survived | A second region of the same `ACTIVE` market covering another ZIP: its home is untouched by the first region's run and recorded by its own | The amendment test in `geography.integration.test.ts`; with `c.service_region_id = $1` replaced by an always-true condition it fails (three homes recorded instead of two) | `1e79aba3` |
| 4 | The README's audit inventory (18 actions) was stale; HMC-F4 | `home-audit.integration.test.ts`: a home created before its ZIP is covered, a second coverage change that records it, the action in the inventory (19), the per-request row check filtered by action, the forbidden-content scan over all 22 Home rows with the late ZIP added. Domain and API READMEs updated; HMC-F4 removed | `home-audit.integration.test.ts` 7 passed | `d405b885` |
| 5 | Known limits and homes with no household | M9 and M10 | Documentation | `a8b216ec` |

**Checks at `7b1ea986`** (same database `fixora_test_homemkt` and Redis database 11):

| Command | Result |
| --- | --- |
| `pnpm typecheck` | exit 0, 90 of 90 tasks |
| `pnpm lint` | exit 0, 92 of 92 tasks |
| `pnpm format:check` | exit 0 |
| `pnpm test:architecture` | 33 passed |
| `pnpm test` | exit 0; `workspace:test` 1,449 of 1,449; Home Intelligence unit suite 343 passed; 81 of 81 tasks |
| `pnpm contracts:validate` | OK, 223 operations, artefacts current, baseline compared |
| `pnpm db:validate` | OK, 67 migrations |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK, 162 files |
| `pnpm test:integration --concurrency=1` | exit 0, 56 of 56 tasks, 3,353 tests passed (`api` 749, `domain-home-intelligence` 227) |
