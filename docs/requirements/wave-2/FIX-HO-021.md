# FIX-HO-021 - Password sign-up, email verification, password reset and passkey registration

**Status:** DONE (on the branch, by the engineering lead's instruction of 2026-11-07; merge and the live proof follow)  
**Wave:** 2 - Diagnosis (a sign-in requirement carried into the Diagnosis wave; delivered before the first invited users)  
**Sequence:** 12 of 20 (merges before the first invited users; independent of the Diagnosis rows)  
**Priority:** P0  
**Owner:** client/homeowner  
**Participating domains:** Customer & Identity (email verification, the `identity.email-verification` system actor of ADR-0014; read and commands only through the existing API)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-001, FIX-ID-005, FIX-SEC-002  
**Required reading:** FIX-HO-001 requirement, its dated notes of 2026-11-04 (ADR-0014 and "sign-in methods offered") and `docs/implementation/FIX-HO-001-plan.md` sections 2.7 to 2.10 and review finding 3; `apps/homeowner/src/lib/sign-in-provider.ts` (`HOMEOWNER_OFFERED`); `packages/auth-client/README.md`; `docs/01-business/founder-decisions/OD-HO-001-04-identity-provider.md` (decisions 2, 6, 8, 9); ADR-0013 and ADR-0014; Homeowner App Specification (sections 5, 7, 10, 11, 14, 16 to 22); Client & Experience Architecture Standard (sections 3 to 8, 15 to 17, 21 to 26); Customer & Identity Domain Specification (registration, verification); Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CAN START as soon as FIX-HO-001 is DONE on `main` (it is, 2026-11-04): it touches `apps/homeowner`, the sign-in adapter and the Identity verification path, none of which a Diagnosis row owns. It still needs a free implementation slot, and the live Stytch checks wait for the owner's sealed variables (OD-HO-001-03). It must not run beside another requirement that edits `apps/homeowner` unless a file-ownership agreement is recorded (Wave 2 lane D). The owner has not approved any early start.

## Business Objective

Let a homeowner create an account with an email address and a password, prove the email address, reset a forgotten password and register a passkey, so that the sign-in methods the founder decided on (OD-HO-001-04, decision 2: email code, passkeys, Google, Apple, and email with password) are all usable before the first invited users. Today the app offers the email code only. Password and passkey sign-in stay in the adapter but are hidden, because no screen creates a password or a passkey and no requirement owned them. This requirement is the owner.

## The problem, as found in FIX-HO-001

1. **An SDK-created password has an unverified email.** A password created in the identity provider's browser SDK leaves the email address unverified. Fixora makes an account `ACTIVE` only once its email is verified (OD-ID-002-02), so such an account sticks at `/account/pending` with no way forward.
2. **`Manage user data` is off in the identity provider's project.** The browser SDK may be unable to create a password or register a passkey until that project setting is on. It is a setting in the Stytch dashboard, an owner action, and may need turning on.
3. **The buttons are hidden by one configuration.** The methods the app offers are one constant, `HOMEOWNER_OFFERED` in `apps/homeowner/src/lib/sign-in-provider.ts`. Adding a method back is one edit, but it must happen only once the method works end to end.
4. **Google and Apple need provider credentials.** Neither has any. Google needs an OAuth client set up with Google. Apple needs an Apple Developer Program membership, which is paid; that is a spend decision and stays the owner's (OD-HO-021-01). Neither is built on assumed credentials.

## User / Actor

A person who is not yet signed in (sign-up, reset, sign-in) or an authenticated homeowner (passkey registration).

## Preconditions

- FIX-HO-001, FIX-ID-005 and FIX-SEC-002 are DONE on `main`.
- For anything live: the owner's sealed Stytch variables exist (OD-HO-001-03) and the dashboard settings the plan names are set (OD-HO-021-02). Until then every criterion is proven on the test provider and the live proof is recorded as not done.

## Trigger

A visitor chooses "create an account with a password" or "forgot password" on the sign-in screen, or a signed-in homeowner chooses to add a passkey.

## Primary Flow

1. **Password sign-up.** The visitor enters an email address and a password and agrees to the terms (the existing terms acceptance flow of FIX-HO-001). The account is created at the provider and in Fixora; the person lands on a "check your email" state, never on a screen that implies they are signed in and active.
2. **Email verification.** The person proves the address (a link or code sent by the identity provider). On success Fixora marks the email verified through the owning Identity operation (system actor `identity.email-verification`, ADR-0014), the account becomes `ACTIVE`, the `homeowner` role is assigned as for the other methods (OD-ID-002-03), and the person continues to household entry. An account whose email is unverified shows `/account/pending` with a way to resend the message and to sign out.
3. **Password sign-in.** A person with a verified password signs in with it. A sign-in with an unverified email goes to `/account/pending`, not to a dead end.
4. **Password reset.** From the sign-in screen the person asks for a reset; a message is sent; following it lets them set a new password. The response to the request is the same whether or not the address has an account (no account enumeration). A completed reset ends other sessions as the provider and ADR-0014 allow; the plan states which.
5. **Passkey registration.** A signed-in homeowner can register a passkey from an account screen (the plan names the route and records it as a proposed addition to Homeowner App Specification section 5), later sign in with it, and see and remove their passkeys. Registering or removing one requires recent sign-in (15 minutes, OD-HO-001-04 decision 6) through the existing step-up path.
6. **Methods offered.** `HOMEOWNER_OFFERED` is changed to include `password` and `passkey` only when criteria AC-01 to AC-08 pass. Google and Apple stay out of it until their credentials exist (OD-HO-021-01); the requirement ships the code path behind the configuration so that adding them is one edit and a provider setting, and proves it on the test provider.

## Alternative Flows

- A person who signed up with an email code and later wants a password adds one while signed in, with recent sign-in.
- A person who already has an account with that email and tries to sign up again is told the address is registered and offered sign-in or reset, without confirming whether it exists to anyone not holding the address.
- The browser has no passkey support: the passkey option is not shown, and nothing else changes.

## Failure Flows

- The provider is unavailable: a retryable state; no partial account is left that the person cannot recover (resend and reset remain available).
- The verification link is expired or used: a stable error state with a resend action.
- Too many attempts: the rate-limit and bot-protection baseline of FIX-SEC-002 applies to sign-up, reset and resend; the person sees a wait state, never a raw provider error.
- The provider rejects the password under its own policy: the person sees the provider's reason in plain words. Fixora sets no password rule of its own (Constitution section 33; any rule beyond the provider's is a founder value, OD-HO-021-03).
- `Manage user data` or another provider setting is off: the sign-up fails closed with a stable error and a support path, the failure is logged without the address or password, and nothing is left half-created.
- Every screen defines loading, empty, error, retry, conflict, access-denied, session-expired and offline states (Client Standard sections 8, 25, 26).

