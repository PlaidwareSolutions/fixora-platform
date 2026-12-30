# FIX-MGMT-001 - Implementation Record

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-001.md` (Privileged authentication/session shell; Wave 8, sequence 06 of 30, P0; owner platform; client Management). Review tier **HIGH**: authentication, authorization, session and staff authority. `/security-review` before ready.
**Branch:** `req/FIX-MGMT-001-management-shell`, worktree `/Users/nawaz/projects/fixora-wt-mgmt001`, from `origin/main` at `8350113b`.
**Binding owner answers:** founder round 23 (2026-11-27): OD-W8-03 B (`ops_agent` beside `platform_admin`; OD-0012-3 answered "not now": no `management` role, the gate admits `platform_admin`); OD-W8-04 B (a second person only for policy version approval and staff role changes; no screen of this row does either); audit history readable by administrators only (OD-W8-08 A; no audit screen here); money follows OD-W6-08 unchanged (no money here). Lead-adopted: OD-W8-26 A, OD-W8-28 A.
**Rule R-1:** the shell is built and proven on stubs only (the FIX-OPSW-001 and FIX-OPSW-005 precedent). No administrator uses real data in it before FIX-SEC-005 is merged and its live proof recorded. This row does not touch the FIX-SEC-005 areas (the staff-session backend-for-frontend in either application's server layer, `apps/api` session handling, `platform/security/edge/baseline.json`, the manifests' hostnames).
**Not for release:** the home page text and the support path are placeholders, as in FIX-OPSW-001.

## 1. Check of the requirement against what is built

Done before any code (facts verified in the tree at `8350113b`).

| # | Needed | What is built | Verdict |
| --- | --- | --- | --- |
| F1 | A Management client to put a gate in | `apps/management` is the FIX-REPO-002 skeleton: `src/app/layout.tsx`, a static `src/app/page.tsx`, `src/app/health/route.ts`; `package.json` depends on `next`, `react`, `react-dom` only; no tests, no `test` script. | Everything is new in this app. |
| F2 | The gate pattern | `apps/operations/src/lib/gate.ts` (`gate()`, pure), `lib/access.ts` (`decideContext`, `accessFromResult`, `nextAccess`, `navigationFor`), `lib/load-access.ts` (two reads, FIX-SEC-004 D7), `lib/use-access.ts` (re-ask on visibility, online, person epoch, retry), `components/access-gate.tsx`, `components/second-factor.tsx` (FIX-SEC-004 Part 3), `lib/drafts.ts` and `lib/person-guard.ts` (A-43), `lib/session-limit.ts` (FIX-SEC-004 D16), `src/proxy.ts` and `lib/security-headers.ts` (nonce CSP), `app/health/route.ts`. | Reused by copy (D1). |
| F3 | Who is staff, from the server | `GET /api/v1/me` (`getCurrentUserContext`, `contracts/api/openapi.yaml:1010`) returns `registered`, `account_status`, `user_id` and the effective `permissions`; ADR-0012 R19 (`docs/adr/ADR-0012-role-vocabulary.md:88`): "Clients shape navigation from the effective permissions in `GetCurrentUserContext` ... never from role names." | The gate reads `/me` (D3). |
| F4 | A permission meaning "may use Management" | None exists. `platform_admin` holds `policy-version.read` and the other policy keys (migration `0020_identity-risk-permissions.sql:36-49`), `geography.read` and `geography.manage` (`0018`:36-49), the user and role keys (`0019`:58-71); `policy-version.read` is in no household role cell and no other role's grant. | `policy-version.read` stands in (D2); gap G-MGMT-001-1. |
| F5 | The second factor and the 8-hour staff session, as the server's answer | `GET /me` declares neither (`load-access.ts` comment; FIX-SEC-004 D7). `platform/auth/src/staff-grant.ts`: every allow through a staff grant, on any route, throws `AUTH_SESSION_TOO_OLD` or `AUTH_MULTI_FACTOR_REQUIRED` unless the session is within the staff limit and has two factor kinds including an authenticator. `GET /api/v1/manage/policies` (`listPolicies`, `apps/api/src/routes/trust-risk.ts:626`, permission `policy-version.read`, a pure read returning names, owners and active version labels, never a value). | The admission's second read is `listPolicies` (D4). |
| F6 | `GET /me/permissions` (named by Primary Flow 1) | `getPermissions` requires `permission.list`, which only the `homeowner` role holds (`0019`:40-55). A staff account without the homeowner role is refused, and for one that has it the allow is through the customer grant, so the staff rules are not applied. Its list is the same platform-scope permissions `/me` returns. | Not called (D3); the deviation is recorded here. |
| F7 | The recent sign-in for power actions | `GET /me/recent-sign-in` (`confirmRecentSignIn`, `openapi.yaml:1057`): 200 within 15 minutes, `AUTH_RECENT_SIGN_IN_REQUIRED` otherwise; the homeowner precedent `apps/homeowner/src/lib/account/passkeys.ts`. Every power-action route enforces it itself. | A shell helper for later screens (D10). No screen of this row calls a power action. |
| F8 | Browser tests | `apps/operations/e2e` (Playwright over `next start`, the provider and the API stubbed with `route()`, axe). `turbo.json` `test:e2e` depends on `@fixora/operations-web#build`. Installed browsers: Chromium 1248 only (WebKit 2336 does not match Playwright 1.64.1's 2370; no Firefox). | Same form for Management (D15); the second desktop browser of OD-W8-26 cannot run here (G-MGMT-001-3). |
| F9 | The public configuration | `apps/operations/src/lib/public-config.ts` (three optional keys, documented in `.env.example` comments because the Railway rules require every listed key in the manifest). `management-web` in `deploy/railway/*.json` carries `APP_ENV`, `SERVICE_NAME`, `PUBLIC_APP_ENV`, `NEXT_TELEMETRY_DISABLED`. | Same three optional keys, commented (D12); no manifest change (OD-W8-13). |
| F10 | The Stytch import allow-list | `tests/architecture/src/lib/rules/vendor-sdk.ts:36-50` lists the three modules per web app that may name the adapter. | Three `apps/management` entries added (shared file, additive). |

