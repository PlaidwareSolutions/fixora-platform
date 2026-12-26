# G-TECH-020-3 plan and record: the market's time zone on the technician's availability and appointment list

**Item:** G-TECH-020-3 (`docs/execution/wave-4/founder-decisions-needed.md`), what is left of FIX-TECH-004 hand-off H1 after G-TECH-020-1. Review tier **STANDARD**: two additive read fields; no command, permission, route, event, table, migration or personal data.
**Sources:** FIX-TECH-004 acceptance criterion "times are shown in the market's time zone as the server states"; FIX-TECH-020 plan section 8 and the Fulfillment amendment of 2026-11-24; ADR-0011 R1, P1, S4; FD-01 ("the time zone is market data, never a code constant").

## 1. Before

A technician typed availability in UTC, because `getMyAvailability` stated no zone. The appointment list stated none either; the single appointment and the job list do (`RegionTimeZonePort` over Home Intelligence `ListMarkets`). Markets own the zone: `home.markets.time_zone`.

## 2. Which market

- **An appointment** belongs to one request, so to one service region and one market. Each item of the list states its own zone. Settled by FIX-TECH-020.
- **Availability** is a list of instants of a person, not of a place. A technician can be matched wherever their own or their company's service zones reach, by region or ZIP code, and nothing stops those from lying in two markets. No document says which market counts then.

**Recommended option taken under the part-owner's standing instruction:** state one zone only when every place agrees; otherwise state none and list the known ones, so the technician says which zone a time is meant in. Nothing is guessed.

| Places of the technician | `time_zone` | `service_area_time_zones` |
| --- | --- | --- |
| all in one zone (one market or several) | that zone | that zone |
| in two zones | null | both, sorted |
| one known, one that no market covers | null | the known one |
| none, or Home Intelligence cannot be read | null | empty |

Rejected: the first or the most frequent market (a guess); the company's address (Supply holds none); the device's zone (FIX-TECH-004 forbids it).

## 3. Decisions

- **D-1. The zones are listed, not the places.** A technician may not read the company's service zones today (`technician.read` is the administrator's). Listing the zone per place would widen that, so only the zone names are answered.
- **D-2. Composed by the route (ADR-0011 R1).** Supply answers the technician's places (`serviceAreaOfTechnician`, the two zone lists its coverage rule reads); Home Intelligence answers the markets (`ListMarkets`, on the decision pool); `createServiceAreaTimeZoneReader` joins them. Supply declares no port. No table of another domain is read.
- **D-3. The person's own record first.** The places are read only after the domain's own guard accepted the caller. The refusals are unchanged.
- **D-4. A failed zone read never fails the availability.** It is null and an empty list.
- **D-5. Optional in the shared schema.** `TechnicianAvailabilityResponse` is also the administrator's answer, which does not state the fields. `getMyAvailability` always sends both. The save (`setMyAvailability`) answers the technician, as before, and takes instants, as before.
- **D-6. The trade of a zone is ignored.** A company zone for a trade the technician does not hold still counts. This can only give null where one zone would do, never a wrong zone.
- **D-7. The appointment list** reads the zones once per page, after its read transaction closed, through the existing port.

## 4. The two days a year when the clock changes (for the screen)

The wire carries instants, so the server has no ambiguity and refuses nothing for it. A screen that takes local times:

- **A time that does not exist** (Chicago, 14 March 2027, 2:00 to 2:59 AM): refuse it at the field and say why. Never move it silently.
- **A time that happens twice** (Chicago, 7 November 2027, 1:00 to 1:59 AM): ask which one, "1:30 AM CDT" or "1:30 AM CST". Never choose silently.
- **Length** is computed from the instants: 12 AM to 6 AM is five hours in March and seven in November.
- **A saved window that was not edited** is sent back with its own instants, never typed again from local text.

## 5. Tests

- Unit: `apps/api/src/composition/supply.test.ts` (one zone by region, ZIP code and both; another zone; two zones; unknown place; no place; failed read).
- Integration, domains: `schedule-facts.integration.test.ts` (list: two zones, no region, unknown region, failing and absent port, one read after the transaction); `service-area.integration.test.ts` (own and company places, never a colleague's or another company's).
- Integration, API: `technician-time-zone.integration.test.ts` (real markets, both routes, the clock changes of March and November 2027, refusals and the administrator's answer unchanged).
- Contract: `api.contract.test.ts` (both fields declared, nullable or a list, and not required).

## 6. Not here

The technician screens (`apps/technician`) still say UTC; they are being redesigned and take the fields up there.
