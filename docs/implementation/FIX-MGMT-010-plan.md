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
| D-3 | Calls | The sixteen routes through the shared command layer (`src/lib/campaigns/campaigns-api.ts`). The recipient status, the attributions and the lifecycle state are per person and are not on these screens (D-11) | |
| D-4 | Create a campaign | Display name and reason. The type is the one decided type, shown, not chosen | A type picker with one entry |
| D-5 | Audience | The audiences read are listed with their criteria in words. "Add a criterion": a new audience (display name) or an existing one that no campaign version names yet; the attribute from the three open ones (open service region, marketing consent, communication preference); the two gated attributes are named as waiting for counsel and not offered; the value is a code or reference (none for marketing consent), checked as the server does | Offering gated attributes; free-form queries |
| D-6 | Version | On a draft campaign: choose an audience from those read; the statement says the audience can gain no criterion afterwards | |
| D-7 | Validate | On a draft with a version: names the version, and says it proposes that version for a second person's approval | |
| D-8 | Approve and schedule | On a validated campaign: the instant of the run as a UTC date and time, in the future; never offered to a person the campaign's record names as its creator or validator, and the server's refusal (`GROWTH_APPROVER_IS_DRAFTER`) is mapped for the drafters the record does not name (audience and segment authors). Power action | Offering it to everyone and relying on the refusal |
| D-9 | Run | Start (power action), pause, complete, each offered only in the state the server allows it from, each stating what it does. The statement of "start" says sends begin for recipients who pass the consent and eligibility checks at that moment, and that nothing promotional is delivered while marketing is switched off | A cancel control (no route) |
| D-10 | Run status | Each run with its counts per recipient state (`getCampaignRun`), as counts only | Recipient rows |
| D-11 | People | No person is searched, listed or shown: no recipient, attribution or lifecycle read is on these screens. Staff are shown as "you" or a short account id | A recipient lookup |
| D-12 | Refusals | Every `GROWTH_*` code of the sixteen routes mapped to closed copy, held to the contract by a test. No server prose reaches the screen | |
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

## 5. Implementation record

Not started.
