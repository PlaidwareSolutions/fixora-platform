# @fixora/homeowner-web

| Item            | Value                                            |
| --------------- | ------------------------------------------------ |
| Directory       | `apps/homeowner`                                 |
| Railway service | `homeowner-web` (Deployment Manifest section 13) |
| Form            | mobile-first installable PWA                     |
| Specification   | `docs/03-apps/homeowner-app-specification.md`    |
| Local dev port  | 3001 (`pnpm --filter @fixora/homeowner-web dev`) |

Created by **FIX-REPO-002** as a buildable Next.js skeleton; **FIX-HO-001** gives it its front door:
sign-in, account entry, the first household and the authenticated home, on the shared client
contracts `@fixora/api-client` (generated from the contract), `@fixora/auth-client` (the sign-in port
and session controller) and the browser E2E harness `tests/e2e`. Record:
`docs/implementation/FIX-HO-001-plan.md`.

## The founder's mobile design

`/home`, `/account` and the phone's header follow the founder's mobile app (`src/app/phone.css` over the
shared theme). On a phone the header keeps the logo, the notifications and the person; every other link of
the menu is a row of `/account`. The appearance (system, light, dark) is a cookie of this device
(`src/lib/appearance.ts`): the server draws the first frame in it, so nothing flashes and no script has to
be allowed in the content security policy.

`/services` lists the open and the cancelled requests of all the person's homes, put together from existing
reads (`src/lib/services/load.ts`: the cases of each home, the caller's requests of each case, then the
visit and the work). Finished work is in `/history`. The case list answers the 20 newest of a home and has
no next page, so the page says when older ones may be missing.

## Routes (FIX-HO-001 D9)

