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

## FIX-HO-002 additions

- Profile `platform-admin`: mint it, register it through the API (`registerFor`), then
  `grantPlatformAdmin(principal)` (`POST /principals/{token}/platform-admin`) inserts the
  `platform_admin` role assignment from the control server. The application's `assignRole` needs a
  registered operator and the first platform administrator has none, so the fixture is seeded the way
  FIX-ID-005's own fixtures are (the real authoriser then decides every request).
- `ensureFixtureZone()` (`harness/home-fixtures.ts`) opens the seeded placeholder region over HTTP through
  `listMarkets`, `updateServiceRegionCoverage` and `openServiceRegion`, idempotently, for the ZIPs
  `FIXTURE_ZIPS.open`; `FIXTURE_ZIPS.uncovered` is covered by no region. No contract operation attributes
  ZIPs to a community (only `renameCommunity`), so the seeded community is left as it is.
- Members are seeded: invitations fail closed (`IDENTITY_INVITATIONS_UNAVAILABLE`, OD-ID-002-01 and
  OD-ID-003-01 open), so `mintMember(householdId)` registers a homeowner and the control server
  (`POST /households/{id}/members`) adds a plain `member` row, as the FIX-HOME-005 real-actor fixtures do.
- `createHouseholdFor`, `createPropertyFor` (drains the outbox so the real consumer grants access),
  `getEffectiveConsent` and `api()` call the real API with the principal's token.

## FIX-VS-001 part 2 additions

- `GET /rows/by-correlation?id=<uuid>` on the control server (read-only; audit `action`, actor and
  request id, outbox event type, market and published flag for one correlation id; never a payload) and
  the client `rowsByCorrelation(id)`. `specs/vs-001-slice.spec.ts` uses them for the browser end of
  AC-02 (and AC-04, AC-05). The composition has no worker process or Redis, so the queue hops stay with
  the part 1 integration suite and the Staging run.
