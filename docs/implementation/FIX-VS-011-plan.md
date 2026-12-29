# FIX-VS-011 - Implementation Plan (Lifecycle growth campaign, Part 1)

**Requirement:** `docs/requirements/wave-9/FIX-VS-011.md` (Wave 9, sequence 16 of 16, P0; owner `growth`). **Review tier: HIGH** (section 1).
**Branch:** `claude/project-thread-jha3lg-c` from `origin/main` `38088153` (2026-12-02, the #687 merge: FIX-GROW-004 Part B).
**Revision 2 (2026-12-02):** amended after two plan critiques and the lead's rulings L1 to L5 (section 5.1). Every critique point was checked in code before it was applied; the one not applied as worded is named in section 9.
**Delivery in two parts (as FIX-VS-009 and FIX-VS-010):** Part 1, the server-side proof in CI against real PostgreSQL and Redis (this plan). The requirement's own text splits it into Part 1 and Part 2 (its Primary Flow steps 1 and 2), so Part 1 merges as a part: operating model section 13.5, "rows already split keep their parts". Step 1a proves every clause the merged code can carry. Step 1b adds the positive conversion legs only if the owner decides OD-W9-10 before step 1a is done (L1); otherwise the pull request opens with step 1a alone. Part 2, the browser and Staging run with a forced failure ending with a person (section 8), is named and deferred; its gates include G-VS-011-3 and G-VS-011-7 (L3, L4). **The requirement is DONE only after Part 2.**
**Decision rule:** the owner's standing rule (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible). No founder, legal or commercial value is set or invented. Every policy decision, freshness bound and candidate list in the proof is a **test fixture**, named `vs011.fixture-*`, never a proposal for the real value ("Part 2 runs with test fixtures only", requirement precondition 2).
**Dependencies (the FIX-VS-004 R1 reading):** "every dependency is DONE" gates Part 2 and DONE, not Part 1. Every listed dependency is DONE on `main` (FIX-GROW-001 to 005, FIX-ENG-005, 006 and 007, FIX-GROW-004 Part B, FIX-ID-008, FIX-HO-017, FIX-MGMT-010).

## 1. Tier

HIGH (operating model section 13.3; the requirement proposes HIGH: contact eligibility). Part 1 adds one integration suite, test-support code and this plan: no route, command, consumer, job, migration, permission, event or policy definition. What it proves is **whom Fixora may contact**: consent, preference, suppression and frequency rechecked before the send request and again at delivery, a session-less unsubscribe, and approval by a second person. Three review lenses: (1) contact eligibility and consent; (2) exactly-once and failure semantics; (3) authorization, evidence and data hygiene. Each recheck is broken by hand once (section 7). Two plan critiques preceded the build (section 9).

## 2. Understanding (facts read on `main` `38088153`)

- **Staff steps (FIX-GROW-002 routes, FIX-MGMT-010 screens):** `createCampaign`, `createCampaignVersion`, `validateCampaign`, `scheduleCampaign` (the approval; creates the run), `startCampaignRun`, `pauseCampaign`, `completeCampaign`; reads `getCampaign`, `getCampaignRun`, `getCampaignRecipientStatus`, `getCampaignAttributions`. Only `platform_admin` holds the campaign keys (OD-W9-06 A). The approver must be none of the version's drafters and not the validator (`assertSecondPersonApproval`, 422 `GROWTH_APPROVER_IS_DRAFTER`; the database guard `campaigns_approver_is_drafter` in migration 0126 refuses it again). **`startCampaignRun` has no second-person rule**: any `platform_admin`, the drafter included, may start an approved run. Schedule and start need a recent sign-in and two factors (G-GROW-002-2). Only `SEASONAL_MAINTENANCE_REMINDER` validates (OD-W9-04 (i)). No resume (G-GROW-003-2).
- **Evaluation (job `growth.evaluate-campaign-audience`):** `audienceCandidates` is a `GrowthWorkerOptions` field, and no composition passes one (G-GROW-004-2): the job then pauses every `RUNNING` campaign `RUN_FAILED` (`AUDIENCE_SOURCE_UNAVAILABLE`) with one audit row `growth.campaign.run_failed`. `listCandidates` receives only `serviceRegionId`, `after` and `limit`, and both jobs work **every `RUNNING` campaign**. Then the region (the real adapter over Home Intelligence in the API; in `fixora-worker` the region port is `refusingRegion`), the contact read (`getContactFacts`, topic `marketing`, on each channel of the audience's `COMMUNICATION_PREFERENCE` segments, G-GROW-002-1; consent is checked before preference) and the frequency port (its request names only the `campaign_recipient` id) decide: `CONSENT_NOT_GRANTED`, `PREFERENCE_OPTED_OUT`, `FREQUENCY_POLICY_UNDECIDED` / `FREQUENCY_LIMIT_REACHED` / `FREQUENCY_DECISION_UNKNOWN`, else `ELIGIBLE`. **Growth's `suppressed` fact is always `false`** (`recipient-reads.ts`): it reads no suppression list (G-GROW-005-1).
- **Send request (job `growth.process-campaign-recipients`):** the contact read and the frequency port again, then the consent-read freshness bound (G-GROW-003-1). No composition passes a bound, so every send is held (`CONSENT_FRESHNESS_UNDECIDED`). A permitted send writes `CAMPAIGN_SEND_REQUESTED` v1 in the move's transaction.
- **Frequency (OD-W9-05):** `growth.promotional-frequency` is not declared (G-GROW-004-1): on `main` every recipient is suppressed `FREQUENCY_POLICY_UNDECIDED`.
- **Consent withdrawal (Customer & Identity `consents.ts`):** withdrawing marketing consent also disables every marketing preference and publishes, besides `CONSENT_WITHDRAWN`, one `COMMUNICATION_PREFERENCE_CHANGED` per disabled preference. Growth's two contact consumers (FIX-GROW-004 D-5) suppress the person's `CANDIDATE` and `ELIGIBLE` recipients (`CONSENT_NOT_GRANTED` and `PREFERENCE_OPTED_OUT` respectively); `SEND_REQUESTED` is left to Engagement. **So the ordering legs drive events selectively**: the suite chooses which of the withdrawal's events it hands to which consumer, and when.
- **Engagement (FIX-ENG-007):** the consumer writes one `promotional_sends` row per `campaign_recipient_id` (`recordSend`; `if (!created)` ends the handler; audit action `engagement.promotional.request-recorded`) and one notice per channel with a current promotional template. `promotionalEligibility` (`delivery-rules.ts`), first refusal wins: mode `OFF` -> `PROMOTIONAL_DELIVERY_OFF`; suppression `ALL` or `MARKETING` -> `SUPPRESSED`; consent `GRANTED` with basis `RECORDED_CONSENT` -> else `CONSENT_NOT_GRANTED`; preference -> `PREFERENCE_NOT_ENABLED`; policy `null` -> `PROMOTIONAL_POLICY_UNDECIDED`, malformed -> `PROMOTIONAL_POLICY_UNKNOWN`, not `PERMIT` -> `PROMOTIONAL_POLICY_DENIED`; **every channel but `IN_APP` -> `QUIET_HOURS_UNCONFIGURED`** (OD-W7-10). **So no promotional email reaches a sender on `main`, in any composition.** The only policy port answers `null`, and `fixora-worker` composes no other. A refusal is `QUEUED -> FAILED_FINAL` (`NOT_ELIGIBLE`), `NOTIFICATION_FAILED` v2 `escalate: false`; a technical failure escalates and the Operations intake opens a `NOTIFICATION_FAILURE` case.
- **Outcome (FIX-GROW-004 Part B):** only the settling event carrying `campaign_recipient_id` moves a recipient (`DELIVERED` -> `SENT`; `REFUSED` -> `FAILED` `ENGAGEMENT_REFUSED`; `FAILED` -> `FAILED` `ENGAGEMENT_FAILED`); a timeout or a non-settling event leaves `SEND_REQUESTED`; a recipient no longer `SEND_REQUESTED` is skipped.
- **Unsubscribe (FIX-ENG-007 Part B, `unsubscribe.ts`):** the route accepts a valid token naming **any** `PROMOTIONAL` notice (channel not checked), creates one `MARKETING` suppression per delivery channel, the opt-out request and one audit row; the forward job calls `RecordMarketingOptOut`, which publishes `COMMUNICATION_PREFERENCE_CHANGED`. The link is issued only by the email hand-off, which is never reached (above). `startIdentityApi` composes no unsubscribe keyring.
- **Not built (G-GROW-004-9, OD-W9-10 deferred):** `AttributionProjection`, the `WORK_COMPLETED` consumer, `CAMPAIGN_CONVERTED`. `RecordCampaignConversion` moves `SENT -> CONVERTED` and is refused (`GROWTH_ATTRIBUTION_RULE_UNDECIDED`); `growth.attributions` has an insert but no application caller.
- **Operations:** the intake reads no Growth event; a paused run opens no `OpsCase` (FIX-GROW-004 H-6), although OD-W9-24 A asks for one once FIX-OPS-002 is merged (it is).
- **The real worker:** `fixora-worker` cannot carry a campaign to a delivered notice on `main`, in any mode; it can only fail closed.

No route, migration, contract, event, permission, system actor or ADR is needed.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One suite `apps/api/src/vs-011-growth-campaign.integration.test.ts` over `startIdentityApi` (real pipeline, real `Authorizer` with the migrated seeds, real Growth staff routes and staff-grant port, real consent and preference routes, real Engagement inbox, template, suppression and unsubscribe routes, real Fulfillment request route, real Operations case routes), under `pnpm test:integration` | A domain-package suite (no staff routes, no inbox) |
| D-2 | Real versus composed in process | The Growth and Engagement worker sides run **in the suite's process** (`createGrowthWorker`, `createEngagementWorker`, the Operations intake consumer, the opt-out recorder) over the suite's PostgreSQL, with the real adapters where one exists (contact facts, region over Home Intelligence, the intake). Consumers are driven over the **real outbox**: rows read from `platform.outbox_events` in order, validated against their registered contract, handed to the chosen consumer through `consumeOnce` (the FIX-VS-012 shape); the ordering legs choose which event reaches which consumer and when. Jobs run by hand (`job.run(context)`) under a fresh correlation id. Growth job settings `pageSize: 1` for the campaign that must stop part-sent (D-9 a), the default elsewhere. The real `fixora-worker` child runs once, last (D-9 b) | The real worker throughout (its Growth jobs pause every running campaign and its Engagement refuses every promotional notice) |
| D-3 | Test ports and fixtures (each named `vs011.fixture-*`, none in product code) | (a) **`AudienceCandidates`**: a scripted source answering, per fixture region, that region's synthetic homeowners and properties; one variant answers a malformed page (D-9 a). (b) **Consent freshness** `vs011.fixture-consent-freshness` v1, `maxReadAgeMs` a test value long enough for one job run. (c) **Growth `FrequencyPolicyPort`**: its request names only the recipient, so the port maps recipient to user through a **test-only read of `growth.campaign_recipients`** (D-13) and answers per person `DECIDED` `PERMIT` or `DENY` (`vs011.fixture-frequency` v1) or `UNDECIDED`; a per-person answer can be switched between evaluation and send (B15). No cap value exists: "over the cap" means the fixture answers `DENY`. (d) **Engagement `PromotionalContactPolicyPort`** (it receives the user id): per person `PERMIT`, `DENY` or `null` under `vs011.fixture-frequency`. (e) **Engagement delivery mode `TEST`** (refused in production). (f) **The in-app channel stand-in** of FIX-VS-010 (`sendMessage`, then `recordDeliveryStatus` with a failing or no answer, `vs-010-notifications.integration.test.ts` lines 1289 to 1332) for the escalated failure and the unsettled send. (g) **Unsubscribe**: a test keyring derived in the file (the `engagement-unsubscribe.integration.test.ts` pattern); the token is minted with `issueUnsubscribeToken` over the real promotional in-app notice (D-10). (h) **Booking fixtures** for the service-request legs (D-9, D-11): versions of `fulfillment.scheduling` and `fulfillment.booking-blocks` activated under their real policy names with the values the FIX-VS-004 suite uses. These are reused test values, not decisions, and the run record lists them | Declaring `growth.promotional-frequency` in a test under its real name (frozen shape, OD-W9-05's open question); an email channel (never reached, section 2) |
| D-4 | Audience shape | Each campaign: `SEASONAL_MAINTENANCE_REMINDER`, one `OPEN_SERVICE_REGION` segment naming **its own fixture region** (opened through the Home routes), one `COMMUNICATION_PREFERENCE` segment `IN_APP` only. Each campaign is completed by staff before the next one starts; none runs beside another. One in-app promotional template version (D-5). The single exception is C6 (D-6), the `QUIET_HOURS_UNCONFIGURED` fact | An `EMAIL` segment on the main campaigns (its notices are always refused `QUIET_HOURS_UNCONFIGURED`; a homeowner's email preference would also gate the in-app send) |
| D-5 | Templates | One promotional `IN_APP` template version for `PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER`, created by a `platform_admin` through `createMessageTemplateVersion` with fixture wording; no AI text (OD-W9-20). For the single `QUIET_HOURS_UNCONFIGURED` fact, an `EMAIL` template version used only by C6 | |
| D-6 | Cast (all synthetic, `activeUser`; consent and preferences set by each person through `grantConsent`, `withdrawConsent`, `updateCommunicationPreference`) | **Staff:** S-A drafts and validates; S-C authors a version; S-B approves and starts; S-D is an `ops_agent`. **Campaign C1 (region R1, the main run):** H1 consent and preference on, delivered; H2 never granted consent, preference `NOT_SET` (`CONSENT_NOT_GRANTED`); H3 consent granted, preference off (`PREFERENCE_OPTED_OUT`); H4a eligible, withdraws, Growth's withdrawal consumer driven before the send job (`CONSENT_NOT_GRANTED` by the consumer); H4b eligible, withdraws, the send job runs before any of the withdrawal's events is handed over (`CONSENT_NOT_GRANTED` at the send recheck; the late consumers change nothing); H4c eligible, switches `marketing` off (no withdrawal) between evaluation and send (`PREFERENCE_OPTED_OUT` at the send recheck, B16); H4d eligible, frequency fixture switched to `DENY` between evaluation and send (`FREQUENCY_LIMIT_REACHED` at the send recheck, B15); H5 eligible, a staff `createSuppression` (scope `ALL`, the only scope that route writes) on `IN_APP` (refused at delivery `SUPPRESSED`, G-VS-011-2); H6 frequency `DENY` at evaluation (`FREQUENCY_LIMIT_REACHED`); H7 eligible, withdraws after `SEND_REQUESTED` (refused at delivery `CONSENT_NOT_GRANTED`; then a retry of that notice is refused too); H7p eligible, switches `marketing` off after `SEND_REQUESTED` (`PREFERENCE_NOT_ENABLED`); H7d eligible, Engagement policy fixture `DENY` after `SEND_REQUESTED` (`PROMOTIONAL_POLICY_DENIED`); H8 eligible, delivered, then unsubscribes (D-10); H10 eligible, the stand-in answers `FAILED_PERMANENT` (escalated failure, D-9 c); H11 eligible, the stand-in answers `UNKNOWN` (stays `SEND_REQUESTED`). **H9** reads nothing of anyone's. **C2 (R2):** the forced-failure campaign (D-9 a), three eligible homeowners. **C3 (R3) and C4 (R4):** H8's next sends (D-10). **C5 (R5):** the real-worker leg (D-9 b), one eligible homeowner H12. **C6 (R6):** segments `IN_APP` and `EMAIL`, one homeowner H13 with marketing on both channels: the `EMAIL` notice refused `QUIET_HOURS_UNCONFIGURED`, the in-app one delivered (the fact of section 2) | Fewer people sharing legs (a code assertion could not tell the legs apart) |
| D-7 | The recheck legs | As the cast: every refusal asserts its **exact** code. At Growth: `SUPPRESSED` with the reason, `CAMPAIGN_RECIPIENT_SUPPRESSED`, no `CAMPAIGN_SEND_REQUESTED`. At Engagement: notice `FAILED_FINAL` `NOT_ELIGIBLE` with the `eligibility_reason`, `NOTIFICATION_FAILED` v2 `REFUSED` `escalate: false`, recipient `FAILED` `ENGAGEMENT_REFUSED`, nothing in the inbox, no case. H7's notice retried (`RetryDelivery` driven, or the staff retry route) after the withdrawal: refused `CONSENT_NOT_GRANTED`, nothing delivered | |
| D-8 | Exactly once | (a) H1 delivered: one notice, the settling `NOTIFICATION_DELIVERED`, `SENT` once. (b) H1's `CAMPAIGN_SEND_REQUESTED` again, marker present (`duplicate`) and marker deleted (the handler runs; `if (!created)` ends it): one `promotional_sends` row, one notice, exactly one `engagement.promotional.request-recorded` audit row. (c) The settling event again, both ways: recipient unchanged, one Growth audit row. (d) The send job again: no second `CAMPAIGN_SEND_REQUESTED`. This proves only that a recipient past `ELIGIBLE` is not selected again; replaying a step under its derived operation id (a crash between the request and the state change) is not exercised here. (e) H11's `UNKNOWN` answer through the stand-in: the notice stays `SENT`, no settling event, the recipient stays `SEND_REQUESTED` (a timeout is never recorded as delivered) | |
| D-9 | Forced failure (OD-W9-24) | **(a) In process, C2** (`pageSize: 1`): the send job requests one send; the candidate source then answers a malformed page; the audience job pauses C2 `RUN_FAILED` `STEP_CONTRACT_FAULT` with one `growth.campaign.run_failed` audit row; the send job requests nothing more; the other `ELIGIBLE` recipients stay `ELIGIBLE`. **(b) The real `fixora-worker`, run last**, once every in-process notice is final and every other campaign `COMPLETED` or `PAUSED`: C5 is started and its one send requested by the in-process send job (its `CAMPAIGN_SEND_REQUESTED` row left unconsumed); every earlier outbox row is marked published (a named test-only write, D-13) so the real dispatcher carries only C5's row; the worker is started (it runs every job once at start; the suite waits for its log line `scheduled job finished` per job, and restarts it to ask for a further run, the FIX-VS-010 `kick`, never waiting out the 60 s interval). Asserted: the real audience job pauses C5 `AUDIENCE_SOURCE_UNAVAILABLE` with its audit row; the real Engagement consumer creates the notice and the real send job refuses it `PROMOTIONAL_DELIVERY_OFF`; the real Growth consumer moves H12's recipient to `FAILED` `ENGAGEMENT_REFUSED`. **(c) The escalated failure:** H10's notice through the stand-in, `FAILED_PERMANENT`, then `RetryDelivery` ends it `FAILED_FINAL` with `escalate: true`; recipient `FAILED` `ENGAGEMENT_FAILED`; the intake opens a `NOTIFICATION_FAILURE` case; S-D takes, notes and resolves it. **For every leg:** a fingerprint of the `home`, `fulfillment`, `service_execution`, `supply`, `commerce` and `identity` rows before and after is unchanged, a detector control (one row changed and restored) is told apart, and a homeowner's service request created while C2 is paused succeeds. **The paused run's person (interim, L3):** S-B reads C2 `PAUSED` with its cause and completes it with a recorded reason (audited); this is recorded as the interim of OD-W9-24 A, not as its fallback | A database fault (proves the platform, not the rule) |
| D-10 | Unsubscribe | H8's promotional **in-app** notice is delivered. The suite mints a token over that notice with the test keyring (`unsubscribe.ts` accepts any `PROMOTIONAL` notice) and posts it anonymously to the real route; `startIdentityApi` gains a test-only keyring option (D-13). Asserted: 200 with the fixed body; one `MARKETING` suppression per delivery channel, `SUPPRESSION_CREATED` for each, one opt-out request, one audit row; the same token again: same body, nothing new; the token altered by one character, and a valid token naming another homeowner's notice altered to H8's: 400 `ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID`, byte-alike, nothing written. Then C3, before the forward job is driven: Growth requests H8's send (G-VS-011-2) and Engagement refuses `SUPPRESSED`. The forward job is then driven: `COMMUNICATION_PREFERENCE_CHANGED`, and in C4 H8 is suppressed at evaluation `PREFERENCE_OPTED_OUT`. **Not evidenced:** that a promotional email carries the link (no email reaches a sender, section 2) | An email hand-off (never reached); a stand-in email channel (would bypass the `QUIET_HOURS_UNCONFIGURED` refusal) |
| D-11 | Conversion facts (OD-W9-10; L1) | **Step 1a, the negative:** H1, `SENT`, creates a service request through the real Fulfillment route (the FIX-VS-004 fixtures); asserted: no `growth.attributions` row, no `CAMPAIGN_CONVERTED`, H1's recipient stays `SENT`, `getCampaignAttributions` lists nothing. **Step 1b** only if the owner decides OD-W9-10 before step 1a is done; its legs are written from that answer, not here | Recording through `RecordCampaignConversion` with a test policy (it moves the recipient to `CONVERTED`, the claim the placeholder forbids) |
| D-12 | Authorization | Each actor through its own session. Refused, nothing written (no Growth row, no audit row, no outbox row): S-C, who authored C1's version, approves (422 `GROWTH_APPROVER_IS_DRAFTER`); S-A, the drafter and validator, approves with a recorded reason (the OD-W9-06 single-approver carve-out; 422, same code); a staff member holding two factors but not `platform_admin` (an `ops_agent`, S-D) on each campaign route (403); a `platform_admin` with one factor (401); schedule and start with a stale sign-in (401 `AUTH_RECENT_SIGN_IN_REQUIRED`); a homeowner on `getCampaignRecipientStatus` and every other campaign route (403); H9's inbox lists none of H1's notices and H9's `markNotificationRead` on H1's promotional notice answers byte-identical to an unknown id (`AUTH_FORBIDDEN`); anonymous 401. **Recorded as a fact, not a refusal:** S-A starting the run S-B approved is allowed (no second-person rule on start; section 9, critique point not applied) | Re-proving the FIX-GROW-005 matrix |
| D-13 | Direct writes, stubs and the harness (ADR-0011 P1) | **No product code writes another domain's table**; every state change after setup is a command through a route, a consumer or a job. Named test-only writes and reads: the synthetic identities and their role assignments (`activeUser`); the processed marker deleted for redelivery (D-8); every outbox row before the D-9 (b) leg marked published and redispatch-settled (`platform.outbox_events.published_at` and `redispatch_settled_at`; the real worker's `event-redispatch` sweep re-sends a published row no consumer marker settles, deviation V-5); the fixture regions R2 to R6 inserted `CLOSED` into `home.service_regions` (no route creates a region; each is then covered and opened through the Home routes, deviation V-1); the D-9 detector control (one row changed and restored); the frequency fixture's read of `growth.campaign_recipients` (recipient id to user id, read only); the reads that scope every check to this suite's own people, campaigns and notices (the package database is shared with the other suites). The `PLUMBING` trade is entered through the `createTrade` route (201, or 409 when an earlier suite in the same database entered it), not by SQL. Named stand-ins: D-3 (a) to (g). **Harness change (test support only):** `startIdentityApi` gains an optional unsubscribe keyring so the real route verifies the suite's token; no email option | |
| D-14 | Evidence | Every step recorded by `act()` (route calls) or `note()` (job, consumer, fixture and stand-in steps): number, scenario, step, actor, operation, HTTP status, code, outcome, time, correlation id; printed by the last test and written to `VS011_EVIDENCE_FILE` when set. Checks: each staff step's audit row; **each suppression path's audit row** (table below); each successful hop's correlation leads to exactly its events by its actor (the FIX-VS-005 8a check); a refused route call leaves no outbox row; a Growth suppression leaves exactly `CAMPAIGN_RECIPIENT_SUPPRESSED`; an Engagement refusal leaves exactly `NOTIFICATION_FAILED` (`REFUSED`, `escalate: false`); each route step's log line matched on correlation, operation, status and actor; a leak scan (no token, no fixture address, no session in logs or the evidence file). The run record states: **every identity synthetic; no real person reached; OD-W9-03 and OD-W9-22 open; every `vs011.fixture-*` used** | A hand-written note |
| D-15 | Status (L5, the FIX-VS-009 D-13 shape) | Part 1's pull request moves the requirement from `READY` to `IN PROGRESS` and runs `node scripts/reconcile.mjs --sync`. Part 2's pull request sets `**Status:** DONE` in its own diff, writes the ledger row "completed by pull request #N" and runs `node scripts/reconcile.mjs --sync` (owner decision 2026-11-29, which supersedes the requirement's "DONE only by the reconciliation after merge"). This plan commit changes no status | |

**Audit rows per suppression path (D-14):**

| Path | Expected audit action (asserted at build against the code; any difference recorded in section 9) |
| --- | --- |
| Growth evaluation suppression (H2, H3, H6) | `growth.recipient.suppress_recipient` under `growth.evaluate-campaign-audience`, with the reason |
| Growth consumer suppression (H4a) | `growth.recipient.suppress_recipient` under `growth.consent-withdrawn` |
| H8 in C4, after the opt-out's preference event | `growth.recipient.suppress_recipient` under `growth.evaluate-campaign-audience` (`PREFERENCE_OPTED_OUT`): C4 starts after the event, so no pending recipient exists for the consumer; the consumer's handling of that event is asserted `skipped` |
| Growth send-time suppression (H4b, H4c, H4d, H4u) | `growth.recipient.suppress_recipient` under `growth.process-campaign-recipients` |
| Engagement refusal at delivery (H5, H7, H7p, H7d, C3 H8, C2's G, C6 H13 email, C5 H12) | `engagement.notification.refused-promotional` with `eligibility_reason` and `escalate: false`, under the send job's system actor |
| Staff `createSuppression` (H5) | the staff suppression audit row under S-B, with the call's correlation |
| Unsubscribe (H8) | `engagement.unsubscribe.applied` under `engagement.unsubscribe-link` |
| Growth outcome (each `FAILED`) | `growth.recipient.record_send_failure` under `growth.notification-failed`, with `ENGAGEMENT_REFUSED` or (H10) `ENGAGEMENT_FAILED` |

## 4. Coverage

### 4.1 Primary Flow step 1, clause by clause

| # | Clause | Row (section 6) | Supported on `main`? |
| --- | --- | --- | --- |
| 1 | Build, validate, approve, schedule and start | 1 | Yes |
| 2 | Without marketing consent | 2 | Yes |
| 3 | Withdraws consent between evaluation and send | 3 | Yes, both orderings |
| 4 | `marketing` preference off | 2, 3 | Yes, at evaluation and at the send recheck |
| 5 | Suppressed | 5 | **Deviation** (L2, G-VS-011-2): a send request is made, delivery is refused |
| 6 | Over the frequency cap | 2, 3 | **Fixture only** (G-VS-011-4) |
| 7 | Only the eligible get a send request | 4 | Yes for Growth-eligible; **deviation** for the suppressed (L2) |
| 8 | Engagement rechecks at delivery | 5 | **Fixture only** (G-VS-011-4); the deployed composition refuses all (row 9 b) |
| 9 | Delivers once on a duplicated event | 6 | Yes |
| 10 | Unsubscribe creates a suppression, stops the next send | 7 | Yes over an in-app notice; the email link is **not evidenced** (G-VS-011-8) |
| 11 | Forced job failure pauses the run, changes no service record | 9 | Yes |
| 12 | ... reaches the fallback (OD-W9-24) | 9 | **Interim only** (L3, G-VS-011-3): audit row, paused campaign, a person completes it; no `OpsCase` for a run |
| 13 | Later service request or completed job as a conversion fact | 10 | **No** (L1, G-VS-011-1): negative proved |

### 4.2 Criteria and rules to tests

| Criterion or rule | Test | Part |
| --- | --- | --- |
| AC-1 Part 1 passes in CI with each recheck broken by hand once | rows 1 to 11; section 7 | 1 |
| AC-2 Part 2 on Staging, forced failure ending with a person | not here (section 8); gated by G-VS-011-3 and G-VS-011-7 | 2 |
| AC-3 No real person receives a promotional message unless OD-W9-03 and OD-W9-22 allow it | every identity synthetic (`activeUser`); delivery mode `TEST`; in-app only; no email reaches a sender; the run record says "no real person, OD-W9-03 and OD-W9-22 open" (row 11) | 1 and 2 |
| AC-4 Completion record lists measures as facts and not evidenced (W9-C11) | section 9 | 1 and 2 |
| Primary Flow step 3: evidence with actor, time, outcome; no real customer data | row 11 (D-14) | 1 |
| A provider timeout is never recorded as delivered | row 6 (H11 `UNKNOWN`, stays `SEND_REQUESTED`) | 1 |
| Nothing carries money (OD-W9-08 A) | the version and template carry no amount: the campaign and the notice payloads are checked for no money field; no Commerce row in the fingerprint changes (row 9) | 1 |
| No AI writes content or picks recipients (OD-W9-20) | the template is staff-written through the route; recipients come only from the candidate source and the owning-domain reads (`OWNING_DOMAIN_READ`); no Diagnosis or Intelligence row changes in the campaign-only windows: the fingerprints of tests 5, 9 and 12 include the `diagnosis` and `intelligence` schemas (the service-request legs use the FIX-VS-004 diagnosis fixtures on purpose, outside those windows) | 1 |
| Campaign failure does not affect service operations | row 9 (fingerprint, service request while paused) | 1 |
| Every staff step and every suppression audited | rows 1 and 11 (the table in section 3) | 1 |

## 5. Open decisions and gaps (nothing invented)

### 5.1 Lead rulings (2026-12-02)

- **L1 (G-VS-011-1) goes to the owner.** The plan picks neither "the recipient's own account" nor "the household". Three conflicts are stated for the owner: OD-W9-10 asks what counts as a conversion; its option A says "the same household"; G-GROW-004-9 says even a fact links completed work to a campaign by a rule nobody decided. Also, `RecordCampaignConversion` moves the recipient to `CONVERTED` while the placeholder says facts only, so the built command cannot record a fact without a claim. Part 1 step 1a proves the negative; the W9-C11 record lists conversion facts as NOT EVIDENCED pending OD-W9-10. **Exit rule:** if the owner has not decided when step 1a is done, the pull request opens with step 1a only.
- **L2 (G-VS-011-2) recommended option taken, recorded as a deviation.** Engagement's delivery recheck is the single point for suppression; this **deviates** from the requirement wording "only the eligible ones get a send request". The suppressed leg (H5) asserts that the send request exists and that delivery is refused. Ratification by the owner is on the owner list.
- **L3 (G-VS-011-3) option A is a gate for Part 2.** Part 1 records the interim honestly (pause, audit row, a person completes the campaign). Option B is a deviation, not a substitute.
- **L4 (G-VS-011-7) is its own HIGH row** (a deployable change), refused in production at start, every fixture named `*.fixture-*` and shown in the run record. Part 2 then proves a fixture composition, not the product as deployed.
- **L5 status:** as FIX-VS-009 D-13 (D-15 here).

### 5.2 Register

| ID | State here | Status |
| --- | --- | --- |
| OD-W9-03, OD-W9-22, OD-W9-23 | Open: synthetic homeowners, in-app in `TEST` mode only | open (owner, counsel) |
| OD-W9-04 | Decided (i) | decided |
| OD-W9-05 | Deferred: fixture ports D-3 (c) and (d); the placeholder proved once on each side | open (owner) |
| OD-W9-06 | Decided: `platform_admin` only, second person approves | decided |
| OD-W9-10 | Decided 2026-12-24: A, facts only, no claim and no window (section 10) | decided; built |
| OD-W9-24 | Adopted A: interim proved; the case for a run waits on G-VS-011-3 | gate |
| OD-W7-10, OD-W7-15 | Open: no email channel can send (`QUIET_HOURS_UNCONFIGURED`) | open (owner) |
| **G-VS-011-1** | **Closed 2026-12-24 by section 10 (option A; the household; no window; `CAMPAIGN_CONVERTED` stays pending).** As raised: conversion facts not recordable on `main`; three conflicts in L1; options for the owner: (A) facts recorded per a rule the owner names (which events, which person or household, any window), with `CAMPAIGN_CONVERTED` decided separately; (B) not evidenced in Wave 9 | **closed** |
| **G-VS-011-2** | Growth reads no suppression list (G-GROW-005-1); a suppressed person gets a send request, refused at delivery. **Taken (L2), as a deviation.** Cost of the alternative, weighed: a Growth port over Engagement's suppressions means a new manifest port and an ADR-0011 S2 read (Growth -> Engagement, while Engagement already consumes Growth's event, so the port graph needs checking for a cycle), a suppression vocabulary and scope mapping in Growth (`ALL` versus `MARKETING`, per channel), a new suppression reason, a second read on every evaluation and send (one more port that can fail and suppress), and a new row with its own HIGH review; it gains an earlier refusal and a cleaner run count, not a safer outcome (nothing is delivered either way) | **taken; owner ratifies** |
| **G-VS-011-3** | No `OpsCase` for a paused run (FIX-GROW-004 H-6). (A) a row adds a catalogued Growth run-failure signal and its Operations intake; (B) the interim person path. **A is a Part 2 gate (L3)** | **gate** |
| **G-VS-011-4** | No frequency policy, Engagement's policy port answers only `null`: positive legs rest on `vs011.fixture-frequency`. Taken: fixtures; the OD-W9-05 requirement declares the real policy | taken |
| **G-VS-011-5** | No consent-read freshness bound: `vs011.fixture-consent-freshness`. Taken: fixture | taken |
| **G-VS-011-6** | No candidate source: scripted per region. Taken: fixture; Home Intelligence's region read (FIX-GROW-004 H-3) is its own row | taken |
| **G-VS-011-7** | The deployed worker cannot deliver a campaign in any mode. **Its own HIGH row (L4)**: a non-production fixture composition of `fixora-worker`, refused in production at start, fixtures named `*.fixture-*` and listed in the run record. **Part 2 gate** | **gate** |
| **G-VS-011-8** | No email reaches a sender (`QUIET_HOURS_UNCONFIGURED`, OD-W7-10; also OD-W7-15, OD-W9-23, H-9, OD-W9-22): the link in an email is not evidenced in Part 1, and in Part 2 unless email exists (C4). Taken: in-app token over a real notice | taken; not evidenced |
| **G-VS-011-9** | Growth reads the reminded recipients of a home (`listSentRecipientsOfProperty`) without an index on `growth.campaign_recipients (property_id)`, once for every service request and completed job. Remedy: an expand migration adding it. **Deadline: before marketing is switched on for real people.** Registered in the wave register | open |
| **G-VS-011-10** | The home's archived state and its region's state are read when the audience is evaluated, not again at the send (section 11.2). No rule is broken; whether a reminder should still go is a product question. Taken: as built; nobody real is reached while promotions are closed | open (owner) |

## 6. Test matrix (Part 1)

| # | Scenario | Expectation |
| --- | --- | --- |
| 1 | Staff build and approve; C1 started | template; S-C's and S-A's approvals refused 422; S-B approves and starts; each audited; `CAMPAIGN_CREATED`, `CAMPAIGN_SCHEDULED`, `CAMPAIGN_RUN_STARTED` once under the call's correlation |
| 2 | Evaluation of C1 | H2 `CONSENT_NOT_GRANTED`, H3 `PREFERENCE_OPTED_OUT`, H6 `FREQUENCY_LIMIT_REACHED`, each with its event and audit row; the rest `ELIGIBLE` |
| 3 | Between evaluation and send | H4a by the consumer `CONSENT_NOT_GRANTED`; H4b at the send recheck `CONSENT_NOT_GRANTED`, late consumers unchanged; H4c `PREFERENCE_OPTED_OUT`; H4d `FREQUENCY_LIMIT_REACHED` |
| 4 | Send job | once without a bound: held, nothing moves; once with the Growth frequency fixture `UNDECIDED`: `FREQUENCY_POLICY_UNDECIDED`; with the fixtures: `CAMPAIGN_SEND_REQUESTED` for exactly H1, H5, H7, H7p, H7d, H8, H10, H11 |
| 5 | Engagement at delivery | H1, H8 delivered, `SENT`; H5 `SUPPRESSED`; H7 `CONSENT_NOT_GRANTED` and its retry refused; H7p `PREFERENCE_NOT_ENABLED`; H7d `PROMOTIONAL_POLICY_DENIED`; C6: H13's `EMAIL` notice `QUIET_HOURS_UNCONFIGURED` (the fact); one notice with the Engagement policy `null`: `PROMOTIONAL_POLICY_UNDECIDED` |
| 6 | Duplicates and the unknown answer | D-8 (a) to (e) |
| 7 | Unsubscribe | D-10 |
| 8 | Authorization | D-12 |
| 9 | Forced failure | D-9 (a), (c); (b) last |
| 10 | Conversion | step 1a negative; step 1b only per L1 |
| 11 | Evidence | D-14, the audit table, the run record statement |

## 7. Break by hand (run once each during the build, recorded in section 9)

One production line changed, packages rebuilt where the real worker runs them, the suite run, the line restored. The named test must fail on its exact code; every other failure is recorded with its reason.

| Break | Rule changed | Must fail |
| --- | --- | --- |
| B1 | Growth `recipient-facts.ts` `classifyContactRead`: the `CONSENT_NOT_GRANTED` return removed | 2: H2 is `PREFERENCE_OPTED_OUT` (its preference is `NOT_SET`), not `CONSENT_NOT_GRANTED` |
| B2 | Growth `recipient-facts.ts`: the `PREFERENCE_OPTED_OUT` return removed | 2: H3 not `PREFERENCE_OPTED_OUT` (built: `FREQUENCY_POLICY_UNDECIDED`, see 9.1) |
| B3 | Growth `classifyFrequency`: `DENY` read as `PERMITTED` | 2: H6 `ELIGIBLE` |
| B4 | Growth `sendStep`: a non-permitting contact read requests the send | 3: H4b gets a send request |
| B5 | Growth `suppressOnContactEvent`: the `CONSENT_WITHDRAWN` cause leaves `ELIGIBLE` alone | 3: H4a not `CONSENT_NOT_GRANTED` (the withdrawal's preference event, if handed over, would give `PREFERENCE_OPTED_OUT`; the code assertion catches it) |
| B6 | Engagement `promotionalEligibility`: the suppression step removed | 5: H5 delivered; 7: C3 H8 delivered |
| B7 | Engagement: the consent step removed | 5: H7 refused `PREFERENCE_NOT_ENABLED` (the withdrawal disabled the preference), not `CONSENT_NOT_GRANTED` |
| B8 | Engagement: the preference step removed | 5: H7p delivered |
| B9 | Engagement: a `DENY` policy answer permits | 5: H7d delivered |
| B10 | Engagement: mode `OFF` no longer refuses | 9 (b): not refused `PROMOTIONAL_DELIVERY_OFF` (built: the rule throws in `OFF` mode, see 9.1) |
| B11 | Engagement consumer: the `if (!created)` guard removed | 6: a second `engagement.promotional.request-recorded` audit row (exactly one asserted) and a second notice attempted |
| B12 | Engagement unsubscribe: no suppression written | 7 |
| B13 | Growth `jobs.ts` `pauseOnFailure`: the pause skipped | 9 (a) |
| B14 | Growth `invariant-rules.ts` `assertSecondPersonApproval`: the drafter comparison removed | 1 and 8: S-C's approval no longer answers 422 `GROWTH_APPROVER_IS_DRAFTER`; the database guard `campaigns_approver_is_drafter` stays and still refuses the write, so the assertion on the code is what fails |
| B15 | Growth `sendStep`: the frequency recheck at send removed | 3: H4d gets a send request |
| B16 | Growth `sendStep`: the preference half of the send recheck removed (an `OPTED_OUT` read with consent granted permits) | 3: H4c gets a send request |

## 8. Part 2 checklist (Staging; named and deferred)

1. **Gates:** every dependency DONE; **G-VS-011-3 option A merged** (L3); **G-VS-011-7's row merged** (L4); OD-W8-13 Staging access; for any email leg, OD-W7-10, OD-W7-15, OD-W9-23, H-9, OD-W9-22 and **G-HO-017-2** (the email switch-on: without it an email notice is refused `PREFERENCE_NOT_ENABLED` before quiet hours, deviation V-4), otherwise in-app only and the run record says so; **G-VS-011-1 / OD-W9-10**: either the step 1b conversion legs move into Part 2 once the owner decides, or the owner records "conversion facts not evidenced in Wave 9" (option B); **the owner ratifies L2** (the suppressed person's send request, G-VS-011-2) before DONE.
2. Synthetic Staging identities: two `platform_admin` staff with two factors, homeowners for the cast, an `ops_agent`.
3. Staff steps through FIX-MGMT-010; the second person approves.
4. A synthetic homeowner sees the promotional notice in the FIX-HO-017 inbox (desktop Chrome and a phone-width Chrome); the preference switched off in the screen stops the next send. **The unsubscribe link leg is not evidenced on Staging unless email exists** (C4).
5. A forced failure ending with a person: the `OpsCase` of the paused run resolved by an `ops_agent` (G-VS-011-3 A).
6. The run record: actor, time, outcome per step; "a fixture composition, not the product as deployed" with every `*.fixture-*` listed; "no real person, OD-W9-03 and OD-W9-22 open"; the run sheet `docs/runbooks/vs-011-staging-run.md` with clean-up (written on 2026-12-29, not run; L2 and one person holding both staff identities are open owner approvals there). **Constraint on G-VS-011-7's run sheet (from V-5):** the fixture worker's `event-redispatch` sweep re-sends every published outbox row that no consumer marker settles, so the sheet must say which rows the fixture composition may receive, and how the run keeps it from replaying older rows.

## 9. Plan critiques and completion record

**Critiques (2026-12-02), applied after checking each in code:** email never reaches a sender (`delivery-rules.ts`, the `IN_APP`-only line in both rules): D-3, D-4, D-5, D-8, D-9, D-10, D-13 changed; the candidate source and the jobs are per region and work every running campaign: D-2, D-4; the real-worker leg runs last with its feed and its runs named: D-9 (b); the frequency port names only the recipient: D-3 (c), D-13; the breaks assert exact codes, B1, B5, B7, B11, B14 corrected, B15 and B16 added, a retry after withdrawal added; the cast lists every person per leg and H5's suppression is scope `ALL`; section 2 wording; the criteria table (4.2); the audit table; the authorization negatives; Part 2's unsubscribe leg not evidenced without email.

**Not applied as worded:** "the drafter starts a run someone else approved" as a refusal. `startCampaignRunCommand` (`campaign-commands.ts`) checks only that a version is approved; there is no second-person rule on start, and OD-W9-06 places the second person on approval. The suite records the allowed start as a fact (D-12); whether start should also need a second person is a question for the owner list, not a test that would pass by refusal on `main`.

**Completion record (for the build):** the build notes (deviations from D-1 to D-15), the break-by-hand results, validation, the independent HIGH review and its fix rounds.

**Measures (W9-C11).** Recorded as facts by Part 1: recipients per state and reason per run; send requests; deliveries and refusals by reason at Engagement; unsubscribes (suppressions, opt-out requests); paused runs with their code; escalated delivery failures and their cases. **Not evidenced:** conversion facts (pending OD-W9-10, L1); attribution and every Phase J measure (OD-W9-10, FD-12, OD-ENG-001-01); lifecycle state (G-GROW-004-3); the unsubscribe link in an email (G-VS-011-8; on Staging too unless email exists); any email delivery (OD-W7-10, OD-W7-15); delivery from the deployed worker (G-VS-011-7; Part 2 proves a fixture composition); suppression before the send request (deviation L2).

### 9.1 Build notes, step 1a (2026-12-02)

**Delivered:** `apps/api/src/vs-011-growth-campaign.integration.test.ts` (13 tests, the matrix rows mapped as: row 1 test 1; row 2 test 2; rows 3 and 4 test 3; row 5 tests 4, 9 (the `null` policy notice) and 11 (C6); row 6 tests 5 (H10 escalated, H11 unknown) and 6 (D-8); row 7 test 7; row 8 test 8; row 9 tests 9 (a), 5 (c) and 12 (b, last); row 10 test 10; row 11 test 13) and the D-13 harness change (`startIdentityApi` option `engagementUnsubscribeLinks`, test support only). No product code changed. Validation: `tsc --noEmit -p apps/api`, ESLint and Prettier clean on both files; two consecutive runs green, 13 of 13 each (about 25 s a run). After the review fixes (9.2): two consecutive runs green, 13 of 13 each (24.0 s and 23.5 s); the whole `apps/api` integration job (two workers, as CI) green, 130 files, 1910 tests passed and 1 todo, before the fixes (1312 s) and after them (1316 s). In that job vs-011 ran before the Growth, Engagement and FIX-VS-010 files of its worker. So once more, with one worker and vs-011 forced last behind `growth-routes`, `growth-matrix`, `engagement-matrix`, `engagement-routes`, `engagement-unsubscribe` and `vs-010-notifications` (a temporary sequencer config, not committed): 7 files, 73 tests, green. At that point those files had left no other running campaign and no queued notice (the job summaries show one campaign and six scanned notices), so the scoping is proved against their leftovers as they are, not against a running foreign campaign.

**Deviations from D-1 to D-15 (each the smallest honest one; no assertion weakened):**

| # | Plan text | What the suite does | Why |
| --- | --- | --- | --- |
| V-1 | D-6: regions R2 to R6 | Each row is inserted `CLOSED` by SQL (a named test-only write, added to the D-13 list), then covered and opened through the Home routes | No route creates a service region |
| V-2 | D-6 cast; row 4 "once with the frequency fixture `UNDECIDED`" | One more R1 homeowner, H4u, is switched to `UNDECIDED` between evaluation and send and ends `SUPPRESSED FREQUENCY_POLICY_UNDECIDED` | Proving the undecided answer on a person of the main run would have removed one of the eight send requests the matrix counts |
| V-3 | D-6 H7: "then a retry of that notice is refused too" | After the refusal, the retry and send jobs leave H7's `FAILED_FINAL` notice untouched, `sendMessage` on it is refused `ENGAGEMENT_INVALID_STATE_TRANSITION`, and there is no delivery attempt and no delivered event | A `FAILED_FINAL` notice is never retried, so it cannot be refused `CONSENT_NOT_GRANTED` a second time |
| V-4 | D-6 C6: the `EMAIL` notice refused `QUIET_HOURS_UNCONFIGURED` | The Engagement worker gets an email switch-on fixture (`vs011.fixture-email-switch-on`, an instant before the suite), and H13's preference event is handed to `engagement.preference-changed` first | **Finding:** on `main` with no switch-on (G-HO-017-2), the `EMAIL` preference reads `null` and the notice is refused `PREFERENCE_NOT_ENABLED` before the quiet-hours step, so the fact of section 2 cannot be shown without the fixture |
| V-5 | D-13: "every outbox row before the D-9 (b) leg marked published" | Those rows are also marked `redispatch_settled_at` (the same named test-only write) | **Finding:** the real worker's `event-redispatch` sweep re-sends every published row that no consumer marker settles. Marking rows published only would hand the suite's whole history to the real consumers, and Fulfillment, Home and Supply rows would change during the leg (seen on the first run: `fulfillment_decisions`, `home.service_request_links`, `supply.eligibility_recalculation_requests`) |
| V-6 | D-9 (a): C2 at `pageSize: 1` | The audience job runs three times; each run evaluates one page (asserted 1, 2, then 3 `ELIGIBLE`) before the send job requests one send | `jobs.ts` paging: a page in which every recipient moved leaves the next page to the next run |
| V-7 | D-9: "S-B reads C2 `PAUSED` with its cause" | S-B reads the state through `getCampaign` and the cause through `listAuditEvents` and `revealAuditEvent` (the `growth.campaign.run_failed` row, `STEP_CONTRACT_FAULT`) | The campaign view carries no pause cause |
| V-8 | B5 site: `suppressOnContactEvent` | The break is applied at the function's one call site (`consumers.ts`, the pending loop): the `MARKETING_CONSENT_WITHDRAWN` cause on an `ELIGIBLE` recipient returns without moving it | The domain function must return a move, so "leave it alone" can only be expressed at the caller |

Also noted: the FIX-VS-005 8a check compares each hop's events as a multiset, because events written in one transaction share `recorded_at` and their uuid order is arbitrary. H5's suppression is created before evaluation, so the proof shows Growth requests its send anyway (L2). Campaign order: C1, C3, C4, C2, C6, then C5 (the real worker, last).

**Break by hand (section 7).** Each break was applied, the package's `dist` rebuilt, the suite run, and the change reverted and rebuilt. The tree was clean afterwards. Test numbers are the suite's.

| Break | Named test failed | Exact failure seen | As planned |
| --- | --- | --- | --- |
| B1 | 2 | H2 `SUPPRESSED PREFERENCE_OPTED_OUT`, expected `CONSENT_NOT_GRANTED`; test 3 also fails (H4b) | yes |
| B2 | 2 | H3 `SUPPRESSED FREQUENCY_POLICY_UNDECIDED`, expected `PREFERENCE_OPTED_OUT`; test 3: H4c gets a send request | detected; H3 is not `ELIGIBLE` because evaluation reads the frequency policy only when consent is `GRANTED` and the preference `ALLOWED` (`recipient-commands.ts` lines 246 to 248). H3's preference is `OPTED_OUT`, so no frequency decision exists and the frequency step classifies the missing decision `FREQUENCY_POLICY_UNDECIDED` (corrected in review: the first notes blamed the fixture, which answers `PERMIT` for H3) |
| B3 | 2 | H6 `ELIGIBLE`; test 3: H4d gets a send request | yes |
| B4 | 3 | H4b and H4c `SEND_REQUESTED` | yes |
| B5 (V-8) | 3 | The withdrawal consumer on H4a answers `skipped`, expected `applied`; H4a stays `ELIGIBLE` | yes |
| B6 | 4 (row 5), 7 | H5 `DELIVERED`, expected `FAILED_FINAL`; test 7: C3's H8 notice `DELIVERED` | yes |
| B7 | 4 (row 5) | H7 refused `PREFERENCE_NOT_ENABLED`, expected `CONSENT_NOT_GRANTED` | yes |
| B8 | 4 (row 5) | H7p `DELIVERED` | yes |
| B9 | 4 (row 5) | H7d `DELIVERED` | yes |
| B10 | 12 (row 9 b) | The C5 notices never end: timed out waiting for "both C5 notices final" | detected, but by a different failure. **Finding:** in `OFF` mode Engagement loads only `{ mode: 'OFF' }` (`notification-commands.ts`), so without the `OFF` step the rule's `facts.policy` assertion throws and the send step fails. `PROMOTIONAL_POLICY_UNDECIDED` is reachable in `TEST` mode (test 9 proves it with the `null` policy answer) and unreachable only in `OFF` mode, where the rule throws first |
| B11 | 6 | Redelivering the send request with no marker answers `applied`, expected `skipped` (before the audit-row comparison) | yes |
| B12 | 7 | No `MARKETING` suppressions, expected `EMAIL` and `IN_APP` | yes |
| B13 | 9 | The audience job summary shows `paused: 0`, expected 1. Run again after the review (test 9 now asserts C2's own state, not the job summary): C2 stays `RUNNING`, expected `PAUSED` | yes |
| B14 | 1 | S-C's approval answers 500 `GROWTH_WRITE_REJECTED` (the database guard), expected 422 `GROWTH_APPROVER_IS_DRAFTER` | yes |
| B15 | 3 | H4d and H4u `SEND_REQUESTED` | yes |
| B16 | 3 | H4c `SEND_REQUESTED` | yes |

Every break failed its named test, so no rule is left unguarded. The later tests that also fail under a break do so because the suite is one ordered run (for example, test 6 needs test 4's settled notices).

### 9.2 Independent HIGH review (2026-12-02) and how each point was resolved

Each point was checked against the code before it was applied. Commits: the status change, then the suite fixes, then these notes.

| # | Lens | Finding | Resolution |
| --- | --- | --- | --- |
| 1 | Exactly-once and failure semantics | The package database is shared: other files leave campaigns `RUNNING` or `SCHEDULED` and notices not final, and global queries would read them | Every check is scoped to this suite's own people, campaigns and notices: `pump` hands over only our rows (a row names one of our people, or its aggregate is one of our notices, recipients, campaigns or runs); test 2 asserts C1's own outcome (still `RUNNING`, no `run_failed` row) instead of the job summary; test 3's `held` equals the running campaigns with an `ELIGIBLE` recipient, counted first; test 9 asserts C2's own pause; test 12's campaign and notice checks, test 10's `CAMPAIGN_CONVERTED` check and test 13's money scan read only our rows. Before-and-after counts inside one test are kept: files run one at a time, so nothing else writes in between. Our in-process jobs and the real worker still visit other files' running campaigns (that is the product); nothing of theirs is written by SQL, and no assertion depends on them. Full `apps/api` integration job: see the run line below |
| 2 | Evidence | Status | `**Status:** IN PROGRESS`, `reconcile.mjs --sync`; `progress-metrics.mjs --check` and `pre-merge-check.mjs` pass |
| 3 | Evidence | Audit evidence | Test 13: each successful non-GET staff step has at least one audit row under its correlation and actor. H5's `engagement.suppression.created` (S-B, the call's correlation); H10's `record_send_failure` `ENGAGEMENT_FAILED`; H8 in C4 suppressed by `growth.evaluate-campaign-audience`, and the preference pump before C4 asserted `skipped` for each of H8's events. The audit table in section 3 is corrected (action names; H8 in C4 is an evaluation suppression, not a consumer one; H4u; C2, C6 and C5 refusals) |
| 4 | Exactly-once and failure semantics | The Operations case check ran before the intake | Moved after `pump(intake)` in test 5: the intake's outcomes asserted (`applied` for H10's final escalated failure, `skipped` for every other), and H10's is the only `NOTIFICATION` case across all our notices. Test 9: no case for C2, its run or its refused notice (G-VS-011-3) |
| 5 | Contact eligibility | OD-W9-20 not evidenced by the fingerprints | `diagnosis` and `intelligence` added to the fingerprints of tests 5, 9 and 12; plan 4.2 reworded. In test 12 the real worker's analytics projection writes `intelligence.analytics_facts` and `event_projections`: its rebuild job replays the projected types from the outbox, which are Diagnosis and Fulfillment events only (this suite's service-request legs). Those two tables are left out of test 12's fingerprint, and every fact written during the leg is asserted to come from a Diagnosis or Fulfillment event, never from a campaign or notice event |
| 6 | Authorization | Nothing-written checks | A snapshot around the stale-sign-in `startCampaignRun` refusal; H1's notice (state, read time, version) and the audit and outbox counts around H9's `markNotificationRead` |
| 7 | Data hygiene | `INSERT INTO supply.trades` unnamed | Replaced by the `createTrade` route (S-A; 201, or 409 when an earlier suite entered it) |
| 8 | Evidence | Part 2 gates | Section 8: G-VS-011-1 / OD-W9-10 (step 1b into Part 2, or the owner records option B), the owner's ratification of L2 before DONE, G-HO-017-2 in the email gates (V-4), and V-5 as a constraint on G-VS-011-7's run sheet |
| 9 | Contact eligibility | Inexact count | The late consumers hand over exactly 7 events; the 3 with `enabled: false` are asserted `skipped` by id |
| 10 | Exactly-once | `toBeDefined` | The send job's counts: `scanned` is our 6 plus the QUEUED notices of other suites counted first, `delivered` is our 2 plus theirs read back, `failed` 0, `withheld` plus `other` the rest (our 4 refusals at least); none of ours is stale-flagged |
| 11 | Exactly-once | D-8 (d) overstated | D-8 (d) now says what it proves: a recipient past `ELIGIBLE` is not selected again; replaying a step under its derived operation id is not exercised |
| 12 | Data hygiene | Leak scan | The four unsubscribe tokens (minted, altered, foreign, re-pointed) are scanned for in the API and worker logs and the record; the wording in the API logs too |
| 13 | Evidence | Derived 8a expectation | `withdrawConsent` pinned to `CONSENT_WITHDRAWN` plus one `PREFERENCE_CHANGED` (each person who withdraws had marketing on in-app only) |
| 14 | Contact eligibility | B2 and B10 wording | Corrected in the break table above and in section 7 |
| 15 | Exactly-once and failure semantics | Test 12 flakiness | The body is in try/finally, so the worker stops on a failure; the time-driven tables: only the projection tables of point 5 change, handled there |
| 16 | Exactly-once | Settle H11 | **Not applied as worded.** An attempt's outcome is written once (`recordDeliveryOutcome`; a second answer on H11's attempt is refused as a conflict), and no command closes a `SENT` notice whose attempt is answered. H11 stays `SENT` by design (D-8 e); once stale, another suite's send job may flag it and record it once for a person (FIX-ENG-003), never deliver or resend it |
| 17 | Exactly-once | The outbox mark could hide work | Before the mark, every row of ours that a driven consumer reads (contact, send request, outcome, intake), C5's request aside, is handed over again and is a duplicate or changes nothing. After the leg, the only row recorded before the leg that the real worker's consumers handled is C5's request (consumer markers created during the leg) |
| 18 | Evidence | Correlations | `pump` records the correlation ids of the events it hands over; the unsubscribe audit row is read under the call's own correlation |
| 19 | Evidence | The run statement | `not_evidenced` matches the "Measures" paragraph of this section, with the completed-job conversion leg named as not tested (no `WORK_COMPLETED` consumer); `fixture_dependent` lists G-VS-011-4, 5 and 6 |
| 20 | Data hygiene | Policy values | D-3 (h): the booking policy versions are reused FIX-VS-004 test values, not decisions; the run record lists them (`reused_test_values`) |
| 21 | Evidence | Citation | Section 1: the requirement splits itself into Part 1 and Part 2, so Part 1 merges as a part (13.5, "rows already split keep their parts") |
| 22 | Data hygiene | D-13 | V-1's region insert and V-5's `redispatch_settled_at` write named in D-13 |


