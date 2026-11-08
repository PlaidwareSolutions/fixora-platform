# FIX-HO-021 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-HO-021.md` (password sign-up, email verification, password reset and passkey registration; Wave 2, sequence 12 of 20, P0; owner `client/homeowner`; dependencies FIX-HO-001, FIX-ID-005, FIX-SEC-002 DONE on `main`). Prompt: `docs/prompts/wave-2/FIX-HO-021_CLAUDE_PROMPT.md`. Review tier **HIGH** (authentication, credentials, an external provider).
**Branch and PR:** `req/FIX-HO-021-password-passkeys`, worktree `/Users/nawaz/projects/fixora-ho021`, draft pull request #240.
**Founder decision, 2026-11-07 (relayed by the engineering lead):** this requirement delivers **password and passkeys only**. Google and Apple come later and **must not be offered**. The owner turns on Stytch `Manage user data` at the lead's cue; **no live provider proof runs in this lane** and the lane takes no Stytch, Railway, Staging or Cloudflare action. AC-11 is therefore recorded as **not done**.

The founder text read in full before this plan: OD-HO-001-04 items 2 (methods: "email one-time code, passkeys, Sign in with Google and Sign in with Apple, plus email and password"), 6 (recent sign-in, 15 minutes), 8 ("an account becomes `ACTIVE` once its email address is verified. The email code or link proves it") and 9 (the `homeowner` role at registration, by a registered system actor). Item 2 lists Google and Apple as decided methods; the 2026-11-07 decision sequences them after this requirement. Nothing in item 2 says how a password is *created* or that the sign-up message must be a link: item 8 allows "code or link", which is why decision D1 below (a code) is inside the founder text.

## 1. Phase 1 plan

### 1.1 Understanding

The server half already exists. ADR-0014 decision 4 is implemented: when the provider's verdict says the email is verified, the API pipeline runs `VerifyUser` as the registered system actor `identity.email-verification` for a `PENDING_VERIFICATION` account (the homeowner role is granted at registration, FIX-ID-005). What is missing is the **browser half**: nothing creates a password, sends the verification, resets a password, or registers a passkey, and `/account/pending` is a static page with no action. This requirement builds those screens and the adapter methods behind them, and the one small server addition the 15-minute rule needs (D7).

### 1.2 Mismatches: what cannot work as written

Each is checked against code. M1 to M4 change the design; M5 to M9 are limits recorded with their mitigation.

