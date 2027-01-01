# The campaign run on Staging (FIX-VS-011 Part 2 run sheet)

**Owner:** growth (FIX-VS-011). **Plan:** `docs/implementation/FIX-VS-011-plan.md`, sections 8 and 11. **The worker's switches:** [The worker's fixture composition](worker-fixture-composition.md). **Rehearsal:** `apps/api/src/vs-011-growth-campaign.integration.test.ts`; for a campaign that stops, `apps/api/src/vs-009-other-sources.integration.test.ts`.

> **Status: not run.** Written on 2026-12-29 from the code; nothing here has been tried on Staging. The run record at the end is empty and is filled in only from the run itself.

It proves the exit gate of Wave 9 on Staging: staff prepare a seasonal reminder, a second staff identity approves it, a synthetic homeowner who agreed to marketing sees it in the app, and one who switched it off does not. A campaign that cannot run stops and reaches a person.

**What it does not prove.** Fixora as deployed sends no promotional message to anyone. This run switches on made-up inputs, so it proves **a fixture composition, not the product as deployed**. There is no email and no unsubscribe link (G-VS-011-8): in-app only.

## Open preconditions

The session does not start while P1 or P2 is open. P3 must be closed before the requirement can be DONE. While P5 is open, the record says so. None of them is approved by this sheet.

| # | What | State on 2026-12-29 |
| --- | --- | --- |
| P1 | The staff hosts are live behind Cloudflare Access (OD-W8-13, FIX-SEC-005) | open until its live proof is recorded |
| P2 | **Owner approval: may one person hold both staff identities in this run?** The answer of 2026-12-26 is recorded for the Wave 5 run only. Without an approval for this run, two different people are needed | **open, not approved** |
| P3 | **Owner approval of deviation L2 (G-VS-011-2):** for a person on the suppression list a send request exists, and the delivery is refused. The requirement says only the eligible get a send request | **open, not approved** |
| P4 | The owner's yes to the switches of leg 2, for this session only | asked on the day |
| P5 | **Owner approval of ADR-0022** (staff sessions in Redis): its status is "Proposed", and every staff sign-in of this run relies on it | **open, not approved** |

No real person is in the audience: OD-W9-03 and OD-W9-22 are open.

## Who does what

| Name here | Does |
| --- | --- |
| Owner | sets and clears the variables on Railway. Nobody else does this |
| Staff A | `platform_admin` with an authenticator: writes the wording, drafts and validates |
| Staff B | another `platform_admin` identity with an authenticator: approves and starts |
| Agent | an `ops_agent` with an authenticator: resolves the case |
| Homeowner 1 | synthetic, with a home in the region; agrees to marketing messages |
| Homeowner 2 | synthetic, with a home in the region; never agreed. Optional |
| Lead engineer | reads Staging's logs and database (read only), hands over the ids and writes the run record |

## Before the session

| # | What | How to check |
| --- | --- | --- |
| B1 | Staging runs the commit named in the record. **Nothing is merged to `main` during the session** | the deployment list; `node scripts/railway/smoke.mjs --environment staging` |
| B2 | The four variables of leg 2 are not set, or `off`, on `fixora-worker` | the worker's start line does not say "FIXTURE composition" |
| B3 | No campaign is `RUNNING` | Management, **Campaigns** |
| B4 | The region's id, and the ids of each homeowner and their home. The region is open | Management, **Markets**; the lead reads the others |
| B5 | Homeowner 1: on the **Privacy** page "Marketing messages" is agreed; on **Notification preferences**, "Marketing messages" is on for "In this app". Homeowner 2: neither | their own pages |
| B6 | The wording exists. No screen creates it, so Staff A uses the staff script, with a sign-in from the last 15 minutes: `createMessageTemplateVersion`, body `{"template_key": "PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER", "channel": "IN_APP", "subject": "A seasonal reminder", "body": "Synthetic wording of the Staging run: it may be time to check your heating."}`. A later version also needs `expected_version` | 201 |
| B7 | No other run needs Growth's or Engagement's older events (see leg 2) | ask |

Finish or postpone every run that waits for a **notification** first. While the switches are on, the notification consumers skip older events for good.

## The run