## 2. Owner and lead hand-offs

None was done by this lane.

| ID | What | Who | Blocks |
| --- | --- | --- | --- |
| H-1 | OD-W8-13: hostname, Cloudflare Access, the origin in `API_CORS_ALLOWED_ORIGINS`, the provider's authorised domains, then the three public variables on `management-web` (uncommenting them in `.env.example` with the manifest change) | Owner at the lead's cue, after FIX-SEC-005 | Any live use; R-1 |
| H-2 | FIX-SEC-005 step 2 (OD-W8-28 A): extract the shared staff shell from `apps/operations` and this copy into one package and use it in both apps; the copied files are listed in section 4.1 and differ from Operations only where section 3.2 says | FIX-SEC-005 | Duplication ends |
| H-3 | FIX-SEC-005 AC-11: the provider's script-readable session cookie stays until the backend-for-frontend; this row proves only that Fixora code stores nothing (section 3.4, AC-3) | FIX-SEC-005 | R-1 |

## 3. Phase 1 plan

### 3.1 Understanding

The Management application gets the front door Operations has: one gate in the root layout, admission by two server reads, the second-factor screens, the 8-hour session refusal, in-memory drafts above the gate, a shell whose navigation follows the server's permission list, the nonce CSP and the health route. It shows no data. It is a client change plus one API integration suite that drives the same reads against the real pipeline and the real `Authorizer`.

### 3.2 Decisions

