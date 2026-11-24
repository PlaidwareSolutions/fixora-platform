# FIX-HO-018 - Implementation Record

**Requirement:** `docs/requirements/wave-7/FIX-HO-018.md` (PWA install/update behavior; Wave 7, sequence 08 of 18, P1; client Homeowner). Review tier **STANDARD** (presentation). Client only: no server change, no migration, no contract change, no event, **no new dependency**.
**Branch:** `req/FIX-HO-018-pwa-install-update`, worktree `/Users/nawaz/projects/fixora-ho018`, from `origin/main` `04f36b36`.
**Start:** the founder approved the early start beside Wave 5 on 2026-11-24 (addendum to `docs/01-business/founder-decisions/founder-round-19.md`; `docs/execution/wave-7/execution-sequence.md` note corrected).
**Plan gate:** removed by the owner (2026-10-31): the recommended option of each decision below is adopted and built at once.
**Not for release:** the notices' wording is plain chrome; the icons are generated placeholders (OD-HO-018-02).

## Decisions in force

| OD | Status | How this lane uses it |
| --- | --- | --- |
| OD-W7-20 | **Lead-adopted 2026-11-23: option A** | Install offered after a completed first task, never at first launch (D8). Offline reads belong to FIX-HO-019; this lane caches **no data read** (A's read list is HO-019's to build; until then the app shell only, which is also option B's placeholder). |
| OD-W7-03 | Founder, round 19: in-app plus email | No push: the worker has no `push`, `notificationclick` or `sync` handler, the page asks for no notification permission and registers no subscription, the manifest names no `gcm_sender_id`. |
| OD-W7-02 + addendum 2026-11-24 | Founder | Early start beside Wave 5. |
| FD-14 F-4 | Founder, open | Not touched: nothing personal is kept on the device by this lane, so no retention window is needed. |
| OD-HO-018-01 | **New, open (fails closed)** | Re-offer after "Not now": never re-offered automatically on that device (D8). |
| OD-HO-018-02 | **New, open (owner action)** | Brand icons and splash art: generated placeholders until the owner supplies artwork. |

## 1. Understanding

The requirement (Primary Flow 1 to 4, three acceptance criteria) asks for: a manifest with icons; a service worker with the Client Experience Standard section 10 default policy; the build identity of section 11 (app name, version, build id, deploy time, supported API contract range); detection of a new build, a reload only when the workflow allows it, notification when action is needed, versioned caches, compatible drafts kept and incompatible local state rejected (section 11 items 1 to 7); install offered at the moment OD-W7-20 decides, never at first launch.

Binding limits from higher sources: Constitution section 17 (a worker never bypasses authentication, authorization, policy or audit; sensitive data cached locally minimised; stale incompatible clients must not silently submit unsafe mutations); section 10's never-cache list; ADR-0013 (the session is a bearer header to a **separate API origin**, `credentials: 'omit'`, `cache: 'no-store'`); the FIX-HO-001 nonce CSP; Homeowner App Specification section 11 ("app shell and selected safe reads", the reads being FIX-HO-019's) and section 15 (`pwa_install_prompt_shown/accepted`).

What exists: Next.js 16 app router, a per-request nonce CSP set by `src/proxy.ts`, every page `no-store` and dynamic, no `public/` directory, no manifest, no worker, no icon. Local state: `sessionStorage` only (`fixora.destination`, `fixora.fixture-session`); every draft is in component memory. The API never sends `CLIENT_VERSION_UNSUPPORTED` today (the code is in the error taxonomy only; FIX-HO-001 handed its client handling to this requirement). FIX-TECH-015 (the technician PWA, Wave 5) has not started, so this plan sets the pattern (Preconditions).

## 2. Decisions (recommended option adopted; rejected alternatives)