Each campaign is made on **Campaigns** (`/manage/campaigns`) in the same way:

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| a | Staff A | under "Audiences", a new audience with **exactly one** "Home in an open service region" (the region's id), then "Accepts this channel" = `IN_APP`, then "Has given marketing consent". Each: a reason, "Review and confirm", "Confirm: ..." | "The criterion was added" |
| b | Staff A | create a campaign of the type "Seasonal maintenance reminder" | "The campaign was created", Draft |
| c | Staff A | open it; add a version that names the audience | "The version was added" |
| d | Staff A | validate it | "The version was validated"; Staff A is told that they may not approve it |
| e | Staff B | approve and schedule: any date in the future (the server does not wait for it). Needs a sign-in from the last 15 minutes | "The campaign was approved and scheduled" |
| f | Staff B | "Start the run", with a recent sign-in | "The run was started" |

An audience that a version already names takes no more criteria, but another campaign may use it again.

### 1. A campaign that cannot run reaches a person (switches off)

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 to 6 | Staff A, Staff B | rows a to f for campaign X | started |
| 7 | Staff B | wait for the worker's next audience run, then refresh | X is Paused; nobody was sent anything |
| 8 | Lead | read the audit row `growth.campaign.run_failed` | code `AUDIENCE_SOURCE_UNAVAILABLE` |
| 9 | Agent | Operations: one case about the run. "Take the case", add a note, "Resolve", "Close" | no manual action is offered; the case is closed by a person |
| 10 | Staff B | complete X ("It is final") | Completed |

This is the forced failure. Homeowner 1 has no new notice.

### 2. The switches on (Owner, after the yes of P4)

Set the four variables as [the fixture runbook](worker-fixture-composition.md) says, on `fixora-worker` of **Staging only**, and redeploy: `ENGAGEMENT_PROMOTIONAL_DELIVERY=test`, `WORKER_FIXTURE_COMPOSITION=true`, `WORKER_FIXTURE_AUDIENCE` (the region with both homeowners), `WORKER_FIXTURE_WATERMARK` (the time now, UTC).

The Lead reads the start line: "fixora-worker started with the FIXTURE composition (not the product)", six fixtures, one region. **Nobody runs `apply` while the switches are on.** If the session stops from here on, do leg 5 at once.

### 3. The reminder arrives

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Staff A, Staff B | rows b to f for campaign Y with the same audience | started |
| 2 | Staff B | refresh until the counts of the run stop changing | with both homeowners: one sent, one suppressed |
| 3 | Homeowner 1 | open **Notifications**, in a desktop window and at phone width | the reminder, once |
| 4 | Homeowner 2 | open **Notifications** | no reminder |
| 5 | Lead | recipients, the send request, the delivery and the audit rows | the reason for Homeowner 2 is the missing consent |
| 6 | Staff B | complete Y | Completed |

### 4. Switched off means switched off

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Homeowner 1 | **Notification preferences**: "Marketing messages" off | saved; still off after a reload |
| 2 | Staff A, Staff B | rows b to f for campaign Z with the same audience | started |
| 3 | Homeowner 1 | open **Notifications** when the run has finished | only the reminder of leg 3 |
| 4 | Lead | the recipient's reason in Z | the preference (`PREFERENCE_OPTED_OUT`) |
| 5 | Staff B | complete Z | Completed |

### 5. The switches off (Owner; also when the session stops early)

1. Staff B completes every campaign of the run that is still running or paused.
2. Unset all four variables and redeploy. The Lead reads the start line: no fixture composition.
3. `apply.mjs verify` reports no difference for `fixora-worker`.
4. Homeowner 1 withdraws the marketing consent on the **Privacy** page.
5. Everyone signs out.

Nothing is deleted. The homeowners, notices and campaigns stay as synthetic records; list them.

### 6. A later booking of the same home

If Homeowner 1's home later books or completes a job in another run, the record names it as a fact and **claims no effect of the campaign** (G-VS-011-1, OD-W9-10). Do not book before leg 5 is finished.

## What the session allows

| Open acceptance criterion | Evidence |
| --- | --- |
| Part 2 passes on Staging with a forced-failure run ending with a person | legs 1, 3 and 4 complete |
| No real person receives a promotional message | the audience variable held only synthetic ids; the sentence below |
| The completion record lists the measures recorded as facts and those not evidenced | plan section 11.4, filled in from the run |

The requirement is set DONE only by the pull request that lands the completed record, and only after the owner has answered P3.

## Run record

**Empty: not run.** Roles, not names. No secret and no personal data.

The completed record contains these sentences:

- "This run proves a fixture composition, not the product as deployed."
- "No real person was in the audience. OD-W9-03 and OD-W9-22 are open."
- Fixtures used: `vs011.fixture-audience-candidates`, `vs011.fixture-property-region`, `vs011.fixture-frequency`, `vs011.fixture-consent-freshness`, `vs011.fixture-promotional-delivery-test-mode`, `vs011.fixture-redispatch-watermark`.

| Step | Who (role) | Time (UTC) | Outcome | Correlation id |
| --- | --- | --- | --- | --- |
| | | | | |

- Commit on Staging: not run
- Switches on from and to (UTC), and the watermark: not run
- Who held the two staff identities (one person or two), and the approval if one: not run
- Owner's answer on L2: open
- Result: not run
