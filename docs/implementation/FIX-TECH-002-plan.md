# FIX-TECH-002 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-TECH-002.md` (job-offer inbox; Wave 4, sequence 06, P0; client `apps/technician`; dependencies FIX-FUL-001 to 005, FIX-SUP-005, FIX-TECH-001 DONE). Review tier **STANDARD** (presentation; no server surface added).
**Branch:** `req/FIX-TECH-002-job-offer-inbox`, worktree `/Users/nawaz/projects/fixora-tech002`.

## 1. Phase 1 plan

### 1.1 Understanding

One new authenticated screen in the technician app, `/offers`: the technician's open job offers as the server states them, with expiry, a blocked state and an empty state. The server half exists (FIX-FUL-002 Part B, authorization proven by FIX-FUL-005's matrix). The client displays; it decides nothing.

### 1.2 Routes the inbox drives (no new route, no migration, registry v20 unchanged)

| Operation (existing)                                             | Path                                                      | Permission       | Use                                                                                                                            |
| ---------------------------------------------------------------- | --------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `listMyJobOffers`                                                | `GET /technician/job-offers`                              | `job-offer.read` | the open offers, soonest expiry first, area level only                                                                         |
| `getJobOffer`                                                    | `GET /technician/job-offers/{offerId}`                    | `job-offer.read` | only for an offer that was on screen and has left the list, to learn its closed state (expired, withdrawn, accepted elsewhere) |
| `getOrganizationMemberships`, `getMyTechnician`, `getContractor` | FIX-TECH-001's three self reads (`loadTechnicianContext`) | as TECH-001      | the technician status that explains a blocked or empty inbox                                                                   |

The A-5 list query (`ListMyJobOffers`) already exists from FUL-002 Part B; nothing is amended. Accept and decline (`acceptJobOffer`, `declineJobOffer`) are FIX-TECH-003 and are **not** called here (a source scan pins it).

### 1.3 Decisions (product mechanics, adopted under the owner's 2026-11-03 rule; none is a founder, legal or commercial value)

- **D1 Pull-based, polling.** OD-W4-07 fails closed to "in-app only"; notifications, push and SMS are Wave 7 and are not built. FIX-API-006 gives the SSE foundation but **no offer stream route is mounted**, and adding one is server surface this requirement avoids. The inbox therefore polls `listMyJobOffers` every 30 seconds while the page is visible and refetches when the page becomes visible again, plus a manual "Refresh" button. 30 seconds is a client refresh cadence (it carries no business meaning and is a named constant `POLL_INTERVAL_MS`); it is not a policy value. Polling is a convenience projection; every answer is authoritative and replaces the previous one (Client Standard section 20).
- **D2 Honest expiry.** The only instant the client has is the server's `expires_at`; the DTO and the client carry no server "now". The countdown is **display only** and is computed on the device clock; the absolute expiry time is always shown beside it so a skewed device clock is visible. It decides nothing: no action exists in this requirement, and TECH-003's accept is decided by the server. When the device clock reaches `expires_at` the row is shown as "Expired" and inert immediately and a refetch is made at once; the next server answer (which excludes expired offers in SQL) is what removes it. A row never turns from expired back to open on the device clock alone, and an offer is never shown open when the server's `state` is not `OFFERED`.
- **D3 Closed and vanished offers shown as such.** The list returns only `OFFERED` rows. An offer that was on screen and is absent from the next answer is kept in a "No longer open" section for the life of the page (component memory only) and its closed state is read once with `getJobOffer`: `EXPIRED`, `WITHDRAWN`, `ACCEPTED`, `DECLINED` each get fixed copy; any other or unknown value, or a refused/failed read, reads "No longer open" with no invented reason. These rows have no action. Nothing is stored beyond the page.
- **D4 Blocked, empty, error states.** The blocked reason is the server's technician **status** (the closed value TECH-001 already displays), read with the existing self reads; the client never computes eligibility. The state table:
  - list refused with 403 (`FULFILLMENT_ACTOR_NOT_PERMITTED`) and the context shows a profile: **blocked**, showing the status heading, code and meaning from TECH-001's `status-copy`;
  - list refused with 403 and no technician profile anywhere: **no technician profile** (same wording as TECH-001);
  - list answered with offers: the list, plus, when the status is not `ACTIVE`, a notice naming the server status (the server decided what to return);
  - list answered empty: **empty**, plain, "normal while matching is not switched on", with the pull-based note (no notifications yet);
  - any other failure: the shared retryable state view with the support reference; an expired session keeps the screen mounted (TECH-001 `useLoad` rules).
    The eligibility reason codes and credential alerts remain TECH-001 hand-off H-1 (server read for technicians); this requirement does not close it and says so.
