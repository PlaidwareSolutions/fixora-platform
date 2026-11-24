# FIX-VS-004 - Implementation Plan (Book + Match + Dispatch end to end)

**Requirement:** `docs/requirements/wave-4/FIX-VS-004.md` (Wave 4, sequence 14 of 14, P0; owner `marketplace-fulfillment`). **Review tier: HIGH** (the proof touches every sensitive Wave 4 path: eligibility, acceptance exclusivity, authorization of three actor families, manual dispatch).
**Branch:** `req/FIX-VS-004-part-1` from `main` `59f30069` (the #359 merge), worktree `/Users/nawaz/projects/fixora-tech005`.
**Delivery in two parts (as FIX-VS-001 and FIX-VS-003):** Part 1, the server-side proof in CI (this plan, built now). Part 2, the browser and Staging proof (not started here; section 8 is its checklist). **The requirement file stays `**Status:** IN PROGRESS` after Part 1 merges**, until Part 2 lands; DONE only by the reconciliation after merge.
**Decision rule:** the owner removed the plan-approval gate; recommended options are adopted and recorded. No founder, legal or commercial value is set or invented. Every policy VERSION in the proof is a test fixture authored through Trust & Risk's own commands, with the shape the founder decided in rounds 11 and 12 (OD-W4-02/03/04/12/14) and no production version exists.

## 1. Lead rulings adopted (recorded)

| Ruling | Decision |
| --- | --- |
| R1 | Part 1 builds now although FIX-VS-002 and FIX-VS-003 are IN PROGRESS on their live halves: those gate Part 2 (a Staging technician, a real result to book from). Part 1 seeds its own synthetic data in CI, as VS-001 and VS-003 Part 1 did: a published diagnostic case made through the real Diagnosis routes and the test reviewer, five technicians walked through the REAL onboarding path (VS-003's route sequence), a trade catalogue row and each technician's skill row by SQL (no route creates either once a technician is approved: `SUPPLY_SKILLS_LOCKED`) |
| R2 | Part 1 is proof work: tests, test-support and fixtures. **Two production behaviours were found that the journey cannot prove as hostile-path catches; they are NOT changed here and are handed back as questions (section 7: GAP-1, GAP-2).** The only non-test file touched is test-support (`identity-api.ts`, one new opt-in option `fulfillmentReal`, absent by default so every earlier suite is unchanged) |
| R3 | "Automation failure reaches a person" is proven at the API level: no eligible technician, expiry of every candidate, and a suspended assigned technician each land where `ListOpenDispatchExceptions` (the OD-W4-01 option A surface) reads them, and the first two are then resolved through the existing staff route `assignTechnician`. The third is listed but cannot be resolved by a person through any merged route (GAP-2) |
| R4 | Eligibility is never relaxed: every negative path asserts the exact refusal code, the fingerprint (state, versions, decision counts, outbox) is unchanged by every refusal, and the manual assignment of a technician who does not cover the area is refused (`FULFILLMENT_NOT_ELIGIBLE`) until the area really is covered. No real name, address or customer-like datum is used (the fixture address and ZIPs are the Wave 1 fixtures; no pilot ZIP) |

## 2. Understanding (facts read on `main` `59f30069`)

- Every operation of the journey is routed: `createServiceRequest`, `startMatching`, `generateMatchCandidates`, `offerJob`, `getMatchCandidates`, `listMyJobOffers`, `getJobOffer`, `acceptJobOffer`, `scheduleAppointment`, `markTechnicianEnRoute`, `markTechnicianArrived`, `getAppointment`, `getTechnicianDiagnosticBrief`, `listOpenDispatchExceptions`, `assignTechnician`, `escalateManualDispatch`. **No new route, migration, contract, event, permission or ADR is needed.**
- The existing proving suites (FUL-005 matrix, Part B access, TECH-006) run the real Fulfillment application with **no policy and no pool** (every policy-gated command fails closed) and seed rows by SQL. None walks the journey. The E2E composition (TECH-003) composes the real policy adapter and pool but runs without a worker or Redis. So nothing yet proves matching, an offer, an acceptance, a schedule and an arrival in one run on the real adapters. That composition is this requirement.
- The bootstrap's own wiring of the Fulfillment worker has `FULFILLMENT_MATCHING_WIRED = false`, so the matching jobs are deferred in production; matching in the proof is driven by the three staff routes (the OD-W4-01 option A script's calls). The worker's consumers and the offer expiry job are wired.
- The real policy adapter and candidate pool are the production ones (`createFulfillmentPolicyAdapter`, `createCandidatePoolAdapter`), now composable in the API test harness through the opt-in `fulfillmentReal` option.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One integration suite `apps/api/src/vs-004-book-match-dispatch.integration.test.ts` over `startIdentityApi`, `SupplyWorld`, the Diagnosis actors; runs under `pnpm test:integration`; no new package, no new CI job | A Playwright spec (no UI for the staff side; Part 2); a new `tests/*` package (a second composition) |
| D-2 | Data Changes | **None.** No table, column, migration or seed. The ONLY SQL mutations are: the trade and skill catalogue rows, each technician's skill row, and one post-evidence detector control in test 7e (`UPDATE ... SET version = version + 1` on a probe request, to prove the fingerprint detector catches a write; a read-only probe cannot). Every other SQL use is a read-only assertion | A seed (production data) |
| D-3 | Real versus fake ports | Real: HTTP pipeline, `Authorizer` with migrated seeds, Fulfillment application with the real policy adapter over Trust & Risk and the real candidate pool over Supply + Trust & Risk readers + Home Intelligence, Supply onboarding, Trust & Risk block feed, outbox, a real `fixora-worker` child process over real PostgreSQL and Redis (BullMQ). Fake (as VS-003 Part 1): the Supply service-area and evidence-store ports and the onboarding step gate (OD-W3-10 undefined), and the diagnosis safety check | A fake pool (would not prove eligibility) |
| D-4 | Policy versions | Four FIXTURE versions authored, validated, approved and activated through Trust & Risk's commands by two different actors: technician compliance (one opaque code), matching (120 minutes, 2 simultaneous, 2 tried, the decided ordering rule), scheduling (PLUMBING, 120-minute window, 1 day lead, 14 day horizon, 2 reschedules), eligibility freshness (300 seconds). Before any exists the booking is refused first (`FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`) | A default version (hides the fail-closed state) |
| D-5 | Time | The Fulfillment application and pool share one controllable clock (`fulfillmentReal.clock`); only the expiry scenario moves it (3 and 6 hours forward, then back). The real worker keeps the wall clock | Waiting two hours; editing `expires_at` by SQL |
| D-6 | Jobs | The offer-expiry and dispatch-retry jobs run **in process** (`createFulfillmentWorker` over the suite's decision pool with `matching: { wired: true }`, the real pool and policy) and are driven by hand, because the scheduler interval is a minute. The consumers (suspension) run in the **real worker process** over Redis. That the jobs run on the worker's schedule is Part 2 ("Proves the FIX-FUL-004 jobs run on Staging") | Spawning the worker with the matching jobs wired (a production change) |
| D-7 | Race | Three rounds, each a fresh request with two simultaneous offers (matching policy `maxSimultaneousOffers = 2`) and two simultaneous HTTP accepts from two technicians: exactly one 200; the loser's code is one of the three documented loser codes (`VERSION_CONFLICT`, `FULFILLMENT_INVALID_STATE_TRANSITION`, `FULFILLMENT_OFFER_ALREADY_ACCEPTED`: which one depends on the interleaving) and then, deterministically, its offer reads `WITHDRAWN` and a retry is `FULFILLMENT_INVALID_STATE_TRANSITION`; one live assignment, one `technician_assigned` event | Asserting one loser code (flaky by design) |
| D-8 | Evidence | Every call goes through `act()`, which records one row: number, scenario, step, actor name and user id, operation, status, code, outcome, time and the correlation id the server answered with. The final test prints the table (stdout) for the completion record, and writes it as JSON to `VS004_EVIDENCE_FILE` when set. Test 7a traces every successful journey hop's correlation id to exactly the outbox events it left, each by that actor; 7b shows every refusal left none | A hand-written evidence note |
| D-9 | Cross-actor | Actors: homeowner, other homeowner, stranger, ops staff, four technicians in two companies (one blocked), anonymous. Where the server defines one body for a class of refusals the bodies are compared byte for byte (`error` object without request identifiers): non-owners of a request, non-owners of an offer, non-assignees of the brief | |
| D-10 | Status | `**Status:** IN PROGRESS` now; never DONE here. The progress report is not touched by this lane | |

## 4. Journey matrix (what each step proves, the code asserted, the negative control)

The hand-break column is a production rule broken by hand, the suite run and watched fail, then restored (section 6). "In-suite" is a control inside the suite itself.

| # | Step | Actor (own session) | Success asserted | Refusals asserted (exact) | Negative control |
| --- | --- | --- | --- | --- | --- |
| 0 | Fail closed first | homeowner, anonymous | | no scheduling policy: 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`, no row written; anonymous 401 `AUTH_REQUIRED` | in-suite: the same body succeeds in 2a once the policy version exists, so the refusal was the missing policy |
| 1 | Fixtures | staff, administrators | policy versions, five technicians ACTIVE through the real onboarding path, one technician blocked by a staff eligibility block | | |
| 2a | Request | homeowner | 201, `CREATED`, the request is readable | other homeowner, stranger, a technician: 403 `AUTH_FORBIDDEN` byte-identical; anonymous 401; homeowner and technician on the staff route: 403 `AUTH_FORBIDDEN`; fingerprint unchanged | |
| 2b | Candidates | ops staff | `MATCHING`, then `OFFERING` with 4 admitted ranks 1 to 4 | the blocked technician is never a candidate, has a recorded refusal decision (`CANDIDATE_REFUSED`, `POLICY`) and never an offer, candidate or assignment (also 7c) | hand-break B1 (eligibility relaxed) |
| 2c | Offer | ops staff, technician | one open offer; the offered technician reads it, area level only | another company's technician, stranger, homeowner, staff, unknown id: 403 `AUTH_FORBIDDEN` byte-identical | hand-break B5 (organization check) |
| 2d | Accept | technician | 200, offer `ACCEPTED`, one live assignment, request `ASSIGNED`, siblings none open; replay 200 and writes nothing | homeowner, stranger, staff: 403 `AUTH_FORBIDDEN` byte-identical; anonymous 401; a colleague who was not offered 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`; fingerprint unchanged | hand-break B4 (own-technician check) |
| 2d2 | Brief | assigned technician | 200, `PRELIMINARY`, not technician-confirmed | colleague, other company, homeowner, stranger: 403 `FULFILLMENT_ACTOR_NOT_PERMITTED` byte-identical; anonymous 401 | |
| 2e | Schedule | technician | 201, appointment `CONFIRMED`, request `SCHEDULED`; the homeowner reads it | homeowner, stranger 403 `AUTH_FORBIDDEN`; colleague 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`; other company 403 `AUTH_FORBIDDEN`; other homeowner reads 403 | B4, B5 |
| 2f | En route, arrive | technician | `EN_ROUTE`, `ARRIVED`, each seen by the homeowner | arrive before en route 409 `FULFILLMENT_INVALID_STATE_TRANSITION`; homeowner, stranger 403; colleague 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`; other company 403 `AUTH_FORBIDDEN` | B4, B5 |
| 3 | Race (3 rounds) | two technicians | exactly one 200; one `ACCEPTED`, one `WITHDRAWN`, one live assignment, one `technician_assigned` | loser 409 in the documented set; the loser reads `WITHDRAWN`; retry 409 `FULFILLMENT_INVALID_STATE_TRANSITION` | hand-break B2 (the request claim removed) |
| 4 | Expiry | technician, jobs, ops staff | the offer expires, the next candidate is offered, then `MANUAL_DISPATCH` (`MAX_CANDIDATES_REACHED`); `manual_dispatch_required` is evented; the exception is listed; staff assign by hand; the attempts read `AUTOMATED` x6 then `MANUAL:MANUAL_ASSIGNED` by the staff user; the technician schedules, goes en route, arrives | accept after expiry 409 `FULFILLMENT_OFFER_EXPIRED` (nothing written); homeowner, technician, stranger on the exception list and on assign: 403 `AUTH_FORBIDDEN` | hand-breaks B3 (expiry check) and B8 (the job's selection) |
| 5 | No eligible technician | ops staff, administrators | `MANUAL_DISPATCH`, `NO_ELIGIBLE_CANDIDATE`, 0 admitted, no offer, event, listed; after the companies really cover the area, assignment succeeds and the visit completes | offer with no candidate 409 `FULFILLMENT_PRECONDITION_NOT_MET`; **assignment before coverage 422 `FULFILLMENT_NOT_ELIGIBLE`, nothing written** | hand-breaks B6 (no escalation) and B10 (assignment skips the eligibility check) |
| 6 | Suspension | ops staff, worker, technicians | worker down: the suspended technician's accept 422 `FULFILLMENT_NOT_ELIGIBLE` (the offer-time check), nothing written; worker up: the offer is `WITHDRAWN` with decision `ADMISSION_WITHDRAWN` / `TECHNICIAN_SUSPENDED`, retry 409 `FULFILLMENT_INVALID_STATE_TRANSITION`; the other offer is accepted and scheduled; the assigned technician is then suspended: a `ASSIGNED_TECHNICIAN_UNAVAILABLE` decision is written, the request stays `SCHEDULED`, `listOpenDispatchExceptions` lists it (`TECHNICIAN_SUSPENDED`), and the suspended technician's brief read is refused | | hand-breaks B1 (the early accept) and B7 (the consumer) |
| 7 | Evidence | | 7a events by actor per hop and the exact journey event sequence; 7b no refusal left an event; 7c no blocked technician anywhere, no double assignment; 7d no street address and no sign-in token in any API log or worker output; 7e the detectors fire (a different refusal is told apart, the fingerprint tells two requests apart) | | in-suite (7e) |
| GAP-1, GAP-2 | see section 7 | | marked `test.fails`: they assert the desired behaviour and pass only while the gap exists | | |

## 5. Open decisions register (nothing invented)

| ID | State here |
| --- | --- |
| OD-W4-01 (interim dispatch) | Decided option A. The proof uses its surface (the staff routes) and records the gaps |
| OD-W4-02, 03, 04, 12, 14 | Decided shapes, fixture numbers only; no production version is created |
| OD-W4-05 (location), 06 to 10 | Not touched: the location route stays refused; no ETA, reminder or unfulfilled-threshold behaviour is claimed |
| OD-W3-02, 03, 10 | Fixture codes; fixture step gate (as VS-003 Part 1) |
| OD-W4-15, 16 | Not touched (brief media and context) |

## 6. Hand-breaks (negative controls, run by hand)

Each row: a production rule changed, the domain (and worker) rebuilt where the rule is in a domain, the suite run, then the rule restored and rebuilt. The suite is 21 tests (19 pass, 2 `test.fails` gap pins); a break shows the tests that turned red. **A break that left the suite green is reported as such: it means other layers still hold the property, not that the suite proves that layer.**

| Break | Rule changed | Tests red | Reading |
| --- | --- | --- | --- |
| B1 | pool adapter: `eligible = true`, blocks kept on the finding | 5, 6 | caught only by the manual paths: the domain still refuses a finding that carries blocks (defence in depth), so 2b stays green |
| B1b | pool adapter: `eligible = true` and the blocks cleared (eligibility fully relaxed) | 2b, 2c, 5, 6, 7a, 7c | the blocked technician becomes a candidate and is offered: caught |
| B2 | acceptance: the request claim removed | none | **not caught**: the offer rows' version check, the sibling withdrawal and the index still hold |
| B2b | B2 and the one-active-assignment index dropped | none | **not caught**: the version checks still hold |
| B2c | B2b and the optimistic version check removed from the request and the offer repositories | 14 tests, incl. 3 (the race) | caught only when every concurrency layer is gone: the race test asserts the outcome (one accepted offer, one live assignment), not one layer |
| B3 | acceptance: the expiry comparison removed | 4, 6, 7e | an expired offer is accepted: caught |
| B4 | `requireOwnTechnician` no longer compares the technician | 2d, 2e, 2f, 7a | a colleague can act for the assignee: caught |
| B5 | technician routes: the organization is the user's own company, not the resource's | 2c, 2e, 2f, 7a | a technician of another company is no longer refused by the authorizer: caught |
| B6 | matching: no-eligible-candidate is not escalated | 5 | automation failure no longer reaches a person: caught |
| B7 | worker consumer: the suspension consumer does nothing | 6 | the offer is not withdrawn: caught |
| B8 | expiry job selects offers as of the epoch | 4, 6, 7e | unanswered offers never expire: caught |
| B10 | manual assignment: its own `requireEligible` call removed | none | **not caught** alone: the state machine's own gate refuses (`FULFILLMENT_NOT_ELIGIBLE`) |
| B10c | the domain's `requireEligible` is a no-op everywhere | 5, 6 | the manual assignment of a technician who does not cover the area and the suspended technician's early accept both pass: caught |

The fail-closed claim of step 0 has an in-suite control rather than a hand-break: the identical request body is refused before the policy version exists (422) and accepted after (201).

## 7. Findings handed back (R2 stops)

- **GAP-1: a suspended technician can still move an assigned visit forward.** After `suspendTechnician` and the worker's `ASSIGNED_TECHNICIAN_UNAVAILABLE` decision, `markTechnicianEnRoute` by the suspended technician answers 200 and the appointment becomes `EN_ROUTE`. The diagnostic-brief route closes at once for the same technician (it proves the assignee is ACTIVE), so the rule exists on one technician route but not on the schedule, reschedule, cancel, en-route and arrived routes. The proof pins it as `test.fails` (asserts `>= 400`). **Question for the lead:** is "a suspended assignee may not progress the visit" the intended rule (add the active-assignee check to the Part B technician routes, with an ADR or spec note), or is the A-9 "a person decides" design meant to leave the visit as is until the person acts?
- **GAP-2: a flagged assigned request cannot be taken over through any merged route.** `ListOpenDispatchExceptions` lists the request (`ASSIGNED`/`SCHEDULED`, reason `TECHNICIAN_SUSPENDED`), but `escalateManualDispatch` and `assignTechnician` answer 409 `FULFILLMENT_INVALID_STATE_TRANSITION` from `SCHEDULED` (the machines have no edge out of `ASSIGNED`/`SCHEDULED` for staff, specification A-9). A person who sees the entry has the appointment cancel route of the technician and the homeowner only. Pinned as `test.fails` (asserts the escalation is 200). **Question for the lead:** which interim path should a person use for a flagged request (a staff cancel and re-queue command, or an edge `SCHEDULED -> MANUAL_DISPATCH` for staff)? Part 2's forced-failure run must not rely on this path until it is decided.

### Realism record and rulings

- Coverage is proven by ZIP only: the pool's `regionMatched` branch is unexercised because region ids exist only in the fake service-area port. Only the technician-block eligibility reason (plus no coverage) is proven here; credential and trade blocks are left to the suites that own them.
- "Nothing written" is proven by the request fingerprint (state, versions, decision count, outbox) on: the late accept after expiry, the non-staff list/assign attempts, colleague accepts and schedules, early suspended accept, and loser retries. Same-actor enumeration resistance (forbidden existing request vs unknown id) is compared byte for byte (7f).
- GAP-1 and GAP-2 are the two halves of one existing founder-queue item, the suspended-but-assigned rule: GAP-1 (should a suspended assignee's progress routes refuse?) and GAP-2 (how does a person take over a SCHEDULED flagged request: staff cancel-and-requeue, or a new staff SCHEDULED to MANUAL_DISPATCH edge?). No interim is invented; the ACTIVE-only proof stays scoped to the brief route. Part 2's forced-failure demonstration uses the two proven person-resolves paths (expiry and no eligible technician) until the founder decides.
- Pin order and risk: GAP-2 runs before GAP-1 so it sees the clean SCHEDULED, flagged state, and asserts the exact refusal 409 `FULFILLMENT_INVALID_STATE_TRANSITION` flips when the gap closes. Test 6 guards both preconditions; a red test 6 is the loud signal and the spurious-pass risk is accepted.

## 8. Part 2 checklist (not built here)

**Owner decision 2026-11-24: Option A.** Part 2 runs through the real homeowner and technician screens, not through script stand-ins for their steps; the staff side stays on the audited script (item 2). The pieces that are missing first, and a local browser journey (Part 2a) placed before the Staging run, are planned in `docs/execution/wave-4/exit-readiness-plan.md`; this checklist is updated after the owner answers that plan.

1. Staging identities and a Staging active technician from FIX-VS-003 Part 2b; a published result from FIX-VS-002; the matching, scheduling and freshness versions entered by the owner's decided values (OD-W4-02/03/04/12/14) through the approval flow, labelled as fixtures if used before real values.
2. The same journey in the homeowner and technician browsers on Staging with real Stytch sessions; the staff side through the audited script of OD-W4-01 (a named staff actor, second factor, a sign-in within 15 minutes), not the browser.
3. The forced-failure run: no eligible technician (or an unanswered offer to the end of the candidates), then a person resolves it through `listOpenDispatchExceptions` and `assignTechnician`, recorded with actor, time and outcome.
4. Two simultaneous accepts on Staging yield one assignment.
5. The FIX-FUL-004 jobs on their schedule on the Staging worker (offer expiry, dispatch retry, matching: `FULFILLMENT_MATCHING_WIRED` is false today; the owner and lead decide whether Staging flips it), and the worker consumers over Staging Redis.
6. GAP-1 and GAP-2 answered by the lead and, if fixed, the two `test.fails` become matrix rows.
7. The notification of a new offer and of an arrival (Wave 7), payment (Wave 6) and service execution (Wave 5) are the gaps for later waves, recorded in the completion record as the requirement asks.
8. Cleanup of the synthetic request, technician, company and policy versions on Staging; nothing real retained.
