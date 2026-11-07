# FIX-OPSW-001 - Authentication and role-gated operations shell

**Status:** DONE  
**Wave:** 2 - Diagnosis (moved from Wave 8 by catalog correction C-3, 2026-11-04)  
**Sequence:** 18 of 20  
**Priority:** P0  
**Owner:** client/operations  
**Participating domains:** Customer & Identity (`GetCurrentUserContext`, read only)  
**Client applications:** Operations (`apps/operations`, Railway service `operations-web`)  
**Dependencies:** FIX-HO-001, FIX-ID-005, FIX-SEC-002  
**Review tier:** HIGH (authentication, authorization and an external identity provider). `/security-review` is required before the pull request is marked ready.  
**Required reading:** Operations App Specification (sections 1 to 6, 10, 11, 14, 16, 17, 20, 21 and 24); Client & Experience Architecture Standard (sections 3 to 8, 21 to 26, 30); `apps/operations/README.md`; `apps/homeowner/README.md` and the FIX-HO-001 record (`docs/implementation/FIX-HO-001-plan.md`: the shell, session and state pattern); `packages/auth-client/README.md`; `packages/api-client/README.md`; ADR-0012 (roles, R12 and R19), ADR-0013 (session transport), ADR-0014 (recent sign-in and staff multi-factor); `docs/01-business/founder-decisions/OD-HO-001-04-identity-provider.md` (staff multi-factor required, staff sessions up to 8 hours, a removed staff member cut off within minutes); Architecture Constitution (sections 3, 5, 6, 11, 14, 16, 20, 21, 31, 33); the Wave 2 execution sequence (Lane F and the FIX-OPSW note) and `docs/execution/wave-2/founder-decisions-needed.md` (OD-W2-05)

**Early start:** The Wave 2 sequence lists it as lane F, before the invited beta (OD-W2-05, decided 2026-11-03: the alpha uses an audited script, the beta needs this shell and FIX-OPSW-005). The owner started it in parallel with FIX-HO-005 and FIX-DIAG-007 on 2026-11-05.

## Business Objective

Give Fixora staff a front door that only the right people can pass: sign in, have the server say whether this account may use the Operations application, and show a shell that every later Operations screen sits inside. It builds no queue, no case screen and no action. It is the part of the reviewer tool (FIX-OPSW-005) that is about who may enter, so that FIX-OPSW-005 adds screens rather than access control.

## User / Actor

A Fixora staff member (the Wave 2 reviewer holds `platform_admin`, ADR-0012 R12). Also, by mistake or by probing: a signed-out visitor, a homeowner, an unregistered or restricted account, and a person whose session has ended.

## Preconditions

- FIX-HO-001 is DONE (`@fixora/auth-client`, `@fixora/api-client`, the shell pattern).
- FIX-ID-005 is DONE (the composed `Authorizer`; `GET /api/v1/me` returns the effective permissions from current data).
- FIX-SEC-002 is DONE (CORS answers a browser only for an origin in `API_CORS_ALLOWED_ORIGINS`).
- To run live: a public origin for `operations-web`, that origin in the API's CORS list, the three public variables on the service and the staff origin allowed in the identity provider project. None exists on Development or Staging today; each is an owner hand-off (plan section 2). The shell is built so that, without them, it shows "sign-in is not available" and nothing else.

## Trigger

A person opens any page of `operations-web`.

## Primary Flow

