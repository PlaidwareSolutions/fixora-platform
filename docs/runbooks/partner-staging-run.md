# The partner run on Staging (FIX-VS-012 Part 2 run sheet)

**Owner:** ecosystem (FIX-VS-012). **Plan:** `docs/implementation/FIX-VS-012-plan.md`, sections 5 and 7. **Homeowner journey used:** [Dispatch run on Staging](dispatch-staging-run.md). **Rehearsal:** `tests/e2e/src/specs/vs-012-partner-outage.spec.ts` runs the same screens on the local stack, with shorter waits.

> **Status: not run.** Written on 2026-12-28, corrected on 2026-12-29: one new visit, not two. Nothing here has been tried on Staging. The run record at the end is empty and is filled in only from the run itself.

It proves the exit gate of Wave 10 on Staging: a partner that stops answering does not reach a homeowner. There is no real partner. Fixora's worker sends signed test messages to a receiver on Fixora's own Staging API. Every person and home is synthetic.

It takes **a booking on an earlier day and then two sessions, at least 9 hours apart**. A failing message is tried six times over about 8 hours and 36 minutes before it is given up, and this run does not shorten that. Start the outage one day and finish the next.

**Only one visit is made in this run, and session 1 is on its day.** A booked block must start at least 24 hours after the booking, and "I'm on my way" is accepted only on the day of the visit, so two whole visits do not fit in one session. The visit with the partner **healthy** is therefore the one already recorded: the run of 2026-11-26, `docs/implementation/FIX-VS-004-plan.md` section 10.

## Who does what

| Name here | Does |
| --- | --- |
| Owner | sets the secret and changes the switch on Railway. Nobody else does this |
| Staff | presses every button on the Management screen; `platform_admin` with an authenticator |
| Runner | plays the homeowner and the technician of the dispatch run |
| Lead engineer | reads Staging's logs and database (read only) and writes the run record |

No secret, code or session goes into chat, a ticket or the run record.

## Before the first session

| # | What | How to check |
| --- | --- | --- |
| B1 | The Management app is reachable by the staff only, behind Cloudflare Access (OD-W8-13), and Staff can sign in | Staff opens "Partners and integrations" |
| B2 | Staging runs a commit that has FIX-VS-012 Part 2b | the deployment list; `node scripts/railway/smoke.mjs --environment staging` |
| B3 | `INTEGRATION_SCRIPTED_PARTNER` is `off` on `fixora-api` and `fixora-worker` | the manifest and the live value |
| B4 | The receiver does not exist yet | a POST to `https://fixora-staging-api.nawazcoded.me/webhooks/integrations/fixora-test-receiver` answers 404 |
| B5 | Everything the dispatch run needs | its own list |
| B6 | Open items and integrations today | write down the counts on the Management page |
| B7 | On an earlier day the Runner has booked a request for the day of session 1, and the Technician has accepted it and set the visit time (dispatch run, phases 0 to 7) | the homeowner's page: "Your appointment is scheduled" |
| B8 | The Runner has also made a published result that is not booked yet, for the booking of section 5 | "Request a technician" is shown on it |

## Session 1

### 1. Switch the partner on (Owner)

1. Make a random secret of at least 32 bytes in the password manager. Set it as `INTEGRATION_SECRET_TEST_RECEIVER` on **both** `fixora-api` and `fixora-worker` of Staging, sealed, the same value.
2. Set `INTEGRATION_SCRIPTED_PARTNER` to `answering` on both, and redeploy both.
3. Lead: each start log has one line "started with the SCRIPTED PARTNER (not the product)" with `answering`. A program that does not start names the setting that is wrong.
4. Lead: the POST of B4 without a signature now answers 401.

While the switch is not `off`, `apply.mjs verify` reports it as a difference from the manifest. That is expected. **Nobody runs `apply` until the end of session 2.**

### 2. Connect the partner (Staff, on the screen)

