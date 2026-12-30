# FIX-SEC-005 plan - Staff session backend-for-frontend and edge access

**Requirement:** `docs/requirements/wave-8/FIX-SEC-005.md` (P0, review tier HIGH; `/security-review`
before the pull request is marked ready).
**Branch:** `req/FIX-SEC-005-staff-bff` (from `origin/main` `8350113b`).
**Carries:** FIX-SEC-004 Part 4 with AC-11, AC-12 and AC-14 (W8-C3), extended to `management-web`.

**Rule R-1 stands.** Nothing in this pull request lifts it. No staff member uses real data in either
staff application until this requirement is complete (all three parts below), the AC-14 live proof is
recorded for both hosts and both hosts are behind Cloudflare Access with origin lock (ADR-0015).

## 0. Sources read

- The requirement; the Wave 8 sequence, outline (G-2, H-1, W8-C3, section 8) and register (OD-W8-13,
  OD-W8-28, OD-W8-01 and the round 23 answers in `docs/01-business/founder-decisions/founder-round-23.md`).
- ADR-0013 (and its option C amendment of 2026-11-07), ADR-0014 (with the amendments and notes of
  2026-11-07 and 2026-11-09), ADR-0015.
- `docs/requirements/wave-2/FIX-SEC-004.md` (Part 4, AC-11 to AC-14) and
  `docs/implementation/FIX-SEC-004-plan.md` (section 6: the check and the proposed build).
- `docs/implementation/FIX-OPSW-001-plan.md` (R-1, H-3, H-10) and `apps/operations/README.md`.
- Architecture Constitution sections 3, 14, 16, 20, 27, 28 and 31; Initial Deployment Specification
  sections 5.3, 5.5, 5.6 and the 2026-09-27 amendment; Client & Experience Standard (secure cookies,
  CSRF where applicable).
- Code: `platform/auth` (credential, recent, errors), `platform/auth-stytch` (server adapter over
  `fetch`), `packages/auth-client` (port, session controller, Stytch and fixture adapters),
  `packages/api-client/src/client.ts`, all of `apps/operations/src` and `apps/operations/e2e`,
  `apps/management` (the FIX-REPO-002 skeleton), `platform/security/edge/baseline.json`,
  `deploy/railway/{development,staging}.json`, the architecture rules (`tests/architecture`).

## 1. The requirement checked against the code: mismatches and facts

| # | Requirement or source says | Code says | Resolution |
| --- | --- | --- | --- |
| M1 | One requirement for both staff apps, the shared shell, the edge binding and the live proof | `apps/management` is a skeleton (`src/app/page.tsx`, `health`, no gate); FIX-MGMT-001 (lane C, another session) is building its gate now on the OD-W8-28 placeholder (B, a copy) | **Split into three parts** (section 3). Part 1 here: the backend-for-frontend for `operations-web`, built as shared server and browser modules so Part 2 composes them in `apps/management` without new transport code. |
| M2 | FIX-SEC-004 plan 6.1 item 1: a true backend-for-frontend calls the provider's backend API with the project secret | `operations-web` carries no provider secret; only `fixora-api` does | Confirmed: `operations-web` will need the sealed `STYTCH_PROJECT_ID` and `STYTCH_SECRET` and the plain `STYTCH_ENV`. An owner action by name (section 7), not done here. The keys stay commented in `.env.example` (the FIX-OPSW-001 H-3 pattern) and are not added to either manifest in Part 1. |
| M3 | ADR-0013 decision 2: the swap lives in `@fixora/auth-client`, the `credential` hook of `@fixora/api-client` and `platform/auth` | `createApiClient` sends `credentials: 'omit'` and builds every URL from the base URL's origin | One additive option on the API client, `credentials: 'same-origin'`, so the browser's calls to its own origin carry the HttpOnly cookie; the default stays `omit` (every other client unchanged). |
| M4 | "the browser holds only an HttpOnly first-party cookie" | The browser adapter loads the vendor SDK, which keeps `stytch_session` and `stytch_session_jwt` readable by script | `operations-web` stops composing the browser SDK adapter. A new browser adapter of the same port talks only to the application's own `/session` routes; the vendor SDK leaves the operations bundle and the CSP loses the provider origins. The SDK adapter stays for the homeowner app (ADR-0013 decision 1). |
| M5 | Streaming and upload paths keep working; the plan states what must be proxied | `apps/operations` has no upload and no stream; evidence links are signed storage URLs fetched by the browser (FIX-OPSW-005 D10) | Nothing streams through the layer. Evidence links stay direct to the storage origin (`img-src`, `media-src`), not proxied. API calls are proxied, with bodies read in full (all are small JSON). |
| M6 | The Next.js server keeps the session; where? | FIX-SEC-004 plan 6.1 item 2 proposed process memory, keyed by a random cookie value, entries ending at the 8-hour limit | Adopted (D4). One replica today; a restart signs every staff member out (an accepted failure flow). More than one replica moves the store to Redis, recorded then. |
| M7 | Next.js bundles route handlers separately | A module-level map may not be shared by every route bundle | The store and the composed layer are held on `globalThis` under a `Symbol.for` key, so every route handler of the process sees one store. |
| M8 | AC-14 for both apps, the edge baseline "once OD-W8-13 is done" | No hostname is bound; ADR-0015 decision 3 puts the Access JWT check in the requirement that binds the first staff host | Part 3 (section 3). Not built here; live not verified. |
| M9 | The browser tests stub the provider and the API in the browser with `route()` | With a backend-for-frontend the provider and the API are called by the Next.js server, which `route()` cannot see | The two stubs move into a Node HTTP server inside the Playwright worker process (`e2e/server-stubs.ts`), on fixed loopback ports the Next.js server is configured with. The stubs keep their state object, so the specs keep their shape. The provider stub answers the vendor's backend API paths (`/v1/...`), not the browser SDK's. |
| M10 | The test can point the server adapter at a stub | The server adapter's hosts are fixed vendor constants | The server sign-in adapter takes an optional `apiOrigin` that it accepts only as `http` on a loopback address, and the operations composition reads it from one key, `STAFF_PROVIDER_API_ORIGIN`, that is refused unless `APP_ENV=development` **and** the process is not on the hosting platform (no non-empty `RAILWAY_*` variable; review MINOR-1, amended 2026-11-28: the deployed Development services run `APP_ENV=development`, so `APP_ENV` alone did not keep the key off a deployed service). The project secret can only ever travel to the vendor's hosts or to loopback. |

## 2. The Constitution and Initial Deployment Specification check (FIX-SEC-004 Part 4 item 1; AC-13 of FIX-SEC-004; this requirement's third criterion), for both applications

**Result: no new deployable is needed for either application.** The layer lives inside each
application's existing Next.js server process (`next start`), which is the Railway service
`operations-web` (and, in Part 2, `management-web`). The five clients and three backend deployables
stay five and three. No ADR beyond the ADR-0013 option C amendment is needed, and the owner is not
asked for one. Checked point by point:

- **Section 27 (deployment baseline) and the IDS 2026-09-27 amendment.** The deployables are
  `homeowner-web`, `technician-web`, `operations-web`, `contractor-web`, `management-web`,
  `fixora-api`, `fixora-worker`, `fixora-ai-worker`. The route handlers run in the `operations-web`
  process: no new Railway service, image, port, start command or hostname. For `management-web` the
  same holds (Part 2): its own Next.js server hosts its own layer, as OD-W8-28 A says. No shared layer
  service is built (OD-W8-28 option C was not taken).
- **IDS section 5.5 and the amendment.** The Management Console is its own deployable, not a route
  group of `operations-web`. Each app therefore has its own layer, its own cookie on its own origin and
  its own allowed origin. No cookie or session is shared between the two hosts.
- **Section 31 (ADR rule).** "creating a new service": not met. "material security/auth architecture
  changes": met and covered by the ADR-0013 amendment of 2026-11-07, which records this shape (option C,
  "a server route layer inside the existing `apps/operations` Next.js application ... adds no
  deployable") and by OD-W8-28 A for `apps/management`. Stop conditions that would need a new ADR and
  the owner, none of which this plan takes: a separate service or Railway resource for the layer; a new
  public hostname for it; a new data store; Redis as more than a cache of a session the provider can
  re-verify; a change to the API's transport, CORS or CSRF posture.
- **Section 3 (domain ownership).** The layer owns no business entity, writes no table and calls no
  domain directly: it holds a provider session and forwards contract calls to `fixora-api`.
- **Section 14 (vendor isolation).** Every vendor call is in the server adapter
  `@fixora/platform-auth-stytch` (over `fetch`, no SDK), behind a vendor-neutral port declared in
  `@fixora/platform-auth`. Route handlers and the layer name no vendor; the one composition module of
  the app does, as today. Secrets stay in runtime configuration (sealed variables, owner action).
- **Section 16 (client authority) and section 20.** The layer decides nothing about access: the API
  still authenticates the bearer and applies the factor, age and recency rules of ADR-0014, then
  authorises. The layer carries the credential and grants nothing. It refuses only transport faults
  (a foreign origin, an unknown operation, a malformed body).
- **IDS section 5.3.** `operations-web` stays one public service behind one future host (OD-W8-13).

Flagged, not stop conditions: (1) `operations-web` becomes a holder of the restricted provider secret
(owner action, section 7); (2) the session store is process memory, so a restart signs staff out.

## 3. The parts

