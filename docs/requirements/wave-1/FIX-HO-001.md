# FIX-HO-001 - Authentication and household entry

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 18 of 21  
**Priority:** P0  
**Owner:** client/homeowner  
**Participating domains:** Customer & Identity (users, households, terms, consents, the provider-subject mapping); Trust & Risk (server-evaluated policy behind the Customer & Identity operations, never called by the client)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-ID-002, FIX-ID-005, FIX-API-002, FIX-SEC-001, FIX-SEC-002, Identity provider founder round (OD-HO-001-04; Architecture Constitution section 33)  
**Required reading:** Homeowner App Specification (sections 2, 5 to 7, 9, 10, 14, 16, 17, 20, 21); Client & Experience Architecture Standard (sections 3 to 8, 21, 22, 25 to 30, 32 to 35); Customer & Identity Domain Specification (sections 5 to 8, 17, 18); API & Contract Specification (sections 4 to 9, 12, 13, 24); `platform/auth/README.md`; `packages/auth-client/README.md`; `packages/api-client/README.md`; `apps/homeowner/README.md`; `docs/implementation/FIX-API-002-plan.md` (owner decisions of 2026-10-31); `docs/implementation/FIX-PLAT-004-plan.md` (D-2, D-7); `docs/implementation/FIX-SEC-002-plan.md` (OD-SEC-002-08, -11, -12, -15); FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`); ADR-0012 Role vocabulary; the ADR that records the identity provider choice; `docs/requirements/wave-1/FIX-ID-002.md` and `FIX-ID-005.md`

## Business Objective

Let a homeowner sign in to the homeowner app through the chosen identity provider, become a known Fixora user, accept the terms, and create a household, so that the onboarding journey (Homeowner App Specification section 7, "Onboard Home") can continue to property onboarding (FIX-HO-002).

This requirement is also the first web-app requirement that calls the API. By the owner's decision of 2026-10-31 (`docs/implementation/FIX-API-002-plan.md`) it chooses the typed client generator and generates `@fixora/api-client` from `contracts/api/openapi.yaml`, and it gives `@fixora/auth-client` its first API. Both are shared client contracts that FIX-HO-002, FIX-HO-003 and every later client requirement reuse.

## User / Actor

- A homeowner using the app for the first time (no Fixora user yet for their provider identity).
- A returning homeowner or household member with an existing user and household.
- The anonymous visitor, who reaches only the public entry screen.

## Preconditions

- FIX-ID-002 and FIX-ID-005 are DONE on `main`: the Customer & Identity operations this client calls exist in `contracts/api/openapi.yaml` with server-side authorization and negative tests.
- The identity provider founder round has been held and its choice is recorded in an Accepted ADR (Architecture Constitution sections 31 and 33; `platform/auth/README.md`, "Boundaries"). Development and Staging have a provider tenant or application, its redirect addresses and its public client configuration, provisioned by the owner.
- A server-side adapter for the chosen provider implements the `AuthenticationProvider` port of `@fixora/platform-auth`. If no requirement before this one delivered it, this requirement delivers it (see Open Decisions, OD-HO-001-01).
- The homeowner origin of each environment is listed in `API_CORS_ALLOWED_ORIGINS` (FIX-DEP-004 D12; `deploy/railway/development.json`, `deploy/railway/staging.json`).

## Trigger

A person opens the homeowner app or a deep link into it.

## Primary Flow

1. The visitor opens the app. With no session, the app shows the public entry screen and a sign-in action.
2. Sign-in hands over to the chosen provider through `@fixora/auth-client`. No provider secret is in the browser (Client Standard section 5; FIX-SEC-001).
3. On return, the app holds a session and calls the API with the provider credential through `@fixora/api-client`. The API verifies the credential through the `AuthenticationProvider` port; the client never decides who the user is.
4. The app loads the current user context (the FIX-ID-002 query behind `GET /api/v1/me`, API & Contract Specification section 13).
5. When no Fixora user is mapped to the provider identity, the app calls the FIX-ID-002 registration operation, which maps the provider subject to an internal user identifier (FIX-ID-001; FD-14 statement 3).
6. When the user has not accepted the current terms version, the app shows the terms and privacy notice version the server names and calls the terms acceptance operation. Terms acceptance carries no consent: the FD-14 consents are separate choices (FD-14 statement 1, amended on 2026-11-02 with the waitlist consent) and are not asked here.
7. When the user belongs to no household, the app offers to create one and calls the household creation operation.
8. The app lands on the authenticated home, which shows the household and its role label from the server (the creator is `owner`; ADR-0012 R20), and offers "add your home", the entry to FIX-HO-002.
9. Sign-out ends the session at the provider and in the app and clears all client state of the user.

## Alternative Flows

- **Returning user.** Steps 5 to 7 are skipped when the server says they are done; the app goes to the authenticated home or to the deep link the person asked for (Homeowner App Specification section 6).
- **Deep link before sign-in.** The intended destination is kept through sign-in and resolved after it only if the server authorizes it; otherwise the app shows the access-denied or not-found state.
- **Turnstile.** If FIX-ID-002 bound a challenged route (OD-SEC-002-11 and -12 decided), the app renders the challenge widget for that call and sends its token as the route requires. If it did not, no widget and no site key are added.

## Failure Flows

- **Provider unavailable** (`AUTH_PROVIDER_UNAVAILABLE`, 503, retryable): a retry state that keeps the person's place; never treated as signed in or as signed out.
- **Credential invalid or expired** (`AUTH_CREDENTIAL_INVALID`, `AUTH_CREDENTIAL_EXPIRED`, `AUTH_REQUIRED`, 401): the app renews the session where the provider allows it, otherwise asks the person to sign in again and keeps any unsent form input (Client Standard section 5).
- **Forbidden** (`AUTH_FORBIDDEN`, 403): an access-denied state that shows no protected data.
- **Not found** (404 for a household the caller may not see): a not-found state identical to that of a resource that does not exist.
- **Suspended or closed account** (the stable code FIX-ID-002 returns): an explanatory state with a support path; no protected action is offered.
- **Validation** (`VALIDATION_*` or the operation's codes): field-level errors where the server names a field; input is kept.
- **Conflict** (`VERSION_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`): the conflict pattern of Client Standard section 26: refetch, explain, never overwrite.
- **Rate limited** (429 with `Retry-After`, if a route is bound): wait and retry as `Retry-After` says; the category is not read (OD-SEC-002-08).
- **Network failure or timeout** (`API_REQUEST_TIMEOUT`, no response): retry with the same idempotency key; `IDEMPOTENCY_REQUEST_IN_PROGRESS` waits and retries the same key.
- **Unexpected failure** (`INTERNAL_*`): a generic error that shows the request's `x-correlation-id` as a support reference and offers retry and a support path.

The client decides behaviour from the stable error `code` only, never from the English message (Constitution section 9.4; Client Standard section 7).

## Owned / Referenced Entities

The client owns no business entity. It reads and changes, only through Customer & Identity operations, `User`, `UserProfile`, `Household`, `HouseholdMember`, `HouseholdRole` and `TermsAcceptance` (Customer & Identity Domain Specification section 3). It owns two shared client packages: `@fixora/api-client` (generated) and `@fixora/auth-client` (session handling behind a port).

## State Transitions

No server state transition is defined here; each is a Customer & Identity command (FIX-ID-002, FIX-ID-003). The client's own states are the async states of Client Standard section 25 (`idle`, `loading`, `success`, `recoverable_error`, `terminal_error`) and the session states `signed_out`, `signing_in`, `signed_in`, `session_expired`, `signing_out`. A session state never stands in for a server decision.

## Business Rules / Invariants

- Server-confirmed state is authoritative; the client keeps only derived copies (Constitution section 16; Client Standard section 3).
- Authentication is not authorization. Route guards improve the experience but grant nothing (Homeowner App Specification section 10).
- Role labels shown come from the server in the ADR-0012 vocabulary; a cached role never enables an action.
- The provider identity is never shown or stored as a Fixora identifier; the internal user identifier comes from the server.
- Terms acceptance and the FD-14 consents stay separate (FD-14 statement 1).
- No vendor name appears outside the one adapter module that wraps the provider's browser SDK, if the provider needs one (Constitution section 14).

## Policy Decisions

The client evaluates no policy and holds no threshold. A policy rejection from a Customer & Identity operation (`POLICY_*`) is shown as the server returns it. No policy name or version is introduced here.

## Authorization

- **Actor:** an authenticated homeowner or household member; the anonymous visitor for the entry screen only.
- **Permission:** each call carries only the credential; the permission is the one FIX-ID-002 declares for the operation, in the ADR-0012 vocabulary, checked server-side by FIX-ID-005's authorizer.
- **Resource relationship:** household membership, as Customer & Identity decides.
- **Negative cases:** anonymous call to a protected operation (401, the sign-in state), authenticated without the permission (403, nothing written, the access-denied state), another household's identifier (404, the not-found state), a stale cached role that would show an action the server then refuses (403 handled, cache refreshed).

## API Contracts

- **Method/path:** the Customer & Identity operations of FIX-ID-002 as published in `contracts/api/openapi.yaml`: current user context, registration, terms acceptance, household creation and household read. API & Contract Specification section 13 names `GET /api/v1/me`, `POST /api/v1/households` and `GET /api/v1/households/{id}` as the illustrative surface; the published operations are authoritative.
- **Request:** sent only through `@fixora/api-client`, generated from the contract; no hand-written path, type or DTO. Every request carries `x-request-id` and `x-correlation-id` (uuids), `x-fixora-client: homeowner-web`, `x-fixora-client-version` and `x-fixora-build-id` (`apps/api/README.md`, pipeline steps 1 and 2).
- **Response:** the `{ data, meta }` envelope; the client reads `x-request-id`, `x-correlation-id` and `idempotency-replayed`.
- **Errors:** the standard error envelope, mapped by `code` (Client Standard section 8).
- **Idempotency:** every mutation the contract declares idempotent sends an `Idempotency-Key` (see Idempotency).
- **Expected version/concurrency:** every mutation the contract declares versioned sends `expected_version` from the last server read (see Concurrency).

This requirement adds no API operation. A gap in FIX-ID-002's contract goes back to the Customer & Identity owner as a change to that domain's operations; the client does not work around it.

## Events Published

None. The client publishes no canonical event. The server-side events of these operations (`USER_REGISTERED`, `TERMS_ACCEPTED`, `HOUSEHOLD_CREATED`) belong to Customer & Identity (FIX-ID-004).

- **Outbox required:** not applicable to the client.

## Events Consumed

None. The client reads state over HTTP; it subscribes to no event.

## Background Jobs

None.

## Data Changes

- **Owner schema:** none. No migration, table or index.
- **Retention/classification:** the client persists no personal data beyond what the session mechanism requires. Session material is a credential (RESTRICTED, Data Architecture section 9) and is never written to `localStorage` in readable form, a log, analytics or a URL. On sign-out every client copy of user data is cleared. The retention of data stored on devices is open (FD-14 F-4); this requirement keeps nothing that would need a value.

## R2 Objects

None.

## Redis Usage

None. Authoritative? No.

## Idempotency

- One `Idempotency-Key` (a uuid) per user intent: generated when the person submits, reused unchanged for every retry of that submission, replaced only when the person makes a new submission.
- A response with `idempotency-replayed: true` is the committed result and is treated as success.
- `IDEMPOTENCY_REQUEST_IN_PROGRESS` (409, retryable) waits and retries with the same key; `IDEMPOTENCY_KEY_REUSED` (409) is a client defect and is reported, not retried with a new key.
- The key lives only in memory for the duration of the submission; it is never logged or sent to analytics.

## Concurrency

Versioned household operations send the `expected_version` of the last read. `VERSION_CONFLICT` (409, `details.current_version`) refetches, shows what changed and keeps the person's input where safe (Client Standard section 26). The client never retries a conflicted command with a newer version on its own.

## Audit Requirements

The client writes no audit. Customer & Identity audits registration, terms acceptance and household changes (FIX-ID-002, FIX-ID-005) and names the actor by internal identifier only (FD-14 statement 3). The client's job is to send one `x-correlation-id` per user action so that the audit row and the API log line can be joined; FIX-VS-001 proves the join end to end.

## Observability

- **Logs:** no client log contains a credential, token, provider payload, email address or other personal data.
- **Metrics:** none introduced server-side. Client runtime errors, API failures by `code`, session expiry and sign-in failures are reported through a vendor-neutral client reporting port with no vendor adapter (the client observability vendor is unresolved, Constitution section 33).
- **Trace/correlation:** a new `x-correlation-id` per user action, carried by every request of that action; the value is shown as the support reference on an unexpected error (Constitution section 22, `client -> API -> ...`).
- **Business health:** the funnel events `sign_in_started`, `sign_in_completed`, `terms_accepted_viewed`, `household_created_viewed` are defined (names, properties, no personal data) in the app README; no analytics vendor or pipeline is added (Client Standard section 28; FIX-HO-020 owns the analytics baseline in Wave 7).

## Security / Privacy

- No secret in the browser bundle; public configuration only through the `PUBLIC_*` path of `@fixora/platform-config` (FIX-PLAT-001), never `NEXT_PUBLIC_*`; `pnpm bundles:check` and the architecture suite (FIX-SEC-001) stay green.
- `@fixora/platform-auth` stays server-only; no browser module imports it (`ARCH_BROWSER_SERVER_IMPORT`).
- The homeowner web origin sends a Content Security Policy appropriate to the app, `X-Content-Type-Options: nosniff`, a restrictive `Referrer-Policy` and `frame-ancestors 'none'` (Client Standard section 30). This requirement, approved with the Wave 1 sequence, mandates these controls; the directive list is an engineering plan decision, shown to the owner on the PR. HSTS waits for OD-SEC-002-15.
- If the session uses a cookie: `Secure`, `HttpOnly` where the mechanism allows, `SameSite` set, and CSRF protection on every state-changing request that the cookie authenticates (Client Standard section 30). If it uses a bearer token: never in a URL, never in readable persistent storage.
- Authenticated pages are served `Cache-Control: no-store` and are never cached by the edge or a service worker (the `*-site` surface of `platform/security/edge/baseline.json` is `static-only`).
- Access-denied and not-found states leak nothing about the protected resource (Homeowner App Specification section 10).
- XSS-safe rendering: no raw HTML from the server or the provider is injected.

## Offline Behavior

Online-only. Sign-in, registration, terms acceptance and household creation are never treated as committed while offline (Homeowner App Specification section 11). Offline shows a connectivity state and keeps unsent form input in memory. No service worker is added here (FIX-HO-018 owns installability and updates, Wave 7).

## Realtime Behavior

None. HTTP only.

## Ops Fallback

A person who cannot complete sign-in, registration or household creation after a retry sees a support path with the correlation reference. No client action edits data directly; Operations uses approved Customer & Identity commands (Customer & Identity Domain Specification section 20).

## Feature Flags

None. Wave 1 has no database-backed flag store (founder decision of 2026-11-02), and no part of this flow is gated by a flag. A client flag would never decide security or eligibility (Client Standard section 27).

## Acceptance Criteria

- [x] AC-01: `@fixora/api-client` is generated from `contracts/api/openapi.yaml` by the generator chosen in the plan; regeneration is deterministic and a CI check fails when the generated client is stale against the contract.
- [x] AC-02: Every request made through `@fixora/api-client` carries a uuid `x-request-id` and `x-correlation-id` and the three `x-fixora-*` client headers; the API's echoed `x-correlation-id` equals the one sent (integration test against the API).
- [x] AC-03: A first-time person signs in, is registered, accepts the current terms version and creates a household, and lands on the authenticated home showing that household (E2E, test provider). Proven on the test provider, as the criterion states; not against a live Stytch project.
- [x] AC-04: A returning user with a household goes straight to the authenticated home; a deep link requested before sign-in is resolved after it when authorized, and shows the not-found state when the server answers 404 (E2E).
- [ ] AC-05: Deferred (not ticked: no proof is owed in Wave 1). Joining a household by invitation moves to the wave that ships invitation sending: `InviteHouseholdMember` fails closed until OD-ID-002-01 and OD-ID-003-01 are decided (FIX-ID-002 AC-13), so no invitation can reach a person in Wave 1. The number is kept so that the other criteria keep theirs.
- [x] AC-06: Terms acceptance asks for no consent; no FD-14 consent (media capture, audio narration, AI training and evaluation, marketing, waitlist) is requested or pre-set in this flow (component and E2E test).
- [x] AC-07: Anonymous access to any authenticated screen shows the sign-in state and fetches no protected data; a 403 shows the access-denied state with no protected data; a 404 for another household's identifier shows the same state as a missing household (E2E against the real API with FIX-ID-005's authorizer).
- [x] AC-08: An expired credential mid-flow leads to re-authentication and keeps unsent form input; `AUTH_PROVIDER_UNAVAILABLE` shows a retry state and neither signs the person in nor out (component tests with the fake provider states). Proven in two parts: the session controller test shows a provider outage neither signs in nor out (`session.test.ts`) and the retry state is rendered (`protected.test.tsx`); unsent input is kept through the in-place sign-in again panel (E2E: text typed into it survives a failed attempt; the expired screen stays mounted). No controller-level proof exists that input survives; no HO-001 protected screen has a text field of its own, and FIX-HO-002 adds the typed-field case.
- [x] AC-09: A household creation retried after a timeout reuses its `Idempotency-Key` and yields one household; a replayed response is shown as success (integration test).
- [x] AC-10: `VERSION_CONFLICT` on a versioned household operation refetches and shows the conflict state without overwriting (component test).
- [x] AC-11: Behaviour is selected by error `code` only; a test that changes every English message leaves every state unchanged.
- [x] AC-12: Sign-out clears every client copy of user data; after sign-out, back navigation shows no protected content (E2E). Proven on the test provider by the E2E harness (the test provider is the harness's provider); not against a live Stytch project.
- [x] AC-13: No provider secret, no `NEXT_PUBLIC_*` key and no server-only module is in the browser bundle (`pnpm bundles:check`, `pnpm test:architecture`); the vendor's browser SDK, if any, is imported by exactly one adapter module (architecture rule or test).
- [x] AC-14: The homeowner origin sends the CSP and secure headers chosen in the plan, and authenticated pages are `Cache-Control: no-store` (integration test on `next start`).
- [x] AC-15: Each screen has loading, empty, error, retry and access-denied states and passes automated accessibility checks for WCAG 2.2 AA rules that tooling can test (Client Standard section 22).
- [x] AC-16: No client log, report or analytics event contains a credential, token, idempotency key, email address or provider subject (test on the reporting port).
- [x] AC-17: The test provider of `@fixora/platform-auth/testing` is composed only in tests; no deployed bootstrap can compose it (architecture rule or test).

## Unit Tests

- Session state machine of `@fixora/auth-client` behind its port, with a fake provider: sign-in, renewal, expiry, unavailable, sign-out.
- Error-code-to-state mapping, including unknown codes.
- Idempotency-key lifecycle per intent; correlation identifier per action.
- Client header values and their grammar (`apps/api/src/http/client-headers.ts`).

## Integration Tests

- `@fixora/api-client` against the real API composed with the test provider and FIX-ID-005's authorizer: registration, terms, household creation and read; idempotent retry; 401, 403, 404.
- CORS from the homeowner origin: a preflight and an actual request succeed from a listed origin (FIX-SEC-002).
- Headers of the built homeowner app on `next start`.

## Contract Tests

- Generated client current against `contracts/api/openapi.yaml`.
- Every operation the app calls exists in the contract with the method, path, security, idempotency and expected-version rules the app assumes.

## E2E Tests

Browser E2E with Playwright under `tests/e2e` (Repository & Workspace Specification sections 2 and 3), run by `pnpm test:e2e` in the existing CI job without a new job: AC-03, AC-04, AC-07 and AC-12, against the API composed with the test provider and real PostgreSQL. This requirement creates the E2E harness that FIX-HO-002, FIX-HO-003 and FIX-VS-001 reuse.

## Failure Tests

Provider unavailable, credential expired mid-flow, API timeout followed by a same-key retry, `IDEMPOTENCY_REQUEST_IN_PROGRESS`, `VERSION_CONFLICT`, 429 with `Retry-After`, offline during submission, unexpected 500 showing the correlation reference.

## Out of Scope

- Property onboarding, zone check and waitlist (FIX-HO-002); the property dashboard (FIX-HO-003); the end-to-end slice and its Staging run (FIX-VS-001).
- Sending and accepting household invitations and managing members: deferred to the wave that ships invitation sending (OD-ID-002-01, OD-ID-003-01; member removal, OD-ID-003-02).
- Profile and notification preference screens (FIX-HO-017, Wave 7).
- Consent overview and withdrawal, closing the account, and requesting deletion or an export of one's data (Homeowner App Specification section 17; FD-14 statement 2): FIX-ID-006, homeowner privacy controls and data export (Wave 2), approved by the founder on 2026-11-02.
- Step-up or recent authentication, MFA and separation of duties (finding Z-7, owned by the identity provider founder round, OD-HO-001-04); no Wave 1 homeowner action needs them.
- Web App Manifest, service worker, install and update behaviour, `CLIENT_VERSION_UNSUPPORTED` handling (FIX-HO-018); offline resilience (FIX-HO-019); the accessibility and analytics baseline (FIX-HO-020).
- Any new API operation, schema or event.
- Any client feature flag.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-HO-001-04 | The identity provider vendor (Constitution section 33, "final identity provider"), chosen in the identity provider founder round and recorded in an ADR (section 31, material security/auth architecture). The round also owns finding Z-7 (step-up, recent authentication, MFA) | Founder | The start of this requirement (entry gate 5 of the Wave 1 sequence) |
| OD-HO-001-01 | Who delivers the server-side adapter for the chosen provider behind `AuthenticationProvider`; recommended: this requirement, since no other Wave 1 requirement names it | Founder (sequence scope) | The Staging sign-in; CI runs on the test provider meanwhile |
| OD-HO-001-02 | The browser session mechanism and the API credential transport. FIX-PLAT-004 D-7 keeps `Authorization: Bearer` only and defers cookie or session transport to the provider choice or the first client flow; a server-side session, a backend-for-frontend or a cookie credential at the API is a material auth architecture change and needs an ADR | Plan decision; ADR and founder if the transport changes | The session part of this requirement, if an ADR is needed |
| OD-HO-001-03 (owner action) | Provider tenant or application per environment, redirect addresses, public client configuration values and any secret as sealed Railway variables; any provider spend | Founder | Sign-in on Development and Staging |
| OD-0012-1 | Which household roles exist, several owners, and the last owner's account closure. Decided by the founder on 2026-11-02: `owner` and `member` (ADR-0012 R20) | Founder | Nothing; the creator of a household is its `owner` |
| OD-0011-1 | Whether account registration is gated by risk screening. Decided by the founder on 2026-11-02: no screening in Wave 1, revisited before beta | Founder | Nothing; the flow has no screening state |
| OD-ID-002-01, OD-ID-003-01 | Invitation validity and what marks an invitation sent | Founder | Joining by invitation (AC-05), deferred to the wave that ships invitation sending |
| OD-SEC-002-11, OD-SEC-002-12 | Turnstile flows, widget mode, keys and the specification additions | Founder | The challenge widget, only if FIX-ID-002 bound a challenged route |
| OD-SEC-002-15 | Where HSTS and `nosniff` are set for the API | Founder | HSTS; not the client CSP |
| OD-SEC-002-08 | The 429 category | Founder | Nothing here: the client reads `code` and `Retry-After` |
| OD-ID-001-01 | Terms of service and privacy notice text and version: legal text; no source owns it (`docs/04-domains/01-customer-identity.md`) | Founder with counsel | Beta, not the build: a governed placeholder marked "not for release" is shown, and its version is server data |
| FD-14 F-1 | Counsel review of FD-14 statements 1 to 7 | Founder with counsel | Beta, not the build |
| FD-14 F-4 | Retention of data stored on devices | Founder; engineering proposes | Nothing while the client keeps only session material |
| OD-HO-001-05 | Client error reporting and analytics vendor (Constitution section 33, "final observability provider") | Founder | Delivery of client reports and analytics; the port has no vendor adapter |

The generator choice and the E2E runner wiring are engineering decisions delegated by the owner (FIX-API-002, owner decision of 2026-10-31; Workspace Specification section 3 names Playwright). Each new development dependency is recorded for the owner in the plan, as `yaml` was in FIX-API-002 (D2).

## Definition of Done

- [x] Architecture rules satisfied: no business rule in client code, no vendor SDK outside its adapter, no server-only import in browser code
- [x] Migrations tested (none; stated)
- [x] Contracts updated: generated client current; no hand-written contract
- [x] Tests pass: unit, integration, contract, E2E, failure, accessibility
- [x] Observability added: correlation per action, client reporting port, defined funnel events
- [x] Failure/Ops behavior implemented: every failure flow above has a state and a support path
- [x] Docs updated: `apps/homeowner/README.md`, `packages/api-client/README.md`, `packages/auth-client/README.md`, `packages/README.md`, `tests/README.md`, `.env.example` public keys
- [ ] Independent review recorded at tier HIGH (authentication); `/security-review` run (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge

## Dated note, 2026-11-04 (FIX-ID-005 merged; re-proof and ADR-0014)

FIX-ID-005 is on `main` and the E2E journeys now run on the real Customer & Identity `Authorizer`. ADR-0014 decisions 1 to 4 (authentication facts through the port, recent sign-in within 15 minutes, multi-factor declaration, email-verification system actor `identity.email-verification`) are implemented here; decision 5 (the "sign in again" screen) is not. The Stytch browser adapter gained password creation at sign-up and passkey registration for a signed-in user (additive to the frozen sign-in port). Everything about the live Stytch project remains unverified until the owner's sealed variables exist (OD-HO-001-03). Record: `docs/implementation/FIX-HO-001-plan.md` sections 2.7 to 2.10.

## Dated note, 2026-11-04 (review fixes; sign-in methods offered)

The homeowner app offers **email code only** for now. Password and passkey sign-in stay in the adapter but are hidden, and Google and Apple appear only when configured (neither has provider credentials yet), because no screen creates a password or a passkey. **No requirement owns** password sign-up with email verification, password reset, or passkey registration, and a password created in the provider's SDK has an unverified email, so such an account would stay at `/account/pending`. These are questions for the founder's next round; no screen is built here. The offered methods are one configuration (`HOMEOWNER_OFFERED` in `apps/homeowner/src/lib/sign-in-provider.ts`), so they return with one change. Renewal on a refused credential is now done once through the session controller before the person is asked to sign in again.


## Dated note, 2026-11-04 (completion evidence)

Evidence is in the pull request body and `docs/implementation/FIX-HO-001-plan.md` section 2.9, battery at `07e6dcb`. Fifteen of sixteen in-scope criteria are ticked on tests; AC-05 is deferred (invitations). **Live Stytch is unverified**: AC-03 and AC-12 are proven on the test provider only, and sign-in stays off (`AUTH_PROVIDER` `unselected`, `PUBLIC_AUTH_PROVIDER` `none`) until the owner's sealed variables exist and a separate flip change runs. Two Definition of Done boxes stay open: the independent review is recorded at tier HIGH (plan section 2.3 and 2.11) but a `/security-review` run is not evidenced, and the progress report row is set by the reconciliation after merge.
