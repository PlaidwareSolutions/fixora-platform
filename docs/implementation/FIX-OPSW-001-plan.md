# FIX-OPSW-001 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-OPSW-001.md` (Authentication and role-gated operations shell; Wave 2, sequence 18 of 20, P0; owner `client/operations`; dependencies FIX-HO-001, FIX-ID-005, FIX-SEC-002 DONE on `main`). Review tier **HIGH**: authentication, authorization and an external identity provider. `/security-review` before ready.
**Branch and PR:** `req/FIX-OPSW-001-operations-shell`, worktree `/Users/nawaz/projects/fixora-opsw001`, draft pull request #224, from `main` at `dcece01`.
**Not for release:** the home page text and the support path are placeholders. Functional state text (sign in, no access, unavailable) is UI copy of the same kind as the homeowner app's state view.

## 1. Check of the requirement against what is built

Done before any code. The question asked of each row: can the shell work end to end, and if not, what is missing and who must act.

| # | Needed for the shell to work | What is built | Verdict |
| --- | --- | --- | --- |
| M1 | A public origin for `operations-web` | `deploy/cloudflare/development.json` and `staging.json` bind `operations-web: null`; the Railway manifests give the service no `customDomains` and no `PORT`. | **Cannot run on Development or Staging.** Hand-off H-1. |
| M2 | The API answers the browser from that origin | `API_CORS_ALLOWED_ORIGINS` is the three web origins (homeowner, technician, contractor) on Development and `none` on Staging. | **Cannot call the API from a browser.** Hand-off H-2. |
| M3 | Public variables on the service | `operations-web` carries only `APP_ENV`, `SERVICE_NAME`, `PUBLIC_APP_ENV`, `NEXT_TELEMETRY_DISABLED`. No `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER` or token. The Railway rules require every `.env.example` key of a web client in its manifest. | Not set. Hand-off H-3. The shell treats the new keys as optional and documents them in comments of `.env.example` so the manifest check does not change; unconfigured means "sign-in is not available". |
| M4 | The staff origin allowed by the identity provider | Not done (provider dashboard). | Hand-off H-4. |
| M5 | Staff multi-factor enforced by the server | ADR-0014 decision 3 built the mechanism (`access.requiredFactors: 'multi'`, error `AUTH_MULTI_FACTOR_REQUIRED`, the Stytch adapter maps `totp`), but **no production route declares it** (`grep requiredFactors apps/api/src` finds only the pipeline, router, error catalog and tests). `GET /me`, the one call the shell can make, does not and the contract returns no factor information. | **The server does not enforce staff MFA anywhere.** The shell recognises the server's answer (own screen) but cannot create it. Hand-off H-5a. |
| M6 | Staff multi-factor screens | `@fixora/auth-client`'s port has no TOTP or step-up call (`SIGN_IN_METHODS` is `email_code`, `password`, `oauth`, `passkey`, `fixture`); the Stytch TOTP setting is off (owner dashboard). | **Not built here.** Hand-off H-5b and H-5c. Building it would need a port extension in a package the other lanes import and a setting that is the owner's. |
| M7 | A staff account | `RegisterUser` assigns the `homeowner` role automatically (OD-ID-002-03) and `AssignRole` is a power action needing `platform_admin`; no staff provisioning flow exists. | The shell does not register anyone. Who creates the first `platform_admin` on Development and Staging is not shown by this check. Hand-off H-6 (named, not verified). |
| M8 | A staff session of 8 hours | The adapter sends `session_duration_minutes` from the client. | A client-requested length is not a cap. Hand-off H-7 (provider project maximum). |
| M9 | The E2E harness runs the shell | The harness composes one web origin (`E2E_WEB_ORIGIN`) and the homeowner app; the API's E2E composition is `apps/api/src/test-support` and `tests/e2e` is shared with the HO-005 lane. | No Playwright journey (D14). |
| M10 | A permission that means "may use Operations" | The permission seed (migration 0024, FIX-DIAG-002) gives `platform_admin` `diagnostic.review.read` (no resource type), `diagnostic.review.complete` and `diagnostic.evidence.read`. ADR-0012 R12: "a reviewer is a `platform_admin` in Wave 2, no new staff role". No generic Operations permission exists. | Use `diagnostic.review.read`, the only Operations-facing permission that exists and the one the first Operations screen (the review queue) will itself require. Recorded as D3; widening is a one-line change when an owning requirement seeds a broader key. |