| # | Decision | Alternatives rejected |
| --- | --- | --- |
| D1 | **A copy of the Operations gate in `apps/management`, the interim state under OD-W8-28 A (adopted).** OD-W8-28 A extracts the gate, settings and draft store into one shared package; that extraction is FIX-SEC-005's primary flow step 2, built now by session A, and it rewrites `apps/operations`. Until it lands, this row carries a copy of the shell only (no review code); every copy keeps its FIX-OPSW-001 or FIX-SEC-004 reference so FIX-SEC-005 can fold both into one package (H-2). | Extract here: edits `apps/operations`, which FIX-SEC-005 owns in Wave 8, and two lanes would write the same package. A partial package for Management only: a third copy for FIX-SEC-005 to merge. |
| D2 | **Entry permission `policy-version.read`.** The client holds no role name (R19), no Management key exists (F4), and the gate must admit `platform_admin` only (OD-0012-3 "not now"). `policy-version.read` is held by `platform_admin` alone, is in no household cell, and is not among the powers OD-W8-03 B gives `ops_agent` (no policy action). A contract test pins all three, so a seed that grants it to another role (FIX-ID-009) fails here and the gate is revisited with the owner's role decision. Presentation only; the server authorises every call. | `geography.read`: an `ops_agent` holding dispatch may plausibly be given it by FIX-ID-009. A power key (`role.assign`): admission would follow a write power. A new `management.access` key: needs a migration and is FIX-ID-009's role seed (gap G-MGMT-001-1). |
| D3 | **Admission read 1 is `GET /me`**, as Operations: registered, `ACTIVE`, the entry permission in its list. **`GET /me/permissions` is not called** (F6): it would refuse a staff account without the homeowner role and, for one with it, apply no staff rule; its list is the one `/me` already returns, and R19 names `GetCurrentUserContext` as the navigation source. | Calling both: one more read that can only produce a wrong denial. |
| D4 | **Admission read 2 is `listPolicies`** (`GET /api/v1/manage/policies`), the data discarded: a staff-only read under `/manage` that the staff-grant rule covers (F5), so `AUTH_MULTI_FACTOR_REQUIRED` opens the second-factor screen and `AUTH_SESSION_TOO_OLD` signs out (FIX-SEC-004 D7, D16). It writes nothing (proved by row counts in the API suite). | A dedicated probe route (FIX-OPSW-001 H-10 alternative): a contract change for nothing the existing read does not give. `confirmRecentSignIn`: own-context `account.read`, no staff rule, and it refuses after 15 minutes. |
| D5 | **The gate states and their copy as Operations** (`not_available`, `sign_in_required`, `signed_out`, `session_expired`, `provider_unavailable`, `forbidden`, `not_registered`, `account_restricted`, `second_factor_required`, `unavailable`, `offline`, `timeout`, `rate_limited`, `unexpected`), with "Fixora management" and "administrators" in the copy. Nothing renders outside the gate, including an unknown path (the root layout wraps `not-found`). | - |
| D6 | **Second factor:** `components/second-factor.tsx` copied unchanged but for the route name (OD-W8-28). The key, recovery codes and codes stay in component state. | - |
| D7 | **Navigation:** one entry, "Management home" (`/manage`), shown for the entry permission. Each later row adds its own entry with its own permission. `/` redirects to `/manage`; the skeleton's static page is removed. | A list of future areas: promises screens that do not exist. |
| D8 | **Safe drafts (A-43):** the draft store and the person guard above the gate; cleared on sign-out, when a different or unknown person signs in after an ended session, and on a refusal of the person (`forbidden`, `not_registered`, `account_restricted`). A failure of the server or network (`unavailable`, `timeout`, `offline`) keeps the last grant, marked degraded. | - |
| D9 | **Online-only (section 11):** the shell follows `online` and `offline` events; while offline or degraded, `useShell().actionsAllowed` is false and a status notice says changes are switched off; coming back online re-asks the server (the existing re-ask) so screens refetch before enabling edits. | Waiting for a failed request to learn it is offline: a later screen could send a mutation first. |
| D10 | **Recent sign-in helper:** `lib/recent-sign-in.ts` asks `confirmRecentSignIn`; `recent` lets the caller go on; `AUTH_RECENT_SIGN_IN_REQUIRED` (or an ended session) raises the `recent_sign_in_required` notice and marks the session expired, so the gate shows the sign-in form in place with "sign in again to confirm it is you", what was typed survives (D8) and the caller asks again after; any other failure is its state. The server still enforces the 15 minutes on every power route. | A step-up screen per later row: three copies. Building it into a power action now: no power action is in scope. |
| D11 | **Headers and CSP as Operations** without the evidence origin: nonce `script-src` with `'strict-dynamic'`, `frame-ancestors 'none'`, `connect-src` the API origin and the provider's, `Cache-Control: no-store`, `noindex`; `/health` loads the configuration and answers 503 `misconfigured` on a bad one (the FIX-OPSW-001 deviation from FIX-OBS-001 D7, already noted in `scripts/railway/smoke.mjs` for Operations). | - |
| D12 | **Configuration:** `managementPublicSection` with `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER` (`none`, `fixture` in development only, `stytch`) and `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`, all optional and documented in `.env.example` comments; absent means "sign-in is not available" and nothing is called. No manifest change, no sealed value (OD-W8-13). | - |
| D13 | **Reporting (OD-W8-26 A):** the redacting reporter, console in development and silent when deployed; errors only (`access_denied`, `access_check_failed`, `sign_in_failed`, `second_factor_failed`, `session_limit_reached`), the funnel names of the second factor; specification section 15 names no event for the shell. | - |
| D14 | **Staff session request:** 8 hours (`STAFF_SESSION_MINUTES`), the email code only, `createUsers: false` (FIX-SEC-004 D14). | - |
| D15 | **Tests:** unit and component tests in Node (no DOM library, the FIX-OPSW-001 form); a source scan; a seed contract test; one API integration suite over the real pipeline and `Authorizer` for the two admission reads (the unmocked end of the journey); Playwright over `next start` of the built app with the provider and API stubbed by `route()` (the FIX-OPSW-001 form) on port 5850, axe on every screen state reached. | The shared `tests/e2e` harness: composes the customer apps only, and a staff session with two factors is not a harness profile. |