## 10. What followed a reminder, recorded as facts (OD-W9-10 A, 2026-12-24)

**Source.** `docs/01-business/founder-decisions/owner-decision-2026-12-24-reminder-results-as-facts.md`: a reminder was sent, and the same household later asked for service or had a job completed. No claim that the reminder caused it, no window. This section is the Phase 1 plan of that change; it adds to D-11 and closes G-VS-011-1 and G-GROW-004-9. The requirement stays IN PROGRESS (section 8).

**Already on `main`.** The append-only `growth.attributions` table, its repository, the rule `attributionFact` and the staff read `getCampaignAttributions`. `RecordCampaignConversion` is refused. **Missing:** anything that writes a fact. No migration is needed.

| ID | Decision | Why |
| --- | --- | --- |
| F-1 | Two Growth consumers, `growth.service-requested` (`SERVICE_REQUESTED` v1) and `growth.work-completed` (`WORK_COMPLETED` v1), each with its own registered system actor | The two events the decision names; events are how domains learn of each other |
| F-2 | Same household = same home: the event's property equals the recipient's `property_id`. A recipient with no property gets no fact | A property's household never changes in Home Intelligence. Neither the events nor `GetServiceRequest` name a household, so the home is all that can be compared (see the limits) |
| F-3 | `WORK_COMPLETED` carries neither the property nor the requester. Growth declares the port `ServiceRequestProperty` (Fulfillment `GetServiceRequest`, a query) for both, read on the decision pool. Unknown request: nothing recorded. Failed read: the delivery is retried | ADR-0011 S2, S4, S6; Fulfillment has no port into Growth, so the graph stays acyclic |
| F-4 | "Later" = the event's `occurred_at` is after Growth recorded the recipient `SENT`. No upper limit | The decision names no window. A request made between delivery and its recording is missed: under-recording, never over-recording |
| F-5 | A fact is recorded only while the recipient's marketing consent reads `GRANTED`, and never for a person with an erasure tombstone. Both are read when the event is processed, not when it happened. `UNDECIDED` (consented, but may not list in-app notices) is no fact for that person only; the others of the home go on. A failed read or an unknown word is retried | Engineering's fail-closed privacy reading, not in the decision; for the owner and counsel to confirm (OD-W9-22) |
| F-6 | The recipient stays `SENT`. `RecordCampaignConversion` stays refused, `CAMPAIGN_CONVERTED` stays pending, no event is published. One audit row per new fact, naming no person, home or household | The decision forbids the claim |
| F-7 | `AttributionProjection` is the two consumers, not a scheduled job | With no window nothing is ever recomputed |
| F-8 | When another person asked for the service, nothing is recorded unless **that person's** marketing consent also reads `GRANTED` and they have no erasure tombstone. While they cannot be read, nothing is recorded and the delivery is retried. Growth reads the requester's id and never keeps it | The fact is also about the person who asked. The cautious side, an **engineering reading by the lead, not an owner decision**, until counsel answers (OD-W9-22) |

