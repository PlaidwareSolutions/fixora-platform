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

## Password creation and passkey registration (FIX-HO-001, additive)

`SignInRequest` `{ method: 'password', create: true }` creates the password and starts the session at sign-up (the provider's strength rule answers `weak_password`); `SignInProvider.registerPasskey?()` and `SessionController.registerPasskey()` add a passkey for a signed-in person (`not_supported` otherwise). The Stytch adapter implements both through the SDK's documented `passwords.create` and `webauthn.register`; unverified against a live project.