| Route                   | What it shows                                                                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                     | the public entry screen; a signed-in person goes to `/home`                                                                                                                                                 |
| `/sign-in`              | the methods the composed provider offers; keeps the deep link asked for before sign-in                                                                                                                      |
| `/auth/callback`        | completes an OAuth return; the query string is removed from the address bar at once                                                                                                                         |
| `/onboarding/terms`     | registers the principal if needed, then the placeholder terms ("not for release"); no consent control (AC-06)                                                                                               |
| `/onboarding/household` | creates the first household; the creator is its `owner` (ADR-0012 R20)                                                                                                                                      |
| `/home`                 | the authenticated home: the address, open services and requests, the home passport, the trades, the household and the role label the server returns, and "Add your home" (FIX-HO-002's `/property/onboard`) |
| `/account`              | homes, household, appearance of this device, notification choices, passkeys, privacy, support and sign out                                                                                                  |
| `/services`             | the open and the cancelled requests and cases of all the person's homes                                                                                                                                     |
| `/welcome`              | how the app works, in four short steps with Back, Next and Skip; offered once on `/home` and always reachable from `/account`; it gates nothing                                                             |
| `/calendar`             | the open visits the person booked, by day; says that visits booked by others in the household are not shown; a calendar file made on the device                                                             |
| `/households/[id]`      | the household read; denied and missing states show no data                                                                                                                                                  |
| `/account/pending`      | an account whose email is not verified yet (OD-ID-002-02); resend a code, enter it, sign out (FIX-HO-021)                                                                                                   |
| `/sign-up`              | create an account with a password; always ends at "Check your email" (FIX-HO-021)                                                                                                                           |
| `/forgot-password`      | ask for a reset message; the same answer for any address (FIX-HO-021)                                                                                                                                       |
| `/reset-password`       | the page the reset message links to; token read once and removed from the address; `no-referrer` (FIX-HO-021)                                                                                               |
| `/account/passkeys`     | list, add and remove passkeys; the server's recent sign-in check first (FIX-HO-021)                                                                                                                         |
| `/account/restricted`   | a suspended or closed account, with the support path                                                                                                                                                        |
| `/support`              | the support path: example contact details, marked, and what a person can already do                                                                                                                         |

Where `GET /me` sends the person is `src/lib/onboarding.ts` (server data only). The terms step is
the interim rule of plan D13 (shown while the person belongs to no household) until change request
HO1-F1 puts the terms state on `GET /me`; the version token `placeholder-1-not-for-release` can
never be mistaken for a released version (OD-ID-001-01 stays open).

Every async surface renders loading, success, a recoverable error with retry, or a terminal error,
and `src/components/state-view.tsx` renders each client state of `classifyFailure` (by code, never
the message), with the correlation id as the support reference on an unexpected failure. The guard
`Protected` only redirects or waits; every protected screen reads the server.

## Property onboarding (FIX-HO-002)

| Route                                             | What it shows                                                                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/property/onboard`                               | address form, zone check, creation (the property stays `DRAFT`, no activation), the out-of-area choices (waitlist with its own consent, or save)                            |
| `/property/onboard/equipment?property=<uuid>`     | the optional equipment step: a system, equipment, optional model and serial; Skip writes nothing; with `&back=list` it was opened from the equipment list and returns there |
| `/property/onboard/done?property=<uuid>`          | the confirmation, with the status the server returns                                                                                                                        |
| `/property/address?property=<uuid>`               | corrects the address of a home that is set up; a change someone else saved meanwhile is shown, never overwritten unseen; warns when a visit the person booked there is open |
| `/property/equipment/<uuid>/edit?property=<uuid>` | corrects the model and serial number of one item, one request for each changed number; says which one was saved when the other was not                                      |
| `/waitlist`                                       | my entries with Leave, and the consent with a separate Withdraw (leaves each entry first, then withdraws, stopping on the first failure)                                    |

The address lives only in component memory (never a storage area, cookie or URL). A property created in
this tab is remembered by id in memory (`src/lib/property/recent-creation.ts`); only for such an id does
`waitForPropertyAccess` wait for the access grant (404 only, bounded, then a pending state with a manual
re-check). The wait bound is recorded below ("Access-grant wait bound", FIX-VS-001 AC-16). The client holds no ZIP,
zone, market or time-zone table (`scripts/check-homeowner-geography.mjs`); the only
geography literal is the country `US` in `src/lib/onboarding-property/address.ts`. The equipment step
offers only the kinds that fit the chosen system, from a copy of the domain's list that a unit test holds
equal to it (HO2-F2 would publish it); the server still refuses a mismatch. It
sends only the contract's fields: the contract has no write for brand or approximate age (HO2-F1), so the
step ships without them. The waitlist consent wording and the privacy statements are governed
placeholders marked "not for release" (`waitlist-copy.ts`, FD-14 F-1). Funnel events added:
`property_onboarding_started`, `zone_check_completed`, `property_created_viewed`,
`equipment_step_completed`, `equipment_step_skipped`, `waitlist_offer_viewed`, `waitlist_joined_viewed`
(FIX-HO-003 adds its three in the same kernel). FIX-HO-020 removed the `marketId` these reports
carried (plan D-9): no report carries a location or a market. The page never calls the Geolocation API.

## Configuration (FIX-HO-001 D7)

Loaded at request time by the root layout (`dynamic = 'force-dynamic'`) and the proxy, never at
build time, and passed to the browser as props:

| Key                                          | Kind   | Meaning                                                                                                       |
| -------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` | server | runtime identity; `SERVICE_VERSION` is also the client version and build id the API logs                      |
| `PUBLIC_APP_ENV`                             | public | environment label                                                                                             |
| `PUBLIC_API_BASE_URL`                        | public | the API origin (https; http only on loopback in development)                                                  |
| `PUBLIC_AUTH_PROVIDER`                       | public | `none` (sign-in not available yet), `fixture` (development only, refused elsewhere), or the identity provider |
| `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`          | public | the provider's public token (browser-safe by design); a sealed Railway variable the owner sets                |

Deployed environments run `PUBLIC_AUTH_PROVIDER=none` until the owner creates the provider project
and the sealed variables (OD-HO-001-03); then the manifest flips it.

## Security headers (FIX-HO-001 D10)

`src/proxy.ts` sets, on every page response (not `/health` or static assets): a per-request nonce
CSP (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `connect-src` the API origin and the provider's
origins from its adapter, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri` and
`form-action 'self'`, `upgrade-insecure-requests`), `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(),
geolocation=()` and `Cache-Control: no-store`. HSTS waits for OD-SEC-002-15.

## Session and identity provider

The provider is composed only in `src/lib/sign-in-provider.ts`, the one module of this app that
names the vendor (architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE`; the two configuration modules
declare its configuration value). Session material is never put in `localStorage`, a URL, a log line
or a report; the transport to the API is ADR-0013 (Accepted 2026-11-03). Sign-out ends the session at the
provider, clears the tab's deep link and fixture session, and returns to `/`.

## Reporting and funnel events (FIX-HO-001 D12)

`src/lib/reporting.ts`: a vendor-neutral reporter (OD-HO-001-05 keeps the vendor open; development
logs to the console, other environments send nothing). FIX-HO-020 made it an allow-list (below).
Funnel events, with the route only: `sign_in_started`, `sign_in_completed`, `terms_accepted_viewed`,
`household_created_viewed`.

## Accessibility and analytics baseline (FIX-HO-020)

Record: `docs/implementation/FIX-HO-020-plan.md`. OD-W7-21 option A (lead-adopted 2026-11-23):
non-personal operational events only, to the observability abstraction, no vendor.

- **Events:** every event the app may report is a row of `src/lib/telemetry/events.ts` (name, kind
  `funnel` or `error`, the optional fields it may carry); the human copy, with what each event does
  not carry, is `docs/implementation/FIX-HO-020-event-catalogue.md` (`telemetry-scan.test.ts` fails
  when the two differ). `payment_ui_opened` (FIX-HO-013) is the one payment event: no field, never an outcome.
- **Fields:** the reporter accepts ten fields and drops the whole report on anything else: `kind`,
  `name`, `route` (rewritten to the page template, `telemetry/route-template.ts`), `state` and `code`
  (closed vocabularies, `telemetry/vocabulary.ts`), `correlationId` (a uuid), `operation` (an API
  operation id), and the stamp `app`, `version`, `sessionId` (a random uuid per page load, in memory
  only; never the sign-in session). No id of a person, home, case, request or work order; no words,
  address, market, time, amount or server error code.
- **Field telemetry:** `telemetry/field-telemetry.ts` reports `api_failed` (operation, failure kind,
  view state, correlation id), `runtime_error` and `feature_flag_exposed` (the service worker switch).
- **Service events:** `scope_change_viewed`, `scope_change_approved`, `scope_change_rejected`,
  `service_signed_off`, `review_submitted` (`telemetry/service-funnel.ts`), each server-confirmed one
  with the correlation id of the command the API answered.
- **Accessibility:** the agreed checks A1 to A10 (axe WCAG 2.0 to 2.2 A and AA, reflow at 320 CSS px,
  44 px targets, structure, labels, keyboard and focus, error association, live regions, reduced
  motion, media alternatives) in `tests/e2e/src/harness/a11y-baseline.ts`, run by
  `specs/ho-020-a11y-baseline.spec.ts` (chromium) and `specs/ho-020-a11y-service-live.spec.ts`
  (technician). A screen-reader pass with real assistive technology is the owner's (plan G-HO-020-1).

## Tests

`pnpm --filter @fixora/homeowner-web test` (settings, headers, reporter) and the browser suites of
`tests/e2e` (`specs/ho-001-*.spec.ts`).

## Shared files (plan D19)

FIX-HO-002 and FIX-HO-003 append to `src/lib/routes.ts`, `src/components/app-shell.tsx` (navigation
entries) and this README (one section each); they own their own route directories.

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the skeleton actually imports them; shared packages are
  added by the requirements that use them.

## Property dashboard (FIX-HO-003)

Read-only view of the Property Digital Twin. All server data lives in component state only (no
shared query cache, no storage, no URL).

- **Routes:** `/property` (the dashboard; the picker when the household has several homes; the
  selection is `?property=<uuid>`), `/property/equipment?property=` (list),
  `/property/equipment/:id?property=` (one item, with each fact's history fetched only on request).
  A malformed or unknown id reads the same not-found state; a uuid is always asked of the server.
- **Provenance labels** (`src/lib/property-dashboard/provenance.ts`): the label is the server's
  `category` (`USER_PROVIDED` "Provided by you", `INFERRED`, `TEMPLATE_DERIVED`, `CONFIRMED`); the
  client maps no source type to a category and never upgrades one. One client rule, fail-closed:
  the confirmed icon and style are used only for `CONFIRMED` with status `HUMAN_REVIEWED` or
  `TECHNICIAN_CONFIRMED`. `CONFIRMED` that is `DISPUTED` or `SUPERSEDED` keeps the "Confirmed" text
  without the icon or style, beside its status badge, and is not reported. `CONFIRMED` with a live
  non-confirming status is "Other source" and reported (`provenance_unknown`, state `mismatch`); an
  unknown category, status or source type is "Other source" and reported (`category`, `status`,
  `source_type`). A contract test fails when an enumerated value has no label.
- **Replaced model and serial numbers** (FIX-VS-008): an identifier fact carries no value and the
  equipment item carries only its current numbers, so a `SUPERSEDED` identifier fact reads "Not
  stated". It never shows the number that replaced it beside the source of the old statement.
- **Times** are shown in the property's `geography.time_zone`; with none (or one the runtime does
  not accept) in UTC with a visible "UTC" suffix. No zone literal exists in the client.
- **Data rules** (`revalidating-load.ts`, `use-revalidating-load.ts`): refetch on a new key, on
  return to the app, on `online` and on retry; data is dropped on 403, 404, an ended session and
  sign-out; it is kept, labelled "This may be out of date", only through a retryable failure.
  Reads run through `session.withRenewal`; the epoch remount of `Protected` starts a new person afresh.
- **Just-created property:** a 404 for an id in the in-memory recent-creation store waits on
  `ACCESS_GRANT_WAIT` (bound below) then shows the pending state; a
  404 for any other id is final at once; a 403 never waits.
- **Funnel events** (console sink in development only until OD-HO-001-05): `property_dashboard_viewed`,
  `equipment_list_viewed`, `fact_provenance_viewed`, each with `marketId` when the server names one.
- **Not shown:** no warranty, coverage, document, manual or photo (a source test enforces it).
- **Boundaries:** inferred, template-derived and confirmed facts cannot be created by a Wave 1
  operation, so they are proved by schema-validated fixtures, component tests and a mocked API
  origin in Playwright (residual HO3-F1).

## Access-grant wait bound (FIX-VS-001 AC-16, ADR-0011 option P-a)

`ACCESS_GRANT_WAIT` in `src/lib/property/grant-wait.ts`: the first read 500 ms after the property is created, doubling to a 4 s ceiling, 30 s in all (reads at about 0.5, 1.5, 3.5, 7.5, 11.5 s and then every 4 s), then the pending state with a manual re-check. A 404 for an id this tab did not create stays final.

| Measurement                                                                                                                                                     | Figure                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| CI, creation response to the grant visible in `getPropertyAccess` (FIX-VS-001 part 1, 9 samples, CI run 41914863056; the worker polls on a short test interval) | min 71 ms, median 107 ms, max 245 ms |
| Staging (`OUTBOX_DISPATCH_POLL_INTERVAL_MS=1000`, so about 1 to 2 s is expected), creation response to the grant row, 2026-11-05 UTC, one sample                | about 485 ms                         |

The bound is confirmed as measured: the worst CI sample is half the first delay, the expected Staging grant arrives by the second or third read, and 30 s leaves a large margin. It is an engineering value, not a founder, legal or commercial threshold. If the Staging figure exceeds 8 s the bound is revisited in a follow-up requirement.

## Diagnostic intake (FIX-HO-004)

Plan and record: [docs/implementation/FIX-HO-004-plan.md](../../docs/implementation/FIX-HO-004-plan.md). Every question, safety question and outcome sentence is **placeholder content marked not for release** (OD-W2-03, OD-W2-04, OD-W2-07); a production API composition refuses the placeholder set.

- **Routes:** `/diagnose` (pick a home; `?property=<uuid>` preselects, and the server judges an id the list does not hold), `/diagnose/intake?case=<uuid>` (the guided questions, then the safety questions, then the server safety check), `/diagnose/capture?case=<uuid>` (an honest placeholder; FIX-HO-005 owns it). Only a case id, an identifier, is ever in a URL.
- **The server owns the content.** `getIntakeQuestions` (Diagnosis amendment A-17) returns the question set and the sentence for each outcome of the submit-time safety check. The client renders them and reads no answer for any purpose other than "required and empty".
- **Safety.** The client decides nothing about danger. After the safety questions the server's safety check (`checkCaseSafety`, Diagnosis amendment A-18; the same deterministic check as the submit, nothing stored) runs before the camera opens, and `RequestMediaUpload` refuses a `deny` on the server too. The outcome the server returned selects the server's sentence: `deny` replaces the flow with that sentence as an alert (the only stop); `review` (the result until an active safety policy exists, OD-W2-04) and `allow` show the server's sentence and offer the way on to `/diagnose/capture` and "Change my answers"; an outcome the client does not know, or one without server wording, is a fixed neutral contact-support state with no claim (`src/lib/diagnose/outcome.ts`).
- **Answers** live in component memory and are saved to the server one by one, each with its own `Idempotency-Key` (kept on retry of the same payload, replaced when the answer is edited) at the case version the last answer returned. A reload shows the saved answers from the server; text that was typed and not saved is lost on a reload and kept through a session expiry (the screen stays mounted and the person signs in again in place). Nothing is stored in the browser. A stale version shows the conflict state and keeps what was typed.
- **Reporting:** `diagnostic_started`, `diagnostic_question_answered`, `diagnostic_safety_shown` (with the closed outcome only). No question key, answer, case id, address or email in any event, log or URL (a capture test and source scans enforce it).
- **FIX-HO-005:** this screen no longer submits (founder round 4): capture comes first and the submit is its last step. See plan section 10.

## Capture and upload (FIX-HO-005)

`/diagnose/capture?case=<uuid>`: the guided capture of photos, video and optional narration, direct
to private storage, with the final send. Record: `docs/implementation/FIX-HO-005-plan.md`. The
case id is the only thing in the URL.

- **Order:** server safety check on load (A-18; `deny` is the server's stop and the camera never
  opens), consent (`media_capture`, optional `audio_narration`), people-in-frame confirmation,
  capture, then **Send**, the last step (`SubmitDiagnosticCase`, once). The step is derived from
  server data (effective consents, the case's answers and assets), so a reload resumes.
- **Server-owned text and limits:** `GET .../capture-requirements` (Diagnosis amendment A-23)
  returns the media limits (the decided OD-W2-02 values from the API's `DIAGNOSIS_MEDIA_*` variables; `null` only while those are unset: nothing is offered), the consent purposes,
  the people-in-frame statement (its confirmation is recorded as the intake answer `true` under the
  key the response names), the guidance prompts and the declined-capture sentence. All placeholders,
  marked not for release (FD-14, OD-W2-07). The client holds no limit and no such wording.
- **Upload:** request a link (one idempotency key per request), `PUT` the file with the signed
  headers unchanged except `content-length` (the browser sets it), confirm. A file is final only
  after the confirmation succeeds. A mismatch is rejected by the server and retried as a new asset.
  A link is never reused after `expires_at`; a link that failed twice is replaced (abandon the old
  asset, request a new one); at most 4 sends per file, then "ask for help". Offline: Resume.
- **Camera and microphone** are asked for only from a button press. Video capture never asks for
  audio; narration is a separate recording and its control exists only after the narration consent.
  A refused camera explains and offers file selection.
- **No browser storage** of media, links, answers or consent; blobs live in component memory. The
  link is a credential: never logged, reported, stored or put in a URL or an error message.
- **Configuration:** optional public key `PUBLIC_STORAGE_ORIGIN` (the storage origin the signed
  links point at) is added to `connect-src` and to nothing else; unset, uploads are blocked by the
  CSP. It is deliberately not in `.env.example`: the Railway rules read every key of that file as a
  required variable (`scripts/railway/rules.mjs`), and this one is optional until the owner sets it. `Permissions-Policy` allows `camera=(self), microphone=(self)` on `/diagnose/capture` only; every other page keeps `camera=(), microphone=()`.
- **Funnel events** (names and closed reasons only): `capture_consent_granted`,
  `capture_permission_denied`, `upload_started`, `upload_retried`, `upload_confirmed`,
  `upload_failed`, `capture_submitted`.
- `/diagnose/status` is the progress screen of FIX-HO-006 (below).

- **Deploy checklist, uploads:** before an environment offers upload, set `PUBLIC_STORAGE_ORIGIN` on `homeowner-web` (the storage endpoint origin the signed links point at) (the media limits are the API's `DIAGNOSIS_MEDIA_*` variables, set in both manifests since FIX-VS-002 F-1; Staging's `PUBLIC_STORAGE_ORIGIN` is still owed). With limits set and no storage origin the screen shows "not available yet" instead of a blocked upload.
- **One at a time:** uploads of one case run in a queue; a version conflict is re-read and retried. A withdrawal stops recordings and uploads in flight. A link issued before a withdrawal can still complete on the server (A-23).
- **No verified file:** Send asks for an explicit confirmation of the server's sentence before a case with nothing received is sent.

## Progress of a case (FIX-HO-006)

`/diagnose/status?case=<uuid>`: where a submitted case is. Record: `docs/implementation/FIX-HO-006-plan.md`.
The case id is the only thing in the URL.

- **The server decides the step.** `GET .../analysis-status` (Diagnosis amendment A-32) returns one
  `step` (`NOT_SENT`, `MORE_EVIDENCE`, `RECEIVED`, `PROCESSING`, `ANALYSING`, `WAITING_FOR_PERSON`,
  `WITH_A_PERSON`, `PREPARING_RESULT`, `READY`, `STOPPED`, `CANCELLED`), derived from stored facts, with
  the governed title and text of that step. `src/lib/status/steps.ts` says only how the screen
  behaves for each step (view, whether it refreshes, which way forward); it holds **no wording**.
  Only the current step is shown, never a roadmap of later ones (no claim that AI is analysing).
- **A stop replaces the status.** `STOPPED` (a `deny` check, a recorded escalation, a safety close)
  shows the server's A-17 safety wording as an alert with the support path and nothing else. A stored
  `review` is shown as the server's wording inside the progress view: neither a stop nor an all-clear;
  an `allow` wording is never shown. `READY` means the result read answers (the same rule the server
  uses); only `READY` links to the result (FIX-HO-007); `PREPARING_RESULT` has no link.
- **Polling, not a stream** (plan M1, D1). One short `GET` per refresh, no request open for the
  analysis: after a read settles the first refresh follows after 5 s, doubling while nothing changes
  to a 60 s ceiling (an engineering setting, `src/lib/status/polling.ts`, not a promise to the
  person); also on return to the app, on `online` and on "Try again". None in a final step or a step
  that waits for the person. A failed refresh keeps the last status, marked "This may be out of
  date" (memory only; a reload while offline shows the offline state).
- **More evidence** is a plain link back to capture. The server stores no reason for a return, so
  none is shown (plan M4, a hand-off). **Stuck:** the server sets `stuck` only past the governed
  `maxWaitSeconds` (open) in an automatic step; the screen then shows the server's sentence and the
  support path. A turnaround is shown only if the server sends one (OD-W2-05, none today).
- **Resume:** `/diagnose` lists the open cases of the chosen home (A-33, `GET /diagnostics?property_id=`)
  as links to this screen.
- **Funnel events:** `diagnostic_status_viewed`, `diagnostic_status_recovered` (state = the step; no
  id, wording or time).
- **Tests:** `src/lib/status/*.test.ts` (step table over the contract enum, refresh rule, source
  scans), `src/components/status/status-views.test.tsx`, and `tests/e2e/src/specs/ho-006-status.spec.ts`
  (each state through the scripted pipeline of the E2E composition, which calls the real commands as the AI
  worker because nothing else moves a case yet).

## Result and safety guidance (FIX-HO-007)

`/diagnose/result?case=<uuid>`: the preliminary result. Record: `docs/implementation/FIX-HO-007-plan.md`.
Reached from the `READY` step of the progress screen. The case id is the only thing in the URL.

- **The server words everything.** `GET .../result` (Diagnosis amendment A-45) returns, with the
  result, a `presentation` block of governed text (the preliminary label, confidence, limitations, the
  standing safety instruction, the next step, the booking position, and a "a person reviewed this"
  sentence only when one did) and a `text` for each recommendation. The client holds chrome only
  (headings, link labels, "last updated"). It never shows the recommendation code, the numeric
  confidence, the source type or a figure; the response has no field for a price, a range or an
  estimate (OD-W2-06). No do-it-yourself content, no booking action and no close action exist here.
- **Read order.** The status first (the stop and its wording live there), then the result read only
  when the step is `READY`. A stop is shown alone as an alert with the server's A-17 wording and the
  support path; the server also refuses to serve a result to a case with a recorded stop (A-46). The
  other steps (insufficient evidence, a person waiting or reviewing, a result still being prepared)
  are a normal page with the server's own step text and the way forward it allows. An unsupported
  analysis is not a distinct outcome: it reads as the review it becomes.
- **Safety first, always.** The standing safety instruction is the first content of the result page,
  takes focus on arrival (described by the paragraph that holds the sentence), and is in the same block as the result: a stale result (a retryable failure
  keeps the last one, "This may be out of date") never appears without it. Memory only; a reload
  while offline shows the offline state.
- **Revalidation.** A shown result asks again every 60 s while the page is visible (the progress
  screen's ceiling, an engineering setting; none while hidden or after a stop), so a stop recorded
  meanwhile replaces it. A stale offline copy cannot learn of a later stop; it is labelled "This may
  be out of date". A refused result read re-reads the status once; if it still says ready the page
  is neutral.
- **Placeholders.** Every sentence is a governed placeholder marked "not for release" until the
  founder and counsel approve the wording (OD-W2-04, OD-W2-07); a production composition refuses it
  and returns no reviewer prose (round 5). Approved wording replaces it through server data with no
  client change. "This does not look right" opens the placeholder support page.
- **Not built:** the close action (no permission or route exists; plan M7), a distinct
  "unsupported" screen, confidence bands, and the text of a closing reviewer's guidance.
- **Funnel events:** `diagnostic_result_viewed` (state `ready`, `not_ready` or `stopped`),
  `diagnostic_result_safety_shown` (`standing` or `stop`), `diagnostic_result_next_step` (`support`,
  `progress` or `capture`); no id, code, wording or time.
- **Tests:** `src/lib/result/*.test.ts` (load rule, scope paragraphs, source scans),
  `src/components/result/result-views.test.tsx`, and `tests/e2e/src/specs/ho-007-result.spec.ts`
  (the ready result by clicking from the progress screen, the stop, the not-ready pages, another
  household, offline, reporting; axe on each state).

## Service request / booking (FIX-HO-008)

`/diagnose/book?case=<uuid>` (choose availability, review, send) and `/diagnose/request?request=<uuid>`
(where the request stands). Record: `docs/implementation/FIX-HO-008-plan.md`.

- **Eligibility is the server's.** The result screen shows "Request a technician" only when the
  result response carries a valid `booking_offer` (read through a strict allowlist in
  `src/lib/booking/offer.ts`; hand-off H-1: the server does not send it yet, so nothing is offered
  in a real environment). A missing or malformed offer is no action and no form.
- **Server-allowed choices only.** The offer lists the allowed arrival windows and the most that may
  be chosen (OD-W4-04); the client computes no date, length or lead time and sends the offer's trade
  and urgency back unchanged (OD-W4-12). No preferences are collected: the contract has none (H-2).
- **One request per submission.** `createServiceRequest` goes through the shared command runner with
  an `Idempotency-Key` kept across retries of the same case and windows (sorted, so tick order does
  not matter); a changed selection gets a new key. Nothing is shown as created until the server answers.
- **Refusals create nothing** and are read by code: windows (choose again), trade or urgency
  (explained), policy unavailable (retry), precondition (waitlist and support).
- **Outcomes from `getServiceRequest`:** matching, waiting for a person, no technician available,
  cancelled; assigned and scheduled are tracked states (FIX-HO-009: appointment window, server-allowed reschedule and cancel); the appointment's own state `EN_ROUTE` or `ARRIVED` reads "on the way" or "arrived" and nothing else does (FIX-HO-010; polling only, no ETA, position or technician: OD-W4-05, 06 and 09 are open); an unknown state is neutral. No cancel
  control (OD-W4-10), no price, estimate or payment text anywhere (OD-W2-06, OD-W4-08); the server's
  own commitment wording is shown as it arrives.
- **A question from Fixora (G-ID-009-4):** while a request waits for a person, staff can ask the
  requester if Fixora should go on looking. `getServiceRequest` then carries `question`; the page shows
  fixed placeholder wording. "Yes" is `answerHomeownerQuestion`, and the page thanks only when the
  request, read again, still waits. "No" opens the one form that cancels the request. An answer is
  never kept for later, and no answer changes nothing.
- **Funnel events:** `booking_offer_viewed` (`offered`), `booking_request_sent` (`sent`),
  `booking_outcome_viewed` (`matching`, `manual`, `none`, `cancelled`, `assigned`, `scheduled`, `neutral`); no id,
  window, code or wording.
- **Tests:** `src/lib/booking/*.test.ts`, `src/components/booking/booking-views.test.tsx`, and
  `tests/e2e/src/specs/ho-008-service-request.spec.ts` (stubbed routes; axe on each main state).

## Current scope review (FIX-HO-011)

`/service/<request uuid>/scope` (the technician-confirmed scope and the work status) and a "The work"
card on `/diagnose/request`. Record: `docs/implementation/FIX-HO-011-plan.md`.

- **The current work order is the newest** the server lists for the request, shown only while the
  request is assigned or scheduled (a superseded one is cancelled when its successor is created).
- **Plain-words work status** from the server's work-order state through one copy table
  (`src/lib/service-work/work-status.ts`), held EQUAL to the server's vocabulary by a test; an unknown
  word is neutral. The arrived card stays on the request page until the server's state is past the
  start of work (OD-W5-10 A), and stays whenever that read is missing.
- **Read only:** no approval or rejection on this page (FIX-HO-012 has its own), no sign-off, evidence or price (OD-W5-04); the scope words are
  read by the server's own count (`src/lib/text-bound.ts`, code points) and shown as text.
- Household members read the scope words (OD-HO-011-01, decided A).
- **Tests:** `src/lib/service-work/*.test.ts`, `src/components/service-work/scope-view.test.tsx`,
  `tests/e2e/src/specs/ho-011-scope-live.spec.ts` (unmocked, technician project) and
  `ho-011-scope-states.spec.ts` (stubbed, contract-guarded).

## Scope-change approval and rejection (FIX-HO-012)

`/service/<request uuid>/scope-change`: the pending scope change of the current work order (the scope
approved now and the scope proposed, both in full) and, when the server says so, the answer to it.
Linked from the work-status card while a change waits and from the proposed version on the scope
screen. Record: `docs/implementation/FIX-HO-012-plan.md`.

- **Offered only from the server's statement:** "Approve the change" and "Decline the change" appear
  only when `getCustomerApprovalStatus` states `can_approve_scope_change` / `can_reject_scope_change`
  (the commands' own steps on the server; only the request's creator, OD-W5-05). Anyone else reads the
  change and "This app does not offer you an answer to this change."
- **Sent once** (`src/lib/service-work/decision.ts`, the only caller of the two commands): the change's
  version and proposed version as rendered, one idempotency key per answer, both controls disabled
  while a send is in flight. The outcome is shown from the server's answer; a 409 re-reads and says
  nothing was recorded; a stale sign-in (ADR-0014, 15 minutes) shows "Sign in again to continue".
- **No price** (OD-W5-04): no price field is read; the decision wording is marked not for release.
- **Tests:** `src/lib/service-work/{decision,read,load,source-scan}.test.ts`,
  `src/components/service-work/scope-change-view.test.tsx`,
  `tests/e2e/src/specs/ho-012-scope-change-live.spec.ts` (unmocked, technician project) and
  `ho-012-scope-change-states.spec.ts` (stubbed, contract-guarded).

## Payment authorization and status (FIX-HO-013)

`/service/<request uuid>/payment`: what the request's creator authorizes (the current scope words and
the technician-confirmed price, OD-W6-04 A) and the payment status Fixora's server confirms (hold, a
raised hold, the charge, refunds). Linked from the request page under the work card. Record:
`docs/implementation/FIX-HO-013-plan.md` (IN PROGRESS: no provider is composed yet).

- **Server truth only:** the status comes from `getPaymentStatus` and `getPayment`; the 202 of
  `authorizePaymentV2` is shown as "asked the card provider", never as authorized. A return from the
  provider's page (any query on the address) is removed from the address and only makes the page
  read Fixora again (`src/lib/payment/provider-return.ts`). The query is never remembered for after
  sign-in (`keepsQuery` in `src/lib/routes.ts`, used by `Protected`) and the page is served
  `Referrer-Policy: no-referrer` (the proxy), so it never leaves in a `Referer` either.
- **No card data:** the card is entered only on the provider's page or fields; this app receives an
  opaque payment-method reference, kept in memory for its send and the person's resend of it. Today
  the entry is a development fixture with no card field (`src/lib/payment/entry.ts`); staging and
  production offer nothing and say card entry is not available. The Stripe wiring is hand-off H-2 of the plan.
- **Sent once, never offline:** `src/lib/payment/commands.ts` is the only caller of `createPayment`
  and `authorizePaymentV2`, through the command book (one idempotency key per step and payload); both
  are critical mutations; the page is a critical page; the service worker stores no page. Only the
  offline pre-check says "nothing was sent"; a lost answer is "could not confirm", the page reads
  Fixora again (every 5 s while unchanged), and the resend reuses the entered reference and its key.
- **Not for release (OD-W6-12):** every payment sentence is marked, client-held placeholder copy;
  production shows none of it, not even the request page's link.
- **Money:** `src/lib/payment/money.ts` is the only module that reads or formats an amount
  (`@fixora/money`, ADR-0018 M-16); no amount is computed.
- **Tests:** `src/lib/payment/*.test.ts`, `src/components/payment/*.test.tsx`,
  `tests/e2e/src/specs/ho-013-payment-states.spec.ts` (stubbed, contract-guarded).

## Notifications inbox (FIX-HO-017 Part 1)

`/notifications`: the caller's own in-app notices as Engagement delivered them, newest first, with
"Mark as read" on each unread one and "Open" to the record a notice is about. The header's
"Notifications" link carries the server's unread count. Record: `docs/implementation/FIX-HO-017-plan.md`.

- **The server's list only:** `listNotifications` (page one with no `after`; "Show older notifications"
  sends `next_after`); an item that cannot be read whole makes the page unreadable. Subject and body
  are text nodes only (no markup, no markdown, no auto-linking).
- **Marked read once** (`src/lib/notifications/mark-read.ts`, the only caller): the item's own version,
  one idempotency key per notice and version, the button disabled while its send is in flight; a 409
  re-reads and says nothing was recorded.
- **Badge:** `getUnreadNotificationCount` on mount, route change, return to the tab, `online`, every
  `POLL.ceilingMs` while visible and after a recorded read; a failed read shows no number.
- **Not built (Part 2):** the preference screen, which waits for a server statement of the switched-on
  channels and settable choices (G-HO-017-1). No channel or topic list is held here.
- **Tests:** `src/lib/notifications/*.test.ts`, `src/components/notifications/inbox-view.test.tsx`,
  `tests/e2e/src/specs/ho-017-inbox-live.spec.ts` (unmocked, chromium project) and
  `ho-017-inbox-states.spec.ts` (stubbed, contract-guarded).

## FIX-HO-021 (password sign-up, reset and passkeys)

- **Sign-up is email first** (code, then password), so no account holds a password or a passkey before its address is proven; passkeys are managed only on an `ACTIVE` account (screen and server).
- **Offered methods:** `HOMEOWNER_OFFERED` is email code, password and passkey; Google and Apple are not offered (founder decision 2026-11-07). `OFFERED_SCREENS` names the screens that make each method usable and a test fails when an offered method has none.
- **No password rule of Fixora's** (OD-HO-021-03): the provider's reason is shown; no length, pattern or meter.
- **Token page:** `/reset-password` is served `no-store` and `Referrer-Policy: no-referrer`; the token is read once, the address replaced at once, the token kept in memory only.
- **Funnel events:** `sign_up_started`, `verification_sent`, `email_verification_completed` (fired when the server says the account is active), `reset_requested`, `reset_completed`, `passkey_registered`, `passkey_removed`. No address, code, token or credential id.
- **Test seam:** with `PUBLIC_APP_ENV=development` and the identity provider adapter, `globalThis.__FIXORA_TEST_SDK__` (if present) replaces the vendor SDK. The browser suites use it; staging and production never read it. A deployed Development environment sets `development` too, so the seam is not a deployment barrier; it does nothing unless script already running on the page's origin defines the global.
- **Live proof not done** (AC-11): see `docs/implementation/FIX-HO-021-plan.md`.

## Install and update (FIX-HO-018)

Record: `docs/implementation/FIX-HO-018-plan.md`.

| Path                    | What it is                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `/manifest.webmanifest` | the web app manifest (`src/lib/pwa/manifest.ts`); icons in `public/icons/` are placeholders (OD-HO-018-02) |
| `/sw.js`                | the service worker, generated per build (`src/lib/pwa/sw-script.ts`); `no-store`, its own CSP, not proxied |
| `/version`              | the build identity: `app_name`, `app_version`, `build_id`, `deployed_at`, `supported_api_contract_range`   |

The worker caches only same-origin `/_next/static/` build files (cache-first, one cache per build),
serves pages network-first and never stores one (an inline offline page when the network fails), and
does not intercept any other request: not the API, not uploads to storage, not the identity provider,
not any non-GET. It never activates by itself: a new build is offered ("Update now" / "Not now") and
applied only on the person's tap, never on a critical page (`src/lib/pwa/critical.ts`: built from the
route table; every page is classified critical or not, and a test fails on an unclassified page); a
reload already asked for waits while the person is on a critical page. The install offer (OD-W7-20 A) appears after a server-confirmed first
task, never at first launch, never again once dismissed (OD-HO-018-01); the first-task flag is
cleared at sign-out. No push and no notification
permission. Ops fallback: `SERVICE_WORKER_ENABLED = false` in `src/lib/pwa/identity.ts` and a deploy
removes the worker and its caches from every browser that loads a page. Browser specs:
`tests/e2e/src/specs/ho-018-pwa.spec.ts` in the `pwa` Playwright project (the other homeowner
projects block service workers).

