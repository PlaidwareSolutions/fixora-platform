# FIX-MGMT-010 - Plan (campaign/growth configuration)

**Requirement:** `docs/requirements/wave-9/FIX-MGMT-010.md` (Wave 9, sequence 10, P1; owner platform; client Management).
**State of this plan:** written before build on 2026-12-02, on `main` at `c381632e` (FIX-GROW-005 merged), with FIX-MGMT-006 (#636) and FIX-MGMT-007 Part 1 (#642) underneath, whose shared pieces these screens follow.
**Review tier:** HIGH (the requirement: staff authority and protected data).
**Decision rule:** recommended options adopted (owner's standing rule). No founder, legal or commercial value is set: OD-W9-03, 04, 06, 07, 08 and 22 are as decided in founder round 27.

## 1. What exists on `main` (verified)

- Fourteen staff routes under `/api/v1/manage/growth` (FIX-GROW-002): `createCampaign`, `getCampaign`, `createCampaignVersion`, `validateCampaign`, `scheduleCampaign` (the approval), `startCampaignRun`, `pauseCampaign`, `completeCampaign`, `getCampaignRun`, `getCampaignRecipientStatus`, `getCampaignAttributions`, `createSegment`, `getSegment`, `getLifecycleState`. Keys `campaign.read`, `campaign.draft`, `campaign.approve`, `campaign.run`, all `platform_admin` only (OD-W9-06).
- A campaign moves `DRAFT -> VALIDATED -> SCHEDULED -> RUNNING -> PAUSED/COMPLETED`. Validating proposes one version for approval; `scheduleCampaign` approves it and names the run's instant, and the server refuses an approver who drafted any part of the version (the campaign version, its audience or one of its segments). `scheduleCampaign` and `startCampaignRun` are staff power actions (the server pin).
- The only campaign type is `SEASONAL_MAINTENANCE_REMINDER` (OD-W9-04 (i)); the only trigger is staff-scheduled. A segment names one attribute of the closed allowlist (OD-W9-07); `EQUIPMENT_TYPE` and `PAST_SERVICE` are refused until counsel answers (OD-W9-22).
- **Every read is by identifier. No route lists campaigns, audiences or segments**, so a screen cannot show what exists (finding F-1).
- A validated campaign that is not approved has no way back to draft (G-GROW-002-4). No route cancels a scheduled campaign.
- Nothing promotional reaches a real person until counsel answers and the owner switches marketing on (OD-W9-03 C, OD-W9-22); the switch is not in Management.

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Routes and gate | `/manage/campaigns` (the list, create, the audiences) and `/manage/campaigns/{campaignId}` (one campaign); navigation "Campaigns"; gate `campaign.read`. Each form is shown only to a holder of its own key; every route authorises again | One long page |
| D-2 | The missing lists (F-1) | Two additive reads in Growth, the minimum for a usable screen (the FIX-MGMT-012 `listRoles` precedent): **`listCampaigns`** (`GET /manage/growth/campaigns`: id, type, name, state, state change, version, created; newest first, 50 a page, keyset `after`) and **`listAudiences`** (`GET /manage/growth/audiences`: each definition with its segments and whether a campaign version names it; newest first, 50 a page). Both `campaign.read`, staff, no personal data, no migration, no permission, no event | Opening a campaign by a pasted identifier only |
| D-3 | Calls | Twelve of the sixteen routes through the shared command layer (`src/lib/campaigns/campaigns-api.ts`): the two lists, `createCampaign`, `getCampaign`, `createCampaignVersion`, `validateCampaign`, `scheduleCampaign`, `startCampaignRun`, `pauseCampaign`, `completeCampaign`, `getCampaignRun` and `createSegment`. `getSegment` is not needed (the audience list carries the criteria). The recipient status, the attributions and the lifecycle state are per person and are not on these screens (D-11) | |
| D-4 | Create a campaign | Display name and reason. The type is the one decided type, shown, not chosen | A type picker with one entry |
| D-5 | Audience | The audiences read are listed with their criteria in words. "Add a criterion": a new audience (display name) or an existing one that no campaign version names yet; the attribute from the three open ones (open service region, marketing consent, communication preference); the two gated attributes are named as waiting for counsel and not offered; the value is a code or reference (none for marketing consent), checked as the server does | Offering gated attributes; free-form queries |
| D-6 | Version | On a draft campaign: choose an audience from those read; the statement says the audience can gain no criterion afterwards | |
| D-7 | Validate | On a draft with a version: names the version, and says it proposes that version for a second person's approval | |
| D-8 | Approve and schedule | On a validated campaign: the instant of the run as a UTC date and time, in the future; never offered to a person the campaign's record names as its creator or validator, and the server's refusal (`GROWTH_APPROVER_IS_DRAFTER`) is mapped for the drafters the record does not name (audience and segment authors). Power action | Offering it to everyone and relying on the refusal |
| D-9 | Run | Start (power action), pause, complete, each offered only in the state the server allows it from, each stating what it does. The statement of "start" says sends begin for recipients who pass the consent and eligibility checks at that moment, and that nothing promotional is delivered while marketing is switched off | A cancel control (no route) |
| D-10 | Run status | Each run with its counts per recipient state (`getCampaignRun`), as counts only | Recipient rows |
| D-11 | People | No person is searched, listed or shown: no recipient, attribution or lifecycle read is on these screens. Staff are shown as "you" or a short account id | A recipient lookup |
| D-12 | Refusals | Every `GROWTH_*` code of the twelve routes (nineteen codes) mapped to closed copy, held to the contract by a test. No server prose reaches the screen | |
| D-13 | Standing notices | Campaigns are information only, no offers (OD-W9-08 A); nothing promotional is delivered until counsel answers and the owner switches marketing on; a second person approves every send; a validated campaign cannot return to draft and a scheduled one cannot be cancelled here (G-GROW-002-4) | |
| D-14 | Analytics | `campaigns_opened`, `campaigns_load_failed`, `campaign_opened`, `campaign_load_failed`, `campaign_changed`, `campaign_action`; README catalogue rows | |
| D-15 | Real data | Rule R-1: proven on stubs, not-for-real-data notice | |

## 3. Acceptance criteria and tests

| AC | Proof |
| --- | --- |
| AC-1 the campaigns and audiences the server lists are shown, a page at a time | Server: integration tests of both reads (order, paging, authorization, no growth row written). Browser: the list, its empty state and "more" |
| AC-2 a campaign goes from draft to a completed run in the browser tests, with a second person approving | Browser, on a stateful stub that applies the server's rules: create, add criteria, version, validate, a second person approves and schedules, start, pause, complete |
| AC-3 the approver is never the drafter | Unit: who may approve. Browser: not offered to the creator or validator; the server's refusal shown when forced |
| AC-4 no gated attribute, no other campaign type, no offer and no person | Browser: the closed list of every control; unit: the attributes offered |
| AC-5 offline and stale reads switch every change off; a conflict reads again and keeps what was typed | Browser |
| AC-6 accessibility | The axe baseline covers both screens in their ready, empty and failed states |

**Broken by hand (each must fail its named test):** B1 approve offered to the creator; B2 a gated attribute offered; B3 `expected_version` not sent; B4 a command offered in a state the server refuses it from; B5 a refusal code unmapped; B6 `listCampaigns` answered without `campaign.read`; B7 the list order or page bound dropped.

## 4. Gaps registered

- **G-MGMT-010-1** a validated campaign cannot be withdrawn and a scheduled one cannot be cancelled from the screen: no route exists (G-GROW-002-4). The screen says so.
- **G-MGMT-010-2** the marketing switch (OD-W9-03 C) is not shown: no read of it exists. The screen states the rule, not the switch's position.

- **G-MGMT-010-3** (engineering, raised by the review, m-6): the two list reads have no supporting index on `(created_at, id)` and `listAudiences` reads the criteria of each audience with one statement per audience. Bounded by the page (at most 100) and by small staff-only tables, so no migration is added here; an index migration and a single criteria read belong to a later Growth change, before these tables grow.

## 5. Implementation record

**Server (Growth, additive; no migration, permission or event).** `listCampaigns` and `listAudienceDefinitions` on the repositories (keyset on `(created_at, id)`, newest first), the `listCampaigns` and `listAudiences` queries (page 1 to 100, default 50; `after` a uuid), the DTOs `GrowthCampaignSummary` and `GrowthAudience` (with `in_use`), two `GET` routes under `/api/v1/manage/growth` on `campaign.read`, the route pins, the contract and the generated client. Tests: `domains/growth/src/application/queries/list-queries.integration.test.ts` (order, paging, bounds, no growth row written), `apps/api/src/growth-routes.integration.test.ts` (authorization and HTTP), `growth-matrix.integration.test.ts` (16 routes), `transaction-required.test.ts`.

**Client (`apps/management`).** `src/lib/campaigns/rules.ts` (the closed attributes, the state machine as offered commands, who may approve, the UTC instant), `refusals.ts` (nineteen codes), `campaigns-api.ts` (twelve operations), each with tests; `src/components/campaigns/campaign-forms.tsx` (eight confirmed commands), `campaigns-screen.tsx` (the lists, older pages, create, add a criterion), `campaign-screen.tsx` (one campaign, its versions, decisions, run counts and next step); pages `src/app/manage/campaigns/page.tsx` and `[campaignId]/page.tsx`; `access.ts` (`CAMPAIGN_READ_PERMISSION`, navigation "Campaigns"), `CampaignsOnly`, the home link, twelve forwarded operations, two power operations (`scheduleCampaign`, `startCampaignRun`), the source scan, the README section and catalogue rows. Browser: `e2e/campaigns-stub.ts` (stateful, the server's rules), `e2e/specs/campaigns.spec.ts` (7), two entries in the axe baseline.

**Deviations from the plan.**

- D-8a: none in substance. The server refuses the campaign's creator, its validator and whoever wrote the version, its audience or a criterion (`listVersionDrafters`); the screen withholds the approval from the two the campaign's record names (creator, validator) and shows the server's refusal for the others (review m-1 corrected an earlier wording here).
- D-5a: a criterion's audience is chosen from the 50 newest audiences; an older one cannot be extended or named from the screen, and the screen says so when the list is cut.
- D-9a: a paused campaign can only be completed: the server has no resume transition, and the statement of "pause" says so.

**Acceptance criteria as proven.**

| AC | Tests |
| --- | --- |
| AC-1 | server integration tests above; browser "lists the campaigns and the audiences ..." and "with nothing yet both lists say so; older campaigns are read a page at a time ..." |
| AC-2 | browser "a campaign goes from a draft to a completed run, drafted by one administrator and approved by another" (every body and `expected_version` asserted) |
| AC-3 | `rules.test.ts` "never offers the approval to the creator, the validator or an unknown person"; browser AC-2 test (not offered) and "the server's second-person refusal is shown when an approval is forced, and when the approver wrote the audience" |
| AC-4 | browser list test (the exact control list, the three attribute options, no person read); `rules.test.ts` "offers the three open attributes and never a gated one" |
| AC-5 | browser "a campaign that changed since it was read is refused, read again and what was typed is kept; offline and a stale read switch every change off" |
| AC-6 | axe in every browser test and `baseline.spec.ts` "campaigns" and "campaign" (ready, offline, read failing, refused) |
| Power actions | browser "without a recent sign-in the sign-in opens in place ..."; `power-actions.test.ts` |

**Break by hand (each run, then reverted):**

| # | Broken | Failed |
| --- | --- | --- |
| B1 | `mayApprove` returns true for everyone | `rules.test.ts` "never offers the approval to the creator, the validator or an unknown person (AC-3, B1)" |
| B2 | `EQUIPMENT_TYPE` added to the offered attributes | `rules.test.ts` "offers the three open attributes and never a gated one (AC-4, B2)" |
| B3 | `expected_version` dropped from the run commands | `campaigns-api.test.ts` "every command on a campaign names the version of the campaign read (B3)" |
| B4 | pause offered in every state | `rules.test.ts` "offers each command only from a state the server accepts it from (B4)" |
| B5 | `GROWTH_DRAFTER_UNKNOWN` removed from the mapping | `refusals.test.ts` "maps every Growth code the twelve routes declare, and no other (B5)" |
| B6 | `listCampaigns` put on `campaign.draft` | `growth-matrix.integration.test.ts` "the matrix covers exactly the 16 Growth routes, each with its permission ..." |
| B7 | the campaign list ordered oldest first | `list-queries.integration.test.ts` "campaigns of every state, newest first, as summaries; a page ends with the next keyset" |

## 6. Independent review (HIGH, with a security read)

One pass by an independent reviewer on the first three commits. No blocker. Security read: pass (parameterised queries, bounded pages, both reads on `campaign.read`, no personal data in the lists, closed report names, no server prose, no raw HTML, no secret).

| ID | Finding | Resolution |
| --- | --- | --- |
| M-1 | The reason of a per-campaign command was kept under a key without the campaign, so an unsent reason followed the person to another campaign | Fixed: the reason of every command on one campaign is keyed by that campaign; browser test "a campaign that changed ..." asserts it |
| m-1 | The plan, a comment and the stub said the server does not refuse the campaign's creator; it does | Fixed: D-8a, the comment, the refusal's words and the stub (the creator is in its drafter set) |
| m-2 | An approver whose account id is unknown was told they drafted the campaign | Fixed: its own sentence |
| m-3 | Start is accepted before the scheduled time and the screen did not say so | Fixed: the start statement names the scheduled time and says the server does not hold the run until then; the version statement reworded. Whether the server should hold it is a Growth question, not set here |
| m-4 | Older pages collapse on a re-read; an older page's refusal outlived the list it was asked for | Fixed: the refusal is tied to its list; a line says older campaigns are shown until the list is read again |
| m-5 | The stub accepted a null value for marketing consent, refused an unknown cursor, and adds exactly one to the version per command | Fixed the first two; the third is stated in the stub as not modelled (the client always sends the version it read) |
| m-6 | No index for the list order; one statement per audience for its criteria | Recorded as G-MGMT-010-3; no migration here |
| m-7 | An empty "Next step" heading for a reader | Fixed: the section is shown only when it holds something; asserted in the browser |
| m-8 | DONE without the ledger row | The ledger row and the sync are in the pull request, added once its number exists |
| m-9 | The precondition copy was off-topic for the run preconditions; a comment claimed the precondition code is read | Fixed: generic copy, comment corrected. `fields` is kept parsed and closed, as on the sibling screens |
| n-1 | `maxLength` counted UTF-16 units against a code-point rule | Fixed: the rule alone decides |
| n-2 | A date without a time gave no message | Fixed |
| n-3 | The audience hint was not tied to its select | Fixed. Full identifiers stay in `title` as on the sibling screens |
| n-4 | A repeated `limit` or `after` takes the first value; an uppercase cursor is refused | Left: the client sends one lowercase cursor the server gave |
| n-5 | A campaign committed late by a long transaction can fall inside a page already read | Left: the screen reads again from the top after every command |
| n-6 | "adds version n + 1" assumes contiguous numbers | Left: true of the server today |

## Dated note (2026-12-30): D-8, the time of a run is the person's own

Owner's standing instruction of 2026-12-30 for the staff screens: every staff screen shows the time of the person's own computer, with the short name of its zone ("Dec 21, 2026, 4:00 AM CST"); the UTC time is the title of the element. One helper of the staff shell writes it for both apps (`packages/staff-shell/src/when.tsx`). What is sent to the server and what is stored stay UTC. The date and the time of a run are typed in the zone of the approver's computer; the hint names the zone, and the statement repeats the time with its zone before anything is sent. The server gets the same instant as before.