**Not built.** A window (option B), a comparison group (option C), any screen or report, any change that switches marketing on.

**Known limits.**

- A fact may come from another member of the household than the person reminded, if both consent (F-8). It holds the event's id, type and time.
- "Same household" is only "same property record". If other people take over that record, their request still counts, because nothing Growth may read says who the household was at the time.
- "Later" is about the event. A job booked **before** the reminder and completed after it is recorded as a completed job.
- A fact stays when the reminded person, or the requester, later withdraws the marketing consent.
- **Erasure.** Erasing the reminded person deletes their facts. Erasing the requester later does **not**: the fact stays on the reminded person's record, without the requester's id, but its event id still points at an event about them for as long as that event is kept.
- A job that completes twice is two events and two facts.
- Reading recipients by home has no index yet (G-VS-011-9).

**For the owner and counsel (OD-W9-22), not decided here:** is F-8 the right rule; may a fact stay after a consent is withdrawn; may it stay after the requester is erased?

**Break by hand.** Same home only; later only; sent only; consent; erasure tombstone; once per event; paging; port failure retried; each result in section 10.1.

### 10.1 Implementation record (2026-12-24)

- **Built as planned (F-1 to F-7).** `application/commands/consumers.ts` (`FACT_CONSUMERS`), the rule `factAfterReminder`, the repository read `listSentRecipientsOfProperty`, the port `ServiceRequestProperty` and its adapter. System-actor registry version 48. The worker passes Fulfillment's `requestFacts` lookup on the decision pool; `createGrowthWorker` refuses to start without it. A fixture run keeps both consumers off events recorded before it, as the other Growth consumers. No migration and no new route.
- **Proof.** `reminder-facts.integration.test.ts` (nine tests, real PostgreSQL). Test 10 of the end-to-end suite is now positive: H1, sent a reminder, books through the real route and the fact is listed to staff; H8, of another home, has none. **The completed job there is a hand-made event**, valid against its registered contract, because no technician journey runs in that suite; its home is read from the real Fulfillment. A real completed job stays for the Staging run (Part 2).
- **Broken by hand, each caught by a named test:** same home only; later only; sent only; consent; an unknown consent answer; erasure tombstone; once per event; paging; a failed request read retried; an unknown request skipped; the required request read.
- **For Part 2 (section 8).** The step 1b legs move there: after a delivered reminder, a request and a completed job of the same home on Staging, read through `getCampaignAttributions`.
- **To confirm.** F-5 (recording only while the marketing consent stands) is engineering's reading. The label "Acted on it" that the Management screens hold for the state `CONVERTED` is never reached while this decision stands; it would need new wording if a rule were ever decided.