| # | Do | Expected |
| --- | --- | --- |
| 1 | Create a partner with a label for this run | "The partner was created" |
| 2 | Create an integration with the label `scripted-partner` | "The integration was created", Draft |
| 3 | Register the endpoint `https://10.0.0.5/in` | refused, `INTEGRATION_ENDPOINT_REFUSED`; no endpoint is listed |
| 4 | Register `https://fixora-staging-api.nawazcoded.me/webhooks/integrations/fixora-test-receiver` | "The endpoint was registered" |
| 5 | Add a credential reference: purpose "outbound signing", this endpoint, variable name `INTEGRATION_SECRET_TEST_RECEIVER` | "credential references were changed" |
| 6 | Configure, then test | "The test answered: passed" |
| 7 | Grant the entitlement `WEBHOOK_TEST` | "The entitlement was granted" |
| 8 | Activate, then reload the page | Active; neither the secret nor its variable name is on the page |
| 9 | Send a test delivery. Wait up to a minute | the delivery is acknowledged after one attempt; no item for a person |

Lead: the API log has one accepted request on the receiver's address for that delivery.

### 3. The comparison: a visit with the partner healthy (Lead)

Copy from the recorded run (`docs/implementation/FIX-VS-004-plan.md` section 10) each state the homeowner saw, in order, from booking to "Your technician has arrived". Write in the record that the comparison is that earlier run, with its date. The words of some pages have changed since; compare the states and their order, not the wording.

If a second visit was booked for another day, its states before the outage may be used instead. Say so in the record.

### 4. Start the outage

1. Owner: `INTEGRATION_SCRIPTED_PARTNER` to `down` on both services; redeploy both. Lead: both start lines say `down`.
2. Staff: send one test delivery. Write down the time.
3. Lead: the delivery is retrying after its first attempt. Within 15 minutes the health check fails and raises an item for a person.

### 5. The homeowner's visit with the partner down (Runner)

1. Do the visit of B7, which is today: "I'm on my way", then "I've arrived" (dispatch run, phase 8).
2. Book the result of B8 for a later day, let it be matched, accept it and set the visit time (dispatch run, phases 4 to 7).

Together the two requests pass through every state from booking to arrival while the partner is down. The states and their order are those of section 3. No screen mentions a partner. The delivery is still not acknowledged. Cancel the request of step 2 afterwards, on the homeowner's page.

Leave the switch at `down`. Merges to `main` may go on: a restart does not lose the delivery.

## Session 2, at least 9 hours later

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Lead | read the delivery | failed for good after 6 attempts |
| 2 | Staff | open "Partners and integrations" | an item "Delivery failed final" for this partner; the integration is still Active |
| 3 | Staff | resolve it with a resolution code | "The item was resolved"; it is gone after a reload |
| 4 | Lead | read the delivery again | still failed; it was not sent again |
| 5 | Owner | switch to `answering` on both; redeploy | both start lines say `answering` |
| 6 | Staff | send a test delivery | acknowledged after one attempt |
| 7 | Staff | resolve the health item | it is gone |
| 8 | Lead | search the bodies and logs of the partner's messages for the ids of the two visits | none found |

## Closing (also when a session stops early)

1. Staff: disable the integration, once the lead accepts the run. A variable name can be registered only once in an environment, for one integration. If the run has to be repeated, keep this integration and use it again; for a new integration the owner sets one more `INTEGRATION_SECRET_...` variable with the same value, on **both** `fixora-api`, which checks the name, and `fixora-worker`, which signs with it.
2. Owner: `INTEGRATION_SCRIPTED_PARTNER` to `off` on both, redeploy both, then delete `INTEGRATION_SECRET_TEST_RECEIVER` from both, and any variable added for a repeat.
3. Lead: the POST of B4 answers 404 again; neither start log names the scripted partner; `apply.mjs verify` reports no difference.
4. The dispatch run's own closing.

Nothing is deleted from the database. The partner, its integration and its deliveries stay as synthetic records of the run.

## Run record

**Empty: not run.** One row per step. Roles, not names. No secret and no personal data.

| Step | Who (role) | Time (UTC) | Outcome | Correlation id |
| --- | --- | --- | --- | --- |
| | | | | |

- Commit on Staging: not run
- Result: not run