- **D5 Area only.** Per OD-W4-09 (fails closed) the DTO carries trade code, postal code (area), service region id and the homeowner availability windows. The screen renders the trade, the postal code and the windows. It renders **no** street address, name, contact, coordinate, price, distance or earnings (none is in the DTO, OD-W4-03/08), no service-request id and no region id (opaque). Source and e2e scans pin it; the e2e also asserts the rendered DOM and the network answer contain none of a planted address-like field (the mock includes none, so the scan is on the allowlist the screen reads: the view model copies only the named fields).
- **D6 Contractor administrator.** Not special-cased: the list route is `technician: 'self'` and `job-offer.read`; an administrator who is not a technician gets 403 and sees "no technician profile". No client role comparison (ADR-0012 R10).
- **D7 Accessibility.** One `h1`; the list is a `<ul>` of `<article>`s with headings; state by text, never colour alone; the countdown text sits in a `<time datetime>` element and is **not** a live region (no per-tick announcements); the refresh result and state changes use the shared `role=status/alert` regions; 44px targets; axe on the main states.
- **D8 Reporting.** New funnel event `job_offers_viewed` (name only, no ids); `load_failed` via `useLoad`/the poll, redacting reporter unchanged.
- **D9 Navigation.** A "Job offers" link in the app shell (signed-in only; never an access decision).

### 1.4 Files expected to change

`apps/technician/src/{lib/offers.ts, lib/offers.test.ts, lib/routes.ts, lib/reporting.ts(+test), lib/source-scan.test.ts, components/job-offers.tsx, components/job-offers.test.tsx, components/app-shell.tsx, app/offers/page.tsx, app/globals.css}`, `tests/e2e/src/specs/tech-002-offers.spec.ts`, this record and the requirement status line. No change to `apps/api`, `packages/*`, `contracts/*`, any domain, any manifest or shared harness file.

### 1.5 Acceptance criteria mapped to tests

