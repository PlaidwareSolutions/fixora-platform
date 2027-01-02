# FIX-SEC-004 - Staff sign-in hardening: multi-factor, session age and backend-for-frontend

**Status:** DONE (Parts 1 and 3, PR #242, 2026-11-08; Part 2 is the owner's and not done; Part 4 is its own pull request, not built; rule R-1 stands)  
**Wave:** 2 - Diagnosis (a security requirement carried into the Diagnosis wave; added by the founder's decision of 2026-11-07, round 7 item 1; delivered before the invited beta and before any staff use of real data)  
**Sequence:** 21 of 21 (it is a gate on going live, not a Diagnosis row; it merges before the invited beta, and FIX-VS-002 does not depend on it)  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** none written. Customer & Identity (`GetCurrentUserContext`, staff roles; read only); the authentication port in `platform/auth` and the Stytch sign-in adapter  
**Client applications:** Operations (`apps/operations`, Railway service `operations-web`)  
**Dependencies:** FIX-HO-001, FIX-ID-005, FIX-SEC-002, FIX-OPSW-001, FIX-OPSW-005, ADR-0013 (amended 2026-11-07), ADR-0014 (amended 2026-11-07)  
**Review tier:** HIGH (authentication, staff authorisation, session handling). `/security-review` is required before each pull request is marked ready.  
**Required reading:** `docs/requirements/wave-2/FIX-OPSW-001.md` and `docs/implementation/FIX-OPSW-001-plan.md` (hand-offs H-3, H-5a, H-5b, H-5c, H-7, H-10, M-1, M5, M6, rule R-1); `docs/requirements/wave-2/FIX-OPSW-005.md` and `docs/implementation/FIX-OPSW-005-plan.md` (M-5, M-6, H-5a to H-5c, H-10); ADR-0012 (R8, R9, R11, R12, R16, R17), ADR-0013 and ADR-0014 with their amendments of 2026-11-07; `docs/01-business/founder-decisions/OD-HO-001-04-identity-provider.md` (decisions 4 to 7); `platform/auth/` (verdict, principal, `requiredFactors`, `recentAuthentication`); `packages/auth-client/README.md`; `apps/operations/README.md`; `platform/security/README.md` and `platform/security/edge/baseline.json` (OD-SEC-002-06 and OD-SEC-002-07); Operations App Specification (sections 5, 14 to 17, 20, 21, 24); Architecture Constitution (sections 3, 14, 16, 20, 23, 31, 33); Initial Deployment Specification (edge, CORS and session sections); `docs/execution/wave-2/founder-decisions-needed.md` (OD-OPSW-001-01 to -06, section 1 for rounds 6 and 7)

**Early start (analysis, not an approval):** Part 1 can start as soon as a slot is free: it changes `platform/auth`, `apps/api` and the contract, and nothing a Diagnosis row owns. The founder ordered staff multi-factor built next (round 6, item 1). The owner has not approved any other start.

## Business Objective

Make it true, on the server, that a Fixora staff member can use the review tools only with a second factor and only within the first 8 hours of a session, and that the staff session is not readable by page scripts. Today none of the three holds: no production route declares `requiredFactors: 'multi'`; a staff account can hold a 30-day session made in the homeowner application, which breaks OD-HO-001-04 item 7; and the staff session travels as script-readable cookies (ADR-0013 option A). FIX-OPSW-005 is merged but must not go live (rule R-1). This requirement removes the reasons.

## The founder's decisions this requirement carries out (round 6, 2026-11-07)

1. **OD-OPSW-001-03.** Staff multi-factor is built next, **in this order, which is fixed:** (1) server enforcement on every staff route, (2) the TOTP setting in the identity provider project (an owner action at the lead's cue), (3) the enrolment and challenge screens.
2. **OD-OPSW-001-04, option (a).** The 8-hour staff session is a server-side session-age check beside `requiredFactors` in the API pipeline, in one Stytch project. It needs the amendment of ADR-0014 recorded on 2026-11-07 (the session start time on the verdict).
3. **OD-OPSW-001-05, option C.** The staff session transport is a backend-for-frontend for the staff consoles, recorded against ADR-0013 (amendment of 2026-11-07).

## Fixed order and rule R-1

The order of the parts is fixed and each part is its own pull request, merged in this order: **Part 1 (enforcement), Part 2 (the TOTP setting), Part 3 (screens), Part 4 (backend-for-frontend).** Part 1 comes first because it is the control; the setting and the screens only let a person satisfy it.

**Rule R-1 (FIX-OPSW-001 plan) stands until all four parts are done.** `operations-web` must not go live, no staff member may use real data in it, and the provider configuration on `operations-web` (FIX-OPSW-001 hand-off H-3) must not be applied, until Parts 1 to 4 are merged, the setting of Part 2 is on in the environment, and the live proof of AC-14 is recorded. Between Part 1 and Part 3 a staff member cannot pass a route that declares `requiredFactors: 'multi'`, because there is no way yet to enrol a factor. That is the intended fail-closed state: R-1 already forbids any use of real data in that window, so nobody loses work they were allowed to do. Part 1 does not lift R-1 by itself, and neither does any later part alone.

## The problem, as found by FIX-OPSW-001 and FIX-OPSW-005

1. **No production route enforces staff multi-factor.** ADR-0014 decision 3 built the mechanism (`access.requiredFactors: 'multi'`, `AUTH_MULTI_FACTOR_REQUIRED`, the adapter maps `totp`), but `grep requiredFactors apps/api/src` finds only the pipeline, the router, the error catalog and tests (FIX-OPSW-001 M5, FIX-OPSW-005 M-5).
2. **Declaring it early would lock reviewers out.** The authentication port has no TOTP call and the Stytch TOTP setting is off (FIX-OPSW-001 M6). The shell recognises the server's answer but cannot create the second factor.
3. **The gate cannot learn the answer.** `GET /me` declares no `requiredFactors`, and must not (it is open to every status). The first staff-only route that declares it is where the shell learns `AUTH_MULTI_FACTOR_REQUIRED` (hand-off H-10).
4. **A 30-day session can be a staff session.** A staff account is an ordinary account (OD-HO-001-04 item 4); a session started in the homeowner application lasts 30 days. The verdict carries no session start time (ADR-0014 as accepted).
5. **The session is script-readable.** The embedded SDK keeps `stytch_session` and `stytch_session_jwt` where page scripts can read them. For an 8-hour staff session with access to protected evidence that is a larger exposure than a homeowner's; ADR-0013 said to revisit it for the staff consoles at the latest when they ship.
6. **`loginOrCreate` creates a provider user for any visitor** who reaches the staff sign-in form (FIX-OPSW-001 M-1). Fixora admits nobody, but the provider user exists.

## User / Actor

A Fixora staff member (the roles of ADR-0012 R12 and the staff kinds of R8) using the operations console. An engineer or the owner for Part 2. The API pipeline as enforcer.

## Preconditions

- FIX-OPSW-001 and FIX-OPSW-005 are DONE on `main` (they are, 2026-11-06 and 2026-11-07).
- Part 2 needs Part 1 merged and the lead's cue; Part 3 needs Part 2 done in at least Development; Part 4 needs Part 3 merged.
- For anything live: the sealed Stytch variables of OD-HO-001-03 and the dashboard setting of Part 2. Until then every criterion is proved on the test provider and the live proof is recorded as not done.

## Trigger

The lead names this requirement (the founder ordered it on 2026-11-07). Part 2 starts when the lead gives the owner the cue.

## Primary Flow

### Part 1 - Server enforcement (hand-offs H-5a and H-10; ADR-0014 amendment)

1. **Verdict and principal.** Implement the amendment of ADR-0014 of 2026-11-07: the optional closed `authentication` object gains `sessionStartedAt`; the Stytch adapter maps the provider's session start to it; the fake provider of `@fixora/platform-auth/testing` accepts it; a principal without it is treated as older than the limit.
2. **Session-age rule.** The pipeline refuses a staff session older than the limit beside `requiredFactors`, after authentication and before authorisation, with a new stable code named in the error catalog and the OpenAPI document. The limit is one declared constant citing OD-HO-001-04 item 7 (8 hours), next to `RECENT_AUTHENTICATION_WINDOW_MS`. No other value is added.
3. **Declare on every staff route.** `requiredFactors: 'multi'` and the session-age rule are declared on **every** staff route, not only the review routes `listHumanReviewQueue`, `startHumanReview`, `completeHumanReview`, `closeWithSafetyGuidance` and `routeHeldCaseToReview`: the other `/manage` routes (for example in `apps/api/src/routes/home.ts`) and `GET /manage/diagnostics/:id/trace` too. `recentAuthentication: true` (15 minutes, OD-HO-001-04 item 6) is declared on the staff power actions listed there. The plan lists every route and the rule that decides "staff route" (a role of kind `staff`, or the `/manage` prefix, or both: the plan states which and why).
4. **A guard against forgetting.** A test (architecture or contract level) fails when a route that a staff-kind permission protects, or that sits under `/manage`, does not declare both rules, so a later requirement cannot add an unprotected staff route.
5. **How the gate learns the answer (H-10).** Either the first call of the admission check in FIX-OPSW-005 is the queue read (which now declares `requiredFactors`), or a dedicated read-only staff session probe route is added to the contract. The plan decides and records why; a new route updates OpenAPI and the generated client.
6. **Operations screens.** The existing second-factor state of the gate and of any data screen shows the server's answer. Until Part 3 it says that a second factor is required and cannot yet be set up; it never says that multi-factor is enforced unless the server has answered it.

### Part 2 - The TOTP setting (hand-off H-5b; an owner action at the lead's cue)

1. The lead gives the owner the cue when Part 1 is merged and Part 3 is ready to start. The owner enables TOTP in the Stytch project for Development, and later for Staging, and seals any variable the plan names (OD-HO-001-03).
2. Part 2 is not code and is not a pull request of its own. It is recorded in the progress report and in the plan of Part 3 as done or not done, per environment, with the date. It is not done in an environment before Part 1 is on that environment.
3. No hostname is bound to `operations-web` and no provider configuration is set on it as a result of this part (see "Edge access" below).

### Part 3 - Enrolment and challenge screens (hand-off H-5c)

1. Extend the `@fixora/auth-client` port with the TOTP calls (enrol, confirm the first code, challenge) and implement them in the Stytch adapter only. No vendor name appears outside the adapter.
2. Screens in `apps/operations`: enrol (show the secret or code to scan, ask for a first code, show recovery information if the provider gives it), challenge (ask for the code), and the states in between. Every screen defines loading, empty, error, retry, conflict, access-denied, session-expired and offline states (Client Standard sections 8, 25, 26).
3. Decide for the staff sign-in form whether it uses a login-only call so that a visitor cannot create a provider user (FIX-OPSW-001 M-1). The plan records the decision and the adapter call.
4. A staff member who has enrolled and passed the challenge reaches the review screens; one who has not sees the second-factor state. Recovery for a lost authenticator is a documented support path (runbook), not a self-service screen unless the plan finds the provider requires one.

### Part 4 - Backend-for-frontend (ADR-0013 amendment, option C) - the final part

1. **Is it part of this requirement?** Yes, as the final part, in its own pull request, for two reasons: rule R-1 needs both the multi-factor control and the transport decision in force before staff use real data, and both change the same sign-in and session path of `apps/operations`. If the Constitution check below finds that the backend-for-frontend cannot be built without a new deployable, it does **not** stay in this requirement: it becomes its own catalog row, needs an ADR and the owner's approval, and this requirement ends at Part 3 with R-1 still standing.
2. **Proposed shape, with a check owed.** A server route layer inside the existing `apps/operations` Next.js application. The Next.js server holds the provider session; the browser holds only an HttpOnly first-party cookie on the application's own origin; the server calls `fixora-api` server to server with `Authorization: Bearer`. The API, its CORS policy (no `Allow-Credentials`) and its lack of CSRF controls do not change. This adds **no deployable**: the five clients and three backend deployables of `CLAUDE.md` stay five and three. That is a proposed reading, **not a ruling.** Before any code the plan checks it against the Architecture Constitution (sections 3, 14, 16 and 31) and the Initial Deployment Specification, states the result in writing, and flags it to the lead. A separate service, a new Railway resource or a new public hostname for the layer is a Constitution or ADR matter and is not decided here.
3. The application origin's cookie gets its own CSRF control on the application's state-changing routes (origin check or a double-submit token; the plan chooses), `Cache-Control: no-store`, `Secure`, `HttpOnly`, `SameSite`, a lifetime bounded by the staff session limit, and removal at sign-out and on the server's refusal for age.
4. The swap stays inside `@fixora/auth-client`, the `credential` hook of `@fixora/api-client` and `platform/auth` as ADR-0013 decision 2 requires. No session material appears in a log, URL, analytics event or error message, including the application server's logs and its health route.
5. Streaming and upload paths (signed media links are fetched by the browser from the storage origin and are not proxied; the plan states what, if anything, must be proxied) keep working.

## Alternative Flows

- A staff member whose session is older than the limit is asked to sign in again; nothing is kept from the old session.
- A staff member signed in with a passkey: ADR-0014 leaves open whether a passkey counts as two factors (engineering default: one). This requirement does not change that default. The plan states what the staff route accepts, and a change needs the founder.
- A fresh MFA challenge within 15 minutes satisfies recent sign-in for power actions, as ADR-0014 decision 2 and the engineering default describe.

## Failure Flows

- No second factor on the principal: `AUTH_MULTI_FACTOR_REQUIRED`, the second-factor state, never a data screen.
- Session older than the limit, or with no `sessionStartedAt`: the new stable code and the sign-in-again state.
- The provider is unavailable: a retryable state; no staff route is allowed because the provider could not answer (fail closed).
- TOTP is not enabled in the project (Part 2 not done): enrolment fails closed with a stable error and a support path; nothing is half-created.
- The backend-for-frontend loses its server-side session: the browser is signed out and the cookie removed; no partial state.
- Every screen defines loading, empty, error, retry, conflict, access-denied, session-expired and offline states.

## Owned / Referenced Entities

No Fixora table. Reads the authentication verdict and the staff role context through existing ports. The provider's TOTP secret is held by the provider; Fixora stores none.

## State Transitions

None in a domain. The session and the second-factor state are the provider's facts, read through the verdict.

## Business Rules / Invariants

- The server decides; a client's claim of a second factor, a recent sign-in or a session age is never trusted.
- The order of the parts is fixed (see "Fixed order and rule R-1").
- No vendor field name past the Stytch adapter; no vendor SDK call outside it.
- No session token, one-time code, TOTP secret, recovery code or credential in a log, event, analytics record, URL or error message.
- No new threshold: 8 hours and 15 minutes are the founder's (OD-HO-001-04 items 6 and 7) and live in one declared place.
- Authority comes from Fixora roles, not from the provider (OD-HO-001-04 item 4).

## Policy Decisions

None in the client. The pipeline applies the factor, recency and age rules before authorisation.

## Authorization

The API pipeline authenticates, then applies the factor, age and recency rules, then authorises as before. Roles and permissions are unchanged (ADR-0012).

## API Contracts

New stable error code for the session age; the existing `AUTH_MULTI_FACTOR_REQUIRED` and `AUTH_RECENT_SIGN_IN_REQUIRED` documented on every staff route; a session probe route only if the plan chooses it (H-10). OpenAPI and the generated client are updated. No breaking change in place (FIX-API-002 gate).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected; the plan states if any. No migration is stated here because the facts are the provider's.

## R2 Objects

None.

## Redis Usage

None. The backend-for-frontend holds the server-side session where the plan decides (the application's memory or an existing store); if it needs Redis, the plan uses the existing namespace scheme and records the key, a TTL no longer than the staff limit, and that Redis is not authoritative (the provider is).

## Idempotency

Sign-in, enrolment and challenge are provider calls, retried only where the provider documents them as safe. Fixora routes keep their existing idempotency rules.

## Concurrency

A second tab or a second device is a second provider session; the plan states how the application behaves when one is revoked.

## Audit Requirements

Enrolment, challenge failures beyond a bound, and a refusal for age or missing factor are logged by stable code without the code, secret or token. Whether the provider's own record suffices for enrolment audit, or Fixora records an event through `recordAuditEvent`, is decided in the plan.

## Observability

Counters by stable code (missing factor, session too old, challenge failed, enrolled); no email address, secret, token or code in any event or log.

## Security / Privacy

`Cache-Control: no-store` on every authenticated and token-bearing page; the strict nonce CSP and `frame-ancestors 'none'` of FIX-OPSW-001 stay; no third-party script on the origin; no account enumeration on the sign-in form; TOTP secret shown once and not logged; the HttpOnly cookie of Part 4 not readable by scripts. This requirement is security-sensitive and is reviewed at tier HIGH.

## Edge access (stated open, not decided here)

`platform/security/edge/baseline.json` lists `operations-web` as `access: restricted` with `accessMechanism` unresolved (**OD-SEC-002-06**, the Operations and Management access mechanism; Cloudflare Access would be an ADR candidate) and `originLock` unresolved (**OD-SEC-002-07**, origin lock-down; whether a proxy client address may ever be trusted). Both stay open. Neither is a part of this requirement, and neither is replaced by it: staff multi-factor and the session rules are application controls, not an edge restriction. No hostname is bound to `operations-web` before OD-SEC-002-06 is decided (OD-OPSW-001-01 and -06 stay open). The plan of Part 4 states how the cookie and the origin of the application behave under whichever mechanism is later chosen.

## Offline Behavior

Online only for every step here.

## Realtime Behavior

None.

## Ops Fallback

A staff member who loses the authenticator is helped by the support path and the audited script of OD-W2-05 until a self-service recovery exists; this requirement adds no other staff tool.

## Feature Flags

None. A route either declares the rule or it does not; the setting of Part 2 is the provider's.

## Acceptance Criteria

- AC-01 Every staff route declares `requiredFactors: 'multi'` and the session-age rule, and `recentAuthentication: true` on the power actions; the plan's route list is complete, and a test fails if a later staff route omits them.
- AC-02 A principal with one factor is refused on a staff route with `AUTH_MULTI_FACTOR_REQUIRED`; a principal with two distinct known factor kinds, at least one of them an authenticator kind (`totp` or passkey), is accepted. An email code with a password, an email code with OAuth, a passkey alone and any session whose second kind is unknown (`other`) are refused. *(Amended 2026-11-07, see "Amendments" below.)*
- AC-03 A principal whose `sessionStartedAt` is older than the limit, or absent, is refused with the new stable code; a younger one is accepted; a re-authentication does not extend it. The limit is the single declared constant citing OD-HO-001-04 item 7.
- AC-04 The Stytch adapter maps the provider's session start to `sessionStartedAt` and no vendor field name appears outside the adapter (the architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE` still passes); the fake provider drives every case.
- AC-05 The gate learns the second-factor answer as the plan decided (H-10) and shows the second-factor state, never a data screen, without the factor.
- AC-06 Homeowner and technician routes are unchanged: a homeowner with one factor and a 30-day session still passes every homeowner route (regression tests).
- AC-07 The OpenAPI document, the error catalog and the generated client are current; the contract gate passes.
- AC-08 The TOTP calls exist in the port and the Stytch adapter only; enrolment and challenge work end to end on the test provider; a wrong or expired code is refused with a stable error and no detail.
- AC-09 A staff member who enrols and passes the challenge reaches the review screens of FIX-OPSW-005 against the stubbed API and provider (browser test), and one without a second factor does not.
- AC-10 The decision on `loginOrCreate` for the staff form (M-1) is recorded and implemented.
- AC-11 The backend-for-frontend of Part 4 gives the browser an HttpOnly first-party cookie and no script-readable provider session; the API receives `Authorization: Bearer` from the server only; the browser test proves the provider cookies are not readable by `document.cookie` after sign-in.
- AC-12 The application's state-changing routes carry the CSRF control, and the cookie is removed at sign-out and on a refusal for age.
- AC-13 The written Constitution and Initial Deployment Specification check of Part 4 is in the plan with its result; **if it finds a new deployable is needed, Part 4 is removed from this requirement and a new catalog row is proposed to the owner, and this requirement is DONE only for Parts 1 to 3 with R-1 still standing** (stated in the progress report).
- AC-14 Live proof against the real Stytch project in Development: sign-in, enrolment, challenge, a refusal for a session older than the limit, and the HttpOnly session, is recorded when the owner's variables and the Part 2 setting exist; until then the report says live was not verified and R-1 stands.
- AC-15 No session token, code, secret or recovery value appears in any log, event, analytics record, URL or error message, including the application server's logs (capture test).
- AC-16 Accessibility checks pass on every new screen (keyboard, labels, error association, focus, no colour-only state; Client Standard section 22).
- AC-17 The runbook (`docs/runbooks/`) says how a staff member enrols, what to do after losing an authenticator, and the order of the parts; the FIX-OPSW-001 and FIX-OPSW-005 documents, the backlog, the manifest and the sequence say what has been done.

## Unit Tests

Verdict and principal validation with `sessionStartedAt`; the age helper at the limit, below, above and absent; the factor helper; the route-declaration guard; the TOTP port methods against the SDK stand-in; the cookie and CSRF helpers of Part 4.

## Integration Tests

The API composed with the test provider: each staff route refused without two factors and with an old session, accepted with both; homeowner routes unchanged; the real `Authorizer` after the pipeline.

## Contract Tests

OpenAPI and generated client current; the error catalog carries the new code; the guard against an undeclared staff route.

## E2E Tests

Playwright over `next start` for `apps/operations` with a real-shaped stub of the provider and the API: enrol, challenge, second-factor state, refusal for age and sign-in again, the review screens after both, a console-error failure rule, axe on every new screen, and the cookie properties of Part 4.

## Failure Tests

Provider down; TOTP not enabled; wrong, expired and reused code; session at the limit; session without `sessionStartedAt`; a revoked session in a second tab; the application server losing its session store.

## Out of Scope

- The edge access mechanism and origin lock-down (OD-SEC-002-06 and OD-SEC-002-07) and any hostname for `operations-web` (OD-OPSW-001-01, -02 and -06).
- A separate provider project for staff and a project-wide provider limit (not taken, OD-OPSW-001-04).
- Technician and contractor sessions, and the homeowner app's choice between ADR-0013 options (OD-W2-10).
- A new service or deployable for the backend-for-frontend: a Constitution and ADR matter, not decided here.
- The 15-minute and 8-hour values themselves and whether a passkey counts as two factors: the founder's (OD-HO-001-04; ADR-0014 open decisions).
- A removed staff member's cut-off within minutes (OD-HO-001-04 item 7) unless the plan finds the session-age check provides it; the plan states which.
- Other FIX-OPSW-005 hand-offs (storage origin, approved lists, OD-OPSW-005-03).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-OPSW-001-03 | Staff multi-factor: decided 2026-11-07 (round 6, item 1): enforcement, then the TOTP setting, then screens | Founder (decided); the TOTP setting is an owner action at the lead's cue | Nothing; carried out here |
| OD-OPSW-001-04 | The staff 8-hour session rule: decided 2026-11-07, option (a); needs the ADR-0014 amendment (recorded) | Founder (decided) | Nothing; carried out here |
| OD-OPSW-001-05 | Staff session transport: decided 2026-11-07, option C; ADR-0013 note recorded | Founder (decided) | Nothing; carried out here, subject to the Constitution check of Part 4 |
| OD-SEC-002-06 | The Operations and Management access mechanism (Cloudflare Access would be an ADR candidate). **Open** | Founder; owner (edge) | A hostname for `operations-web`; going live |
| OD-SEC-002-07 | Origin lock-down; whether a proxy client address may ever be trusted. **Open** | Founder; owner (edge) | Edge hardening; not the application controls here |
| OD-OPSW-001-01, -02, -06 | Public origin, CORS and provider allow-list, edge access for `operations-web`. **Open** | Founder; owner | Going live |
| ADR-0014 open | Whether a passkey counts as two factors for staff (engineering default: one) | Founder | Nothing; the default holds |
| Part 4 check | Whether the backend-for-frontend inside `apps/operations` needs no new deployable (proposed, not a ruling) | Lead, with the plan's Constitution check; owner if a deployable is needed | Part 4 only |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, the build stops only the part that depends on it.

## Amendments

**2026-11-07, A-1: the staff factor rule (AC-02).** Was: "a principal with two distinct factor kinds is accepted". Now: two distinct known factor kinds, at least one an authenticator kind (`totp` or passkey); `other` never counts. Raised by the HIGH review of PR #242, findings M-A (an unknown vendor factor counted as a second kind, so an email code plus `other` passed) and M-B (an email code plus a password, or plus OAuth, is two things a person knows or receives by email, not a second device). Lead ruling 2026-11-07, under delegated spec-amendment authority; founder ratification queued for the next round. Recorded on ADR-0014 decision 3 as a note of the same date.

**2026-11-07, A-2: Parts 1 and 3 in one pull request.** Was: "each part is its own pull request, merged in this order", and Part 3 "needs Part 2 done in at least Development". Now: Parts 1 and 3 may share one pull request when Part 1's commits come before Part 3's. The purpose of the fixed order (the control first; the setting and the screens only let a person satisfy it) is kept by the fail-closed window and rule R-1: without the Part 2 setting the screens cannot enrol anyone, and staff cannot pass a staff route. Part 2 remains a precondition for enrolment working and for the live proof of AC-14, and the owner's cue for Part 2 (Development) is given when that pull request merges. Part 4 stays its own pull request, last. Lead decision 2026-11-07, recorded under delegated spec-amendment authority (resolves plan mismatches M1 and M13).

**2027-01-01, A-3: staff sessions count the authenticator app as the second kind (AC-02).** Was: at least one authenticator kind, `totp` or passkey. Now: at least one authenticator kind, `totp`, until the staff applications themselves offer passkeys. A tightening; recorded on ADR-0014 as a note of the same date.

## Definition of Done

Ticked for Parts 1 and 3 (PR #242). Part 4 carries its own items (AC-11, AC-12) under amendment A-2.

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side; no new deployable (the Part 4 check found none needed)
- [x] Migrations tested (or none, stated): none; the HIGH review M-C hardening is in the Authorizer, not a migration
- [x] Contracts updated: OpenAPI (the new code on every staff operation), error catalog, generated files
- [x] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [x] Observability added; no sensitive content in logs, events or analytics
- [x] Failure and Ops behaviour implemented as stated
- [x] Docs updated: `apps/operations/README.md`, `platform/auth` and `packages/auth-client` READMEs, the runbook, the backlog, the manifest, the sequence and the FIX-OPSW-001 and FIX-OPSW-005 hand-off notes
- [x] Status wording when done: "Parts 1 and 3 merged; the Part 2 TOTP setting is in no environment yet (the owner's cue for Development is given at merge); live proof (AC-14) not recorded; Part 4 not built. Rule R-1 stands and is lifted only when all four parts and AC-14 are done."
- [x] Independent review recorded at tier HIGH (operating model section 3) and `/security-review` run for this part (plan section 10)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge

## Completion (2026-11-08, Parts 1 and 3)

| AC | Status |
| --- | --- |
| AC-01 | Met: all 35 `/manage` routes declare both rules, the seven power actions recency; guard and seed tests |
| AC-02 | Met, as amended by A-1 (the authenticator rule) |
| AC-03 | Met: 8 hours from the session start, absent start refused, a re-authentication does not extend it |
| AC-04 | Met: the Stytch adapter maps `started_at` (strict ISO 8601 UTC); vendor rule passes |
| AC-05 | Met: the admission check's queue read (plan D7) |
| AC-06 | Met: every non-staff route passes a one-factor 29-day homeowner session |
| AC-07 | Met: contract gate green |
| AC-08 | Met on the test provider |
| AC-09 | Met against the stubbed API and provider (browser) |
| AC-10 | Met: login-only staff send (plan D14) |
| AC-11, AC-12 | Part 4 items (amendment A-2); not built |
| AC-13 | Met: the written check is plan section 6.1. Result: no new deployable is needed; Part 4 can live inside `apps/operations`; owner actions flagged (the provider secret on `operations-web`) |
| AC-14 | **Not done.** Needs the owner's Part 2 setting (cue at merge) and the sealed variables |
| AC-15 | Met (capture tests) |
| AC-16 | Met (axe on every new state) |
| AC-17 | Met (runbook and notes) |
