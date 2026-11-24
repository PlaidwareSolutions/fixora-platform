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

## Amendment, 2026-11-07 (session start time on the verdict, for the staff session age)

Founder decision round 6, item 2 (OD-OPSW-001-04, option (a), raised by FIX-OPSW-001): the 8-hour limit on a staff session (OD-HO-001-04 item 7) is enforced by a **server-side session-age check beside `requiredFactors`** in the API pipeline, in the same Stytch project that homeowners use. A separate provider project for staff (option (b)) and a project-wide provider limit (which would also cut homeowners) are not taken. Recorded by engineering under the founder's delegation of ADR notes that write down a decision already given. It changes decision 1 and decision 3 as follows and nothing else:

1. **Verdict and principal.** The optional, closed `authentication` object of decision 1 gains one field, `sessionStartedAt` (ISO 8601 UTC): the time the provider session began, as the adapter maps the provider's session start; it is not `authenticatedAt` (the latest factor time) and a re-authentication does not move it. The fake provider of `@fixora/platform-auth/testing` accepts the same field.
2. **Route declaration.** A staff route declares the age rule beside `requiredFactors: 'multi'` (decision 3); the pipeline refuses a session older than the limit with a new stable code that FIX-SEC-004 names in the error catalog and the OpenAPI document (not retryable without a fresh sign-in). The limit is one declared constant citing OD-HO-001-04 item 7 (8 hours), in the one place decision 2 already uses for the 15-minute window; this amendment adds no other value.
3. **Fail closed.** A principal with no `sessionStartedAt` is treated as older than the limit, as a principal with no `authenticatedAt` is not recent.
4. **Scope.** The rule applies to the staff consoles' routes only. Homeowner routes (30 days) declare nothing; technician routes (12 hours) are not changed here and are decided when FIX-TECH-001 is planned. A removed staff member's cut-off within minutes (OD-HO-001-04 item 7) is a separate control that this check does not provide, and FIX-SEC-004 records how it is met or states that it is not.
5. **Order.** The founder fixed the order of FIX-SEC-004: server enforcement on every staff route first, then the TOTP setting in the provider project (an owner action), then the enrolment and challenge screens. Between the first and the last step a staff member cannot pass a route that declares `requiredFactors: 'multi'`, because they cannot yet enrol a second factor. That is the intended fail-closed state, not a defect: rule R-1 of FIX-OPSW-001 already forbids any staff use of real data until all three steps are done, so nobody is locked out of work that was allowed.

## Note, 2026-11-07 (decision 3 tightened: an authenticator kind is required)

