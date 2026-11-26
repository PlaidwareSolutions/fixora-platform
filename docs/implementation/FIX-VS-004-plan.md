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
- *(As of Part 1; replaced by FIX-FUL-009 on 2026-11-24: the constant is gone, and the worker matches by itself behind `FULFILLMENT_MATCHING_ENABLED`, off by default and refused in production; staff matching stays the fallback.)* The bootstrap's own wiring of the Fulfillment worker had `FULFILLMENT_MATCHING_WIRED = false`, so the matching jobs were deferred in every environment; matching in the proof is driven by the three staff routes (the OD-W4-01 option A script's calls). The worker's consumers and the offer expiry job are wired.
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

**Owner decision 2026-11-24: Option A.** Part 2 runs through the real homeowner and technician screens, not through script stand-ins for their steps; the staff side stays on the audited script (item 2). Founder round 20 (2026-11-24) approved the missing pieces as Wave 4 rows 14 to 21: FIX-DIAG-009 (diagnosis processing on Staging without AI), FIX-SUP-006 (trades and skills, the technician's own availability), FIX-FUL-007 (allowed actions, the request's appointment, the technician's jobs), FIX-DIAG-010 (the reviewer names the trade), FIX-FUL-006 (the booking offer), FIX-TECH-020 (my jobs, setting the visit time), FIX-FUL-008 (GAP-1 and GAP-2, item 6) and FIX-FUL-009 (automatic matching, item 5); and Part 2a, the local two-browser journey with no mocked server, before the Staging run (`docs/execution/wave-4/exit-readiness-plan.md` section 2.9, written into this plan as a Part 2 addendum before its build). Item 4's evidence is decided (round 20, D-10): one technician pressing twice on Staging, the two-technician race proven by Part 1 test 3 and `tech-003-accept-decline.spec.ts`. The items below are rewritten for the screens when the rows merge.

1. Staging identities and a Staging active technician from FIX-VS-003 Part 2b; a published result from FIX-VS-002; the matching, scheduling and freshness versions entered by the owner's decided values (OD-W4-02/03/04/12/14) through the approval flow, labelled as fixtures if used before real values.
2. The same journey in the homeowner and technician browsers on Staging with real Stytch sessions; the staff side through the audited script of OD-W4-01 (a named staff actor, second factor, a sign-in within 15 minutes), not the browser.
3. The forced-failure run: no eligible technician (or an unanswered offer to the end of the candidates), then a person resolves it through `listOpenDispatchExceptions` and `assignTechnician`, recorded with actor, time and outcome.
4. Two simultaneous accepts on Staging yield one assignment.
5. The FIX-FUL-004 jobs on their schedule on the Staging worker (offer expiry, dispatch retry, matching: since FIX-FUL-009 the switch `FULFILLMENT_MATCHING_ENABLED`, which the lead turns on for the Staging run once the versions are active, run sheet phase 2), and the worker consumers over Staging Redis.
6. GAP-1 and GAP-2 answered by the lead and, if fixed, the two `test.fails` become matrix rows.
7. The notification of a new offer and of an arrival (Wave 7), payment (Wave 6) and service execution (Wave 5) are the gaps for later waves, recorded in the completion record as the requirement asks.
8. Cleanup of the synthetic request, technician, company and policy versions on Staging; nothing real retained.

## 9. Part 2 addendum: Part 2a, the local two-browser journey (built 2026-11-24)

**Scope:** exit-readiness plan section 2.9 (founder round 20, D-1 and D-12), on branch `req/FIX-VS-004-part2a-local-journey` from `main` `0a8b7acf`, which holds every Wave 4 exit row (FIX-FUL-006 to 009, FIX-DIAG-009 and 010, FIX-TECH-020, FIX-SUP-006). Proof work only: no route, contract, migration, permission, event, policy definition or product behaviour changes. **Status stays `IN PROGRESS`**: Part 2b (Staging) follows.

### 9.1 Understanding (facts read on `0a8b7acf`)

- The E2E composition (`apps/api/src/test-support/e2e-server.ts`) runs the real Diagnosis, Supply, Trust & Risk, Home Intelligence and Fulfillment applications and routes, the real Authorizer and PostgreSQL. It has **no worker**: no Fulfillment job runs and the in-process outbox dispatcher feeds only Customer & Identity's property consumer, so neither automatic matching, nor offer expiry, nor the suspension consumer (which writes `ASSIGNED_TECHNICIAN_UNAVAILABLE`, the source of the takeover's dispatch-exception entry) happens by itself.
- The control server already authors the compliance, freshness, scheduling and booking-blocks fixture versions; none authors a matching version. The Trust & Risk authoring routes are real and staff-reachable, so the matching version can be made exactly as run sheet phase 2 makes it.
- Getting a technician to `ACTIVE` takes the whole Wave 3 path (`vs-003-onboarding.spec.ts`, ten tests); the existing Fulfillment fixture (`seedFulfillmentWorld`) seeds an ACTIVE technician together with a request and an offer, which this journey must make through the real booking and matching instead.
- No operation returns a `SUSPENDED` technician to `ACTIVE` (`domains/marketplace-supply/src/domain/state-machines/transitions.ts`, OD-SUP-003-02).