### 10.2 Review round (HIGH, small changes asked for)

| Finding | Settled |
| --- | --- |
| M-1: one housemate answered `UNDECIDED` stopped the facts of the whole home | No fact for that person, the others go on (F-5). A failed read or an unknown word still throws. New housemate test; the unknown word in the old test is now `NOT_REQUIRED` |
| M-2: the requester's consent and erasure were not checked | F-8, for both events, with tests for no consent, `UNDECIDED`, erasure and a failed read |
| L-1: another household on the same home | No declared read names the household: recorded as a limit |
| L-2, L-3: what is recorded and kept | In the limits above and in the Growth specification |
| L-4 | Pointers at both older notes of the specification |
| L-5 | `application/ports/adapters.test.ts` |
| L-6 | G-VS-011-9, with its deadline |

**Broken by hand, each caught:** `UNDECIDED` throwing; `UNDECIDED` recorded; one refused person ending the loop; the requester not checked; the tombstone ignored; the reminded person checked twice when they asked themselves; the adapter passing on the whole request.

## 11. Every recheck proven, and closed by default (2026-12-25)

Read from the code of `main` `2a9f95abd`. Tests, this plan and the requirement change; no product code, wording, migration, route or setting does. **Tier HIGH**, as section 1 (contact eligibility).

