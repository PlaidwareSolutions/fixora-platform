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

Run the homeowner web server on its default port 3101 (`E2E_WEB_PORT` unset or `3101`) for a whole
`chromium` run: the mocked `ho-003`, `ho-009` and `ho-010` specs hard-code that CORS origin and fail
on any other port.

```sh
pnpm --filter @fixora/e2e-tests exec playwright install chromium firefox   # once per Playwright version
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

## FIX-VS-003 part 2a additions

- The E2E composition now runs the **real** Marketplace Supply and Trust & Risk compositions of the
  bootstrap (same adapters over the decision pool) and the real override scope, instead of the stub
  Supply routes. Test-only differences: loopback evidence store and E2E evidence limits, a one-hour
  invitation lifetime (the real value is `ORGANIZATION_INVITATION_LIFETIME_MS`, OD-W3-08: 7 days in the development and staging manifests), and the interim agreement
  version the environment serves outside production. The loopback storage's CORS names the
  requesting origin when it is one of `E2E_WEB_ORIGIN`'s listed origins.
- Fail-closed by default (no policy version, the real step gate undetermined). Control endpoints:
  `POST /supply/fixture-policy {codes}` (a FIXTURE `technician.compliance` version through Trust &
  Risk's own commands), `POST /supply/step-gate {allow}`, `POST /supply/blocks {token, technician_id}`.
- `harness/supply-fixtures.ts`: `seedContractorAdmin()` (staff creates the company and issues the
  administrator's link; the administrator accepts it, all over the real API; closes FIX-CON-004
  hand-off H-D), `confirmServiceZone`, `activateFixturePolicy`, `setStepGateFixture`, `placeBlock`,
  `tokenOf`, `data`.
- `specs/vs-003-onboarding.spec.ts`: the ten-step journey, nothing mocked (plan section 7).

## FIX-VS-004 Part 2a additions

- Three control endpoints, all test-only (`apps/api/src/test-support/`, never in a deployable):
  `POST /fulfillment/technicians {contractor_id, tokens, credential_code}` (the Wave 3 onboarding
  outcome for registered principals: membership, the technician role, an `ACTIVE` technician, one
  `VERIFIED` credential; no skill, zone or availability), `POST /fulfillment/jobs/run` with `job`
  and `advance_minutes` (one run of the worker's `match`, `retry` or `expire` job, composed as
  `fixora-worker` composes it with automatic matching on, optionally later than the wall clock) and
  `POST /fulfillment/consumers {on}` (the worker's Fulfillment consumers fed by the in-process outbox
  dispatcher; off by default, so earlier specs are unchanged).
- `harness/fulfillment-fixtures.ts`: `seedActiveTechnicians`, `runFulfillmentJob`,
  `setFulfillmentConsumers`.
- How the job stand-in differs from `fixora-worker`: the unfulfilled-request escalation job is not
  exposed (only `match`, `retry`, `expire`); `advance_minutes` moves only the jobs' clock and the
  candidate pool's clock (Trust & Risk and the API keep the wall clock); there is no schedule,
  lease or job log line; the consumers are fed in process by the composition's dispatcher, not
  over Redis.
- `specs/vs-004-book-match-dispatch.spec.ts`: the dispatch run sheet's phases in a homeowner and two
  technician browsers plus the staff routes, nothing mocked. It runs last in the `chromium` project
  (its fixture versions must not be active while the earlier fail-closed specs run) and retires the
  matching version (Staff B's real retire route) and the scheduling and booking-blocks fixtures it
  activated; the compliance and freshness fixtures stay active, as every spec that activates them
  leaves them.
- `scripts/exit-journey-no-mock.test.mjs` (under `pnpm workspace:test`): fails when a `vs-*` spec
  intercepts, fulfils or stubs a request (founder round 20, D-12).

## FIX-VS-005 and FIX-VS-006 Part 2a additions

- One control endpoint, test-only: `POST /service/consumers {on}` (the worker's Service Execution
  consumers, composed as `fixora-worker` composes them: `TECHNICIAN_ASSIGNED` creates the work order,
  `TECHNICIAN_ARRIVED` records the visit; fed by the in-process outbox dispatcher; off by default, so
  the specs that create their work order through `POST /manage/work-orders` are unchanged).
- `harness/fulfillment-fixtures.ts`: `setServiceConsumers`.
- `specs/vs-005-006-service-execution.spec.ts`: the service execution and scope change journey in a
  homeowner and a technician browser plus the named engineer's staff routes, nothing mocked (the
  plans' section 10). It runs in the `chromium` project after `vs-004` and leaves the same fixtures
  as it found them: it retires the scheduling and completion-evidence fixtures and switches both
  consumer sets off. The technician's findings leg runs on a throttled link (Chromium's own network
  emulation over the DevTools protocol), then offline (`context.setOffline`).

## FIX-VS-007 Part 2a additions

- Control endpoints, all test-only (`apps/api/src/test-support/e2e-server.ts`): `POST
/commerce/policies` and `/commerce/policies/retire` (fixture versions of the fee, refund and payout
  release rules), `POST /commerce/consumers {on}` (the worker's Commerce consumer on the in-process
  outbox dispatcher; off by default), `POST /commerce/jobs/run` (one run of a named payout job, in
  place of the worker's schedule), `POST /payments/report` (the provider's report that a payout was
  paid, signed with the test verifier's secret and sent to the real webhook route) and `GET