**D1 Manifest and icons.** `app/manifest.ts` (Next's metadata route, `/manifest.webmanifest`, linked on every page): `id` `/`, name and short name `Fixora` (the name the app already shows), `start_url` `/` (the entry screen sends a signed-in person on to `/home`), scope `/`, `display: standalone`, theme `#0b5cad` (the app's accent), background white, icons 192 and 512 (`any`) and 512 (`maskable`), plus `apple-touch-icon` 180 and the `apple-mobile-web-app-*` tags through Next metadata. The PNGs are generated placeholders: a white "F" on the accent colour, drawn by a throwaway script with no third-party artwork (OD-HO-018-02). Rejected: `start_url: /home` (a signed-out launch would bounce through sign-in; `/` already routes).

**D2 The worker is served by a route handler, `app/sw.js/route.ts`, generated per build.** The script starts with the build identity (`identityDocument`), so every build serves different bytes and the browser's own update check (on navigation and on `registration.update()`) finds the new build. Headers: `Cache-Control: no-store, max-age=0`, `text/javascript`, `nosniff`, and a worker CSP (`default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`), which also means the worker itself cannot fetch another origin. The proxy matcher skips exactly `/sw.js` (so the page CSP and its nonce do not apply to it); it is registered with `updateViaCache: 'none'`. Rejected: a static `public/sw.js` (its bytes would not change per build unless a build step rewrote it; no build step exists for that) and registering `/sw.js?v=<build>` (old and new tabs would re-register each other's URL back and forth).

**D3 Cache policy (section 10, OD-W7-20 placeholder "app shell only").**

