# FIX-TECH-018 - Phase 1 Plan and Implementation Record (technician: location and ETA permission behaviour)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-018.md` (Wave 5, sequence 20 of 23, P1; owner platform (client); app `apps/technician`). Review tier: **STANDARD** (presentation and test pins only; no server, contract, authorization, storage or privacy rule changes; the app's existing no-location behaviour is pinned, not changed).
**Branch / worktree:** `req/FIX-TECH-018-location-eta-permissions`, `/Users/nawaz/projects/fixora-wt-tech018`, from `origin/main` at `1664d133`.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. OD-W4-05 (location) and OD-W4-06 (ETA) were **open** when this row was planned (`docs/execution/wave-4/founder-decisions-needed.md`; decided option A for the alpha on 2026-11-29, founder round 31, section 0.1), so per the requirement's precondition ("or the no-location, no-ETA behaviour is built") and `docs/execution/wave-5/execution-sequence.md` ("with them unanswered it ships the no-location behaviour") this row builds option A of each. No founder, legal or commercial value is set.
**Server, contract, migration, permission, route, event:** none.
**Split:** Part 1 is this branch (the no-location, no-ETA behaviour pinned). The rest was waiting on the founder's OD-W4-05 and OD-W4-06; since founder round 31 (2026-11-29) both are decided option A for the alpha, so the rest is not built for the alpha and is looked at again before the invited beta (sections 0.1 and 6).

## 0. Status of this row and what it leaves for FIX-TECH-016

### 0.1 Status of this row

By the lead's ruling (2026-11-29), the requirement stays **IN PROGRESS**, recorded as "Part 1: the no-location, no-ETA behaviour pinned". As first ruled, the acceptance criterion "Where allowed, location stops on arrival" could not be met while OD-W4-05 and OD-W4-06 were open, and both went to the owner in the next question round (they were answered in founder round 31; see the update below). Nothing in this branch marks it DONE.

**Update 2026-11-30 (founder round 31).** OD-W4-05 and OD-W4-06 were decided by the owner on 2026-11-29 (`docs/01-business/founder-decisions/founder-round-31.md`): "option A for both, for the alpha. No location is captured and no ETA is shown; en route and arrival are taps. To be decided again before the invited beta." The criterion "Where allowed, location stops on arrival" is therefore not applicable for the alpha (no location is ever allowed, so nothing has to stop), and is revisited when OD-W4-05 is decided again before the invited beta. That is a deferral with a named revisit point, not a met criterion. The requirement stays IN PROGRESS; the lead decides at reconciliation. The per-criterion status is in the requirement's Parts section.

### 0.2 What this row leaves for FIX-TECH-016 Parts 3 and 4 (not built, by lead ruling; for the alpha by founder round 31 and the lead rulings of 2026-11-30)

FIX-TECH-016 Parts 1 and 2 are merged. Parts 3 and 4 are **not built** by the lead's ruling, and this row builds nothing of theirs:

- **Part 3 (OD-TECH-016-01):** nothing about photos on the device. No photo, evidence metadata or upload link is held, queued or replayed here.
- **Part 4 (G-TECH-016-1, G-TECH-016-2):** no notes queue and no completion checklist queue.

The offline queue (`lib/offline-queue.ts`, `lib/offline-replay.ts`) is untouched. The en-route and arrival taps keep the Part 2 behaviour: refused offline, nothing sent or kept.

## 1. Understanding

A technician on the appointment detail taps "I'm on my way" and later "I've arrived". With location disallowed (OD-W4-05 decided option A for the alpha, founder round 31) the app must request no location permission, read no position, send no coordinates and promise no location in its words; with no ETA source decided (OD-W4-06 decided option A for the alpha, founder round 31) it offers no arrival estimate. The explicit taps are the state transitions (Technician App Specification section 7, journey 2: "Location supports operations but does not replace explicit state transitions") and keep working whatever the browser's geolocation permission is (requirement AC 2). Section 17 ("No background location promise until supported and approved") and Client Experience Standard section 18 ("Location access must be purpose-specific") are met by asking for nothing.

