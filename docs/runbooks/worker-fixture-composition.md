# The worker's fixture composition (FIX-PLAT-011 run sheet)

**Owner:** platform. **Plan:** `docs/implementation/FIX-PLAT-011-plan.md`. **Used by:** FIX-VS-011 Part 2 on Staging. **Never used in production: the worker refuses to start.**

The deployed `fixora-worker` cannot carry a campaign to a delivered notice (no candidate source, no frequency policy, no consent freshness bound, a promotional policy that answers `null`). With the switch on, the worker composes fixtures for those inputs so a synthetic homeowner sees a promotional in-app notice. **The run proves a fixture composition, not the product as deployed**, and its run record says so and lists every fixture below. No founder, legal or commercial value is set: OD-W9-05, OD-W7-10, G-GROW-003-1 and G-GROW-004-2 stay open.

## The fixtures (listed in the worker's start log, level warn, one line)

| Name                                           | Stands in for                                                           | Value                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vs011.fixture-audience-candidates`            | the audience candidate source (G-GROW-004-2)                            | the synthetic homeowners of `WORKER_FIXTURE_AUDIENCE`, per service region                                                                                                                                                                                                                                                    |
| `vs011.fixture-property-region`                | the property region read (the worker's read is a refusing stub)         | a fixture property is in its configured region, open and not archived; any other property is unknown, so the recipient is suppressed                                                                                                                                                                                         |
| `vs011.fixture-frequency`                      | the promotional frequency policy at Growth and at Engagement (OD-W9-05) | always `PERMIT` (at Engagement for **every** promotional notice, not only the audience: the audience is bounded at Growth; delivery mode `test` and the in-app-only channel bound the reach); the person's consent and preference are still read live, and a withdrawn consent or a disabled preference still stops the send |
| `vs011.fixture-consent-freshness`              | the consent-read freshness bound (G-GROW-003-1)                         | 60 seconds, version 1: a test bound long enough for one job run                                                                                                                                                                                                                                                              |
| `vs011.fixture-promotional-delivery-test-mode` | the promotional delivery mode                                           | `ENGAGEMENT_PROMOTIONAL_DELIVERY=test`, which the switch requires                                                                                                                                                                                                                                                            |
| `vs011.fixture-redispatch-watermark`           | the V-5 constraint                                                      | `WORKER_FIXTURE_WATERMARK`                                                                                                                                                                                                                                                                                                   |

No fixture is declared under a real policy name (`growth.promotional-frequency` stays undeclared). Quiet hours are not faked: email never reaches a sender (every channel but in-app is refused `QUIET_HOURS_UNCONFIGURED`, OD-W7-10), so only the in-app channel is evidenced.

## Setting it (Staging, at the lead's cue and the owner's yes)

Set on `fixora-worker` of Staging only, then redeploy:

1. `ENGAGEMENT_PROMOTIONAL_DELIVERY=test`
2. `WORKER_FIXTURE_COMPOSITION=true`
3. `WORKER_FIXTURE_AUDIENCE` = `{"<service region id>":[{"userId":"<synthetic homeowner id>","propertyId":"<their property id>"}]}`. Every id is a synthetic Staging identity; the value holds ids only and is a variable of the deployment, never committed.
4. `WORKER_FIXTURE_WATERMARK` = the instant the run starts, ISO 8601 (for example `2026-12-08T14:00:00.000Z`).

The worker refuses to start, before anything opens, if the switch is set with `APP_ENV=production`, without delivery mode `test`, or with a missing or malformed audience or watermark. Check the start log: the line `fixora-worker started with the FIXTURE composition (not the product)` lists every fixture, the watermark and the number of regions (no homeowner or property id).

## Which outbox rows the composition may receive (V-5)

The worker's `event-redispatch` sweep re-sends every published outbox row that no consumer marker settles. With the switch on, no Growth or Engagement consumer is run on an event **recorded before the watermark**: the sweep owes them no such row, and the consumer router skips them when a job for that event is published for another consumer (a row nobody else is owed is marked settled, as any finished row). Events recorded after the watermark flow as usual, so set the watermark at the start of the run, before the staff create the campaign. Other domains' consumers are not held back. A job already in Redis before the switch was turned on is held back the same way.

**While the switch is on, those consumers lose the older events for good** (they are settled for them, never replayed). That is acceptable on Staging for the run only, and clearing does not bring them back: use a Staging whose Growth and Engagement state the run does not need from before the watermark.

## Clearing it (end of the run)

1. Unset `WORKER_FIXTURE_COMPOSITION`, `WORKER_FIXTURE_AUDIENCE` and `WORKER_FIXTURE_WATERMARK`, and unset `ENGAGEMENT_PROMOTIONAL_DELIVERY` (back to `off`); redeploy. The deployed composition returns unchanged.
2. Pause or complete the run's campaign through the Management screens (no resume exists, G-GROW-003-2), so no job works it.
3. The synthetic homeowners, their notices and the campaign's rows stay as the run's record; nothing is deleted by hand.
