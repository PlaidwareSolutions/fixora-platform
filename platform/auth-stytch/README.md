# @fixora/platform-auth-stytch

The Stytch adapter of the `AuthenticationProvider` port of `@fixora/platform-auth`, created by
**FIX-HO-001** (decision D5 of `docs/implementation/FIX-HO-001-plan.md`; the provider choice is the
founder's OD-HO-001-01). Server-only (Node preset), no vendor SDK. It follows the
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

- **`createStytchServerSignInProvider({ config, appEnv?, fetch?, timeoutMs?, apiOrigin? })`**
  (FIX-SEC-005 D10): the server sign-in adapter of the staff backend-for-frontend, implementing
  `ServerSignInProvider` of `@fixora/platform-auth/staff-session` over the vendor's backend API with
  the same basic authentication and no SDK. Calls: `POST /v1/otps/email/send` (login-only: it never
  creates a provider user; an unknown address answers `sent` with no attempt), `POST /v1/otps/authenticate`
  (an 8-hour session from `STAFF_SESSION_MAX_AGE_MS`), `POST /v1/sessions/authenticate` with the session
  token and no duration (so it never extends a session), `POST /v1/sessions/revoke`,
  `GET /v1/users/{user_id}` (a verified `totps` entry), `POST /v1/totps` (refused when a verified
  authenticator exists) and `POST /v1/totps/authenticate` with the session token. An answer without a
  user, a session token, a three-part JWT or a strict ISO 8601 UTC `started_at` is not trusted
  (`unavailable`). `apiOrigin` replaces the vendor's host only with `http` on a loopback address (the
  browser suite's stub). Failures carry a stable reason only. `AUTH_PROVIDER` is not consulted; the
  three Stytch keys are required. Unverified live (G-SEC-005-1).

## What it reports (G-PROD-006-4)

Both adapters take an optional `logger` and `telemetry`; the API and the staff applications pass both.

- **Metric** `auth.provider.calls` (counter), one per call to the provider. `operation` is one of
  `session_check` (the API, once per request with a credential), `session_refresh`, `session_revoke`,
  `email_code_send`, `email_code_confirm`, `authenticator_read`, `authenticator_enrol`,
  `authenticator_confirm` (the staff applications). `outcome` is one of `ok`, `refused`, `throttled`,
  `provider_error`, `timeout`, `unreachable`, `credentials_rejected`, `unreadable`.
- **`refused` is a closed list per operation**: the provider's names for a wrong code, an ended session or
  an address it does not know (`REFUSALS` in `sign-in.ts`; `INVALID_ERROR_TYPES` and
  `EXPIRED_ERROR_TYPES` for a session). Any other `4xx` is `unreadable`, or `throttled` or
  `credentials_rejected`, and is logged, whatever the person is told. The names are unverified against a
  live project: if a plain wrong code is logged as `unreadable`, its name is missing from the list.
- **Log line** `authentication provider call failed` for every outcome but `ok` and `refused`:
  `provider`, `operation`, `outcome`, `http_status` when there was an answer, `duration_ms`. Level
  `warn`; `error` for `credentials_rejected`, which is this deployment's own project id or secret.
- **Reporting never changes a result:** a logger or a meter that throws is ignored.
- **Visible today:** the log lines. The counts are written at `debug`; the staff applications log from
  `info` and have no setting for it, so their counts appear nowhere until a metrics vendor is chosen.
- **Never:** the credential, a code, an address, a user id, the request path or the provider's text.
- **Not covered:** homeowners, contractors and technicians sign in from the browser straight at the
  provider, so no server adapter sees a failure there. What `fixora-api` does with the reports of those
  apps stands in `apps/api/README.md`. The owner has decided no alert threshold (OD-W11-22).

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