## Owned / Referenced Entities

Reads and writes the identity provider through the existing adapter only. Fixora's `User` and email-verified state change only through Customer & Identity operations.

## State Transitions

The account states of the Customer & Identity specification: a new account is not `ACTIVE` until the email is verified; nothing in the client holds an account state.

## Business Rules / Invariants

- The client never decides that an email is verified; the server records it from the provider's verified fact through the Identity operation.
- No password, one-time code, reset token, verification token or passkey credential appears in a log, event, analytics record, URL or error message.
- Vendor SDK calls stay inside the sign-in adapter; no vendor name outside it.
- The email code method keeps working unchanged.

## Policy Decisions

None in the client. The 15-minute recent sign-in rule is applied by the server for passkey registration and removal.

## Authorization

Sign-up, verification and reset are unauthenticated by nature and rate limited; passkey registration needs a session and recent sign-in; the API authorises.

## API Contracts

Only existing routes if possible. If the verification path needs a new Identity route or a change to the verification callback, the plan lists it and the generated client and OpenAPI contract are updated.

## Events Published

Only those Customer & Identity already publishes for registration and verification (for example the account-activation event of FIX-ID-004); none new unless the plan shows a need.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected; the plan states if any.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

Sign-up, resend and reset requests carry an idempotency key where the API route is a Fixora mutation; provider calls are retried only where the provider documents them as safe.

## Concurrency

Not applicable beyond the account version of the Identity operations.

## Audit Requirements

The verification is audited by the Identity operation (actor `identity.email-verification`). Passkey registration and removal are audited server-side if they pass through Fixora; otherwise the plan records that the provider holds that record.

## Observability

Funnel events by name (sign-up started, verification sent, verified, reset requested, reset completed, passkey registered); no email address, password, token or credential in any event or log.

## Security / Privacy

`Cache-Control: no-store` on authenticated and token-bearing pages; reset and verification tokens are removed from the address bar after use; no account enumeration on reset, sign-up or resend; the referrer is not sent on pages that carry a token. This requirement is security-sensitive and is reviewed at tier HIGH.

## Offline Behavior

Online only for every step here.

## Realtime Behavior

None.

## Ops Fallback

An account stuck unverified can be helped by the support path (FD-15 placeholder) and by the audited script of OD-W2-05 until the Operations shell exists; the requirement adds no staff tool.

## Feature Flags

None: the offered methods are the configuration `HOMEOWNER_OFFERED`.

## Acceptance Criteria