### 1.1 Facts from the code (base `1664d133`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | No technician source names `navigator.geolocation`, `getCurrentPosition`, `watchPosition`, `permissions.query` or `UpdateOperationalLocation`; the bare word `geolocation` appears only in the security header | `apps/technician/src/lib/source-scan.test.ts` (FIX-TECH-004/005 block, "location is never read or requested") | The requirement's main rule is already met; this row adds wider pins |
| F2 | Every technician response carries `Permissions-Policy: camera=(), microphone=(), geolocation=()` | `lib/security-headers.ts`, `proxy.ts` | The browser cannot prompt for location on this origin even if code asked (defence in depth) |
| F3 | The en-route and arrival requests are `markTechnicianEnRoute` / `markTechnicianArrived` with body `{}`; the contract's `DispatchCommandRequest` is `additionalProperties: false, properties: {}` | `lib/appointment-actions.ts` `sendProgress`; `contracts/api/openapi.yaml` | No field can carry a position or an estimate; the server refuses one |
| F4 | `updateOperationalLocation` (`POST /technician/location`) exists in the contract and always refuses `FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED`; the app never calls it (the operation pin lists the app's calls) | `contracts/api/openapi.yaml`; `source-scan.test.ts` "calls no operation outside ..." | Unchanged; the new pin names it and `recalculateEta`-like names explicitly |
| F5 | No ETA field, input or copy exists. "Arrival window" in `components/visit-time.tsx` is the appointment window the technician books (FIX-TECH-020), whose length the server states: it is not an estimate of arrival | `components/visit-time.tsx` | The ETA scan bans estimate words, not "arrival window" |
| F6 | The only words about location say it is NOT used: "Fixora does not read or send your location." (under the maps link, FIX-TECH-005 D4) | `components/appointment-detail.tsx` | The copy pin allows a sentence naming "your location" only when it denies use |
| F7 | `<track kind="captions" />` (a media caption element) is the only use of the word "track" | `components/brief.tsx` | The tracking-copy scan bans `tracking`, `tracked`, `tracks`, "live location" and similar, not the element |
| F8 | The appointment taps' unmocked journey (`tech-016-appointment-taps.spec.ts`) seeds a real visit with `seedVisit` and taps through the real E2E composition | `tests/e2e/src/specs/tech-016-appointment-taps.spec.ts` | The new unmocked spec uses the same seeding, no `page.route` |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **No location (OD-W4-05 option A, fail closed)** | Keep the existing behaviour: no permission request, no position read, no coordinates sent, no call of `updateOperationalLocation`. A pure module `lib/location-eta.ts` states it once (`LOCATION_ETA`: `requestsLocationPermission`, `sendsCoordinates`, `offersArrivalEstimate`, all `false`, frozen) and owns the progress body (`PROGRESS_BODY`, a frozen `{}`) that `sendProgress` sends | Building option B behind a flag (a consent step, a retention class and counsel are the founder's; inventing them is forbidden); a runtime feature flag (the Wave 1 decision: no flag store) |
| D-2 | **No ETA (OD-W4-06 option A)** | No arrival estimate is offered, asked for or shown; no input exists for it | A technician-entered estimate (option B: the founder's decision) |
| D-3 | **The guard** | `carriesLocation(value)`: a pure predicate that is true when any key, at any depth of a plain object or array, names a position or an estimate (`lat`, `lng`, `lon`, `latitude`, `longitude`, `coords`, `coordinates`, `position`, `location`, `geolocation`, `accuracy`, `altitude`, `heading`, `speed`, `eta`, `eta_*`, `*_eta`, `estimated_arrival*`, `arrival_estimate*`); values are not read. Used by the unit tests on every progress body and mirrored in the browser spec on every request body | A runtime strip of such keys before sending (would hide a bug instead of failing a test); reading values (an address string is not a coordinate) |
| D-4 | **Copy** | Unchanged. The app says nothing that promises location; the one sentence about location denies it. No new explanation is added near the taps: nothing is asked, so there is nothing to explain (CES section 17 applies when a permission is requested) | A new "Fixora does not use your location" notice on every appointment (new copy without a need; the maps note already says it where an address is shown) |
| D-5 | **Denied and granted permission** | Browser specs run the real journey in a context with geolocation **granted** (and a position set) and in one with it **not granted** (denied by the headless browser); in both the taps work, no geolocation or Permissions API call is made, and no request body carries a location key | Revocation as a third case (with no use of the API, revocation is the not-granted case; the spec states so) |

## 3. Acceptance criteria to tests

| Criterion | Test |
| --- | --- |
| With location disallowed, no permission request and no coordinates are sent | unit `lib/location-eta.test.ts` "the progress taps send exactly the frozen empty body" and "carriesLocation"; scans "no geolocation or Permissions API", "no coordinate or estimate field in any source", "no operation that carries a location or an estimate"; browser `tech-018-location-eta.spec.ts` both cases (API call counters at 0; every request body checked) |
| Denial and revocation leave the en-route and arrival taps working | browser `tech-018-location-eta.spec.ts` "not granted": both taps confirmed by the real server; "granted": the same |
| Where allowed, location stops on arrival | not applicable under OD-W4-05 option A for the alpha (founder round 31, 2026-11-29; OD-W4-05 was still open when this row was planned); revisit when OD-W4-05 is decided again before the invited beta: nothing is ever sent, so nothing has to stop. Pinned by the same scans; the "when decided" hand-off (section 6) carries it |
| No ETA offered (OD-W4-06) | scans "no arrival estimate input or word" |
| No words promising location | scan "no copy that promises location or tracking" |

## 4. Tests and break-by-hand

Unit and scan: `apps/technician/src/lib/location-eta.test.ts` (own file, so the shared `source-scan.test.ts` is not edited). Browser: `tests/e2e/src/specs/tech-018-location-eta.spec.ts` (unmocked: no `page.route`). Regression: `tech-005-enroute.spec.ts`, the technician unit suite.

Break-by-hand (commit first, restore after): (B1) `sendProgress` sends `{ latitude: 1 }`; (B2) a `navigator.geolocation.getCurrentPosition` call added to the detail's en-route handler; (B3) a `navigator.permissions.query({ name: 'geolocation' })` call added; (B4) an ETA input added to the detail; (B5) the words "Fixora shares your location while you are on your way" added.

## 5. Open decisions and gaps

- **OD-W4-05** (location) and **OD-W4-06** (ETA) fail closed exactly as registered: `UpdateOperationalLocation` refuses; no ETA is shown. No new register entry. **Decided 2026-11-29, option A for both, for the alpha (founder round 31); to be decided again before the invited beta.** The behaviour is unchanged: `UpdateOperationalLocation` still refuses and no ETA is shown.

## 6. When OD-W4-05 or OD-W4-06 is decided (hand-off)

**2026-11-30:** both were decided option A for the alpha in founder round 31, which needs no client work beyond Part 1. The items below apply if the decision taken again before the invited beta chooses option B or C.

- **OD-W4-05 option B** needs, before any client work: counsel's consent wording, a founder-set retention (FD-14 does not name location), the retention class on `fulfillment.technician_operational_locations`, a server `UpdateOperationalLocation` that accepts, and a change to `Permissions-Policy` (`geolocation=(self)`). The client then asks for permission at the en-route tap only, with the purpose stated, sends only while `EN_ROUTE`, stops on the arrival answer and on leaving the screen, and shows a clear state on denial or revocation while the taps keep working. `LOCATION_ETA.requestsLocationPermission` and `sendsCoordinates` change with it, and the scans in `location-eta.test.ts` are amended deliberately (the allowed file named), as FIX-TECH-005 D4 did for the maps link. Option C is a native-client question (requirement, out of scope).
- **OD-W4-06 option B** needs a contract field for the estimate and its server bounds; the en-route tap then offers it, validated locally against the server-stated limits. Option C (a routing provider) is a vendor and spend decision with an adapter on the server; the client shows only what the server returns.

## 7. Out of scope

Background location, a routing provider, any server, contract or header change, the offline queue (FIX-TECH-016 Parts 3 and 4, section 0), the service worker and shell (FIX-TECH-015, FIX-TECH-017).

## 8. Implementation record

**Audit result:** the requirement's behaviour already held in the code at `1664d133` (F1 to F7): no geolocation or Permissions API use, the progress body `{}`, no ETA field or input, and no copy promising location. This row therefore changes no behaviour; it states the decisions once and pins them.

**One change during the build:** the key predicate `carriesLocation` moved from `lib/location-eta.ts` to `lib/location-eta.test-support.ts`. It is used only by tests, and the existing FIX-TECH-004 scan (`source-scan.test.ts`) rightly refuses the words `latitude` and `longitude` in app source; the shared scan is not narrowed. The browser spec mirrors the same key pattern.

**New files:** `apps/technician/src/lib/location-eta.ts` (`LOCATION_ETA`, `PROGRESS_BODY`), `lib/location-eta.test-support.ts` (`carriesLocation`), `lib/location-eta.test.ts` (11 tests: the guard, the taps' body, seven source scans), `tests/e2e/src/specs/tech-018-location-eta.spec.ts` (3 unmocked journeys), this record.
**Changed:** `lib/appointment-actions.ts` (`sendProgress` sends `PROGRESS_BODY`; one import), the requirement status (IN PROGRESS). No server, contract, generated file, manifest, migration, event, permission, route, header or copy changed. No specification amendment: the behaviour is unchanged (the FIX-TECH-005 D1 and D8 record stands).

**Review fix round (2026-11-29, independent review of `f534d8f3`, two MINOR test gaps):** (m1) a new scan splits every identifier, key and test id into its words (camelCase, snake_case, kebab-case) and refuses any compound name holding a position, arrival, ETA or estimate word (`minutesToArrival`, `etaMinutes`, `userLat`, `positionWatch`, `arrival-estimate`), except a named list: the booked arrival window of FIX-TECH-020 (`arrival_window_minutes`, `arrivalMinutes`, `arrivalOf`, `no_arrival`, `visit_no_arrival`, `visit-no-arrival` in `lib/jobs.ts`, `lib/visit-time.ts`, `components/visit-time.tsx`) and the guard's own names. (m2) the control scan covers every file under `src/components` and `src/app`: a file holds no form control unless listed, and a listed file holds exactly the controls named, each list justified by its requirement. Break-by-hand: m1 failed for each of the five names above and the kebab test id; m2 failed for a numeric input in a new component, a time input in a new page and an extra input in `visit-time.tsx`. Technician unit suite 1160 passed (1 todo); `tech-018` browser 3 of 3. `location-eta.test.ts` now holds 12 tests.

### 8.1 Test evidence

| Check | Result |
| --- | --- |
| Technician unit suite (`apps/technician`, `vitest run`) | 62 files, 1159 passed, 1 todo |
| `pnpm --filter @fixora/technician-web run typecheck`, `run lint` | exit 0 |
| `pnpm --filter @fixora/e2e-tests run typecheck`; eslint on the new spec | exit 0 |
| `prettier --check` on every touched file | clean |
| Browser, technician project (`--no-deps`, ports 5950 to 5956, `fixora_test_tech018_e2e`): `tech-018`, `tech-005`, `tech-016-appointment-taps` | 17 of 17 passed |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `pnpm --filter @fixora/architecture-tests run test`; `pnpm test:architecture` | 38 files, 251 passed; 38 of 38 tasks |
| `check-planning-docs.mjs` | OK (189 files) |

### 8.2 Break-by-hand (committed tree first; each restored with `git checkout`; the tree was clean after each)

| Rule broken | Change | Test that failed |
| --- | --- | --- |
| B1 no coordinates sent | `sendProgress` body `{ latitude: 1 }` | unit: 4 (the taps' body, the body from the guard, the coordinate scan, and FIX-TECH-005's "no body field can carry a position"); browser (body `{ latitude: 29.6 }`): the real server refuses it, the tap is not confirmed |
| B2 no geolocation API | `navigator.geolocation.getCurrentPosition` in the en-route handler | scan "no geolocation or Permissions API"; browser (with B3): `uses` received `geolocation.getCurrentPosition` |
| B3 no permission query | `navigator.permissions.query({ name: 'geolocation' })` in the en-route handler | the same scan; browser (with B2): `permissions.query:geolocation` |
| B4 no arrival estimate | a minutes-until-arrival input next to the en-route tap | scan "offers no arrival estimate" |
| B5 no words promising location | "Fixora shares your location while you are on your way." added | scan "no words that promise location or tracking" |

### 8.3 Hand-off after founder round 31 (2026-11-30)

No code changes with this note. OD-W4-05 and OD-W4-06 are decided, option A for both, for the alpha (founder round 31, 2026-11-29): "option A for both, for the alpha. No location is captured and no ETA is shown; en route and arrival are taps. To be decided again before the invited beta." Part 1's pins stay as they are and are now the decided behaviour for the alpha, not a fail-closed stand-in. Before the invited beta the two questions are asked again; if either answer is option B or C, section 6 is the starting list. Until then the criterion "Where allowed, location stops on arrival" stays not applicable for the alpha, and the requirement stays IN PROGRESS for the lead's reconciliation.