## Maintenance and warranty records (FIX-HO-016)

`/maintenance?property=`: the maintenance the household recorded and the warranty entries it typed
in, with add and correct; the equipment item page shows that item's warranty entries the same way.
Record: `docs/implementation/FIX-HO-016-plan.md`.

- **Interim wording, refused in production** (`src/lib/records/release.ts`): the screens, the header
  entry and the dashboard link are shown in development and staging only, under the label
  "INTERIM — pending counsel review"; a production build shows none of them and reads nothing.
- **Approved wording list** (`src/lib/records/words.ts`): every sentence of the record screens. The
  wording scan (`src/lib/records/wording-scan.test-support.ts`) replaced the FIX-HO-003 AC-10 scan:
  no coverage, claim, insurance, expiry, due, reminder or guarantee word anywhere in the property or
  record modules, "warranty" only in the approved list, never "you entered".
- **The server's reads and answers only:** `listWarranties` and `listMaintenanceRecords` in
  `src/lib/records/load.ts`, the four writes in `src/lib/records/send.ts`; dates shown as entered;
  "Entered by your household" from `source_type`; a correction supersedes and its earlier versions
  are shown on request. Each write is confirmed in place, sent once per intent, and its outcome is
  the server's answer (archived, staff refused, already corrected, subject gone).
