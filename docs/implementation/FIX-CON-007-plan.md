# FIX-CON-007 - Implementation Plan (Territories/service zones)

**Requirement:** `docs/requirements/wave-3/FIX-CON-007.md` (Wave 3, sequence 15, P1; owner `platform`). Review tier STANDARD in the requirement; this plan asks for **HIGH** because it adds a server route and a cross-domain read.
**Branch:** `req/FIX-CON-007-service-zones`, worktree `/Users/nawaz/projects/fixora-con7`, from `origin/main` at `6133563b`, then merged with FIX-CON-002 (`36de7594`).
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented.
**Binding sources:** FD-01 F-1/F-4 and statement 6 (OD-W3-06 is closed: the pilot ZIP list is data), FIX-HOME-006 (regions and ZIP coverage are Home Intelligence data), FIX-SUP-001 D-13/D-15 and FIX-SUP-002 (zone writes compare and bump the contractor version), FIX-SUP-005 (the matrix), ADR-0011 S4 (cross-domain reads in the API layer), ADR-0012 (R10), FIX-CON-001/002/003 plans, Client Experience Standard.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Zone write and read | Exist: `setContractorServiceZones`, `getContractorServiceZones`, `setTechnicianServiceZones`, `getTechnicianServiceZones` (FIX-SUP-002). A set is replaced whole; `expected_version` is the **contractor** version for both scopes (D-15). Each region id is confirmed with Home Intelligence and each trade with Supply (`SUPPLY_REFERENCE_UNKNOWN`) |
| Where the ZIP lists live | `home.service_regions` and `home.service_region_postal_codes` (FIX-HOME-006), changed through `updateServiceRegionCoverage` (staff). FD-01 F-4 named 77406 and 77407 on 2026-11-08; the **data is not loaded** (migration 0017 holds one placeholder region, CLOSED, empty coverage; loading the pilot geography is an operations data step, not code) |
| Read surface for a contractor | **Missing.** The only region routes are `/api/v1/manage/...` staff mutations plus `listMarkets` (staff). No route lets a contractor administrator read the regions or their ZIP lists, and Home Intelligence's facade offered `getGeographyPath` only |
| Trades | `supply.trades` exists with no seed ("opaque codes, no seed", migration 0029); the list is the founder's (OD-W2-03; FD-06 names HVAC, plumbing, electrical but "the final trade list is the founder's"). No trade read exists. The zone model takes `trade_id` as optional (null = every trade) |
| Permission | `service-zone.set` is held by `contractor_admin` and `platform_admin`, not by `technician`; organization-typed, resolved from the path |

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Missing read | One route, the CON-003 precedent: `GET /api/v1/contractors/{contractorId}/service-zone-options`, operation `getServiceZoneOptions` (134 operations, bootstrap 134). The route composes two reads in the API layer (ADR-0011 S4): Home Intelligence's new facade query `ListServiceRegions` and Supply's new query `ListTrades`. Response `{ regions: [{ id, display_name, status, postal_codes }], trades: [{ id, trade_code }] }`. Nothing is cached or copied | Two routes; ZIP entry as free text (rejected: it cannot show "outside coverage" against data) |
| D-2 | Permission | **Reuse `service-zone.set`**: who may set a zone may see what to set. The organization comes from the path (`ofContractor`); an unknown or foreign company is 403 (H-3). No new key, no Identity migration, `SUPPLY_PERMISSIONS` stays 26, census unchanged | A new `service-zone.options.read` key |
| D-3 | ZIP lists are data | The screen holds no ZIP, region or trade: every choice is the server's answer. every choice is the server's answer; that is the assurance. `source-scan.test.ts` is only a tripwire for quoted five-digit literals in non-test source. Tests and the E2E mock use fixtures only | Constants in the component |
| D-4 | Trades fail closed | Trades are whatever `supply.trades` holds. Today it is empty, so the screen shows no trade choice, says the list has not been set up (reference `OD-W2-03`, `data-register`) and every area applies to every trade (`trade_id` null). A trade the data does not list is refused by the client logic and by the server. No trade name is invented; a listed trade is shown by its code | Hardcode HVAC, plumbing, electrical |
| D-5 | Screen | `/service-zones` in `apps/contractor`, inside `Protected`. One H1 "Service areas"; a scope picker ("The company" or a technician by the first eight characters of its id, as the roster does); the current set as rows (region name, ZIP or "all ZIP codes", trade or "every trade", coverage); an add form (region, ZIP of that region or the whole region, trade when listed); "Save service areas". A chosen ZIP is stored with its region id so the zone names both | Separate pages per scope |
| D-6 | Coverage display | `coverageOf` compares each zone with the reported regions: `covered` (ZIP listed by its region, or an open region), `closed` (region not open yet) or `outside` (no region lists the ZIP, or the region is unknown). An outside zone is kept and labelled "Outside coverage", never hidden or dropped (acceptance criterion 2) | Drop such zones silently |
| D-7 | Version semantics (D-15) | Save sends `expected_version` = the version of the zones read for the selected scope, which is the contractor version also for a technician. A conflict (409) reloads the latest set, remounts the editor from it (keyed by scope and version) and shows the conflict state; the draft is never sent over a newer set. One idempotency key per submission (`useCommand`) | Merge the draft over the latest |
| D-8 | Roles (R10) | The `NAV` table gains "Service areas" for `contractor_admin`; `offersSection` reads the same table. A technician sees no entry and opening the URL shows the forbidden state without requesting the options; a 403 renders the same state | A separate guard |
| D-9 | Reporting | Funnel events `service_zones_viewed`, `service_zones_saved` (names only: no region, ZIP, trade or id) | |
| D-10 | Matrix and counts | `getServiceZoneOptions` joins the FIX-SUP-005 matrix (allow administrator of A and staff; deny the standard seven). Counts: Supply routes 38 to 39, public-side 27 to 28, allow 52 to 54, deny 283 to 290; operations 133 to 134; bootstrap 133 to 134; published routes in the API contract test 130 to 131. A dedicated test proves the regions and ZIP lists are exactly what Home Intelligence answers, trades are empty until data exists, and a failing geography read answers no partial list | |
| D-11 | Contract and spec | OpenAPI `getServiceZoneOptions` and `ServiceZoneOptionsResponse`; generated artefacts and client regenerated. Home Intelligence amendment (`ListServiceRegions` on the facade, manifest) and Supply amendment (`ListTrades`, manifest, application contract test) | |
| D-12 | Not in scope | Loading the pilot geography (77406 and 77407 as region coverage) is an operations data step through `updateServiceRegionCoverage`, not code here; ZIP-list coverage replacing the interim D7 reading in `ServiceAreaPort` is FIX-SUP-002 hand-off H-11, left to its owner; map boundaries (FD-01 statement 6: ZIP list now); availability and minimum ticket (OD-SUP-001-01 is not touched: this screen sets no amount) | |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| A ZIP no region lists is outside coverage | `service-zones.test.ts` "shows a ZIP no region lists ..." | `coverageOf` returned `covered` for an unlisted ZIP | failed; restored |
| No ZIP list in the app | `source-scan.test.ts` "holds no ZIP code ..." | Added a quoted five-digit ZIP to a source file | failed; restored |
| Only who may set zones may read the options | `supply-matrix` row `getServiceZoneOptions` and the inventory | Swapped the route's permission to `contractor.read` (technicians hold it) | the row's deny cases, the inventory and the size pin failed; restored |
| Only the administrator is offered the screen | `org-context.test.ts` | Added `technician` to the "Service areas" NAV row | "lists only entries that name the role ..." and "offers the service areas to the administrator only" failed; restored |
| A region with no ZIP coverage is never offered | `geography.integration.test.ts` (real facade) | Removed the no-coverage filter | "the facade lists only regions that have ZIP coverage" failed; restored |
| Trades fail closed | `service-zones.test.ts` (client logic), `service-zones.test.tsx` (screen) | Disabled the unlisted-trade refusal in `addZone`; separately forced the trade selector to show with no trades | "refuses a choice the data does not offer" and "refuses a trade when the trade list is empty", then "with no trade list shows no trade choice ..." failed; restored |
| A conflict reloads and never overwrites | `commands.test.ts` "on VERSION_CONFLICT refetches once ..." (and the con-007 conflict browser test) | Removed the refetch call from `submitCommand` | the named test failed (two renewal tests failed too, they share the runner); restored |