### 11.1 The four boxes

| Box | Proven before | Missing | Done here |
| --- | --- | --- | --- |
| 1. Each recheck broken once, the named test failing | B1 to B16 (section 9.1): 16 breaks | The rechecks B1 to B16 do not name; five had no test that failed | 83 breaks (11.2); ten tests, nine of them for the five |
| 2. Part 2 on Staging | Nothing | The Staging run (section 8) | Nothing; not claimed |
| 3. No real person reached unless OD-W9-03 and OD-W9-22 allow it | Off by default, `test` refused in Production, `live` refused, each on its own; the deployed worker refuses (test 12) | One test over every environment and its real variables; a worker in `test` mode without the fixtures | 11.3. The run record is still to be written |
| 4. The completion record lists the measures | A list from 2026-12-02, partly out of date | The completion record | A list prepared (11.4); the record is not claimed |

### 11.2 The rechecks and the test that fails without each

Each line was broken alone, the tests were run, and the line was put back. The first failing test is named. **New** marks a test written here because every test stayed green.

**Growth, at the evaluation and again at the send**

| Recheck | Test that fails |
| --- | --- |
| Contact read missing, undated, or with an unknown consent, preference or suppression word (5 breaks); evaluation or send without the contact check (3 breaks) | `recipient-operations.test.ts`, AC-3 and "a fresh refusing read or frequency decision suppresses from ELIGIBLE" |
| Contact or audience read not from the owning domain (2) | `invariants.test.ts`, invariant 3 |
| Consent not granted; preference off; suppression listed (3) | `recipient-operations.test.ts`, "a refusing read: SUPPRESSED with its reason" |
| Frequency undecided, without a version, unknown, denied (4); evaluation or send without the frequency check (2) | `recipient-operations.test.ts`, "OD-W9-05 placeholder ..."; `machines.test.ts` |
| Audience read missing, malformed, or outside (3) | `recipient-operations.test.ts`, AC-3; `machines.test.ts` |
| Send: no freshness bound, an old read, a read dated later (3), and the command's own refusal (1) | `invariants.test.ts`; `recipient-operations.test.ts`; `recipient-commands.integration.test.ts`, "G-GROW-003-1 undecided" |
| Send: an old read is read again (1) | **New**: `recipient-commands.integration.test.ts`, "the consent is read again, and a withdrawal in between suppresses" |
| Audience: eligibility rules, no segment, no property, failed read, archived property, closed region, gated attribute (7) | `recipient-reads.test.ts` |
| Audience: another region (1) | `recipient-commands.integration.test.ts`, "a property outside the region is INELIGIBLE" |
| Contact: suppression rules, no channel, failed read, odd consent, odd preference, preference not enabled, mixed consents; a malformed frequency answer (8) | `recipient-reads.test.ts` |
| Campaign not running, at the evaluation and at the send; run not open (3) | `recipient-commands.integration.test.ts`, "review m-7"; `recipient-operations.test.ts`, "decision D-7" |
| Erasure tombstone at the candidate, the evaluation and the send (3) | `jobs.integration.test.ts`, D-10 and the two "review race" tests |
| Consent withdrawn, preference switched off, deletion due, erasure requested: pending recipients suppressed (4) | `consent-battery.integration.test.ts`; `consumers.integration.test.ts`; `erasure.integration.test.ts` |
| A fact after a reminder: tombstone, consent (2) | `reminder-facts.integration.test.ts` |