| Part | Holds | Acceptance criteria it meets |
| --- | --- | --- |
| **1 (this pull request)** | The server layer and port in `platform/auth` (`@fixora/platform-auth/staff-session`); the server sign-in adapter in `platform/auth-stytch`; the browser adapter `@fixora/auth-client/staff-session`; the API client's `credentials` option; `apps/operations` composed on them (route handlers, configuration, CSP, the gate unchanged); the browser suite moved to server-side stubs plus a new transport spec; the written check (section 2); the README correction (lines 21 to 22) | AC-11 and AC-12 **for `operations-web`**; the check criterion (both apps); AC-14 not verified |
| 2 | OD-W8-28 A: the FIX-OPSW-001 gate, settings and draft store extracted into a shared client package, used by `apps/operations` and `apps/management`; `apps/management` composed on the Part 1 modules (its own route handlers, cookie name, allowed origin, operation list) with its browser suite. Starts when FIX-MGMT-001 has merged its gate (lane C owns `apps/management` until then) | AC-11 and AC-12 **for `management-web`** |
| 3 | ADR-0015 decision 2 and 3: the Access JWT check (`Cf-Access-Jwt-Assertion` against the team keys) in both apps' request hook, refusing a request without a valid assertion; the edge baseline (`accessMechanism: "cloudflare-access"`, `originLock: "cloudflare-access-jwt"`) for both roles; the manifest keys of both services (sealed names and plain values) after the owner's OD-W8-13 actions; the recorded bypass check; the AC-14 live proof for both apps | AC-14 (both apps); the edge binding of the Primary Flow step 5 and 6 |

The requirement is DONE only after Part 3 and the reconciliation. Rule R-1 stands through Parts 1 and 2.

## 4. Decisions (Part 1)

All adopted under the owner's standing rules (process, evidence and product mechanics: adopt the
recommendation and report). None sets a founder, legal or commercial value, selects a vendor, adds a
deployable, environment or spend.

- **D1. Split** as section 3.
- **D2. Where the code lives.** The vendor-neutral port (`ServerSignInProvider`) and the
  framework-neutral layer (cookie, origin check, session store, the `/session` handlers, the API
  forwarder) are in `platform/auth` on a new entry `@fixora/platform-auth/staff-session` (the outline
  names `platform/auth` as this row's package; ADR-0013 decision 2 names it as the server half of the
  transport seam). The vendor calls are a new module of `@fixora/platform-auth-stytch`. The browser
  adapter is a new entry of `@fixora/auth-client`. Each app adds only route files and one composition
  module. Rejected: a new workspace package (more surface, no gain); code inside `apps/operations`
  (Part 2 would copy it).
- **D3. The bearer.** The layer holds the provider's session token and its short-lived session JWT.
  The API receives `Authorization: Bearer <session JWT>` (the API's adapter already verifies a JWT as
  `session_jwt`). The JWT is renewed through the provider's session check with the session token when
  it is older than four minutes (an implementation bound below the vendor's documented five-minute JWT
  lifetime; not a policy). The renewal never passes a session duration, so it never extends the
  session. Rejected: sending the long-lived session token to the API (works, but a wider credential on
  every request).
- **D4. The session store.** Process memory on `globalThis`. The key is the SHA-256 of a random
  32-byte cookie value, so a memory read of the map does not yield a usable cookie. Entries are a
  pending sign-in (the email-code attempt, ten minutes, the adapter's existing email-code bound) or a
  session (ending at the provider's `started_at` plus `STAFF_SESSION_MAX_AGE_MS`, the existing 8-hour
  constant; no new value). An entry past its end is removed when read and by a sweep on every write.
  Implementation bounds, not policy (amended at the review, MINOR-3): 10 000 sessions (a new session is
  refused as unavailable when full) and, separately, 1 000 pending sign-ins (when full, the oldest
  pending sign-in is evicted). Pending sends never take session capacity. Amended at the re-review
  (F1): when the pending bound is full, entries without a provider attempt (unknown addresses) are
  evicted first, so random-address sends push out only each other; a burst of sends to addresses the
  provider knows can still evict real pending sign-ins, because `/session/email-code` has no rate limit
  of its own (G-SEC-005-4).
- **D5. The cookie.** `__Host-fixora-ops` (Part 2: `__Host-fixora-mgmt`): `Secure`, `HttpOnly`,
  `SameSite=Strict`, `Path=/`, no `Domain`, `Max-Age` equal to the seconds left to the session's end
  (ten minutes for a pending sign-in). The value changes at sign-in (a new key for the session; the
  pending entry is deleted), so a value seen before sign-in is worthless after it. Removed
  (`Max-Age=0`) at sign-out, when the provider says the session ended, when the entry is past its end,
  and when the API answers `AUTH_SESSION_TOO_OLD`. Every layer response carries
  `Cache-Control: no-store`.
- **D6. CSRF: an origin check, with `SameSite=Strict` beside it.** Every request other than `GET` and
  `HEAD` to `/session/*` or to the forwarder must carry `Origin` exactly equal to the configured
  application origin, and, when the browser sends `Sec-Fetch-Site`, the value `same-origin`; otherwise
  403 with the API's own code `API_CORS_ORIGIN_NOT_ALLOWED` (amended at the review: the plan first named
  `origin_refused`, which the code never returns), nothing is called and nothing changes. A `POST` must also be
  `Content-Type: application/json` (a cross-site form cannot send it without a preflight). Chosen over a
  double-submit token because it needs no script-readable value (FIX-SEC-004 plan 6.2 item 3). `GET`
  handlers change no state except removing an ended session.
- **D7. The configured origin.** A new server key `STAFF_APP_ORIGIN`: the exact public origin of this
  application (https; http only on loopback in development). Required with the provider; absent means
  sign-in is not available. Its value is the hostname of OD-W8-13 (owner). Rejected: comparing `Origin`
  with `Host` (a proxy may rewrite `Host`).
- **D8. The forwarder.** `/api/v1/*` on the application origin forwards to `PUBLIC_API_BASE_URL` (the
  existing key; now read by the server only). It forwards only the operations this app calls (the nine
  of `src/lib/server/forwarded-operations.ts`, which the source scan ties to the calls in `src/lib`),
  matched by method and the contract's path template; anything else is 404 locally and reaches nothing.
  Request headers forwarded: `accept`, `content-type`, `x-request-id`, `x-correlation-id`,
  `x-fixora-client`, `x-fixora-client-version`, `x-fixora-build-id`, `idempotency-key`; never `cookie`
  or a browser `authorization`. The bearer is added by the layer when a session exists; without one the
  request goes without a bearer and the API answers for itself. Response headers returned:
  `content-type`, `x-request-id`, `x-correlation-id`, `idempotency-replayed`, `retry-after`. A request
  body over 64 KiB is refused locally (an implementation bound; the calls of this app send a few
  hundred bytes). Upstream deadline 15 seconds (the API client's own). Redirects are not followed.
- **D9. The port.** `ServerSignInProvider`: `sendEmailCode`, `confirmEmailCode`, `refresh`,
  `secondFactorStatus`, `startEnrolment`, `authenticateTotp`, `revoke`. Tokens travel wrapped in the
  existing `BearerCredential` (redacted in every conversion). Failure reasons are the client port's
  (`invalid`, `expired`, `rate_limited`, `unavailable`, `not_supported`).
- **D10. The Stytch server calls** (vendor's public backend API reference; unverified against a live
  project until AC-14): `POST /v1/otps/email/send` (login-only: FIX-SEC-004 D14 kept; an unknown
  address answers `code_sent` and the code step `invalid`), `POST /v1/otps/authenticate` with
  `session_duration_minutes: 480`, `POST /v1/sessions/authenticate` with the session token,
  `POST /v1/sessions/revoke`, `GET /v1/users/{user_id}` (a verified `totps` entry), `POST /v1/totps`
  (ten-minute expiry, refused when a verified authenticator exists: FIX-SEC-004 D13a kept),
  `POST /v1/totps/authenticate` with the session token. Basic authentication with the project id and
  secret, as the API adapter does. Error mapping as the browser adapter's (FIX-SEC-004 M6, M8).
- **D11. The browser adapter.** `createServerSessionSignInProvider()` implements `SignInProvider` over
  `fetch` to `/session/*` with `credentials: 'same-origin'`, `cache: 'no-store'`, `redirect: 'error'`.
  `credential()` answers `undefined` (the browser holds none). `subject()` is an opaque per-person
  value the layer returns (a SHA-256 of the provider user id, so the browser holds no vendor id).
  Methods: `email_code` only, and `secondFactor`. `contentSecurityOrigins` is empty.
- **D12. The operations composition.** `PUBLIC_AUTH_PROVIDER=stytch` now selects the
  backend-for-frontend: the browser no longer receives the API origin or a provider token, the API
  client's base URL is `STAFF_APP_ORIGIN` with `credentials: 'same-origin'`, and the CSP's
  `connect-src` is `'self'` only. The server additionally needs `STYTCH_PROJECT_ID`, `STYTCH_SECRET`,
  `STYTCH_ENV` and `STAFF_APP_ORIGIN`; a missing one is a misconfiguration (pages and `/health` answer
  503, as for any other). `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` is no longer read by this app. The
  development fixture keeps its direct path (development only, as today).
- **D13. Logging.** The layer and the adapter log nothing. Every handler catches and answers a fixed
  body by stable reason; no token, code, secret, address or vendor answer enters an error, a log, a URL
  or the health route. A capture test runs the handlers with every console method trapped.
- **D14. Age refusal (FIX-SEC-004 D16 kept).** The forwarder removes the session and its cookie and
  revokes the provider session when the API answers `AUTH_SESSION_TOO_OLD`; the app then signs out as
  today (`session-limit.ts`), which finds nothing left to end.

## 5. Acceptance criteria and their evidence (Part 1)

| AC | Evidence |
| --- | --- |
| AC-11 (`operations-web`) | browser `e2e/specs/session-transport.spec.ts` "AC-11": after sign-in and the second factor, `document.cookie` is empty, the only cookie is `__Host-fixora-ops` with `httpOnly`, `secure`, `sameSite: Strict`; no browser request goes to the provider stub or the API stub origin; no browser request carries `authorization`; the API stub received `Bearer <JWT the provider stub issued>` on every staff call. Unit: `platform/auth/src/staff-session/layer.test.ts` (bearer added server side, browser `authorization` and `cookie` never forwarded) |
| AC-12 (`operations-web`) | browser "AC-12": a `POST` to `/session/sign-out` and to the forwarder with a foreign `Origin` is 403 and nothing reaches the stubs (request counts); sign-out removes the cookie and revokes at the provider; `AUTH_SESSION_TOO_OLD` removes the cookie and the server session (the next `GET /session` is signed out). Unit: `origin.test.ts`, `cookie.test.ts`, `store.test.ts`, `layer.test.ts` |
| Check | Section 2 |
| AC-14 | Not verified (Part 3) |
| FIX-SEC-004 AC-15 kept | `layer.test.ts` capture test; browser "AC-15" kept (URLs, storage, `document.cookie`, console) |

## 6. Open decisions, gaps and placeholders

- OD-W8-13 (owner actions): the placeholder stands (no hostname bound; local only; R-1 stands).
- OD-W8-28: adopted A; Part 2 builds the extraction.
- **G-SEC-005-1 (engineering gap, new).** The vendor's backend answers (field names, the login-only
  send's answer for an unknown address, the error types of a project without TOTP, whether
  `sessions.authenticate` without a duration leaves `expires_at` alone) are from the vendor's public
  reference, not a live project. A wrong guess fails closed. Checked in the AC-14 live proof (Part 3).
