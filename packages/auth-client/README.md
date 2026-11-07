# @fixora/auth-client

The sign-in port, session controller and deep-link store of the Fixora web clients (FIX-HO-001,
decision D3; Client & Experience Architecture Standard sections 5 and 6). Browser-safe; its root
entry is vendor-free.

## Frozen interface (FIX-HO-001 section 1.9)

| Export                                                | What it does                                                                                                                                                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SignInProvider`                                      | the port one adapter per provider implements: `methods`, `oauthProviders`, `contentSecurityOrigins` (what the app's CSP must allow), `restore()`, `signIn(request)`, `credential()`, `signOut()`                            |
| `SignInRequest`, `SignInOutcome`                      | the steps a screen asks for (`email_code` send and confirm, `password`, `oauth` start and complete, `passkey`, `fixture`) and their outcomes (`signed_in`, `code_sent`, `redirecting`, `failed` with a stable reason)       |
| `createSessionController({ provider, destinations })` | the session state machine (`restoring`, `signed_out`, `signing_in`, `signed_in`, `session_expired`, `signing_out`, `unavailable`), `credential()` for the API client, `markExpired()`, `signOut()` and `onSignOut(cleanup)` |
| `createDestinationStore(sessionStorage)`              | the deep link asked for before sign-in: a same-origin path only, taken once                                                                                                                                                 |

A provider outage neither signs the person in nor out; sign-out always ends signed out, even when the
provider call fails, and runs every registered cleanup so the app drops its in-memory copies of user
data. A session state is never authority: every protected screen reads the server.

## Adapters

Each adapter is on its own entry, so a client bundles only the one it composes:

- `@fixora/auth-client/fixture`: development and tests only (the E2E harness's minted tokens,
  verified by the API's test composition); the token is kept in the tab's `sessionStorage` and
  removed at sign-out. The homeowner app refuses it unless `PUBLIC_APP_ENV` is `development`.
- the identity provider's adapter (OD-HO-001-04): the one module in the repository that imports the
  vendor's browser SDK (architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE`).

## Boundaries

- No session material in `localStorage`, a URL, a log line or an analytics event.
- No `@fixora/platform-auth` import (server-only); the server-side verification is the API's
  `AuthenticationProvider` port.
- The transport of the credential to the API is ADR-0013 (Accepted 2026-11-03); only `credential()` and the API
  client's credential hook know it.

## Password sign-up, reset and passkeys (FIX-HO-021, additive)

The `create` flag of FIX-HO-001 is removed: creating a password at the provider starts a session with an unverified address, sends nothing, and answers a known address differently from a new one. `SignInRequest` `{ method: 'password' }` now takes a `step`:

- `sign_in` (default): unchanged.
- `sign_up`: creates the password (a duplicate address is swallowed), ends any session that creation started, sends a verification code to the address either way and answers `code_sent`. The code is confirmed with the `email_code` `confirm` step, which also signs the person in. Never leaves a session; the provider's strength rule answers `weak_password`, with its own words in `detail` (dropped if they would repeat the password).
- `reset_start`: asks for a reset message; answers `reset_sent` for any address (only a limit or an outage is shown).
- `reset_complete` `{ token, password }`: sets the password and signs in; a spent or expired token is `expired`.

`email_code` `send` takes `attach: true` to verify the address of the live session (the pending screen) instead of signing in. `SignInProvider.listPasskeys?()`, `removePasskey?(id)` and `accountEmail?()` (and the same on `SessionController`) are additive; `registerPasskey?()` is as before. The Stytch adapter implements them through the SDK's `passwords.resetByEmailStart`/`resetByEmail`, `otps.email.send`, `user.get` and `user.deleteWebauthnRegistration`; every method name here is unverified against a live project (FIX-HO-021 AC-11).
