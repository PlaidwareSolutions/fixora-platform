# FIX-TECH-001 - Implementation Record

**Requirement:** `docs/requirements/wave-3/FIX-TECH-001.md` (technician authentication and context; Wave 3, sequence 11, P0; owner `client/technician`; dependencies FIX-HO-001, FIX-SUP-002, FIX-ID-005, FIX-ID-007, ADR-0013, ADR-0014 all merged). Review tier **HIGH** (authentication).
**Branch:** `req/FIX-TECH-001-technician-auth`, worktree `/Users/nawaz/projects/fixora-tech1`. The sibling lane FIX-CON-001 (`apps/contractor`) merges first; this branch merges `origin/main` afterwards and resolves overlap in the shared files listed in 1.6.

## 1. Phase 1 plan

### 1.1 Understanding

`apps/technician` is a Wave 0 skeleton (one static page, no dependencies). This requirement gives it the front door FIX-HO-001 gave the homeowner app: sign-in on `@fixora/auth-client`, a request-time public configuration, a security-header proxy, the shared state views, and one authenticated screen, the **technician context**: who the signed-in person is as a technician, which contractor company they work under, and the onboarding status the server reports. Everything shown is read from the server through `@fixora/api-client`; the client decides nothing (Client Standard sections 6 and 21; the requirement's "Policy Decisions: none in the client").

The server half exists. The technician self routes of FIX-SUP-002 and the organization reads of FIX-ID-007 give everything the shell needs:

| Need | Operation (existing) | Permission (migration 0032 / 0030s) |
|---|---|---|
| organizations I belong to | `getOrganizationMemberships` | `organization-membership.list` |
| my technician record in an organization | `getMyTechnician` | `technician.self.read` (organization scope) |
| the company's name | `getContractor` | `contractor.read` (held by the `technician` role) |

### 1.2 Mismatches and limits found

- **M1. The requirement's second acceptance criterion, "a blocked technician sees why, by reason code", cannot be met in full with today's routes.** The `technician` role holds exactly three self keys plus `contractor.read` (migration `0032`). The reason codes live behind `technician.eligibility.read` (`getTechnicianEligibility`, `reason_codes`) and credential status behind `credential.read` (`listTechnicianCredentials`); both are administrator keys of the organization, and the technician role is deliberately not granted them (FIX-SUP-002 D9: "The technician role holds only the three `technician.self.*` keys"). The "credential alerts" of Primary Flow 2 need the same read. **No new route is added in this lane** (instruction: record it and stop). **Hand-off H-1 (to a Supply requirement, with Identity seed):** a self-scoped read of the technician's own eligibility reason codes and credential statuses (for example `getMyTechnicianEligibility` and `listMyTechnicianCredentials`, permissions `technician.self.eligibility.read` and `technician.self.credential.read`). **What this lane does instead:** it shows the one reason the server does return, the technician **status** by its closed code (`REJECTED`, `SUSPENDED`, `INACTIVE`, and the pending onboarding steps), with a fixed explanation per code and the instruction to contact the contractor company or Fixora. AC-2 is therefore **partially met** (the status code is the server's closed value; the reason codes behind a suspension or rejection are not available), and the credential alerts are **not built**. Both are recorded in the completion section.
- **M2. "Who they are".** The technician record never carries the person (`TechnicianResponse`: "The person's user id is never part of it") and `GET /me` carries no name or email. The context therefore shows the technician reference (the id's first eight characters, for support), the company name and the status. No name is invented or taken from the identity provider's session.
- **M3. Finding "my" technician record needs the organization id.** `getMyTechnician` is addressed by contractor id. The client takes the ids from `getOrganizationMemberships` (documented "for navigation only, never authority"). The client does **not** compare role keys to decide which organization is a technician one (ADR-0012 R10; architecture rule `ARCH_ROLE_LITERAL_COMPARISON` guards the names `role`/`roles`; comparing `role_keys` would evade the rule, not obey it). It asks `getMyTechnician` for every organization and lets the server answer: 200 is a profile; 403 or 404 (not a technician there, or no claimed slot) is "no profile in that organization". Any other failure (outage, expiry, timeout) is an error state, never "no profile". Residual cost: a person who is only an administrator in some organization produces one refused self read per such organization; the number is the person's organization count (small). Hand-off H-2 (optional, to Supply/Identity): a single `getMyTechnicians` read would remove the probing.
- **M4. Invited but not yet claimed.** A technician whose slot has not been claimed (`createTechnicianProfile`, FIX-SUP-002 D8) has no record answering `getMyTechnician` (404). The claim screen belongs to the onboarding journey (FIX-VS-003 browser part / later Technician requirements), not to this shell. This lane shows the "no technician profile" state for it, with copy that says what to do (ask the contractor company), and builds no claim action.
- **M5. Session length (the decision ADR-0014's 2026-11-07 amendment, item 4, handed to this plan).** ADR-0014 says technician routes (12 hours) "are decided when FIX-TECH-001 is planned". **Decision:** the 12-hour value stands; its source is OD-HO-001-04 item 7 (founder), not invented here. The technician composition requests it: `sessionMinutes` 720 becomes `session_duration_minutes` at the provider. **That is all it is.** The value is only what this client asks for; the Stytch project maximum is 30 days, the technician self routes declare **no `sessionAge`** (`SESSION_AGE_RULES` in `platform/auth/src/recent.ts` holds only staff), and a 30-day homeowner-web token therefore passes every technician route. **Server enforcement of 12 hours does not exist yet.** Hand-off **H-4** below. Proven client-side by a unit test that fails when the constant changes.
- **M6. Sign-in methods offered.** Only methods with a screen that works end to end here may be offered (FIX-HO-021 D9, the `OFFERED_SCREENS` test). This app has the sign-in screen only: **email code** is offered (a complete flow on `/sign-in`); password (needs sign-up, forgot and reset screens) and passkey (needs the registration screen) are not, nor Google/Apple (OD-HO-021-01). Offering them later is the screens plus one line. No new auth surface is created: the same `@fixora/auth-client` provider port and Stytch adapter, public token only. The fixture adapter is offered only in development.
- **M7. No step-up surface.** The requirement marks no technician action as needing recent sign-in (ADR-0014). This shell has no mutation, so no recent-sign-in check is built.
- **M8. Vendor boundary.** The composition module and the two configuration modules name the identity vendor, like the homeowner app; they are added to the allow list of `ARCH_VENDOR_SDK_SINGLE_MODULE` (shared file, one test-owned list).

### 1.3 Decisions

All are product mechanics adopted under the owner's rule of 2026-11-03 (recommended option, report). None sets a founder, legal or commercial value.

1. **D1. Structure mirrors `apps/homeowner`** (same file names where the concern is the same): `proxy.ts` (nonce CSP, `no-store`), `lib/{settings,public-config,server-settings,sign-in-provider,app-context,use-load,routes,security-headers,notices,reporting}.ts`, `components/{app-shell,protected,state-view,session-notice,sign-in-methods}`. Copied rather than shared: widening `packages/*` is out of this lane's scope, and the homeowner modules carry homeowner-only parts (capture, geography, passkeys) that do not belong here. The duplication is recorded as follow-up F-1 (extract a `client-shell` package once a third client needs it).
2. **D2. Public configuration** `technician` section: `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER` (`none|fixture|stytch`), `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`. No storage origin (no uploads here). Read by the server per request, passed to the browser as props; no `NEXT_PUBLIC_*`; the fixture provider refused outside development.
3. **D3. Routes:** `/` (entry; a signed-in person goes to `/home`), `/sign-in`, `/home` (the technician context, protected), `/health` (existing). Signed-out access to `/home` remembers the path and redirects to `/sign-in`; after the person's own sign-out the next visit lands on `/` (the homeowner behaviour, reused).
4. **D4. The context derivation is one pure async function** (`lib/context.ts`, `loadTechnicianContext(api, correlationId)`), tested without a browser: memberships, then per organization `getMyTechnician` and, on success, `getContractor`. Result: `{ kind: 'profiles', profiles }` or `{ kind: 'none' }`, or the first non-skippable API failure as an `ApiResult` failure, so `useLoad` shows the shared state view, renews an expired credential once and re-runs after an in-place sign-in. A failed company-name read does not hide the profile: the card says the name is not available (the server's `contractor_id` stays the reference).
5. **D5. Several organizations:** one card per profile, in the server's membership order; nothing is chosen on the person's behalf.
6. **D6. Status presentation** (`lib/status-copy.ts`): a closed table from each server status to a heading, a one-sentence meaning and a tone (`progress`, `ready`, `blocked`), plus the onboarding sequence in the order the contract lists them. It is display copy over the server's value; unknown future values render as "Status not recognised" with the raw code. `TRAINING_PENDING` and `SANDBOX_TEST` carry no content description (OD-W3-10 is open): the copy says the step exists and its content is not available yet, and invents nothing. A blocked status shows its closed code as text, not by colour alone.
7. **D7. Accessibility baseline:** skip link, landmarks, one `h1` per page, visible focus, 44px targets, state regions with `role` and `aria-live`, status never by colour alone; axe (WCAG 2.2 AA tags) clean on every screen state in the e2e suite.
8. **D8. Session length** `TECHNICIAN_SESSION_MINUTES = 12 * 60` (M5).
9. **D9. Reporting:** the redacting reporter, funnel events `sign_in_started`, `sign_in_completed`, `technician_context_viewed` (names only), error `load_failed` with state and correlation id. No id, name or email in a report.

### 1.4 Critique of this plan

- AC-2 is only partly satisfiable and the credential alerts are missing; that is a server gap (H-1), stated rather than papered over with an administrator route (which the client must not call: a technician would get 403s, and granting the key is a role change).
- Probing every organization (M3) is chosen over a role-key comparison to keep authority on the server. A cap is not added: an organization count is bounded by what the person belongs to.
- Copying homeowner modules costs duplication; extraction would widen shared packages mid-flight with the sibling lane also copying. Deferred (F-1).
- The e2e suite uses the real fixture sign-in and the real API composition for the sign-in, signed-out redirect and "no technician profile" paths (a registered homeowner has no organizations), and a mocked API origin for the profile states the E2E authorizer cannot seed (the `ho-003-mocked` precedent). The role-scoped happy path against real Supply data is part of FIX-VS-003's browser half; the mock proves the screen, not the server.
- Dependencies: the technician app gains `@fixora/api-client`, `@fixora/auth-client`, `@fixora/platform-config`, `vitest` and `@fixora/test-utils` (workspace packages and catalog entries already in the lockfile).

### 1.5 Acceptance criteria mapped to tests

| Criterion | Test |
|---|---|
| A signed-in technician sees their own status | unit: `context.test.ts` (profile with company name; status as the server sent it); e2e `tech-001-context.spec.ts` (mocked profile shows company, status and meaning) |
| A blocked technician sees why, by reason code | unit: `status-copy.test.ts` (every contract status has copy; blocked statuses are `blocked` and name their closed code); e2e (a `SUSPENDED` and a `REJECTED` profile show the code). **Partial: eligibility reason codes need H-1.** |
| Signed-out access redirects to sign-in | e2e: `/home` with no session goes to `/sign-in` and makes no API call |
| No profile is a state, not an error, with no probing | unit: all organizations answering 403/404 gives `none`; e2e: real API, registered principal with no organization sees "no technician profile", and the only API calls are the two self reads |
| Only self routes are used | unit: the set of operation ids the derivation may call is exactly `getOrganizationMemberships`, `getMyTechnician`, `getContractor`; source scan test fails if any other `api.call(` id appears in `apps/technician/src` |
| Failures are not "no profile" | unit: a 503 on a self read is an error; a 401 is the expired state |
| Session 12 hours | unit: `sign-in-provider.test.ts` |
| Only offered methods have a screen; fixture only in development | unit: `sign-in-provider.test.ts` (the refusals are at lines 68-108) |
| Security headers, nonce CSP, no storage origin | unit: `security-headers.test.ts`, `proxy.test.ts` |
| Sign-out | e2e: sign out returns to the entry screen and a later `/home` redirects to sign-in |
| Accessibility baseline | e2e: axe on sign-in, no-profile, profile and error states |

Each key rule is broken by hand once and the named test must fail (3.3).

### 1.6 Files expected to change

New in `apps/technician/src/**` (app, components, lib, tests), `apps/technician/{package.json,.env.example,README.md,vitest.config.ts}`. Shared files touched, kept to the minimum:

- `pnpm-lock.yaml` (the new workspace dependencies of the technician app only).
- `tests/e2e/src/harness/ports.ts`, `servers.ts`, `src/playwright.config.ts` (a technician web server and a Playwright project with its own `baseURL` and `testMatch`) and `tests/e2e/src/specs/tech-001-*.spec.ts` and `harness/technician-fixtures.ts`.
- `turbo.json` (`@fixora/technician-web#build` in the `test:e2e` dependencies; `E2E_WEB_TECHNICIAN_PORT` pass-through).
- `deploy/railway/development.json` and `staging.json` (technician-web: `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER`, sealed `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`, the same pattern as homeowner-web; found when `workspace:test` failed because the new `.env.example` keys had to be set or sealed in the manifest) and `scripts/railway/manifest.test.mjs` (the Staging API origin rule now covers technician-web). Nothing is applied to Railway by this lane.
- `tests/architecture/src/lib/rules/vendor-sdk.ts` (three technician modules in the allow list).

No change to `apps/api`, `packages/*`, `contracts/*`, `apps/contractor` or any domain.

## 2. Hand-offs, owner actions, follow-ups

- **H-1 (owner: a new Supply requirement in Wave 3, or an amendment to FIX-VS-003's server part; recommended by the reviewer, to be chosen by the lead):** technician self reads of eligibility reason codes and credential status (M1), `getMyTechnicianEligibility` and `listMyTechnicianCredentials`. The Identity seed is a new migration that inserts permissions `technician.self.eligibility.read` and `technician.self.credential.read` (organization-typed) and grants them to the `technician` role in `identity.role_permissions`, in the shape of `0032_identity-supply-permissions.sql`. Needed for AC-2 in full and for the credential alerts. AC-2 is **[~] partial** and must not be closed by the reconciliation until H-1 lands (a `test.todo` for the reason-code display marks it).
- **H-2 (optional, Supply/Identity):** one self read that lists the caller's technician records across organizations (M3).
- **H-3 (owner, per environment):** the technician origin is already in `API_CORS_ALLOWED_ORIGINS`. Steps in order: (1) add the technician origin as an authorised domain in the Stytch Test environments, or email-code sign-in is refused from it; (2) seal `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` on `technician-web`; **then** (3) flip `PUBLIC_AUTH_PROVIDER` from `none` to `stytch` in the manifest and apply. The manifests ship `none` (the FIX-HO-001 precedent) so an apply cannot take the app from skeleton to an error on every route. Not done in this lane.
- **H-4 (CLOSED 2026-11-09, founder round 10 decision 3):** the `technician` session-age rule (12 hours, OD-HO-001-04 item 7) is declared on the three technician self routes and enforced by the pipeline; ADR-0014 carries the dated note. Built in `docs/implementation/technician-session-age-plan.md`. The statements in M5 and section 3.4 that the server does not enforce it were true when written and are superseded by that plan.
- **F-1:** extract the duplicated client shell modules into a shared package once a third client needs them.
- **F-2:** password, passkey and the claim-your-profile screens are separate requirements.

## 3. Implementation record

### 3.1 What was built

`apps/technician`: request-time public configuration (`public-config`, `server-settings`, `settings`), the nonce-CSP `proxy`, the provider composition (`sign-in-provider`, 12-hour session, email code only, fixture in development), app services and session hooks (`app-context`), `useLoad`, the redacting reporter, the context derivation (`lib/context.ts`), status copy (`lib/status-copy.ts`), the shared state view, `Protected` guard, shell with skip link and sign-out, and the routes `/`, `/sign-in`, `/home`. Tests: 30 unit tests in 6 files (context derivation, status copy against the contract, provider composition and session length, headers, proxy matcher, source scans); `tests/e2e/src/specs/tech-001-context.spec.ts` (10 browser tests, own Playwright project `technician` on port 3103).

### 3.2 Deviations from the plan

- None in design. One addition found by the suite: the Railway manifests and their test (1.6).
- The sign-in screen needed no new copy beyond the homeowner's; password, passkey and OAuth controls were removed from the copied component rather than hidden.

### 3.3 Break-by-hand (each restored with `git checkout`)

| Rule broken | How | Test that failed |
|---|---|---|
| A failure is never "no profile" | `continue` on any failed self read | `context.test.ts`: outage, lost connection and expired session cases (3 failed) |
| Session is 12 hours | constant set to 30 days | `sign-in-provider.test.ts`: "is 12 hours, and that is what the provider is asked for" |
| Signed-out access redirects | `Protected` removed from `/home` | `tech-001-context.spec.ts`: AC-3 signed-out redirect |

### 3.4 Not run / not done

- Credential alerts and eligibility reason codes (H-1); AC-2 is **[~] partial** and must not be closed by reconciliation.
- Server enforcement of the 12-hour technician session (H-4): not done in this requirement; closed afterwards by `docs/implementation/technician-session-age-plan.md`.
- No real-data technician in the browser (the E2E authorizer cannot seed a Supply technician): the profile states are proven against a mocked API origin; FIX-VS-003's browser half owns the real journey.
- No live identity-provider run, no Railway/Cloudflare/Staging action.

### 3.5 Reviews and completion evidence

- **Independent HIGH review (authentication): CHANGES REQUIRED**, two majors and four minors. M-1: the 12-hour session decision ADR-0014 handed to this plan was not recorded and M5 overstated server enforcement; M-2: the Railway manifests flipped the provider to `stytch` before the token was sealed; minors m-1 to m-4 (H-1 owner, H-3 stale and incomplete, a wrong test citation, a missing reporter test). All fixed at `0af35f16`. The lead read passed; the reviewer's expected verdict is ACCEPTED WITH NOTES.
- **Security review: clean.** Bundle scanned, the reporter cannot leak, the fixture provider is refused server-side outside development.
- **AC-2 stays [~] partial.** The reconciliation must not close it: eligibility reason codes and credential alerts need hand-off H-1. Server enforcement of the 12-hour session is H-4.
- **Resync:** `origin/main` (FIX-CON-001, merge `4fb283ed`) merged; conflicts in `deploy/railway/README.md`, `scripts/railway/manifest.test.mjs`, `tests/architecture/src/lib/rules/vendor-sdk.ts`, `tests/e2e/src/harness/{index,servers}.ts` and `turbo.json` resolved by keeping both sides (the Staging API origin rule now covers homeowner-web, technician-web and contractor-web); `pnpm-lock.yaml` auto-merged and `pnpm install` was clean.
- **Coverage:** pre-flight plus the CI gate on the exact head (owner decision 2026-11-08).
