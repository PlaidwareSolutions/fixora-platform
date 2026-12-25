# @fixora/auth-client

The sign-in port, session controller and deep-link store of the Fixora web clients (FIX-HO-001,
decision D3; Client & Experience Architecture Standard sections 5 and 6). Browser-safe; its root
entry is vendor-free.

## Frozen interface (FIX-HO-001 section 1.9)

| Export                                                | What it does                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SignInProvider`                                      | the port one adapter per provider implements: `methods`, `oauthProviders`, `contentSecurityOrigins` (what the app's CSP must allow), `restore()`, `signIn(request)`, `credential()`, `signOut()`                                                                                                          |
| `SignInRequest`, `SignInOutcome`                      | the steps a screen asks for (`email_code` send and confirm, `password`, `oauth` start and complete, `passkey`, `fixture`) and their outcomes (`signed_in`, `code_sent`, `redirecting`, `failed` with a stable reason)                                                                                     |
| `createSessionController({ provider, destinations })` | the session state machine (`restoring`, `signed_out`, `signing_in`, `signed_in`, `session_expired`, `signing_out`, `unavailable`), `credential()` for the API client, `markExpired()`, `endedElsewhere()` (ended in another tab: nothing sent before is sent again), `signOut()` and `onSignOut(cleanup)` |
| `createDestinationStore(sessionStorage)`              | the deep link asked for before sign-in: a same-origin path only, taken once                                                                                                                                                                                                                               |

A provider outage neither signs the person in nor out; sign-out always ends signed out, even when the
provider call fails, and runs every registered cleanup so the app drops its in-memory copies of user
data. A session state is never authority: every protected screen reads the server.

**Same person or not (FIX-AUTH-CLIENT-RENEWAL-SUBJECT, lead ruling 2026-11-29; FIX-HO-001 plan
2.15).** Every way into `signed_in` (a sign-in, the renewal inside `withRenewal`, a restore) is
compared with the person signed in before on this controller, by the provider's `subject()`. The
first arrival after a sign-out compares with nobody. A later one is the same person only when both
subjects are known and equal; otherwise (another person, or an unknown subject on either side) it
fails closed: the deep link is dropped on this controller (a reload or a redirecting sign-in starts
over; the destination is in sessionStorage), the sign-out cleanups run and the state's `epoch` moves
on, so screens keyed on it start afresh, while the session stays signed in. A renewal that changes
the person is not resent (the first person's call never goes out as the second) and does not mark
the session expired; `withRenewal` returns the first answer. A call is resent only while the
generation it was first sent under still holds: the generation moves on every such change and at
every sign-out, so a late "expired" answer, or a sign-out and sign-in during a renewal, never
resends the first person's call as someone else. Every adapter names the person: the identity
provider's adapter by the SDK's session user id, the server-session adapter by the server's opaque
value, and the fixture adapter by the uuid of its minted token (`fixture-<uuid>`, renewed as
`fixture-<uuid>-<8 hex>`); any other fixture token names nobody.

**A run bound to the person (G-CMD-RETRY-PERSON-1, lead ruling 2026-11-29).** `session.bind()`
returns a `BoundSession`, `{ withRenewal, current }`, tied to the generation of that moment.
`withRenewal` (a method) sends every call under that generation (a renewal resends only while it
holds) and, once it has moved, makes no request and rejects with `SessionChangedError`. `current` is a
function property, `() => boolean`: pass it as is (`bound.current`), call it as `bound.current()`. It
answers `false` after a person-changing arrival or any sign-out (even when the same person signs in
again), and stays `true` through a same-person renewal and an in-place re-sign-in by the same person.
A submission passes `bound.current` to `runCommand`'s `stillCurrent` (`@fixora/api-client`), which
ends the run as `aborted` with nothing sent instead of retrying under someone else:

```ts
const bound = session.bind();
runCommand((intent) => bound.withRenewal(() => send(intent), isExpiredAnswer), {
  stillCurrent: bound.current,
});
```

Bind once per USER ACTION, or once per mounted screen, not once per command: every command of one
action (a request, its PUT, its confirm, the frees of its abandoned assets, the steps of a multi-step
action) and every retry of a kept intent goes through the same `BoundSession`, and a loop checks
`bound.current()` at the top of each iteration and after every long await. The homeowner and
contractor apps bind each mounted screen's command hook and flow once (a person change remounts the
screen under `Protected`, so the new mount binds afresh). A caller that drives its own retries checks
`bound.current()` before each one.

**Residue, not handled here.** The generation moves only on what THIS controller sees: a sign-in, a
renewal, a restore or a sign-out in this tab. A person change made in another tab of the same browser
is not seen until this tab's next renewal or arrival names the other person; whether the identity
provider's browser token store is shared across tabs is unverified (registered with
G-CMD-RETRY-PERSON-1).

## Adapters

Each adapter is on its own entry, so a client bundles only the one it composes:

- `@fixora/auth-client/fixture`: development and tests only (the E2E harness's minted tokens,
  verified by the API's test composition); the token is kept in the tab's `sessionStorage` and
  removed at sign-out. The homeowner app refuses it unless `PUBLIC_APP_ENV` is `development`.
- the identity provider's adapter (OD-HO-001-04): the one module in the repository that imports the
  vendor's browser SDK (architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE`).