| Request | Behaviour | Stored? |
| --- | --- | --- |
| Same-origin GET `/_next/static/**` (no query) | cache-first in `fixora-homeowner-static-<build id>` | only a 200 `basic` response whose `Cache-Control` has neither `no-store` nor `private` (Next's content-hashed build files) |
| Same-origin navigation | network-first (navigation preload when the browser has it) | **never**; on network failure an inline offline page built in the worker (no script, own CSP `default-src 'none'`, `no-store`, status 503) |
| Every cross-origin request (the API, signed uploads and reads on the storage origin, the identity provider) | **not intercepted** (`respondWith` never called) | never |
| Every non-GET request; framework data requests (`?_rsc=`), `/sw.js`, `/version`, `/health`, the manifest, icons, `/_next/image` | not intercepted | never |

"Normal API reads: network-first" and "approved low-risk reads: stale-while-revalidate" of section 10 are therefore "network only" here: the API is another origin and no read is approved for the device yet (FIX-HO-019). Rejected: caching navigations for an offline shell (each HTML response carries a per-request CSP nonce, so a cached page would replay a nonce; and pages are `no-store` by FIX-HO-001 D10). Rejected: Workbox or `next-pwa`/`serwist` (a new dependency, a build plugin, and a precache manifest that would add nothing the ~150-line worker does not; the owner's dependency rule needs a named justification and none exists).

**D4 Worker lifecycle.** `install` does nothing (no `skipWaiting`); `activate` deletes every cache named `fixora-homeowner-*` except this build's and enables navigation preload; `message` with `{type: 'FIXORA_SKIP_WAITING'}` from a window of this origin calls `skipWaiting`; no `clients.claim` (the first load is simply not controlled until the next navigation; an update's activation moves controlled pages to the new worker by the browser's own rule). No push, notification or sync handler.

**D5 Update flow (`lib/pwa/update-controller.ts`, pure over injected browser objects).** A new build is "ready" when its worker is installed and waiting while the page is controlled (a first install is not an update). The page then shows "A new version of Fixora is ready" with **Update now** and **Not now**, in a polite status region at the top of `<main>`. Nothing ever reloads on its own: **Update now** posts the skip-waiting message, waits for `controllerchange` (bounded at 10 s, after which it reports `takeover_timeout` and reloads anyway, since pages are never cached the reload loads the newest build), then reloads once. A worker activated by another tab is only announced ("Fixora was updated in another tab... Reload this page when you are ready"). On a return to the tab the browser is asked to look for a new build, at most every 15 minutes (an engineering interval, not a founder value). Registration only in production builds and secure contexts (`next dev` registers nothing). Rejected: auto-reload on idle (a reload the person did not choose is what section 11 forbids); a modal dialog (blocks a form; the requirement asks to notify, not interrupt).

**D6 Critical workflows (`lib/pwa/critical.ts`).** On these paths no update or install offer is shown and **Update now cannot be applied**: `/diagnose/capture` (capture and upload; media is in memory until uploaded), `/diagnose/intake`, `/diagnose/book`, `/property/onboard`, `/property/onboard/equipment`, `/sign-up`, `/reset-password`, `/account/passkeys`, `/auth/callback`, `/account/privacy`. Scope approval (FIX-HO-012), sign-off (FIX-HO-014) and payment have no screen yet; each adds its path (H-2). The held state comes from the route in the render itself, so a notice never flashes on a critical page. Rejected: a per-component hold hook (every screen would have to remember to call it; a route list fails closed for the whole page, and the screens of the critical workflows are whole routes).

**D7 Version compatibility (sections 11 item 6 and 32).** (a) Every API answer passes `observeVersion`: a `CLIENT_VERSION_UNSUPPORTED` failure makes the update **required**: "Update Fixora to continue", no "Not now", shown even on a critical page (the server already refuses this build's writes, so holding it back protects nothing), and a check for the new worker starts at once; the screen still receives its failure. The API does not emit the code today; the client is ready when it does (H-4). (b) Local state: the one record this lane adds (`fixora.homeowner.pwa`) carries `v: 1`; an unknown version or a malformed record is removed and reported (`local_state_rejected`), never guessed at. The existing keys are compatible by construction (the deep link is a path checked by `isSafePath` on each read; the fixture session is development-only). Drafts stay in memory and survive every update because a reload happens only by the person's choice and never on a critical page.

**D8 Install offer (OD-W7-20 A; `lib/pwa/install-controller.ts`).** A "completed first task" is one the **server confirmed**: property created, diagnosis sent or service request sent. Each is already reported after the server's answer (`property_created_viewed`, `capture_submitted`, `booking_request_sent`), so `observeFirstTask` wraps the reporter and no screen is edited. The device flag (`firstTask`, `dismissed`; no person, no id) lives in `localStorage` and survives sign-out on purpose (it describes the device). The offer appears on the next non-critical page: Chromium on Android and desktop, where the browser fires `beforeinstallprompt`, gets an **Install** button that opens the browser's own prompt; iPhone and iPad (no prompt in any browser) get "tap the Share button, then choose Add to Home Screen"; every other browser (Firefox, desktop Safari) gets nothing. Never at first launch, never in the installed app (`display-mode: standalone` or `navigator.standalone`), never once dismissed (OD-HO-018-01 placeholder). Rejected: a custom "install" page in the navigation (install pressure before value).

**Browsers named for AC-1:** installable with the browser prompt on Chrome and Edge (Android and desktop); installable by "Add to Home Screen" on Safari for iOS and iPadOS (and the other iOS browsers that expose it from Share). Firefox and desktop Safari can use their own menus; the app does not prompt there. Verified here only in desktop Chromium under Playwright (section 6).

**D9 Build identity.** `ClientSettings` gains `release` (`deployedAt`, `apiContractRange`); `client.buildId` becomes Next's build id (`.next/BUILD_ID`, new on every build) instead of repeating the version (the FIX-HO-001 comment anticipated this); `x-fixora-build-id` therefore now carries the real build id. `deployed_at` is the time the server process started serving the build (on Railway, the deployment's start; a restart moves it), because Railway exposes no deploy time to the container. `supported_api_contract_range` is `>=1.0.0 <2.0.0`, pinned by a test against the generated operation table (`/api/v1`) and `contracts/api/openapi.yaml` (1.x). Exposed three ways: `GET /version` (JSON with the five section 11 names, `no-store`, behind the proxy's headers), the worker script's first line, and "About this app" on `/support`. Not on `/health`, which discloses nothing by FIX-OBS-001 D7.

**D10 Ops fallback.** `SERVICE_WORKER_ENABLED` in `lib/pwa/identity.ts`. Set to `false` and deployed: `/sw.js` serves a worker whose `activate` deletes every `fixora-homeowner-*` cache and unregisters itself and whose `fetch` does nothing, and every page unregisters any registration and deletes those caches. A deploy, not a runtime flag (no flag store, owner 2026-11-02). Rejected: a `PUBLIC_*` switch (a new configuration key and template change for a path that should be used once, if ever).

**D11 CSP.** The page CSP gains `worker-src 'self'` and `manifest-src 'self'` (explicit rather than inherited from `script-src`/`default-src`, so no other origin's worker is ever allowed). Registration was checked in Chromium both with and without the directive (it works either way there); it is kept as hardening.

**D12 Telemetry (sections 11 item 7, 29; specification section 15).** Funnel: `pwa_install_prompt_shown` (code `prompt` or `ios_instructions`, once per page load), `pwa_install_prompt_accepted`, `pwa_install_prompt_dismissed` (`offer` or `browser_prompt`), `pwa_update_available`, `pwa_update_applied` (`offered` or `required`). Errors: `pwa_registration_failed`, `pwa_update_failed` (`update_check_failed`, `worker_redundant`, `takeover_timeout`, `message_failed`, `unregister_failed`), `client_version_unsupported`, `local_state_rejected` (`unknown_version`, `malformed`). Through the existing redacting reporter (names, the route and a closed code; never a version, build id or person). No vendor (OD-HO-001-05, OD-W7-21).

**D13 Shared code.** Kept in `apps/homeowner/src/lib/pwa/` and `src/components/pwa/`. The Client Experience Standard section 4 lists a `pwa-core` package as a SHOULD; creating it now would add a workspace member, its manifest entries and build for one consumer, and the technician's needs differ (a pending-intent queue to migrate, FIX-TECH-016). The modules are written app-agnostic (no homeowner import in `identity`, `sw-script`, `update-controller`, `install-controller`, `local-state`, only `critical.ts` lists homeowner paths): **FIX-TECH-015 lifts them into `packages/pwa-core`** when it is the second consumer (H-1). Neither app imports the other.

**D14 Sign-out.** The worker holds nothing user-specific (build files only; pages, API answers and media are never stored), so sign-out neither unregisters it nor clears its cache. Proven in the browser: the caches hold only `/_next/static/` URLs while signed in and after sign-out. FIX-HO-019, which will keep data reads, must clear them at sign-out (OD-W7-20 A; H-3).

**D15 E2E harness.** The existing `chromium` project now sets `serviceWorkers: 'block'`: its suites mock API answers with `page.route`, which a worker must not stand between (the worker never handles an API request anyway, proved in the new project). A new `pwa` project runs `ho-018-*.spec.ts` with workers allowed and no dependency (`--project pwa`). The staging configuration is unchanged (it has no `page.route`; the worker passes every API and upload request through).

## 3. Security analysis

- **What is cached:** only same-origin, query-less `/_next/static/**` 200 responses not marked `no-store`/`private`: compiled build output with no personal data, the same bytes every visitor gets. Never a page, an API answer, a signed URL, media, a session, a manifest or `/version`. Section 10's never-cache list (payment, scope approvals, eligibility, policy, privileged responses, signed media URLs) is unreachable: those are all API or storage-origin responses, which the worker does not even see through `respondWith`.
- **Interception:** none cross-origin and none for non-GET, so the bearer header, CORS, idempotency keys, signed upload `PUT`s and their retries behave exactly as without a worker; the worker's own CSP (`connect-src 'self'`) would block it from fetching another origin even if code tried.
- **Authentication and authorization:** unchanged and server-side; a worker cannot bypass them (Constitution 17.3) because it forwards nothing cross-origin.
- **CSP:** the page CSP keeps its nonce and `strict-dynamic`; it adds `worker-src 'self'` and `manifest-src 'self'`. The worker script has its own CSP. The offline page has `default-src 'none'` and no script, so it cannot be used to run anything.
- **Scope:** `/` (the whole homeowner origin); the worker cannot control another origin.
- **Update safety:** `skipWaiting` only on a same-origin page's message, sent only on the person's tap outside a critical workflow (or for a required update).
- **Hosting:** Railway serves Next directly (no header configuration in `deploy/railway`). Cloudflare's default cache rule for web hosts is static-only (`deploy/cloudflare/README.md` D10); `/sw.js` has a `.js` extension, but Cloudflare does not cache a response whose origin `Cache-Control` says `no-store`, which `/sw.js` always sends; the manifest and `/version` are dynamic `no-store` responses behind the proxy as well. **No change to `deploy/` is needed**; one check is owed on Staging (H-5).
- **Local storage:** one non-personal versioned record (two booleans). No secret, token or URL is stored (section 14).

## 4. Test matrix (acceptance criteria to named tests)

| Rule | Named test | Broken by hand (restored after) |
| --- | --- | --- |
| AC-1 installable: manifest fields, icons real PNGs of their sizes | `lib/pwa/manifest.test.ts` T-MF-1, T-MF-2; e2e "the manifest is linked, valid and its icons are served" | - |
| AC-1 build identity: five section 11 fields, settings carry them, range pinned to the contract | `identity.test.ts` T-ID-1, T-ID-2; e2e "the worker is served never cached... /version"; e2e and component "support page shows the build identity" (T-UI-5) | - |
| Each build's worker bytes differ | `sw-script.test.ts` T-SW-1 | - |
| AC-2 a new build waits; nothing activates or reloads by itself | T-SW-2 (no `skipWaiting` on install), T-UP-4 | `self.skipWaiting()` in `install`: T-SW-2 failed |
| AC-2 critical workflow: no offer, apply refused; applied after on the person's action | T-UP-5; e2e "a new build is not offered and the page does not reload during capture..." | `apply` ignoring the hold: T-UP-5 failed; `/diagnose/capture` removed from `CRITICAL_PATHS` (rebuilt): the e2e failed (notice shown on capture) |
| Another tab's activation is announced, never reloaded | T-UP-6 | reload on any `controllerchange`: T-UP-6 failed |
| `skipWaiting` only on a same-origin message | T-SW-3 | - |
| Required update on `CLIENT_VERSION_UNSUPPORTED` | T-UP-8, `critical.test.ts` T-CR-2 | - |
| AC-3 never intercept the API, uploads or another origin | T-SW-4; e2e "never handles an API or upload request..." (`response.fromServiceWorker()` false) | origin check removed: T-SW-4 failed; worker made to answer cross-origin requests (rebuilt): the e2e failed |
| AC-3 pages never stored; offline page inline | T-SW-6, T-SW-7; e2e offline page | navigation responses put in the cache: T-SW-6 failed |
| AC-3 nothing marked `no-store`/`private` or failed is stored | T-SW-9 | `storable` returning true: T-SW-9 failed |
| AC-3 caches hold only build files, signed in and after sign-out | e2e (same test as T-SW-4's) | - |
| Versioned caches: other builds' caches deleted, others' caches kept | T-SW-10 | - |
| Ops fallback | T-SW-11, T-UP-11 | - |
| Install never at first launch; after a server-confirmed first task; not on a critical page; "Not now" remembered | T-IN-1 to T-IN-5, T-CR-3; e2e install specs | `firstTask` check removed: T-IN-1, T-IN-6 failed |
| iOS instructions | T-IN-6, `detectPlatform`; e2e "on iPhone" (iPhone user agent in Chromium) | - |
| Incompatible local state rejected | T-IN-8; e2e "an unknown stored record is rejected and removed" | - |
| Proxy skips exactly `/sw.js`; CSP has `worker-src`/`manifest-src` | `proxy.test.ts`, `security-headers.test.ts` | - |
| No push, notification or sync; no permission | T-SW "handles no push..."; manifest test | - |
| Accessibility of the new UI | component tests T-UI-1 to T-UI-4 (labelled sections, `role="status"`, button names); axe (WCAG 2.2 AA tags) in e2e on the update notice, the install offer (Chromium and iPhone) and the support page | - |

## 5. Open decisions (registered in `docs/execution/wave-7/founder-decisions-needed.md`, section 2 (e))

- **OD-HO-018-01** Re-offering the install after "Not now" (product; how often, if ever). Placeholder (fails closed): never re-offered automatically on that device; clearing site data resets it. Engineering recommendation: keep the placeholder for the alpha.
- **OD-HO-018-02** Brand icons and splash artwork (owner). Placeholder: generated "F" icons on the accent colour; replace the four files under `apps/homeowner/public/icons/` with the same names and sizes.

## 6. Not verified here

- Real-device installs: **iOS Safari "Add to Home Screen" and Android Chrome's install prompt could not be exercised.** Playwright drives desktop Chromium only; the install offer was tested with a synthetic `beforeinstallprompt` and an iPhone user agent string in Chromium, which proves the app's logic, not the platforms' behaviour (iOS standalone launch, splash, status bar, maskable icon cropping, Chrome's installability heuristics on a real phone).
- Cloudflare's handling of `/sw.js` on Staging (H-5); no deployed environment was called.
- A real deploy-to-deploy update: the e2e registers a second worker under a different script URL to stand for the next build (Playwright cannot rewrite the script the browser fetches for its update check); byte change per build is unit tested.

## 7. Hand-offs

- **H-1 (FIX-TECH-015).** Lift `identity`, `sw-script`, `update-controller`, `install-controller` and `local-state` into `packages/pwa-core` (parameterised by app name and cache prefix); the technician adds its pending-intent migration to section 11 item 6 and its own critical paths. Reuse D2 to D7 and D10 to D12.
- **H-2 (FIX-HO-012, FIX-HO-014, payment).** Add the scope approval, sign-off and payment paths to `CRITICAL_PATHS` in the same pull request as the screen.
- **H-3 (FIX-HO-019).** Data reads approved by OD-W7-20 A (property summary, service history text) go in a separately named cache (`fixora-homeowner-reads-*`), keyed so that sign-out deletes it (the page tells the worker, or deletes it directly), never scope, sign-off, payment, eligibility, policy, signed media links or the inbox; the device retention window waits for FD-14 F-4. Today the worker does not see API reads at all (they are cross-origin), so HO-019 decides between caching in the page or teaching the worker one allow-listed read path, and records it.
- **H-4 (server, `CLIENT_VERSION_UNSUPPORTED`).** The API logs `x-fixora-client-version` and `x-fixora-build-id` but enforces no minimum. A server requirement that sets a minimum supported client must answer that code; this client then requires the update (D7).
- **H-5 (Staging check, lead or owner).** After the first deploy, confirm in the browser's network panel that `/sw.js` answers `cache-control: no-store, max-age=0` with no `cf-cache-status: HIT`, and that `/version` names the deployed commit.
- **H-6 (FIX-HO-020).** The five funnel events and four error reports of D12 join the analytics baseline; the update notice and install offer join its screen audit.

## 8. Completion record (2026-11-24)

**Commits:** `744e2de8` (founder addendum 2026-11-24 and the sequence note), `9ebc2787` (this plan, OD-HO-018-01 and 02, status IN PROGRESS), `19237ed1` (implementation and tests), and this record.

**Evidence (run in the worktree, output read):** `pnpm install --frozen-lockfile --offline` and `pnpm build` (53/53 tasks); `pnpm lint` (86/86; one pre-existing warning in `diagnose-views.tsx`); `pnpm format:check` clean; `pnpm typecheck` (84/84); `pnpm test:architecture` (27/27; it caught a `process.env` read in a browser module, fixed by moving the built-runtime gate into the server settings); `pnpm run bundles:check` OK (118 files); `check-planning-docs.mjs` OK (135 files); `pnpm run workspace:test` 1396 pass, 0 fail; homeowner unit and component tests 74 files, 630 pass. Playwright: the `pwa` project 13/13; the `chromium` project with workers blocked (`--no-deps`): `ho-001-journeys`, `ho-002-onboarding`, `ho-005-capture` 38 passed, and `ho-003-mocked` plus `ho-008-service-request` 15 passed on the default web port. (These two specs, and `ho-003-dashboard`, `ho-009`, `ho-010`, hard-code the CORS origin `http://127.0.0.1:3101` in their mocks, so they fail on any other `E2E_WEB_PORT`; that was confirmed identical on `origin/main` before re-running them on 3101.) Break-by-hand: section 4. Not run: the whole `pnpm test:e2e`, `pnpm test:integration`, the technician and contractor projects.
