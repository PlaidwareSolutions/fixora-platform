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

**Honesty verdict.** The shell is honest without any of H-1 to H-7 as long as it claims nothing it cannot do: it never says multi-factor is enforced; without configuration it says sign-in is not available; it shows no case data, so a staff account passing without a second factor exposes nothing today. The risk is later: FIX-OPSW-005 must not go live before H-5a. That is recorded as a precondition for FIX-OPSW-005 in this plan and in the README. The shell can be built and proved in the repository; it cannot be run live until H-1 to H-4 are done.

## 2. Owner and lead hand-offs

None was done by this lane (no Railway, Cloudflare, provider or manifest action).

| ID | What | Who | Blocks |
| --- | --- | --- | --- |
| H-1 | Choose and bind a public hostname for `operations-web` per environment: `hosts["operations-web"]` in `deploy/cloudflare/<env>.json` (now `null`), the DNS record, and `customDomains` with `targetPort` and `PORT` in `deploy/railway/<env>.json` | Owner (domain choice), then FIX-DEP-004 style change | Running live |
| H-2 | Add that origin to `API_CORS_ALLOWED_ORIGINS` for the environment (`deploy/railway/<env>.json`; the rule mirrors the Cloudflare hosts) | Owner / lead via the deployment manifest | Browser calls |
| H-3 | Set on `operations-web`: `PUBLIC_API_BASE_URL` (the environment's API origin), `PUBLIC_AUTH_PROVIDER=stytch`, sealed `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`; in the same change uncomment the three keys in `apps/operations/.env.example` (the manifest check requires them together) | Owner (sealed variable), lead (manifest) | Sign-in |
| H-4 | In the identity provider project, add the staff origin to the SDK's authorised domains (and, if the project separates them, create or choose the project/environment the staff app uses) | Owner (dashboard) | Sign-in |
| H-5a | Declare `requiredFactors: 'multi'` (with `recentAuthentication` for power actions) on every staff route, starting with the review routes `listHumanReviewQueue`, `startHumanReview`, `completeHumanReview`, `closeWithSafetyGuidance`, `routeHeldCaseToReview`; this changes `apps/api` and the contract | FIX-DIAG / FIX-OPSW-005 owner; **precondition for FIX-OPSW-005 going live** | Beta |
| H-5b | Enable TOTP in the provider project | Owner (dashboard) | MFA screens |
| H-5c | Build the TOTP enrol and challenge screens and the adapter calls (port extension) | A requirement the lead names (this one is shell only) | Beta |
| H-6 | A staff account and the `platform_admin` assignment on Development and Staging | Owner / engineer with an audited procedure | Anyone being admitted live |
| H-7 | Set the provider project's maximum session length for staff, or accept that 8 hours is requested by the client only | Owner (dashboard) | Treating 8 hours as enforced |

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
| D8 | The session-ended screen removes the shell (the homeowner app keeps the screen mounted to save typed input). | Operations has nothing to save in the shell, and privileged content must not stay on screen after the session ended. |
| D9 | Settings: `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER`, `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` are optional in the `operations` public section; absent or incomplete means provider `none` and "sign-in is not available". Fixture only in development; the identity provider needs its token; the API origin must be https (loopback http in development). Staff session request: 480 minutes. | M3, OD-HO-001-04 item 7. |
| D10 | Vendor named only in the three modules the architecture rule allows; they are added to the rule's list (`tests/architecture`, additive). | `ARCH_VENDOR_SDK_SINGLE_MODULE`. |
| D11 | Headers and proxy as the homeowner app, plus `X-Robots-Tag: noindex, nofollow` and page metadata `robots`. | Restricted-access application. |
| D12 | The reporter is copied with its redaction; events are `access_denied` and `load_failed` with a state and correlation id. No funnel events (the specification's analytics list has none for the shell). | Spec sections 15 and 20. |
| D13 | The navigation is a table of (label, path, permission). Wave 2 has one entry: the home. Nothing is added for screens that do not exist. | "Role-gated" without inventing screens. |
| D14 | No Playwright journey: extending the harness means a second web origin in the API's E2E composition (`apps/api/src/test-support`) and `tests/e2e`, both shared with other lanes. Proof is unit, integration (real session controller and API client over a recording `fetch`) and source/contract tests. Recorded as a gap. | Scope and lane ownership. |
| D15 | Code copied from the homeowner app (reporter, security headers, settings, state view, notices, app context) is a follow-up for a shared package, not done here. | The HO-005 lane owns `apps/homeowner`. |

### 3.3 Operations called

| Operation | Use |
| --- | --- |
| `getCurrentUserContext` | the only call; `registered`, `account_status`, `permissions` |

### 3.4 Acceptance criteria to tests

| AC | Proof |
| --- | --- |
| AC-01 | `gate.test.ts` (signed_out for all inputs), `access-gate.test.tsx` (sign-in form, no shell, no call), `api-flow.test.ts` (no request while signed out) |
| AC-02 | `access.test.ts` (homeowner permission list denied), `gate.test.ts`, rendering test |
| AC-03 | `access.test.ts`, `gate.test.ts`, rendering tests |
| AC-04 | `api-flow.test.ts` (401 renews once, then the session is expired), `gate.test.ts`, rendering |
| AC-05 | `access-view.test.ts` (503, network, timeout, 429, malformed), rendering with retry and reference |
| AC-06 | `access-view.test.ts`, rendering |
| AC-07 | `access.test.ts` (navigation from permissions), source scan for role literals |
| AC-08 | `seed.contract.test.ts` |
| AC-09 | `settings.test.ts`, `sign-in-provider.test.ts`, `unconfigured` rendering test |
| AC-10 | `source-scan.test.ts` (no storage, cookie, console of data), `reporting.test.ts`, `pnpm bundles:check` in the battery |
| AC-11 | `source-scan.test.ts`, `contract.test.ts` |
| AC-12 | `security-headers.test.ts` |
| AC-13 | rendering tests (landmarks, labels, roles) |
| AC-14 | this section, the README |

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
| B5 | MFA is its own state | remove the local rule so the shared mapping returns `session_expired` | `access-view.test.ts` |
| B6 | Server down has a screen | map `503` to allowed/empty | `access-view.test.ts` |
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
- No Playwright journey and no axe run (D14); accessibility is checked on the markup only (landmarks, labels, roles).
- Nothing was run against a deployed environment, the real API or the real identity provider (hand-offs H-1 to H-4).
- The staff-session-as-homeowner rule is proved by the permission seed (a test reads the migrations) and by each application admitting on the server's list; there is no test that drives the real authorizer against a staff and a homeowner principal from this app. The server-side matrix tests (`authorization-matrix.integration.test.ts`, `diagnosis-matrix.integration.test.ts`) cover the reviewer routes; they were not re-run for this requirement beyond the battery.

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

### 4.5 Battery and CI

The lead's battery and the CI run are recorded in the pull request and the completion report, not here (this file must not change the head they ran on).
