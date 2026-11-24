# The dispatch run on Staging (FIX-VS-004 Part 2 run sheet, DRAFT)

**Owner:** platform (FIX-VS-004). **Plan:** `docs/implementation/FIX-VS-004-plan.md` sections 4, 7 and 8. **Tool:** [Staff script](staff-script.md). **Follows:** [The onboarding run on Staging](onboarding-staging-run.md). **Status:** draft; the items under "Open before the session" must be answered first.

One joint session, the owner and Claude. It proves book, match and dispatch on Staging with real sign-in, in two browsers, and runs the forced-failure case. Every identity, home, request and record is synthetic. Part 1 (the same journey in CI) is merged; this run adds what CI cannot show: real sessions, the Staging worker and Redis, and the staff side through the audited script.

## Who does what

- **The owner** signs in as each person, reads sign-in and authenticator codes, pastes sessions into their own terminal, and runs every `staff-call` command. No session, code or one-time link goes into chat.
- **Claude** hands over each command with its ids filled in, reads Staging's logs and database (read-only) for the evidence, changes a Staging variable only at the owner's yes, and writes the run record.

## The people

| Name here | Identity | Used for |
| --- | --- | --- |
| Homeowner | a synthetic `kfnawaz+fx...` address, homeowner app | books the request; reads the appointment |
| Technician 1 | the Part 2b technician (ACTIVE, eligible), technician app | the first offer; the race |
| Technician 2 | a second technician, same or another company, ACTIVE and eligible | the race; the expiry case |
| Staff A | `platform_admin`, authenticator enrolled | starts matching, offers, lists exceptions, assigns |
| Staff B | the second staff identity | policy approvals; a second pair of hands |

Two browser profiles keep the homeowner and a technician apart; a third keeps Technician 2 apart. Policy approval and activation need a sign-in within 15 minutes.

## Open before the session (nothing here is invented)

1. **A published diagnostic result** to book from. FIX-VS-002 must be DONE or its Staging result readable; `listServiceRequests` and the homeowner's own result page show it.
2. **Technician trade and skill rows.** Part 1 inserted the trade catalogue row and each technician's skill row by SQL, because no route creates a skill once a technician is approved (`SUPPLY_SKILLS_LOCKED`). The Part 2b technician has none. The owner decides how Staging gets them (a one-time, recorded, read-reviewed SQL by Claude at the owner's yes, or a skill added before approval for Technician 2). **Not decided here.**
3. **Whether Staging flips `FULFILLMENT_MATCHING_WIRED`.** It is `false` in `apps/worker/src/fulfillment-config.ts`; the matching and dispatch-retry jobs are deferred in production. With it false, matching is driven by the staff routes only (OD-W4-01 option A) and checklist item 5 (jobs on their schedule) can prove only the offer-expiry job and the consumers. Flipping it is a code change plus a Staging deploy; the owner and lead decide.
4. **The four fixture policy versions** (`fulfillment.matching`, `fulfillment.scheduling`, `fulfillment.eligibility-freshness`, and the still-active `trust-risk.technician-compliance` from Part 2b). Fixture values only, labelled as such, authored by Staff A and approved by Staff B. Part 1 used: matching 120-minute offer expiry, 2 simultaneous offers, 2 candidates tried; scheduling PLUMBING, 120-minute window, 1 day lead, 14 day horizon, 2 reschedules; freshness 300 seconds. These are test numbers, not founder values; real values are the decided shapes of OD-W4-02/03/04/12/14 and none is set.
5. **GAP-1 and GAP-2** (plan section 7) are unanswered. This run does not rely on the flagged-assigned-request path.
6. **The Part 2b fallback leg is finished** (fresh technician eligibility after the override) and the six Part 2b fixture versions are still active (retire them after this run, not before).
7. The CORS origin for the local console is still on Staging (Part 2b cleanup). If this run needs the console again it is already there; otherwise remove it first.

## The run