Also: `service-zones.test.tsx` (list, outside-coverage label, picker, trade fail-closed, no regions), the Home facade integration test (`ListServiceRegions` returns sorted coverage from the data and leaves out a region with none, the 0017 placeholder included, on the real facade), the browser spec `con-007-service-zones.spec.ts` (signed-out redirect on the real API; save survives reload; outside coverage; conflict not overwritten; no trade list; listed trade submitted; technician scope at the contractor version; no regions; server 403; technician role forbidden with no options read; axe on each), and the `con-001` navigation assertion.

## 4. Out of scope and designed around

- **Pilot geography not loaded (the precondition):** `ListServiceRegions` leaves out any region with no ZIP coverage (review M-1), so in a migrated environment, where migration 0017 holds only the placeholder region with empty coverage, the screen truthfully says "No service areas are set up yet" and the placeholder is never offered. Areas appear once operations loads the pilot geography (the six-community cluster, ZIP list 77406 and 77407, FD-01 F-1 and F-4) through `updateServiceRegionCoverage`. Nothing is seeded by this requirement.
- **OD-W2-03 (trade list, founder):** open. Fails closed (D-4).
- **OD-SUP-001-01 (minimum ticket):** not touched.
- **Accepted notes:** N-2, the declared 404 of `getServiceZoneOptions` never fires (an unknown company is 403, H-3), as on the sibling routes. N-3, no browser test of a refused options read; the StateView path is covered by the unit tests of the shared view.

## 5. Evidence

Filled at delivery (see the completion record).