### 3.3 Operations called

`getCurrentUserContext` and `listPolicies` (admission, `lib/load-access.ts`), `confirmRecentSignIn` (`lib/recent-sign-in.ts`). Nothing else; a source scan enforces it.

### 3.4 Acceptance criteria to tests

| AC | Test |
| --- | --- |
| AC-1a: a non-staff account is refused | `e2e/specs/shell.spec.ts` "a /me without the entry permission is refused"; `src/lib/access.test.ts` (`decideContext`); `apps/api/src/mgmt-admission.integration.test.ts` "a homeowner is refused by the second read" |
| AC-1b: an account without a second factor is refused | `e2e/specs/second-factor.spec.ts` "one factor: the second-factor screen, never the shell"; `src/lib/load-access.test.ts`; API suite "one factor: AUTH_MULTI_FACTOR_REQUIRED" |
| AC-1c: a session older than the staff limit is refused | `e2e/specs/second-factor.spec.ts` "a session past 8 hours signs out and says why"; `src/lib/session-limit.test.ts`; API suite "too old: AUTH_SESSION_TOO_OLD" |
| AC-2: nothing renders outside the gate, including an unknown path | `e2e/specs/shell.spec.ts` "signed out: every path is the sign-in screen, and no request reaches the API"; `src/components/access-gate.test.tsx`; `src/lib/source-scan.test.ts` (pages are client components without data) |
| AC-3: no secret, session or permission list in browser storage | `e2e/specs/storage.spec.ts` (after sign-in, enrolment and sign-out: no local, session or IndexedDB entry and no script-readable cookie written by Fixora code holds the permission list, the TOTP key, a recovery code or the bearer; the provider's own entries are named and left to FIX-SEC-005 AC-11, H-3); `src/lib/source-scan.test.ts` (no storage API outside the provider hand-over) |
| Gate states, drafts, degraded, offline, recent sign-in | `gate.test.ts`, `drafts.test.ts`, `person-guard.test.ts`, `app-context.test.tsx`, `shell-frame.test.tsx`, `recent-sign-in.test.ts`, `e2e/specs/shell.spec.ts` "offline switches actions off" |
| Headers, health, configuration | `security-headers.test.ts`, `proxy.test.ts`, `health/route.test.ts`, `settings.test.ts`, `sign-in-provider.test.ts`, `shell.spec.ts` CSP test |
| The entry permission and the operations against the seed and contract | `src/lib/seed.contract.test.ts` |

### 3.5 Break-by-hand plan

Commit before each break and restore after.

1. `decideContext` admits without the entry permission: the access unit test and the e2e "refused" test fail.
2. `loadAccess` skips the second read: `load-access.test.ts` and the e2e one-factor test fail.
3. `guardSessionLimit` does not sign out: `session-limit.test.ts` and the e2e 8-hour test fail.
4. The gate renders children for a non-shell outcome: `access-gate.test.tsx` and the e2e unknown-path test fail.
5. The draft store writes to `sessionStorage`: the source scan and `storage.spec.ts` fail.
6. Change the entry permission to a key a customer role holds (`permission.list`): the seed contract test fails.

### 3.6 Open decisions and gaps

- **G-MGMT-001-1 (engineering):** no permission key means "may use Management"; `policy-version.read` stands in (D2). A dedicated key, if wanted, is seeded with FIX-ID-009's staff roles (a migration) and is a one-line change in `src/lib/access.ts`.
- **G-MGMT-001-2 (engineering):** the shell is a copy of the Operations shell, the interim state under OD-W8-28 A, until FIX-SEC-005 step 2 extracts the shared package (H-2).
- **G-MGMT-001-3 (engineering):** OD-W8-26 A asks for Chromium plus one other desktop browser. Only Chromium is installed here and CI installs Chromium only; a second browser project is FIX-MGMT-015's baseline (or a CI-minutes decision for the lead).
- OD-W8-13 (owner actions) and rule R-1 stand. No founder, legal or commercial value is used or invented.

### 3.7 Out of scope

Every Management screen beyond the empty home, the backend-for-frontend and edge access (FIX-SEC-005), hostnames and Access policies (OD-W8-13), a step-up use by a power action (the first power-action row), analytics beyond the reporter, a second desktop browser.

## 4. Phase 2 record

### 4.1 Built

- **`apps/management`** (all new but `README.md`, `.env.example`, `next.config.ts`, `package.json`, `tsconfig.json`, `src/app/layout.tsx`, `src/app/health/route.ts`; the skeleton's `src/app/page.tsx` is removed). Copied from `apps/operations` with the changes of section 3.2: `src/proxy.ts`; `src/app/{layout,error,global-error}.tsx`, `globals.css` (the review-screen rules dropped), `health/route.ts`, `manage/page.tsx` (new, no data); `src/components/{access-gate,second-factor,session-notice,shell-frame,sign-in-form,sign-out-button,state-view}.tsx`; `src/lib/{access,gate,load-access,use-access,app-context,shell-context,drafts,person-guard,notices,reporting,security-headers,session-limit,settings,server-settings,public-config,sign-in-provider,test-services}`; new `src/lib/recent-sign-in.ts`. `e2e/playwright.config.ts` (ports 5850 and 5851), `e2e/fixtures.ts` (the provider and API stubs, plus `axe`), `e2e/specs/{shell,second-factor,storage}.spec.ts`.
- **Tests:** 21 unit, component and contract files (227 tests) in `apps/management/src` (the Operations ones adapted, plus `recent-sign-in.test.ts`, `shell-frame.test.tsx`, `session-notice.test.tsx`); 21 browser tests; `apps/api/src/mgmt-admission.integration.test.ts` (6 tests over the real pipeline, PostgreSQL and `Authorizer`).
- **Shared files (additive):** `tests/architecture/src/lib/rules/vendor-sdk.ts` (three `apps/management` modules may name the adapter), `turbo.json` (`test:e2e` depends on `@fixora/management-web#build`), `pnpm-lock.yaml` (the app's new workspace and catalog dependencies, all already in the store), `docs/execution/wave-8/founder-decisions-needed.md` (G-MGMT-001-1 to 3), `docs/03-apps/management-app-specification.md` (dated amendment M-1 to M-4).
- **Not touched:** `apps/operations`, `apps/api` routes and composition, `platform/auth`, `platform/security/edge/baseline.json`, the manifests, `contracts/` (no contract change), `platform/database/migrations` (no migration), `docs/progress/`.

### 4.2 Findings made while building

- `confirmRecentSignIn` answers `AUTH_RECENT_SIGN_IN_REQUIRED` with status 401, which the shared `classifyFailure` reads as `session_expired`; the session controller's renewal would therefore restore the session and resend once. Renewing does not make a sign-in recent, so `recent-sign-in.ts` excludes that code from the renewal (test "no renewal and no resend"). The shared mapping is not changed (FIX-OPSW-001 M-3).
- A missing second factor and a session past 8 hours are also `session_expired` in the shared mapping; the recent sign-in helper returns them as failures, not a step-up, because signing in again over the same session cures neither.
- The recent sign-in notice is dismissed when the person is signed in or out again (`app-context.tsx`), so it never shows on a later, unrelated ended session.
- Going offline while the shell is shown makes the browser log a failed request (provider or prefetch); the offline browser test declares that console error.

### 4.3 Gaps stated plainly

- Live was not verified: no hostname, no provider configuration, no backend-for-frontend (rule R-1, OD-W8-13, FIX-SEC-005).
- AC-3 is proven for Fixora code. The provider's SDK keeps its own `stytch_sdk_state_` entry and session cookies script-readable until FIX-SEC-005 (H-3); the storage test names them and fails on anything else.
- No screen uses the recent sign-in helper yet; it is proven by unit tests with the real client and session controller and, at the server end, by the API suite.
- Chromium only (G-MGMT-001-3).

### 4.4 Break by hand (after commit `9a0b4d99`; each restored with `git checkout`)

| # | Break | Failed |
| --- | --- | --- |
| 1 | `decideContext` admits without the entry permission | `access.test.ts` (3 tests); e2e "AC-1a: a /me without the entry permission" |
| 2 | `loadAccess` returns after `/me` (no staff read) | `load-access.test.ts` (6); e2e "AC-1b: one factor" |
| 3 | `guardSessionLimit` does not sign out | `session-limit.test.ts` (2); e2e "AC-1c: a session past the staff limit" |
| 4 | `GateView` renders `children` on a screen outcome | `access-gate.test.tsx` (23); e2e "AC-2: signed out, every path" |
| 5 | `useAccess` writes the permission list to `sessionStorage` | `source-scan.test.ts` (1); e2e "AC-3" |
| 6 | Entry permission `permission.list` (a homeowner key) | `seed.contract.test.ts` (4) |
| 7 | `actionsAllowed` ignores offline | `shell-frame.test.tsx` (2) |
| 8 | Step-up does not end the session | `recent-sign-in.test.ts` (1) |

The API suite was not broken by hand: it proves server behaviour this row does not change.

### 4.5 Battery (2026-11-28, on this machine, shared CPU)

`pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:architecture` (34 tests), `pnpm contracts:validate`, `pnpm test:contract`, `pnpm events:validate`, `pnpm db:validate`, `node scripts/engineering-control/check-planning-docs.mjs` (180 files): all passed. `pnpm test`: 81 of 83 tasks passed; `@fixora/domain-marketplace-fulfillment` and `@fixora/worker` timed out under load (load average above 120) and passed alone (333 and 95 tests); neither is touched by this row. `apps/management`: 227 unit tests, 21 browser tests (Chromium). `apps/api/src/mgmt-admission.integration.test.ts` through the slot script: 6 of 6 passed (a first run timed out in its set-up hook under load; the second, with a longer hook timeout, passed). The whole-repository integration suite was not run locally (lane rule); CI is the full gate.

### 4.6 Review fix round (independent review of `568c30a2`, verdict accept)

- **D-1:** `mgmt-admission.integration.test.ts` reads the migrated database for every role and household role holding the entry key and asserts exactly `platform_admin` and none, so a grant written in a form the text scan of `seed.contract.test.ts` misses (mutation M8c) fails.
- **D-2:** what an access answer does is now `afterAccessAnswer()` in `lib/use-access.ts`, unit tested in `use-access.test.ts`: a refusal of the person clears the drafts, the transient and staff-rule denials keep them (mutation M12).
- **D-3:** the shell writes `data-actions="on|off"` around the screens (the value of `actionsAllowed`), and the offline browser test reads it before, during and after offline (mutation M7).
- **D-5:** the wording of D1, G-MGMT-001-2 and the README: OD-W8-28 A is adopted; this copy is the interim state under A, and FIX-SEC-005 step 2 does the extraction.

## Dated note (2026-12-30): where rule R-1 is said on the screen

By `docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`, statement 4, "Test version: do not use with real data" stands once, small, on the sign-in page and under "About this app" at the end of every page, no longer at the top of the pages of work. Both apps take it from `packages/staff-shell/src/about-app.tsx`. Rule R-1 itself is unchanged.
