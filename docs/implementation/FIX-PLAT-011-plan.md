# FIX-PLAT-011 - Implementation Record (worker: non-production fixture composition for the FIX-VS-011 Staging run)

**Requirement:** `docs/requirements/wave-9/FIX-PLAT-011.md` (READY; completed by this pull request). Wave 9, unnumbered row before 16 (FIX-VS-011 Part 2), P0, owner `platform`. Review tier **HIGH** (it changes a deployable).
**Origin:** gap G-VS-011-7, option A, decided 2026-12-02 under the owner's standing rule (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-7-worker-fixture-composition.md`); V-5 of the FIX-VS-011 Part 1 build.
**Plan gate:** removed by the owner (2026-10-31); every recommended option is adopted and built, marked **lead-adopted**.
**Binding:** FIX-VS-011 plan D-3 (the fixtures), D-13 and V-5; the FIX-FUL-009 D-2 and FIX-ENG-007 D-12 switch shape; OD-W9-05, OD-W7-10, G-GROW-003-1, G-GROW-004-1, G-GROW-004-2 (all stay open); `CLAUDE.md` (no invented founder value; adapters only at the composition root; no domain change).

## 1. Check before building (facts read on `main`)

| Source | Finding |
| --- | --- |
| Growth composition | `composeGrowthWorker` passes a refusing region read, refusing staff grants, the Trust & Risk frequency adapter (undeclared policy: `UNDECIDED`), no `audienceCandidates` and no `consentFreshness` |
| Engagement composition | `composeEngagementWorker` passes no `promotionalPolicy`, so `NO_PROMOTIONAL_CONTACT_POLICY` answers `null`; the delivery mode is the existing `ENGAGEMENT_PROMOTIONAL_DELIVERY` (`test` is refused in production) |
| The sweep | `createRedispatchJob` owes a published, unsettled row to every consumer that reads its version and has neither a marker nor an open failure record |
| Switch pattern | `fulfillmentMatchingModeFrom` and `engagementPromotionalModeFrom` refuse in production with a `ConfigError` before anything opens; `bootstrap.test.ts` pins it |

No domain code, migration, contract, event, route or permission changes.

## 2. Decisions (all lead-adopted)

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The switch | Section `worker_fixtures`: `WORKER_FIXTURE_COMPOSITION` (boolean, default false), `WORKER_FIXTURE_AUDIENCE`, `WORKER_FIXTURE_WATERMARK`. `workerFixtureModeFrom` runs in the bootstrap right after the promotional mode, before anything opens: production refuses; delivery mode must be `TEST` (so the recheck runs in test mode, itself refused in production); the audience and the watermark must be well formed | A switch implied by `APP_ENV=staging` (Staging must keep the deployed composition by default) |
| D-2 | Where the code lives | `apps/worker/src/fixture-composition.ts`, an adapter module of the composition root; `growth-composition.ts` and `engagement-composition.ts` take an optional `fixtures` / `promotionalPolicy` that is absent everywhere else. Nothing in `domains/` changes | Test doubles in a domain |
| D-3 | The fixtures | Names `vs011.fixture-*` (the Part 1 names, so the run record reads the same): audience candidates and property region over the configured audience, a `PERMIT` frequency answer at Growth and at Engagement under `vs011.fixture-frequency` v1, a consent freshness bound `vs011.fixture-consent-freshness` v1 of 60 seconds. The person's consent and preference are still read live, so a withdrawal stops a send; a property outside the audience is unknown and suppresses. No fixture uses `growth.promotional-frequency` or any real policy name | Declaring the real policy (OD-W9-05 is the owner's) |
| D-4 | The audience source | The deployment's variable (ids of synthetic homeowners), never the repository: the repository is public and the ids are the run's | Hard-coded ids; a database table |
| D-5 | V-5 | `createRedispatchJob` takes an optional `keepOutBefore { consumers, publishedBefore }`: the named consumers (every Growth and Engagement consumer) are not owed a row published before the watermark, so the sweep sends them none; a row owed to nobody else is settled as any finished row. Absent, nothing changes | A start-time marker write (the sweep would still re-send history); settling every old row (it would starve other domains' consumers) |
| D-6 | Start log | One warn line, `fixora-worker started with the FIXTURE composition (not the product)`, lists every fixture name, the watermark and the number of regions (no id); the start line carries `fixture_composition` at every start | Logging the audience |
| D-7 | Run sheet | `docs/runbooks/worker-fixture-composition.md`: the fixtures, how the switch is set and cleared, which rows the composition may receive | |

## 3. Acceptance criteria and evidence

| Criterion | Evidence |
| --- | --- |
| Production refuses at start, before anything opens; the test fails if the refusal is removed | `bootstrap.test.ts` (production with delivery off and with test: `ConfigError`, no database created); `fixture-composition.test.ts` (production refuses for every delivery mode, naming the key and no value) |
| Switch off (the default): composition unchanged | `fixture-composition.test.ts` (off in every environment); `bootstrap.integration.test.ts` (the real bootstrap with the switch unset: no banner, `fixture_composition: false`, the audience job succeeds); every added parameter is optional and absent |
| Switch on outside production: a campaign reaches a delivered in-app notice for a synthetic homeowner | The real bootstrap composes it (`bootstrap.integration.test.ts`, switch on); the fixture ports are the ones FIX-VS-011 Part 1 drove from campaign to delivered notice, run again in the real worker process by FIX-VS-011 Part 2 on Staging. **A test that carries a campaign to a delivered notice inside the worker process is not in this row**: it would repeat the 2,886-line Part 1 suite, and Part 2 is its evidence (named for the reviewer) |
| Every fixture is `*.fixture-*` and listed in the start log | `fixture-composition.test.ts` (pattern, uniqueness); `bootstrap.integration.test.ts` (the banner lists all six) |
| The sweep does not replay history older than the run (V-5) | `redispatch.test.ts` (scripted); `redispatch.integration.test.ts` (real PostgreSQL and Redis: with the watermark a published, unsettled row is not sent, makes no grant or marker and is settled; after the watermark it is redispatched) |
| No fixture under a real policy name, no founder value | `fixture-composition.test.ts`; the run sheet lists every value as a fixture |

## 4. Hand-offs

| # | Item | To |
| --- | --- | --- |
| H-1 | FIX-VS-011 Part 2 sets the switch on Staging at the owner's yes, records every fixture in its run record and clears it (run sheet) | Verification |
| H-2 | OD-W9-05, OD-W7-10, G-GROW-003-1 and G-GROW-004-2 stay open; the requirements that decide them replace the fixtures | the owner / Growth |