### 9.2 Decisions (recommended options adopted)

| ID | Decision | Alternatives rejected |
| --- | --- | --- |
| P2a-1 | One serial spec `tests/e2e/src/specs/vs-004-book-match-dispatch.spec.ts`, eight tests in run-sheet order (B5 to B8, phase 3 then 1, phase 2, phases 4 to 8, the phase 5 fallback with a decline, phase 9, phase 10, and phase 11 (the suspension and takeover, run sheet phase 11 since the review) last). Contexts: one Homeowner (device zone `Asia/Tokyo`, so a label in Central Time proves the area's zone), two Technicians; staff as two staff principals (A authors, B approves) on the real `/manage` routes | Three specs (the phases share one world: the case, the company, the versions) |
| P2a-2 | It runs in the `chromium` project, which it ends (`vs-` sorts last): its versions must not be active while the earlier fail-closed specs run, and the `technician` project (which depends on `chromium`) runs after it; `afterAll` retires the matching version through Staff B's real route and the scheduling fixtures through the control server | The `technician` project (its glob is `(tech|ful)-`; renaming the spec breaks the plan's file name) |
| P2a-3 | Named stand-in S1, `POST /fulfillment/technicians`: the Wave 3 onboarding OUTCOME (membership, role, ACTIVE, one VERIFIED credential of the fixture code), nothing else; trade, skill, technician skill, zone and availability go through the real routes and screens | Re-running the onboarding per technician (repeats VS-003's proof, doubles the run); `seedFulfillmentWorld` (seeds the request and offer this journey must make) |
| P2a-4 | Named stand-in S2, `POST /fulfillment/jobs/run`: the worker's `match`, `retry` and `expire` jobs composed as `fixora-worker` composes them with `FULFILLMENT_MATCHING_ENABLED` on (`createFulfillmentWorker` over `composeFulfillmentPorts` on the decision pool), each run once on demand and optionally `advance_minutes` later than the wall clock (the jobs' own clock option, as the FIX-FUL-009 suite drives them); the API keeps the wall clock | A short fixture offer expiry (a matching value that is not the decided 120 minutes); a worker process (no Redis in the E2E harness) |
| P2a-5 | Named stand-in S3, `POST /fulfillment/consumers`: the worker's Fulfillment consumers fed by the composition's own dispatcher, **off by default** and switched on only around the suspension | Always on (changes what every earlier spec sees after a block or suspension) |
| P2a-6 | The matching version (OD-W4-02 and 03, the decided values 120 minutes, 1 open, 3 tried, the one ordering rule) is authored by Staff A and approved and activated by Staff B through the real Trust & Risk routes, with the run sheet's body; the other versions come from the existing control fixtures, as the lead directed. The booking-blocks version carries the owner's confirmed values (OD-W4-17, confirmed 2026-11-24: 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday, the whole pilot area) as fixture data; on Staging the same values are still created, approved by a second person and activated through the staff calls | A new control fixture for matching (proves less of phase 2) |
| P2a-7 | Who is offered is read, never assumed: the ranking ties on arrival, then rotates by last offer, so the spec finds the one open offer of a request across both technicians | Fixing ranks with unequal availability (tests the ranking, not the journey) |
| P2a-8 | The no-mock rule is a source scan under `pnpm workspace:test`, `scripts/exit-journey-no-mock.test.mjs` (the requirement says "in `tests/e2e`": it scans `tests/e2e/src/specs/vs-*.spec.ts`; it lives under `scripts/` because that is where `workspace:test` runs node tests). Comments and strings are not code; it flags `.route(`, `.unroute(`, `.fulfill(`, `routeFromHAR`, `routeWebSocket`, the mocked-answer helpers and their module | A Playwright spec for a static check |

