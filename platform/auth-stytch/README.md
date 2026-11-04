# @fixora/platform-auth-stytch

The Stytch adapter of the `AuthenticationProvider` port of `@fixora/platform-auth`, created by
**FIX-HO-001** (decision D5 of `docs/implementation/FIX-HO-001-plan.md`; the provider choice is the
founder's OD-HO-001-01). Server-only (Node preset), no vendor SDK, logs nothing. It follows the
FIX-PLAT-008 adapter conventions (`platform/adapters/README.md`).

## What it provides

- **`createStytchAuthenticationProvider({ config, fetch?, timeoutMs? })`**: an
  `AuthenticationProvider` named `stytch`. `verify(credential)` sends the presented bearer
  credential to Stytch's `POST /v1/sessions/authenticate`, on `https://test.stytch.com` or
  `https://api.stytch.com` by `STYTCH_ENV`, with HTTP basic authentication from
  `STYTCH_PROJECT_ID` and `STYTCH_SECRET` (the secret is a `SecretValue`, revealed only into that
  header). A credential of three dot-separated segments is sent as `session_jwt`, anything else as
  `session_token`. Plain `fetch` (injectable for tests), `redirect: 'error'`, and an
  `AbortController` timeout (5000 ms by default, 1 to 60000 ms when given).

  | Stytch answer                                                                                          | Result                                        |
  | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
  | `200` with a non-empty string `session.user_id` (within the subject bounds of `@fixora/platform-auth`) | `{ kind: 'authenticated', subject: user_id }` |
  | another `4xx` than `429` whose `error_type` contains `expired`                                         | `{ kind: 'expired' }`                         |
  | another `4xx` than `429` (any body, readable or not)                                                   | `{ kind: 'invalid' }`                         |
  | `4xx` with `error_type` `unauthorized_credentials` (the project id or secret is wrong)                 | throws `PROVIDER_REJECTED`                    |
  | `429`, `5xx`                                                                                           | throws `PROVIDER_UNAVAILABLE`                 |
  | timeout, network failure, a `200` body that cannot be read                                             | throws `PROVIDER_OUTCOME_UNKNOWN`             |
  | a `200` that is not JSON or has no usable `session.user_id`; any other status                          | throws `PROVIDER_INVALID_RESPONSE`            |

  Every thrown value is a FIX-PLAT-008 provider failure with static labels (`provider: 'stytch'`,
  `operation: 'sessions.authenticate'`) and no cause: it never carries the secret, the credential
  or the answer. `authenticate` turns any throw into `AUTH_PROVIDER_UNAVAILABLE` (503). The verdict
  holds the subject only, nothing else of the vendor's answer.

- **`stytchSection`**, the `stytch` configuration category, composed by `apps/api`'s bootstrap
  (and so read by `scripts/railway/rules.mjs` through `SECTION_SOURCES`):

  | Variable            | Kind                     | Secret | Meaning                                          |
  | ------------------- | ------------------------ | ------ | ------------------------------------------------ |
  | `AUTH_PROVIDER`     | `unselected \| stytch`   | no     | the composed provider; default `unselected`      |
  | `STYTCH_PROJECT_ID` | text, optional           | no     | the Stytch project of this environment           |
  | `STYTCH_SECRET`     | text, optional           | yes    | the project secret                               |
  | `STYTCH_ENV`        | `test \| live`, optional | no     | the Stytch environment, which picks the API host |

- **`stytchSettingsFrom(config)`**: `undefined` while `AUTH_PROVIDER` is `unselected`; with
  `stytch`, the three settings, or a `ConfigError` with one `CONFIG_MISSING` finding per missing
  key (named by key, never by value), so the API refuses to start.

## Status

Unverified against a live Stytch project: the owner creates the Development and Staging projects
and sets `STYTCH_PROJECT_ID`, `STYTCH_SECRET` and `STYTCH_ENV` as sealed Railway variables
(OD-HO-001-03; `deploy/railway/README.md`), then flips `AUTH_PROVIDER` to `stytch` in the manifest.
Until then the deployed API composes `UNSELECTED_PROVIDER`. The error type names used for expiry
and for a refused project credential follow the vendor's documentation and are confirmed on the
first live run.

## Commands

```text
pnpm --filter @fixora/platform-auth-stytch test
pnpm --filter @fixora/platform-auth-stytch typecheck
pnpm --filter @fixora/platform-auth-stytch lint
```
