# The dispatch run on Staging (FIX-VS-004 Part 2 run sheet)

**Owner:** marketplace-fulfillment (FIX-VS-004). **Plan:** `docs/implementation/FIX-VS-004-plan.md` sections 4, 7 and 8. **Tool:** [Staff script](staff-script.md). **Related:** [Onboarding run on Staging](onboarding-staging-run.md), [Diagnosis review](diagnosis-review.md), [Staff second factor](staff-second-factor.md). **Server-side proof it follows:** `apps/api/src/vs-004-book-match-dispatch.integration.test.ts` (Part 1, #361).

> **Status: run on Staging on 2026-11-26**, all eight checklist items passed; the record is `docs/implementation/FIX-VS-004-plan.md` section 10. **Phases 0 to 8 were brought up to `main` at `efc856d6b` on 2026-12-28**, because the [Service execution run](service-execution-staging-run.md) starts from them; in this corrected form they have been rehearsed on the local stack only. Phases 9 to 12 (except step 2 of phase 12) and the [Readiness](#readiness) appendix are kept as they were on the day of the run; the appendix is history. The local rehearsal of the whole sheet is `tests/e2e/src/specs/vs-004-book-match-dispatch.spec.ts`.
>
> **Corrected on 2026-12-28:** how staff sign in (nothing can be copied from the Operations browser any more); the preconditions B1 to B5, B7, B9, B10 and B12, which described the state before the first run; phase 0, whose date is over; phase 3, where the AI worker moves a held case to review by itself and the review calls take the version of the **case**; phases 5 and 6, for an offer whose booked times run out; the lists of a homeowner's requests, which exist now.

**It takes two days since G-FUL-007-1.** The server accepts "I'm on my way" only on the calendar day of the visit, and with the decided values (`leadDays` 1) the earliest visit is the day after the booking. So phases 0 to 7, 9 and 10 are done on day one, and phases 8, 11 and 12 on the day of the visit (about half an hour). The four policy versions and the preconditions stay as they are overnight.

One joint session of about two and a half hours, the owner and the lead engineer. The length is set by the decided offer expiry (2 hours, OD-W4-02): the forced-failure request is booked as soon as the main request is accepted, offered by the worker within a minute and left unanswered while the main journey runs. It proves the Wave 4 exit gate on Staging: a homeowner books from a published result, the request is matched and offered, the technician accepts, schedules, goes en route and arrives in the browsers, and a second request that automation cannot place reaches a person who resolves it. Every identity, property, case and company in it is synthetic.

## Who does what

- **The owner** signs in as each person, reads sign-in codes and authenticator codes, signs in to the staff script in their own terminal, presses every button on the homeowner and technician screens, and runs every `staff-call` command. No session, code or one-time link is pasted into chat.
- **The lead engineer** hands over each command with its ids filled in, reads Staging's logs and database (read-only) for the evidence and for the one id no route lists (an eligibility block), changes one Staging variable at the owner's yes (the matching switch of phase 2, restored at phase 12), and writes the run record.

## The people

| Name here | Identity | Used for |
| --- | --- | --- |
| Staff A | the first staff identity (`platform_admin`, authenticator enrolled) | authors the policy versions; the dispatch operations; the case review |
| Staff B | the second staff identity (`platform_admin`, authenticator enrolled) | approves and activates the policy versions; clears a block; retires the versions |
| Homeowner | the synthetic homeowner of the Wave 2 proof | books and follows the visit in the homeowner application |
| Technician | a synthetic technician with status `ACTIVE`: the **second** one of the 2026-11-26 run (the first was suspended for good in its phase 11) | sets availability, accepts, schedules, goes en route and arrives in the technician application |
| Administrator | the synthetic company administrator of the Wave 3 proof | checks the company's service zone in the contractor application (only if step B5 finds it missing) |

Browsers: a **separate browser profile (or browser application) per person**: two people in one profile end each other's sessions. The Homeowner uses `fixora-staging-homeowner.nawazcoded.me`; the Technician uses `fixora-staging-technician.nawazcoded.me` (a second tab or device of the same technician for phase 10); the Administrator uses `fixora-staging-contractor.nawazcoded.me`. Staff A and Staff B need no browser: they sign in with the staff script's helper (below). The homeowner's Wave 2 password was discarded: sign in by email code (or reset the password on the sign-in page). Approving, activating, retiring and clearing a block each need a staff sign-in within the last 15 minutes: sign in again when the API answers `AUTH_RECENT_SIGN_IN_REQUIRED`.

Staff A and Staff B each start with `node scripts/staff/staff-sign-in.mjs --environment staging` in their own terminal ([Staff script](staff-script.md), "Before a run"). It opens a shell that holds the session; `exit` ends both. Every staff command below is then `node scripts/staff/staff-call.mjs call <operation> --environment staging ...` in that shell, each person with their own `--audit-file`. `describe <operation>` prints the parameters and the body. Each answer carries the `version` the next call on the same record needs, and the correlation id the evidence needs.

## Before the session

| # | Precondition | How to check |
| --- | --- | --- |
| B1 | Nothing: the readiness items were closed before the 2026-11-26 run | |
| B2 | `main` is green, the last smoke passed on Staging, and the deployed `fixora-api`, `fixora-worker` and `fixora-ai-worker` run it. Every merge to `main` reaches Staging by itself once CI passes, so **nothing is merged to `main` during the session** | `node scripts/railway/smoke.mjs --environment staging`; the deployment list (the operations and management apps sit behind Cloudflare Access; the other apps and the API do not) |
| B3 | Nothing: `https://localhost:3003` was removed from the Staging API's allowed origins on 2026-11-26 and is **not** added again | the live value equals `deploy/railway/staging.json` |
| B4 | The six Wave 3 fixture versions are ACTIVE (the record of 2026-11-26 does not say whether they were retired, so this is **unknown**): the five `supply.onboarding.<step>.staff-attestation` and `trust-risk.technician-compliance` (requiring `FIXTURE_TRADE_LICENCE` and `FIXTURE_LIABILITY_RECORD`). The compliance version must stay active for the whole run, or every technician is refused (`NO_ACTIVE_REQUIREMENTS`) | Staff A: `listPolicies` |
| B5 | The technician is eligible (their fixture records were verified on 2026-11-26; an expiry date may have passed since): status `ACTIVE`, both required records `VERIFIED`, no block | Staff A: `getTechnicianEligibility`, `technicianId` |
| B6 | The company's service zone covers the homeowner property's ZIP code (77406 or 77407). Matching asks Supply's coverage rule, which compares the zone's ZIP with the request's ZIP, or the zone's region with the request's region (`domains/marketplace-supply/src/domain/state-machines/service-area-coverage.ts`, FIX-FUL-009) | Staff A: `getTechnicianServiceZones` (`technicianId`) and `getContractorServiceZones` (`contractorId`); the property's ZIP: Homeowner session `getProperty` (`propertyId`) or the property screen. Confirm at the step |
| B7 | The Technician's old availability windows are over (they lie in November). New ones are set in phase 4, before the booking: matching refuses a technician with none (block `AVAILABILITY`) and ranks by the overlap of their windows with the homeowner's. The technician saves them on the **Availability** page; the staff fallback is `overrideTechnicianAvailability`, used only if the page cannot be | Staff A: `getTechnicianAvailability`, `technicianId` |
| B8 | The pilot trades and their first skills exist as data (staff entered them for the 2026-11-26 run), and the technician holds the skill of the trade the run books, set by an independent staff member (phase B8 below). Below, `<TRADE>` is the trade the run books, one of `HVAC`, `PLUMBING`, `ELECTRICAL` | Staff A: `listTradesWithSkills`; `getTechnicianSkills`, `technicianId` |
| B9 | Nothing: the short-lived fixture record of the Wave 3 run expired on 2026-11-25. If it left a block on the Technician, B5 shows it (phase 0) | |
| B10 | Staff A and Staff B are signed in, each in their own terminal and with their own `--audit-file`. The Homeowner and the Technician need no terminal: every step of theirs is on a screen | as in [Staff script](staff-script.md) "Before a run" |
| B11 | Automatic matching is still **off** on the deployed `fixora-worker`: its start line `fixora-worker started: outbox dispatcher running` carries `fulfillment_matching: false`, and its `fulfillment-match-service-request` and `fulfillment-dispatch-retry` lines say `fulfillment job deferred`, reason `MATCHING_SWITCHED_OFF`. The switch is turned on in phase 2, after the versions are active | the lead reads the worker log (read-only) |
| B12 | **Only for phase 11:** a second active technician of the company. The first run used its first technician up (suspended for good), so today there is one. Phases 0 to 8 need one technician; without a second, skip phase 11 | Staff A: `getTechnicianEligibility` for each `technicianId` |

### B8 in detail: trades, skills and the technician's skill (Staff A, then Staff B; FIX-SUP-006)

**Already done on 2026-11-26.** Read rows 1 and 9 only. If the three trades are listed and the Technician holds the skill of `<TRADE>`, skip the rest.

**Caution: a code cannot be corrected.** There is no rename and no delete. A mistyped code stays for good and appears in the contractor's trade options (gap G-SUP-006-1; a retire flag comes with the Wave 8 trade screen). So: read `listTradesWithSkills` first; run every create with `--dry-run` and read the printed body; type the codes exactly as written in the table (upper case, underscore, no spaces).

Every call below is a staff power action: sign in again within 15 minutes before it. Each `create` is done **once per environment**; if `listTradesWithSkills` already shows a code, skip its row (a second create is `409 SUPPLY_WRITE_CONFLICT` and changes nothing).

| # | Who | Call | Parameters and body | Expected |
| --- | --- | --- | --- | --- |
| 1 | Staff A | `listTradesWithSkills` | none | what exists; on a fresh environment `{"trades": []}` |
| 2 | Staff A | `createTrade` | body `{"trade_code": "HVAC"}` | 201; keep `data.id` as `<HVAC id>` |
| 3 | Staff A | `createSkill` | `tradeId` = `<HVAC id>`; body `{"skill_code": "HVAC_SERVICE"}` | 201; keep `data.id` |
| 4 | Staff A | `createTrade` | body `{"trade_code": "PLUMBING"}` | 201; keep `data.id` as `<PLUMBING id>` |
| 5 | Staff A | `createSkill` | `tradeId` = `<PLUMBING id>`; body `{"skill_code": "PLUMBING_SERVICE"}` | 201 |
| 6 | Staff A | `createTrade` | body `{"trade_code": "ELECTRICAL"}` | 201; keep `data.id` as `<ELECTRICAL id>` |
| 7 | Staff A | `createSkill` | `tradeId` = `<ELECTRICAL id>`; body `{"skill_code": "ELECTRICAL_SERVICE"}` | 201 |
| 8 | Staff A | `listTradesWithSkills` | none | the three trades in code order (`ELECTRICAL`, `HVAC`, `PLUMBING`), each with its one skill; the contractor's service-area screen now lists them too |
| 9 | Staff A | `getTechnicianSkills` | `technicianId` | the current `skill_ids` and `version` |
| 10 | Staff A or B, whoever is **independent of the technician's company** | `reviseTechnicianSkills` | `technicianId`; body `{"expected_version": <version of row 9>, "skill_ids": [<current ids>..., "<id of the <TRADE> skill>"], "reason_code": "PILOT_TRADE_ONBOARDING"}` | 200, the technician `ACTIVE` at the next version. `SUPPLY_SELF_APPROVAL_REFUSED` means the caller is not independent: the other staff member sends it |
| 11 | Staff A | `getTechnicianSkills` | `technicianId` | the skill is held; matching can now find the technician for `<TRADE>` |

The technician is `ACTIVE`, so the company's own `assignTechnicianSkills` is refused `SUPPLY_SKILLS_LOCKED` (FIX-SUP-002 D14): row 10 is the only way, and it is audited with the set before and after and the reason.

## The run

### 0. Clear an old block, if there is one

Staff A: `getTechnicianEligibility`. If the Technician is eligible, go on. If a block is named (the fixture record `FIXTURE_SHORT_LIVED` expired on 2026-11-25): no route lists blocks, so the lead reads the block id from Staging's database (read only) and hands it over. Staff B (fresh sign-in): `overrideEligibilityBlock`, `blockId`, body `{"clear_reason_code": "MANUAL_STAFF_CLEAR", "reason": "Fixture block of the FIX-VS-003 Staging run"}`. Then Staff A reads the eligibility again. A record that is itself expired or missing is not cleared this way: it is entered and verified again ([Onboarding run on Staging](onboarding-staging-run.md)).

### 1. Fail closed first (Staff A, then the Homeowner)

Nothing for Wave 4 is prepared yet, so Staging must refuse. Record each answer with its correlation id.

| Who | Check | Expected |
| --- | --- | --- |
| Staff A | `listPolicies` | no active version of `fulfillment.scheduling`, `fulfillment.booking-blocks`, `fulfillment.matching` or `fulfillment.eligibility-freshness` |
| Homeowner | the result page of phase 3 | no "Request a technician" (the booking offer is null while no scheduling or booking-blocks version is active: FIX-FUL-006) |
| Staff A | `listOpenDispatchExceptions` | no entry for this run's homeowner (earlier synthetic entries, if any, are noted, not touched) |
| Homeowner | the booking page of the published result of phase 3, `/diagnose/book?case=<caseId>` typed by hand | "Requests are not available for this result": the screen cannot send a booking while no version is active, so on Staging this page (with the row above) is the fail-closed evidence. The server's own refusal, 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE` with nothing created, can only be sent as a direct call in the Homeowner's session (no screen sends it, and the staff script refuses `createServiceRequest`); it is proven locally by the FIX-VS-004 Part 2a journey (test "phase 3 then phase 1") and by Part 1 test 0. **This row needs the published result first, with its trade**: a case that is not ready, or whose result names no trade, shows the same page for another reason (the booking route refuses it with `FULFILLMENT_TRADE_NOT_BOOKABLE`), so it runs after phase 3 |
| Technician | Job offers page | "No offers right now" |

Do not call `startMatching`, `generateMatchCandidates` or `offerJob` while no policy is active: those do not refuse, they route the request to manual dispatch (`NO_ACTIVE_POLICY`) and write (only `offerJob` on a request with a live offer refuses, with `FULFILLMENT_OPEN_OFFER_EXISTS`, and writes nothing). For the same reason automatic matching stays **off** until phase 2 ends (B11): a worker with the switch on and no matching or freshness version routes every booked request to a person (FIX-FUL-009, fail closed); no request exists in this phase anyway, because the booking is refused.

### 2. The fixture policy versions (Staff A authors, Staff B approves and activates)

Run after phase 3 and the booking refusal (see the order note at the end of phase 3).

For each table: Staff A `createPolicyVersion` (`policyName`, the body shown), keep `data.policy_version_id` and `data.version` (each later call on the version sends the `version` of the previous answer as `expected_version`); Staff A `validatePolicyVersion` (`versionId`, body `{"expected_version": n}`); Staff B `approvePolicyVersion` (`versionId`, body `{"expected_version": n, "reason": "Fixture for the FIX-VS-004 Staging run"}`); Staff B `activatePolicyVersion` (`versionId`, same body shape). The author cannot approve on Staging.

Every number in the `fulfillment.scheduling`, `fulfillment.matching` and `fulfillment.eligibility-freshness` tables is the founder's decided value (round 12). The `fulfillment.booking-blocks` table holds the owner's confirmed values (OD-W4-17, confirmed 2026-11-24; see its heading). The versions are still labelled fixtures, because no production version exists and these are retired at phase 12 (plan sections 5 and 8 item 1). The only value that is not decided is the trade list (OD-W2-03 and OD-W4-12): it holds the opaque fixture code `<TRADE>` of R-5, and nothing else.

**`fulfillment.scheduling`** (owner `marketplace-fulfillment`; with no active version every booking is refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`, and so is accepting an offer that is already open)

**The version is also asked when an offer is made and when it is accepted** (merged 2026-12-28, #1019). Without an active version an open offer cannot be accepted (422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`, nothing is written) and lapses at its expiry, and a request that is being offered goes to a person with the reason `NO_ACTIVE_POLICY`. So: activate it before the first booking and retire it only when no offer is open. An offer accepted earlier keeps its assignment.

| Field | Value |
| --- | --- |
| Scope | `{}` (global; the request's own geography resolves to it, as in Part 1) |
| Body | `{"scope": {}, "values": {"bookableTradeCodes": ["<TRADE>"], "arrivalWindowMinutes": 120, "leadDays": 1, "horizonDays": 14, "maxReschedulesPerSide": 2}}` |
| Source of the values | OD-W4-04 A (2-hour arrival window, 1 to 14 days ahead, two reschedules per side); the trade list a fixture |
| Author / approver | Staff A / Staff B |

**`fulfillment.booking-blocks`: the owner's confirmed values (OD-W4-17, confirmed 2026-11-24: 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday)** (FIX-FUL-006; owner `marketplace-fulfillment`; with no active version no booking offer is shown and every booking is refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`). The owner confirmed the hours and days on 2026-11-24; the version is still created, approved by a second person and activated through the staff calls below.

| Field | Value |
| --- | --- |
| Scope | `{}` (global; a region-scoped version may later carry other hours) |
| Body | `{"scope": {}, "values": {"morningStartMinute": 480, "morningEndMinute": 720, "afternoonStartMinute": 720, "afternoonEndMinute": 1020, "offeredWeekdays": ["MON", "TUE", "WED", "THU", "FRI", "SAT"]}}` |
| Source of the values | OD-W4-17 (founder round 20, D-4: the two-block shape; the owner confirmed the hours and days on 2026-11-24): 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday, for the whole pilot area, in minutes after local midnight in the zone of the property's market. The version is still created, approved by a second person and activated through the staff calls |
| Author / approver | Staff A / Staff B |

**`fulfillment.matching`** (with no active version no offer is made: candidate generation and `offerJob` route the request to manual dispatch, reason `NO_ACTIVE_POLICY`)

| Field | Value |
| --- | --- |
| Scope | `{}` |
| Body | `{"scope": {}, "values": {"offerExpiryMinutes": 120, "maxSimultaneousOffers": 1, "maxCandidatesTried": 3, "orderingRule": "EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED"}}` |
| Source of the values | OD-W4-02 A (one at a time, 2 hours, 3 candidates) and OD-W4-03 A (the one ordering rule `domains/marketplace-fulfillment/src/policies/matching.ts` accepts). Part 1 used `maxSimultaneousOffers` 2 for its race; this run uses the decided 1 (phase 10) |
| Author / approver | Staff A / Staff B |

**`fulfillment.eligibility-freshness`** (with no active version no offer, acceptance or assignment proceeds)

| Field | Value |
| --- | --- |
| Scope | `{}` |
| Body | `{"scope": {}, "values": {"eligibilityFindingMaxAgeSeconds": 300}}` |
| Source of the value | OD-W4-14 (5 minutes) |
| Author / approver | Staff A / Staff B |

**`trust-risk.technician-compliance`** stays as the Wave 3 run left it (B4); nothing is authored.

Then Staff A: `listPolicies` shows the four versions ACTIVE.

**Then the lead turns automatic matching on (FIX-FUL-009; founder round 20 D-7, lead-adopted; the owner's yes is the run's start).** Only now, with `fulfillment.matching` and `fulfillment.eligibility-freshness` both ACTIVE: set `FULFILLMENT_MATCHING_ENABLED` to `true` on Staging's `fixora-worker` for this session (the manifest `deploy/railway/staging.json` keeps `false`; the variable is restored at phase 12), and let the worker redeploy. Check its start line `fixora-worker started: outbox dispatcher running` now carries `fulfillment_matching: true` and its next `fulfillment-match-service-request` line is `fulfillment job run` (no `deferred`). The worker refuses the switch in production by design; this is Staging only. If the switch cannot be set or the worker does not come back, the run continues with matching staff-driven (phase 5, "Fallback").

### 3. A published result for the Homeowner (on Staging: needs R-1)

The booking route accepts only a case of the property in `CUSTOMER_DECISION` whose published result names a trade the reviewer chose (FIX-DIAG-010; `BOOKABLE_CASE_STATUSES` in `domains/marketplace-fulfillment/src/application/commands/request-commands.ts`). **Results published before FIX-DIAG-010 carry no trade and cannot be booked: conclude a new case for the run.** On Staging no case could get there before FIX-DIAG-009 (R-1); confirm it is switched on there (B2). Then the shortest legitimate path is the reviewer leg of [Diagnosis review](diagnosis-review.md), for a case **held for a person** (`NO_ACTIVE_SAFETY_POLICY`):

1. The Homeowner starts a **new** case on `/diagnose` for the same property (intake, consent, one short recording, submit) and keeps the case id. Do not reuse a case of an earlier run.
2. Wait a few minutes. The AI worker prepares the recording and moves the held case to review **by itself**; there is no staff call for it. `listHeldCases` is then empty and `routeHeldCaseToReview` is not needed.
3. Staff A: `listHumanReviewQueue`; keep the review id and the `case_version`. If the case is not there after ten minutes, stop: the lead reads the `fixora-ai-worker` log.
4. Staff A: `getDiagnosticEvidence`, `diagnosticId` (at least one verified, processed upload is needed, or the conclusion is refused `DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT`).
5. Staff A: `startHumanReview`, `reviewId`, body `{"expected_version": <case_version of the queue>}`: the version of the **case**, not of the review. The answer carries the next `case_version`.
6. Staff A: `concludeHeldCaseWithResult`, `reviewId`, body `{"expected_version": <case_version of the start's answer>, "recommendation_code": "<CODE>", "trade_code": "<TRADE>"}`, where `<CODE>` is the fixture code the lead names (capital letters and underscores; no digit, no figure, no do-it-yourself word) and `<TRADE>` is the trade the run books (B8: one of `HVAC`, `PLUMBING`, `ELECTRICAL`, already created). The reviewer names the bookable trade with the result (FIX-DIAG-010; founder round 20, D-2b): without it the result is published but **not bookable** (`FULFILLMENT_TRADE_NOT_BOOKABLE`), and the trade cannot be corrected afterwards, so run it with `--dry-run` first and read the body. Staging is not a release composition, so the approved-code list is not applied to this path. Then `getAITrace`, `diagnosticId`: `results[0].trade_code` is `<TRADE>`.
7. Homeowner: `/diagnose/result?case=<caseId>` shows "Your result". Keep the case id and the property id.

**Order:** run phase 3 before phase 2. The booking refusal of phase 1 needs this published result and no scheduling version, so record it now, then author the versions. If the versions already exist, the refusal is proved in CI only (Part 1 test 0); say so in the record.

### 4. The Homeowner books (FIX-FUL-006: on the screen)

**Before the booking, the Technician sets availability** (matching is automatic: the worker matches a booked request within about a minute, so the windows must already exist): **Availability** page, "Your windows", add one window (UTC) that covers, with at least two hours to spare in each, the homeowner windows booked in this run (request M's in phase 4; F's and R's too if phases 9 and 10 are run, each on another day). Then "Save availability"; the page says "Saved. Fixora confirmed it." Staff A reads `getTechnicianAvailability` to confirm. The page reads and saves through the technician's own routes (`getMyAvailability`, `setMyAvailability`; FIX-SUP-006), which the server answers only for the signed-in technician's own record.

1. On the result page (`/diagnose/result?case=<caseId>`), under "Booking", "Request a technician" is shown (the server's booking offer for this case). If it is not shown, check phase 2 (both `fulfillment.scheduling` and `fulfillment.booking-blocks` ACTIVE), phase 3 (the reviewer named `<TRADE>`, and `<TRADE>` is on `bookableTradeCodes`) and that the home has a market: a home saved before its ZIP code was covered has none, and gets one when the Homeowner saves its address again ("Change the address" on the home's page). The screen gives no reason by design.
2. Follow it. "When are you available?" lists the offered blocks, each as date, part of the day, hours and zone, for example "Thursday, November 26, morning, 8 AM to 12 PM, Central Time". Only blocks from one day ahead to fourteen days ahead are listed.
3. Tick one **morning** block of the **day on which phase 8 will be done** (the next working day is the natural choice), "Review request", then "Send request". The page moves to "Your request", "Looking for a technician". Keep the `request` id from the address.
4. Go back to the result page: "Your requests for this result" lists the request; its link opens the request page (`/diagnose/request?request=<id>`). The **Services** page (`/services`) and the **Calendar** page (`/calendar`) lead to it too.

There is no script fallback for this step: the staff script refuses `createServiceRequest` (a homeowner command, not a staff operation), and its allowlist is not changed. If the screen does not offer booking, stop and check the conditions of step 1.

This is request **M** (the main journey). Book **only M** now: with matching automatic, every booked request is offered within about a minute and its two-hour offer clock starts then, so request F (phase 9) is booked only after the Technician has accepted M, and request R (phase 10) after that. One result may be booked more than once (founder round 20, D-9).

### 5. Matching and the offer (the worker, automatically)

Matching is automatic (FIX-FUL-009): within about a minute of the booking (the jobs run every minute), the worker, as the registered matching job, starts matching, admits the eligible candidates ranked by the active matching version, and offers the first; **nobody at Fixora calls anything**. The technician's availability must be in place before the booking (phase 4), or the request goes to a person at once with `NO_ELIGIBLE_CANDIDATE` (blocked `AVAILABILITY`).

| Who | Call or screen | Parameters | Expected |
| --- | --- | --- | --- |
| worker | `fulfillment-match-service-request` (every minute) | | its line `fulfillment job run` with `failed` 0 and `done` 3 for M alone (start, candidates, first offer; another open request of the environment adds its own steps). If `fulfillment-dispatch-retry` ran in the same minute it may make the offer instead (its line `done` 1, the match line `superseded` 1): either is the expected automatic offer |
| Technician | **Job offers** page ("Refresh" reads at once) | | the M offer, "Open until" two hours on, or earlier: an offer ends right after the last moment at which a visit still fits the booked times |
| Staff A (a read) | `getMatchCandidates` | `requestId` = M | one candidate, the Technician, rank 1, `ELIGIBLE` |
| lead (read only) | the outbox rows of M | | `matching_started`, `match_candidates_generated`, `job_offered`, each with the actor id of `fulfillment.matching-job` |

**Fallback (switch off, or the worker cannot run):** Staff A drives the same commands by hand, as in Part 1: `startMatching` (`requestId` = M, body `{}`, request `MATCHING`), `generateMatchCandidates` (`routed_to` `OFFERING`, `admitted` 1), `getMatchCandidates`, `offerJob` (an `offer`, `OFFERED`, `expires_at` two hours on). With the switch on these calls are still allowed: whoever acts first wins, the other is refused or finds the work done, and exactly one offer exists (FIX-FUL-009 proves it); do not call them while the worker is matching unless it has visibly failed.

If the worker (or `generateMatchCandidates`) routes M to `MANUAL_DISPATCH` with `NO_ELIGIBLE_CANDIDATE`, the Technician is not a candidate: check B5 to B8 (trade and skill, zone ZIP, availability overlap); with `NO_ACTIVE_POLICY`, a version is missing (phase 2); with `NO_WINDOWS`, the booked times are over or missing, so book again for a later day. Eligibility is never relaxed to get past it: the request is then resolved by a person (`assignTechnician`, as in phase 9), and a new request is booked for the journey.

### 6. The Technician accepts (screen)

**Job offers** page: the offer appears (the page polls; "Refresh" reads at once), with "Area" and "Open until". Open it, press "Accept this job". The page says "Accepted. Fixora confirmed it." and "Your assignment". The Homeowner's request page moves to "A technician is assigned". An offer whose booked times ran out while it was open is refused as expired (`FULFILLMENT_OFFER_EXPIRED`).

### 7. Scheduling (screen; FIX-TECH-020, FIX-FUL-007)

The assigned Technician picks the 2-hour arrival window inside the homeowner's window and their own availability (OD-W4-04 A; `scheduleAppointment`, the technician's own route).

1. Technician: from the accepted offer, "Go to My jobs" (or **My jobs** in the header). The job card shows the area, the homeowner's window with the zone "Central Time (America/Chicago)" and "Not set yet.". Press "Set the visit time".
2. Choose the **Day** and the **Start of the arrival window** (the form offers only starts whose whole window fits; the end is the server's arrival length), check "Arrive between ...", press "Send this visit time". The page says "Visit time set. Fixora confirmed it."; "Open the appointment" shows "Confirmed." Keep the `appointmentId` from the address (`/schedule/<appointmentId>`).
3. Homeowner: the request page (from the result page's "Your requests for this result") says "Your appointment is scheduled" and shows the appointment card "Your appointment" with the window in the area's time zone (for example "... to 11:00 AM CST"), read from the request itself: no address needs to be handed over.

### 8. En route and arrived (screen; FIX-FUL-007)

**On the day of the visit, not before (G-FUL-007-1).** On an earlier day the appointment page shows no "I'm on my way"; look once on day one and note it as evidence. The server refuses the tap then (409 `FULFILLMENT_PRECONDITION_NOT_MET`, `VISIT_DAY_NOT_REACHED`). The day is the one of the area (Central Time), and the hour does not matter: it can be done before the arrival window.

The appointment page shows only the buttons the server allows: before en route "I'm on my way" and no "I've arrived".

Technician presses "I'm on my way" ("Marked en route. Fixora confirmed it."); the Homeowner's card turns to "Your technician is on the way" ("This is not live tracking."). Then, on the reloaded page, "I've arrived" ("Marked arrived. Fixora confirmed it."); the Homeowner sees "Your technician has arrived".

The server's refusal of arrived before en route (409 `FULFILLMENT_INVALID_STATE_TRANSITION`) cannot be sent from the screen, which never offers the button then, nor by the script (`markTechnicianArrived` is a technician's own step: `STAFF_OPERATION_NOT_ALLOWED`). On Staging the absent button is the evidence; the refusal itself is proven locally (FIX-VS-004 Part 2a, test "phases 4 to 8") and by Part 1 step 2f.

### 9. The forced-failure run (request F)

Forced without any code change, by the decided expiry: an offer nobody answers. Start it right after phase 6 (M accepted), so the two hours run alongside phases 7 and 8 and the Technician has only one open offer, F's, which they leave alone. **Decide first** whether the session can wait two hours; if not, use the alternative below instead of booking F this way.

| When | Who | Call or screen | Expected |
| --- | --- | --- | --- |
| right after phase 6 | Homeowner | book request **F** as in phase 4 (the result page, "Request a technician"), with the window of F's day that the phase 4 availability covers | request F, "Looking for a technician" |
| within about a minute | worker | job `fulfillment-match-service-request` (every minute) | an offer of F to the Technician, `expires_at` two hours on, as for M; nobody calls anything |
| same | Technician | Job offers page: the F offer is the only open offer; **do not open or answer it** from now until it expires | |
| `expires_at` + up to 1 minute | worker | job `fulfillment-expire-job-offers` (every minute) | offer `EXPIRED`; the Technician's offer page says "This offer has expired" |
| up to 1 minute later | worker | job `fulfillment-dispatch-retry` (every minute) | F `MANUAL_DISPATCH`, reason `CANDIDATES_EXHAUSTED` (the only candidate was tried; with more candidates the next is offered, up to the decided three, then `MAX_CANDIDATES_REACHED`). With the switch off, Staff A's `offerJob` (`requestId` = F, body `{}`) is the same step and answers the same |
| | Staff A | `listOpenDispatchExceptions` | F listed, state `MANUAL_DISPATCH`. The Homeowner's F page says "A person is looking at your request" |
| | Staff A | `assignTechnician`, `requestId` = F, body `{"assignee_technician_id": "<technicianId>"}` | 200, request `ASSIGNED`; eligibility is checked again, not waived. Assigning the technician whose offer expired is accepted (proven locally, FIX-VS-004 Part 2a test "phase 9"); a refusal on Staging is a finding: record the code. The Homeowner's F page says "A technician is assigned" |
| | Technician | **My jobs** | F is listed (a staff-assigned job has no offer: it appears only here); "Set the visit time" as in phase 7, with F's window |

Record actor, time and outcome of each row (checklist item 3). If the session cannot wait the two hours, the alternative is a request no technician can serve, as Part 1 test 5 does: instead of the F above, book a request (call it F; if an F was already booked and offered, book a NEW request F′ and leave F's offer to expire on its own, recorded) with a window on a day the Technician's availability does not cover, so the worker (or `generateMatchCandidates`) routes it to `MANUAL_DISPATCH`, `NO_ELIGIBLE_CANDIDATE` at once, then `listOpenDispatchExceptions` and `assignTechnician` as above (the visit cannot then be scheduled inside that window; the manual dispatch is still recorded). Do not use a declined offer or a staff block to force it. A suspension is not needed for F either: it is shown by phase 11, on its own request.

`escalateManualDispatch` (`requestId`, body `{"reason_code": "<one of the approved codes>"}`; the list is in `docs/runbooks/staff-script.md`) is the person's way to pull a request that is still matching or offering into manual dispatch; this run does not need it. It is refused from `ASSIGNED` and `SCHEDULED`: a request that already has a technician comes back to a person only through the takeover of phase 11.

### 10. Two simultaneous accepts (see R-6)

With one technician and the decided `maxSimultaneousOffers` 1, two technicians cannot race for one request on Staging. What can be shown: after phase 9's F is resolved, book a request **R** with a window inside the phase 4 availability on a day other than M's (so it cannot clash with M's appointment), let the worker offer it (as in phase 5), and have the Technician open the R offer in two tabs or devices and press "Accept this job" in both at the same moment. Expected: one assignment; both tabs settle on accepted (the second press is the same technician's replay, which writes nothing). Record honestly that this is one technician pressing twice, not two technicians competing. The two-technician race is proven server-side in Part 1 test 3 (three rounds, exactly one 200, the loser's offer `WITHDRAWN`, one `technician_assigned` event) and in the browser on the local stack by `tests/e2e/src/specs/tech-003-accept-decline.spec.ts`. Whether that suffices for the acceptance criterion "Two simultaneous accepts yield one assignment on Staging" is the owner's decision R-6.

### 11. The suspended technician and the staff takeover (GAP-1 and GAP-2, FIX-FUL-008; irreversible, runs last)

Founder round 17 decided both halves and FIX-FUL-008 built them. It needs a **second** synthetic technician of the company, active, eligible and covering the area (B12): the takeover hands the request to them. **If it is skipped, GAP-1 (the frozen suspended assignee) and GAP-2 (the staff takeover and reassignment) are unproven on Staging**: record them as shown only by the local proofs (Part 1 tests 6b and 6c, `tests/e2e/src/specs/ful-008-takeover.spec.ts` and the FIX-VS-004 Part 2a journey's test "phase 11: a suspended assignee"). Use a request **T** booked and scheduled like M (phases 4 to 7) with the first Technician (the one named at B12 to be suspended). The suspension is a real staff decision on a synthetic record and stays recorded (`SUSPENDED` to `ACTIVE` is not in the Supply transition table).

> **IRREVERSIBLE: no operation lifts a suspension today (OD-SUP-003-02); cleanup cannot restore this technician.** The technician suspended here (the first Technician, named at B12) is unusable on Staging for good. Run this phase only after phase 10, immediately before closing.

| Step | Who | Call or screen | Expected |
| --- | --- | --- | --- |
| Suspend (**IRREVERSIBLE**: no operation lifts a suspension today, OD-SUP-003-02; cleanup cannot restore this technician) | Staff A | `getTechnician` (`technicianId` of the technician named at B12 for suspension, never the second one), then `suspendTechnician`, `technicianId`, body `{"expected_version": n, "reason_code": "CREDENTIAL_EXPIRED"}` (or another code of the approved list, `docs/runbooks/staff-script.md`) | 200; within a minute the worker flags T (decision `ASSIGNED_TECHNICIAN_UNAVAILABLE`) |
| GAP-1 | Technician (suspended), in the technician app | open the T appointment page and reload it | the page shows the visit and "No change can be made from here.": no "I'm on my way", no reschedule, no cancel (the server lists no action). The staff script cannot send `markTechnicianEnRoute` (it answers `STAFF_OPERATION_NOT_ALLOWED`: a technician's own step), so the refusal is shown by the screen. If a button is still on an already-open page from before the suspension, pressing it is refused by the server with `403 FULFILLMENT_ACTOR_NOT_PERMITTED` (the same answer as any technician who is not on the visit; record what the page then shows) |
| Find it | Staff A | `listOpenDispatchExceptions` | T listed, state `SCHEDULED`, reason `TECHNICIAN_SUSPENDED`; note its `version` |
| Take over | Staff A, **signed in within the last 15 minutes** (a power action) | `takeOverServiceRequest`, `requestId` = T, body `{"expected_version": <version>, "reason_code": "ASSIGNED_TECHNICIAN_SUSPENDED"}` | 200: `request.state` `MANUAL_DISPATCH`, `ended_assignment.end_reason` `STAFF_TAKEOVER`, `cancelled_appointment_ids` the T visit. `AUTH_RECENT_SIGN_IN_REQUIRED`: sign in again. `VERSION_CONFLICT`: read the list again. `FULFILLMENT_PRECONDITION_NOT_MET` (`VISIT_UNDER_WAY`): the visit is already en route or arrived and the takeover is refused; end the visit with `endVisitUnderWay` (`docs/runbooks/staff-script.md`), then go on with Reassign |
| | Technician (suspended) | the T appointment page and My jobs | the visit is no longer theirs (refused); T is gone from My jobs |
| | Homeowner | the T request page | "A person is looking at your request" |
| Reassign | Staff A | `assignTechnician`, `requestId` = T, body `{"assignee_technician_id": "<the second technician>"}` | 200, request `ASSIGNED`; eligibility is checked again, never waived. The second technician finds T in My jobs and sets the visit time |

With automatic matching on (phase 2), the worker never touches T after the takeover: its jobs skip a request in `MANUAL_DISPATCH`, so the reassignment is the person's alone (FIX-FUL-009). Record actor, time and outcome of each row. Evidence: the audit row `service_request.take_over` (actor, reason, authority `dispatch.assign`, the ended assignment id) and the outbox rows `manual_dispatch_required` (with `assignment_end_reason` `STAFF_TAKEOVER`) and `appointment_cancelled` under the takeover's correlation id.

### 12. Closing

1. The lead sets `FULFILLMENT_MATCHING_ENABLED` back to `false` on Staging's `fixora-worker` (it then matches the manifest again; the start line says `fulfillment_matching: false`). Then, when no offer is open any more (an offer still open can no longer be accepted once `fulfillment.scheduling` is retired), Staff B retires the four Fulfillment fixture versions (`fulfillment.scheduling`, `fulfillment.booking-blocks`, `fulfillment.matching`, `fulfillment.eligibility-freshness`) and, unless another run follows, the six Wave 3 fixture versions: `retirePolicyVersion`, `versionId`, body `{"expected_version": n, "reason": "End of the FIX-VS-004 Staging run"}`. `listPolicies` shows none of them active; a booking is again refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`.
2. Nothing to do for the allowed origins (B3): the live variables equal `deploy/railway/staging.json`.
3. Sign out everywhere; `exit` every staff shell, which ends its session.
4. What stays, all synthetic and named so: requests M, F and R with their offers, assignments and appointments; the case and its review; the company, the technician, its records and its availability; the trade fixture rows of R-5. Nothing is deleted by hand (OD-W3-09 and the Wave 4 retention classes are unset). Checklist item 8 asks for cleanup: what cannot be removed through a route is recorded in the run record instead.

## Evidence the lead records

- The audit-file lines of every staff call (the Homeowner's and Technician's steps are on screens and leave no audit-file line; their correlation ids are in the API log).
- One correlation id per hop of request M through the API log, the audit row, the outbox row and, where a consumer exists, the worker's consumer line. The outbox event types per hop, as Part 1 test 7a reads them: booking `service_requested`; then, by the worker as `fulfillment.matching-job` (one correlation id per job run, not per request), `matching_started`, `match_candidates_generated`, `job_offered`; accept `job_accepted` and `technician_assigned`; schedule `appointment_scheduled`; en route `technician_en_route`; arrived `technician_arrived`. For F: `job_offer_expired` and `manual_dispatch_required`, then `technician_assigned` from the staff assignment, with the person's user id on the manual attempt. For T (phase 11): the takeover's `manual_dispatch_required` and `appointment_cancelled` under one correlation id. The FIX-VS-004 Part 2a journey prints the same table for the local run (one row per hop; a decline adds `job_declined`), so a Staging hop that differs from it is a finding.
- The fail-closed answers of phase 1, each with its correlation id.
- The jobs on their schedule (checklist item 5): the worker's lines for `fulfillment-expire-job-offers` (the F expiry), `fulfillment-match-service-request` and `fulfillment-dispatch-retry` (`fulfillment job run` with their counts while the switch is on; `deferred`, reason `MATCHING_SWITCHED_OFF`, before phase 2 and after phase 12) and `fulfillment-unfulfilled-request-escalation` (`deferred`, OD-W4-10), at one-minute intervals; the start lines with `fulfillment_matching` false, then true, then false; and the consumers over Staging Redis if any fires (the block consumer, if phase 0 ran). **Only Staging proves these**: the local journey runs the match, retry and expire jobs once each on demand and never runs `fulfillment-unfulfilled-request-escalation`, so no scheduled `fulfillment-*` log line, interval or `deferred` line, and no consumer over Redis, is exercised locally.
- The times of phase 0 and of the F expiry.
- The gaps for later waves, as the requirement asks: no notification of an offer or an arrival (Wave 7; OD-W4-07 in-app only), no payment (Wave 6), no service execution after arrival (Wave 5). GAP-1 and GAP-2 are built (FIX-FUL-008): record whether phase 11 ran or the local proofs stand for it.

The record goes into plan section 8 and the reconciliation that marks FIX-VS-004 DONE.

## Known limits of this run

- The staff side has no screen; it goes through the script (OD-W4-01 option A). The Operations dispatch workbench is Wave 8 (FIX-OPSW-006).
- Matching is automatic only on Staging and only for this session (the switch is on between phases 2 and 11); Production refuses it. The staff commands stay the fallback.
- No route lists eligibility blocks; phase 0 uses an id the lead reads from the database.
- The homeowner finds a request on its result page ("Your requests for this result"), on the **Services** page and, once a visit is set, on the **Calendar** page.
- No ETA, no location (OD-W4-05 and OD-W4-06 default to none); the cards say "This is not live tracking".
- The fixture versions carry decided values except the trade list, which is an opaque fixture code.

## Readiness

> **Owner decision 2026-11-24: Option A, build the missing pieces properly.** The journey must work through the real homeowner and technician screens, because the cofounder will test the product in the browser. The "option B" (script) routes in R-2 to R-4 below are withdrawn; the staff side stays on the audited script (OD-W4-01). The items were re-verified and the work is planned in `docs/execution/wave-4/exit-readiness-plan.md`, which also corrects this appendix: R-1 is a large build, not a switch; R-14 is wrong about `setTechnicianAvailability` (the real server refuses the technician, plan gap G-3); and the plan adds gaps this appendix missed (a technician has no list of assigned jobs; the two apps read `allowed_actions` in incompatible shapes; no screen or command creates trades or skills; the homeowner's selectable windows need a founder value). **Founder round 20 (2026-11-24) answered the plan:** the gaps are owned by Wave 4 rows 14 to 21: R-1 by FIX-DIAG-009 (the owner's Staging cue is given; it takes effect when the row merges); R-2 by FIX-DIAG-010 and FIX-FUL-006 (the reviewer names the trade; the homeowner picks a morning or afternoon block, OD-W4-17); R-3 by FIX-FUL-007 and FIX-TECH-020; R-4 by FIX-FUL-007; R-5 by FIX-SUP-006 (pilot trades HVAC, plumbing, electrical, created by staff, no SQL) and the technician's own availability (plan gap G-3) by FIX-SUP-006; R-6 answered (D-10: one technician pressing twice, recorded as a known limit); R-8 by FIX-FUL-008; R-9 by FIX-FUL-009 (matching automatic for the exit); R-10 by FIX-VS-004 Part 2a. This sheet is rewritten for the screens when those rows merge.

State of `main` at `04f36b36` (2026-11-24), read from the repository only; Staging facts are the lead's read-only checks of 2026-11-24 11:18 UTC. Kinds: BUILD (code missing), CONFIG (a variable or deployment change), DECISION (the owner decides), DATA (set up on Staging in the session), NONE NEEDED.

| # | Item | Kind | Evidence | What closes it |
| --- | --- | --- | --- | --- |
| R-1 | **No case can reach a bookable result on Staging.** The booking route refuses any case not in `PRELIMINARY_RESULT_READY` or `CUSTOMER_DECISION` with `FULFILLMENT_TRADE_NOT_BOOKABLE`. Case `c159d494` was submitted and held with no active safety policy, and stays `SUBMITTED` because the orchestrator consumes no queue; the held-case route refuses `SUBMITTED` (`DIAGNOSIS_INVALID_STATE_TRANSITION`), so the reviewer leg cannot run, and no verified, processed upload exists for the evidence floor | BUILD + DECISION | `apps/api/src/routes/fulfillment.ts:404-408`; `request-commands.ts:62-65`; `docs/runbooks/diagnosis-slice.md:23,70`; `docs/runbooks/diagnosis-review.md` step 2; `platform/queues/src/topology.ts:26` (`EVENT_QUEUE_ROUTES` empty) | Switch the Diagnosis orchestrator and media processing on for Staging (FIX-DIAG-007 D-13 says switch-on is an owner item; the code route is not in place), then the phase 3 reviewer leg. Medium. The owner decides the switch-on; the lead names the fixture recommendation code. Confirm with the Diagnosis owner what exactly is missing |
| R-2 | **The homeowner booking action is dark.** The result screen shows "Request a technician" only when the result answer carries `booking_offer`; no server code sends it (FIX-HO-008 hand-off H-1), and Diagnosis carries no trade to put in it. The script refuses `createServiceRequest` | BUILD + DECISION | `apps/homeowner/src/components/booking/booking-entry.tsx:18`; `docs/implementation/FIX-HO-008-plan.md:20,87`; no `booking_offer` under `apps/api` or `domains`; `request-commands.ts:54-60` | (A) Build H-1: an additive `booking_offer` on `GetPreliminaryResult` (served zone, bookable trade, active scheduling policy, allowed windows) plus a decision on where the trade comes from. Medium to large. (B) Add `createServiceRequest` to the script's named mutations as the Homeowner's own step, like the technician profile steps (#382). Small (half a day with tests and this sheet). B leaves the booking step outside the browser, against the criterion "Staging run passes in both browsers": the owner decides whether B is acceptable for Part 2 with the gap recorded. Recommendation: B for this run, A before invited homeowners |
| R-3 | **No screen schedules the appointment.** The technician application calls only reschedule and cancel; `scheduleAppointment` is on no screen, and the script refuses it | BUILD + DECISION | `apps/technician/src/lib/appointment-actions.ts:23-26`; `docs/implementation/FIX-TECH-004-plan.md:24`; `docs/implementation/FIX-TECH-003-plan.md:28` | (A) A schedule action on the assignment or offer page. Small to medium. (B) Add `scheduleAppointment` to the script as the Technician's own step. Small. Same decision as R-2 |
| R-4 | **En route and arrived never show.** The buttons render only from a server `allowed_actions` list the server does not send (FIX-TECH-005 hand-off H2); the script refuses both marks. The homeowner card (FIX-HO-010) works if the marks are sent | BUILD + DECISION | `apps/technician/src/components/appointment-detail.tsx:764-781`; `docs/implementation/FIX-TECH-005-plan.md:25,54` | (A) The server states `allowed_actions` on the appointment answer (contract and Fulfillment change, also unlocks reschedule and cancel). Medium. (B) Script the two marks as the Technician's own steps. Small. Same decision as R-2 |
| R-5 | **Closed by FIX-SUP-006 when it merges: staff create the trades and skills and revise an active technician's skills through `/api/v1/manage/` (B8 in detail); no SQL.** As found: **No trade and no skill exist, so the technician can never be a candidate or be assigned.** `supply.trades` and `supply.skills` have no seed and no route creates them; the pool finds no technician for an unknown trade, so `generateMatchCandidates` routes to `NO_ELIGIBLE_CANDIDATE` and `assignTechnician` answers `FULFILLMENT_ELIGIBILITY_UNDETERMINED`; a technician without a skill of the trade is blocked `TRADE`. The technician is `ACTIVE`, so `assignTechnicianSkills` is refused `SUPPLY_SKILLS_LOCKED`. Part 1 seeds these three rows by SQL | DECISION + DATA (or BUILD) | `platform/database/migrations/0029_supply-foundation.sql:37,45`; `docs/implementation/FIX-CON-007-plan.md:15`; `domains/marketplace-supply/src/application/queries/facade.ts:103-120`; `apps/api/src/composition/fulfillment.ts:140,158-174`; `offer-commands.ts:158`; `contracts/api/openapi.yaml:10912`; `vs-004-book-match-dispatch.integration.test.ts:269,512-521` | (A) The owner authorises a one-off, recorded write of three reference rows on Staging (trade `<TRADE>`, one skill of it, the technician's skill), the lead's SQL reviewed first. Fastest. (B) A reference-data path: a fixture-only seed or a staff operation for trades and skills, and a technician onboarded again with the skill set before review. Medium, plus a second Wave 3 onboarding. The trade list itself stays the founder's (OD-W2-03); only an opaque fixture code is used either way |
| R-6 | **Two technicians cannot race on Staging.** The decided `maxSimultaneousOffers` is 1 and there is one technician. A real race needs a second ACTIVE technician (a second Wave 3 onboarding, plus R-5 for its skill) and a fixture matching version allowing 2 open offers | DECISION | `docs/execution/wave-4/founder-decisions-needed.md:36`; Part 1 test 3 (`vs-004-book-match-dispatch.integration.test.ts:1208-1282`); `tests/e2e/src/specs/tech-003-accept-decline.spec.ts` | Options: (A) accept phase 10 (one technician pressing twice) plus the Part 1 and TECH-003 proofs as the evidence; (B) onboard a second technician and author a fixture `maxSimultaneousOffers` 2 version at a narrower scope for one request. Recommendation A, recorded as a gap |
| R-7 | **Order against the Wave 3 block.** The block lands within about an hour of 2026-11-25 00:00 UTC; while it stands the technician is not eligible and open offers are withdrawn | DECISION (timing) | lead's Staging facts; consumer `fulfillment.eligibility-block-created` (`domains/marketplace-fulfillment/src/application/commands/consumers.ts:45`) | Phase 0: end before 23:30 UTC, or start after the block exists and clear it first |
| R-8 | **GAP-1 and GAP-2 are decided (round 17) and not built.** Both `test.fails` pins are still on `main`; no requirement owns the build (FIX-SVC-005 still calls it open input; OD-SVC-003-01 is a further dependency of GAP-2) | NONE NEEDED for this run (record only); DECISION to schedule the build | `vs-004-book-match-dispatch.integration.test.ts:1647,1664`; `docs/01-business/founder-decisions/founder-round-17.md:36-40`; `docs/requirements/wave-5/FIX-SVC-005.md:39`; `docs/execution/wave-5/founder-decisions-needed.md:18,199` | Checklist item 6 asks that the gaps be "answered by the lead and, if fixed, the two `test.fails` become matrix rows": answered, not fixed. The forced-failure run uses expiry or no-eligible, as plan section 7 says. Not an exit blocker; record it. The owner places the build (recommend a small Fulfillment requirement before Wave 5 work orders) |
| R-8 (update 2026-11-24) | **Built by FIX-FUL-008** (branch `req/FIX-FUL-008-gap1-gap2`): the two pins are ordinary rows (Part 1 tests 6b and 6c), the takeover is `takeOverServiceRequest` (phase 11) | NONE NEEDED | `docs/implementation/FIX-FUL-008-plan.md` | Phase 11 is optional on Staging; the forced-failure run (phase 9) still uses expiry or no-eligible |
| R-9 | **Closed by FIX-FUL-009 when it merges: the worker matches by itself behind the switch `FULFILLMENT_MATCHING_ENABLED` (off by default, `false` in both manifests, refused in production), turned on for the session at the end of phase 2.** As found: `FULFILLMENT_MATCHING_WIRED` was false and not a variable; the worker composed the fail-closed pool, so its two matching jobs logged `deferred` | CONFIG (the lead, at the owner's yes, phase 2) | `apps/worker/src/fulfillment-config.ts` (`fulfillmentMatchingSection`); `apps/worker/src/fulfillment-composition.ts` (`composeFulfillmentPorts`; byte-identical to `apps/api/src/composition/fulfillment.ts`); `apps/api/src/fulfillment-automatic-matching.integration.test.ts` | The journey runs with matching automatic (phase 5); `startMatching`, `generateMatchCandidates`, `offerJob` stay the staff fallback |
| R-10 | **No browser-level Part 2 test of this journey exists**, local or Staging | NONE NEEDED by the sources; recommended | `tests/e2e/src/specs/` holds `vs-001-slice` and `vs-003-onboarding`, none for VS-004; requirement: "Part 2, browser and Staging: homeowner and technician browsers on Staging complete the journey" and criterion "Staging run passes in both browsers" (`docs/requirements/wave-4/FIX-VS-004.md:32,76`); plan section 8 item 2 asks for the Staging browsers; plan D-1 rejected Playwright only for Part 1. FIX-VS-003's local Part 2a came from its own plan addendum (`docs/implementation/FIX-VS-003-plan.md:80-99`) | Not required before the Staging run. Once R-1 to R-5 are closed, a local Playwright journey (as `vs-003-onboarding.spec.ts`) would have caught R-2 to R-4 and is recommended: medium (about a day, reusing `apps/api/src/test-support/e2e-fulfillment.ts`) |
| R-11 | **Decided and open values.** Decided: OD-W4-02 (2 h, 1 at a time, 3 tried), OD-W4-03 (the ordering rule), OD-W4-04 (2 h window, 1 to 14 days, 2 reschedules), OD-W4-14 (300 s), OD-W4-11 (technician sets availability), OD-W4-12 A as a rule. Open: the concrete trade list (OD-W2-03, read by OD-W4-12), OD-W4-05 to 10 (location, ETA, notification, booking terms, address exposure, cancellation; OD-W4-10 decided only for GAP-1 and GAP-2) | NONE NEEDED | `docs/execution/wave-4/founder-decisions-needed.md:36,46,56,106,117,127,147,195-202` | Phase 2 uses the decided numbers and one opaque fixture trade code |
| R-12 | **Technician availability and zone.** Availability is unknown; the zone must match the property ZIP | DATA | B6, B7; Supply's coverage rule `domains/marketplace-supply/src/domain/state-machines/service-area-coverage.ts` | Set in phase 4, before the first booking, on the Availability page (covering the M, F and R windows); the zone checked at B6 |
| R-13 | **The temporary console origin is live and not in the manifest** | CONFIG (the lead, at the owner's yes) | `deploy/railway/staging.json:337` | Kept for the session; removed at phase 12 |
| R-14 | **Operations the journey needs that the script refuses** (`STAFF_OPERATION_NOT_ALLOWED`: not under `/api/v1/manage/` and not a read): `createServiceRequest`, `scheduleAppointment`, `markTechnicianEnRoute`, `markTechnicianArrived`; and, with a screen already, `acceptJobOffer`, `declineJobOffer`, `setTechnicianAvailability` (corrected by FIX-SUP-006: the technician's screen now calls `setMyAvailability`, the technician's own route; `setTechnicianAvailability` is the administrator's), `setContractorServiceZones` | see R-2 to R-4 | `scripts/staff/staff-call.mjs:63-84,145-157`; `node scripts/staff/staff-call.mjs describe <operation>` | The first four only through R-2 to R-4; the last four are screen steps. **Update 2026-11-24 (FIX-VS-004 Part 2a): closed.** All eight are screen steps on `main` (booking, Set the visit time, the two marks, accept, decline, the technician's own `setMyAvailability`; `setContractorServiceZones` on the contractor app's zone screen), and every staff operation this sheet names is allowed by the script (`isAllowed` read against the committed contract index) |

### State proven on the local stack (FIX-VS-004 Part 2a, 2026-11-24)

The journey `tests/e2e/src/specs/vs-004-book-match-dispatch.spec.ts` ("FIX-VS-004 Part 2a: book, match and dispatch in two browsers, local stack") walks this sheet's phases through the real homeowner and technician screens and the real staff routes, with no mocked server (the scan `scripts/exit-journey-no-mock.test.mjs` enforces it for every `vs-*` spec). Its named stand-ins are listed in its header: the processed upload row and one pipeline step of the case, the Wave 3 onboarding outcome of its two technicians (the onboarding itself is `vs-003-onboarding.spec.ts`), the control server's fixture policy versions (compliance, freshness, scheduling, booking blocks; the matching version goes through the real phase 2 routes), each worker job run once on demand (optionally later than the wall clock, for the two-hour expiry), and the worker's Fulfillment consumers fed in process for the suspension. Test names below are the journey's `test(...)` titles, shortened to their first words.

| # | State after Part 2a | Evidence (journey test) | What is left for Staging |
| --- | --- | --- | --- |
| R-1 | **Proven locally with the stand-in**: a held case concluded through the real reviewer routes with the trade (FIX-DIAG-010), the result page shows it | "phase 3 then phase 1" | FIX-DIAG-009 switched on Staging (owner cue D-3) and a new case processed there; not provable locally |
| R-2 | **Closed**: no "Request a technician" and "Requests are not available for this result" while no version is active (the booking call refused 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`); with the versions, a morning or afternoon block in Central Time is booked on the screen and the request is listed on the result | "phase 3 then phase 1", "phases 4 to 8" | the versions entered on Staging (phase 2) |
| R-3 | **Closed**: My jobs lists offer-born and staff-assigned jobs; Set the visit time creates the appointment; the Homeowner sees it from the request, in the area's zone on a device in another zone | "phases 4 to 8", "phase 5 fallback", "phase 9", "phase 11" | none |
| R-4 | **Closed**: the buttons follow the server's allowed actions ("I'm on my way" only, then "I've arrived"); arrived before en route refused 409; the Homeowner sees "on the way" and "arrived" | "phases 4 to 8" | none |
| R-5 | **Closed**: staff `createTrade`, `createSkill`, `reviseTechnicianSkills` (independent staff, reason), the company's `assignTechnicianSkills` refused `SUPPLY_SKILLS_LOCKED`; the B5 to B7 staff reads answer | "B5 to B8" | the codes entered on Staging (B8) |
| R-6 | **Decided (D-10) and shown**: one technician pressing Accept in two tabs at once gives one assignment and both tabs say accepted | "phase 10" | the same press on Staging |
| R-7 | Not applicable locally (Staging timing) | | phase 0 at the run |
| R-8 | **Closed (FIX-FUL-008)**: the suspended assignee sees "No change can be made from here.", a press is refused 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`, the request is listed `SCHEDULED`/`TECHNICIAN_SUSPENDED`, the takeover ends the assignment and cancels the visit, the other technician is assigned and sets the visit time | "phase 11" | a second active technician on Staging, else phase 11 stays local (no operation lifts a suspension) |
| R-9 | **Closed in code; proven with the stand-in schedule**: the worker's matching job offers a booked request with nobody calling anything; the expiry and retry jobs expire each offer, offer the next candidate and then route to a person (`CANDIDATES_EXHAUSTED`); staff assign the technician whose offer expired; the staff fallback (`startMatching`, `generateMatchCandidates`, `offerJob`) and a decline followed by a second offer | "phases 4 to 8", "phase 5 fallback", "phase 9" | the switch on Staging (phase 2); the jobs on their one-minute schedule and their `fulfillment job run` / `deferred` log lines; `fulfillment-unfulfilled-request-escalation` (never run locally; `deferred`, OD-W4-10); the consumers over Staging Redis |
| R-10 | **Closed** by the journey and the scan | all eight tests; `scripts/exit-journey-no-mock.test.mjs` | none |
| R-11 | The booking-block hours are decided: the owner confirmed OD-W4-17 on 2026-11-24 (8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday, the whole pilot area); the local run uses those values as fixture data | "phase 2" | the version created, approved by a second person and activated through the staff calls (phase 2) |
| R-12 | Shown locally: availability saved on the technician's page, the zone reads answer | "B5 to B8" | the Staging data at B6 and B7 |
| R-13 | Not applicable locally (Staging variable) | | removed at phase 12 |
| R-14 | **Closed** (see the row's update) | all eight tests | none |

