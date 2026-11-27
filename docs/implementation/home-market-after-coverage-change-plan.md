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
| M2 | Concurrency with an address change | Two statements: first lock the candidate rows (`FOR UPDATE OF p`, ordered by id), then one `UPDATE` restricted to the locked ids that re-checks every condition. Under READ COMMITTED the second statement takes a fresh snapshot, so an address change that committed while the coverage command waited is seen: a home that moved out of the ZIP is not given the region's market. Lock order region then property; the address command takes no region lock, so no cycle. | **One `UPDATE ... FROM` joining the address:** on a lock wait PostgreSQL re-checks the property row but not the joined address row, so a concurrent move could be given the old ZIP's market. |
| M3 | Event | **None.** The re-resolution writes the derived column only, as `recordPropertyMarket` does, and publishes no event. `PROPERTY_UPDATED` cannot carry it: its `changed` enum is `address` or `status` and its `property_version` names an aggregate change that did not happen (F7). No consumer needs it (F8), and booking reads the market live (F6). The property's next event carries the new `market_id` in its envelope, as FIX-HOME-006 rule 9 says. No new canonical event is needed, so none is proposed. | **`PROPERTY_UPDATED` with `changed: ['market']`:** a v1 schema change and a catalog change for a consumer that does not exist, and a fake version step. **A new event:** the catalog has none and nothing would consume it; if a projection of a property's market is ever built, its requirement adds the event to the catalog (open question Q1). |
| M4 | Audit | One audit row per property whose market was recorded: action `home.property.market.record`, resource `property:<id>`, the acting user (the administrator), before `{ market_id: null }`, after `{ market_id, service_region_id, coverage_version }`. Identifiers only: no ZIP, no address. The region's own coverage audit row is unchanged (sizes only), so existing audit readers are not affected. The rows are written after the region's row, in the same transaction. | **A count in the region's summary only:** no trace from a property to the change that gave it its market. **No audit:** `market_id` decides bookability, so a change of it must be traceable to an actor (Constitution audit rules; FIX-HOME-006 Audit Requirements). |
| M5 | Existing stuck homes (Staging) | No migration and no new staff operation. A `platform_admin` re-applies the region's current list through `UpdateServiceRegionCoverage` with its current `expected_version`; M1 gives every stuck home of the region its market, one audit row each. Recorded as the next coverage version (F11), so the repair is itself versioned and audited. | **A backfill migration:** it would write markets without an actor or audit row, in every environment, at deploy time; the requirement says Backfill: none. **A dedicated "re-resolve" staff command:** a new operation, route, permission and OpenAPI entry for what the existing command now does. |
| M6 | Idempotency and replays | The coverage command keeps its `Idempotency-Key` and `expected_version`. A replay with the same key returns the stored response and runs nothing. A stale version is `VERSION_CONFLICT` before any write. A second application with a new key finds no null-market candidate, so it writes no property and no property audit row. | - |
| M7 | Log and response | The command's response and OpenAPI schema are unchanged. The domain log line keeps its shape. | Add a count to the response: a contract change no client needs. |
| M8 | What is not covered | A market becoming `ACTIVE` and a region created with coverage: no operation does either today (F9). The requirement that adds a market-status or region-creation command must apply the M1 rule in that command (follow-up HMC-F2). Removing a ZIP from coverage keeps recorded markets (D2 unchanged); the region derivation already becomes `null` for those homes. | - |

None of M1 to M8 is a Constitution section 31 trigger: no new deployable, technology, vendor, schema owner, table or event. No ADR. No migration.

## 3. Acceptance criteria and tests

| AC | Statement | Test |
| --- | --- | --- |
| AC-1 | A null-market property whose ZIP is in the new coverage gets the region's market, and its geography names the region. | `apps/api/src/home-geography.integration.test.ts` "amendment of 2026-11-26: a coverage change records the market of homes created before their ZIP was covered ..." |
| AC-2 | A property with a market is untouched (no write, no audit row). | Same test (a home created while covered keeps its market and gets no row) and the existing "D2" test (a removal keeps the market) |
| AC-3 | A null-market property whose ZIP is not in the list is untouched. | Same test |
| AC-4 | A non-US address with a five-digit postal code equal to a covered ZIP, an address-less property and an archived property are untouched. | Same test |
| AC-5 | One `home.property.market.record` audit row per recorded property, by the administrator, with identifiers only (no ZIP, no address); the region's audit row is unchanged; no outbox row is appended. | Same test |
| AC-6 | A stale coverage command writes nothing; a replay with the same key writes nothing new; a re-application with a new key writes no property and no property audit row. | Same test |
| AC-7 | Re-applying the same list reaches a home whose ZIP was already covered (the Staging case). | `home-geography.integration.test.ts` "amendment of 2026-11-26 (plan M5): re-applying the current list ..." |
| AC-8 | At the level where booking availability is decided, a home created before its ZIP was covered has no booking offer, and after the coverage change it has one. | `apps/api/src/fulfillment-booking-offer.integration.test.ts` "amendment of 2026-11-26 (FIX-VS-004 finding 1): a home created before its ZIP was covered has no offer ..." |
| AC-9 | The repository's two statements: candidates are locked and re-checked (a concurrent address move is seen); a market not `ACTIVE` records nothing; ZIP+4 is read as its ZIP; no aggregate version step. | `domains/home-intelligence/src/infrastructure/repositories/geography.integration.test.ts`, the two "amendment of 2026-11-26" tests |
| AC-10 | The command calls the re-resolution after the coverage write and audits each result. | `domains/home-intelligence/src/application/commands/geography-commands.test.ts` (new; recording repository) |

All the repository's root checks for a backend change run at the final commit (section 6).

## 4. Out of scope and follow-ups

- **HMC-F1 (follow-up):** an address edit screen in the Homeowner client, so a homeowner can correct a ZIP (FIX-VS-004 finding 1, second half). `UpdatePropertyAddress` already re-resolves the market.
- **HMC-F2 (follow-up):** whichever requirement first adds a market-status change or a region-creation command applies the M1 rule in it.
- **HMC-F4 (follow-up):** add `home.property.market.record` to the FIX-HOME-005 audit inventory suite (`apps/api/src/home-audit.integration.test.ts`, 18 actions today). Its row content (identifiers only, no ZIP) is proven here by `home-geography.integration.test.ts`.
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