- **Tests:** `src/lib/records/*.test.ts`, `src/components/records/records-view.test.tsx`,
  `tests/e2e/src/specs/ho-016-records-live.spec.ts` (unmocked, chromium project) and
  `ho-016-records-states.spec.ts` (stubbed, contract-guarded).

## Service history (FIX-HO-015)

`/history?property=` (the home picker without one; a "History" header entry and a link on the
property dashboard): the completed work of a home that the signed-in person booked, newest first.
Record: `docs/implementation/FIX-HO-015-plan.md`.

- **The server's read only:** `listServiceHistory` in `src/lib/history/load.ts` (after `getProperty`
  for the time zone); which entries a person sees is the server's (OD-W7-09 placeholder C: only the
  person who booked the job, nothing for another member or a later owner). The trade and the
  technician's text arrive composed by the API from their owning domains.
- **Provenance:** each finding and part reads "Confirmed by your technician" from `source_type`
  `TECHNICIAN_CONFIRMED`; any other source reads "Other source". Only current records are listed and
  the number of corrected ones is said. Each entry links to `/service/{requestId}/complete`.
- **No price, payment or photo** anywhere (W7-C10; OD-W7-09): `src/lib/history/source-scan.test.ts`.
  The read stores nothing; FIX-HO-019 keeps the text the screen showed on the device (below).