Lead ruling of 2026-11-07, recorded under delegated authority for ADR notes; founder ratification queued for the next round. Raised by the HIGH review of FIX-SEC-004 (PR #242), findings M-A and M-B. Decision 3's "satisfied when `factors` holds two distinct factor kinds" now reads: **satisfied when `factors` holds two distinct known factor kinds, at least one of them an authenticator kind (`totp` or `passkey`)**. `other` (a vendor factor the adapter cannot name) never counts. So an email code with a TOTP code, or a passkey with an email code, pass; an email code with a password or with OAuth, a passkey alone, and anything whose second kind is `other` are refused. The open founder decision on whether a passkey counts as two factors is unchanged (it still counts as one). The kinds are declared once in `platform/auth/src/recent.ts` (`COUNTED_FACTORS`, `AUTHENTICATOR_FACTORS`). A future recovery-code factor would map to `other` and so be refused by the staff rule; the requirement that adds recovery codes decides how they count. Requirement amendment: FIX-SEC-004 A-1.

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

## Note, 2026-11-08 (decision 3 ratified; three more step-up actions)

Founder decision round 8, 2026-11-08, recorded by engineering under the founder’s delegation of ADR notes that write down a decision already given. (1) The tightening of decision 3 in the note of 2026-11-07 is **ratified as merged**: two distinct known factor kinds, at least one an authenticator kind (`totp` or `passkey`); `other` never counts. (2) `revokeRole`, `suspendUser` and `retirePolicyVersion` join the 15-minute recent sign-in list of decision 2 (hand-off H-S2 of FIX-SEC-004); the route declarations and tests are engineering work owed, named here so the step-up list stays in one place. The open decision on whether a passkey counts as two factors is unchanged.

## Note, 2026-11-09 (technician session age enforced on the technician self routes)

Founder decision round 10, 2026-11-09, decision 3, recorded by engineering under the founder's delegation of ADR notes that write down a decision already given. Item 4 of the amendment of 2026-11-07 left technician routes "to be decided when FIX-TECH-001 is planned"; that plan (M5) kept the 12 hours as a value the technician client requests from the provider, and hand-off H-4 recorded that the server did not enforce it, so a thirty-day token obtained through the homeowner app passed every technician route. The founder chose **immediate server-side enforcement**. The closed rule set `SESSION_AGE_RULES` gains a second entry, `technician`: `TECHNICIAN_SESSION_MAX_AGE_MS`, **12 hours** (OD-HO-001-04 item 7), declared in `platform/auth/src/recent.ts` beside the staff constant. A route declares `access.sessionAge: 'technician'`; the pipeline's check, its order (age first), its fail-closed reading (no start, an unreadable start or a start in the future beyond the skew tolerance is too old) and its refusal (`AUTH_SESSION_TOO_OLD`, 401, not retryable) are exactly the staff rule's, at the longer limit. The "adds no other value" clause of item 2 of the amendment is superseded by this one value.

**Scope.** The technician *self* surface only: the routes whose permission is a `technician.self.*` key (`getMyTechnician`, `createTechnicianProfile`, `submitTechnicianProfile`). The rule is derived from the permission key: `routes/supply.ts` gives every route whose key starts with `technician.self.` the `technician` age, with no opt-in, and `apps/api/src/staff-routes.test.ts` asserts over the whole composed route table that every such route declares it and that the set is exactly those three, so a self route mounted anywhere without it fails the build. The technician rule adds no factor requirement (technicians sign in with one factor, as homeowners do). Homeowner routes, the contractor administrator's routes (including those that act on a technician) and the staff routes under `/manage` keep their own declarations. A future technician self route (for example the eligibility and credential reads of FIX-TECH-001 H-1) gets the rule from its key. Implementation record: `docs/implementation/technician-session-age-plan.md`.

*Note, 2026-11-23:* the technician self set now also includes `listClaimableTechnicians` (FIX-VS-003 plan section 7.5), which takes the rule from its key as stated above; `staff-routes.test.ts` pins the four routes. The decision text is unchanged.

## Note, 2026-11-09 (staff factor strength follows the allowing grant, not the route)

Lead brief of 2026-11-09, recorded under delegated authority for ADR notes; closes FIX-SEC-004 hand-off H-S1 and finding F-1 (plan: `docs/implementation/staff-grant-authorization-plan.md`). The staff rules of the amendment of 2026-11-07 (two distinct counted factor kinds including an authenticator kind, decision 3 as tightened; the staff session age) were declared per route, on the `/manage` routes. A permission a staff role shares with a homeowner or partner role is mounted on a route that serves those people too, so a staff account exercising it was never asked for the second factor. **The rule is now derived from the authorisation decision (ADR-0012 note of 2026-11-09):** the pipeline composes the process's one `Authorizer` with `enforceStaffGrantStrength` (`platform/auth/src/staff-grant.ts`), and a decision of `allow` whose `allowedBy.roleKind` is `staff` is returned only when the session shows a start no older than the staff limit (8 hours) and then two distinct counted factor kinds including an authenticator kind (`requireSessionWithin` then `requireMultiFactor`, the helpers the `/manage` routes use, with the same refusals `AUTH_SESSION_TOO_OLD` and `AUTH_MULTI_FACTOR_REQUIRED`). It holds on every route and in every call that authorises through the request's authoriser (the route's own decision, a resource function's visibility check, a handler's, a stream's), with no per-route opt-in, so it covers every current and future shared key the moment a staff grant allows it. A decision allowed through a customer, household or partner grant, or an own-context allow, is untouched: a homeowner or partner is never asked for more. The `/manage` route declarations stay (they refuse before the actor is read, and they carry the recent sign-in for the power actions); this is the floor under every other route. The recent-sign-in window is untouched. A staff member acting through their own household or partner role is not asked, because the decision names that role (ADR-0012 note).
