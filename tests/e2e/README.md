# @fixora/e2e-tests

Browser end-to-end tests behind `pnpm test:e2e` (FIX-HO-001 decision D14; Repository & Workspace
Specification section 3 names Playwright). Test-time only; exports nothing.

## What runs

`turbo run test:e2e` first builds `@fixora/api`'s E2E composition (`build:e2e`, emitted to
`apps/api/dist/e2e/`, never part of the deployable image) and the homeowner app, then Playwright
starts two servers by path (`src/harness/servers.ts`) and runs `src/specs/`:

| Server              | What it is                                                                                                                                                                                                                                                               | Port (variable)           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| E2E API composition | the real `fixora-api` pipeline, routes and migrations over `DATABASE_URL` (torn down and set up at start), the fake provider of `@fixora/platform-auth/testing` and the E2E authoriser (`apps/api/src/test-support/e2e-authorizer.ts`), which stands in for FIX-ID-005's | 4310 (`E2E_API_PORT`)     |
| Control endpoint    | loopback only: `POST /principals {profile}` mints a fixture principal; `POST /principals/{token}/expire`; `POST /provider/unavailable` and `/provider/available`; `GET /ready`                                                                                           | 4311 (`E2E_CONTROL_PORT`) |
| Homeowner app       | `next start` of the built app with `PUBLIC_AUTH_PROVIDER=fixture` and `PUBLIC_APP_ENV=development`                                                                                                                                                                       | 3101 (`E2E_WEB_PORT`)     |

Profiles: `homeowner` (registered accounts are verified on their next request by a test system
actor, plan D6, since the real path waits on ADR-0014), `homeowner-unverified` (stays
`PENDING_VERIFICATION`), `no-permissions` (every authorisation denied). FIX-HO-002 and FIX-HO-003 may
append profiles, never change one.

## Running it locally

```sh
pnpm --filter @fixora/e2e-tests exec playwright install chromium   # once per Playwright version
DATABASE_URL=postgres://<user>@localhost:5432/<dedicated test database> pnpm test:e2e
```

The database must be a dedicated test database: the composition drops and recreates its schemas.
CI runs `pnpm e2e:install` and `pnpm test:e2e` in the one job after the integration suites.

## Frozen interfaces (FIX-HO-001 section 1.9)

`src/harness/index.ts`: `E2E_PORTS`, `API_ORIGIN`, `CONTROL_ORIGIN`, `WEB_ORIGIN`, `webServers()`,
`HOMEOWNER_ENV`, `mintPrincipal(profile)`, `expirePrincipal(principal)`, `failProvider()`,
`restoreProvider()`, and the Playwright `test` with the `signInAs(profile)` and
`checkAccessibility()` fixtures. Specs are named `ho-<requirement>-*.spec.ts`; each requirement owns
its own specs.