- **G-SEC-005-2 (engineering gap, new).** The session store is one process's memory. A second replica
  of `operations-web` would split sessions; the move to Redis (existing namespace scheme, a TTL no
  longer than 8 hours, the provider authoritative) is recorded here for whichever change adds a replica.

## 7. Owner actions (named, not performed; at the lead's cue, with OD-W8-13)

For `operations-web` in each environment, when the hostname is bound (Part 3): seal
`STYTCH_PROJECT_ID` and `STYTCH_SECRET` (the same project as that environment's `fixora-api`); set
`STYTCH_ENV`, `STAFF_APP_ORIGIN` (the bound origin), `PUBLIC_API_BASE_URL` (the environment's API
origin) and `PUBLIC_AUTH_PROVIDER=stytch`. No browser token is needed and none is set. The provider's
authorised domains need no entry for the staff origin (the browser no longer talks to the provider),
and `API_CORS_ALLOWED_ORIGINS` needs no staff origin (the browser no longer calls the API). Those two
statements replace the corresponding parts of OD-W8-13's question; the lead confirms them with the
owner before the cue. Never set `STAFF_PROVIDER_API_ORIGIN` on any deployed service, Development
included; the process refuses to start if it is set there (review MINOR-1).

**Owner input for Part 3 (review MINOR-4, G-SEC-005-3).** Both manifests set `sleepApplication: true`
on `operations-web` and redeploy it on every merge that touches `platform/` or `packages/`. With the
in-memory store every staff member is signed out after each idle sleep and after most merges. Options
for the owner before the live proof: turn sleep off for `operations-web` and `management-web` (a spend
decision), or move the store to Redis (G-SEC-005-2). No manifest change is made in Part 1.

## 8. Out of scope

ADR-0014's rules and values; hostnames and Access policy values (OD-W8-13); a new deployable; the
homeowner app's transport (OD-W2-10); a step-up screen; Parts 2 and 3.

## 9. Implementation record (Part 1)

### 9.1 Built

- `@fixora/platform-auth/staff-session` (`platform/auth/src/staff-session/`): `port.ts`
  (`ServerSignInProvider`), `cookie.ts`, `origin.ts`, `store.ts`, `layer.ts` (`createStaffSessionLayer`
  with `session()` and `forward()`).
- `createStytchServerSignInProvider` (`platform/auth-stytch/src/sign-in.ts`).
- `@fixora/auth-client/server-session` (`packages/auth-client/src/adapters/server-session.ts`).
- `@fixora/api-client`: the additive `credentials` option (default `omit`).
- `apps/operations`: route handlers `src/app/session/[[...action]]/route.ts` and
  `src/app/api/v1/[...path]/route.ts`; server modules `src/lib/server/` (composition, configuration
  section, forwarded operations); `server-settings.ts` loads and checks the server half; settings, the
  browser composition, the proxy's CSP and the app context switched to the same-origin transport;
  `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` is no longer read; `.env.example` documents the new keys in
  comments. No manifest change.
- Browser suite: the provider and API stubs moved into HTTP servers in the Playwright worker
  (`e2e/fixtures.ts`), ports from `OPERATIONS_E2E_PORT_BASE`; new `e2e/specs/session-transport.spec.ts`.
- `ARCH_VENDOR_SDK_SINGLE_MODULE` admits the two operations server modules that name the vendor
  (`lib/server-settings.ts`, `lib/server/staff-session.ts`); no browser module imports either.
- Lockfile: the two new workspace links of `apps/operations` were written into `pnpm-lock.yaml` by hand
  (`pnpm install --offline` cannot re-resolve under the pinned runtime without the registry); the
  frozen offline install accepts the file.
- No migration, no contract change, no event, no new deployable.

### 9.2 Findings while building

- F-1: the API rate-limits by the verified identity, not the client address, so routing every staff
  call through the application server changes no limit.
- F-2: the review notice in the operations screens (`components/review/not-for-real-data.tsx`) still says
  the session transport is not decided; it is presentation copy and rule R-1 still applies, so it is
  left for FIX-SEC-005 Part 3 to reword when R-1 is lifted.

### 9.3 Break by hand (each after a commit, restored with `git checkout`)

| Break | Caught by |
| --- | --- |
| B1 cookie without `HttpOnly` | unit 25 failed; browser "AC-11" failed |
| B2 a missing `Origin` accepted | unit 2 failed; browser "AC-12: a state-changing call ..." failed |
| B3 the browser's `authorization` forwarded | unit 1 failed |
| B4 the age refusal keeps the session | unit 1 failed; browser "the server itself ends the session ..." failed |
| B5 every `/api/v1` path forwarded | unit 1 failed |
| B6 the renewal passes a session duration | adapter test 1 failed |
| B7 no new key at sign-in | unit 17 failed |
| B9 login-or-create instead of the login-only send | adapter test 4 failed |
| B10 the provider host override allowed on staging | composition test 1 failed |
| B11 the API origin sent to the browser | settings test 2 failed |
| B12 sign-out leaves the store entry | unit 3 failed |
| B13 the forwarded list drifts from the calls | source scan 1 failed |

The first browser age test (sign-in, then the app's own sign-out) did not fail under B4, because the
app signs out on the refusal anyway; the server-side test was added so the server's own removal is
proven.

### 9.4 Not done

AC-11 and AC-12 for `management-web` (Part 2); AC-14 and the edge binding (Part 3); live not verified.
Rule R-1 stands.

### 9.5 Checks on the lane (2026-11-28)

Full battery once (`build`, `lint`, `format:check`, `typecheck`, `bundles:check`, `events:validate`,
`db:validate`, the planning check and the operations browser project, 60 of 60): all passed. Failed in
that run and fixed or rerun: `test:architecture` (the vendor rule, fixed), `contracts:validate` and
`test:contract` (generated client files reformatted by an earlier formatter run, restored), `test`
(two load timeouts in Fulfillment and Trust & Risk unit tests, which pass on rerun); all four pass on
the rerun. Integration: every package passed except `@fixora/api` and
`@fixora/domain-service-execution`, both with 60-second timeouts under shared load; the `@fixora/api`
rerun passed `vs-004` but timed out in `service-matrix` instead (6 of 826, one timeout and its
cascade). No package this change touches has an integration suite; CI on the exact head is the gate.

## 10. Review fix round (security review of PR #493, 2026-11-28)

The review found no blocker or major and five minors; the lead accepted the hand-edited lockfile and the
two-module vendor-rule allow-list.

- **MINOR-1.** `STAFF_PROVIDER_API_ORIGIN` is refused on any deployed service: it is accepted only with
  `APP_ENV=development` and no non-empty `RAILWAY_*` variable (`runsOnHostingPlatform`,
  `apps/operations/src/lib/server/staff-session-config.ts`; precedent: every manifest start command
  already reads `RAILWAY_GIT_COMMIT_SHA`). The adapter's loopback-only rule is unchanged. M10, the key's
  description, `.env.example`, the README and section 7 are corrected. Tests: development local
  (accepted), development deployed by two different markers, staging local and staging deployed
  (refused), an empty marker, the deployed service without the key (starts), a non-loopback origin.
- **MINOR-2.** New tests: the maps are indexed by the SHA-256 of the cookie value (a test seam passes
  the backing maps in); a JSON body with another content type is refused 400
  `API_UNSUPPORTED_MEDIA_TYPE` and nothing is called; the pending cookie is the literal 600 seconds and
  the entry ends at exactly 600 seconds; the forwarder's `redirect: 'manual'`; `redirect: 'error'` on
  every one of the seven provider calls that carry the project secret.
- **MINOR-3.** Separate bounds (D4, amended): 10 000 sessions, 1 000 pending sign-ins; when the pending
  bound is full the oldest pending sign-in is evicted. Tests at store and layer level: with the bound
  full a waiting sign-in confirms, the oldest is the one evicted (its code step answers `expired`),
  sessions are untouched by any number of sends.
- **MINOR-4.** Owner input recorded in section 7 and as G-SEC-005-3 in the Wave 8 register: the staff
  web services sleep when idle and redeploy on most merges, so the memory store signs staff out each
  time. No manifest change.
- **MINOR-5.** `apps/operations/src/proxy.test.ts` runs the proxy: `connect-src` is exactly `'self'` with
  no API, provider or vendor origin, `frame-src 'none'`, and the request goes on to the route handlers
  with its `Origin` and `Sec-Fetch-Site` untouched and no CORS answer.
- **Notes.** The renewal is registered before the provider is called (the call runs in a `.then` after
  the map entry exists) and the map is keyed by the store digest; a provider whose `refresh` throws at
  once leaves nothing behind (test). The forwarder reads at most 1 MiB of an API answer (an
  implementation bound, not a policy) and answers 503 `API_NOT_READY` beyond it (test). D6 now names
  the code the route returns. The authenticator step no longer sends `session_duration_minutes`, so a
  factor cannot extend the session.

**AC-14 live-proof checklist, additions (Part 3, G-SEC-005-1):** the provider's per-user lockout applies
to the server-side email-code and authenticator checks; a session check without a duration does not
extend the provider session (`expires_at` unchanged); an authenticator check without a duration
attaches the factor to the session and does not extend it.

### 10.1 Break by hand, this round (after `af7d49bd`, each restored with `git checkout`)

| Break | Caught by |
| --- | --- |
| R1 the store indexed by the raw cookie value | store test 1 failed |
| R2 the JSON content-type check always true | layer test 1 failed |
| R3 the pending bound changed to 15 minutes | layer tests 2 failed (the literal 600 seconds) |
| R4 the forwarder follows redirects | layer test 1 failed |
| R5 the provider calls follow redirects | adapter test 1 failed |
| R6 the provider host override allowed on a deployed Development service | composition test 1 failed |
| R7 pending sends share the session bound | store test 1 failed |
| R8 the newest pending sign-in evicted instead of the oldest | 2 failed |
| R9 a settled renewal is never removed from the map | 2 failed (the synchronous-throw test) |
| R10 the API answer read without a bound | layer test 1 failed |

### 10.2 Checks, this round

Filtered to `@fixora/platform-auth`, `@fixora/platform-auth-stytch`, `@fixora/auth-client`,
`@fixora/api-client` and `@fixora/operations-web` (`--concurrency=2`): `build` 10/10, `typecheck`
14/14, `lint` 14/14, `test` 13 tasks with one `platform-auth` failure in the untouched
`credential.test.ts` under load, which passed on rerun (220/220); `test:architecture` passed;
`prettier --check` on every changed file passed. The operations browser project passed 60/60 (a first
run spanned a five-hour machine sleep and lost 16 tests to it; the rerun is the evidence). No touched
package has an integration suite, so none was run.

## 11. Re-review fix round (independent re-review, 2026-11-28)

No blocker or major.

- **F1 (minor).** Pending eviction takes the oldest entry without a provider attempt first and a real
  pending sign-in only when none remains (`platform/auth/src/staff-session/store.ts`). D4 is corrected:
  sends to known addresses in bulk can still evict real pending sign-ins. The missing rate limit on
  `/session/email-code` is registered as G-SEC-005-4 (edge or application; no value is set here).
- **F2 (note).** `runsOnHostingPlatform` is described honestly: it covers the hosting platform's
  services and fails open on any other host; the adapter's loopback-only rule is the backstop. No key is
  added: the browser suite has no positive local opt-in other than `STAFF_PROVIDER_API_ORIGIN` itself.
- **F3 (note).** A renewal no longer overwrites an entry that changed while the provider answered (the
  authenticator step stored a session holding the factor): it answers with the current entry.
- **F4 (note).** Kept retryable. The operations client re-sends a command with the same
  `Idempotency-Key`: the key of a submission comes from the draft store and is reused on a retry of
  the same body, the runner retrying a timeout, a network failure, a 429 and a 503 with it
  (`apps/operations/src/lib/review/review-api.ts`, lines 20 to 26; browser test "a command that meets a
  503, a 429 or a deadline keeps the text and reuses its key", `e2e/specs/review.spec.ts`). A retried
  write after an oversized or redirecting answer is therefore deduplicated by the API.

### 11.1 Break by hand (after the round's commit, each restored with `git checkout`)

| Break | Caught by |
| --- | --- |
| F1 the oldest pending entry evicted whatever its attempt | 2 failed (store and layer) |
| F1b real pending sign-ins evicted before unknown-address ones | 2 failed |
| F3 a renewal overwrites an entry that changed meanwhile | 1 failed |

### 11.2 Checks

Filtered to the five touched packages (`--concurrency=2`): `build` 10/10, `typecheck` 14/14, `lint`
14/14, `test` 14/14; `test:architecture` passed; `prettier --check` on the changed files passed; the
operations browser project 60/60.

## 12. Part 2 plan: `management-web` on the same layer (2026-11-29)

**Branch:** `req/FIX-SEC-005-part-2` from `origin/main` `ddcca4ee` (Part 1 merged as #493, FIX-MGMT-001
as #491). **Rule R-1 stands.** Part 3 (the edge binding, AC-14) is not started.

### 12.1 Facts verified in code

- `apps/management` (FIX-MGMT-001) is a copy of the Operations shell as it stood before Part 1: the
  browser SDK adapter (`src/lib/sign-in-provider.ts`), a browser API base (`PUBLIC_API_BASE_URL` sent
  to the browser), the public token (`PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`), `connect-src` with the API
  and provider origins (`src/proxy.ts`), and a browser suite that stubs both in the browser with
  `route()` (`e2e/fixtures.ts`, a copy of the old Operations fixtures but for the entry permission and
  the admission read).
- It calls three operations (`src/lib`): `getCurrentUserContext`, `listPolicies` (admission read 2,
  FIX-MGMT-001 D4) and `confirmRecentSignIn` (the recent sign-in helper, D10).
- The server half of Part 1 is already shared (`@fixora/platform-auth/staff-session`,
  `@fixora/platform-auth-stytch`, `@fixora/auth-client/server-session`, the API client's `credentials`
  option). What Operations still holds itself is its server composition: the `staff_session`
  configuration section and the hosting-platform check (`src/lib/server/staff-session-config.ts`),
  the provider and layer composition with the process-wide holder (`src/lib/server/staff-session.ts`)
  and the server half of `src/lib/server-settings.ts`. Management would need the same; copying it is
  what OD-W8-28 A forbids.

### 12.2 Split of Part 2

Part 2 has two halves, each its own pull request in this order:

| Half | Holds | Criteria |
| --- | --- | --- |
| **2a (this branch)** | The server composition extracted into one shared module, `@fixora/platform-auth-stytch/staff-app`, used by both apps (Operations refactored onto it, its own copies removed); `management-web` composed on it: two route files, its forwarded-operation list, cookie `__Host-fixora-mgmt`, settings, browser composition, CSP and app context switched as Part 1 did for Operations; the browser stubs of both apps moved into one shared server-side stub module so no stub is copied; a management transport spec. | AC-11 and AC-12 for `management-web`; every Part 1 rule proven for both apps |
| 2b | OD-W8-28 A's client half: the gate, settings, draft store and the rest of the copied shell (`gate`, `drafts`, `person-guard`, `session-limit`, `notices`, `reporting`, `security-headers`, `load-access`, `use-access`, `app-context`, `state-view`, `sign-in-form`, `second-factor`, `access-gate`, `sign-out-button`) extracted into one shared client package used by both apps; a refactor with no behaviour change, both apps' suites unchanged in what they assert. | OD-W8-28 A complete; no criterion of its own |

Why the split: 2b rewrites about 25 modules and their tests in both apps. Folding it into the security
transport change would make neither reviewable at tier HIGH; it changes no security property. 2a copies
no server or transport code: management gains only route files that hand the request to the shared
layer, a list of its operations and a cookie name. The few client lines 2a changes in management
(settings, browser composition, CSP inputs, app context) edit the modules FIX-MGMT-001 already copied,
which 2b then folds into the shared package.

### 12.3 Decisions (2a)

- **P2-D1. The shared server composition** is a new entry `@fixora/platform-auth-stytch/staff-app`:
  the `staff_session` section (`STAFF_APP_ORIGIN`, `STAFF_PROVIDER_API_ORIGIN`), `runsOnHostingPlatform`,
  `staffAppServerSettings(...)` (the Stytch keys checked together; the override accepted only with
  `APP_ENV=development` and no `RAILWAY_*` variable, then the adapter's loopback-only rule), and
  `staffAppLayer(...)` with one process-wide holder per application name. It lives in the adapter
  package because it composes the vendor's adapter; the vendor-neutral layer stays in
  `@fixora/platform-auth`. Rejected: a new workspace package (more surface for one module); keeping a
  copy per app (OD-W8-28 A).
- **P2-D2. Management's forwarded operations:** `getCurrentUserContext`, `listPolicies`,
  `confirmRecentSignIn`, held equal to the calls by its source scan as Operations' are.
- **P2-D3. Cookie** `__Host-fixora-mgmt`; its own allowed origin `STAFF_APP_ORIGIN` of
  `management-web`; no cookie or session is shared between the two hosts (section 2).
- **P2-D4. FIX-MGMT-001's tests are kept in what they assert.** The browser specs move from browser
  `route()` stubs to the shared server-side stubs, as Operations' did in Part 1; the storage spec
  (FIX-MGMT-001 AC-3) loses its named exception for the vendor SDK's own entries, because the SDK is no
  longer loaded, and so becomes stricter. Settings and composition tests change from "a token is
  required" to "the application origin is required" (D12 of Part 1).
- **P2-D5. The shared browser stub module** is a new entry of `@fixora/test-utils`
  (`./staff-session-stubs`): the provider's backend API and the API as two loopback HTTP servers in the
  test worker, the state object of Part 1, and per-app options (the entry permission, the admission
  read path and its empty answer). Both apps' `e2e/fixtures.ts` become thin wrappers.

### 12.4 Acceptance criteria to tests (2a)

| Criterion | Evidence |
| --- | --- |
| AC-11 (`management-web`) | `apps/management/e2e/specs/session-transport.spec.ts` "AC-11" (one `__Host-fixora-mgmt` cookie, `HttpOnly`, `Secure`, `SameSite=Strict`; `document.cookie` empty; no storage entry; the browser calls only its own origin; no browser `authorization`; the API received only JWTs the provider stub issued) |
| AC-12 (`management-web`) | the same spec: foreign, missing and cross-site `Origin` refused with nothing reaching the stubs; an operation the app does not call refused; sign-out revokes and removes the cookie; the age refusal ends the server-held session (replayed cookie signed out) |
| Part 1 rules for both apps | shared-module tests in `platform/auth-stytch/src/staff-app.test.ts` (override refused on a deployed service of any environment, keys required together, one holder per app) and each app's composition test (its cookie, its origin, its operations); the layer's own tests (pending eviction order, renewal guard, 1 MiB cap, redirect handling) run against the one implementation both apps compose; each app's source scan (no vendor SDK, the forwarded list equal to the calls) and proxy test (`connect-src 'self'`) |

### 12.5 Owner actions added by 2a (names only)

For `management-web`, as for `operations-web` in section 7: seal `STYTCH_PROJECT_ID` and
`STYTCH_SECRET`; set `STYTCH_ENV`, `STAFF_APP_ORIGIN`, `PUBLIC_API_BASE_URL`,
`PUBLIC_AUTH_PROVIDER=stytch`; never `STAFF_PROVIDER_API_ORIGIN`. `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` is
no longer read by either staff app. At Part 3, with OD-W8-13.

### 12.6 Implementation record (2a)

**Built.**
- `@fixora/platform-auth-stytch/staff-app` (`platform/auth-stytch/src/staff-app.ts`, with tests): the
  `staff_session` section, `runsOnHostingPlatform`, `assertProviderOverrideAllowed`,
  `staffAppServerSettings`, `createStaffAppLayer`, `heldStaffAppLayer` (one holder per application
  name), `withStaffAppLayer`. `apps/operations` moved onto it; its `src/lib/server/staff-session-config.ts`
  is removed and its `server-settings.ts` and `server/staff-session.ts` now only pass its own values.
- `apps/management`: `src/app/session/[[...action]]/route.ts`, `src/app/api/v1/[...path]/route.ts`,
  `src/lib/server/{staff-session,forwarded-operations}.ts`, `server-settings.ts`; settings, the browser
  composition (the server-session adapter), the proxy (`connect-src 'self'`, no provider origins), the
  app context (`credentials: 'same-origin'`) and the public section (no token) switched as Part 1 did
  for Operations; `.env.example` and the README updated. Unit tests: composition (override matrix,
  keys, cookie, origin, operations), settings, browser composition, proxy (CSP and Origin pass-through),
  health (the provider without its keys is 503), source scan (no vendor SDK, the forwarded list equal
  to the calls, the server modules reached only from the route handlers).
- `@fixora/test-utils/staff-session-stubs`: the shared browser-suite stubs; both apps' `e2e/fixtures.ts`
  are thin wrappers (their entry permission and admission read). Management's browser suite moved onto
  them; `e2e/specs/session-transport.spec.ts` added; the storage spec is stricter (P2-D4).
- `ARCH_VENDOR_SDK_SINGLE_MODULE` admits management's two server modules, as Part 1 did for Operations.
- Lockfile: management's two workspace links, written by hand as in Part 1. Because `pnpm install` is
  not allowed in this round, the two links in `apps/management/node_modules/@fixora` were made by hand
  (the same relative symlinks pnpm makes; untracked). Note for the lead: one `pnpm exec next typegen`
  run printed pnpm's own dependency check ("Verifying lockfile ... supply-chain policies", "Done") before
  running; it changed no tracked file and wrote nothing to the package metadata cache, but whether it
  reached the registry cannot be shown from here.
- No migration, no contract change, no event, no manifest change.

**Not built.** Part 2b (the client shell extraction, section 12.2). Part 3.

### 12.7 Break by hand (2a; after `d700d6d8`, each restored with `git checkout`)

| Break | Caught by |
| --- | --- |
| Q1 the override allowed on a deployed Development service (shared rule) | shared test 1 failed; operations composition 1 failed; management composition 1 failed |
| Q2 one process holder shared by both apps | shared test 1 failed |
| Q3 management's forwarded list drifts from its calls | management source scan 1 failed |
| Q4 management's CSP names the API origin | management proxy test 1 failed |
| Q5 management's browser receives the API origin | management settings 2 failed |
| Q6 management loads the vendor browser SDK | management source scan 1 failed |
| Q7 the 1 MiB cap removed (shared layer) | layer test 1 failed |
| M1 the cookie without `HttpOnly` (browser, management) | "AC-11" failed |
| M2 a missing `Origin` accepted (browser, management) | "AC-12: a state-changing call ..." failed |
| M3 the age refusal keeps the session (browser, management) | "the server itself ends the session ..." failed |

The pending-bound eviction order, the renewal race guard and the redirect handling are in the one
layer both apps compose; their Part 1 breaks (sections 10.1, 11.1) apply unchanged, and their tests pass
in this round's `test` run.

### 12.8 Checks (2a)

Filtered to `@fixora/platform-auth`, `@fixora/platform-auth-stytch`, `@fixora/auth-client`,
`@fixora/api-client`, `@fixora/test-utils`, `@fixora/operations-web`, `@fixora/management-web`
(`--concurrency=2`): `typecheck` 16/16, `lint` 16/16, `test` 16/16 (operations 316, management 249
unit tests among them); `test:architecture` passed; workspace validation passed; the Railway manifest
tests 286 passed, 0 failed; the secret scan passed; `prettier --check` passed on every changed file.
Browser: operations 60/60, management 28/28 (21 FIX-MGMT-001 tests kept, 7 new), each on its own ports.

## 13. Part 2b plan: the shared staff shell (OD-W8-28 A), 2026-11-29

**Branch:** `req/FIX-SEC-005-part-2b`, stacked on `req/FIX-SEC-005-part-2` at `391a3f50` (2a merges
first). A refactor: no behaviour change in either app. Rule R-1 stands.

### 13.1 Facts verified in code

Comparing `apps/operations/src` with `apps/management/src` module by module:

- **Identical:** `lib/gate.ts`, `lib/person-guard.ts`, `lib/session-limit.ts`,
  `components/sign-out-button.tsx`.
- **Comments only:** `lib/drafts.ts`, `lib/reporting.ts`.
- **One app's value:** `lib/notices.ts` (management adds `recent_sign_in_required`),
  `lib/security-headers.ts` (operations adds the evidence origin to `img-src` and `media-src`),
  `lib/load-access.ts` (the second admission read: `listHumanReviewQueue` or `listPolicies`),
  `components/second-factor.tsx` (the route reported: `/ops` or `/manage`),
  `components/sign-in-form.tsx` (the element id prefix: `ops` or `mgmt`),
  `components/state-view.tsx` (four sentences of copy), `components/access-gate.tsx` (the brand).
- **Mostly shared, with an app part:** `lib/access.ts` (the entry permission and the navigation
  list; management adds `RECENT_SIGN_IN_CODE`), `lib/app-context.tsx` (management dismisses the recent
  sign-in notice on a sign-in or sign-out), `lib/use-access.ts` (management factors the after-answer
  step into `afterAccessAnswer`; the same behaviour).
- **App-specific, staying in each app:** `lib/settings.ts`, `lib/public-config.ts`,
  `lib/server-settings.ts`, `lib/sign-in-provider.ts` (they name the identity provider and are the
  modules `ARCH_VENDOR_SDK_SINGLE_MODULE` allows), `lib/shell-context.tsx`,
  `components/shell-frame.tsx`, `components/session-notice.tsx` (management's online-only and
  recent-sign-in behaviour differ in substance), `lib/recent-sign-in.ts` (management only), the review
  screens (operations only) and all pages and route handlers.

### 13.2 Where the shared code lives, and why that satisfies the architecture rules

A new workspace package **`packages/staff-shell` (`@fixora/staff-shell`)**, a browser library:

- It extends `@fixora/tsconfig/library.json` (not the Node preset), with the DOM library and the React
  JSX runtime, so the architecture suite treats it as browser-safe; it imports no server package
  (`@fixora/platform-*`, `@fixora/platform-config` server entry, Node built-ins) and no Node global,
  so `ARCH_BROWSER_SERVER_IMPORT` and `ARCH_BROWSER_ENV_READ` hold when the apps' browser graphs walk
  into it.
- It names no vendor and imports no vendor SDK: it depends on `@fixora/auth-client` (the port and the
  session controller only) and `@fixora/api-client`. Each app injects its sign-in provider from its
  own `lib/sign-in-provider.ts`, which stays the one composition module that names the vendor, so
  `ARCH_VENDOR_SDK_SINGLE_MODULE` is unchanged.
- It is a client library, not a deployable, and holds no configuration: each app passes a profile
  (its name, brand, home path, element id prefix, entry permission, navigation, second admission
  read, the four sentences of its access copy) and its own settings.
- Rejected: `@fixora/ui` (design components owned by the client requirements, not session logic);
  keeping the copies (OD-W8-28 A).

### 13.3 What moves, and how

The modules of the first two groups of 13.1 and the shared parts of the third move into
`@fixora/staff-shell` with their tests. Where both apps held a test of the same module, the package
keeps one, run for both profiles (`describe.each` over the operations and management profiles), so
nothing is copied and both apps' behaviour is still asserted. App-specific values come from the
profile. The apps import the shared modules and keep thin modules where they hold an app part (the
navigation list, the entry permission constant the seed contract test reads, the management notice
dismissal). The source scans that covered the moved code are applied to the package's source as well.

### 13.4 Proof of no behaviour change

- Both apps' remaining unit tests and both browser suites pass with changes to import paths only; any
  other test change is listed in the record with its reason.
- The moved tests pass in the package for both profiles.
- The package, lockfile importer entry and the apps' dependencies are added; with `pnpm install` not
  allowed in this round, the workspace links are made by hand as in 2a and the lead's frozen install
  confirms them.

### 13.5 Implementation record (2b)

**Built.** `packages/staff-shell` (`@fixora/staff-shell`): `access.ts` (the access rules, taking the
entry permission and the navigation list as arguments), `gate.ts`, `drafts.ts`, `notices.ts` (the union
of both apps' notice names), `reporting.ts`, `person-guard.ts`, `session-limit.ts`,
`security-headers.ts` (the evidence origin optional), `profile.ts` (`StaffShellProfile`),
`services.tsx` (`buildStaffServices`, `StaffServicesProvider`, `useServices`, `useSessionState`,
`useNotice`, `AppContext`), `use-access.ts`, `access-gate.tsx`, `state-view.tsx` (the profile's
sentences over the shared copy), `sign-in-form.tsx` (the profile's id prefix), `second-factor.tsx`
(the profile's home path), `sign-out-button.tsx`; `test-support.tsx` (tests only, not built or
exported); a README. In each app: `lib/app-context.tsx` is the profile and the app's `build` and
`AppProviders` over the shared services (management keeps its recent sign-in notice dismissal);
`lib/access.ts` binds the shared rules to the app's entry permission and keeps its navigation; every
other moved module is imported from the package. Stays in each app: settings, public and server
configuration, the sign-in provider composition, `load-access.ts`, `shell-context.tsx`,
`shell-frame.tsx`, `session-notice.tsx`, management's `recent-sign-in.ts`, operations' review screens,
pages and route handlers. The lockfile has the package's importer entry and the apps' links to it,
written by hand; the package's and the apps' `node_modules` links were made by hand (no install).

**Moved tests** (with the code; one copy where both apps held one): `gate`, `drafts`, `person-guard`,
`reporting`, `session-limit`, `security-headers`, `state-view` (the operations copies; the management
copies were the same assertions over other sample data and are removed) and `use-access` (management's;
operations had none). New package tests: `shell.test.tsx` (the entry permission argument, the brand
and shell of the profile, the profile copy over the shared copy, the cookie mode and the sign-out
cleanup of the shared services) and `source-scan.test.ts` (the apps' scan rules over the package, and
its boundary: no vendor, no server package, no `process.env`, no Node import).

**App tests changed, other than import paths:**

| Test | Change | Why |
| --- | --- | --- |
| `apps/{operations,management}/src/lib/test-services.tsx` (test support) | adds `profile: PROFILE` to the services it builds | the shared services carry the app's profile |
| both apps' `source-scan.test.ts`, "names every operation it calls as a single-quoted literal" | expected `[]` instead of the session-limit wrapper | the wrapper moved to the package, whose scan holds it |
| `apps/management/src/lib/source-scan.test.ts`, "reports no id, code or typed text" | no longer requires at least one report in the app | the shell's reports moved to the package, whose scan requires them |

Every other test of both apps passes with import-path changes only; both browser suites pass with no
change at all (operations 60/60, management 28/28).

### 13.6 Break by hand (2b; after `099fd04a`, each restored with `git checkout`, the package rebuilt)

| Break (in the shared shell) | Package | Operations | Management |
| --- | --- | --- | --- |
| X1 the entry permission ignored | 1 failed | 3 failed | 3 failed |
| X2 the brand fixed instead of the profile's | 1 failed | passed | passed |
| X3 the app's copy not applied | 1 failed | 1 failed | 1 failed |
| X4 the admission reads not the app's (inside the hook's effect) | passed | passed | passed (unit); management browser suite 13 of 20 shell and second-factor tests failed |
| X5 drafts kept at sign-out | 1 failed | 1 failed | 1 failed |
| X6 the cookie mode of the API client dropped | 1 failed | passed | passed |
| X7 browser storage used | 1 failed (scan) | passed | passed |

X4 sits in a React effect, which the static-render unit tests do not run; the browser suites are its
test, as before the move.

### 13.7 Checks (2b)

Filtered to `@fixora/staff-shell`, `@fixora/operations-web`, `@fixora/management-web` and their
dependencies (`--concurrency=2`): `typecheck` 13/13, `lint` 13/13, `test` 13/13 (staff-shell 74,
operations 266, management 191 unit tests); `test:architecture` 260 passed; workspace validation
(58 packages) and the secret scan passed; `prettier --check` passed on every changed file. Browser:
operations 60/60 (ports 5600 to 5603) and management 28/28 (ports 5604 to 5606), both unchanged.

### 13.8 Review fix round (2b, draft PR #513)

- Management's proxy test asserts FIX-MGMT-001 D11 again: the CSP has exactly `img-src 'self' data:;`
  and `media-src 'self';` (the deleted management header test held it). Break: an evidence origin
  passed in management's proxy, 1 failed.
- The package's report scan forbids the union of both apps' old patterns (operations' `review_id`,
  `reviewId`, `caseId`, `case_id`, `entry.`, `notes`, `guidance`, `read_url`, `assets` added). Break: a
  shared report carrying a review id, 1 failed.
- `@fixora/staff-shell/security-headers` is its own entry (no `'use client'`, no import), and both
  proxies import it, so no React client module is in a proxy's import graph. Both apps build; both
  proxy tests pass.
- The access hook's epoch rule is the pure `nextStored(stored, epoch, answer)` (a two-line mechanical
  extraction, no behaviour change), with three unit tests. Break: a grant carried over to a new person
  epoch, 1 failed.
- Results: staff-shell 77, operations 266, management 192 unit tests; operations browser 60/60,
  management browser 28/28.

## 14. Part 3a plan: the edge check at the origin (2026-12-02)

**State:** written before build on `main` at `59c1a8a` or later, after the owner decided OD-W8-13 at option A on 2026-12-02 (hosts for both staff applications on Development and Staging, behind Cloudflare Access with a policy naming the staff by email). Review tier HIGH with a security read. Recommended options adopted under the owner's standing rule; no founder, legal or commercial value is set.

**Part 3 is delivered in three steps**, because the owner's values arrive in between and ADR-0015 decision 3 forbids a bound host before the check exists:

| Step | Holds | Waits on |
| --- | --- | --- |
| **3a (this plan)** | The Access assertion check in both applications' request hook, refusing a request without a valid assertion; the configuration keys; a deployed service without them closed | nothing |
| 3b | The edge baseline (`accessMechanism: "cloudflare-access"`, `originLock: "cloudflare-access-jwt"`) for both roles; the hosts in `deploy/cloudflare/development.json` and `staging.json`; the manifest keys of both services (sealed names and plain values); the recorded bypass check; the AC-14 live proof | the owner's team domain, audience tags and section 7 actions |
| 3c | The session store out of process memory (G-SEC-005-2, G-SEC-005-3) | the owner's choice between that and turning sleep off (a spend) |

The requirement stays IN PROGRESS through 3a; rule R-1 stands until 3b's live proof.

**Checked on `main` before building.**

- Both request hooks (`apps/operations/src/proxy.ts`, `apps/management/src/proxy.ts`) are Next 16 `proxy` functions on the Node runtime; their matcher excluded `/health` and the static assets. The session routes and the forwarder pass the hook.
- No JWT library is in the workspace. Node's Web Crypto verifies RS256 against a JWK.
- Cloudflare Access puts its assertion in `Cf-Access-Jwt-Assertion`, publishes the team's signing keys at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, issues as `https://<team>.cloudflareaccess.com` and puts the application's audience tag in `aud` (Cloudflare's published documentation, as read for ADR-0015; unverified against the owner's team until 3b).
- Both staff services exist on Railway in Development and Staging with no host bound (`deploy/cloudflare/*.json`: `null`); the hosting platform gives each a public address of its own, which is the bypass path ADR-0015 decision 2 closes.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P3-D1 | Where the check lives | A vendor-neutral port `EdgeAccessVerifier` and the Cloudflare Access adapter in a new entry `@fixora/platform-security/edge-access` (beside the Turnstile adapter: an edge control with a vendor adapter on an injected `fetch`), composed for both applications by `staffAppEdgeAccess` in the shared `@fixora/platform-auth-stytch/staff-app`. No SDK and no JWT library: about sixty lines of Web Crypto | A JWT dependency (a new supply-chain entry for one algorithm); a copy in each application |
| P3-D2 | Configuration | Two server-only keys, set together, neither a secret: `STAFF_EDGE_ACCESS_TEAM_DOMAIN` (must match `<one label>.cloudflareaccess.com`) and `STAFF_EDGE_ACCESS_AUDIENCE` (64 hexadecimal characters). With both: verify. With neither: **closed** (every request refused) on a deployed service (the `RAILWAY_*` marker of review MINOR-1) and in every environment but Development; **open** only on a local machine in Development (the browser suites, a developer). One without the other, or a malformed value: closed, naming keys and never values. So merging 3a closes both deployed staff services until 3b sets their keys, which is the fail-closed placeholder of OD-W8-13 made real | Open by default until the keys exist (the bypass stays open exactly while nobody is looking); refusing to start (a crash loop for a missing optional key, and `/health` must keep answering) |
| P3-D3 | What is checked | RS256 only (the header's `alg` is compared, never used to choose); a signature by a key the team's endpoint publishes under the header's `kid`; then, and only for a signed assertion, `iss` equal to the team, `aud` holding this application's tag, `exp` required and not passed, `nbf` and `iat` not in the future, each with 60 seconds of clock tolerance. An assertion over 8192 characters is not parsed. Nothing of the assertion is logged or returned | Trusting `alg`; reading claims before the signature; accepting a missing `exp` |
| P3-D4 | The signing keys | Read from the team's endpoint on first use (5 second limit, no redirect followed), again after an hour, and at most once a minute when an assertion names a key that is not held (once in five seconds while no key is held); one read at a time, waited for by every request that needs it. An answer with no usable key never replaces held keys, and keys that cannot be read again stay in use (the edge publishes the next key ahead of use). With no key ever read: 503. These five numbers are implementation bounds, not policy | A read per request; dropping held keys on a failed read (an outage of one endpoint would close both consoles to signed-in staff) |
| P3-D5 | Where in the request | First in the hook, before the nonce, the page headers and the `/` redirect (made by the hook, since a configured redirect is answered before it), on every path the matcher gives it. The matcher now excludes `/health` only: the static assets pass the check and carry no page header. `/health` stays open because the hosting platform's probe does not come through the edge; it answers a status word and nothing else | Leaving the static assets outside the check (ADR-0015 says every request; the bundle names the routes and operations of a staff console) |
| P3-D6 | The refusal | `403 Forbidden`, plain text, `no-store`, no reason; `503` only when no key could be read. One structured line to standard error per reason at most every ten seconds, with the service, the closed reason and a count | A reason in the body (an oracle for a forger); a line per refused request (a log flood on a public address) |
| P3-D7 | The Access identity and the staff session | Not compared. The assertion proves the request passed the edge's policy; who the person is and what they may do stays the application's sign-in, second factor and the API's authorisation (ADR-0015: "in front of, never instead of") | Requiring the Access email to equal the signed-in staff email (a second identity source to keep in step; gap G-SEC-005-5) |
| P3-D8 | A process-wide guard | One guard per application on `globalThis`, as the session layer, so every bundle shares the keys; a build that throws is not kept and the request is answered closed | |

**Acceptance criteria this step serves.** AC-14 is not met here (no host, no live proof). 3a delivers the part of the Primary Flow steps 5 and 6 and of ADR-0015 decisions 2 and 3 that needs no owner value: "implements the JWT verification" and, once a host exists, "the origin refuses a direct request that bypasses the edge".

| Rule | Proof |
| --- | --- |
| A request without a valid assertion is refused on a page, a session route, the forwarder and a static asset | both `proxy.test.ts` "a deployed service without its edge keys answers nobody ...", "with the keys set, a request without an assertion ... is refused before anything else"; `edge-access.test.ts` guard tests |
| Only a signature by a published key counts; RS256 only | `edge-access.test.ts` "refuses an assertion signed by a key the team does not publish ...", "accepts RS256 only ..." |
| Another team's or another application's assertion is refused | `edge-access.test.ts` "refuses another team's or another application's assertion" |
| The validity window | `edge-access.test.ts` "holds the assertion to its own window ..." |
| Keys: rotation, the once-a-minute bound, an outage | `edge-access.test.ts` "reads the keys again for a key id it does not hold ...", "with no key ever read ...", "an answer with no usable key ..." |
| Closed without keys except on a local machine in Development | `edge-access.test.ts` "is open only on a local machine in Development ..."; both `proxy.test.ts` "Staging is closed without the keys ...", "a misconfiguration ... answers closed" |
| Nothing of a request is logged | `edge-access.test.ts` "logs one line per reason every ten seconds ..."; both `proxy.test.ts` (the exact line) |

**Break by hand (each must fail its named test):** P3-B1 a missing assertion allowed; P3-B2 the signature not checked; P3-B3 `alg` not compared; P3-B4 the issuer not compared; P3-B5 the audience not compared; P3-B6 `exp` not compared; P3-B7 a deployed service without keys open; P3-B8 the hook's check removed from one application; P3-B9 the static assets back outside the matcher.

**Gaps registered.**

- **G-SEC-005-5 (new).** The Access identity is not tied to the staff session (P3-D7): a person on the Access policy who signs in to the application as another staff account is not noticed by this layer. The application's own factors still apply. Closing it: compare the assertion's verified email with the signed-in account at sign-in (a decision on which is the source).
- **G-SEC-005-6 (new).** A Cloudflare Access service token passes this check like a person's assertion if the owner's policy admits one. The policy is the owner's (ADR-0015 decision 4); 3b's walkthrough says to add none.
- **G-SEC-005-7 (new).** The check is closed on the hosting platform by its runtime marker and outside Development by `APP_ENV`; a process on another host with `APP_ENV=development` and no keys is taken for a local one and runs open (the same limit as re-review F2).
- **G-SEC-005-8 (new, from the review).** The framework answers a path with a trailing slash with its own `308` to the path without one before the request hook runs, so a direct request to the hosting address learns that a Next application answers there. No page, asset or data is served by it. Closing it: `skipTrailingSlashRedirect` with a proof that every page still resolves, or the origin lock at the network level.
- G-SEC-005-2 and G-SEC-005-3 are unchanged (step 3c).

### 14.1 Implementation record (Part 3a, 2026-12-02)

Built on `main` at `380881534`. Changed: `platform/security` (new entry `./edge-access`, 22 tests), `platform/auth-stytch` (`staffAppEdgeAccess`, dependency on `@fixora/platform-security`; the lockfile importer entry written by hand, since an install that resolves cannot run in the build container), both applications' `proxy.ts`, `proxy.test.ts`, `lib/server-settings.ts` (`edgeAccessRefusal`: the request hook reaches the composition through the settings loader, as the source scans require), `next.config.ts`, `.env.example`, `README.md`.

**Deviation from P3-D1.** The adapter is one file of about 470 lines with its comments, not "about sixty lines": the key cache, the configuration rule, the guard and the two logs are in it.

**Checks run.** Type check, lint and unit tests of the four packages (security 77, auth-stytch 77, management 493, operations 764), the architecture suite, workspace validation, the secret scan, the conflict marker check, the formatting check, and both browser suites on a local build (the check is off there: no key, Development, no hosting marker). Break by hand P3-B1 to P3-B9: each failed its named test and was restored.

**Independent review (HIGH, security read), 2026-12-02: approve with changes, no blocker.** It found no path where an exception, a malformed assertion or a bad configuration leads to "allowed". Fixed in this step:

| Finding | Fix | Proof |
| --- | --- | --- |
| R3-1 A cold start answered `503` to every request but the first: a request arriving during the first key read did not wait for it | Every request that needs a read waits for the one in flight; only the start of a new read is bounded | `edge-access.test.ts` "a cold start answers its first requests together ..." |
| R3-2 One failed first read closed the application for a minute | While no key is held the next read is tried after five seconds (`KEYS_EMPTY_RETRY_MS`); the minute stands for an unknown key id | "a failed first read is tried again after five seconds ..." |
| R3-3 The `/` redirect configured in `next.config.ts` was answered before the hook, so without the check | The hook makes the redirect, after the check; `next.config.ts` configures none | both `proxy.test.ts` "`/` is redirected to the first page by the hook itself ..." |
| R3-4 A misconfiguration answered `403` and wrote nothing | One error line at most every ten seconds, with the configuration error's message (keys, never values) | both `proxy.test.ts` "a misconfiguration ... says so once in the log ..." |
| R3-5 The key read relied on the default cache mode | `cache: 'no-store'` | by reading |
| R3-6 The key filter was unproven | | "holds only signing keys published as RSA for RS256, and no more than the bound" |

Left open, on purpose: the trailing-slash redirect (G-SEC-005-8); the refusal log writes a held count with the next refusal, not on a timer (said in its comment); no test passes a signed assertion through `proxy()` itself (the guard tests do; 3b's live proof is the end-to-end one); the key response body is not size-bounded (a fixed TLS host, five seconds).

**A test race found on the way.** `apps/operations/e2e/specs/second-factor.spec.ts` "m-4: a draft typed on the workbench survives ..." counted the "Enter the code" button and then clicked it; its own comment says the gate may re-ask on its own, which removes the button, and the click then waited out the whole test. With the hook now running on the static assets the timing moved and the full suite hit it every time (the two files alone, and `main`, passed). The click now gives up after two seconds when the button has left; every assertion of the test stands.

**What merging 3a does.** Both staff services on Development and Staging answer `403` to everything but `/health` until 3b sets the two keys, which is the intended state: they have no bound host and were reachable only at the hosting platform's own address.

## 15. Part 3b plan: the staff hosts, behind Access (2026-12-03)

**State:** written before build, on `main` at `daf61817c` or later. The owner supplied the Cloudflare Access values through the coordinator on 2026-12-03: team domain `solutions-db3.cloudflareaccess.com`; **one** Access application (named `fixora-operations`, policy `fixora-staff`, allow, three named staff emails) covering all four hostnames, so **one audience tag**, used on all four services in both environments. Neither value is a secret (both are in every assertion). Review tier HIGH (security read). Merging this step changes the repository only: nothing reaches Railway or Cloudflare until the owner runs `apply.mjs` (section 15.2), so the live proof is not part of this pull request.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P3b-D1 | Hostnames | The existing pattern: `fixora-operations` and `fixora-management` on Development, `fixora-staging-operations` and `fixora-staging-management` on Staging, all under `nawazcoded.me`, in `deploy/cloudflare/{development,staging}.json`. Production stays `null` (FIX-PROD-001..) | Any host on Production |
| P3b-D2 | One audience tag | The same `STAFF_EDGE_ACCESS_TEAM_DOMAIN` and `STAFF_EDGE_ACCESS_AUDIENCE` on all four services, as plain manifest variables (not secrets, and the secret scanner does not match them). The check already accepts it: it compares the assertion's `aud` with the one tag it is given | Four applications (the separation of G-SEC-005-9) |
| P3b-D3 | The edge baseline | `operations-web` and `management-web` take `accessMechanism` = `cloudflare-access` (OD-SEC-002-06) and `originLock` = `cloudflare-access-jwt` (OD-SEC-002-07), as ADR-0015 decision 3 names them. Every other role keeps its open decisions | Deciding the lock for the other roles |
| P3b-D4 | The services' manifest | `customDomains` of the bound host, `PORT` 8080 (the rule for a service with a custom domain), `PUBLIC_API_BASE_URL` (the environment's API origin), `PUBLIC_AUTH_PROVIDER=stytch`, `STAFF_APP_ORIGIN` (its own origin), the two edge keys; `sealedVariables`: `STYTCH_PROJECT_ID`, `STYTCH_SECRET`, `STYTCH_ENV`, the same three the owner seals on `fixora-api`. The keys are uncommented in each `.env.example` (the Railway rules read the template; sealed names are exempt from "required") in the same change, as those files say | `STAFF_PROVIDER_API_ORIGIN` (never on a deployed service) |
| P3b-D5 | CORS | The CORS derivation (`webOrigins`, which the API's `API_CORS_ALLOWED_ORIGINS` and the bucket's CORS rule both follow) leaves a restricted role out: no browser of a staff application calls the API or the bucket (the backend-for-frontend calls the API from the server, D12), so the four staff origins are in neither list and the manifests' values do not change | Listing the staff origins (an unused entry, and on the bucket a wider upload origin) |
| P3b-D8 | The interim acceptance | The owner's interim acceptance (OD-DEP-004-05 on Development, OD-DEP-002-01 on Staging) now names the surfaces `operations-site` and `management-site`: the controls it lists (no managed WAF, no rate limit, secure headers and the Full TLS hop on provider defaults, `/health` public) run on the staff hosts as on the other hosts. **Asked of the owner and accepted on 2026-12-03**, not assumed: the staff hosts also sit behind Access and the origin check | Leaving the surfaces out (the Cloudflare tool then refuses to bind the hosts, `CLOUDFLARE_INTERIM`) |
| P3b-D6 | The smoke | A staff host behind Access is judged by what an unauthenticated visitor gets: a redirect to the team's sign-in (`*.cloudflareaccess.com`) and nothing of the application. An unauthenticated `200`, or any other answer, fails check (2). Such a host has no Railway request id to look up (Cloudflare answered), so check (4)'s routing lookup skips it. The page check (8) takes the redirect as a pass | Reading `/health` through Access (a service token: G-SEC-005-6 says add none) |
| P3b-D7 | The bypass check | A runbook step, not code: the origin's own address (the DNS target Railway gives the custom domain) is asked, with the staff host's name, for `/` and `/health`: `/` and every page answers `403`, `/health` answers its status word. Run by the owner or at the next session with network access to the hosts; recorded in `docs/runbooks/staff-edge-access.md` | Making the smoke resolve the origin target (it holds no Cloudflare credential) |

### 15.1 Proof

| Rule | Proof |
| --- | --- |
| The baseline names the mechanism and the lock for the two staff roles, and the manifest mirror holds | `edge-baseline-mirror.test.mjs`, `cloudflare.test.mjs` |
| The four staff hosts are bound; the Railway manifests declare exactly the bound hosts; the staff origins are in no CORS list; the staff roles are decided in the baseline and an open mechanism still refuses a host | `manifest.test.mjs` (custom domains, "the staff web services behind Cloudflare Access"), `cloudflare.test.mjs` ("the baseline decides the staff roles", the access-mechanism tests), `r2.test.mjs` (the bucket's CORS) |
| Production: a staff service without a host needs none of the host-dependent staff keys and seals nothing | `manifest.test.mjs` "Production staff services without a host" |
| The two services carry the edge keys and the sealed names; no value of a sealed name is in the repository | `manifest.test.mjs`, secret scan |
| Smoke: a staff host answering `200` unauthenticated fails; the Access redirect passes; a redirect to anywhere else (a look-alike host included) fails; routing lookup skips it; the smoke's staff list is the YAML's restricted roles | `smoke.test.mjs` "the staff hosts behind Cloudflare Access", "the staff roles are exactly the restricted public roles" |

### 15.2 What the owner does after the merge (and what is still unproven)

1. In Railway, on each of `operations-web` and `management-web`, in **Development** and in **Staging**: create the three sealed variables `STYTCH_PROJECT_ID`, `STYTCH_SECRET`, `STYTCH_ENV` with the same values as that environment's `fixora-api`. This comes **before** step 2: with `PUBLIC_AUTH_PROVIDER=stytch` and no sealed values the service answers `/health` 503 and its deployment is not promoted.
2. Run `node scripts/railway/apply.mjs` for each environment with the owner's Railway and Cloudflare credentials: it writes the variables, the custom domains and the DNS records, and `verify` then reports any drift.
3. In Cloudflare Access, check the application covers all four hostnames and the policy `fixora-staff` is the only policy (no bypass, no service token).
4. Run the bypass check of P3b-D7, then the smoke, then sign in once as one of the named staff on each host; record the three results in the runbook. Until then AC-14 is not met, rule R-1 stands and the requirement stays IN PROGRESS.

**Gap G-SEC-005-9 (new).** One audience tag for four hosts in two environments: an assertion for any of them is accepted by the other three at the origin, so the Access policy is the only gate between Development and Staging and between the two applications (the same three staff on all four). Closing it: one application per host, and each service gets its own tag (a manifest change only).

### 15.3 Implementation record (Part 3b, 2026-12-03)

Built on `main` at `daf61817c`. **Changed:** `platform/security/edge/baseline.json` (the two staff roles' `accessMechanism` and `originLock` decided); `deploy/cloudflare/{development,staging}.json` (four hosts; the interim acceptance names the two staff surfaces, accepted by the owner); `deploy/railway/{development,staging}.json` (custom domains, `PORT`, the staff variables, the three sealed names); both `.env.example` (the host-dependent keys uncommented, as those files ask); `scripts/cloudflare/rules.mjs` (`webOrigins` leaves a restricted role out); `scripts/railway/rules.mjs` (`PRODUCTION_STAFF_KEYS`); `scripts/railway/smoke.mjs` (`STAFF_ROLES`, `accessProblem`); the tests of all three tools; both deployment READMEs; `docs/runbooks/staff-edge-access.md`.

**Checks run.** `workspace:test` (1722 tests: one fails, `spend.test.mjs` "a report that cannot be written", which fails the same on unmodified `main` in this container), `lint:root`, workspace validation, the secret scan, formatting.

**Not done, and why.** The recorded bypass check, the smoke against the live hosts, the Access application's own settings and the first sign-in (section 15.2): they need the owner's Railway and Cloudflare credentials and network access to the hosts, which this build container does not have (its network policy refuses `nawazcoded.me` and `cloudflareaccess.com`). They are the runbook's steps 2 to 6. **AC-14 is not met, rule R-1 stands and the requirement stays IN PROGRESS** until its record table is filled.

## 16. Part 3c: staff sessions in Redis (2026-12-03)

**Decision (owner, 2026-12-03, through the Wave 8 lead):** the sessions move from process memory to Redis, with no extra spend. Recorded in ADR-0022 (Proposed until the owner confirms the record), which also lists the limits.

| Id | Decision |
| --- | --- |
| P3c-D1 | `SessionStoreLike` (each call may be synchronous or a promise) is the layer's contract; the memory store stays, a `RedisSessionStore` joins it. Every write stamps a `revision`, and the layer's "did the entry change while the provider answered" check compares revisions, not object identity (identity cannot hold across Redis reads). |
| P3c-D2 | Each Redis value is sealed: AES-256-GCM, a fresh 12-byte IV, a key derived (HKDF-SHA-256) from the cookie value. The Redis key is `fixora:{environment}:session:{application}:{SHA-256 hex of the cookie value}`, a new `session` purpose of the key namespace (TTL required, never authoritative). Redis alone yields no cookie, bearer, session token or person id. |
| P3c-D3 | A store that cannot answer rejects and the routes answer 503 (fail closed). A new provider session that Redis cannot take is revoked at the provider first; a sign-out whose Redis delete fails still revokes at the provider. The renewal no longer turns a store failure into "provider unavailable", so a stale bearer is never forwarded on a guess. |
| P3c-D4 | `REDIS_URL` is optional on both staff apps (`.env.example`, commented). The Development and Staging manifests give both staff services the private reference; `REDIS_WEB_DIRS` lets only those two web services carry the key. Production staff services have no host yet and carry nothing. No new service, no spend. |
| P3c-D5 | The apps import `@fixora/platform-queues/redis` (the adapter, the key builder and the section; no BullMQ). `next build` of Operations passes and the server bundle holds no BullMQ code. |

**Proof.** `redis-store.test.ts` (round trip, sealed contents, TTL, tamper and swap, absence, outage), `layer-redis.test.ts` (sign-in, state, sign-out through Redis; 503 and revoke on an outage), the unchanged layer and stream suites on the memory store, `staff-app.test.ts` (setting present, blank, malformed without the value in the message), `manifest.test.mjs` (the reference on exactly the two staff services), `keys.test.ts`.

**Not proven here.** A session surviving a real redeploy against the real Redis: the owner's check after the apply is to sign in, redeploy the service and reload (the page must still be signed in). Review fixes: an independent review found the layer rewritten from a stale base (stream passthrough dropped); restored and re-tested before this record.

## 17. The live proof on Staging, part of the way (2026-12-30)

The facts and their times are in `docs/runbooks/staff-edge-access.md`, "The first sign-in on Staging". In short: the owner signed in on both staff hosts with the Access one-time code, Fixora's email code and the authenticator app; both home pages loaded; both services were redeployed and both pages were still signed in after a reload. This closes the point that section 16 left as "Not proven here", for Staging.

**Correction to sections 15 and 15.2.** They say that one Access application covers the four hostnames. Since 2026-12-29 it covers the two Staging hosts. The two Development hosts must be put back before their DNS records are made.

### 17.1 The acceptance boxes

No box is ticked by this section, and none is narrowed.

| Box | What the repository proves | What Staging adds | Still missing |
| --- | --- | --- | --- |
| AC-11 | Browser and unit tests for both applications (sections 5 and 12.4) | A sign-in through the real provider works on both hosts | Nothing in the box's own words, which ask for a browser test. The review decides whether it is ticked. The live look at the cookie belongs to AC-14 |
| AC-12 | Browser and unit tests for both applications (sections 5 and 12.4) | Nothing: no sign-out and no refusal was recorded | Nothing in the box's own words. The review decides whether it is ticked |
| The written check | Section 2, for both applications: no new deployable | Nothing | Nothing. The review decides whether it is ticked |
| AC-14 | Nothing: it asks for a live proof | Sign-in and challenge, on both applications | The list in 17.2. **Not met** |

### 17.2 What AC-14 still needs

| Point | State |
| --- | --- |
| Sign-in, both applications | Recorded on Staging |
| Challenge (the authenticator's 6 digits), both applications | Recorded on Staging |
| Enrolment (setting up the authenticator app) | Not recorded as a step of its own |
| A refusal for a session older than the limit, both applications | Open. The first look is due about 00:15 UTC on 2026-12-31. See 17.3 |
| The `HttpOnly` session, both applications | Not looked at live. In the browser's tools, on each host: `__Host-fixora-ops` and `__Host-fixora-mgmt` are marked `HttpOnly` and `Secure`, and `document.cookie` does not show them |
| The provider checks of G-SEC-005-1 (end of section 10) | Not run: the lockout after wrong codes; a session check does not extend the session; an authenticator check does not extend it |
| Which environment counts | Open. AC-14 says "both applications" and does not name an environment; the runbook's record table also has a Development row. Whoever closes the requirement decides. Until then the wider reading holds: Development too |

Two more points stand outside the box. ADR-0022 is still "Proposed" until the owner confirms the record. Rule R-1 is lifted only when AC-14 is recorded and both hosts are behind Access with origin lock.

### 17.3 What the 8-hour look can and cannot show

The cookie's lifetime, the stored session and the provider session are all set to the same 8 hours. At the limit the browser no longer sends the cookie, so the page most likely asks for a sign-in and the API is never asked. That shows that a session does not outlive the limit. It does not show the API's own refusal, `AUTH_SESSION_TOO_OLD`, which the box names as "a refusal for a session older than the limit"; that refusal is proven by tests only (sections 5 and 12.4). If the look ends that way, the record says so, and whoever closes the requirement decides whether it is enough.