### 1. Fail closed first
Homeowner tries to book with no scheduling policy active: 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`, nothing written. (Skip if the versions already exist; say so in the record.)

### 2. Fixtures (Staff A authors, Staff B approves and activates)
For each of the three Fulfillment policy names: `createPolicyVersion`, `validatePolicyVersion`, `approvePolicyVersion`, `activatePolicyVersion`. Authors cannot approve their own version. Record the version ids.

### 3. The happy journey
| Who | Step | Expect |
| --- | --- | --- |
| Homeowner | books a request in ZIP 77406 or 77407 from the published result | 201, `CREATED` |
| Staff A | `startMatching` (`requestId`), `generateMatchCandidates`, `getMatchCandidates` | `OFFERING`; Technician 1 (and 2) ranked; any blocked technician absent |
| Staff A | `offerJob` (`requestId`) | one open offer |
| Technician 1 | opens the offer in the technician app, accepts | offer `ACCEPTED`, request `ASSIGNED`; area level only, no street address |
| Technician 1 | schedules, then "on my way", then "arrived" | `CONFIRMED`, `EN_ROUTE`, `ARRIVED`; the homeowner sees each |
| Technician 1 | opens the diagnostic brief | `PRELIMINARY`, not technician-confirmed |

Refusal checks in the same sitting: the homeowner cannot call a staff route (403 `AUTH_FORBIDDEN`); Technician 2 cannot read or accept Technician 1's offer; arrive before en route is 409 `FULFILLMENT_INVALID_STATE_TRANSITION`.

### 4. Two simultaneous accepts
A fresh request with two offers open (matching allows 2). Technician 1 and Technician 2 press accept at the same moment (two browsers, a countdown). Exactly one 200; the other is one of `VERSION_CONFLICT`, `FULFILLMENT_INVALID_STATE_TRANSITION` or `FULFILLMENT_OFFER_ALREADY_ACCEPTED`, and its offer then reads `WITHDRAWN`. Claude reads one live assignment and one `technician_assigned` event.

### 5. The forced failure: a person resolves it
Run both ways the plan's section 7 says are proven (not the flagged-assigned path):
1. **No eligible technician.** A request in an area no technician covers (or both technicians out of coverage). Staff A: `startMatching`, `generateMatchCandidates`: `MANUAL_DISPATCH`, reason `NO_ELIGIBLE_CANDIDATE`; `listOpenDispatchExceptions` lists it. Assigning a technician who does not cover the area is 422 `FULFILLMENT_NOT_ELIGIBLE`, nothing written. Cover the area (the contractor adds the zone), then `assignTechnician` body `{"assignee_technician_id": "..."}` succeeds. Record actor, time, outcome.
2. **An unanswered offer.** Nobody answers; the offer expires (the job runs on the Staging worker), the next candidate is offered, then `MANUAL_DISPATCH` (`MAX_CANDIDATES_REACHED`); a late accept is 409 `FULFILLMENT_OFFER_EXPIRED`. Staff A assigns by hand. With a 120-minute fixture expiry this takes two hours; if the owner wants a shorter session, a fixture value of a few minutes is entered for this run and recorded as such.

### 6. Worker, jobs and consumers
Claude reads the Staging worker's log for the offer-expiry job on its schedule, the suspension consumer on a staff `suspendTechnician` of a test technician **only if the owner agrees** (a suspension ends only in termination until OD-SUP-003-02, so use a throwaway technician, never Technician 1), and the Redis queue health.

### 7. Closing
1. Staff B retires the Fulfillment fixture versions and the six Part 2b versions; `listPolicies` shows none active.
2. Claude removes `https://localhost:3003` from the Staging API allowed origins (if still there) and verifies the configuration.
3. Sign out everywhere; `unset S S2 T` in every terminal.
4. The synthetic requests, technicians and records stay, marked synthetic; nothing is deleted.

## Evidence Claude records
The audit-file lines of every staff call; for each hop one correlation id through the API log, the audit row and the outbox row; the race outcome (one assignment, one event); the forced-failure resolution with actor, time and outcome; the worker log lines of the jobs; and the gaps for later waves the requirement asks to record: notification of an offer and of an arrival (Wave 7), payment (Wave 6), service execution (Wave 5).

## Known limits of this run
- Staff decisions go through the script, not a screen (Operations stays staff-only, rule R-1).
- No route lists eligibility blocks; Claude reads them from the database.
- Fixture policy values are not founder values; coverage is by ZIP only.
- GAP-1 and GAP-2 are pinned in Part 1 as `test.fails` and unanswered.