### 9.3 Test matrix (section 2.9 items to tests)

| Item of section 2.9 | Test (title begins) | What the people see, asserted |
| --- | --- | --- |
| 1 trade, skill, technician skill, availability | "B5 to B8" | staff `createTrade`, `createSkill`, `reviseTechnicianSkills` (200; the company's own route `SUPPLY_SKILLS_LOCKED`); each Technician on **Availability**: "Your windows", "Save availability", "Saved. Fixora confirmed it."; staff reads `getTechnicianEligibility` (eligible), `getTechnicianServiceZones`, `getContractorServiceZones` (the fixture ZIP), `getTechnicianAvailability` (one window) |
| 2 case to a published result with a trade | "phase 3 then phase 1" | reviewer routes conclude with `PLUMBING` (stand-in: processed upload row); the Homeowner's result page |
| 3 fail closed first, then the versions | "phase 3 then phase 1", "phase 2" | `listPolicies` none active; result page without "Request a technician", the booking page "Requests are not available for this result", the direct call 422 `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`; Technicians "No offers right now"; then four versions active, matching by A then B |
| 4 book, leave, return | "phases 4 to 8" | a morning block labelled "<Day>, <Month> <d>, morning, 8 AM to 12 PM, Central Time"; "Your request", "Looking for a technician"; after M is booked, the result page lists exactly one request (so the refused call of phase 1 created none) and links to it |
| 5 matching, accept, My jobs, visit time | "phases 4 to 8", "phase 5 fallback" | the matching job offers it (events `matching_started`, `match_candidates_generated`, `job_offered`); Job offers card (area, "Open until"); "Accept this job", "Accepted. Fixora confirmed it.", "Your assignment"; Homeowner "A technician is assigned"; My jobs card (zone, "Not set yet."), "Set the visit time", "Visit time set. Fixora confirmed it.", "Confirmed."; Homeowner "Your appointment is scheduled" and "Your appointment" with the window label equal to the Central Time label, not the device's. Fallback: `startMatching`, `generateMatchCandidates` (`OFFERING`, 2 admitted), `offerJob`; the first Technician declines ("Decline this offer?", "Declined. Fixora confirmed it."), the request is listed `OFFERING` for a person, `offerJob` again offers the other Technician, who accepts and schedules |
| 6 on the way, arrived | "phases 4 to 8" | only "I'm on my way" first; arrived before en route 409 `FULFILLMENT_INVALID_STATE_TRANSITION`; "Marked en route. Fixora confirmed it." and Homeowner "Your technician is on the way" ("This is not live tracking."); "Marked arrived. Fixora confirmed it." and "Your technician has arrived" |
| 7 forced failure | "phase 9" | the first offer expires (job 3 h on), the other Technician is offered, that expires (6 h on), the retry routes to a person; the first Technician's offer page "This offer has expired" with no answer buttons; `listOpenDispatchExceptions` `MANUAL_DISPATCH`/`CANDIDATES_EXHAUSTED`; Homeowner "A person is looking at your request"; `assignTechnician` of the technician whose offer expired 200; that Technician finds F in My jobs and sets the visit time |
| (run sheet phase 10) | "phase 10" | one Technician, two tabs, Accept at once: both tabs "Accepted. Fixora confirmed it.", one assignment, one `ACCEPTED` offer |
| 8 suspended assignee, takeover | "phase 11" | after `suspendTechnician` (consumers on): "No change can be made from here.", no "I'm on my way", a press 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`; the request listed `SCHEDULED`/`TECHNICIAN_SUSPENDED`; `takeOverServiceRequest` at the listed version: `MANUAL_DISPATCH`, `STAFF_TAKEOVER`, the visit cancelled; the displaced page "not available to you", gone from My jobs; Homeowner "A person is looking at your request"; `assignTechnician` of the other Technician, who sets the visit time |
| 9 one correlation id per hop | the tests that make hops: "phases 4 to 8", "phase 5 fallback", "phase 9", "phase 10" and "phase 11" (the set-up tests "B5 to B8", "phase 3 then phase 1" and "phase 2" record none) | each hop's correlation id (the browser's answer header, a staff answer's `meta`, a job run's id) read back through `/rows/by-correlation`, the event types asserted; the table is printed at the end |
| no-mock rule | `scripts/exit-journey-no-mock.test.mjs` | three tests: the specs exist, none breaks the rule, the scan catches each way (and ignores comments and strings) |

### 9.4 Run-sheet findings

Fixed in the run sheet (14 items, wording only; each is what the journey showed):

1. The status banner (not runnable; R-1 to R-5 open) replaced by the Part 2a state and what only Staging can prove.
2. B10: the Homeowner and Technician need no terminal (the script route was withdrawn).
3. Phase 1: "book ... refused 422" cannot be executed on Staging: with no version the screen offers no booking (the booking page says "Requests are not available for this result"), and the staff script refuses `createServiceRequest`. The row now records the screen as the Staging evidence and points at the local proof and Part 1 test 0 for the 422.
4. Phase 2: the id to keep is `data.policy_version_id` (not "`data` id"), and each call sends the previous answer's `version`.
5. Phase 3: case `c159d494` can never move (exit-readiness plan G-1): a new case is started; "BLOCKED: R-1" now reads "on Staging: needs R-1".
6. Phase 5: "BLOCKED: R-5" removed (closed by FIX-SUP-006).
7. Phase 7 rewritten for the screens: My jobs, "Set the visit time", Day and Start, "Send this visit time", "Visit time set. Fixora confirmed it.", "Open the appointment", "Confirmed."; the Homeowner reaches the appointment from the request (no hand-built address; FIX-FUL-007).
8. Phase 8 rewritten: the buttons follow the server's allowed actions; arrived before en route cannot be sent from the screen or by the script, so on Staging the absent button is the evidence and the 409 is the local proof.
9. Phase 9: assigning the technician whose offer expired is accepted (proven locally); the staff-assigned F is then found in My jobs and scheduled (a row added).
10. The suspension and takeover phase (was 9b, now phase 11, after phase 10 and before closing, now phase 12): no operation lifts a suspension on `main` (OD-SUP-003-02); an IRREVERSIBLE warning above its table and in its Suspend row, a pre-flight line B12 requiring a second active, eligible technician and naming the one suspended permanently, and what is lost if it is skipped (GAP-1 and GAP-2 unproven on Staging).
11. Closing (now phase 12): four Fulfillment fixture versions are retired, not three (booking blocks was missing).
12. Evidence: no audit-file lines exist for the Homeowner's and Technician's screen steps; the takeover's events added; the local evidence table named as the reference.
13. Known limits: the "appointment only through an address" limit is gone; replaced by "no list of requests" (reached from the result page).
14. Readiness R-14: every listed operation is a screen step now, and every staff operation the sheet names passes the script's `isAllowed` (checked against the committed contract index).

Needs code (reported, not built here):

- **None blocks the run sheet as written for Staging.** Every step of phases 1 to 10, and of the suspension and takeover phase (11), ran on the real screens and staff routes. The items that stay outside the screens are already recorded known limits: no route lists eligibility blocks (phase 0 reads the database), no Operations screen (the script), no list of a homeowner's requests, no reinstatement after a suspension (OD-SUP-003-02, a founder item, not code to build in Wave 4).
- Phase 11 on Staging needs a **second** active technician of the company (data: a second Wave 3 onboarding), or it stays shown by this journey and `ful-008-takeover.spec.ts`.

Flake found and fixed in the spec itself (not product): the outbox rows of one transaction share `recorded_at`, so the order of `job_accepted` and `technician_assigned` read back by correlation is not defined; the third of the first three runs failed on it. The journey now compares event types sorted.

### 9.5 Completion record (Part 2a)

Files: the spec `tests/e2e/src/specs/vs-004-book-match-dispatch.spec.ts`; the scan `scripts/exit-journey-no-mock.test.mjs`; test-support only in `apps/api/src/test-support/e2e-server.ts` (three control endpoints) and `e2e-fulfillment.ts` (`seedActiveTechnicians`); harness `tests/e2e/src/harness/fulfillment-fixtures.ts` and `index.ts`; `tests/e2e/README.md`; the run sheet and its Readiness appendix (state proven on the local stack); this section. No pinned count moves (no route, operation, permission, policy, matrix row or retention class).

Evidence on the branch (own database and ports; `apps/api/dist/e2e` rebuilt by hand with `tsc -p tsconfig.e2e.json`):

- The journey alone, `--project=chromium`: the first three runs were pass, pass, **fail** (the event-order flake of section 9.4, fixed); after the fix five consecutive runs, each 8 passed (about 25 s).
- The whole `technician` project with its `chromium` dependency: 394 passed. A first run with the web server on a non-default port failed 27 mocked homeowner tests (`ho-003-dashboard`, `ho-003-mocked`, `ho-009-tracking`, `ho-010-technician-status`), which hard-code the CORS origin `http://127.0.0.1:3101`, and so skipped the technician project; on port 3101 every test passed. Not caused by this change; recorded for the harness (those mocks could read `WEB_ORIGIN`).
- `pnpm build`, `lint`, `format:check`, `typecheck`, `test:architecture`, `workspace:test` (1427 passed, 0 failed), `turbo run test --concurrency=1`, `contracts:validate`, `events:validate`, `check-planning-docs`: all exit 0.
- Break by hand: a `home.route('**', (r) => r.fulfill({}))` line added to the journey turned the scan red (rules `route` and `fulfill` on that line); restored, green.
- Not run: the repository-wide `test:integration` (as instructed), and anything on Staging (Part 2b).

### 9.6 Review round (STANDARD, independent; 2026-11-24)

No blocker; two majors and five minors, all fixed:

- **M1:** the booking-block hours are decided (the owner confirmed OD-W4-17 on 2026-11-24: 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday, the whole pilot area). The run sheet (the booking-blocks source row, R-11), the spec header, P2a-6 and the control-server comment now say "the owner's confirmed values"; the local fixture carries them as fixture data, and on Staging the version is still created, approved by a second person and activated through the staff calls.
- **M2:** the suspension and takeover phase is now phase 11, after phase 10 and before closing (phase 12), renumbered everywhere in the run sheet and the Readiness appendix and in the journey's test title; an IRREVERSIBLE warning stands above its table and in its Suspend row; pre-flight B12 requires a second active, eligible technician and names the one suspended permanently; "optional" is replaced by what is lost if it is skipped (GAP-1 and GAP-2 unproven on Staging).
- **m1:** the no-mock scan catches the interception names as identifiers (aliasing, destructuring, `.bind`, a call split across lines), bracket access, `addInitScript` and `fetch` assignments in a spec, and scans the harness modules a spec reaches through imports and re-exports for interception; 21 node tests, one negative test per form; remaining limits in its header (names built at run time, a separate mock process, `eval`, regular-expression literals read as code).
- **m2:** `afterAll` runs every clean-up step in its own try and reports the first error; the contexts are guarded; the matching version is recorded as soon as it is created; the README names exactly what the spec retires (the matching version, the scheduling and booking-blocks fixtures) and what stays (compliance, freshness).
- **m3:** phase 1 asserts the dispatch-exception list is empty; the last check asserts exactly one live assignment per request (two in all for T, one ended by the takeover) and no open offer; the match, assignment and takeover hops compare exact sorted event sets; the offer card asserts "Open until". The control row read gained `live_assignments`.
- **m4:** section 9.3 names the tests that record hops and places "exactly one request" after M; the findings list states its count (14).
- **m5:** the run sheet's evidence list and R-9 name what only Staging proves (the scheduled job lines, the unfulfilled-request escalation job, the consumers over Redis); the README states the stand-in's differences from the worker and the port 3101 need of the mocked homeowner specs; the technician seed is safe to call twice (role assignment and technician row not duplicated).

Re-run after the fixes (`apps/api/dist/e2e` rebuilt by hand): the journey three times in a row gave fail, pass, pass. The failure was the phase 1 booking page under a machine load average of about 10: the "Requests are not available for this result" view took longer than the default five-second wait. That one wait is now 20 seconds; three more runs in a row passed (8 of 8 each, about 25 s). The whole `technician` project with `chromium` on port 3101: 394 passed. `pnpm build`, `lint`, `format:check`, `typecheck`, `workspace:test` (1445 passed, 0 failed) and `check-planning-docs`: all exit 0.

## 10. Part 2b: the Staging run record (2026-11-26)

The run of `docs/runbooks/dispatch-staging-run.md` on Staging, at `main` `5ee19002` (API and worker `service_version` `5ee1900230a3`). The owner signed every identity in and sent every staff command from their own terminals through `scripts/staff/staff-call.mjs` (audit files `run-vs004-staff-a.jsonl`, 49 calls, and `run-vs004-staff-b.jsonl`, 28 calls); the lead drove the homeowner and technician screens in the owner's browser and read Staging's database read-only. All records are synthetic. Times are UTC.

### 10.1 Identities and records

| What | Id | Note |
| --- | --- | --- |
| Staff A | `d7f95450` | authored the fixture versions, dispatch and Supply decisions |
| Staff B | `91b77da4` | approved, activated and retired the fixture versions; concluded the case; onboarded technician 2 |
| Homeowner | `41b92734` | home `ee600bb7` (ZIP 77407), case `b3206272`, concluded HVAC by Staff B |
| Technician 1 | `865ab3af` (user `25df2da8`) | suspended in phase 11, for good |
| Technician 2 | `8df04bf5` (user `7e5f8a45`) | onboarded in this session; availability given only in phase 11 |
| Request M | `90607e54` | appointment `2a2ee197`, Sat 28 Nov 9 to 11 AM CST |
| Request F | `18d3b56f` | the forced failure |
| Request R | `16e47f68` | the two accepts, then the takeover (it stands in for the run sheet's request T) |
| Fixture versions | scheduling `7127918b`, booking-blocks `dbf97f30`, matching `bfaa417f`, eligibility-freshness `f8567496` | active 15:00 to 15:17, retired 21:45 to 21:47 |

### 10.2 Checklist of section 8

| Item | Result | Evidence |
| --- | --- | --- |
| 1 Identities, result, versions | PASS | trades and skills created by Staff A (`createTrade`, `createSkill`); four fixture versions created and validated by A, approved and activated by B (the matching version's first activation answered `VERSION_CONFLICT`, repeated at 15:17:05) |
| 2 The journey on the screens | PASS | M: booked 15:29:31, offered by the worker 15:30:21, accepted 15:30:55, scheduled 15:32:04, en route 15:32:31, arrived 15:32:57; each homeowner card followed |
| 3 Forced failure | PASS | F offered 15:32:21, left unanswered, `job_offer_expired` 17:32:23, `manual_dispatch_required` (`CANDIDATES_EXHAUSTED`) 17:33:23; `listOpenDispatchExceptions` listed it; `assignTechnician` by Staff A 21:11:03, 200 (correlation `4e95985c`); the technician found it in My jobs and set Mon 30 Nov 9 to 11 AM CST |
| 4 Two accepts, one assignment | PASS (D-10: one technician, two tabs) | R offered 21:12:28; "Accept this job" pressed in two tabs; both settled on "Accepted. Fixora confirmed it."; one `fulfillment.assignments` row, one `job_accepted`, one `technician_assigned` (correlation `40cfee29`) |
| 5 Jobs on their schedule | PASS | the worker matched M, F and R within a minute of each booking; expiry and retry ran one minute apart (17:32:23, 17:33:23); after closing the jobs log `fulfillment job deferred`, reason `MATCHING_SWITCHED_OFF`. No eligibility block arose, so the block consumer did not fire |
| 6 GAP-1 and GAP-2 | PASS, one row not shown | see 10.4 |
| 7 Gaps for later waves | recorded | no notification of an offer or an arrival (Wave 7); no payment (Wave 6); a work order is created at each assignment (`work_order_created`) but nothing of the visit after arrival was exercised here (Wave 5 screens are merged, their Staging run is FIX-VS-005's) |
| 8 Cleanup | done as far as routes allow | four fixture versions `RETIRED`; `FULFILLMENT_MATCHING_ENABLED` false; `https://localhost:3003` removed from the API's origins; `apply.mjs verify --environment staging` passes (10 services); the booking page again says "Requests are not available for this result". What stays, all synthetic: M, F, R with their offers, assignments, appointments and work orders; the case and review; both technicians and the company; the trade and skill rows |

Fail closed first (phase 1): no active Fulfillment version in `listPolicies`, no "Request a technician", an empty dispatch-exception list, "No offers right now".

### 10.3 Outbox events per hop (read from `platform.outbox_events`; every row published, none unpublished at the end)

| Request | Hop | Event types | Actor | Correlation |
| --- | --- | --- | --- | --- |
| M | booking | `service_requested` | homeowner | `32d87926` |
| M | matching job | `matching_started`, `match_candidates_generated`, `job_offered` | system | `e41bc4cd` |
| M | accept | `job_accepted`, `technician_assigned`, then `work_order_created` | technician 1 | `b6ff5f32` |
| M | schedule, en route, arrived | `appointment_scheduled`, `technician_en_route`, `technician_arrived` | technician 1 | `eaebeb1d`, `512a9fc8`, `38be4bc4` |
| F | booking and matching | as M | | `5a7e499a`, `48daeb8d` |
| F | expiry, retry | `job_offer_expired`; `manual_dispatch_required` | system | `0cc3b9b7`, `8fbba1c9` |
| F | staff assignment | `technician_assigned`, `work_order_created` | Staff A | `4e95985c` |
| R | booking, matching, accept, schedule | as M | | `1b7b43bd`, `4cb2cbb8`, `40cfee29`, `5cb6e816` |
| R | takeover | `manual_dispatch_required`, `appointment_cancelled` | Staff A | `af28ad67` |
| R | reassignment | `technician_assigned`, `work_order_created` (the earlier work order superseded) | Staff A | `b6a551a0` |
| R | new visit time | `appointment_scheduled` | technician 2 | `1ff02119` |

The hops match the Part 2a table, with `work_order_created` added by Wave 5's consumer. Audit rows: `service_request.assign` (twice), `technician.suspend`, `service_request.take_over`, `work-order.create`, `work-order.supersede`, each under the staff call's correlation id.

### 10.4 Phase 11 (irreversible; the owner approved it by sending the command)

| Step | Time | Outcome |
| --- | --- | --- |
| `suspendTechnician` technician 1, Staff A | 21:31:09 | 200, `SUSPENDED` version 13 (correlation `8df56b47`) |
| Worker flags | within about a minute | `listOpenDispatchExceptions`: M, F and R, each `SCHEDULED`, `TECHNICIAN_SUSPENDED` |
| GAP-1, the suspended technician's screen | | profile "Suspended ... you cannot take work"; R's appointment page shows the visit and "No change can be made from here.", with none of the three buttons it had before |
| `takeOverServiceRequest` R, Staff A (fresh sign-in) | 21:39:16 | 200: `MANUAL_DISPATCH`, ended assignment `33344e3a` `STAFF_TAKEOVER`, appointment `3806e325` cancelled (correlation `af28ad67`); the homeowner's page says "A person is looking at your request" |
| `assignTechnician` R to technician 2, Staff A | 21:40:42 | 200, `ASSIGNED` (correlation `b6a551a0`) |
| Technician 2 | 21:42:24 | R in My jobs; visit set Tue 1 Dec 10 AM to 12 PM CST; the homeowner's page says "Your appointment is scheduled" with that window |

**Not shown on Staging:** that R is gone from the suspended technician's My jobs after the takeover (the tab's session had ended; the local proofs stand: Part 1 test 6c and `ful-008-takeover.spec.ts`). **Left as they are:** M (arrived: a takeover would be refused `VISIT_UNDER_WAY`, OD-FUL-008-01) and F stay flagged `TECHNICIAN_SUSPENDED` with the suspended technician; nothing resolves M today.

### 10.5 Deviations from the run sheet

- The offer for F was resolved about three and a half hours after its expiry, not at once (the session paused).
- R served as request T; no fourth request was booked.
- Technician 2 was onboarded in the session (not before it) and got availability only in phase 11, so matching could not offer M, F or R to them.
- The first case (`fad3bff6`, home `9d9bbe34`) could not be booked; a new home and case were used (finding 1).

### 10.6 Findings

1. **A home created before its ZIP was covered never gets a market.** The market is resolved only when the address is saved, and no screen edits an address, so the booking offer is null for good and nothing tells the homeowner why. Needs a re-resolution on coverage change and an address edit.
2. **Run sheet, phase 3:** the held case is routed to review by the AI worker itself, so `listHeldCases` is empty and `routeHeldCaseToReview` is not needed.
3. **Run sheet, phase 3:** `startHumanReview` and `concludeHeldCaseWithResult` take the case's version as `expected_version`, not the review's.
4. The result page shows the "booking not available" placeholder text beside "Request a technician".
5. Two staff identities signed in to one browser end each other's sessions; each needs its own browser application.
6. The technician app's session ended when a staff identity signed in at `https://localhost:3003` in the same browser; the same care applies.
7. A suspension flags every request the technician holds, including one whose visit is under way (M), which no operation can then resolve (OD-FUL-008-01).
8. The staff script's commands are slow to drive by hand (version numbers and power-action sign-ins); the Operations workbench (FIX-OPSW-006) removes this.

No finding blocks the acceptance criteria.