**Honesty verdict.** The shell is honest without any of H-1 to H-10 as long as it claims nothing it cannot do: it never says multi-factor is enforced; without configuration it says sign-in is not available; it shows no case data, so a staff account passing without a second factor exposes nothing today. The risk is later: FIX-OPSW-005 must not go live, and no staff may use real data in it, before the review routes declare `requiredFactors: 'multi'` (H-5a) and the founder has chosen the session transport for staff (ADR-0013, OD-OPSW-001-05). The shell alone, which showed no data, could deploy; **after FIX-OPSW-005 merges that no longer holds: the shell carries the review screens, so H-3 (the provider configuration) must not happen before H-5a** (no new manifest check). The shell can be built and proved in the repository; it cannot be run live until H-1 to H-4 are done, and, as built by FIX-OPSW-001 alone, it could deploy before H-5a, H-7 and H-8 because it held no data; with the FIX-OPSW-005 screens it can not (see R-1).

## 2. Owner and lead hand-offs

None was done by this lane (no Railway, Cloudflare, provider or manifest action).

| ID | What | Who | Blocks |
| --- | --- | --- | --- |
| H-1 | Choose and bind a public hostname for `operations-web` per environment: `hosts["operations-web"]` in `deploy/cloudflare/<env>.json` (now `null`), the DNS record, and `customDomains` with `targetPort` and `PORT` in `deploy/railway/<env>.json` | Owner (domain choice), then FIX-DEP-004 style change | Running live |
| H-2 | Add that origin to `API_CORS_ALLOWED_ORIGINS` for the environment (`deploy/railway/<env>.json`; the rule mirrors the Cloudflare hosts) | Owner / lead via the deployment manifest | Browser calls |
| H-3 | Set on `operations-web`: `PUBLIC_API_BASE_URL` (the environment's API origin), `PUBLIC_AUTH_PROVIDER=stytch`, sealed `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`; in the same change uncomment the three keys in `apps/operations/.env.example` (the manifest check requires them together) | Owner (sealed variable), lead (manifest) | Sign-in |
| H-4 | In the identity provider project, add the staff origin to the SDK's authorised domains (and, if the project separates them, create or choose the project/environment the staff app uses) | Owner (dashboard) | Sign-in |
| H-5a | Declare `requiredFactors: 'multi'` (with `recentAuthentication` for power actions) on every staff route, starting with the review routes `listHumanReviewQueue`, `startHumanReview`, `completeHumanReview`, `closeWithSafetyGuidance`, `routeHeldCaseToReview`; this changes `apps/api` and the contract | FIX-DIAG / FIX-OPSW-005 owner; **precondition for FIX-OPSW-005 going live and for any staff use of real data (R-1)** | Beta |
| H-5b | Enable TOTP in the provider project | Owner (dashboard) | MFA screens |
| H-5c | Build the TOTP enrol and challenge screens and the adapter calls (port extension) | A requirement the lead names (this one is shell only) | Beta |
| H-6 | A staff account and the `platform_admin` assignment on Development and Staging | Owner / engineer with an audited procedure | Anyone being admitted live |
| H-7 | How the staff 8-hour session rule is enforced. A project-wide provider limit would cut homeowners (30 days) too. Options: (a) a server-side staff session-age check beside `requiredFactors` in the API pipeline, or (b) a separate provider project for staff. **Not chosen here; the founder decides** (OD-OPSW-001-04). Until then a staff account can hold a 30-day session made in the homeowner application, and it is admitted for what the permission list says | Founder | Staff use |
| H-8 | ADR-0013 decisions 1 and 3: option A (bearer from the provider's script-readable cookies) was accepted for Development, Staging and the alpha, with a revisit before the beta; engineering's view is a backend-for-frontend for the staff consoles at the latest when they ship. The founder chooses A, B or C for staff. **Blocks staff use** (OD-OPSW-001-05) | Founder | Staff use |
| H-9 | `platform/security/edge/baseline.json` lists `operations-web` as `access: restricted` with `accessMechanism` unresolved (OD-SEC-002-06) and `originLock` unresolved (OD-SEC-002-07). Resolve with H-1: no hostname without an access mechanism | Founder, FIX-DEP-004 | Running live |
| H-10 | How the gate learns `AUTH_MULTI_FACTOR_REQUIRED`: `GET /me` cannot answer it (it declares no `requiredFactors`, and the shell must not add one: it would stop a homeowner learning they are one, and `/me` is open to every status). The gate learns it from the first staff-only route that declares `requiredFactors: 'multi'` (H-5a); until a route the shell calls declares it, the gate cannot show that screen live. Decision for H-5a: either FIX-OPSW-005 makes its first call part of the admission check, or a dedicated read-only staff session probe route is added to the contract | Lead, FIX-OPSW-005 | MFA screen being live |
| M-1 | `loginOrCreate` lets any visitor who can reach the sign-in form create a provider user (the adapter's email-code call creates the account if none exists). Fixora then registers nothing and admits nothing, but the provider user exists. Decide for FIX-OPSW-005 or H-5c whether staff sign-in should use login-only | FIX-OPSW-005 or H-5c | |
| M-2 | Draft loss on transient failures (D8) | FIX-OPSW-005 | |
| M-3 | The shared `classifyFailure` mapping reads `AUTH_MULTI_FACTOR_REQUIRED` as `session_expired`; the app overrides it locally. Correct it in `@fixora/api-client` when a shared change is allowed | Lead | |
| M-4 | Shared-code copies (D15): a shared client-foundation package (reporter, headers, settings, state view, notices, app context). The row is added to `docs/execution/wave-2/backlog.md` under "Follow-ups from FIX-OPSW-001" | Lead (backlog) | |
| M-5 | No `error.tsx` or `global-error.tsx`: a render error shows Next's default error page inside no gate. Add with FIX-OPSW-005 | FIX-OPSW-005 | |
| R-1 | **Rule: FIX-OPSW-005 must not go live, and no staff may use real data in it, before the review routes declare `requiredFactors: 'multi'` (H-5a) and the founder has chosen the session transport for staff (ADR-0013, OD-OPSW-001-05). The shell alone, which showed no data, could deploy; from FIX-OPSW-005 it carries the review screens, so H-3 (provider configuration) must not happen before H-5a.** OD-OPSW-001-04 (H-7) is decided before the invited beta. Recorded in `docs/execution/wave-2/backlog.md` and the execution sequence | Lead | Beta |

## 3. Phase 1 plan

### 3.1 Understanding

One new client behaviour, one gate. Everything that is a decision about a person comes from `GET /api/v1/me` through the generated client. The page frame, the headers and the sign-in form follow the homeowner pattern (FIX-HO-001), copied rather than shared because a shared package would change `apps/homeowner` owned by the HO-005 lane (D15).

### 3.2 Decisions

| # | Decision | Reason |
| --- | --- | --- |
| D1 | One gate in the root layout wraps every page; the home is `/ops` (Operations App Specification section 5) and `/` redirects there. `/health` is a route handler outside the layout. | Deny by default: a future page or a 404 cannot forget the guard. |
| D2 | Sign-in happens inside the gate (same address). No `/sign-in` route, no deep-link store, no OAuth callback. | The deep link survives by not leaving; fewer routes and no stored destination. Only email code is offered (the method that works live); no password, passkey or OAuth. |
| D3 | Entry permission constant `OPERATIONS_ENTRY_PERMISSION = 'diagnostic.review.read'` in one file, read from `permissions` of `GET /me`, used for presentation. | M10. Permission strings, not role names (ADR-0012 R19; the architecture rule against role literals stays satisfied). Tests read migration 0024 so the constant cannot drift from the seed. |
| D4 | Access is a pure function of the context: registered, `ACTIVE` and holds the permission, else a named denial. A malformed context is a denial (`unexpected`). | Fail closed. |
| D5 | Failure mapping reuses `classifyFailure` and adds one local rule: `AUTH_MULTI_FACTOR_REQUIRED` is `second_factor_required` (the shared mapping calls it `session_expired`, which would invite "sign in again", a loop). `AUTH_RECENT_SIGN_IN_REQUIRED` stays session-ended (ADR-0014 decision 5). Any state not mapped is `unexpected` with the correlation id. | Honest cure on the screen. |
| D6 | `gate()` is a pure function of (configured, session state, access state) returning one screen or the shell. The React gate only feeds it. | Every state is testable without a DOM (the homeowner pattern renders static markup; effects cannot run in it). |
| D7 | Re-ask on `visibilitychange` to visible, `online`, a session change (including a different person: new epoch) and retry. While re-asking, the last grant stays; any non-success answer replaces it with the denial. No timer. | A revoked permission is seen on return; the server enforces on every later call. A polling interval would be an invented figure; FIX-OPSW-005 adds one if freshness needs it (specification section 12). |
| D8 | The session-ended screen removes the shell (the homeowner app keeps the screen mounted to save typed input). | Operations has nothing to save in the shell, and privileged content must not stay on screen after the session ended. Conflict stated: a transient failure at a re-ask (server down, offline) also removes the shell and the page's unsent local state; Operations App Specification section 10 says session expiry preserves safe drafts. The shell has no draft; FIX-OPSW-005 must keep drafts outside the gated subtree or revisit this (hand-off M-2). |
| D9 | Settings: `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER`, `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` are optional in the `operations` public section. Provider absent or `none` means not configured and "sign-in is not available". A provider that is set but incomplete (no API origin, or the identity provider without its token, or the test provider outside development, or a non-https API origin) is a misconfiguration: the app refuses to serve pages and `/health` answers 503 `misconfigured` (without naming the key), so a deployment cannot look healthy while every page fails. Staff session request: 480 minutes. | M3; OD-HO-001-04 item 7; a deployment must not look healthy while every page fails. |
| D10 | Vendor named only in the three modules the architecture rule allows; they are added to the rule's list (`tests/architecture`, additive). | `ARCH_VENDOR_SDK_SINGLE_MODULE`. |
| D11 | Headers and proxy as the homeowner app, plus `X-Robots-Tag: noindex, nofollow` and page metadata `robots`. | Restricted-access application. |
| D12 | The reporter is copied with its redaction. Events: `access_denied` (a refusal of the person), `access_check_failed` (server or network failure), `sign_in_failed` (a stable reason). No funnel events. The sink is the browser console in development and silent when deployed. | Operations App Specification sections 15 and 20; vendor open (OD-HO-001-05). |
| D13 | The navigation is a table of (label, path, permission). Wave 2 has one entry: the home. Nothing is added for screens that do not exist. | "Role-gated" without inventing screens. |
| D14 | Browser test inside the app, not the shared harness: `apps/operations/e2e` (Playwright, `next start` of the built app on port 3121, provider and API answered by `route()`). Added `test:e2e` to the app and `@fixora/operations-web#build` to the `test:e2e` task of `turbo.json`. The stubs prove the app, not the provider or the API. | Scope and lane ownership; the shared harness serves one web origin. |
| D15 | Code copied from the homeowner app (reporter, security headers, settings, state view, notices, app context) is a follow-up for a shared package, not done here. | The HO-005 lane owns `apps/homeowner`. |

### 3.3 Operations called

| Operation | Use |
| --- | --- |
| `getCurrentUserContext` | the only call; `registered`, `account_status`, `permissions` |

### 3.4 Acceptance criteria to tests

| AC | Proof |
| --- | --- |
| AC-01 | `gate.test.ts` (signed_out for all inputs), `access-gate.test.tsx` (sign-in form, no shell, no call), `load-access.test.ts` (no request while signed out) |
| AC-02 | `access.test.ts` (homeowner permission list denied), `gate.test.ts`, rendering test |
| AC-03 | `access.test.ts`, `gate.test.ts`, rendering tests |
| AC-04 | `load-access.test.ts` (401 renews once, then the session is expired), `gate.test.ts`, rendering |
| AC-05 | `access.test.ts`, `load-access.test.ts` (503, network, timeout, 429, malformed), rendering with retry and reference |
| AC-06 | `access.test.ts`, `load-access.test.ts`, rendering |
| AC-07 | `access.test.ts` (navigation from permissions), source scan for role literals |
| AC-08 | `seed.contract.test.ts` |
| AC-09 | `settings.test.ts`, `sign-in-provider.test.ts`, `access-gate.test.tsx` (not configured), `app/health/route.test.ts` |
| AC-10 | `source-scan.test.ts` (no storage, cookie, console of data), `reporting.test.ts`, `pnpm bundles:check` in the battery |
| AC-11 | `source-scan.test.ts`, `seed.contract.test.ts` |
| AC-12 | `security-headers.test.ts`, `proxy.test.ts` (the matcher), browser test (CSP on `/healthzzz`, none on `/health`) |
| AC-13 | rendering tests (landmarks, labels, roles); axe waiver, section 4.6 |
| AC-14 | this section, the README |
| Browser | `apps/operations/e2e/specs/shell.spec.ts` (Playwright over `next start`, provider and API stubbed with `route()`): signed out makes zero API requests; email, code, `/me`, shell; a `/me` without the permission is forbidden and sign-out works; focus return with a 403 removes the shell; server down and retry; CSP on `/healthzzz`. Run by `pnpm test:e2e` (turbo) |

### 3.5 Critique round (self, two lenses)

**Security lens.**
1. *The client decides who is staff.* It reads a list the server returns and uses it for presentation only; the future calls are authorised by the server. The one weakness is that today no staff-only call exists in the shell to prove the server's refusal. Mitigation: the permission list itself is the server's authoritative read (current data, no cache), and the contract test ties the constant to the seed. Residual: recorded, FIX-OPSW-005 adds the first server-enforced call.
2. *MFA is not enforced.* True (M5). The shell does not claim it, shows no data, and the plan makes H-5a a precondition of FIX-OPSW-005. A reviewer should treat any live exposure of the shell before H-5a as a decision for the owner, not an oversight.
3. *Staff session usable as homeowner and the reverse.* Four layers (permission, membership-based household permissions, separate origins, fixture refusal). Residual: an account holding both `homeowner` and `platform_admin` is both by design (every registration assigns `homeowner`); each application admits it for what the server says. The gate does not hide the homeowner role.
4. *Token leakage.* The provider keeps its session; the client sends the bearer from the controller. Fixora code writes nothing to storage or cookies; the fixture adapter's `sessionStorage` token is development only. ADR-0013 option A leaves the provider's script-readable cookies as a recorded exposure that is worse for staff; the ADR already says to move staff consoles to a stronger option at the latest when they ship (BFF). **That revisit is an owner decision still open and is noted in the report.**
5. *Open redirect / deep link.* None stored, none followed.
6. *Clickjacking, XSS.* CSP with nonce, `frame-ancestors 'none'`, no third-party script.
7. *Revoked staff.* The shell removes itself at the next re-ask; the server cuts API access at once (current data). Between returns the shell may stay on screen without data; accepted for a shell that shows none.

**Feasibility and governance lens.**
1. *Config keys vs the Railway rule.* Required `.env.example` keys must be in the manifest; that is a manifest and an apply, so the new keys are optional and documented in comments (H-3 moves them).
2. *Lane files.* `apps/operations`, `tests/architecture` (three lines in the vendor rule's list), `pnpm-lock.yaml` (new workspace links) and docs. Nothing in `apps/homeowner`, `apps/api`, `packages` or `tests/e2e`.
3. *Execution manifest.* `requirement: null` for this row is changed to the new file only if the planning check requires it.
4. *Scope.* No queue, no case. The home page is one heading and a placeholder paragraph.
5. *Copy debt.* Declared (D15).

### 3.6 Break-by-hand plan (after the commit that has the tests)

Each break is one edit, a run of the named test (it must fail), then `git checkout -- <file>`.

| # | Rule | Break | Test expected to fail |
| --- | --- | --- | --- |
| B1 | Deny by default | `decideAccess` returns allowed when the permission is missing | `access.test.ts` |
| B2 | Non-active denied | drop the `ACTIVE` check | `access.test.ts` |
| B3 | Signed out shows nothing | `gate()` returns the shell for `signed_out` | `gate.test.ts` |
| B4 | Session ended removes the shell | `gate()` returns the shell for `session_expired` | `gate.test.ts` |
| B5 | MFA is its own state | remove the local rule so the shared mapping returns `session_expired` | `access.test.ts`, `load-access.test.ts` |
| B6 | Server down has a screen | map `503` to allowed/empty | `access.test.ts`, `load-access.test.ts` |
| B7 | Fixture refused outside development | remove the check in `settings.ts` | `settings.test.ts` |
| B8 | Seed tie | change the constant to a key the seed does not hold | `seed.contract.test.ts` |
| B9 | Report field allow-list | drop the `!ALLOWED.has(name)` test in the reporter | `reporting.test.ts` |
| B9b | MFA is not an expired session | drop the MFA exclusion in `isExpiredAnswer` | `load-access.test.ts` |
| B10 | No browser storage | add a `localStorage` use to a source file | `source-scan.test.ts` |
| B11 | Headers | drop `frame-ancestors` | `security-headers.test.ts` |

Positive controls go through the real reporter and the real session controller, never a stand-in.

## 4. Phase 2 record

### 4.1 Built

`apps/operations`: the access gate in the root layout (`src/components/access-gate.tsx`, `src/lib/gate.ts`), the access decision and failure mapping (`src/lib/access.ts`), the one server read (`src/lib/load-access.ts`) and its hook (`src/lib/use-access.ts`), settings, headers, proxy, reporter, sign-in composition and form, the shell frame, `/ops`, `/` redirect, README and `.env.example`. Outside the app: `tests/architecture/src/lib/rules/vendor-sdk.ts` (three allowed module paths, additive) and `pnpm-lock.yaml` (workspace links and `vitest`). Nothing in `apps/homeowner`, `apps/api`, `packages`, `contracts`, `deploy` or `tests/e2e`.

### 4.2 Findings made while building (beyond section 1)

| # | Finding | What was done |
| --- | --- | --- |
| F1 | The shared `AUTH_MULTI_FACTOR_REQUIRED` mapping is `session_expired`, and `withRenewal` would therefore renew and resend the call and then mark the session expired, replacing the right screen with "session ended". | `isExpiredAnswer` in `load-access.ts` excludes that code; `access.ts` maps it to its own state; `load-access.test.ts` proves one request, no renewal, session still signed in (break B9b). |
| F2 | The gate is a client component, so the document sent to a visitor who is not admitted still carries a page's own server output in its script payload (seen by running the built app: the `/ops` text was present with the screen "sign-in is not available"). | The home page text says nothing about a person; the rule is written in the page and the README: a page holds no data, protected data comes only through the API, which authorises it. FIX-OPSW-005 and later must follow it; the security review should confirm it. |
| F3 | `PUBLIC_*` keys cannot be required without a manifest change (M3). | Optional keys, commented in `.env.example`. |
| F4 | A staff session beyond 8 hours is also ended by the adapter's own cap counted from the session start (`beyondCap`), so 8 hours is enforced in the browser even though the provider maximum is a hand-off. | Noted under H-7; it is client-side, so it is not a server guarantee. |

### 4.3 Gaps stated plainly

- `useAccess` (effects: restore, visibility, online, epoch) is not run by a test: the component tests render static markup, as the homeowner app's do (its plan D15). Its decisions are the pure functions `gate`, `decideContext`, `accessFromResult` and `loadAccess`, which are tested with the real session controller and the real API client.
- The browser test stubs the provider and the API, so it proves this app, not them. No axe run (waived, section 4.6); accessibility is checked on the markup and by accessible names in the browser test.
- Nothing was run against a deployed environment, the real API or the real identity provider (hand-offs H-1 to H-4).
- The staff `/health` also loads the configuration (a deviation from FIX-OBS-001 D7, noted in `scripts/railway/smoke.mjs` and `deploy/railway/README.md`). When H-1 binds a host to operations-web, smoke check 8 must point at `/ops`, since `/` only redirects.
- The staff-session-as-homeowner rule is proved by the permission seed (a test reads the migrations) and by each application admitting on the server's list; there is no test that drives the real authorizer against a staff and a homeowner principal from this app. The server-side matrix tests (`authorization-matrix.integration.test.ts`, `diagnosis-matrix.integration.test.ts`) cover the reviewer routes; they were not re-run for this requirement beyond the battery.

### 4.6 Waivers

**Accessibility (axe) browser checks, Client & Experience Standard section 34 ("Accessibility checks", "Cross-browser checks appropriate to audience"):** waived for this requirement. Reason: the shell has no data screens; the markup checks (landmarks, labels, roles, state announcements) run in the component tests and the browser test asserts roles and names by accessible name. Not waived: they are required before FIX-OPSW-005 ships its first data screen and before the invited beta. Cross-browser: Chromium only (the audience is staff on a managed desktop browser; not decided by the founder). The waiver needs the lead's or the owner's acceptance; it is recorded here so it is not silent.

**Closed 2026-12-29 for the axe checks** (FIX-OPSW-015): `apps/operations/e2e/specs/baseline.spec.ts` and `second-factor.spec.ts` run axe on every page in every state. A person's screen-reader pass is a separate, open box of FIX-OPSW-015, and Chromium only is still undecided by the founder.

### 4.4 Break by hand (after the commit `3d72466`)

Each break was one edit, the named test file run, then `git checkout -- <file>`. Every break failed the test it names; the working tree was clean afterwards.

| # | Break | Test that failed |
| --- | --- | --- |
| B1 | permission check replaced by `false` in `decideContext` | `access.test.ts` (3 failed) |
| B2 | `ACTIVE` check removed | `access.test.ts` (4 failed) |
| B3 | `gate()` returns the shell for `signed_out` | `gate.test.ts` (2 failed) |
| B4 | `gate()` returns the shell for `session_expired` | `gate.test.ts` (2 failed) |
| B5 | MFA rule removed from `accessFromResult` | `access.test.ts` (1 failed) |
| B6 | `unavailable` mapped to `unexpected` | `access.test.ts` (2 failed) |
| B7 | fixture-outside-development check removed | `settings.test.ts` (1 failed) |
| B8 | entry permission changed to a key the seed does not hold | `seed.contract.test.ts` (2 failed) |
| B9 | reporter allow-list test dropped | `reporting.test.ts` (1 failed) |
| B9b | MFA exclusion dropped from `isExpiredAnswer` | `load-access.test.ts` (1 failed) |
| B10 | a `localStorage` use added to a source file | `source-scan.test.ts` (1 failed) |
| B11 | `frame-ancestors 'none'` changed to `'self'` | `security-headers.test.ts` (1 failed) |
| B12 | the not-configured early return removed from `gate()` | `gate.test.ts` (1 failed) |
| B13 | `GateView` renders `children` on a denial screen | `access-gate.test.tsx` (16 failed) |

B9 as first planned (drop the `FORBIDDEN` name check) would not have failed, because the allow-list already drops every such field; the reporter keeps both on purpose (defence in depth), so the break targets the allow-list.

### 4.4b Review fixes and their breaks (after the review of `5cf0baa`)

Fixed: B1 (the form stays mounted for `signing_in`; sign-in failures shown), M1 (sign-out on every screen reached while signed in), M2 (browser test in `apps/operations/e2e`, wired into `pnpm test:e2e`; axe waiver, section 4.6), M3 (requirement wording, H-7 replaced), M4 (proxy matcher and test), M5 (hand-offs H-8 to H-10, R-1, backlog, sequence, manifest), M6 (pages are client components, scan), minor 3 (health check fails on a misconfiguration; D9 wording), 4 (`access_denied`, `access_check_failed`, `sign_in_failed`; sink silent when deployed), 5 (tighter tests, 429, timeout), 6 (names), 7 (AC-10), 9 (placeholder text on the screen); minor hand-offs M-1 to M-5 recorded in section 2.

| # | Break (one edit, test run, `git checkout`) | Failed |
| --- | --- | --- |
| N1 | `signing_in` returns `loading` again | `gate.test.ts` (1) |
| N2 | `signOut: true` removed from denials | `gate.test.ts` (1) |
| N3 | matcher back to `health\|` | `proxy.test.ts` (3: `/healthzzz`, `/health-check`, `/healthy/x`) |
| N4 | `'use client'` removed from `/ops` | `source-scan.test.ts` (1) |
| N5 | the configuration check removed from `/health` | `app/health/route.test.ts` (2) |
| N6 | the sign-out button removed from `GateView` | `access-gate.test.tsx` (5) |
| N7 | `signing_in` returns `loading`, built and run in a browser | browser: 4 failed (email-code journey, forbidden, focus, server down) |
| N8 | the `visibilitychange` listener removed, built | browser: the focus test failed |
| N9 | matcher back to `health\|`, built | browser: the CSP-on-`/healthzzz` test failed |

Not broken by hand: the reporter names in `use-access.ts` (no test runs the hook), and the deployed-sink statement.

### 4.4c Final-round fixes and their breaks

Fixed after the re-review: matcher without `health/` (`/health/x` carries the headers), OD-OPSW-001-01 to -06 in the founder register with recommendations, rule R-1 aligned everywhere (FIX-OPSW-005 must not go live and no staff may use real data before H-5a and OD-OPSW-001-05; the shell alone may deploy), browser specs for a failed code, a failed send, the bearer the API received and a reload while signed in, `password_config` and `rbac_policy` real-shaped in the stub and the suite failing on unexpected console errors, the app scan widened to every component file under `app/` except the root layout, sign-out on the provider-outage and session-ended screens, `stytch_sdk_state_<token>` named in AC-10 and the README, stale text, table cells, the `E2E_OPS_PORT` mention dropped, the `/health` deviation noted in `smoke.mjs` and `deploy/railway/README.md`, and the follow-up row in the backlog.

| # | Break | Failed |
| --- | --- | --- |
| P1 | matcher back to `health\|` | `proxy.test.ts` (4) |
| P2 | sign-out removed from the provider-outage screen | `gate.test.ts` (2) |
| P3 | a nested `layout.tsx` without `'use client'` | `source-scan.test.ts` (1) |
| Q1 | `password_config` missing from the stub | browser: the suite failed on an unexpected console error |
| Q2 | the sign-in failure alert removed, built | browser: the wrong-code and failed-send specs failed |

### 4.5 Battery and CI

The lead's battery and the CI run are recorded in the pull request and the completion report, not here (this file must not change the head they ran on).

### 4.7 Completion

Independent HIGH review at `5cf0baa` (1 blocker, 6 major, 11 minor) and re-review at `bf0de8c` (blocker fixed, proved in a real browser, 1 new major, the rest small). The last round, ending at `abed47e`, was read by the lead and by a security pass, not re-reviewed at HIGH. `/security-review` method ran through a subagent on the exact diff at `5cf0baa` and again on the fix commits at `abed47e`, because the skill reads the main checkout's branch: nothing at threshold either time. Battery at `abed47e`: all 16 steps exit 0, with 10 browser tests; CI green on the same commit. The commit after it adds only this record and the requirement status.

**Status: built and proved in the repository against a stubbed provider and API. Not deployed, not usable by staff. Staff MFA unenforced, session transport undecided. It does not meet the invited-beta gate on its own and does not count towards OD-W2-05 readiness until H-1 to H-5 and the ADR-0013 choice are closed.**

AC-13 stays unticked: accessibility is checked on the markup and by accessible names, and the axe and cross-browser runs are waived under section 4.6, accepted by the lead under the owner's auto-adopt rule, and required before the first data screen. The `useAccess` reporter event names are unproved by any test.

**After merge:** no migration, no new Railway variable. Smoke on Development and Staging once main CI has finished and the deploy is done.

## Update 2026-11-07: FIX-SEC-004 Parts 1 and 3 (on its branch, not merged)

Recorded by FIX-SEC-004 (`docs/implementation/FIX-SEC-004-plan.md`); the hand-offs move as follows once
its pull request merges. Rule R-1 stands until all four FIX-SEC-004 parts, the Part 2 setting and its
live proof are done.

- **H-5a:** built. Every `/api/v1/manage` route declares `requiredFactors: 'multi'` and the 8-hour
  `sessionAge: 'staff'`; the founder's power actions also `recentAuthentication`; a guard test fails
  on a later staff route that omits them.
- **H-5b:** not done (owner, at the lead's cue; steps in the FIX-SEC-004 plan section 5).
- **H-5c:** built (port `secondFactor`, the Stytch adapter's TOTP calls, the enrolment and challenge
  screens).
- **H-7 / OD-OPSW-001-04:** built as option (a): the server refuses a staff session older than 8 hours
  (`AUTH_SESSION_TOO_OLD`).
- **H-10:** the admission check reads the review queue after `GET /me` (FIX-SEC-004 D7).
- **M-1:** the staff form uses the login-only email send (FIX-SEC-004 D14).
- **H-3** stays barred by R-1.

## Dated note (2026-12-30): where rule R-1 is said on the screen

By `docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`, statement 4, "Test version: do not use with real data" stands once, small, on the sign-in page and under "About this app" at the end of every page, no longer at the top of the pages of work. Both apps take it from `packages/staff-shell/src/about-app.tsx`. Rule R-1 itself is unchanged.
