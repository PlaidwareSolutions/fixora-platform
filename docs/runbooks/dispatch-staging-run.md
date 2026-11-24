# The dispatch run on Staging (FIX-VS-004 Part 2 run sheet)

**Owner:** marketplace-fulfillment (FIX-VS-004). **Plan:** `docs/implementation/FIX-VS-004-plan.md` sections 4, 7 and 8. **Tool:** [Staff script](staff-script.md). **Related:** [Onboarding run on Staging](onboarding-staging-run.md), [Diagnosis review](diagnosis-review.md), [Staff second factor](staff-second-factor.md). **Server-side proof it follows:** `apps/api/src/vs-004-book-match-dispatch.integration.test.ts` (Part 1, #361).

> **Status on 2026-11-24: not runnable end to end.** Five items in the [Readiness](#readiness) appendix stop the journey before an offer can be accepted on Staging: no case can reach a bookable result (R-1), the homeowner booking action is dark (R-2), the trade catalogue and the technician's skill do not exist (R-5), and scheduling, en route and arrived have no working screen (R-3, R-4). Each step below says which item blocks it. Read the appendix first; the sheet is written for the session that runs once those items are closed.

One joint session of about two and a half hours, the owner and the lead engineer. The length is set by the decided offer expiry (2 hours, OD-W4-02): the forced-failure request is offered early and left unanswered while the main journey runs. It proves the Wave 4 exit gate on Staging: a homeowner books from a published result, the request is matched and offered, the technician accepts, schedules, goes en route and arrives in the browsers, and a second request that automation cannot place reaches a person who resolves it. Every identity, property, case and company in it is synthetic.

## Who does what

- **The owner** signs in as each person, reads sign-in codes and authenticator codes, pastes each session into their own terminal, presses every button on the homeowner and technician screens, and runs every `staff-call` command. No session, code or one-time link is pasted into chat.
- **The lead engineer** hands over each command with its ids filled in, reads Staging's logs and database (read-only) for the evidence and for the one id no route lists (an eligibility block), changes the one Staging variable below at the owner's yes, and writes the run record.

## The people

| Name here | Identity | Used for |
| --- | --- | --- |
| Staff A | the first staff identity (`platform_admin`, authenticator enrolled) | authors the policy versions; the dispatch operations; the case review |
| Staff B | the second staff identity (`platform_admin`, authenticator enrolled) | approves and activates the policy versions; clears a block; retires the versions |
| Homeowner | the synthetic homeowner of the Wave 2 proof (`kfnawaz+fx…`) | books and follows the visit in the homeowner application |
| Technician | the synthetic technician of the Wave 3 proof (status `ACTIVE`) | sets availability, accepts, schedules, goes en route and arrives in the technician application |
| Administrator | the synthetic company administrator of the Wave 3 proof | checks the company's service zone in the contractor application (only if step B5 finds it missing) |

Browsers: one profile (or window) per person. Staff A and Staff B use the Operations console run locally at `https://localhost:3003` only to sign in and copy their session; the Homeowner uses `fixora-staging-homeowner.nawazcoded.me`; the Technician uses `fixora-staging-technician.nawazcoded.me` (a second tab or device of the same technician for phase 10); the Administrator uses `fixora-staging-contractor.nawazcoded.me`. The homeowner's Wave 2 password was discarded: sign in by email code (or reset the password on the sign-in page). Approving, activating, retiring and clearing a block each need a staff sign-in within the last 15 minutes: sign in again when the API answers `AUTH_RECENT_SIGN_IN_REQUIRED`.

Every staff command below is `FIXORA_STAFF_SESSION="$S" node scripts/staff/staff-call.mjs call <operation> --environment staging ...`, in the signed-in person's own terminal with their own `--audit-file` (for example `~/.local/state/fixora-staff/run-vs004-staff-a.jsonl`). `describe <operation>` prints the parameters and the body. Each answer carries the `version` the next call on the same record needs, and the correlation id the evidence needs.

## Before the session

| # | Precondition | How to check |
| --- | --- | --- |
| B1 | Readiness items R-1 to R-5 closed, and the owner's answers to R-6 (race) and R-7 (order against the Wave 3 block) recorded | the Readiness appendix; the merged pull requests |
| B2 | `main` is green, the last smoke passed on Staging, and the deployed `fixora-api` and `fixora-worker` run the commit that closed R-1 to R-5 | `node scripts/railway/smoke.mjs --environment staging`; the deployment list (never curl the site: it sits behind Cloudflare Access) |
| B3 | `https://localhost:3003` is in the Staging API's allowed origins for this session only (it is still there from the Wave 3 run; the manifest `deploy/railway/staging.json` does not list it). The owner's yes covers this session; it is removed at phase 11 | the lead reads the live variable |
| B4 | The Wave 3 fixture versions are still ACTIVE: the five `supply.onboarding.<step>.staff-attestation` and `trust-risk.technician-compliance` (requiring `FIXTURE_TRADE_LICENCE` and `FIXTURE_LIABILITY_RECORD`). The compliance version must stay active for the whole run, or every technician is refused (`NO_ACTIVE_REQUIREMENTS`) | Staff A: `listPolicies` |
| B5 | The technician is eligible: status `ACTIVE`, both required records `VERIFIED`, no block | Staff A: `getTechnicianEligibility`, `technicianId` |
| B6 | The company's service zone covers the homeowner property's ZIP code (77406 or 77407). Matching compares the zone's ZIP with the request's ZIP, or the zone's region with the request's region (`apps/api/src/composition/fulfillment.ts` lines 101 to 124) | Staff A: `getTechnicianServiceZones` (`technicianId`) and `getContractorServiceZones` (`contractorId`); the property's ZIP: Homeowner session `getProperty` (`propertyId`) or the property screen. Confirm at the step |
| B7 | The technician has no availability window yet, or only windows the lead has read. Matching refuses a technician with none (block `AVAILABILITY`) and ranks by the overlap of their windows with the homeowner's. The technician sets them on the Availability page (FIX-SUP-006: the technician's own routes `getMyAvailability` and `setMyAvailability`; the company's administrator only reads it; the staff fallback write is `overrideTechnicianAvailability` under `/manage`, used only if the page cannot be) | Staff A: `getTechnicianAvailability`, `technicianId` |
| B8 | The pilot trades and their first skills exist as data, entered by staff (FIX-SUP-006; founder round 20, D-2a; no SQL, no seed), and the technician holds the skill of the trade the run books, set by an independent staff member (phase B8 below). Below, `<TRADE>` is the trade the run books, one of `HVAC`, `PLUMBING`, `ELECTRICAL` | Staff A: `listTradesWithSkills`; `getTechnicianSkills`, `technicianId` |
| B9 | The order against the Wave 3 block is fixed (phase 0) | the clock: the record `FIXTURE_SHORT_LIVED` expires at 2026-11-25 00:00 UTC |
| B10 | Each terminal: `read -rs S`, paste the session cookie, Enter. Staff A, Staff B and (only if R-2 to R-4 are closed by the script route) the Homeowner and the Technician each use their own terminal and their own `--audit-file` | as in [Staff script](staff-script.md) "Before a run" |

### B8 in detail: trades, skills and the technician's skill (Staff A, then Staff B; FIX-SUP-006)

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

### 0. The order against the Wave 3 block

`FIXTURE_SHORT_LIVED` expires at **2026-11-25 00:00 UTC**; within about an hour the system places an eligibility block on the technician. From then until a staff member clears it the technician is not eligible: matching skips them, an open offer is withdrawn by the worker (consumer `fulfillment.eligibility-block-created`) and an accept is refused (`FULFILLMENT_NOT_ELIGIBLE`).

- **Session ends before 23:30 UTC on 2026-11-24:** skip this phase; the block leg of the Wave 3 run happens after the session, as its own five-minute sitting. The phase 9 offer, made about two hours before the end, must not still be open at 00:00 UTC.
- **Session starts after the block exists (from about 01:00 UTC on 2026-11-25):** clear it first. No route lists blocks, so the lead reads the block id from Staging's database (read-only) and hands it over. Staff B (fresh sign-in): `overrideEligibilityBlock`, `blockId`, body `{"clear_reason_code": "MANUAL_STAFF_CLEAR", "reason": "Fixture block of the FIX-VS-003 Staging run"}`. Staff A: `getTechnicianEligibility` is eligible again. This also closes the Wave 3 fallback leg; record both times.
- **Never** start the main journey between 23:30 UTC and the block's clearance.

### 1. Fail closed first (Staff A, then the Homeowner)

Nothing for Wave 4 is prepared yet, so Staging must refuse. Record each answer with its correlation id.

| Who | Check | Expected |
| --- | --- | --- |
| Staff A | `listPolicies` | no active version of `fulfillment.scheduling`, `fulfillment.booking-blocks`, `fulfillment.matching` or `fulfillment.eligibility-freshness` |
| Homeowner | the result page of phase 3 | no "Request a technician" (the booking offer is null while no scheduling or booking-blocks version is active: FIX-FUL-006) |
| Staff A | `listOpenDispatchExceptions` | no entry for this run's homeowner (earlier synthetic entries, if any, are noted, not touched) |
| Homeowner | book from the published result of phase 3 (the screen of phase 4, or the call of phase 4 when R-2 is closed by the script route) | refused 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`; nothing is created. **This refusal needs the published result first, with its trade**: a case that is not ready, or whose result names no trade, is refused earlier with `FULFILLMENT_TRADE_NOT_BOOKABLE` (the booking route, `apps/api/src/routes/fulfillment.ts`), so this row runs after phase 3 |
| Technician | Job offers page | "No offers right now" |

Do not call `startMatching`, `generateMatchCandidates` or `offerJob` while no policy is active: those do not refuse, they route the request to manual dispatch (`NO_ACTIVE_POLICY`) and write.

### 2. The fixture policy versions (Staff A authors, Staff B approves and activates)

Run after phase 3 and the booking refusal (see the order note at the end of phase 3).

For each table: Staff A `createPolicyVersion` (`policyName`, the body shown), keep `data` id and version; Staff A `validatePolicyVersion` (`versionId`, body `{"expected_version": n}`); Staff B `approvePolicyVersion` (`versionId`, body `{"expected_version": n, "reason": "Fixture for the FIX-VS-004 Staging run"}`); Staff B `activatePolicyVersion` (`versionId`, same body shape). The author cannot approve on Staging.

Every number in the `fulfillment.scheduling`, `fulfillment.matching` and `fulfillment.eligibility-freshness` tables is the founder's decided value (round 12). The `fulfillment.booking-blocks` table is not: it holds the owner-accepted starting values (see its heading). The versions are still labelled fixtures, because no production version exists and these are retired at phase 11 (plan sections 5 and 8 item 1). The only value that is not decided is the trade list (OD-W2-03 and OD-W4-12): it holds the opaque fixture code `<TRADE>` of R-5, and nothing else.

**`fulfillment.scheduling`** (owner `marketplace-fulfillment`; with no active version every booking is refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`)

| Field | Value |
| --- | --- |
| Scope | `{}` (global; the request's own geography resolves to it, as in Part 1) |
| Body | `{"scope": {}, "values": {"bookableTradeCodes": ["<TRADE>"], "arrivalWindowMinutes": 120, "leadDays": 1, "horizonDays": 14, "maxReschedulesPerSide": 2}}` |
| Source of the values | OD-W4-04 A (2-hour arrival window, 1 to 14 days ahead, two reschedules per side); the trade list a fixture |
| Author / approver | Staff A / Staff B |

**`fulfillment.booking-blocks`: starting values (OD-W4-17), not decided; the owner confirms them before activation** (FIX-FUL-006; owner `marketplace-fulfillment`; with no active version no booking offer is shown and every booking is refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`). Staff B activates this version only after the owner has confirmed the hours and days.

| Field | Value |
| --- | --- |
| Scope | `{}` (global; a region-scoped version may later carry other hours) |
| Body | `{"scope": {}, "values": {"morningStartMinute": 480, "morningEndMinute": 720, "afternoonStartMinute": 720, "afternoonEndMinute": 1020, "offeredWeekdays": ["MON", "TUE", "WED", "THU", "FRI", "SAT"]}}` |
| Source of the values | OD-W4-17 (founder round 20, D-4): the two-block shape is decided; these are the owner-accepted **starting values** (8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday), in minutes after local midnight in the zone of the property's market. **Starting values, not confirmed hours:** the lead confirms the exact hours and days with the owner before real homeowners book |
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

### 3. A published result for the Homeowner (BLOCKED: R-1)

The booking route accepts only a case of the property in `CUSTOMER_DECISION` whose published result names a trade the reviewer chose (FIX-DIAG-010; `BOOKABLE_CASE_STATUSES` in `domains/marketplace-fulfillment/src/application/commands/request-commands.ts`). **Results published before FIX-DIAG-010 carry no trade and cannot be booked: conclude a new case for the run.** On Staging no case can get there today (R-1). Once R-1 is closed, the shortest legitimate path is the reviewer leg of [Diagnosis review](diagnosis-review.md), for a case **held for a person** (`NO_ACTIVE_SAFETY_POLICY`):

1. Staff A: `getDiagnosticCase` on case `c159d494-1458-4fa8-89e9-cbf23007bb63` (Homeowner session, or the Homeowner's status screen). If it still sits in `SUBMITTED`, it cannot be routed (`DIAGNOSIS_INVALID_STATE_TRANSITION`); the Homeowner starts a new case on `/diagnose` for the same property (intake, consent, one short recording, submit), exactly as the Wave 2 journey did. Confirm at the step which case is used.
2. Staff A: `listHeldCases`; the case is listed with its version and a reason.
3. Staff A: `routeHeldCaseToReview`, `diagnosticId`, body `{"expected_version": n}`.
4. Staff A: `listHumanReviewQueue`; keep the review id. `getDiagnosticEvidence`, `diagnosticId` (at least one verified, processed upload is needed, or the conclusion is refused `DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT`).
5. Staff A: `startHumanReview`, `reviewId`, body `{"expected_version": n}`.
6. Staff A: `concludeHeldCaseWithResult`, `reviewId`, body `{"expected_version": n, "recommendation_code": "<CODE>", "trade_code": "<TRADE>"}`, where `<CODE>` is the fixture code the lead names (no vocabulary exists; no figure, no do-it-yourself word) and `<TRADE>` is the trade the run books (B8: one of `HVAC`, `PLUMBING`, `ELECTRICAL`, already created). The reviewer names the bookable trade with the result (FIX-DIAG-010; founder round 20, D-2b): without it the result is published but **not bookable** (`FULFILLMENT_TRADE_NOT_BOOKABLE`), and the trade cannot be corrected afterwards, so run it with `--dry-run` first and read the body. Staging is not a release composition, so the approved-code list is not applied to this path. Then `getAITrace`, `diagnosticId`: `results[0].trade_code` is `<TRADE>`.
7. Homeowner: `/diagnose/result?case=<caseId>` shows "Your result". Keep the case id and the property id.

**Order:** run phase 3 before phase 2. The booking refusal of phase 1 needs this published result and no scheduling version, so record it now, then author the versions. If the versions already exist, the refusal is proved in CI only (Part 1 test 0); say so in the record.

### 4. The Homeowner books (FIX-FUL-006: on the screen)

1. On the result page (`/diagnose/result?case=<caseId>`), under "Booking", "Request a technician" is shown (the server's booking offer for this case). If it is not shown, check phase 2 (both `fulfillment.scheduling` and `fulfillment.booking-blocks` ACTIVE), phase 3 (the reviewer named `<TRADE>`, and `<TRADE>` is on `bookableTradeCodes`) and that the property's ZIP is in a service region of the market (the zone comes from the market): the screen gives no reason by design.
2. Follow it. "When are you available?" lists the offered blocks, each as date, part of the day, hours and zone, for example "Thursday, November 26, morning, 8 AM to 12 PM, Central Time". Only blocks from one day ahead to fourteen days ahead are listed.
3. Tick one **morning** block, "Review request", then "Send request". The page moves to "Your request", "Looking for a technician". Keep the `request` id from the address.
4. Go back to the result page: "Your requests for this result" lists the request; its link opens the tracking page (`/diagnose/request?request=<id>`).

There is no script fallback for this step: the staff script refuses `createServiceRequest` (a homeowner command, not a staff operation), and its allowlist is not changed. If the screen does not offer booking, stop and check the conditions of step 1.

This is request **M** (the main journey). Book request **F** (the forced-failure run) the same way at once, with a block on another day; it is used in phase 9. One result may be booked more than once (founder round 20, D-9).

### 5. Matching and the offer (Staff A; BLOCKED: R-5)

`FULFILLMENT_MATCHING_WIRED` is `false` in code (`apps/worker/src/fulfillment-config.ts` line 43; no Staging variable exists), so the worker's matching jobs log `fulfillment job deferred` with `ELIGIBILITY_ASSEMBLY_NOT_WIRED` and move nothing. Matching is driven by the staff operations of OD-W4-01 option A, as in Part 1.

First the Technician sets availability: **Availability** page, "Your windows", add one window (UTC) that covers request M's window with at least two hours to spare and request F's window, then "Save availability"; the page says "Saved. Fixora confirmed it." Staff A reads `getTechnicianAvailability` to confirm. The page reads and saves through the technician's own routes (`getMyAvailability`, `setMyAvailability`; FIX-SUP-006), which the server answers only for the signed-in technician's own record.

| Who | Call | Parameters and body | Expected |
| --- | --- | --- | --- |
| Staff A | `startMatching` | `requestId` = M; body `{}` | request `MATCHING` |
| Staff A | `generateMatchCandidates` | `requestId` = M; body `{}` | `routed_to` `OFFERING`, `admitted` 1 |
| Staff A | `getMatchCandidates` | `requestId` = M | one candidate, the Technician, rank 1, `ELIGIBLE` |
| Staff A | `offerJob` | `requestId` = M; body `{}` | an `offer`, state `OFFERED`, `expires_at` two hours on |

If `generateMatchCandidates` answers `MANUAL_DISPATCH` with `NO_ELIGIBLE_CANDIDATE`, the Technician is not a candidate: check B5 to B8 (trade and skill, zone ZIP, availability overlap). Eligibility is never relaxed to get past it.

### 6. The Technician accepts (screen)

**Job offers** page: the offer appears (the page polls; "Refresh" reads at once), with "Area" and "Open until". Open it, press "Accept this job". The page says "Accepted. Fixora confirmed it." and "Your assignment". The Homeowner's request page moves to "A technician is assigned".

### 7. Scheduling (BLOCKED: R-3)

`scheduleAppointment` (the assigned Technician picks the 2-hour arrival window inside the homeowner window and their own availability) has no screen, and the script refuses it.

| Way | Steps |
| --- | --- |
| Screen (R-3 option A) | as built; confirm the labels at the step |
| Script (R-3 option B, the Technician's own session) | `scheduleAppointment`, `requestId` = M, body `{"starts_at": "<M window start>", "ends_at": "<start + 2 h>"}`; check the actor line is the Technician. Answer 201, appointment `CONFIRMED`, request `SCHEDULED` |

The Technician's **Schedule** page lists it; open it and keep the `appointmentId` from the address. The Homeowner's request page says "Your appointment is scheduled". The appointment panel shows only when the address carries the appointment too (`/diagnose/request?request=<M>&appointment=<appointmentId>`; no homeowner screen links it), so the lead hands the Homeowner that address: "Your appointment".

### 8. En route and arrived (BLOCKED: R-4)

The appointment page shows "I'm on my way" and "I've arrived" only when the server's answer allows them; today it never does and the page says "No change can be made from here."

| Way | Steps |
| --- | --- |
| Screen (R-4 option A) | Technician presses "I'm on my way" ("Marked en route. Fixora confirmed it."); the Homeowner's panel turns to "Your technician is on the way". Then "I've arrived" ("Marked arrived. Fixora confirmed it."); the Homeowner sees "Your technician has arrived" |
| Script (R-4 option B, the Technician's own session) | `markTechnicianEnRoute`, then `markTechnicianArrived`, each `appointmentId`, no body; the Homeowner's panel follows as above |

Once, as a check, before en route: arrived first is refused 409 `FULFILLMENT_INVALID_STATE_TRANSITION`.

### 9. The forced-failure run (request F)

Forced without any code change, by the decided expiry: an offer nobody answers. Start it right after phase 5 so the two hours run alongside phases 6 to 8.

| When | Who | Call or screen | Expected |
| --- | --- | --- | --- |
| right after phase 5 | Staff A | `startMatching`, `generateMatchCandidates`, `offerJob`, each `requestId` = F, body `{}` | an offer to the Technician, `expires_at` two hours on |
| same | Technician | Job offers page: the F offer is listed; **do not open or answer it** | |
| `expires_at` + up to 1 minute | worker | job `fulfillment-expire-job-offers` (every minute) | offer `EXPIRED`; the Technician's offer page says "This offer has expired" |
| after expiry | Staff A | `offerJob`, `requestId` = F, body `{}` | `routed_to` `MANUAL_DISPATCH`, `reason` `CANDIDATES_EXHAUSTED` (the only candidate was tried; the worker's retry job is deferred, so this staff call is the step the job would take) |
| | Staff A | `listOpenDispatchExceptions` | F listed, state `MANUAL_DISPATCH`. The Homeowner's F page says "A person is looking at your request" |
| | Staff A | `assignTechnician`, `requestId` = F, body `{"assignee_technician_id": "<technicianId>"}` | 200, request `ASSIGNED`; eligibility is checked again, not waived. Confirm at the step that assigning the technician whose offer expired is accepted; if it is refused, record the code: that is a finding |

Record actor, time and outcome of each row (checklist item 3). If the session cannot wait the two hours, the alternative is a request no technician can serve, as Part 1 test 5 does: book F with a window the Technician's availability does not cover, so `generateMatchCandidates` answers `MANUAL_DISPATCH`, `NO_ELIGIBLE_CANDIDATE` at once, then `listOpenDispatchExceptions` and `assignTechnician` as above (the visit cannot then be scheduled inside that window; the manual dispatch is still recorded). Do not use a declined offer or a staff block to force it. A suspension is not needed for F either: it is shown by phase 9b, on its own request.

`escalateManualDispatch` (`requestId`, body `{"reason_code": "..."}`) is the person's way to pull a request that is still matching or offering into manual dispatch; this run does not need it. It is refused from `ASSIGNED` and `SCHEDULED`: a request that already has a technician comes back to a person only through the takeover of phase 9b.

### 9b. The suspended technician and the staff takeover (GAP-1 and GAP-2, FIX-FUL-008; optional)

Founder round 17 decided both halves and FIX-FUL-008 built them. Run this phase only if a **second** synthetic technician of the company is active and covers the area (the takeover hands the request to another eligible technician); otherwise record it as shown by the local proofs (Part 1 tests 6b and 6c, and `tests/e2e/src/specs/ful-008-takeover.spec.ts`). Use a request **T** booked and scheduled like M (phases 4 to 7) with the first Technician. The suspension is a real staff decision on a synthetic record and stays recorded; check before the phase which operation (if any) lifts a technician suspension on this branch, and if none does, run phase 9b last.

| Step | Who | Call or screen | Expected |
| --- | --- | --- | --- |
| Suspend | Staff A | `getTechnician` (`technicianId`) for the version, then `suspendTechnician`, `technicianId`, body `{"expected_version": n, "reason_code": "..."}` | 200; within a minute the worker flags T (decision `ASSIGNED_TECHNICIAN_UNAVAILABLE`) |
| GAP-1 | Technician (suspended), in the technician app | open the T appointment page and reload it | the page shows the visit and "No change can be made from here.": no "I'm on my way", no reschedule, no cancel (the server lists no action). The staff script cannot send `markTechnicianEnRoute` (it answers `STAFF_OPERATION_NOT_ALLOWED`: a technician's own step), so the refusal is shown by the screen. If a button is still on an already-open page from before the suspension, pressing it is refused by the server with `403 FULFILLMENT_ACTOR_NOT_PERMITTED` (the same answer as any technician who is not on the visit; record what the page then shows) |
| Find it | Staff A | `listOpenDispatchExceptions` | T listed, state `SCHEDULED`, reason `TECHNICIAN_SUSPENDED`; note its `version` |
| Take over | Staff A, **signed in within the last 15 minutes** (a power action) | `takeOverServiceRequest`, `requestId` = T, body `{"expected_version": <version>, "reason_code": "ASSIGNED_TECHNICIAN_SUSPENDED"}` | 200: `request.state` `MANUAL_DISPATCH`, `ended_assignment.end_reason` `STAFF_TAKEOVER`, `cancelled_appointment_ids` the T visit. `AUTH_RECENT_SIGN_IN_REQUIRED`: sign in again. `VERSION_CONFLICT`: read the list again. `FULFILLMENT_PRECONDITION_NOT_MET` (`VISIT_UNDER_WAY`): the visit is already en route or arrived and the takeover is refused; no operation resolves that request today (OD-FUL-008-01, a founder item); record it and stop the phase |
| | Technician (suspended) | the T appointment page and My jobs | the visit is no longer theirs (refused); T is gone from My jobs |
| | Homeowner | the T request page | "A person is looking at your request" |
| Reassign | Staff A | `assignTechnician`, `requestId` = T, body `{"assignee_technician_id": "<the second technician>"}` | 200, request `ASSIGNED`; eligibility is checked again, never waived. The second technician finds T in My jobs and sets the visit time |

Record actor, time and outcome of each row. Evidence: the audit row `service_request.take_over` (actor, reason, authority `dispatch.assign`, the ended assignment id) and the outbox rows `manual_dispatch_required` (with `assignment_end_reason` `STAFF_TAKEOVER`) and `appointment_cancelled` under the takeover's correlation id.

### 10. Two simultaneous accepts (see R-6)

With one technician and the decided `maxSimultaneousOffers` 1, two technicians cannot race for one request on Staging. What can be shown: book a request **R**, run phase 5 on it, and have the Technician open the R offer in two tabs or devices and press "Accept this job" in both at the same moment. Expected: one assignment; both tabs settle on accepted (the second press is the same technician's replay, which writes nothing). Record honestly that this is one technician pressing twice, not two technicians competing. The two-technician race is proven server-side in Part 1 test 3 (three rounds, exactly one 200, the loser's offer `WITHDRAWN`, one `technician_assigned` event) and in the browser on the local stack by `tests/e2e/src/specs/tech-003-accept-decline.spec.ts`. Whether that suffices for the acceptance criterion "Two simultaneous accepts yield one assignment on Staging" is the owner's decision R-6.

### 11. Closing

1. Staff B retires the three Fulfillment fixture versions and, unless another run follows, the six Wave 3 fixture versions: `retirePolicyVersion`, `versionId`, body `{"expected_version": n, "reason": "End of the FIX-VS-004 Staging run"}`. `listPolicies` shows none of them active; a booking is again refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`.
2. The lead removes `https://localhost:3003` from the Staging API's allowed origins and verifies the live variable matches `deploy/railway/staging.json`.
3. Sign out everywhere; `unset S` in every terminal.
4. What stays, all synthetic and named so: requests M, F and R with their offers, assignments and appointments; the case and its review; the company, the technician, its records and its availability; the trade fixture rows of R-5. Nothing is deleted by hand (OD-W3-09 and the Wave 4 retention classes are unset). Checklist item 8 asks for cleanup: what cannot be removed through a route is recorded in the run record instead.

## Evidence the lead records

- The audit-file lines of every staff call (and of the Homeowner's and Technician's calls if the script route of R-2 to R-4 is used).
- One correlation id per hop of request M through the API log, the audit row, the outbox row and, where a consumer exists, the worker's consumer line. The outbox event types per hop, as Part 1 test 7a reads them: booking `service_requested`; `startMatching` `matching_started`; `generateMatchCandidates` `match_candidates_generated`; `offerJob` `job_offered`; accept `job_accepted` and `technician_assigned`; schedule `appointment_scheduled`; en route `technician_en_route`; arrived `technician_arrived`. For F: `job_offer_expired` and `manual_dispatch_required`, then `technician_assigned` from the staff assignment, with the person's user id on the manual attempt.
- The fail-closed answers of phase 1, each with its correlation id.
- The jobs on their schedule (checklist item 5): the worker's lines for `fulfillment-expire-job-offers` (the F expiry), `fulfillment-match-service-request` and `fulfillment-dispatch-retry` (each `deferred`, reason `ELIGIBILITY_ASSEMBLY_NOT_WIRED`) and `fulfillment-unfulfilled-request-escalation` (`deferred`, OD-W4-10), at one-minute intervals; and the consumers over Staging Redis if any fires (the block consumer, if phase 0 ran).
- The times of phase 0 and of the F expiry.
- The gaps for later waves, as the requirement asks: no notification of an offer or an arrival (Wave 7; OD-W4-07 in-app only), no payment (Wave 6), no service execution after arrival (Wave 5). GAP-1 and GAP-2 are built (FIX-FUL-008): record whether phase 9b ran or the local proofs stand for it.

The record goes into plan section 8 and the reconciliation that marks FIX-VS-004 DONE.

## Known limits of this run

- The staff side has no screen; it goes through the script (OD-W4-01 option A). The Operations dispatch workbench is Wave 8 (FIX-OPSW-006).
- The worker does not match by itself (`FULFILLMENT_MATCHING_WIRED` false); every matching and retry step is a staff call.
- No route lists eligibility blocks; phase 0 uses an id the lead reads from the database.
- The homeowner reaches the appointment panel only through an address carrying the appointment id.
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
| R-8 (update 2026-11-24) | **Built by FIX-FUL-008** (branch `req/FIX-FUL-008-gap1-gap2`): the two pins are ordinary rows (Part 1 tests 6b and 6c), the takeover is `takeOverServiceRequest` (phase 9b) | NONE NEEDED | `docs/implementation/FIX-FUL-008-plan.md` | Phase 9b is optional on Staging; the forced-failure run (phase 9) still uses expiry or no-eligible |
| R-9 | **`FULFILLMENT_MATCHING_WIRED` is false, and it is not a variable.** The worker composes the fail-closed pool, so its two matching jobs log `deferred`; the expiry job and the consumers run for real | NONE NEEDED (staff-driven matching); BUILD + DECISION only if flipped | `apps/worker/src/fulfillment-config.ts:34-43`; `apps/worker/src/bootstrap.ts:475-485`; no `FULFILLMENT_*` in `deploy/railway/staging.json` or `development.json` | The journey runs with `startMatching`, `generateMatchCandidates`, `offerJob` (plan section 2; Part 1 did the same). Flipping needs the eligibility assembly in the worker (FIX-FUL-004 hand-off H-2, widening `fulfillment-eligibility-assembly.test.ts`): a build and a lead decision. Recommendation: do not flip for Part 2; record the deferred lines as checklist item 5's evidence |
| R-10 | **No browser-level Part 2 test of this journey exists**, local or Staging | NONE NEEDED by the sources; recommended | `tests/e2e/src/specs/` holds `vs-001-slice` and `vs-003-onboarding`, none for VS-004; requirement: "Part 2, browser and Staging: homeowner and technician browsers on Staging complete the journey" and criterion "Staging run passes in both browsers" (`docs/requirements/wave-4/FIX-VS-004.md:32,76`); plan section 8 item 2 asks for the Staging browsers; plan D-1 rejected Playwright only for Part 1. FIX-VS-003's local Part 2a came from its own plan addendum (`docs/implementation/FIX-VS-003-plan.md:80-99`) | Not required before the Staging run. Once R-1 to R-5 are closed, a local Playwright journey (as `vs-003-onboarding.spec.ts`) would have caught R-2 to R-4 and is recommended: medium (about a day, reusing `apps/api/src/test-support/e2e-fulfillment.ts`) |
| R-11 | **Decided and open values.** Decided: OD-W4-02 (2 h, 1 at a time, 3 tried), OD-W4-03 (the ordering rule), OD-W4-04 (2 h window, 1 to 14 days, 2 reschedules), OD-W4-14 (300 s), OD-W4-11 (technician sets availability), OD-W4-12 A as a rule. Open: the concrete trade list (OD-W2-03, read by OD-W4-12), OD-W4-05 to 10 (location, ETA, notification, booking terms, address exposure, cancellation; OD-W4-10 decided only for GAP-1 and GAP-2) | NONE NEEDED | `docs/execution/wave-4/founder-decisions-needed.md:36,46,56,106,117,127,147,195-202` | Phase 2 uses the decided numbers and one opaque fixture trade code |
| R-12 | **Technician availability and zone.** Availability is unknown; the zone must match the property ZIP | DATA | B6, B7; `apps/api/src/composition/fulfillment.ts:101-141` | Set in phase 5 on the Availability page; the zone checked at B6 |
| R-13 | **The temporary console origin is live and not in the manifest** | CONFIG (the lead, at the owner's yes) | `deploy/railway/staging.json:337` | Kept for the session; removed at phase 11 |
| R-14 | **Operations the journey needs that the script refuses** (`STAFF_OPERATION_NOT_ALLOWED`: not under `/api/v1/manage/` and not a read): `createServiceRequest`, `scheduleAppointment`, `markTechnicianEnRoute`, `markTechnicianArrived`; and, with a screen already, `acceptJobOffer`, `declineJobOffer`, `setTechnicianAvailability` (corrected by FIX-SUP-006: the technician's screen now calls `setMyAvailability`, the technician's own route; `setTechnicianAvailability` is the administrator's), `setContractorServiceZones` | see R-2 to R-4 | `scripts/staff/staff-call.mjs:63-84,145-157`; `node scripts/staff/staff-call.mjs describe <operation>` | The first four only through R-2 to R-4; the last four are screen steps |
