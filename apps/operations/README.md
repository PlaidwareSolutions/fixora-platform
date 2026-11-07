# @fixora/operations-web

| Item            | Value                                                       |
| --------------- | ----------------------------------------------------------- |
| Directory       | `apps/operations`                                           |
| Railway service | `operations-web` (Deployment Manifest section 13)           |
| Form            | desktop-first responsive web application, restricted access |
| Specification   | `docs/03-apps/operations-app-specification.md`              |
| Local dev port  | 3003 (`pnpm --filter @fixora/operations-web dev`)           |

Created by **FIX-REPO-002** as a buildable Next.js skeleton; **FIX-OPSW-001** gives it its front
door: an access gate that admits only a signed-in staff account the server approves, and the shell
every later Operations screen sits inside. Record: `docs/implementation/FIX-OPSW-001-plan.md`.
**FIX-OPSW-005** adds the AI review queue and workbench (`/ops/ai-review`, `/ops/ai-review/{reviewId}`).
Record: `docs/implementation/FIX-OPSW-005-plan.md`.

> **Rule R-1: this application must not go live, and no staff member may use real data in it, until
> (1) the review routes declare `requiredFactors: 'multi'` (staff multi-factor, FIX-OPSW-001 hand-off
> H-5a, with the TOTP setting and screens H-5b/H-5c) and (2) the founder has chosen the staff session
> transport under ADR-0013 (OD-OPSW-001-05).** The review routes do not declare it today, and
> FIX-OPSW-005 does not add it: it would lock every reviewer out until TOTP exists. The review pages say
> so on screen.

## The access gate (FIX-OPSW-001)

Every page, including a path that does not exist, is inside one gate in the root layout
(`src/components/access-gate.tsx`). Nothing of the application renders until the server has said yes.
The decision is `gate()` in `src/lib/gate.ts`, a pure function of whether sign-in is configured, the
session state and the server's answer to `getCurrentUserContext` (`GET /api/v1/me`, through
`@fixora/api-client`).

| Screen (`data-state`)                                             | When                                                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `not_available`                                                   | sign-in is not configured for this deployment (no provider variables)                      |
| `sign_in_required`                                                | no session; the form is shown in place, the address does not change                        |
| `signed_out`                                                      | the person signed out                                                                      |
| `session_expired`                                                 | the API refused the credential and one renewal failed; the shell is removed                |
| `provider_unavailable`                                            | the sign-in service cannot answer                                                          |
| `forbidden`                                                       | the server's permission list lacks the entry permission (a homeowner, for example), or 403 |
| `not_registered`                                                  | the server knows no user for this sign-in                                                  |
| `account_restricted`                                              | account status other than `ACTIVE`                                                         |
| `second_factor_required`                                          | the server answers `AUTH_MULTI_FACTOR_REQUIRED` (its own screen, not "sign in again")      |
| `unavailable`, `offline`, `timeout`, `rate_limited`, `unexpected` | the server or network failed; retry, and the correlation id as the support reference       |
| the shell                                                         | signed in, registered, `ACTIVE`, and the entry permission is in the server's list          |

The entry permission (`src/lib/access.ts`) is `diagnostic.review.read`, the reviewer key of the
permission seed (migration 0024; a reviewer is a `platform_admin` in Wave 2, ADR-0012 R12). It is used
for presentation only; the server authorises every later call. `src/lib/seed.contract.test.ts` ties it
to the seed. The app holds no role name. The shell re-asks the server when the tab becomes visible, when
the browser comes back online, for a different person and on retry.

## The AI review queue and workbench (FIX-OPSW-005)

`/ops/ai-review` lists the open reviews (`listHumanReviewQueue`) and the held cases waiting to be routed
(`listHeldCases`); `/ops/ai-review/{reviewId}` is the workbench of one review. Eight Diagnosis operations
are called, only from `src/lib/review/review-api.ts` (a scan enforces it): the queue, the held list, route,
start, the evidence read, complete, the safety close and the written result. Every command sends the case
version the queue showed and one `Idempotency-Key` per submission (reused on a retry, renewed when the
reviewer edits).

What is offered is `reviewOffer()` in `src/lib/review/offer.ts`, a pure function of the queue entry the
server returned and the signed-in user's id. A refused or escalated case offers the safety close only; a
case held for a person offers a written result (only with a usable upload and none arriving) and a
send-back; an ordinary review offers complete and send-back; a review another reviewer started is read only.
The server still decides every command, and every refusal has its own text (`src/lib/review/refusals.ts`).
No price field exists, the result form carries the duty that a result must not tell the household to do the
repair, and free text is not offered in production. The approved lists are held by the server and cannot be
read, so the guidance reference and the recommendation code are typed.

Evidence is read on a click only (the server audits every read). The links are held in memory, shown inline
only when `PUBLIC_EVIDENCE_ORIGIN` names the storage origin (`img-src` and `media-src` then name it), and
dropped at expiry; they never reach the address, a log, a report or storage (`read_url` appears in one file).

What a reviewer types is held in an in-memory draft store above the gate (`src/lib/drafts.ts`), so it
survives the shell being removed. It is cleared on sign-out, never given to another person, and cleared when
access is refused for the person. The last access grant is kept when a re-ask ends `unavailable`, `timeout` or
`offline` (a notice shows and actions are switched off); every other denial removes the shell as before.

Not available to a reviewer through any route yet: the model output, the property context, the approved lists,
a single-review read, reassignment. A review whose named reviewer is gone cannot be finished by this screen (plan M-8).

## Configuration

