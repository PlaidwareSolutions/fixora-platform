# ADR-0014: Authentication time, factors and recent sign-in

**Status:** Accepted (2026-11-03, by the founder; drafted by engineering for FIX-HO-001, finding Z-7 and OD-ID-002-02, proposed and merged through PR #189, merge commit `536a92a`)

## Context

The founder decided on 2026-11-03 (`docs/01-business/founder-decisions/OD-HO-001-04-identity-provider.md`, items 5, 6 and 8):

- a person must have **signed in within the last 15 minutes** before staff power actions (assigning roles, reinstating users, approving or activating policies, legal holds), account closure or deletion, changing the sign-in email or phone, and money actions;
- MFA is optional for homeowners and technicians and **required for staff**;
- an account becomes `ACTIVE` once its **email address is verified**.

None of this can be enforced today, because the authentication port carries no such fact:

- `AuthenticationProvider.verify` resolves a verdict closed to `{ kind: 'authenticated', subject }`, `invalid` or `expired` (`platform/auth/src/provider.ts`), validated with exact keys.
- `Principal` is closed to `anonymous` or `authenticated` with `{ provider, subject }`, and says it carries no session metadata or claims (`platform/auth/src/principal.ts`).
- `VerifyUser` (`PENDING_VERIFICATION -> ACTIVE`) accepts only a registered system actor that `VERIFY_USER_SYSTEM_ACTOR_KEYS` names; the list is empty since FIX-ID-002 D10 ("the requirement that delivers the identity provider adapter adds its key"). With no email-verified fact reaching the API, no code can decide to verify an account, so on the real path every new homeowner stays `PENDING_VERIFICATION` and `createHousehold` refuses them.
- Stytch's session authentication answer carries, among other things, the session's `authentication_factors` (each with a type and a `last_authenticated_at` time), `started_at`, and the user's emails with a `verified` flag.

## Decision drivers

- Enforce the founder's rules server-side (Constitution section 16); a client's claim of a recent sign-in is never trusted.
- Keep the port vendor-neutral: no Stytch field names past the adapter.
- Keep `Principal` free of anything a business rule could misuse as identity or authority (it stays authentication metadata).
- Do not invent thresholds: 15 minutes and the action lists are the founder's and live in one declared place.
- Fail closed: an adapter that cannot tell the time or the factors yields "not recent".

## Options considered

| Option | Description | Consequences |
| --- | --- | --- |
| **A. Authentication facts on the verdict and the principal (recommended)** | The verdict and `AuthenticatedPrincipal` gain an optional, closed `authentication` object: `authenticatedAt` (the latest factor time, ISO 8601 UTC), `factors` (a closed set: `email_code`, `password`, `passkey`, `oauth`, `totp`, `other`) and `emailVerified` (boolean). A helper `requireRecentAuthentication(principal, { withinMs, now })` and a route declaration `recentAuthentication: true` make the pipeline refuse a stale session with a new code `AUTH_RECENT_SIGN_IN_REQUIRED` (401, not retryable without a fresh sign-in) | One small, typed extension; routes opt in declaratively; the vendor mapping stays in the adapter. `Principal` grows, so its "carries no session metadata" contract is amended |
| B. A separate step-up token | The client obtains a short-lived step-up token after re-authentication and sends it in a second header | A second credential path, a second header in CORS, and client logic for when to obtain it; duplicates what the provider already reports |
| C. Ask the provider per action | The route calls the provider for the session's factors before acting | A provider call inside business routes; couples routes to the adapter; more latency and a new failure path |

## Decision (proposed)

1. **Adopt option A.** The adapter maps the vendor's session to `{ authenticatedAt, factors, emailVerified }`; the fake provider of `@fixora/platform-auth/testing` accepts the same optional fields so tests can drive every case.
2. **Recent sign-in** is a route declaration (`recentAuthentication: true`) checked in the API pipeline after authentication and before authorisation, using one constant `RECENT_AUTHENTICATION_WINDOW_MS` (15 minutes, citing OD-HO-001-04 item 6). The routes that declare it are the founder's list; each requirement that builds such a route declares it. A principal with no `authenticatedAt` is not recent.
3. **Staff MFA** is checked the same way: routes of the staff consoles declare `requiredFactors: 'multi'`, satisfied when `factors` holds two distinct factor kinds. Homeowner and technician routes declare nothing.
4. **Email verification**: after `authenticate`, when the principal maps to a `PENDING_VERIFICATION` user and `emailVerified` is true, the API runs `VerifyUser` as a new registered system actor `identity.email-verification` (kind `automation`, owner FIX-HO-001 or the requirement that implements this ADR), added to `contracts/schemas/system-actors.json` and to `VERIFY_USER_SYSTEM_ACTOR_KEYS` in the same change. Idempotent: an `ACTIVE` user is untouched. The provider's verdict is the only source of the fact.
5. The client shows a "sign in again to continue" screen on `AUTH_RECENT_SIGN_IN_REQUIRED` and returns to the action afterwards; it never decides recency itself.

## Consequences

- `platform/auth` changes: the verdict validation, `AuthenticatedPrincipal`, the testing provider, a new error code in the API error catalog and the OpenAPI document.
- The real-path first-time journey (registration, verification, household creation) works on Development and Staging once this is implemented and the Stytch project exists; until then it works only in tests, where verification runs through the test system actor.
- Account closure and sign-in changes (FIX-ID-006, Wave 2), staff power actions and money actions declare `recentAuthentication: true` when they are built.
- No vendor field name appears outside the Stytch adapter.

## Open founder decisions

- Whether a passkey sign-in counts as two factors for staff (possession plus device biometrics) or as one; engineering's default is one.
- Whether "signed in within 15 minutes" may be satisfied by a fresh MFA challenge without a full sign-in (Stytch supports re-authenticating one factor on an existing session); engineering's default is yes, any factor authenticated within the window.

## Verification

- Unit tests in `platform/auth` for the verdict shape, the helper and fail-closed defaults.
- API pipeline tests: a route declaring `recentAuthentication` refuses a principal older than the window and a principal without the fact, and accepts a fresh one.
- Integration test: a `PENDING_VERIFICATION` user with an `emailVerified` principal becomes `ACTIVE` exactly once, audited as the `identity.email-verification` system actor.
