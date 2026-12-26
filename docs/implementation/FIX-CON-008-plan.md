# FIX-CON-008 - Implementation Plan (Availability overview)

**Requirement:** `docs/requirements/wave-3/FIX-CON-008.md` (Wave 3, sequence 19, P1; owner `platform`). Review tier STANDARD.
**Branch:** `req/FIX-CON-008-availability`, worktree `/Users/nawaz/projects/fixora-con8`, from `origin/main` at `084eeecc`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented.
**Binding sources:** ADR-0012 (R10: roles are opaque keys, the organization is resolved from the resource), ADR-0013, FIX-CON-001 and FIX-CON-003 plans (provider, `Protected`, `StateView`, roster, `useLoad`, role tables), FIX-SUP-002 (the availability routes), Marketplace Supply domain document (invariant 5: availability is supply intent; Fulfillment owns assignment), Client Experience Standard, gap G-3 of the Wave 3 outline.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Read route | **Exists.** `GET /api/v1/technicians/{technicianId}/availability`, operation `getTechnicianAvailability`, permission `technician.read`, organization resolved from the technician (`ofTechnician`); returns `TechnicianAvailabilityResponse` (`technician_id`, `version`, `windows[{starts_at, ends_at}]`, ISO instants). Matrix coverage exists from FIX-SUP-005 |
| Roster | `listTechnicians` (FIX-CON-003) pages the company's technicians (`limit` 1 to 50, `after`) |
| Write route | `setTechnicianAvailability` (POST, `technician.availability.set`, versioned) exists but **no Wave 3 screen sets availability** (G-3, requirement rule). Not called here |
| Overview route | No company-wide availability route exists. An overview needs one read per technician; no new server surface is built (see D-2) |
| Time zone | Windows are UTC instants; the pilot's local zone is not a value this app owns |

**Server surface found vs built:** found everything required; built none. No OpenAPI, matrix, count, domain spec or transcription change.

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Read-only | The screen never calls `setTechnicianAvailability`; no form, input or button that writes. A unit test scans the source for the write operation and the e2e test asserts no non-GET request leaves the page | A contractor-side edit (needs an amendment under G-3) |
| D-2 | No new route | The overview is the roster (`listTechnicians`, `limit=10`) plus one `getTechnicianAvailability` per row, each row loading and failing on its own. The page size of 10 bounds the fan-out; "Show more" appends the next page. A company-wide aggregate route would be new server surface the requirement does not need | A new `listAvailability` route (rejected: extra surface, matrix and count stacking for a presentation need) |
| D-3 | Supply intent copy | A standing note on the page: availability is what a technician has told Fixora they can work and is not a job assignment or a booking. The screen derives nothing from windows (no "available now", no coverage, no hour totals) and reads no Fulfillment data | Derived badges |
| D-4 | Time | Windows are shown in UTC (parsed as zoned instants, offsets converted), labelled "UTC", sorted by start for display only; same-day windows are written once. A value that is not an instant shows "Window unreadable", never raw text. No local zone is assumed (the pilot zone is not owned here) **Amended 2026-12-26:** windows are shown in the viewer's own zone with its short name, still converted from the instant; the zone is named at both ends when the clocks change inside a window | Browser local time |
| D-5 | Empty | A technician with no windows shows "No availability windows set." (calm, not an alert); a company with no technicians shows the same empty state as the roster | |
| D-6 | Authorization (R10) | The `NAV` table gets an `Availability` row for `contractor_admin`; `offersSection(role, href)` reads the same table, so menu and screen cannot disagree. A technician-role person sees no entry and opening the URL renders the forbidden state without requesting anything; a server 403 on a row renders the forbidden state for that row. No role-literal comparison | A separate guard |
| D-7 | Permission | Reuses `technician.read` through the existing reads: no new key, no seed change | |
| D-8 | Reporting | Funnel event `availability_viewed` (name only; no technician, window or identifier); the pinned list test is updated | |
| D-9 | Row content | Technician reference (first eight id characters, as the roster), the server-reported status through the existing closed label table, a link to the CON-003 detail, and the windows. No name or person field exists | |
| D-10 | Idempotency / concurrency / audit | Not applicable: reads only, no command, no event. The `version` of the availability is not shown or used (it is the write's concurrency token, and nothing writes) | |
| D-11 | Not in scope | Setting availability (technician app, Wave 4, or an amendment); anything reading Fulfillment or assignments | |

**Known collision (PR #290, FIX-CON-004).** CON-004 also edits `routes.ts`, `reporting.ts` and the app README. On the merge keep both sides; the funnel-name order in `reporting.ts` must match the pinned list in `reporting.test.ts`.

**Review round 1.** D-4 now parses each end as a zoned ISO instant (`Date`), refuses impossible or zone-less values, converts offsets to UTC and orders by instant. The row-level forbidden copy names the technician's availability, not the page.

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| Read-only | `availability.test.tsx` source scan; `con-008` write-request assertion | Names the write operation in the screen source (a comment sufficed) | `availability.test.tsx` "never names the write operation" failed; restored |
| Administrator only (R10) | `org-context.test.ts` nav and `offersSection`; `con-008` technician-role case | Added `technician` to the `Availability` row | Both navigation tests failed; restored |
| Windows ordered, UTC, unreadable handled | `availability.test.ts`, `availability.test.tsx` | Replaced the start-order comparison with a constant | "orders windows by start" and "lists the windows in start order" failed; restored |
| Funnel name list | `reporting.test.ts` | Removed `availability_viewed` | The pinned funnel list failed; restored |
| Browser | `con-008-availability.spec.ts`: signed-out redirect (real API); windows, ordering, paging with cursor and `limit`, no writes, axe; one row failing and retry, axe; empty, axe; technician role (no entry, forbidden, nothing requested), axe; server 403 on a row | | |

## 4. Evidence

Contractor unit suite 139 passed (20 files); lint, typecheck and prettier clean for `@fixora/contractor-web` and `@fixora/e2e-tests`. E2E on a dedicated database and ports: `playwright test con-0 tech-001` 58 passed (all con-001/002/003/007/008/011 and tech-001), after updating the con-001 navigation expectation for the new entry. The API is untouched, so no API integration suite was run.

## 5. Completion

Pending independent review and merge; DONE only by reconciliation after merge.

## Reviews (completion)

Combined independent review at STANDARD tier (the risk-tiered depth's first use: client-only, read-only, zero server change): **ACCEPTED WITH NOTES** — no majors. The one minor (the timestamp parser trusted a prefix, so an offset instant would have carried the wrong UTC label and an impossible value would have rendered) was fixed at `b43019b4` with real parsing, UTC re-expression and the boundary unit cases; the row-level forbidden copy, the missing axe call and the recorded #290 collision note rode along. The reviewer reproduced every evidence claim (139-unit and 58-spec runs) and verified the read-only guarantee by scan and by browser (no non-GET request leaves the screens). Lead read of the fix diff passed. Coverage: pre-flight + CI gate (owner decision 2026-11-08).