Runtime keys as for every web client (`.env.example`). Three public keys are optional because no
Railway service carries them yet (hand-off H-3): `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER` (`none`,
`fixture` in development only, or the identity provider) and `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`. A fourth,
`PUBLIC_EVIDENCE_ORIGIN` (FIX-OPSW-005, hand-off H-11), is the origin of the signed evidence links; without it
the review screens show counts and types, not media. They are documented in comments of `.env.example` until
the owner sets them and the manifest carries them.
Without them the app shows `not_available` and calls nothing; `/health` still answers.

## Not working live yet, and why

The shell is proven in the repository, not on a deployed environment. Missing, by owner or lead hand-off
(plan section 2): a public origin for `operations-web`, that origin in `API_CORS_ALLOWED_ORIGINS`, the three
public variables on the service, the staff origin in the identity provider project. **Staff multi-factor
is not enforced anywhere**: no API route declares `requiredFactors: 'multi'` (ADR-0014 decision 3), the
sign-in port has no TOTP call, and TOTP is off in the provider project. The shell recognises the server's
answer but cannot create it (`GET /me` cannot answer it; the gate will learn it from the first staff-only
route that declares the requirement), and (before FIX-OPSW-005) showed no case data. Rule R-1: FIX-OPSW-005 must not go live, and no staff
may use real data, before the review routes declare the requirement (hand-off H-5a) and the founder has chosen the
session transport for staff (OD-OPSW-001-05). The shell alone used to show no data; it now carries the review screens (FIX-OPSW-005), so the provider configuration (hand-off H-3) must not be set on a deployed service before H-5a. No new manifest check.

## Staff use is blocked until the founder decides (FIX-OPSW-001 hand-offs)

Session transport for staff (ADR-0013 decisions 1 and 3: option A now with a revisit; engineering's view is
a backend-for-frontend for the staff consoles) and how the 8-hour staff session rule is enforced (a staff
account can hold a 30-day session made in the homeowner application) are founder decisions
(OD-OPSW-001-05 and -04). The edge access mechanism for `operations-web` is unresolved (OD-SEC-002-06).
Until they are made the shell is built and proved in the repository against a stubbed provider and API, and real staff use of data waits (rule R-1).

## Pages hold no data

The gate is a client component, so a server component's output would travel in the document to a visitor who
is not admitted. Every component file under `src/app/` except the root layout is therefore a client component
(`'use client'`), not async, with no data import: a scan enforces it (`src/lib/source-scan.test.ts`). A page holds
no data and no text about a person; protected data is read through the API, which authorises it.

## Session and tokens

The provider keeps the session (ADR-0013 option A); Fixora code writes nothing to `localStorage`,
`sessionStorage` (the development fixture keeps its test token there), a cookie, a URL, a log or a
report (`src/lib/source-scan.test.ts`, `src/lib/reporting.ts`; the provider's own cookies and its SDK's `stytch_sdk_state_<token>` entry in `localStorage` are the
provider's, not Fixora code's). Staff sessions are requested at 8 hours (OD-HO-001-04 item 7); how that
rule is enforced is a founder decision (OD-OPSW-001-04, H-7). Only the email-code
method is offered. The test provider is refused outside `PUBLIC_APP_ENV=development`.

## What is deliberately not here

Everything below is owned by later requirements and must not be added ahead of them:

- Every other queue, the case workspace, search and the other journeys of the specification (later
  requirements); the AI review queue and workbench are FIX-OPSW-005.
- Staff multi-factor screens (enrol and challenge) and step-up screens for power actions.
- Staff provisioning, search, notifications, analytics beyond the reporter.
- Design tokens and UI components (`@fixora/design-system`, `@fixora/ui`, client requirements).
- The startup call that loads this client's configuration and its delivery to the browser. Typed
  configuration exists (`@fixora/platform-config`, FIX-PLAT-001): `.env.example` names the server
  runtime variables of the Next.js process and the `PUBLIC_*` values a browser may receive; both
  arrive with the client requirement that first consumes a value. Browser-bundle guardrails exist
  (FIX-SEC-001): the architecture suite rejects a browser-bound module that imports server
  configuration, Node-only code or `process.env`, or that names a `NEXT_PUBLIC_` key, and
  `pnpm bundles:check` inspects the built output after `pnpm build`.
- Health check path, deployment output mode, headers and edge configuration (FIX-OBS-001,
  FIX-DEP-001, FIX-DEP-004). FIX-SEC-002 declares this client's edge controls in
  `platform/security/edge/baseline.json` (applied at Cloudflare by FIX-DEP-004) and lets the API
  answer this client's browser calls only once its origin is listed in the API's
  `API_CORS_ALLOWED_ORIGINS`; the origin itself is an owner decision per environment.

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the skeleton actually imports them; shared packages are
  added by the requirements that use them.

## Tests

`pnpm --filter @fixora/operations-web test` runs the unit, component, integration and contract tests.
`pnpm --filter @fixora/operations-web test:e2e` runs `e2e/` (Playwright over `next start` of the built app,
provider and API stubbed with `route()`; build first with `pnpm --filter @fixora/operations-web build`).
Root `pnpm test:e2e` builds and runs it with the shared harness's suites. The review journeys use a stateful,
real-shaped stub of the Diagnosis routes (`e2e/review-stub.ts`) that checks the bearer, the `Idempotency-Key`
and the closed set of body fields, run with axe (WCAG 2.2 AA rules) on every data screen. The stubs prove this
app, not the provider or the API; `apps/api/src/ops-review-chain.integration.test.ts` drives the same chain
against the real pipeline and the real `Authorizer`. Observability: reports go to the browser console in development and nowhere when deployed.
