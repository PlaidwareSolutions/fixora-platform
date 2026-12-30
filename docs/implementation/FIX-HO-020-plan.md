# FIX-HO-020 - Phase 1 Plan and Implementation Record (homeowner: accessibility and analytics baseline)

**Requirement:** `docs/requirements/wave-7/FIX-HO-020.md` (status left as it is: this branch does not complete the row until it is reviewed and merged).
**Branch:** `req/FIX-HO-020`, from `req/FIX-HO-014-part4` (3fa7045a4), merged with `origin/main`, then with the renumbered `req/FIX-HO-014-part4` (8f9dab7ef); restarted on `main` after FIX-HO-014 merged (pull request #577, which carries Part 4 as migrations 0119 and 0120 and actor registry 38). This requirement adds no migration.
**Binding decision:** OD-W7-21 option A (lead-adopted 2026-11-23): non-personal operational events only (event name, app, version, session, route, correlation id), emitted to the observability abstraction (FIX-OBS-002), no vendor; automated accessibility checks plus a recorded screen-reader pass; no retention period and no numeric target.
**Precedent:** FIX-TECH-019 (`docs/implementation/FIX-TECH-019-plan.md`), whose checks A1 to A10 this row lifts into a shared module.
**Event catalogue:** `docs/implementation/FIX-HO-020-event-catalogue.md`.

## 0. Status and what is left open

- **Preconditions:** FIX-HO-014 (Parts 1 to 4), FIX-HO-015, FIX-HO-016, FIX-HO-017, FIX-HO-018 and FIX-HO-019 are merged screens on this branch's base (FIX-HO-016 is DONE on `main`, so no screen is left to its own checks). FIX-HO-013 (payments) is not built: `payment_ui_opened` is out (W7-C10).
- **Scope:** client only (`apps/homeowner`), the e2e harness and specs, and docs. No domain code, API contract, migration or analytics vendor.
- **Left open (fail-closed):** the sink stays `silentSink` outside Development (OD-HO-001-05, vendor open); no retention period (OD-W7-21 placeholder); no performance target (Homeowner App Specification section 18); the manual screen-reader pass is the owner's (G-HO-020-1).

## 1. Understanding

### 1.1 Facts from the code (base after the merges)

- `apps/homeowner/src/lib/reporting.ts` (FIX-HO-001 D12) was a deny-list: it dropped a report whose field NAME looked like a credential, key, email or subject, and passed any other field. Events were free strings; `FUNNEL_EVENTS` held FIX-HO-001's four, and every later requirement added its own names at its call sites.
- FIX-HO-002 and FIX-HO-003 reports carried `marketId` (a uuid); the address bar path was the reported `route` (an id-bearing path such as `/service/<request id>/complete` would have left the device).
- No report carried the app, the version or a session, and no API failure was reported (the API client already returns the failure kind and the correlation id it sent, `packages/api-client`).
- The service-work screens (FIX-HO-011, FIX-HO-012, FIX-HO-014) report nothing, by a source scan: no id or word of the scope, no statement and no answer may leave the device.
- No automated accessibility checks ran beyond the `checkAccessibility` axe fixture in some specs; FIX-TECH-019 has the A1 to A10 checks inline in its own spec.
- Merge fallout: after the HO-014 Part 4 and HO-019 merge, `submitReview` was an unclassified non-GET operation (`offline/mutations.test.ts` T-MU-1 failed).

### 1.2 Homeowner App Specification section 15 and section 20, against the screens

Mapped in the catalogue doc (its two last sections). The FIX-HO-004 to FIX-HO-008 names (`diagnostic_started`, `upload_failed`, ...) are kept as their requirements defined them: renaming would break their records and tests. New names: `scope_change_viewed`, `scope_change_approved`, `scope_change_rejected`, `service_signed_off`, `review_submitted`, `api_failed`, `runtime_error`, `feature_flag_exposed`, `provenance_unknown` (FIX-HO-003's drift report, now catalogued as an error), `pwa_install_prompt_failed` (renamed from the FIX-HO-018 error that shared a funnel name).

## 2. Decisions

| # | Decision |
| --- | --- |
| D-1 | **One catalog.** `src/lib/telemetry/events.ts` lists every event (67 rows): name, kind (`funnel` or `error`), the optional fields it may carry, what it means. `FUNNEL_EVENTS` is derived from it. The catalogue doc is its human copy; `telemetry-scan.test.ts` T-TS-6 fails when the two differ. |
| D-2 | **Accessibility checks A1 to A10** (FIX-TECH-019 D-2, lifted into `tests/e2e/src/harness/a11y-baseline.ts`): A1 axe with WCAG 2.0 to 2.2 A and AA tags; A2 no horizontal scroll at 320 CSS px; A3 stand-alone targets at least 44 x 44 at phone width (a link inside a sentence is exempt, WCAG 2.5.8); A4 one visible h1, no skipped heading level, one `main`, a named `nav`, `html lang`, summaries keep their disclosure marker; A5 every visible control named; A6 no positive tabindex, the skip link first and past the header, a visible ring on every Tab stop; A7 every invalid control names a visible message through `aria-describedby`; A8 the problem is announced (focus or a live region) and transient states sit in live regions; A9 nothing moves under reduced motion and the stylesheet holds the guard; A10 images have `alt`, videos a captions track. Widths 320 x 640 and 1280 x 800. |
| D-3 | **The reporter is an allow-list** of exactly ten fields, each with its own check: `kind`, `name` (a catalog name of that kind), `route`, `code` and `state` (closed vocabularies, `telemetry/vocabulary.ts`, with compile-time exhaustiveness over the app's own unions), `correlationId` (a uuid), `operation` (an operation id of the generated contract), `app`, `version`, `sessionId`. Any other field, any value outside its check, or an optional field outside the event's row drops the WHOLE report. |
| D-4 | **Routes are page templates** (`telemetry/route-template.ts`, the 36 pages of `src/app`): `/service/<id>/complete` is reported as `/service/[requestId]/complete`; a path of no page is `unmatched`; a value that is not path-shaped drops the report. |
| D-5 | **The stamp** (CES section 28): `app` = `homeowner`, `version` = the client version sent on every API request, `sessionId` = a random uuid made per page load, held in memory only (never the sign-in session, a token, the provider subject; never stored or sent to the API). Only the reporter sets them: a caller's own `app`, `version` or `sessionId` drops the report. |
| D-6 | **Service events through one helper** (`telemetry/service-funnel.ts`): the service-work screens may call only `useServiceFunnel()`, with a literal name of five and, for the four server-confirmed events, the correlation id of the command the server answered (`outcome.intent.correlationId`, `result.correlationId`, `answer.correlationId`). The source scan (`service-work/source-scan.test.ts`) holds this; the settled results of the sign-off and feedback commands now carry their correlation id. |
| D-7 | **Field telemetry** (`telemetry/field-telemetry.ts`): `observeApi` wraps the API client and reports `api_failed` with the operation, the failure KIND (`api`, `network`, `timeout`, `malformed`), the client view state and the correlation id the call sent; never the server's error code or message (an abort or a success reports nothing; a reporting fault never breaks the call). `startPageTelemetry` reports `runtime_error` (`uncaught_error`, `unhandled_rejection`) and `feature_flag_exposed` (the service worker switch, the app's one flag) once per load. |
| D-8 | **Accessibility fixes** found by the checks (section 6.2): 44 px targets for header links, stand-alone links, summaries and selects; a page heading (`StateView pageHeading`) on every error and not-found state that replaced a whole page; the date field's focus ring (`:focus-within`); the reduced-motion guard. |
| D-9 | **The market id is removed** from the FIX-HO-002 and FIX-HO-003 events: OD-W7-21 A lists no market, and a market narrows a home's location. `provenanceReports` no longer carries the non-uuid `'client'` correlation id. |
| D-10 | `pwa_install_prompt_failed` is the FIX-HO-018 error report's name (it had shared the funnel name `pwa_install_prompt_accepted` with kind `error`; one name, one kind). |
| D-11 | `submitReview` is classified with the other mutations that are never queued offline (merge fallout, T-MU-1). |

## 3. Acceptance criteria to tests

| AC | Evidence |
| --- | --- |
| AC-1 The agreed accessibility checks pass on every covered homeowner screen, with a recorded screen-reader pass | `ho-020-a11y-baseline.spec.ts` (chromium, real E2E composition, no `page.route`): every page that needs no visit, its refused states and its form errors, at both widths; a coverage test walks `src/app` so a new page fails until it is listed. `ho-020-a11y-service-live.spec.ts` (technician, real server): the request page, the scope page, the scope-change page (and its confirm state), the completion page before and after completion, its problem form error, its sign-off, and a member's refusal. The feedback section: the FIX-HO-020 test of `ho-014-feedback.spec.ts` (G-HO-020-4). The screen-reader pass: what the automation proves is recorded in section 6.4; the pass with real assistive technology is the owner's (G-HO-020-1), not claimed here. |
| AC-2 Correlation ids appear in client and server telemetry for the covered journeys | The live spec: `scope_change_approved` and `service_signed_off` carry exactly the `x-correlation-id` the page sent on the one answered command, and the API echoed it (the API logs it with the request, FIX-OBS-002); `api_failed` carries the id of the refused read, echoed. `review_submitted`: the stubbed feedback test. Unit: `field-telemetry.test.ts` T-FT-1 to T-FT-4; `completion-actions.test.ts`, `feedback.test.ts`. |
| AC-3 No analytics field carries personal data or free text (tested) | `telemetry-fields.test.ts` T-TF-0 (exactly ten fields, none named like personal data or content), T-TF-1 (closed values only), T-TF-2 (every event and optional field with personal samples: address, ZIP, email, phone, names, free text, ids, tokens), T-TF-3 (5000 seeded random reports), T-TF-4 (id paths delivered as templates); `reporting.test.ts`; `telemetry-scan.test.ts` T-TS-0 to T-TS-6 (emitters, literal fields, correlation sources, `payment_ui_opened` absent); the live spec's `nothingPersonal` (no id of the request, work order, change or household, no words of the visit, only the ten fields). |

## 4. Out of scope

- FIX-HO-013's `payment_ui_opened` (W7-C10): not catalogued; T-TS-3 fails if any source reports it.
- A vendor, a retention period, a numeric performance target or any performance timing.
- Critical workflow abandonment (section 20): not built (G-HO-020-2).
- Server-side changes: the E2E composition's consumers, any contract or migration.

## 5. Open decisions and gaps

| Id | Gap | Default in force |
| --- | --- | --- |
| G-HO-020-1 | The screen-reader pass with real assistive technology (VoiceOver on iOS Safari, TalkBack on Android Chrome), real touch and the browser's own 200 % text resize. The contrast of transient states (pointed at, pressed, focused) is checked by the machine since 2026-12-28 (A11, section 8); how it looks on a phone outdoors stays with the person. | Owner hand-off. The automated checks (section 6.4) are what this row claims; AC-1's "recorded screen-reader pass" is recorded as not yet done. |
| G-HO-020-2 | Critical workflow abandonment (section 20). | Not built: no event is better than a misleading one. A later part can follow FIX-TECH-019 Part 2's pattern. |
| G-HO-020-3 | Pages the baseline did not reach: `/account/restricted`, `/auth/callback`, `/diagnose/book`. | **Closed 2026-12-25** (section 7): all three are audited and the list of unreached pages is gone, so a new page fails the coverage test until it is audited. Loading states still show no h1 (they last until the first answer). |
| G-HO-020-4 | The E2E composition feeds only Customer & Identity's and (on request) Fulfillment's consumers, so no feedback request follows a live sign-off. | The feedback section's checks and `review_submitted` are proved against the stubbed API (`ho-014-feedback.spec.ts`). Wiring Engagement's consumers into the E2E server is server work for a later row. |
| G-HO-020-5 | Sign-up and forgot-password use the browser's native `required` validation, so a blank submit shows the browser's bubble, not an associated message (A7 cannot run there). | **Closed 2026-12-28** (section 8): every account form says itself what is missing. Before: recorded, not changed (FIX-HO-021's forms). |
| G-HO-020-6 | (Review m1.) The 44 px link rule uses `:only-child`, which ignores text nodes, so a link that is its paragraph's only element but sits inside a sentence also becomes a 44 px box and does not wrap (sign-in "Create an account", records no-homes link). Cosmetic; a later screen pass marks such links explicitly. | **Closed 2026-12-28** (section 8): such a link says `in-text`; a test finds one that does not. |
| G-HO-020-7 | (Review m5.) A failed screen read reports both `load_failed` (the screen) and `api_failed` (the call), and a retried command up to three `api_failed` with one correlation id; intended (they answer different questions); count by correlation id. | none (intended) |

Questions for the owner (recommended default first): re-admit a market id to reports? (no, keep out: OD-W7-21 A lists none); session id per page load or per tab? (per page load, in memory); who runs the screen-reader pass? (the owner, G-HO-020-1); abandonment? (a later part, G-HO-020-2).

## 6. Implementation record (2026-12-01)

### 6.1 What was built

- `src/lib/telemetry/`: `events.ts`, `vocabulary.ts`, `route-template.ts`, `field-telemetry.ts`, `service-funnel.ts`, and their tests (`telemetry-fields`, `telemetry-scan`, `route-template`, `field-telemetry`).
- `src/lib/reporting.ts` rewritten (D-3 to D-5); `app-context.tsx` stamps the reporter, wraps the API client (`observeApi`) and starts the page telemetry.
- The five service events in `scope-change-screen.tsx`, `completion-screen.tsx`, `feedback-section.tsx`.
- The market id removed (`property-screens.tsx`, `onboard-flow.tsx`, `property-dashboard/views.ts`).
- Accessibility fixes (D-8): `globals.css`; `StateView pageHeading` used by the household, status, property, onboarding equipment and done, intake, capture and result screens.
- `tests/e2e/src/harness/a11y-baseline.ts`; specs `ho-020-a11y-baseline.spec.ts`, `ho-020-a11y-service-live.spec.ts`; one FIX-HO-020 test in `ho-014-feedback.spec.ts`; the technician project runs `ho-020-*-live`.
- The catalogue doc; the homeowner README section.

### 6.2 What the checks found on the unmodified screens (fixed in this branch)

| Check | Finding | Fix |
| --- | --- | --- |
| A3 | Header navigation links, links alone in a paragraph, list item or cell, disclosure summaries and selects below 44 px at 320 | `globals.css` FIX-HO-020 rules (inline links keep their line) |
| A4 | Refused, error and not-found states that replace the whole page had no h1 (household, status, property, equipment, onboarding equipment and done, intake, capture, result) | `StateView pageHeading`: the page's own heading above the state |
| A6 | The maintenance form's date field showed no focus ring on its calendar button stop (Chromium matches neither `:focus` nor `:focus-visible` on the field there) | `input[type='date']:focus-within` ring |
| A9 | No reduced-motion guard (nothing animates today) | `@media (prefers-reduced-motion: reduce)` guard |
| A6 (check) | The support page has no control in `main`, so "lands past the header" had nothing to land on | the check accepts focus leaving the header when main and footer have no control |

### 6.3 Checks

| Check | Result |
| --- | --- |
| `apps/homeowner` vitest | 138 files, 1127 tests passed |
| `pnpm test:architecture` (`tests/architecture`) | 36 passed |
| `node --test scripts/**/*.test.mjs` | 1561 of 1564 passed (1 skipped). Two failures: the known Railway spend test, and the reconcile check `MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-HO-020` (a `FIX-HO-020:` commit is reachable while the status is READY), which is expected because this branch must not set DONE (the completing pull request does, owner decision 2026-11-29) |
| Final e2e, after the merge of `req/FIX-HO-014-part4` (API rebuilt, fresh database), chromium | 262 passed: `ho-020-a11y-baseline`, `ho-014-feedback`, and regressions `ho-001` to `ho-007`, `ho-012-scope-change-states`, `ho-014-completion-states`, `ho-016-records-states` |
| technician | 13 passed: `ho-020-a11y-service-live`, `ho-011-scope-live`, `ho-012-scope-change-live`, `ho-014-completion-live` |
| pwa | 18 passed: `ho-018-pwa` (the renamed install error) |
| prettier `--check` on every touched file | clean |
| `apps/homeowner` tsc, eslint | clean (one pre-existing warning in `diagnose-views.tsx`, not touched) |
| `tests/e2e` tsc, eslint | clean |
| `ho-020-a11y-baseline.spec.ts` (chromium) | 135 passed |
| `ho-020-a11y-service-live.spec.ts` (technician) | 3 passed |
| `ho-014-feedback.spec.ts` (chromium, with the FIX-HO-020 test) | 5 passed |

### 6.4 What the automation proves of a screen-reader pass (G-HO-020-1 holds the rest)

Every covered screen: one h1 and no skipped level, landmarks (`main`, a named `nav`), `html lang`, a name on every control, the skip link first, a visible focus ring on every Tab stop, error messages tied to their fields and announced, transient states in live regions, and axe's name, role and value rules. Not proved: how VoiceOver and TalkBack read the screens, gestures, rotor and heading navigation, real touch, text resize.

### 6.5 Break-by-hand (each break applied alone to the committed tree, the named test run, the file restored)

| Rule broken | How | Failed |
| --- | --- | --- |
| A personal field admitted | `address` added to `REPORT_FIELDS` | `telemetry-fields` T-TF-0, T-TF-3; `reporting.test.ts` "has no field for an address, a ZIP, a market ..." |
| The route not templated | `out.route = route` (the address bar path) | T-TF-2, T-TF-3, T-TF-4; `reporting.test.ts` D-4; `field-telemetry` T-FT-1 |
| A name not in the catalog | `report('zone_check_done', ...)` in `onboard-flow.tsx` | `telemetry-scan` T-TS-1, T-TS-2 |
| The correlation id removed from `service_signed_off` | `funnel('service_signed_off')` | first run: nothing failed (the scan checked the second argument only when present); the scan now requires it on every server-confirmed event, and then `source-scan` FIX-HO-020 D-6 failed (the live spec's `sameCorrelation` would fail too) |
| A conditional event name not in the catalog (review M1: `appointment_cancelled` deleted from the catalog while `use-appointment-action.ts` reports `step === 'reschedule' ? … : 'appointment_cancelled'`) | the T-TS-1 conditional pattern | first: the pattern could not cross the quoted `'reschedule'`, so FIX-HO-010's two events were reported but uncatalogued and dropped; the pattern now crosses quotes, and T-TS-1, T-TS-4 and T-TS-6 failed |
| The market id re-admitted | `marketId` added to `REPORT_FIELDS` | `reporting.test.ts` "drops a report carrying {marketId}", T-TF-0, T-TF-3 |
| Browser breaks | see section 6.6 | |

### 6.6 Browser break-by-hand

Four breaks in four distinct places, one build, `ho-020-a11y-baseline.spec.ts` run (89 passed, 46 failed), every file restored and the app rebuilt. Each break failed its own check:

| Rule broken | How | Failed |
| --- | --- | --- |
| A3 44 px targets | the FIX-HO-020 link rule's selectors disabled | "A1 to A5, A10 at 320" on 43 screens: `A3 target a[Support] 60x20`, `a[Home] 45x20`, `a[Back to your home] 142x20`, ... |
| A9 reduced motion | the `prefers-reduced-motion: reduce` guard renamed away | "A9 reduced motion": `reducedMotionGuard` false |
| A7 error association | `aria-describedby` removed from the maintenance fields | "A7, A8 ... /maintenance (the maintenance form open)": `A7 maintenance-new-performedOn: no aria-describedby`, `... describes no visible message` |
| A4 one h1 | `pageHeading` removed from the result page's error and not-found states | "A1 to A5, A10 at 320" and "at 1280" for `/diagnose/result (refused: no such case)`: `A4 h1 count 0` |

## 7. Repository proof completed (2026-12-25)

Read again against the code on `main`: what the acceptance criteria still lacked without a person or Staging. Tier STANDARD: screens change what they show in a failed state. No route, contract, migration, permission or vendor changes. Status stays `IN PROGRESS`.

### 7.1 What was missing

| Criterion | Gap found | Now |
| --- | --- | --- |
| AC-1 | Three pages were registered as unreachable by the baseline. Two are plain pages; the third became reachable with FIX-FUL-006 | `/account/restricted`, `/auth/callback` (failed) and `/diagnose/book` (refused) in `ho-020-a11y-baseline.spec.ts`; the booking offer, its review, no offer and a failed send in `ho-020-a11y-service-live.spec.ts` |
| AC-1 | Whole-page error states were audited for some pages only | One test makes the real API unable to check any sign-in and audits every signed-in page at both widths |
| AC-1 | The pages the service worker draws offline, and the kept copy inside a screen (FIX-HO-019), had no accessibility check | Axe and the structural checks at both widths in `ho-019-offline.spec.ts` |
| AC-2 | The server half was read from the echoed header, never from the server's telemetry | The browser composition writes the API's request lines as production does; the live spec finds the client report's id in exactly one line of that operation, with its status and the route pattern, for the booking, the approval, the sign-off and the refused reads |
| AC-2 | The events of a thing Fixora created carried no correlation id, so onboarding, diagnosis and booking could be joined to the server only when they failed | `household_created_viewed`, `property_created_viewed`, `diagnostic_started`, `capture_submitted` and `booking_request_sent` carry the id of the command Fixora answered (allowed by OD-W7-21 A); T-TS-7 holds it |
| AC-3 | Nothing | T-TF-0 to T-TF-4, T-TS-0 to T-TS-6 and the live spec's `nothingPersonal`, which now also covers the booking |

### 7.2 Product faults found and fixed (existing words only)

- **No page heading when a read fails.** Eleven signed-in pages lost their `h1` when their read failed: the terms, pending account, home, household creation, adding a home, waitlist, start of a diagnosis, privacy, passkeys, booking and request pages. So did the failed provider return and the "sign-in unavailable" state of any protected page. Each now keeps its own heading above the state, as D-8 did for the others.
- **Small links offline.** On the offline page and the kept reads, "Try again" and the link to the kept history were 18 px high at phone width; links there are now at least 44 x 44.

### 7.3 Broken by hand

The new checks were run on the unchanged screens first and failed on each fault of 7.2 (`A4 h1 count 0` on the pages above at both widths; `A3 target a[Try again] 66x18`), and T-TS-7 and the `diagnostic_started` test failed before the ids were added. No browser check reaches seven of the headings (the review of 2026-12-25 took them out and nothing failed). They have checks of their own since: `protected.test.tsx` for "sign-in unavailable", and `state-view.test.tsx`, which counts the named states in the source of the other five files. By hand: with `booking_request_sent` given the command's idempotency key instead of its correlation id, the live spec's booking test went red; restored, the four tests pass.

### 7.4 Left

- **A person:** the screen-reader pass (G-HO-020-1, `docs/runbooks/homeowner-screen-reader-check.md`). AC-1 stays open for it.
- `review_submitted` is still proved against a stubbed API (G-HO-020-4): the client half only. The server half is the same request line as every other operation's.
- Critical workflow abandonment (G-HO-020-2) is not an acceptance criterion and is not built.

### 7.5 Checks

Run locally on this change, against PostgreSQL and Redis in containers:

- Homeowner unit tests: 1267 of 1267. Types and lint of the homeowner app, the API and the browser tests: clean.
- Browser, `ho-`, `vs-` and `ful-` specs, `chromium` and `pwa` projects, one run: 424 passed, 27 failed. All 27 are in the four specs that write the web origin `127.0.0.1:3101` into their stubbed answers (`ho-003-mocked`, `ho-003-dashboard`, `ho-009-tracking`, `ho-010-technician-status`), and that run used another port. The same specs with the origin set to the port in use: 36 of 36.
- `ho-020-a11y-service-live` on the `technician` project: 4 of 4.
- Not run: Staging, and the screen-reader pass.

## 8. Forms, links and moving states (2026-12-28)

Tier STANDARD: screens and styles only. No route, contract, migration, permission or vendor changes. Status stays `IN PROGRESS`: AC-1 still needs the person's screen-reader pass (G-HO-020-1).

### 8.1 What changed

| Part | Before | Now |
| --- | --- | --- |
| Account forms (sign in, sign up, code, forgotten and new password; G-HO-020-5) | An empty field was refused by the browser's own bubble, which goes away and belongs to no field | `form-check.tsx`: the message stays, belongs to its field, is announced, and goes when the field is changed; the first wrong field has the focus. Refused is only what the browser refused before (empty, or not an address); no password rule (OD-HO-021-03) |
| Links inside a sentence (G-HO-020-6) | Drawn as a 44 px box, and by the shared theme as a pill, in the middle of the words | At least twelve links say `in-text` and flow with their words. `in-text-links.test.ts` reads the source, also behind conditions and in link components of the same file, and fails on a link that forgets to |
| Contrast of a control pointed at, pressed and focused (A11) | Left to the person | `a11y-contrast.ts` measures the drawn pixels on every screen of the baseline, light and dark, at phone width |
| The person's runbook | A table for someone who knows screen readers; five pages missing | Step by step for anyone, about two hours a phone; `screen-reader-runbook.test.ts` keeps its pages equal to the app's |

### 8.2 Faults the new contrast check found, fixed in the shared theme

- **The menu entry just pointed at could not be read.** In the light look a bottom bar entry turned dark green on the dark bar (1.4 to 1); a phone keeps that state after a tap. The filled entry of the current page turned to its own background colour (1 to 1).
- **The focus ring of a bottom bar entry** was drawn around it, so the next entry covered one side and the page below the bar another. It is inside the entry now.

The theme is shared, so the technician, contractor and staff apps get both repairs.

### 8.3 What A11 does not say

**It runs at phone width and for the homeowner app only.** Not checked by it: a wide screen, where a control can look different (the side menu), and the technician, contractor and staff apps. They share the theme, so its colours are measured here, but not their own controls. Axe checks their pages at rest as before.

It checks one control of every kind on a screen, not each one; it needs three of the ring's four sides to be clear, because the round button of the bar crosses one; and it does not check fields being filled in by the browser, or disabled controls.

### 8.4 Results

| Check | Result |
| --- | --- |
| This baseline, the password screens and large text | 194 passed |
| Service work with a live service, the technician baseline and the other live specs of this lane | 110 passed |
| The wide homeowner run | 696 passed, 7 failed. Five name a fixed port that another program held and pass on it when the port is changed; one ran against an old build and passes after a rebuild; one found a real unmarked link in a payment page, now fixed. A second run, stopped by hand before its end, had 594 passed and only the old-build failure |
| Broken by hand, unit | The browser's bubble back, a message not announced, a field not tied to its message, a link not marked, the pill back for a sentence link, a page missing in the runbook: each is caught |
| Broken by hand, browser | No focus on the first wrong field, a message that stays, a see-through focus ring, the menu entry's colour repair removed: each is caught. The unit tests do not catch the first two |

Early runs of A11 twice reported other low values that no later run repeated; the cause found was a control re-drawn while it was measured, and the check now finds it again and retries.

Not done here: the person's pass with a real screen reader (AC-1).