/payments/sent` (what the scripted provider was asked to charge, refund and pay out).
- `harness/payment-fixtures.ts` has a helper for each. `harness/card-fields.ts` stands in for the
  provider's card form with an init script; no request is intercepted.
- `specs/vs-007-payment-payout.spec.ts` runs in the `technician` project: one job through the homeowner, technician, Operations and contractor apps to a paid payout, with a
  payout the provider refuses; then a charge whose answer is lost, confirmed by staff, and a refund in
  two parts. A staff command waits for the page's own answer before the page is read again: a page left
  earlier keeps the request as unanswered and offers no new refund, on purpose.

## FIX-VS-010 Part 2a additions

- Four control endpoints, all test-only: `POST /engagement/consumers {on}` (the worker's Engagement
  consumers and the Operations case intake, fed by the in-process outbox dispatcher; off by default,
  so no earlier spec gets a notice), `POST /engagement/jobs/run {job}` (one run of the worker's
  `send` or `retry` job), `POST /engagement/channel-answer {notification_id}` (the channel stand-in: a
  queued notice is sent and fails permanently) and `GET /engagement/rows?source_event_id=` (read-only:
  the notices one event made).
- `harness/engagement-fixtures.ts`: `setEngagementConsumers`, `runEngagementJob`, `failDelivery`,
  `noticesOfEvent`, `ensureNoticeTemplate`, `mintOpsAgent` (the `ops_agent` role through the real
  two-person routes).
- `specs/vs-010-notifications.spec.ts`: a technician accepts and schedules on the screens and the
  homeowner reads the notices in the inbox; the preference switched off; a forced failure an
  operations agent resolves. Nothing mocked (plan section 10). It runs last in `chromium`, switches
  the consumers off and retires the scheduling fixture.

## FIX-VS-008 Part 2a additions

- Two control endpoints, both test-only (`apps/api/src/test-support/e2e-home-learning.ts`):
  `POST /home/consumers {on, refuse?}` (the worker's six Home Intelligence learning consumers, fed by
  the in-process outbox dispatcher; off by default; `refuse` names one that does its work and then
  throws, the forced projection failure: three attempts without a pause, then an open
  `platform.job_failures` row) and `POST /home/redeliveries/run` (one run over the operator's pending
  redelivery requests, in place of the worker's `event-redelivery` job).
- `harness/home-learning-fixtures.ts`: `setHomeConsumers`, `runHomeRedeliveries`.
- `specs/vs-008-twin-learning.spec.ts`: the homeowner books, the technician records a finding and a
  part fitted to the furnace and completes, the homeowner signs the work off and reads the service
  history and the equipment page on a desktop and a phone; a second technician's different serial
  number is not learned; a forced projection failure is repaired by a platform administrator.
  Nothing mocked (plan section 11). It runs in `chromium` and leaves the fixtures as it found them.

## Service workers (FIX-HO-018)

The homeowner app registers a service worker. The `chromium` project blocks service workers
(`serviceWorkers: 'block'`) because its specs mock API answers with `page.route`; the `pwa` project
runs `specs/ho-018-*.spec.ts` with service workers allowed and depends on no other project:
`pnpm --filter @fixora/e2e-tests exec playwright test --config src/playwright.config.ts --project pwa`.

The technician app registers one too (FIX-TECH-015). The `technician` project blocks service workers
for the same reason; the `technician-pwa` project runs `specs/tech-015-*-pwa.spec.ts` with service
workers allowed, after `chromium` (its jobs need the fixture policies the `technician` project also
waits for): `... --project technician-pwa` (add `--no-deps` when the fixture order does not matter
locally). The mocked states spec `tech-015-update-states.spec.ts` runs in `technician`.

## FIX-VS-012 part 2a additions

- The Management app, `next start` on 3107 (`E2E_MANAGEMENT_PORT`), signed in through the same provider
  stand-in as the Operations app. Playwright refuses to start when something already listens there.
- The scripted partner of the API composition (`apps/api/src/test-support/e2e-partner.ts`) and the
  worker's Ecosystem consumers and jobs over it, on a real scheduler with short intervals. Off by
  default. `setPartnerLane(on)`, `setPartnerMode('answering' | 'holding' | 'down')` and `partnerState()`.
  `holding` keeps every call waiting until the mode changes, so a test can say that something happened
  while the partner did not answer. No spec runs a job by hand.