- **Funnel event:** `service_history_viewed` (state `entries` or `empty`); no id, trade or text.
- **Tests:** `src/lib/history/*.test.ts`, `src/components/history/history-view.test.tsx`,
  `tests/e2e/src/specs/ho-015-history-states.spec.ts` (stubbed, contract-guarded).

## Offline and read-only resilience (FIX-HO-019)

Record: `docs/implementation/FIX-HO-019-plan.md`. OD-W7-20 option A (lead-adopted 2026-11-23).

- **Kept on the device:** only the property summary (address line, market, service region and
  community names) and the service history text the screen showed, as display text, in one Cache
  Storage cache `fixora-homeowner-kept-v1` under `/__kept/v1/<kind>/<propertyId>`
  (`src/lib/offline/kept-reads.ts`). Written only from a fresh server answer, for the person the
  screen was mounted for. Never the inbox, scope, sign-off, payment, eligibility, policy, signed media
  links, equipment or facts (`src/lib/offline/source-scan.test.ts`).
- **Shown:** in the page while the first load is in flight or fails in a way that may pass ("Last
  confirmed by Fixora on ..."; "Checking ..." or "may be out of date", with Try again), replaced by
  the server's answer; by the service worker when a navigation to `/property` or `/history` fails (a
  no-script page with the same strict CSP, every value escaped; `/property` and `/history` without a
  home list the homes kept on the device).
- **Gone:** at sign-out, a person change, any `signed_out` or `session_expired` state
  (`src/lib/offline/wire.ts`), a 403 or 404 on the home, the home leaving the person's list, a new
  build's activation, the worker switch, a copy whose owner tag (a SHA-256 digest of the signed-in
  person's provider subject) is not the reader's (every copy then goes), and `keepUntil` (confirmed time plus 7 days, never past the
  session: OD-HO-019-01 option B, provisional since 2026-12-01). Not encrypted (plan D-8).
- **Critical mutations offline:** never committed without the server's answer, nothing queued or
  resent by itself (`src/lib/offline/mutations.ts`; each one tested in `mutations.test.ts`; every
  non-GET operation the app calls must be classified).
- **Reports:** funnel `network_offline`, `network_online`, `kept_read_shown` (state `property` or
  `history`, code `checking` or `offline`); errors `kept_read_rejected` (`unknown_version`,
  `malformed`, `another_person`) and `kept_read_clear_failed` (`refused`). No id, address, time or text.
- **Browser spec:** `tests/e2e/src/specs/ho-019-offline.spec.ts` in the `pwa` project.