**Engagement, at the request and immediately before delivery**

| Recheck | Test that fails |
| --- | --- |
| Mode off; suppression; a `MARKETING` suppression; consent; its basis; preference; policy undecided, unknown, denied; quiet hours on email (10) | `promotional-rules.test.ts`, steps 1 to 6 |
| The recheck skipped at the first send (1) | `promotional.integration.test.ts`, D-12 and D-4 |
| The recheck skipped at a **retry** (1) | **New**: "a retry rechecks again", for consent, preference and suppression, and a control that a permitted retry is sent |
| The policy cannot be read (1) | **New**: "the promotional policy cannot be read: nothing is sent ..." |
| One decision at a time per person (1) | **New**: "two campaigns for one person are decided one after the other ..." |
| The contact read fails; an unknown consent word; a preference never set (3) | `application.test.ts` |
| An email preference from before the switch-on: the shared rule (1) | `email-channel.integration.test.ts`, "G-HO-017-2" |
| The same rule left out of the promotional recheck only (1) | **New** (review of #934): `unsubscribe.integration.test.ts`, "a promotional email rechecks the switch-on" |
| Request: erasure under way; already recorded (2) | `promotional.integration.test.ts`, D-14 and D-3 |
| Request: a template not marked promotional (1) | **New**: "a template of the campaign that is not marked promotional is never used" |
| An unsubscribe waits for a send in flight (1) | `unsubscribe.integration.test.ts`, "two links of one person used at the same moment" |
| Email: marketing stream; footer and link (2) | `unsubscribe.integration.test.ts`, B22 |

**Broken again in the end-to-end suite (3), each caught:** B12, an unsubscribe writes no suppression (test 7); B13, a failure does not pause the run (test 9); B14, the author may approve (test 1). The other B breaks were made again among the lines above.

**No product fault was found.** With the retry branch broken, the domain rule `resendNotification` still refuses the send; the new test fails because the notice is then never ended. Without the second read, the send is refused as too old and nobody is contacted.

**Two facts, not changed.** (a) The home's region and archived state are checked at the evaluation, not again at the send; Constitution section 24 names consent, preference, suppression and frequency. So a home archived, or a region closed, during a pause still gets its reminder (G-VS-011-10, a product question). (b) Growth reads no suppression list, so its `SUPPRESSION_LISTED` answer is never reached; Engagement's recheck decides (L2, G-VS-011-2, still for the owner to ratify).

### 11.3 Closed by default in every environment

- `apps/worker/src/promotional-closed-by-default.test.ts`: no switch-on is recorded; for **every** environment of the platform, no service of `deploy/railway/<environment>.json` is given a variable that opens a promotional send, and its worker starts `OFF` without fixtures; whatever is set, nothing starts `LIVE`, and Production starts `OFF` or not at all.
- Suite test 12: the real worker as deployed refuses `PROMOTIONAL_DELIVERY_OFF`. **New test 12b:** the real worker with `ENGAGEMENT_PROMOTIONAL_DELIVERY=test` and no fixture composition finds nobody by itself, and refuses a person who consented and switched the preference on (`PROMOTIONAL_POLICY_UNDECIDED`), with no delivery attempt.
- The footer wording stays unrecorded: release gate RG-26 holds it.
- **Broken by hand (10), each caught.** By the new worker test: the default changed to `test`; a switch-on recorded; `test` allowed in Production; `live` allowed without a switch-on; the variable set in the Staging file; a fixture variable set in the Production file. By `fixture-config.test.ts`: fixtures allowed in Production. By test 12b: the fixture policy composed without the switch; "no policy version" answered as a permit. By `promotional.integration.test.ts`, D-12: Engagement's own default changed to `TEST`; that one stayed green at first, so the test now asserts the reason `PROMOTIONAL_DELIVERY_OFF`.
- **What can still deliver outside Production:** `test` together with the fixture composition, to people Growth's fixture source took from `WORKER_FIXTURE_AUDIENCE`, in this run or an earlier one; the list is not read again at the send, and Engagement's fixture policy permits everyone, so it adds no limit of its own (consent, preference and suppression are still rechecked). That these are synthetic is a rule of the runbook and of Staging (synthetic data only), not something the code can check.
- **The box stays open:** it asks that the run record says which decision allows it, and there is no Staging run yet. A test reads the files of the repository, not the variables really set on the host.

### 11.4 Measures, prepared for the completion record (W9-C11)

Prepared, not the record. It replaces the list of section 9, which was written before section 10, FIX-GROW-006 and FIX-PLAT-011.

| Recorded as a fact | Evidence so far |
| --- | --- |
| Recipients per state and reason, per run | CI |
| Send requests | CI |
| Deliveries and refusals by reason, at Engagement | CI, with the fixture policy; the refusals of the deployed worker without it |
| Unsubscribes: suppressions and opt-out requests | CI, over an in-app notice |
| Paused runs with their code, and the case of a paused run (FIX-GROW-006) | CI; the case resolved by a person: Staging |
| Final delivery failures and their cases | CI |
| A later request, or a completed job, of the same home (section 10) | CI; the completed job is a hand-made event there: Staging |

| Not evidenced | Why |
| --- | --- |
| That a reminder caused anything; every Phase J measure | OD-W9-10 A claims nothing; FD-12, OD-ENG-001-01 |
| Lifecycle state | G-GROW-004-3 |
| Any email delivery, and the unsubscribe link in an email | OD-W7-10, OD-W7-15, OD-W9-23; G-VS-011-8 |
| A real frequency policy, freshness bound and audience source | G-VS-011-4, -5, -6: fixtures only |
| Delivery by the product as deployed | It is off; Part 2 proves a fixture composition |
| Suppression before the send request | Deviation L2 |
| Any real person | OD-W9-03 and OD-W9-22 are open |