- `@fixora/auth-client/server-session` (FIX-SEC-005; ADR-0013 option C): the browser half of a staff
  application's backend-for-frontend. It talks only to the application's own `/session` routes with
  `credentials: 'same-origin'`, holds no token (`credential()` is always `undefined`), names no vendor
  and needs no CSP origin. `subject()` is an opaque per-person value the server returns, never the
  provider's id. Methods: the email code and the second factor. The operations app composes it.

## Boundaries

- No session material in `localStorage`, a URL, a log line or an analytics event.
- No `@fixora/platform-auth` import (server-only); the server-side verification is the API's
  `AuthenticationProvider` port.
- The transport of the credential to the API is ADR-0013 (Accepted 2026-11-03); only `credential()` and the API
  client's credential hook know it.

## Password sign-up, reset and passkeys (FIX-HO-021, additive)

The `create` flag of FIX-HO-001 is removed: creating a password at the provider starts a session with an unverified address, and a password or passkey created before its address is proven can be used to take the account over once the real owner verifies. Sign-up is **email first**, so no account holds a password before its address is proven. `SignInRequest` `{ method: 'password' }` now takes a `step`:

- `sign_in` (default): unchanged.
- `sign_up` `{ email }`: sends a verification code (a known address gets a sign-in code) and answers `code_sent`. The code is confirmed with the `email_code` `confirm` step, which signs the person in with a verified address.
- `set_password` `{ password }`: for the person who just confirmed the code (or any signed-in person): the provider's own strength check first, then `passwords.resetBySession` inside the provider's fresh email-factor window. A weak password answers `weak_password` with the provider's words in `detail` (dropped if they would repeat the password); a lapsed window is `expired`.
- `reset_start`: asks for a reset message; answers `reset_sent` for any address (only a limit or an outage is shown).
- `reset_complete` `{ token, password }`: sets the password and signs in; a spent or expired token is `expired`.

**What "the same answer" means.** Sameness is Fixora's, on screen: a known and an unknown address see the same words and the same steps. It is not network-level resistance: the provider's raw answers to a script holding the public token may still differ for known and unknown addresses, and that resistance is the provider's (FIX-HO-021 AC-11 checks it; if they differ, server-mediated sign-up and reset need an ADR, hand-off H3).

`email_code` `send` takes `attach: true` to verify the address of the live session (the pending screen) instead of signing in. `SignInProvider.listPasskeys?()`, `removePasskey?(id)` and `accountEmail?()` (and the same on `SessionController`) are additive; `registerPasskey?()` is as before. The Stytch adapter implements them through the SDK's `passwords.strengthCheck`, `passwords.resetBySession`, `passwords.resetByEmailStart`/`resetByEmail`, `otps.email.send`, `user.get` and `user.deleteWebauthnRegistration`; every method name here is unverified against a live project (FIX-HO-021 AC-11).

## Second factor and login-only email send (FIX-SEC-004 Part 3, additive)

`SignInProvider.secondFactor?` (`SecondFactorPort`: `status()`, `startEnrolment()`, `confirmEnrolment(code)`,
`challenge(code)`) is the authenticator-app factor (TOTP) of a signed-in person; the session controller exposes
`offersSecondFactor`, `secondFactorStatus()`, `startSecondFactorEnrolment()`, `confirmSecondFactorEnrolment(code)`
and `challengeSecondFactor(code)`, which refuse with `not_supported` unless the person is signed in and the
provider offers it. A code is six digits (anything else is `invalid` without a provider call); `startEnrolment`
answers the provider's secret, QR image (a `data:image/png;base64,` URL) and recovery codes, to be shown once and
held in memory only, or `not_supported` when the provider project does not offer the factor. Only the Stytch
adapter implements it (`totps.create`, `totps.authenticate`, `user.get`); it never starts a session. Its option
`createUsers: false` makes the email-code send login-only (`otps.email.send`): an unknown address answers
`code_sent` as a known one does and its code fails `invalid`. The homeowner default (`true`) is unchanged. All of
it is unverified against a live project until the owner's TOTP setting exists (FIX-SEC-004 AC-14).