- AC-01 A visitor creates an account with an email address and a password; it is not `ACTIVE`, and the person sees a "check your email" state.
- AC-02 Proving the email address makes the account `ACTIVE` through the Identity operation with the `identity.email-verification` actor, assigns the `homeowner` role, and lets the person reach household entry. The account no longer sticks at `/account/pending`.
- AC-03 An unverified account that signs in lands on `/account/pending` with resend and sign-out, and a resend is rate limited.
- AC-04 A verified password account signs in with its password; a wrong password gives the same answer as an unknown address.
- AC-05 Password reset works end to end on the test provider, answers the same for known and unknown addresses, and cannot be completed with an expired or used token.
- AC-06 A signed-in homeowner with recent sign-in registers a passkey, signs in with it and removes it; without recent sign-in the step-up screen appears first.
- AC-07 `HOMEOWNER_OFFERED` includes `password` and `passkey` after AC-01 to AC-06 pass, a test fails if a method is offered that has no working screen, and the email code flow is unchanged (the FIX-HO-001 criteria still pass).
- AC-08 No password, code, token or credential is present in any log, event, analytics record, URL or error message (capture test).
- AC-09 The Google and Apple code path is reachable on the test provider and absent from the screens while their credentials are not configured.
- AC-10 Accessibility checks pass on every new screen (keyboard, labels, error association, focus, no colour-only state; Client Standard section 22).
- AC-11 Live proof against the real Stytch project (sign-up, verification, reset, passkey) is recorded when the owner's variables and dashboard settings exist; until then the report says live was not verified.

## Unit Tests

Form and state tests; the sign-in adapter's password, verification, reset and passkey methods against the SDK stand-in; the offered-methods guard.

## Integration Tests

The homeowner app against the composed API with the test provider: sign-up, unverified account, verification, role assignment, rate limits.

## Contract Tests

Generated client and OpenAPI current, if any route changed.

## E2E Tests

Playwright: sign up, pending, verify, enter household; reset; passkey registration and sign-in with a virtual authenticator; email code sign-in unchanged.

## Failure Tests

Provider down; expired and reused token; `Manage user data` off (fail closed); rate limit; enumeration (same answer for known and unknown).

## Out of Scope

- Google and Apple sign-in screens going live (OD-HO-021-01: credentials, and for Apple a paid developer account, are the owner's spend decision).
- SMS or phone sign-in (decided against, OD-HO-001-04).
- Technician, contractor and staff sign-in screens and the staff multi-factor screens.
- Email delivery by Fixora's own Engagement domain (the identity provider sends these messages).
- A Fixora password rule beyond the provider's (OD-HO-021-03).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-HO-021-01 | Provider credentials for Sign in with Google (an OAuth client) and Sign in with Apple (a paid Apple Developer Program membership). Apple's membership is a spend decision | Founder (spend); sealed variables by the owner | Offering Google or Apple in `HOMEOWNER_OFFERED`; nothing else |
| OD-HO-021-02 | Turn on `Manage user data` (and any other SDK setting the plan names) in the Stytch project for Development and Staging | Owner (dashboard action, with the sealed variables of OD-HO-001-03) | The live proof (AC-11) and offering password and passkey in a real environment |
| OD-HO-021-03 | Any password rule beyond the provider's own policy | Founder (a value; none is proposed) | Nothing; the provider's policy applies |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [x] Migrations tested (or none, stated): none
- [x] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable (one operation added, no event)
- [x] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [x] Observability added; no sensitive content in logs, events or analytics
- [x] Failure and Ops behaviour implemented as stated
- [x] Docs updated: package and app READMEs, `docs/runbooks/` where named (no runbook named)
- [x] Independent review recorded at tier HIGH (authentication); `/security-review` run (operating model section 3): plan section 3.7
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge (left to the lead's reconciliation)

## Acceptance criteria status (2026-11-07, branch head `3d8d336`)

- [x] AC-01, AC-02, AC-03, AC-04, AC-05, AC-06, AC-07, AC-08, AC-09, AC-10: proven by the tests listed in `docs/implementation/FIX-HO-021-plan.md` (sign-up is email first after the review round; passkeys need an `ACTIVE` account).
- [ ] **AC-11: NOT DONE.** Live proof against the real Stytch project was not run and is recorded as not verified. The owner's Stytch settings cue (`Manage user data`, the passkey domain and the reset redirect URL; OD-HO-021-02) fires at merge, after which the live checklist of plan section 2 (eight items) runs.

# Amendment 2026-11-07: Policy Decisions, the 15-minute rule for passkeys

Passkeys are registered and removed at the identity provider, from the browser, so no Fixora route is on that path and the server cannot refuse the provider call. The server's verdict on the 15-minute rule is the check `GET /api/v1/me/recent-sign-in`, which the client must pass first; it is **advisory**, not an enforcement point, until the founder decides on server-mediated registration (an ADR; hand-off H1 in `docs/implementation/FIX-HO-021-plan.md`). The same check refuses an account that is not `ACTIVE`, so no passkey is added or removed before the address is proven.

# Amendment 2026-11-07: Primary Flow 1, sign-up is email first

Sign-up sends a code, confirms it and only then sets the password inside the provider's fresh email-factor window, so no account holds a password or passkey before its address is proven. A password created first (as Primary Flow 1 reads) could be used to take the account over once the real owner verifies.