1. Every page, including a path that does not exist, is inside one access gate in the root layout, and the gate is a client component. It renders nothing of the application until the server has said yes (deny by default). Because it is client side, a page's own server output would still travel in the document to a visitor who is not admitted, so every page is a client component that holds no data and no text about a person (a scan enforces it); protected data is read through the API, which authorises it.
2. Signed out: the gate shows "sign in required" with the sign-in form (email one-time code, the method that works live). No API call other than the provider's own is made.
3. Signed in: the gate calls `getCurrentUserContext` through `@fixora/api-client`. Access is granted only when the server answers a registered, `ACTIVE` account holding the Operations entry permission. Anything else is a denial.
4. Granted: the shell shows the frame (skip link, header, navigation built from the server's permission list, sign-out) and the page. Wave 2 has one page, the Operations home (`/ops`), whose content is a placeholder marked not for release.
5. The gate re-asks the server when the tab becomes visible again, when the browser comes back online, after a session change and on a manual retry. A denial removes the shell at once.
6. Sign-out ends the provider session, drops every in-memory copy, and returns to "sign in required".

## Alternative Flows

- Sign-in is not configured for the deployment (`PUBLIC_AUTH_PROVIDER` absent or `none`): "sign-in is not available" (no form, no API call).
- A deep link signs in in place: the address does not change, so the intended page opens once access is granted.

## Failure Flows

Each has its own screen and its own test; none shows any protected content or any data about the account beyond the screen's fixed text and a support reference.

| State | When | Screen |
| --- | --- | --- |
| signed out | no session | sign in required, with the form |
| session expired | the API refused the credential and one renewal failed | session ended, with the form; the shell is removed |
| forbidden | the server's permission list lacks the entry permission (a homeowner, for example), or the API answers 403 | no access; sign out; no data |
| not registered | the server knows no user for this sign-in | not set up for Operations; contact |
| account restricted | account status other than `ACTIVE` | restricted; contact |
| second factor required | the server answers `AUTH_MULTI_FACTOR_REQUIRED` | its own screen; does not offer "sign in again" as the cure |
| server down | `503`/`AUTH_AUTHORIZER_UNAVAILABLE`, network failure, timeout, rate limit, unexpected | Fixora unavailable, offline, timed out, wait or unexpected (with the correlation id as the reference); retry |
| sign-in service down | the provider cannot answer | sign-in temporarily unavailable; retry |
| not available | sign-in not configured | sign-in not available |

## Owned / Referenced Entities

Reads the current user context (Customer & Identity). Owns no entity and writes nothing.

## State Transitions

None server-side. Client session states are the `@fixora/auth-client` states; the gate maps them and the server answer to one screen.

## Business Rules / Invariants

- The server decides who is staff. The client holds no role name and no authority: the entry permission key is read from the server's list and is used for presentation only (ADR-0012 R19); every Operations call made by later requirements is authorised again by the server.
- Staff and homeowner sessions are kept apart by admission, not by the credential. What is true: the two applications are separate origins, so each has its own provider cookies (one per host); the staff application admits an account only when the server's permission list holds the entry permission, and the household permissions come from household membership, which a staff role does not confer (ADR-0012 R17); the staff application refuses the test sign-in provider outside development. What is **not** true: there is one identity-provider project and one bearer credential type for both applications, so the API cannot tell a "staff session" from a "homeowner session" by the credential. A staff account can hold a 30-day session created in the homeowner application (30 days is the homeowner length, OD-HO-001-04 item 7) and send it to the API; it is admitted for what the server's permission list says, and that session does not end after 8 hours. This breaks the staff 8-hour rule of OD-HO-001-04 item 7. The client-side 8-hour request and cap do not repair it (see OD-OPSW-001-04).
- Deny by default: a new route or a new state that is not mapped is a denial.
- No session material in `localStorage`, `sessionStorage`, a cookie written by Fixora code, a URL, a log line, a report or a bundle.
- Every API call goes through `@fixora/api-client`.
- No role, permission, threshold or wording is invented: the entry permission is the one the permission seed names for the reviewer; wording that is not functional UI text is a placeholder marked not for release.

## Policy Decisions

None in the client.

## Authorization

The API authorises (`account.read` for the context; the permission list is the answer). The gate is UX and never grants anything.

## API Contracts

`getCurrentUserContext` (`GET /api/v1/me`) only. No contract change.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

None: the one call is a read.

## Concurrency

A permission removed while the shell is open is seen at the next re-ask (return to the tab, back online, retry) and by the server on every later call.

## Audit Requirements

None in the shell (no action). Sign-in and permission denials are the identity provider's and the API's own records. High-impact actions with reasons arrive with the screens that perform them.

## Observability

A vendor-neutral reporter that drops any field named like a credential, key, email address or subject. Events: `access_denied` (a refusal of the person), `access_check_failed` (the server or network failed) and `sign_in_failed` (a stable reason), each with a closed state and, where there is one, the correlation id; no account, permission or route data. The sink is the browser console in development and silent when deployed (no vendor is chosen, OD-HO-001-05), so nothing is observed in Staging or Production until a requirement connects one.

## Security / Privacy

Per-request nonce CSP with `strict-dynamic`, `frame-ancestors 'none'`, `connect-src` the API origin and the provider's origins only; `Cache-Control: no-store`; `X-Robots-Tag` and page metadata `noindex`; no third-party script. Session transport is ADR-0013 option A. Staff sessions are requested at 8 hours (OD-HO-001-04 item 7); a client-requested length is not a server cap, and a homeowner-created session is not limited at all (see Business Rules and OD-OPSW-001-04). Session transport is ADR-0013 option A, whose decisions 1 and 3 are not settled for staff (OD-OPSW-001-05).

## Offline Behavior

Online required (Operations App Specification section 11). Offline is the "offline" screen; no queue, no draft.

## Realtime Behavior

None. HTTP re-ask on the triggers above.

## Ops Fallback

The "who to contact" text of the denial screens is a placeholder marked not for release on the screen itself.

## Feature Flags

None: no client flag store exists.

## Acceptance Criteria

- [x] AC-01 A signed-out visitor sees the sign-in-required screen on every path (including one that does not exist) and no API call is made.
- [x] AC-02 A signed-in account whose permission list from the server lacks the entry permission sees the forbidden screen and none of the shell.
- [x] AC-03 An unregistered account and an account that is not `ACTIVE` each get their own screen.
- [x] AC-04 When the API refuses the credential (on entry or at a later re-ask) the shell is removed and the session-ended screen with the form is shown; signing in again re-asks the server.
- [x] AC-04b While the provider answers a sign-in the form stays on screen, so the code step and a failure are shown; every screen reached while signed in (forbidden, not registered, restricted, second factor, server down) offers sign-out.
- [x] AC-05 Each server-down state (unavailable, offline, timeout, rate limit, unexpected) has a screen with a retry and, for unexpected, the correlation id; the shell is not shown.
- [x] AC-06 `AUTH_MULTI_FACTOR_REQUIRED` has its own screen and is not mapped to "sign in again".
- [x] AC-07 A granted staff account sees the shell with navigation built from the server's permission list; the client holds no role literal.
- [x] AC-08 The entry permission is in the permission seed for the Wave 2 reviewer role and in no household role's cells (a test reads the migrations).
- [x] AC-09 The staff app refuses the test sign-in provider outside development, requests an 8-hour session, and offers only the email-code method; a deployment without the public variables shows "sign-in is not available" and still answers `/health`.
- [x] AC-10 No credential, token or session value reaches a URL, a log, a report, browser storage or the built bundle by Fixora code (the provider's own cookies and its SDK's `stytch_sdk_state_<token>` entry in `localStorage` are the provider's, not Fixora code's; source scans, the reporter test and `pnpm bundles:check`).
- [x] AC-11 Every API call is `api.call('getCurrentUserContext', ...)`; no other HTTP use exists in the app (source scan).
- [x] AC-12 Security headers are set on every page response and not on `/health`.
- [ ] AC-13 Accessibility: skip link, landmarks, labelled fields, `role="alert"` on denials, visible focus (static checks; an axe browser run is not part of this requirement, see Out of Scope).
- [x] AC-14 The mismatches and owner hand-offs of the plan (origin, CORS, public variables, provider allow-list, multi-factor enforcement and screens, session cap) are recorded in the plan and the README, and the completion report states which of them stop the shell from running live.

## Unit Tests

Gate decision table (every session state and every access state); access decision from the context; failure mapping; settings validation; security headers; reporter redaction; the 8-hour constant.

## Integration Tests

The real session controller and the real `@fixora/api-client` over a recording `fetch` that returns the API's envelopes: bearer credential on the one call, the six failure classes, renewal once.

## Contract Tests

The one operation exists in the generated table and the entry permission is in the seed (migration 0024) and absent from household cells.

## E2E Tests

Playwright over `next start` of the built app (`apps/operations/e2e`), with the provider and the API stubbed in the browser by `route()` (plan D14): signed out makes zero API requests; email, code, the server read and the shell; a `/me` without the permission shows forbidden and sign-out works; regaining focus after a 403 removes the shell; server down and retry; the CSP on `/healthzzz`. Run by `pnpm test:e2e`. The stubs prove this app, not the provider or the API.

## Failure Tests

All failure flows above, each as its own test.

## Out of Scope

- Queue, case, evidence, disposition and every Operations screen (FIX-OPSW-005 and later).
- Staff multi-factor enrolment and challenge screens, the adapter calls they need and the server enforcement on a route (hand-off H-5; the shell only recognises the server's answer).
- Step-up (recent sign-in) screens for power actions (they arrive with the first power action).
- Staff provisioning (registering a staff account and assigning the role), search, notifications, analytics beyond the reporter.
- Axe browser checks and cross-browser runs: waived under Client & Experience Standard section 34 for this shell, required before the first data screen (plan section 4.6).
- A shared package for the code copied from the homeowner app (follow-up).

## Open Decisions

*Update, 2026-11-07 (founder round 6): OD-OPSW-001-03, -04 and -05 are decided (multi-factor in a fixed order; a server-side 8-hour session-age check; a backend-for-frontend for the staff consoles) and are carried out by `FIX-SEC-004`. OD-OPSW-001-01, -02 and -06 and OD-SEC-002-06 and -07 stay open. Rule R-1 stands until FIX-SEC-004 is done.*

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-OPSW-001-01 | Public origin of `operations-web` per environment (and the Cloudflare host binding) | Founder (owner action) | Running the shell on Development or Staging |
| OD-OPSW-001-02 | The origin added to `API_CORS_ALLOWED_ORIGINS` and to the identity provider project's allowed domains | Founder (owner action) | Sign-in and the API call from the browser |
| OD-OPSW-001-03 | Staff multi-factor: server enforcement on the staff routes, the TOTP setting in the provider project, and the enrolment and challenge screens | Founder (setting) and engineering (screens) | FIX-OPSW-005 going live and any staff use of real data (R-1); not the shell, which holds no data |
| OD-OPSW-001-04 | How the staff 8-hour session rule (OD-HO-001-04 item 7) is enforced. A project-wide provider limit would also cut homeowners, so the options are (a) a server-side staff session-age check beside `requiredFactors` in the API pipeline, or (b) a separate provider project for staff. Not chosen here | Founder | Treating 8 hours as enforced; staff use |
| OD-OPSW-001-05 | Session transport for staff: ADR-0013 decisions 1 and 3 (option A now, revisit before the beta; engineering's view is a backend-for-frontend for the staff consoles at the latest when they ship). The founder chooses A, B or C | Founder | FIX-OPSW-005 going live and any staff use of real data (R-1); blocks it |
| OD-OPSW-001-06 | Operations origin lock and access mechanism at the edge: `platform/security/edge/baseline.json` lists operations-web as `access: restricted` with `accessMechanism` unresolved (OD-SEC-002-06) and `originLock` unresolved (OD-SEC-002-07); tied to the hostname hand-off (OD-OPSW-001-01) | Founder | Running live |
| OD-W2-07 | Wording of anything beyond functional UI text | Counsel | Release |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable (none changes)
- [ ] Tests pass: unit, integration, contract and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: `apps/operations/README.md`, `.env.example`
- [ ] Status wording when done: "Built and proved in the repository against a stubbed provider and API. Not deployed, not usable by staff. Staff MFA unenforced, session transport undecided. Does not meet the invited-beta gate on its own."
- [ ] Independent review recorded at tier HIGH (operating model section 3) and `/security-review` run
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