- **M1. The adapter's password sign-up is wrong for this requirement.** `signIn({ method: 'password', create: true })` calls the SDK's `passwords.create`, which creates the user **and starts a session** with the email unverified (FIX-HO-001 plan 2.10; the requirement's problem 1). Used as it is: (a) the person is signed in and unverified, so any screen that reacts to "signed in" leaves the "check your email" state, against Primary Flow 1; (b) a duplicate address answers with an error while a new one answers with a session, so sign-up **enumerates accounts**, against the Alternative Flows and the lead's rule; (c) no message is sent at all, because creating a password sends nothing. The `create` flag has no screen using it (grep: only the adapter, its test and the session test). **Resolution:** remove `create` and replace it with a sign-up step that creates, swallows a duplicate, sends a verification code to the address either way, and clears the local session (D2).
- **M2. "A link or code sent by the identity provider" does not happen by itself.** Nothing the SDK does after `passwords.create` sends it. Fixora must ask for it (D1). The method (`otps.email.loginOrCreate`) is the one the email-code sign-in already uses, so no new provider feature is assumed.
- **M3. "The 15-minute recent sign-in rule is applied by the server for passkey registration and removal" cannot be true as the architecture stands.** Registration and removal are calls from the browser to the provider (`webauthn.register`, `user.deleteWebauthnRegistration`); no Fixora route is on that path, so the server cannot refuse them. The API's recency check (`recentAuthentication`, ADR-0014 decision 2) applies only to a Fixora route. Making the server the enforcer would mean the server calling the provider's passkey-registration API with the project secret on the person's behalf: a material architecture change (Constitution section 31, an ADR) that this lane may not decide. **Resolution (D7):** a Fixora route `GET /api/v1/me/recent-sign-in` declared `recentAuthentication: true` that the screen must pass before it calls the provider; the screen shows the step-up when the server refuses. **Residual gap, stated plainly:** a person (or a script holding the session) can call the provider's SDK directly and skip the gate; the server cannot see it. It is a UX-level step-up with a server verdict, not an enforcement point. Owner/lead decision recorded as hand-off H1.
- **M4. "Registering or removing a passkey is audited server-side if it passes through Fixora".** It does not pass through Fixora (M3), so the requirement's own fallback applies: the provider holds that record. The gate route is audited by the pipeline's normal request log, not as a business audit entry.
- **M5. Rate limits (AC-03, Failure Flows "FIX-SEC-002 applies to sign-up, reset and resend").** FIX-SEC-002's baseline limits Fixora API routes. Sign-up, reset and resend are browser-to-provider calls, so Fixora's limiter never sees them. The provider's own limits answer (HTTP 429, mapped to `rate_limited`, the "wait state"). AC-03's "a resend is rate limited" is therefore proven on the **provider's answer** (test provider returns 429 after N requests) plus the UI wait state, and the live limit is unverified. Fixora adds no limit number of its own (that would be an invented value).
- **M6. Idempotency keys (Idempotency section).** None of sign-up, resend or reset is a Fixora mutation, so none carries a key. Not applicable; recorded.
- **M7. "Tokens removed from the address bar; referrer not sent; nothing in logs".** The reset link is built by the provider (`?token=...&stytch_token_type=...`) and its first request reaches the homeowner host with the token in the URL, so the host's HTTP request log may hold it; the page cannot prevent that. Mitigations adopted: single-use short-lived provider tokens, `Referrer-Policy: no-referrer` and `no-store` on the route, the token read once and replaced out of the address bar before anything else runs, held in memory only, never in the reporter, storage or an error. Whether Railway's edge log records query strings is unverified here: hand-off H2 (owner/lead to check). Verification uses a **code, not a link** (D1), so it has no token URL at all.
- **M8. "A person who signed up with an email code and later adds a password while signed in" (Alternative Flows).** No acceptance criterion covers it; the provider's `passwords.resetBySession` demands an email-factor within the provider's own short window, which does not match the founder's 15 minutes. Not built. The interim path works with what is built: "Forgot password" on an email-code account sets a first password. Follow-up F1.
- **M9. "A completed reset ends other sessions as the provider and ADR-0014 allow; the plan states which."** ADR-0014 says nothing about reset. Fixora keeps no session of its own (the credential is the provider's JWT, ADR-0013), so the only place other sessions can end is the provider. The adapter relies on the provider ending them (documented behaviour of its email reset: unverified here, AC-11) and the reset page says nothing more than "you are signed in on this device". Fixora cannot and does not end sessions itself.
- **M10. `/account/pending` cannot resend or sign out today.** It is a static, unguarded page. AC-03 needs a session for the resend. It becomes a guarded screen (D6).
- **M11. A wrong password and an unknown address.** The adapter maps every 4xx (other than weak password, rate limit, deployment errors) to `invalid`, so both answer the same. The same-answer property is a test, not an assumption; the provider's wording is assumed identical for both (live check, AC-11).
- **M12. Weak password versus duplicate address ordering is unknown.** If the provider checks duplicates *before* strength, a known address with a weak password would answer "sign-up continued" while a new one answers "weak password": an enumeration leak the client cannot remove. Unverified until live (AC-11); recorded as a risk with a test of the client's side (a known address with a strong password answers the same as a new one).
- **M13. The offered-methods guard.** `restrict()` filters by the offered list but nothing ties an offered method to a working screen. A test is added (D9).

### 1.3 Decisions

All adopted under the owner's rules of 2026-10-31 and 2026-11-03 (sequencing, evidence, product mechanics: adopt the recommendation and report). None selects a vendor, sets a founder/legal/commercial value, changes a deployable or spend, or meets an ADR trigger (the new route is an additive read-style route over an existing permission; D7).

1. **D1. Verification is an emailed code, not a link.** Recommended: code. Alternatives: link (needs a token URL page and its leak surface); both. Adopting it permits: no verification token in any URL; reuse of the existing code screen; founder item 8 ("code or link").
2. **D2. Sign-up = create the password, request the code for the address whether or not it was new, clear the local session.** A duplicate-address error is swallowed; any other failure surfaces by its closed reason. The person always lands on "Check your email" and enters the code; the code signs in (and verifies a new address). A known address receives a sign-in code instead. Permits: identical answers for known and unknown. Costs: a known holder gets a code mail they did not ask for (provider-limited).
3. **D3. Port change (additive; `create` removed).** `SignInRequest` password gains `step`: `sign_in` (default, unchanged), `sign_up`, `reset_start`, `reset_complete`. `SignInOutcome` gains `reset_sent`. `SignInFailure` may carry a `detail` (the provider's plain-words reason for a weak password only, dropped if it contains the password). The `create` flag is removed (no screen used it). The port is vendor-free.
4. **D4. Password reset by the provider's email link.** `/reset-password` reads the token once, replaces the URL, keeps the token in memory, sets the new password, signs the person in. Expired or used tokens end in a stable "request a new link" state.
5. **D5. Reset and sign-up answer the same for any address.** Reset start swallows every provider answer except rate limit and outage.
6. **D6. `/account/pending` becomes a guarded screen**: it reads `GET /me`, moves on when the account is `ACTIVE`, offers "email me a code" (to the address the provider session holds, shown to the person), a code field, resend, and sign out. If the address is unknown to the adapter it offers sign-out only (never a free-text address while signed in: a different address would start a different person's session).
7. **D7. Passkey management at `/account/passkeys`** (proposed route addition, Amendment 1) with list, add, remove, and the gate route `GET /api/v1/me/recent-sign-in` (operationId `confirmRecentSignIn`, permission `account.read`, `recentAuthentication: true`, no data change, no migration). The refusal reaches the person through the existing session-expired in-place sign-in path with a message naming the reason.
8. **D8. Passkey support is detected in the browser** (`PublicKeyCredential`); without it no passkey control is shown and nothing else changes.
9. **D9. `HOMEOWNER_OFFERED` = `email_code`, `password`, `passkey`; `oauthProviders` stays empty.** A test fails when a method is offered that has no screen (a table in the app maps each method to the component that renders it). Google and Apple are reachable on the test provider through configuration only.
10. **D10. The test provider for the browser** is a stand-in for the vendor's SDK injected in the browser through a development-only global, run by the real adapter code, over an identity simulator in the Playwright process; tokens are minted by the E2E control server. A second `next start` of the same build uses the identity-provider mode on its own port; the existing fixture specs are untouched. The global is read only when `PUBLIC_APP_ENV` is `development` (as for the fixture adapter), with a test that it is not read otherwise.
11. **D11. Funnel events by name:** `sign_up_started`, `verification_sent`, `email_verification_completed` (fired when the server's account state is `ACTIVE` after pending; the client never decides), `reset_requested`, `reset_completed`, `passkey_registered`, `passkey_removed`. No address, token or credential.
12. **D12. No Fixora password rule** (OD-HO-021-03): no `minlength`, pattern or strength meter on the field; the provider's reason is shown.
13. **D13. No cooldown number.** The resend button is disabled while a request is in flight; the provider's 429 shows the wait state.
14. **D14. Cache and referrer.** `Cache-Control: no-store` already covers every page; `/reset-password` gains `Referrer-Policy: no-referrer`.

### 1.4 Critique of this plan

- The largest risk is **unverified provider behaviour**: the headless SDK method names for passkey list/remove (`user.getSync`, `user.deleteWebauthnRegistration`), the `duplicate_email` error type, that `otps.email.loginOrCreate` verifies an address created by `passwords.create`, that password sign-in works for an unverified address, that reset ends other sessions. Every one sits behind the adapter and is covered by the SDK stand-in only. A wrong name fails closed (the adapter returns `unavailable`), but the first live run could find that sign-up does not verify. The code path is small and isolated so a correction is an adapter edit.
- D2 sends a sign-in code to a known holder who only wanted to sign up; a harassment vector bounded by the provider's limits. The alternative (tell the visitor the address exists) violates the lead's same-answer rule.
- D7's gate is advisory (M3). If the founder wants enforcement, an ADR is needed. Naming it "recent sign-in check" rather than "enforcement" keeps the claim honest.
- Sign-up leaves a created password if the code mail then fails; recovery exists (sign in with the password goes to pending, then resend) but the person sees a retry state rather than "created". Acceptable and tested.
- The test provider proves the adapter against a stand-in written by us; it cannot prove the vendor. The report says so.
- The development-only global is a test seam in the production bundle path, guarded by the app environment. A Development deployment whose `PUBLIC_APP_ENV` is `development` would read it too; an attacker able to set a global on the origin already controls the page. The seam is used only when the configured provider is the identity provider and the global exists.
- A second web server lengthens the E2E start by a few seconds and adds a port; no extra Actions minutes (same job).

### 1.5 Acceptance criteria mapped to tests

| AC | Proof |
| --- | --- |
| AC-01 | adapter unit test (create, code, session cleared, same outcome for duplicate); e2e `ho-021` sign-up reaches "Check your email", status not signed in, account pending |
| AC-02 | e2e: code accepted, home reached, `GET /me` shows `ACTIVE`, audit rows name actor `identity.email-verification` and the homeowner role (rows by correlation) |
| AC-03 | e2e: unverified password sign-in lands on `/account/pending`, resend works, sign-out works; resend after the provider's limit shows the wait state |
| AC-04 | adapter unit test and e2e: verified password signs in; wrong password and unknown address show the same state with the same text |
| AC-05 | e2e: reset end to end; known and unknown address show the same message; an expired token and a used token fail with the stable state |
| AC-06 | e2e with a virtual authenticator: stale session shows the step-up first, then register, sign in with the passkey, remove; API test for the gate route |
| AC-07 | unit test: offered methods and the screens table; e2e: email code flow unchanged (the FIX-HO-001 journeys still pass) |
| AC-08 | capture test: every console message, request URL, header, storage entry and reported event of the flows, searched for the password, codes and tokens; unit tests of the adapter errors |
| AC-09 | unit/e2e: with Google configured on the test provider the callback completes; with the shipped offered list no OAuth control exists |
| AC-10 | axe on each new state in e2e |
| AC-11 | **not done** (no live provider proof in this lane) |

### 1.6 Files expected to change

`packages/auth-client` (port, stytch adapter, tests, README); `apps/homeowner` (routes, sign-in methods, new pages/components, sign-in provider, security headers, reporting); `apps/api` (route `confirmRecentSignIn`, E2E control additions); `contracts/api/openapi.yaml` and the generated files; `packages/api-client` generated files; `tests/e2e` (harness additions, spec); this plan and the app README. No migration. No event. No new permission. Shared files: `apps/homeowner/src/lib/routes.ts` (a shared kernel file of FIX-HO-002; new constants appended only), `sign-in-provider.ts` and `sign-in-methods.tsx` (owned by this lane while it runs).

### 1.7 Proposed specification amendments (not applied; operating rules forbid editing specifications in a requirement branch)

# Amendment 2026-11-07: Homeowner App Specification section 5, account routes

Add `/sign-up` (create an account with a password), `/forgot-password`, `/reset-password` (token page, `Referrer-Policy: no-referrer`) and `/account/passkeys` (list, add and remove passkeys; recent sign-in required) to the homeowner route table; `/account/pending` becomes an authenticated screen with resend and sign-out.

# Amendment 2026-11-07: Customer & Identity specification, passkey recent sign-in

State that passkey registration and removal happen at the identity provider and that the API offers a recent-sign-in check (`GET /api/v1/me/recent-sign-in`) the client must pass first; the check is advisory until the founder decides on server-mediated registration (hand-off H1).

## 2. Hand-offs, owner actions, follow-ups

- **H1 (lead/founder):** enforcement of the 15-minute rule for passkeys needs server-mediated registration (an ADR) or accepting the advisory gate.
- **H2 (owner/lead):** confirm whether the hosting edge logs query strings on `/reset-password`; if it does, ask for a redaction rule.
- **O1 (owner):** turn on Stytch `Manage user data` for Development and Staging; add the app origins as allowed passkey domains and reset/redirect URLs in the Stytch SDK settings (the plan names them in the report); then the live proof AC-11 runs.
- **F1:** "add a password while signed in" (M8) as a small follow-up requirement if wanted.
- The Google and Apple screens remain out (founder decision of 2026-11-07, OD-HO-021-01).

## 3. Implementation record

(Completion evidence and the review record are in sections 3.7 and 3.8.)

### 3.1 What was built

- `packages/auth-client`: port additions (`step` on the password request, `reset_sent`, `detail` on a failure, `attach` on the email-code send, `listPasskeys`, `removePasskey`, `accountEmail`, `PasskeyEntry`); the `create` flag removed (M1). Stytch adapter: sign-up, reset start and complete, attach-send, passkey list and removal, address in memory. All additive except the removed `create`, which no screen used. **Coordination note (2026-11-07):** FIX-SEC-004 (#242) extends the same port and adapter with TOTP and factor calls; these additions touch different request variants and optional members, so a merge should be mechanical; the one shared line is the `SignInRequest` union.
- `apps/api`: `GET /api/v1/me/recent-sign-in` (`confirmRecentSignIn`), OpenAPI, generated contract and client; E2E control server: sign-in facts on mint and renew, and `POST /principals/{token}/age`.
- `apps/homeowner`: `/sign-up`, `/forgot-password`, `/reset-password`, `/account/passkeys`, guarded `/account/pending`, sign-in links, passkey control by browser support, `HOMEOWNER_OFFERED`, `OFFERED_SCREENS`, `no-referrer` for the token page, funnel names, the development-only SDK stand-in seam, navigation entry.
- `tests/e2e`: identity-provider simulator and SDK stand-in, a second homeowner server (as `localhost`, because a passkey's relying party id cannot be an IP address), leak recorder, virtual authenticator, `ho-021-password.spec.ts` and `ho-021-passkeys.spec.ts`.
- No migration (the coordinator's 0031 was not needed). No event, no new permission.

### 3.2 Deviations from the plan

- Pending-screen resend and code confirmation call the provider directly, not through the session controller, because `signing_in` would unmount the protected screen and lose the form (found while building).
- The weak-password detail is dropped whenever it contains the password as a substring (a test password of `short` against a message containing "too short" showed this; the simulator's tests now use a different probe). Safe, if occasionally terse.
- AC-02's audit check asserts the actor type `system` and the VerifyUser action; the registry key to actor row mapping is proven by `apps/api/src/email-verification.integration.test.ts` (existing).

### 3.3 Break-by-hand (each committed first, restored with `git checkout`)

| Break | Failing test (reason checked) |
| --- | --- |
| sign-up no longer swallows a duplicate | `answers a known address exactly as a new one`: got `failed`, expected `code_sent` |
| sign-up keeps the session it started | `creates the password, ends the session ...`: the call list lacked `revoke:true` |
| reset start shows the provider's not-found | `answers a known and an unknown address alike`: got `failed invalid`, expected `reset_sent` |
| password echoed in the weak-password detail | `carries the provider's own reason ... never the password`: detail present |
| spent reset token no longer one stable state | `completes with a good token ...`: got `invalid`, expected `expired` |
| token left in the address | `takeResetToken` tests: no `replaceState` call |
| `no-referrer` removed from the token page | `proxy.test`: got `strict-origin-when-cross-origin` |
| passkey change skips the server check (unit) | `changePasskey` tests: got `done`, expected `step_up` |
| passkey change skips the server check (component, browser) | `ho-021-passkeys` step-up heading never appeared |
| offered method without a screen | `fails when a method is offered that no screen makes usable` |
| test SDK read outside development | `is never read in staging/production` |
| route loses `recentAuthentication` | `routes/identity.test`: flag false |
| `minLength` added to the password field | `account-forms.test`: not to match `minlength` (first missed: the unit test did not exist; added after the break found no failure) |

### 3.4 Not run

Live provider proof (AC-11); any Stytch, Railway, Staging or Cloudflare action. The vendor SDK method names for passkey list and removal, `duplicate_email`, the verification of an address by a code after `passwords.create`, and reset ending other sessions are unverified.

### 3.5 Review round (2026-11-07): one blocker, three major, seven minor

- **B1, pre-registration account hijack: fixed in three layers.** (a) Passkey add and remove need an `ACTIVE` account: the header link is gone (the link is on the home screen, which a pending account never reaches), the passkeys screen reads the server's account state and refuses, and `confirmRecentSignIn` refuses an account that is not `ACTIVE` with `IDENTITY_ACCOUNT_RESTRICTED` (422). (b) Sign-up is email first: address, code, then the password through the provider's `passwords.resetBySession` inside the fresh email-factor window, after the provider's own strength check. `passwords.create` is no longer used, so no account created by our screens holds a password or passkey before its address is proven. This removes M1, M12, the dropped typed password and the duplicate-swallow path (no swallow remains; a known address is sent a sign-in code and sees the same screens). It supersedes the sign-up part of decisions D2 and D3 and mismatch M8 (the same provider call now serves "add a password"). (c) AC-11 checklist below. A script holding the public token can still call `passwords.create` directly at the provider; what the provider does with passwords and passkeys created before verification is the live check.
- **Stale address on the pending screen: fixed.** The adapter prefers the provider session's own address, every request other than a code confirmation or a password set starts with no remembered address, and a sign-out clears it. The attach path therefore sends a code to the session's address, not to a typed one.
- **M-1, enumeration honesty.** Sameness is Fixora's, on screen. Network-level resistance (what raw provider answers reveal for known and unknown addresses to a script with the public token) is the provider's. Stated in the port comment, the auth-client README and here; the AC-11 check below decides whether hand-off **H3** (server-mediated sign-up and reset, an ADR) is needed; H3 is in the founder-decisions register. The adapter test no longer claims "same visible effect" while asserting different calls; it asserts the same outcome and the same call pattern.
- **M-2, weak-password leak: fixed.** The provider's strength check runs before the password is set in the sign-up and add-a-password step (`set_password`), for every address; it is skipped when no address can be found for the session (the provider's own set then validates), and reset by token never runs it (the token proves the address and `resetByEmail` validates the new password itself); a test runs a known and an unknown address with a weak password and gets the same answer, with nothing sent to the set.
- **M-3, capture gaps: fixed.** The reset token must appear in exactly the recorded navigation URLs (once per visit) and in no header, body, console line, referer, storage entry or server log; codes are searched in the pending and reset specs; the API and both web servers write their output to files the specs search; a planted-token test proves the capture can fail.
- **Minor 1:** moot (no create call, no duplicate swallow). The duplicate type name stays on the AC-11 list. **Minor 2:** fixed (the sign-in failure passes the password to the detail check). **Minor 3:** the test-SDK seam comment and README now say a deployed Development environment sets `development` too; the seam is not a deployment barrier and does nothing unless script already runs on the origin (accepted, recorded under D10). **Minor 4:** the requirement carries an amendment saying the verdict is advisory; H1 and H3 are in `docs/execution/wave-2/founder-decisions-needed.md`. **Minor 5:** see H2 below. **Minor 6:** both specification amendments are applied (homeowner app specification, customer and identity domain specification). **Minor 7:** no swallow path remains; the one cross-address behaviour is that a known address receives a sign-in code and sees the same screens.
- **H2 note.** The reset token may remain in the browser's history for the page the link opened, even after `replaceState` has replaced the address of the current entry. It is single-use and short-lived at the provider; accepted.

**AC-11 live checklist (additions):**
1. Does verifying an address (a code, or a reset) clear a password or passkey created at the provider before that verification?
2. The real `duplicate_email` error type name (no longer used by our screens, still useful for a script test).
3. Does password sign-in work for an unverified address, and does `passwords.resetBySession` accept the session right after a code?
4. What the provider's raw answers reveal for known versus unknown addresses on sign-up (the code send), reset start and password sign-in. If they differ: hand-off H3.
5. The weak-password and duplicate ordering is no longer exposed, but confirm the strength check answers the same for known and unknown addresses.
6. The passkey list and removal method names; that the project accepts `webauthn.register` for the app origin; that a reset ends other sessions.

**Break-by-hand for the review round** (committed first, restored with `git checkout`, the homeowner build redone for the browser breaks):

| Break | Failing test (reason checked) |
| --- | --- |
| password may be set before the code is confirmed | `puts the code before the password`: `setPassword` was called |
| strength check removed | `checks the strength first ...`: got `signed_in`, expected `weak_password` |
| old address kept across requests | `does not offer a stale address`: got `first@example.test`, expected none |
| server accepts a pending account at the recent sign-in check | `refuses PENDING_VERIFICATION`, `SUSPENDED` and `CLOSED` |
| passkeys screen no longer reads the account state (browser) | `B1` spec: the refusal heading never appeared |
| reset token written to the console (browser) | the reset spec: the console search found the token |

### 3.6 Final small round (2026-11-07)

- **Signed-in visit to `/sign-up`:** the email stage sends a signed-in person away (as before the rework); the code and password stages are signed in by design. Without it an address typed by a signed-in person A would have its code confirmed against A's live session and the password set on A's account. Browser spec: a signed-in visit leaves and sends no code.
- **OpenAPI:** the description of `confirmRecentSignIn` no longer says "reads nothing" or "open to every account status"; it says the check reads only the caller's account status and needs a registered, ACTIVE account. Regenerated.
- **Server-log capture, claim narrowed (my choice):** the captured server logs are near-empty (startup output and request lines without query strings) and no planted secret reaches them, so the log searches are best-effort and not claimed as proof. The planted-token test proves only the browser-side capture of URLs (and, through the same recorder, headers, bodies, console and referers).
- **Code state:** a pending code is cleared with the remembered address whenever another request starts, not only at sign-out; a test confirms an old code cannot be confirmed afterwards.
- **AC-11 additions:** (a) does a code verification plus `resetBySession` end the provider's other sessions? (b) are passkeys registered before verification removed or flagged once the address verifies? Both cover the residual risk of an attacker's session surviving verification. They are in the live checklist (items 7 and 8) and in the H1 and H3 notes of the founder-decisions register.

**AC-11 live checklist (further additions):**
7. Does a code verification plus `passwords.resetBySession` end the provider's OTHER sessions (an attacker's session that existed before the real owner verified)?
8. Are passkeys registered before verification removed or flagged once the address verifies?

**Break-by-hand for the final round:** clearing the pending code removed (`a code belongs to the request that asked for it` failed: got `signed_in`, expected `expired`); the email-stage redirect moved to the wrong stage (the browser spec `a signed-in person who visits /sign-up is sent away` failed on the URL assertion; the first attempt at this break did not apply and was redone).

### 3.7 Completion evidence (branch head `3d8d336455c13cd0d44e50f49000a5785c01d65a`, 2026-11-07)

- **Battery** (`lane-battery.sh`, run 3, no edits after): lint, format:check, typecheck, test:architecture, test, build, bundles:check, contracts:validate, test:contract, events:validate, db:validate, test:integration (concurrency 1), test:integration:recovery, planning-docs check, pg18 integration and test:e2e all exit 0. CI on that exact head (run 42446400751) completed with success; Engineering Control Pilot Checks (run 42446400765) also succeeded.
- **Two unrelated flakes, recorded as such.** Run 1 failed only pg18, in `platform/retention` (`expiry-job` AC-11, two instances both "ran"); run 2 failed only e2e, in `ho-007-result` (a click on an element that kept detaching, 60 s timeout). This lane changed neither package; each passed three of three times alone, and run 3 was fully green. Earlier in the review rounds one integration run also timed out in the diagnosis-ai and ai-worker suites under heavy load from other lanes' batteries, and passed alone in seven seconds and on the re-run.
- **`/security-review`** (run by the lead): no high-confidence issues; its two notes (treat any 400 or 409 from create as a duplicate; the verdict counts any verified address on the provider user) were folded into the fix round (section 3.5).
- **Acceptance criteria:** AC-01 to AC-10 proven (tests in section 1.5 and the break table); AC-11 not done (live proof; see below).
- **Not run:** live Stytch (AC-11); any Stytch, Railway, Staging or Cloudflare action. The owner's Stytch settings cue fires at merge.
- **Live checklist (AC-11), eight items:** (1) does verifying an address clear a password or passkey created before it; (2) the real `duplicate_email` type name; (3) password sign-in for an unverified address and `resetBySession` right after a code; (4) the provider's raw answers for known versus unknown addresses (if they differ: H3); (5) the strength check answers the same for known and unknown addresses; (6) the passkey list and removal method names, `webauthn.register` for the app origin, and a reset ending other sessions; (7) does a code verification plus `resetBySession` end the provider's other sessions; (8) are passkeys registered before verification removed or flagged once the address verifies.

### 3.8 Review record

HIGH review (lead, with `/security-review`) found one blocker (B1, pre-registration account hijack through a passkey on an unverified account), three major and seven minor findings. Fix round (section 3.5): passkeys only on `ACTIVE` accounts in screen and server, sign-up redesigned email first, enumeration honesty, strength check first, capture gaps closed. Re-review: FIXES ACCEPTED WITH NOTES (no new blocker or major). Final round (section 3.6): signed-in visit to sign-up, OpenAPI text, narrowed log claim, code state, plan wording, two AC-11 additions. Lead read of the final diff (`a4aaa0a..3d8d336`): passed.