| Criterion                                                       | Test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open offers render with server-stated expiry; expired are inert | unit `offers.test.ts` (view state from `state` and `expires_at`; an `OFFERED` row past expiry is `expired`; non-`OFFERED` is never open); component test (expired row has no action and says Expired); the intermediate device-clock flip to Expired is unit-covered (`OfferCard` at a fixed `nowMs`, and `nextExpiryMs` from the current time); e2e covers the server side (an offer that reaches its instant triggers a refetch and is then shown as a closed row with the server's state); e2e also covers the open offer showing expiry time and remaining; an open row with a null or unparseable expiry reads "Expiry unknown" (unit) |
| Blocked and empty states render with the server's reason        | e2e: 403 with a `SUSPENDED` profile shows the status code and meaning; empty list shows the empty state; unit: state selection                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| No address beyond the allowance in DOM, network, logs           | unit: the view model contains exactly the allowlisted keys; source scan: no address-like field names, no `service_request_id`, no `console.` of offers; e2e: DOM text of an offer with extra hostile fields in the mocked answer shows none of them                                                                                                                                                                                                                                                                                                                                                                                         |
| Accessibility and responsive baseline                           | e2e axe on the main states (list, empty, blocked x2, error, no-profile, closed-row, status-read outage, failed refresh); the refresh-replace and narrow-viewport tests have no axe check; narrow viewport has no horizontal scroll                                                                                                                                                                                                                                                                                                                                                                                                          |
| Only the read routes are used                                   | source scan: the operations named in the offers modules are exactly `listMyJobOffers`, `getJobOffer` plus TECH-001's three; `acceptJobOffer`/`declineJobOffer` appear nowhere                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Polling does not become truth / unmount stops polling           | unit `poller.test.ts` (fake timers, the poll loop is `lib/poller.ts`, plain code, because the technician app has no DOM test library, D15): unmount (`stop`) clears the interval and ignores a late answer; a re-start does not double intervals; each answer is handed over whole and replaces; e2e: manual refresh replaces the list; a failed poll keeps the last list under a `role=status` notice                                                                                                                                                                                                                                      |

Each key rule is broken by hand once and the named test must fail (record in section 3).

## 2. Hand-offs

- **H-1 (carried from TECH-001):** technician self read of eligibility reason codes and credential status; the blocked state shows the status only.
- **OD-W4-07 (open, fails closed):** no notification path exists; the inbox is pull-based and says so. Real-world usefulness of an offer before Wave 7 depends on the founder's answer (recommended: in-app plus a person phoning).
- **Provider:** technician-web ships `PUBLIC_AUTH_PROVIDER=none` in live environments until the owner's token cue; the e2e runs against the fixture/test provider as the suite does.
- **Real offers in the browser:** the E2E API composition mounts `stubFulfillmentRoutes` (a real call answers 500) and its authorizer cannot seed a Supply technician with Fulfillment offers, so every offer state is proven against a mocked API origin (the TECH-001 precedent); only the signed-out redirect hits the real app. Wiring real Fulfillment routes into the E2E composition is a follow-up (F-1) for FIX-VS-004's browser half. The server authorization is FUL-005's matrix.

## 3. Implementation record

### 3.1 What was built

`/offers` (protected) in `apps/technician`: `lib/offers.ts` (view model, phase, countdown text, list and closed-state reads), `components/job-offers.tsx` (`OfferCard`, `JobOffersScreen`: polling every 30 s while visible, refetch on visibility, manual Refresh, expiry-instant refetch, "No longer open" section, blocked / empty / no-profile / error states), `app/offers/page.tsx`, a "Job offers" nav link, the `job_offers_viewed` funnel event, and styles. Routes driven: `listMyJobOffers`, `getJobOffer` (plus TECH-001's three self reads). **No server route, migration, contract, census or registry change** (registry v20; `api.contract.test.ts` and `bootstrap.integration.test.ts` counts untouched).

### 3.2 Tests

- Unit (apps/technician): 90 passed + 1 todo in 11 files after the fix round (added: `offers.test.ts` 14, `job-offers.test.tsx` 5, `poller.test.ts` 5, source-scan +1, reporting funnel list updated).
- E2E: `tech-002-offers.spec.ts`, 12 tests in the `technician` project (signed-out redirect, open list with area-only DOM check and reads-only, expiry then server-closed row, empty, blocked x2, no profile, status-read outage on a refused list, failed refresh notice, outage and retry, manual refresh replacing the list, 320 px no horizontal scroll), axe on the main states.

### 3.3 Break-by-hand (each restored from a copy)

| Rule broken                        | How                                   | Test that failed                                                    |
| ---------------------------------- | ------------------------------------- | ------------------------------------------------------------------- |
| A non-OFFERED row is never open    | state check removed from `phaseOf`    | `offers.test.ts` "never open, whatever the clock says"              |
| Only allowlisted fields are copied | `...offer` spread in `toView`         | `offers.test.ts` "copies exactly the allowlisted area-level fields" |
| No accept/decline from the inbox   | `acceptJobOffer` named in `offers.ts` | `source-scan.test.ts` FIX-TECH-002 scan                             |
| Device clock closes an expired row | clock comparison removed              | `offers.test.ts` phaseOf and `job-offers.test.tsx` expired card     |

### 3.4 Not done / follow-ups

- Real Fulfillment routes in the E2E composition (F-1); real-data technician journey belongs to FIX-VS-004.
- Eligibility reason codes and credential alerts (TECH-001 H-1) remain open; the blocked state shows the server status only.
- Notifications (OD-W4-07, Wave 7): the inbox is pull-based and says so on screen.
- Accept and decline: FIX-TECH-003.

### 3.5 Fix round (STANDARD review: ACCEPT WITH MINORS)

1. **False "no profile" on outage.** A refused list whose technician self read fails (and no earlier read is held) is now a failure of the whole answer, so the first poll shows the retryable error state and a later poll keeps the last answer under the failure notice; it is never "No technician profile". E2E: 403 on the list plus 503 on the memberships read shows the error state, Try again then reaches the blocked state.
2. **Failed polls are visible.** After a good answer, a failed poll or Refresh keeps the last list and adds a `role=status` notice ("Could not refresh at HH:MM. Showing the last answer."); "Last updated HH:MM" always renders; a later good poll clears the notice. E2E covers it (with axe).
3. **Expiry timer.** The expiry refetch is scheduled from the current device time, so an instant already past no longer hides a later offer's timer. Unit: `nextExpiryMs` after the earliest instant picks the next one.
4. **Poll loop tests.** The loop moved into `lib/poller.ts` (plain code; the technician app has no DOM test library, D15) with fake-timer unit tests: unmount clears the interval and ignores a late answer, a re-start does not double intervals, each answer replaces and never merges, one request at a time, no poll while hidden.
5. **Plan honesty.** Section 1.5 now says the intermediate device-clock flip is unit-covered and the e2e covers the server-closed row.
6. **Defensive expiry.** An open row with a null or unparseable `expires_at` reads "Expiry unknown" (unit, `hasExpiry`).
7. **Wording.** "axe on the main states" (the refresh-replace and narrow-viewport tests have no axe check).
