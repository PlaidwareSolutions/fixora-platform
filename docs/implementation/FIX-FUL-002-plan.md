# FIX-FUL-002 - Phase 1 Plan (Marketplace Fulfillment: command/query application layer)

**Requirement:** `docs/requirements/wave-4/FIX-FUL-002.md` (Wave 4, sequence 03 of 14, P0; owner `marketplace-fulfillment`).
**Branch / worktree:** `req/FIX-FUL-002-fulfillment-commands`, `/Users/nawaz/projects/fixora-ful2`, based on FIX-FUL-003's final head `6f568496`. FUL-003 is treated as settled.
**Status of this document:** Phase 1 plan only. Nothing is implemented, committed or pushed. The lead decides the numbered questions in section 19 before code starts.
**Review tier proposed:** HIGH for Part B (concurrency, authorization, assignment exclusivity); HIGH for Part A as well because it adds the cross-domain eligibility ports and the policy reader (hard-eligibility, invariants 1 and 4, fail-closed S6). Independent security review on both parts.
**Founder inputs cited as "founder round 12" (decided 2026-11-10, the record lands in the reconciliation PR):** OD-W4-02 = A, OD-W4-03 = A, OD-W4-04 = A, OD-W4-11 = A, OD-W4-12 = A; also OD-W4-01 = A (round 11). Still open and failing closed: OD-W4-05, 06, 07, 08, 09, 10, and the new OD-W4-14 proposed here.

---

## 1. Check before building

| Step | Finding |
| --- | --- |
| Dependencies | FIX-FUL-001 (schema, migration `0041`, repositories) and FIX-FUL-003 (pure rules, final head `6f568496`) are in place. The `application/` directory of the domain is empty (`.gitkeep`); `contracts/events.ts` is `export {}`; no permission, route, policy, event or port exists for Fulfillment. |
| What the rules already do | `domain/state-machines/*` are pure: `startMatching`, `beginOffering`, `escalateToManualDispatch`, `cancelRequest`, `markUnfulfilled`; `createJobOffer`, `sendOffer`, `acceptOffer` (each returns a `requestClaim`; accept returns sibling `withdrawals`), `declineOffer`, `expireOffer`, `withdrawOffer`, `offersToWithdrawForAdmission`; `assignTechnician`, `dispatchTechnicianManually`, `endAssignment`; `openAppointment`, `scheduleAppointment`, `confirmAppointment`, `markTechnicianEnRoute`, `markTechnicianArrived`, `rescheduleAppointment`, `cancelAppointment`, `markNoShow`; `selectCandidates` and the finding checks in `eligibility.ts`. Every rule takes `now`, the loaded aggregates and an eligibility finding as arguments; none reads a clock, a database or another domain. The composition the commands must reproduce is `infrastructure/repositories/rules.test-support.ts`. |
| What the rules deliberately do NOT do | (a) No maximum age for an eligibility finding (D-18 left it to FUL-002 or an OD row). (b) No booking window arithmetic: no 2-hour length, no lead time or horizon, no reschedule count, no side of a reschedule. (c) No overlap check across a technician's different requests (`requireNoOtherLive` is per assignment). (d) No offer limit, expiry length, or order. (e) No trigger for `SCHEDULED -> CONFIRMED` (gap A-8). (f) No cancellation trigger or reason list (A-1, OD-W4-10). (g) No location write (`LOCATION_CAPTURE_DECIDED` is false in the repository). All of these are this requirement's, and each takes its number from a versioned policy, never a constant. |
| Schema gaps found | The 0041 schema has **no** storage for the homeowner's availability windows (OD-W4-04 A), **no** record of who rescheduled (the "each side twice" limit), **no** technician column on `appointments` (so the "no overlapping appointments per technician" rule has no mechanical guard), and **no** index to read "least recently offered" per technician. Migrations are therefore needed (section 11). |
| Platform facts that shape the design | (1) `DATABASE_SERIALIZATION_FAILURE` (503, retryable) exists in `platform/database` and its README says the package "implements no retry loop"; the API pipeline has no server-side retry either. So the retry location is a decision (section 5.4). (2) ADR-0011 T1: a transaction writes one domain schema; S3: `EvaluatePolicy` is the only synchronous command and runs on the decision pool before the caller writes; S2: other domains are reached only through ports declared in this domain's `src/application/ports/` and implemented by the composition root over the provider's facade; S4: the port graph is acyclic and facts of an upstream domain arrive as route input; S6: any port failure, timeout or unknown answer fails closed for hard eligibility and policy; P1: calls made while a transaction is open use the decision pool. (3) HTTP idempotency (FIX-API-003) is applied by the pipeline in the route's transaction; the house pattern (FIX-SUP-002, FIX-DIAG-002) uses a fresh `operationId` per handler run recorded in the domain's own key table, so an HTTP replay never reaches the command. (4) Supply's and Diagnosis's public facades today expose only a handful of reads (`contractorExists`, `isTechnicianOfContractor`, `technicianAffiliation`; Diagnosis types only), so the eligibility and availability reads this requirement needs must be added to those facades (additive, section 8). (5) Trust & Risk's only generic public calls are `evaluatePolicy` and `getRetentionHolds`; a policy decision returns outcome and reason codes, **not** the version's parameter values, so reading a number such as the offer expiry needs either a new generic Trust & Risk read or policy-encoded decisions (section 6.4). |
| Precedent followed | FIX-SUP-002 (commands own audit; transition service; route-level organization resolution), FIX-SUP-003 (pure operations plus a plan-table), FIX-SUP-004 (events appended beside the audit row by a later requirement), FIX-DIAG-002 (`runtime.ts`, `Command<I,R>` shape, ports, `SafetyPolicyPort` over `EvaluatePolicy`), FIX-RISK-013 (`GetComplianceRequirements`: a versioned policy read as data), ADR-0010. |

## 2. Scope boundary and the W4-C4 split verdict

### 2.1 What this requirement ships

Commands (the fifteen of specification section 7) plus the one the amendments add (W4-C2, ambiguity A-1) and three internal application operations that have no route:

| # | Command | Part | Route? | Notes |
| ---: | --- | :-: | :-: | --- |
| 1 | `CreateServiceRequest` | A | yes | Homeowner. Also stores the homeowner's availability windows (OD-W4-04 A) and checks the booking policy (bookable trade, standard urgency only: OD-W4-12 A). |
| 2 | `StartMatching` | A | yes (staff/system) | `CREATED -> MATCHING`. Called by the FIX-FUL-004 job `MatchServiceRequest`, by the audited script (OD-W4-01), and by a staff actor. |
| 3 | `GenerateMatchCandidates` | A | yes (staff/system) | Hard eligibility first, then the OD-W4-03 order; `MATCHING -> OFFERING` or `-> MANUAL_DISPATCH`. |
| 4 | `OfferJob` | A | yes (staff/system) | Serial: one offer at a time (OD-W4-02 A); creates and sends in one transaction. Escalates to manual dispatch after the policy's candidate count. |
| 5 | `EscalateManualDispatch` | A | yes (staff/system) | `MATCHING|OFFERING -> MANUAL_DISPATCH`; withdraws open offers in the same transaction. |
| 6 | `CancelServiceRequest` (amendment A-1, new) | A | yes | Requester cancels; `cancelRequest`; ends an active assignment and withdraws open offers and live appointments. Consequences are not applied (OD-W4-10 A). |
| 7 | `AcceptJobOffer` | B | yes | One transaction: acceptance plus assignment (hand-off a). |
| 8 | `DeclineJobOffer` | B | yes | Technician. |
| 9 | `ExpireJobOffer` | B | system | Time-driven; the job that calls it is FIX-FUL-004's. |
| 10 | `AssignTechnician` | B | yes (staff) | The manual-dispatch path (`MANUAL_DISPATCH -> ASSIGNED`, invariant 6). The offer path is the internal assignment step of `AcceptJobOffer`; there is deliberately no route that assigns from an offer. |
| 11 | `ScheduleAppointment` | B | yes | Opens and schedules in one transaction; validates against the booking policy and the technician calendar. |
| 12 | `RescheduleAppointment` | B | yes | Either side; counted per side. |
| 13 | `CancelAppointment` | B | yes | Records the outcome, applies nothing (OD-W4-10 A). |
| 14 | `MarkTechnicianEnRoute` | B | yes | Assigned technician; no location. |
| 15 | `UpdateOperationalLocation` | B | yes | **Refuses** (`FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED`) while OD-W4-05 is open. Authorizes the technician, then refuses before reading the body's coordinates. |
| 16 | `MarkTechnicianArrived` | B | yes | Assigned technician. |
| i-1 | `withdrawAdmission` (internal) | B | no | Withdraws an admission together with `offersToWithdrawForAdmission`, request-first (section 5.2). FIX-FUL-004 consumers call it. The only permitted caller of `withdrawCandidate` (mechanical guard G-5). |
| i-2 | `ConfirmAppointment` (internal or route, question 6) | B | tbd | The A-8 trigger. |
| i-3 | `advanceOffering` (internal) | A | no | The shared "pick the next candidate or escalate" step used by `OfferJob`. |

Queries (specification section 8, purpose-built DTOs): `GetServiceRequest`, `GetMatchCandidates`, `GetJobOffer`, `GetAssignment`, `GetAppointment`, `GetTechnicianETA`, `ListOpenDispatchExceptions`, plus the amendment list queries (A-5): `ListMyJobOffers` and `ListMyAppointments` (technician), and `ListMyServiceRequests` (homeowner; FIX-HO-009 needs it). `GetTechnicianETA` returns `available: false` with the closed reason `NO_ETA_SOURCE` (OD-W4-06 default: no ETA); it never computes one.

### 2.2 What it does not ship

Events and consumers, outbox rows, the event registry entries, and every time-driven job (`MatchServiceRequest`, `ExpireJobOffers`, `DispatchRetry`, `UnfulfilledRequestEscalation`, `RecalculateETA`, `AppointmentReminderProjection`): FIX-FUL-004. The authorization matrix and failure battery as a whole, the OD-W4-01 fallback test and the duplicate-delivery battery: FIX-FUL-005 (this requirement still ships its own authorization tests per command; FUL-005 proves the whole matrix). Notifications (Wave 7, OD-W4-07: in-app only, nothing is sent). Payment, price, fees (Wave 6). Work-order creation (Wave 5; this requirement leaves the assignment fact for FUL-004's `TECHNICIAN_ASSIGNED`). A routing vendor (OD-W4-06). `markUnfulfilled` and `markNoShow` triggers (FUL-004 owns the time-driven moves; the operations stay unused here, recorded as A-2 / OD-W4-10). Technician-facing addresses (OD-W4-09 pending).

### 2.3 W4-C4 check: is FUL-002 too large for one pull request? Verdict: YES, split into two parts, A then B (stacked)

Measured by the plan itself: 16 commands + 3 internal operations, 9 queries, 3 cross-domain ports (Supply, Trust & Risk, Home Intelligence) plus route-level inputs from Diagnosis and Identity, 3 declared policies and a policy-values read, ~40 permissions' worth of route surface, 2 or 3 migrations, an OpenAPI delta of roughly 25 operations, and the HIGH-tier concurrency design of section 5 including a technician-calendar lock. A single review of that is not honest. The split is along the line the requirement itself suggests, and it is also the line where the review risk changes character:

* **Part A, "requests and candidates"**: commands 1 to 6, `advanceOffering`; queries `GetServiceRequest`, `GetMatchCandidates`, `ListMyServiceRequests`, `ListOpenDispatchExceptions`; the three policy declarations and the policy-values read; the Supply, Trust & Risk and Home Intelligence ports with their composition adapters; ranking; the runtime, error codes, DTOs; migration `0042` (fulfillment) and the Identity permission seed for Part A; OpenAPI for Part A routes. After Part A, a request can be created, matched, offered and escalated; nothing can be accepted (the route does not exist). It is useful on its own: the audited script (OD-W4-01) can already drive create, match, offer and `ListOpenDispatchExceptions`.
* **Part B, "offers, assignment, appointments"**: commands 7 to 16, `withdrawAdmission`, `ConfirmAppointment`; queries `GetJobOffer`, `GetAssignment`, `GetAppointment`, `GetTechnicianETA`, `ListMyJobOffers`, `ListMyAppointments`; the technician-calendar guard and reschedule record (migration `0043`/`0044`); the concurrency integration battery; OpenAPI for Part B.

Part B stacks on Part A (retarget before deleting a base branch). Both parts keep **one catalog row** (FIX-FUL-002 "may land in two parts"); no catalog change is needed unless the lead prefers two rows (then it is W4-C4 applied). FUL-004 starts after Part B merges. The reconciliation marks FUL-002 DONE only after both parts are on `main`.

---

## 3. Command-by-command decision list (specification section 24)

Common shape for every command (section 5 and house style): `Command<Input, Result>` over the caller's `Transaction`; the actor is `request.actor` from the authenticated context, **never** a body field (a unit test sends `actorUserId`, `technicianId` and `requesterUserId` in bodies and the schema rejects them as unknown properties); `operationId` is a fresh uuid per handler run (system callers pass a deterministic one so a job retry dedupes) and is recorded in `fulfillment.aggregate_operations` before the state change; a refusal propagates and rolls the caller's unit of work back; every command ends by passing its `TransitionRecord`s to the transition sink (section 9), writing one audit row, and incrementing the outcome counter.

| Command | Actor and authorization (server-side) | Aggregate / transition | Policy and ports | Writes (all `fulfillment`) | Failure behaviour |
| --- | --- | --- | --- | --- | --- |
| `CreateServiceRequest` | `service-request.create`, resource type `property` (the Authorizer checks the property grant); command re-checks `requesterUserId = actor` | new request in `CREATED` | route supplies: Diagnosis facts (case ready, trade code, not safety-held) and Home Intelligence geography (service region, subject path). Booking policy `fulfillment.scheduling` evaluated: bookable trade, windows inside the lead/horizon bounds | `service_requests`, `request_availability_windows`, `aggregate_operations`, decision row (policy name/version/outcome) | trade not bookable, urgency not `STANDARD`, no windows, window outside bounds: refusal, nothing written. No active scheduling policy: refusal `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE` (fail closed: "anything outside the supported list is refused") |
| `StartMatching` | `dispatch.match` (staff) or system actor `fulfillment.matching-job` | request `CREATED -> MATCHING` | none | request (CAS), attempt row `AUTOMATED STARTED` | invalid state: `FULFILLMENT_INVALID_STATE_TRANSITION` |
| `GenerateMatchCandidates` | as `StartMatching` | `MATCHING -> OFFERING`, or `MATCHING -> MANUAL_DISPATCH` | matching policy; Supply candidate/eligibility/availability ports; TR block state (through Supply's eligibility, section 8); HI zone | `match_candidates` (via `addCandidates`), decision rows, attempt row, request move | **No active matching policy, no eligible candidate, any port unknown/failed: request goes to `MANUAL_DISPATCH` with a recorded reason code** (`NO_ACTIVE_POLICY`, `NO_ELIGIBLE_CANDIDATE`, `ELIGIBILITY_UNDETERMINED`, `POLICY_UNAVAILABLE`). This is a committed outcome, not a rolled-back error |
| `OfferJob` | as above | candidate -> offer `CREATED -> OFFERED`; request stays `OFFERING` | matching policy (limits + expiry); fresh eligibility finding for the technician | `job_offers` (create + send), decision row, attempt row | open offer exists, candidate count exhausted -> escalate; eligibility not `ELIGIBLE` for the next candidate -> skip it (recorded) and try the following one, never relax |
| `EscalateManualDispatch` | `dispatch.escalate` (staff) or system | `MATCHING|OFFERING -> MANUAL_DISPATCH` | none | request, withdraws open offers (`withdrawOffer`), attempt row (`MANUAL` if staff, `AUTOMATED` if system) | from any other state: invalid transition |
| `CancelServiceRequest` | `service-request.cancel`, `property`-typed; command re-checks the requester | `cancelRequest`; ends an active assignment (`endAssignment`, legal after `CANCELLED`); withdraws open offers; cancels live appointment (`cancelAppointment` is legal on a closed request) | none (OD-W4-10 A: record, apply no consequence) | request, offers, assignment, appointment, decision row with the closed reason | already terminal: invalid transition. Reason code is required and structurally validated; the list is OD-W4-10's (question 9) |
| `AcceptJobOffer` | `job-offer.respond` (technician); route resolves the actor's technician id through Supply; rule `requireOwnOffer` re-checks | offer `OFFERED -> ACCEPTED`; siblings withdrawn; request `OFFERING -> ASSIGNED`; assignment created | fresh eligibility finding (max age, section 7) | request claim, offer, withdrawals (including stale `CREATED`), request move, `assignments`, decision, attempt | see section 5.1; replay returns the prior result |
| `DeclineJobOffer` | `job-offer.respond` | `OFFERED -> DECLINED` | none; **no eligibility needed** | offer, attempt row (`DECLINED`) | not own offer: `FULFILLMENT_ACTOR_NOT_PERMITTED` (same code for unknown, to avoid an existence oracle: question 13) |
| `ExpireJobOffer` | system actor `fulfillment.offer-expiry-job` | `OFFERED -> EXPIRED` | none | offer, attempt row | before expiry: `FULFILLMENT_OFFER_NOT_EXPIRED` |
| `AssignTechnician` | `dispatch.assign` (staff, Operations actor) | `MANUAL_DISPATCH -> ASSIGNED` via `dispatchTechnicianManually` | fresh finding; override path stays off (`OVERRIDE_PATH_AUTHORIZED = false`) | admission (created by `addCandidates` if none current), assignment, request, `MANUAL` attempt, audit row (privileged action) | ineligible technician refused whatever the actor; nothing written |
| `ScheduleAppointment` | `appointment.schedule` (assigned technician; staff on behalf) | `UNSCHEDULED -> SCHEDULED` (opened in the same transaction); request `ASSIGNED -> SCHEDULED` | scheduling policy; technician availability (Supply); homeowner windows; technician calendar | `appointments`, request | window not exactly the policy length, outside lead/horizon, outside both parties' availability, overlapping another live appointment of the technician: refusal with stable codes |
| `RescheduleAppointment` | `appointment.reschedule` (homeowner via property scope, assigned technician, staff) | retire + replacement row, schedule | scheduling policy (side count) | `appointments` (2 rows), `appointment_reschedules` | limit reached: committed referral to a person (question 10) |
| `CancelAppointment` | as reschedule | `-> CANCELLED` | none | appointment, decision row (reason), request stays | `EN_ROUTE`/`ARRIVED`: no cancel row in the table (D-5); refused |
| `MarkTechnicianEnRoute` | `appointment.progress` (assigned technician) | `CONFIRMED -> EN_ROUTE` | none; **no location** | appointment | wrong technician: `FULFILLMENT_ACTOR_NOT_PERMITTED` |
| `UpdateOperationalLocation` | `location.update` (technician) | none | none | **nothing** | always `FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED` until OD-W4-05 is decided |
| `MarkTechnicianArrived` | as en route | `EN_ROUTE -> ARRIVED` | none | appointment | as above |

Idempotency per command: the `operationId` insert (`recordOperation`) makes a repeated handler run with the same id a no-op that returns the current aggregate with `replayed: true`; the same id for a different command is `FULFILLMENT_IDEMPOTENCY_MISMATCH` (as `SUPPLY_IDEMPOTENCY_MISMATCH`). Over HTTP the pipeline's `Idempotency-Key` handles external retries (30-day retention, FD-14). `AcceptJobOffer` additionally has **natural** idempotency: a second accept by the same technician of an offer already `ACCEPTED` with an assignment pointing at it returns the prior result as `unchanged` (acceptance criterion "a retry returns the prior result"); a second accept by anyone else meets `FULFILLMENT_OFFER_ALREADY_ACCEPTED` or, depending on read timing, `VERSION_CONFLICT` or `FULFILLMENT_INVALID_STATE_TRANSITION`.

Audit (specification section 15): privileged and manual actions (`AssignTechnician`, `EscalateManualDispatch` by staff, `CancelServiceRequest`, policy-driven refusals that route to manual dispatch) write a `@fixora/platform-audit` row in the same transaction with ids and closed codes only (no address, no free text, no coordinates). Observability: `fulfillment.commands` counter by operation/result/error_code, a `fulfillment.policy_outcomes` counter, `fulfillmentLogContext` only (FUL-001 D-20).

---

## 4. Queries and DTOs

Purpose-built DTOs, never row types; each has a key-allowlist test (an unexpected field fails). Authorization is declared per route and re-checked at the resource.

| Query | Reader and scope | DTO notes |
| --- | --- | --- |
| `GetServiceRequest` | homeowner (their property scope), staff | state, trade, area, current offer summary; no technician id for a homeowner until assignment, and then `technicianId` only (name/phone come from the Supply facade composed by the route, R1, "policy-limited" per FIX-HO-009 and OD-W4-09 pending) |
| `GetMatchCandidates` | staff only | technician ids, eligibility result, rank, reason codes of the refused; never to a homeowner or technician |
| `GetJobOffer` | the offered technician | **area only** (`tradeCode`, `postalCode`, `serviceRegionId`, window of availability); no `propertyId`, `diagnosticCaseId`, `requesterUserId`, address, name (OD-W4-09 pending: fail closed to area level both before and after acceptance, until the founder decides what acceptance reveals) |
| `GetAssignment` | the assigned technician, the requester (limited), staff | ids and times |
| `GetAppointment` | assigned technician, requester, staff | window, state, timestamps |
| `GetTechnicianETA` | requester, assigned technician, staff | `{ available: false, reason: 'NO_ETA_SOURCE' }` (OD-W4-06) |
| `ListOpenDispatchExceptions` | staff (`dispatch.exception.read`); the script of OD-W4-01 uses this | requests in `MANUAL_DISPATCH`; `OFFERING` requests with no open offer; `ASSIGNED`/`SCHEDULED` requests with no live appointment; reschedule referrals; each with the closed reason from the latest decision. Cursor-paged, oldest first. No age threshold is invented: the age is returned, FUL-004/005 own any alert threshold |
| `ListMyJobOffers` (A-5) | technician (own), states filter, soonest expiry first (`listOffersForTechnician`) | as `GetJobOffer` |
| `ListMyAppointments` (A-5) | technician (own) | as `GetAppointment` |
| `ListMyServiceRequests` (new, flagged) | homeowner (own) | as `GetServiceRequest` |

The specification amendment text (W4-C2) is written in this requirement and proposed in appendix A.

---

## 5. Transaction and concurrency design

### 5.1 `AcceptJobOffer`: one transaction, request-first (binding hand-offs a, b, c, d)

Everything between `BEGIN` and `COMMIT` is one unit of work on the pipeline's transaction (writes only `fulfillment` and the platform idempotency/audit rows: T1).

1. **Operation record.** `recordOperation(offer, operationId, 'AcceptJobOffer')`. `recorded = false` for the same command is the replay path (step 3); a different command name is `FULFILLMENT_IDEMPOTENCY_MISMATCH`.
2. **Read order (hand-off b): request first.** `loadJobOffer(offerId)` by primary key (to learn `serviceRequestId`, `matchCandidateId`), then immediately `loadServiceRequest(offer.serviceRequestId)`, **then** `loadCandidate`, **then** `listOffersForRequest(requestId)`. The sibling list is never read before the request. The reviewer proved the refusal-code equivalence between the claim and the offer compare-and-set holds only under this order; a test pins it by forcing the siblings-first interleaving Q1 and asserting the claim still refuses (see section 14, T-C5).
3. **Replay branch.** If the offer is already `ACCEPTED`, it is the actor's own, and `assignments` holds the active assignment with `job_offer_id = offer.id`: return the prior result as `unchanged` (no write, no sink call). If `ACCEPTED` and not the actor's: the ownership check refuses first (no information about another technician's offer).
4. **Fresh finding.** Outside any row lock (only reads have happened), ask the eligibility port for the technician's finding for this request; the port runs on the decision pool (P1). Port failure, timeout, unknown, a finding older than the policy's maximum age (section 7), or one whose `serviceRequestId`/`technicianId` do not match: the rule layer's `UNDETERMINED` path refuses (`FULFILLMENT_ELIGIBILITY_UNDETERMINED`, `ops_review: true`); nothing is written. The max-age check is the command's, before the rule, so a stale projection cannot reach `requireEligible`.
5. **Pure rules.** `acceptOffer(offer, { actor, request, candidate, finding, siblingOffers, now })` returns `change`, `requestClaim` and `withdrawals`.
6. **Write order (the lock order, section 5.2):** (i) `saveServiceRequest(requestClaim)` **first** (compare-and-set on the version read; this is the exclusivity primitive and the first row lock), (ii) `saveJobOffer(change)` (CAS on the offer version), (iii) every withdrawal in `withdrawals` **plus every remaining `CREATED` sibling** (hand-off d: `acceptOffer` already withdraws siblings `CREATED` or `OFFERED`; the command also asserts that after step iii no open offer is left on the request and fails the transaction if one is), (iv) reload the request (now at claim version + 1, same transaction) and run `assignTechnician({ request: reloaded, candidate, offer: acceptedOffer, finding, activeAssignment, assignedAt: now })`, (v) `saveServiceRequest(assign.request)` (`OFFERING -> ASSIGNED`), (vi) `createAssignment(assign.assignment)` (the repository takes the admission `FOR SHARE` with `withdrawn_at IS NULL`: the write-time backstop of FUL-003 D-16), (vii) decision row, `MANUAL`-free `AUTOMATED` attempt row `ACCEPTED`, transition records to the sink, audit row.
   The claim-then-reload shape is exactly the tested composition in `rules.test-support.ts` (`acceptThroughRules` saves the claim first); using the assignment's own request move as the claim would be shorter but is not the tested shape and would need its own proof, so it is not used (question: none; recorded as a deliberate choice).
7. **Why acceptance and assignment cannot be two transactions (hand-off a).** Between them the request would be `OFFERING` with an `ACCEPTED` offer: a manual dispatch, an escalation, or a late `createJobOffer` could slip through, and a crash would strand an accepted offer without an assignment. One transaction closes this; the unique index `assignments_one_active_per_request_key` stays the final decider for invariant 2.
8. **The loser.** Two simultaneous accepts (same offer, or two technicians) both read request version `v`. One claim wins; the other gets `VERSION_CONFLICT` (409), or, if it read after the winner committed, `FULFILLMENT_INVALID_STATE_TRANSITION` (request no longer `OFFERING`) or `FULFILLMENT_OFFER_ALREADY_ACCEPTED`. All three are legitimate loser outcomes; no test asserts a single one (section 14). `VERSION_CONFLICT` is not retried automatically: the client reads again and sees the result.

### 5.2 Lock order (named, and enforced)

One global order for every command that writes more than one table. Acquiring in any other order is a defect:

1. `fulfillment.service_requests` row (the compare-and-set `UPDATE`, i.e. the claim). Every command that touches offers, admissions, assignments or appointments of a request starts here.
2. The technician-calendar advisory lock (`pg_advisory_xact_lock` on a key derived from the technician id and the string `fulfillment.technician-calendar`), taken **only** by commands that read or write a technician's appointments (`ScheduleAppointment`, `RescheduleAppointment`, `AssignTechnician` when it also schedules). It is acquired after the request row and before any appointment row.
3. `fulfillment.job_offers` rows, in ascending `id` order when more than one (siblings).
4. `fulfillment.match_candidates` (the `FOR SHARE` admission read inside `createJobOffer`/`createAssignment`, and the `withdrawCandidate` update).
5. `fulfillment.assignments`.
6. `fulfillment.appointments`, ascending `id`.

**The known inversion and how this plan removes it.** FUL-003 D-16 records that `withdrawCandidate` locks the admission first and bumps the request second, while claim-first writers lock the request first and the admission second; a reviewer forced a real deadlock. In this plan the application operation `withdrawAdmission` saves a **request claim first** (step 1), then calls `withdrawCandidate`, so for every path that goes through the application layer the order is 1 then 4. The repository method itself is unchanged (FUL-003 settled). To make that a mechanical fact rather than a convention (guard G-5): a source scan (the `boundary.test.ts` family) fails if `withdrawCandidate` is called from anywhere other than `withdrawAdmission` (and the repository tests). A forced-interleaving integration test (T-C8) shows the request-first withdrawal and a concurrent accept no longer deadlock but serialize.

### 5.3 Other commands

* `OfferJob`: read request first, then candidates and offers; claim first (`createJobOffer` returns `{ offer, requestClaim }` and `sendOffer` returns a claim too: both are saved before their row); "one open offer at a time" is the policy's `maxSimultaneousOffers` checked by counting open offers **after** reading under the claim version, so two racing `OfferJob`s serialize on the claim (the loser gets `VERSION_CONFLICT`). The simultaneity limit is deliberately **not** a database index: it is a versioned policy value (OD-W4-02, never a constant), so the guard is the claim plus test T-C3 (two concurrent `OfferJob`s never produce two open offers).
* `GenerateMatchCandidates`: read request, claim by `addCandidates` (it compares and bumps the request version: FUL-001 D-15), then `beginOffering` in the same transaction. A concurrent call loses with `VERSION_CONFLICT`. The port calls (eligibility, availability) happen **before** the first write, on the decision pool.
* `AssignTechnician` (manual): request first; `MANUAL_DISPATCH` only; admission is created through `addCandidates` (CAS) when none is current; `FOR SHARE` backstop; same lock order. If the technician also gets scheduled in the same call (not planned), the calendar lock follows the request row.
* `ScheduleAppointment` / `RescheduleAppointment`: request claim first, then the calendar lock for the **assigned technician of the assignment** (loaded after the claim), then read that technician's live appointments across requests, then check the window, then write. The mechanical backstop is the migration's guard (section 11).
* `CancelServiceRequest`: request claim first; then offers, assignment end, appointments. A concurrent accept loses (claim) or finds the request closed.
* `DeclineJobOffer` / `ExpireJobOffer`: they touch one offer; no request claim is needed for correctness, but both read the request first and save the claim so a decline racing an accept is serialized the same way (a decline that loses meets `VERSION_CONFLICT` or an invalid transition).

### 5.4 Where `DATABASE_SERIALIZATION_FAILURE` is retried (binding hand-off c)

The code (SQLSTATE `40001`/`40P01`) rolls the **whole** unit of work back, so a retry must re-run the whole unit, including the idempotency claim and the policy and port reads. Three layers, each with an owner:

1. **Commands never catch it.** A command lets it propagate (a unit test asserts `isAppError(e) && e.code === 'DATABASE_SERIALIZATION_FAILURE'` passes through untouched and that nothing is committed).
2. **HTTP routes: bounded retry in the pipeline.** The retry has to wrap `database.transaction(...)` (which includes the idempotency record), so it belongs in `apps/api/src/http/pipeline.ts` as a route option `serializationRetries` (default `0`, Fulfillment mutation routes set `2`), with a short fixed jittered backoff and a counter. It must re-run the handler with the **same** `operationId`-generating function (a new run gets a new `operationId`: the rolled-back run left nothing). This is a shared-file edit (question 4). If the lead declines it, the fallback is that the 503 reaches the client with `retryable: true` and the client retries with the **same** `Idempotency-Key`, which is safe because a rolled-back run stores nothing; the OpenAPI marks `503` on these operations and the technician client (FIX-TECH-003) must retry.
3. **Non-HTTP callers (jobs, consumers, the script).** The application layer ships `runFulfillmentUnitOfWork(database, fn, { attempts })` which retries only `DATABASE_SERIALIZATION_FAILURE` (never `VERSION_CONFLICT`, never `DATABASE_COMMIT_UNKNOWN`, which is never retried automatically: Constitution section 23), with the same deterministic `operationId` for a job retry.

Tested paths (hand-off list): acceptance, assignment, manual dispatch, offer creation and send, admission withdrawal. A deadlock-forcing integration test (T-C8) asserts the loser gets `DATABASE_SERIALIZATION_FAILURE` from the raw unit, and that the wrapper retries to a consistent result.

---

## 6. Policy: the round-12 numbers as versioned data (ADR-0010)

### 6.1 Principle

No number of founder round 12 appears in code, a migration, a seed or a fixture used by production. Offer expiry, simultaneity, candidate count, the ordering rule, the arrival-window length, lead time, horizon, reschedule allowance and the bookable trades are **parameters of declared policies**; the values are entered by an operator through the Trust & Risk policy-version authoring routes (ADR-0010 PE-21: no back door), from the founder-round-12 record. Until a version is `ACTIVE`, every command that needs it fails closed: matching goes to `MANUAL_DISPATCH` with `NO_ACTIVE_POLICY` ("with no active matching policy no offer is ever created"); booking is refused.

### 6.2 Where the definitions live (precedent: `domains/diagnosis-ai/src/policies/safety-check.ts`, `domains/trust-risk/src/policies/technician-compliance.ts`)

`domains/marketplace-fulfillment/src/policies/` (new; PE-17: definitions live in `domains/*/src/policies/`, exported from the public contract, handed to Trust & Risk by each composition root, frozen from first merge to `main`). Three definitions, split so that an unanswered founder item cannot disable a decided one (a version holding `unresolved(...)` makes **its whole policy** fail closed):

| Policy name | Parameters (kinds from `platform-policy`: `integer`, `string`, `string-list`, `boolean`) | Round-12 source |
| --- | --- | --- |
| `fulfillment.matching` | `offerExpiryMinutes` (integer), `maxSimultaneousOffers` (integer), `maxCandidatesTried` (integer), `orderingRule` (string, one of a closed list the definition validates) | OD-W4-02 A (one at a time, 2 hours, 3 candidates, then manual dispatch), OD-W4-03 A (soonest availability, ties by least-recently-offered rotation) |
| `fulfillment.scheduling` | `bookableTradeCodes` (string-list), `arrivalWindowMinutes` (integer), `leadDays` (integer), `horizonDays` (integer), `maxReschedulesPerSide` (integer), `overlapAllowed` (boolean) | OD-W4-04 A (2-hour arrival window, 1 day ahead up to 14 days, twice per side, no overlap), OD-W4-12 A (bookable trades; standard urgency only) |
| `fulfillment.eligibility-freshness` | `eligibilityFindingMaxAgeSeconds` (integer) | **OD-W4-14, proposed (section 7); not decided**. Placeholder `unresolved('OD-W4-14')` until the founder answers |

The value 120, 3, 1, 14, 2 and the trade list are *entered into versions*, not written here; this document cites them only to say what founder round 12 decided. The address-exposure rule (OD-W4-09) is **not** declared as a policy now: a policy whose only parameter is an unanswered founder item adds no behaviour, and fail-closed is already code (technician DTOs carry area-level fields only, test G-7). The requirement text lists "address-exposure rule" among the matching policy's contents; this plan defers it and says so (question 14).

### 6.3 Evaluation

Each decision that gates a state change goes through `EvaluatePolicy` (S3) via a `FulfillmentPolicyPort` declared in `src/application/ports/` and implemented in the composition root over the Trust & Risk facade on the decision pool; the caller generates a fresh `operationId` per handler run. The `subject` is `{ type: 'service_request', id }`, the `scope` is the PE-3 geography path the **route** read from Home Intelligence (ADR-0011 S4: no port from Fulfillment to Home Intelligence for the path), and the `context` is a closed JSON object committed under `contracts/schemas/policy-context/` (PE-25: ids, codes, counts and booleans; no address, no name, no coordinates). Examples: matching context `{ closedOfferCount, openOfferCount }` (deny `MAX_CANDIDATES_REACHED` / `OFFER_ALREADY_OPEN`); scheduling context `{ tradeCode, windowMinutes, daysAhead, rescheduleCountBySide }` (deny `TRADE_NOT_BOOKABLE`, `WINDOW_LENGTH_NOT_ALLOWED`, `TOO_SOON`, `TOO_FAR`, `RESCHEDULE_LIMIT_REACHED`). Several policies in one operation: all evaluated in fixed code order and the most restrictive outcome wins (PE-11); any error (`POLICY_UNRESOLVED`, source unavailable) stops the operation (fail closed). `POLICY_UNRESOLVED` with basis `NO_ACTIVE_VERSION` is the "no active policy" signal, exactly as `SafetyPolicyPort` handles it. Every evaluation is recorded as a `FulfillmentDecision` (policy name, `v<n>`, subject, outcome, reason codes, time: specification section 14), which is the "policy-decision reference" the requirement's Data Changes names.

### 6.4 Getting the numbers out (the one cross-domain gap)

A decision returns outcome and reasons, not values. Offer expiry (to compute `expiresAt`), the ordering rule and the arrival-window length are values the command must read. The compliance precedent (`GetComplianceRequirements`) reads "the values of the exact decided version by its label in a second short transaction" but it is a Trust & Risk reader specific to one policy. This plan needs the same read for declared Fulfillment policies. Options: (A, recommended) add one generic, allowlisted read to the Trust & Risk public facade, `readDecidedPolicyValues({ policyName, policyVersion })`, usable only for policies on a closed list handed in by the composition root, returning the decided version's parameter values (a version's content is fixed once it leaves `DRAFT`, PE-13, so the read cannot see another version); the port is `FulfillmentPolicyPort.valuesOf(decision)`. (B) Encode every number as an outcome (e.g. a decision per allowed window length): impractical for expiry and ordering. (C) Declare a Fulfillment-specific reader in Trust & Risk like the compliance one: duplicates code per policy. Question 2 asks the lead to approve (A) as a small additive Trust & Risk change in Part A (shared-file waiver, Trust & Risk owner tests re-run).

---

## 7. Eligibility-finding maximum age: proposed new open row OD-W4-14 (NOT decided)

FUL-003 D-18 deliberately enforced only ordering (not from the future, not older than the admission, for this request and technician) and left the maximum age "to FIX-FUL-002 or an OD row". It is a staleness threshold that changes how often eligible technicians are refused, so it is a business value, not an engineering constant; this plan therefore proposes it as a founder row and does **not** treat any number as decided.

**Proposed row (to add to `docs/execution/wave-4/founder-decisions-needed.md`):**

> **OD-W4-14 Maximum age of an eligibility answer used to offer, accept or assign (founder (product mechanic; privacy and safety adjacent)).** *Question.* Fulfillment asks Marketplace Supply for a technician's current eligibility each time it admits, offers, accepts or dispatches. How old may that answer be before Fulfillment refuses to act on it and asks again? *Blocks.* FIX-FUL-002 (the value), FIX-FUL-005 (tests). *Options.* (A) 5 minutes. (B) 15 minutes. (C) 60 minutes. *Recommendation.* A: the answer is computed at the time of the request, so its age is normally seconds; the bound only has to reject a cached or projected answer that predates a credential expiry, suspension or block, and 5 minutes keeps that window shorter than any human reaction time while tolerating one slow port retry. *Placeholder until decided (fails closed).* The `fulfillment.eligibility-freshness` policy names `unresolved('OD-W4-14')`; no offer, acceptance or assignment proceeds (every request goes to manual dispatch, where the same freshness applies to the dispatcher's action).

**Rationale for the shape.** (1) The finding's `evaluatedAt` must mean "when the source computed the answer against current inputs", not "when the stored eligibility row last changed"; a technician whose status is stable for a week must not look stale. The Supply port contract states that (section 8) and Supply's adapter test proves it by recomputing on request. (2) The check lives in the **command**, before the rule, so the rule layer stays pure and the existing 198 unit tests do not change; a rank-throwing/tampered-finding test shows the command refuses an old finding even if the port returns it. (3) The same bound applies to every command that takes a finding: `GenerateMatchCandidates`, `OfferJob`, `AcceptJobOffer`, `AssignTechnician`. (4) Location-capture freshness (hand-off f): `UpdateOperationalLocation` refuses now, so no freshness value is needed. When OD-W4-05 is decided, the maximum age of `observedAt` and `expiresAt` becomes a parameter of a new policy `fulfillment.location-capture` (also a founder-with-counsel number); until then the guard is the repository's `LOCATION_CAPTURE_DECIDED = false` plus a command-level refusal, and a break-by-hand test (switching the constant on must fail the command test).

---

## 8. Ports, adapters and route inputs (ADR-0011)

Fulfillment declares ports in `src/application/ports/`; the composition root implements them over provider facades; domain code imports no other `@fixora/domain-*` package. Every port answer "unknown" or any rejection is read as not eligible / not available (S6); no port has a default that passes.

| Port (Fulfillment vocabulary) | Provider facade (to add or confirm) | Contract |
| --- | --- | --- |
| `TechnicianCandidatePort.listCandidates({ tradeCode, serviceRegionId, postalCode })` | Supply: new additive facade read `listTechniciansForTradeAndArea` | Returns technician ids only (ACTIVE, trade skill, zone cover). It is a *superset source*: the hard filter is still the per-technician finding below, so a stale list can only add names that the finding then refuses ("even when a stale projection says otherwise") |
| `TechnicianEligibilityPort.findingsFor({ requestId, tradeCode, serviceRegionId, postalCode, technicianIds, now })` | Supply: new additive facade read that **recomputes now** from Supply's eligibility inputs (credential, insurance, requirement set from the Trust & Risk reader, Trust & Risk block state, zone, status) | Returns for each technician `{ technicianId, serviceRequestId, outcome, blocks (CREDENTIAL, INSURANCE, POLICY, TRADE, ZONE, AVAILABILITY), evaluatedAt }` i.e. exactly `EligibilityFinding`. `AVAILABILITY` block means the technician has no availability at all. Supply's call to Trust & Risk is Supply's own (depth 1, P2: a facade makes no cross-domain call of its own, so if Supply's recompute reaches Trust & Risk the adapter must read the block state from the already-existing Supply-side feed; to verify at implementation: if it cannot be done at depth 1 the port reads Trust & Risk's `eligibility-block-state` facade separately, which `trust-risk` already exports as `createEligibilityBlockStateReader`) |
| `TechnicianAvailabilityPort.windowsFor(technicianIds, from, to)` | Supply: `GetAvailability` already exists as a command-layer query; add a facade read | Availability windows set by the technician (OD-W4-11 A; the screen is FIX-TECH-004, the server side is Supply's `SetAvailability`). With none set, nobody is available (the placeholder) and the request goes to manual dispatch |
| `TechnicianIdentityPort.technicianIdOfUser(userId)` | Supply facade (`technicianAffiliation` is the reverse direction) | The route maps the authenticated user to a technician id; the id is never taken from a body |
| `FulfillmentPolicyPort` | Trust & Risk `evaluatePolicy` (exists) + `readDecidedPolicyValues` (question 2) | Section 6 |

Route-level inputs (S4/R1; the route reads the owner's facade and passes the fact as typed command input): **Home Intelligence** supplies the property's service region, postal code area and PE-3 geography path (FIX-HOME-006 is DONE; the Supply routes already confirm regions this way); **Diagnosis** supplies "the case is `RESULT_READY` for this property, its trade code, and it is not safety-held or escalated" (OD-W4-12: safety escalations never reach booking). The Diagnosis public facade currently exports types only, so Part A adds one additive read to the Diagnosis facade (question 3; if FIX-HO-007/DIAG-005 already exposes it through the API layer the route composes that instead, to verify at implementation). **Identity** supplies the actor and the `Authorizer` decision in the pipeline (S5): domain code holds no `Authorizer`.

Ranking (pure, in the domain, tested): `orderEligible(findings, availability, homeownerWindows, lastOfferedAt, policy)` computes for each *eligible* technician the earliest arrival window start that satisfies (homeowner window ∩ technician availability ∩ `[now + leadDays, now + horizonDays]` minus the technician's live appointments, arrival window length from policy), orders by that ascending (founder round 12, OD-W4-03 A), ties by `lastOfferedAt` ascending with "never offered" first (least-recently-offered rotation, read from `fulfillment.job_offers`), and the last tiebreak is the technician id so the order is reproducible (a determinism device, not a founder value). The result feeds `selectCandidates` as the `rank` of each entry; because `selectCandidates` decides eligibility **before** reading any rank and never reads a refused entry's rank, ordering cannot override a block (invariant 4); the existing `eligibility.test.ts` "rank that throws if read" test is extended with a ranker that throws for refused technicians. A technician with eligibility but no feasible window in the horizon is admitted with `rank = null` (sorted last by the existing comparator) and flagged `NO_FEASIBLE_WINDOW`; the `OfferJob` command skips candidates with no feasible window rather than offering them.

---

## 9. Events and the transactional outbox

Requirement text: "None directly: events are registered and written by FIX-FUL-004; the plan decides whether FUL-004 lands first." Decision: **FUL-004 does not land first** (the catalog and approved sequence make FUL-004 depend on FUL-002, and the event payloads need the commands' final shapes). To keep "critical events use the transactional outbox" mechanical rather than a promise:

* Every command ends with `deps.transitions.record(tx, records, context)` where `records` are the `TransitionRecord`s the rules returned (closed values and ids only). The sink type `TransitionSink` is declared in `src/application/ports/`.
* FUL-002 composes the **pending sink**: it writes nothing and increments `fulfillment.transitions_unpublished{operation}`; FUL-004 replaces it with the outbox writer in the same transaction (the FUL-004 plan's first act), as FIX-SUP-004 attached events beside SUP-002's audit rows.
* Guards: (G-1) a contract test enumerates the exported command registry and, with a recording sink, asserts every command that changes state calls `record` with at least one record and none calls it on a refusal or a replay; a new command without a registry entry fails the test (a new command added to `application/commands` that is not in the registry fails a source scan). (G-2) a test pins that the API composition's sink is the pending sink and is named `PENDING_TRANSITION_SINK`; FUL-004 flips the assertion to "the outbox sink" in its own PR, so a later requirement cannot forget the swap. (G-2b) the pending sink never publishes anywhere, and a test proves it opens no connection.
* Risk accepted and stated: between Part A/B and FUL-004, state changes happen with no event. No consumer exists for these events yet (no Service Execution, no notifications: OD-W4-07 in-app only), no client screen exists, and no policy is active (so nothing is offered in any environment until an operator enters a version). If the lead does not accept that window, question 5 offers the alternative: mount the Fulfillment routes in `apps/api` only in the FUL-004 PR, keeping FUL-002 as application layer plus contract tests plus OpenAPI-less route definitions. Recommendation: accept the window (the Supply precedent).
* Event map for FUL-004 (so the sink records carry what it needs): `SERVICE_REQUESTED` (create), `MATCHING_STARTED`, `MATCH_CANDIDATES_GENERATED`, `JOB_OFFERED`, `JOB_ACCEPTED`, `JOB_DECLINED`, `JOB_OFFER_EXPIRED`, `TECHNICIAN_ASSIGNED` (accept and manual dispatch), `APPOINTMENT_SCHEDULED/RESCHEDULED/CANCELLED`, `TECHNICIAN_EN_ROUTE`, `TECHNICIAN_ARRIVED`, `MANUAL_DISPATCH_REQUIRED` (escalation and every fail-closed routing), and the A-1 producer event `SERVICE_REQUEST_CANCELLED` (Fulfillment publishes it itself; the specification amendment names Fulfillment as producer; consumers elsewhere are FUL-004/Supply). Payloads carry ids and closed vocabularies only.
* A-4: do **not** add `ELIGIBILITY_BLOCK_CLEARED` to Fulfillment's consumed list: a clearing only *adds* candidacy and Fulfillment never adds candidacy from an event (re-adding goes through a fresh Supply query), so consuming it would invite exactly the stale-event hazard FUL-004's rule forbids. Recommendation recorded for the amendment (appendix A).

---

## 10. Authorization (server side)

Authorization runs in the API pipeline before any transaction (ADR-0011 S5); each route declares `access: { permission, resource }`. Domain code never holds the `Authorizer`; the command rechecks only identity-versus-resource facts it can read (requester, assigned technician, offer's technician) and refuses with `FULFILLMENT_ACTOR_NOT_PERMITTED`. The actor is always `request.actor`; no body field names an actor, a technician as the caller, or a requester (schema `additionalProperties: false` plus a test that sends one).

Permissions (keys follow the platform grammar; new rows are Customer & Identity's per ADR-0012 R11, in an Identity migration like `0037`/`0039`, with the identity seeds census test updated; the requirement text says "whether a new permission is needed is set by the plan": yes):

| Permission | Resource type | Held by |
| --- | --- | --- |
| `service-request.create`, `service-request.read`, `service-request.cancel` | `property` (the route names the property: from the body for create, from the request for read/cancel via a Fulfillment facade lookup, as Supply resolves organizations) | `homeowner` role; household role `owner` (create/cancel); `member` read-only (question 13) |
| `appointment.reschedule`, `appointment.cancel` (homeowner side) | `property` | as above |
| `job-offer.read`, `job-offer.respond`, `appointment.read`, `appointment.schedule`, `appointment.reschedule` (technician side), `appointment.progress`, `location.update` | `organization` (ADR-0012 R9: the technician's contractor) | role `technician`; the command also compares the actor's technician id with the offer's/assignment's technician |
| `dispatch.exception.read`, `dispatch.match`, `dispatch.escalate`, `dispatch.assign`, `request.read.staff`, `candidates.read` | none (platform) | `platform_admin` (the only staff role seeded; the OD-W4-01 audited script runs as a named staff user holding it; a `dispatcher` role belongs to the Operations domain, Wave 8). Staff routes mount under `/api/v1/manage` with the staff session rules (FIX-SEC-004/ADR-0014/0015, step-up where those apply) |
| none (system) | — | system actors registered under ADR-0012 (kind `job`): `fulfillment.matching-job`, `fulfillment.offer-expiry-job`, `fulfillment.dispatch-retry-job`; `StartMatching`, `GenerateMatchCandidates`, `OfferJob`, `EscalateManualDispatch` and `ExpireJobOffer` accept a registered system actor id only (the check follows the diagnosis `actorViolation` pattern) |

Contractor-administrator visibility of their technicians' offers and appointments (organization-scoped reads) is **not** in this requirement (FIX-CON follow-up); recorded as a hand-off. FIX-FUL-005 owns the whole matrix; this requirement ships per-route allow/deny tests for each permission above plus the independence checks the Supply SUP-005 review found necessary (a staff member who is also the technician cannot dispatch or accept to themselves: test "staff who is the offered technician").

---

## 11. Migrations and database guards

Next number on `main` is `0042` (FUL-001 is `0041`). Numbers below are provisional and renumbered at merge by the lead if another lane lands first. **Expand-only; no table dropped or rewritten.**

**Part A**

* `0042_fulfillment-booking-inputs.sql` (owner `marketplace-fulfillment`):
  * `fulfillment.request_availability_windows (id, service_request_id → service_requests, starts_at, ends_at, created_at)`; `CHECK (ends_at > starts_at)`; index on `service_request_id`; classification comment CONFIDENTIAL; **append-only**: `BEFORE DELETE` row and statement triggers use the existing `fulfillment.reject_delete()` (as for the other tables), and `fulfillment.reject_append_only_change()` rejects `UPDATE` and `TRUNCATE` (the FUL-001 pattern); the windows of a request are written once at `CreateServiceRequest`.
  * Index `job_offers_technician_offered_idx ON fulfillment.job_offers (technician_id, offered_at DESC) WHERE offered_at IS NOT NULL` for the rotation read.
  * Table-comment classification and the `BUNDLED_MIGRATION_TABLES`/`BUNDLED_MIGRATION_FUNCTIONS` registry entries in `platform/database/src/testing.ts`.
* `0043_identity-fulfillment-permissions.sql` (owner `customer-identity`, per R11): the permission rows and role grants of section 10 for Part A.

**Part B**

* `0044_fulfillment-calendar-and-reschedules.sql`:
  * `fulfillment.appointment_reschedules (id, service_request_id, superseded_appointment_id, replacement_appointment_id, side ('HOMEOWNER','TECHNICIAN','OPERATIONS'), actor_user_id, requested_at)`: append-only with `reject_delete`/`reject_append_only_change`; counted per request and side under the request claim. `side` is a closed vocabulary pinned by a test, not a founder list.
  * `fulfillment.appointments.technician_id uuid NOT NULL` (set from the assignment at creation; filled by the migration for existing rows from `assignments` via the joined admission, expand-only), kept equal to the assignment's technician by a composite foreign key to a new `UNIQUE (id, technician_id)` on `assignments` (the pattern FUL-001 used for request/admission binding), and immutable after insert (extend the existing appointments guard trigger).
  * **Mechanical guard for "no overlapping appointments per technician"** (OD-W4-04 A; the policy parameter `overlapAllowed` is only the command-level switch, the schema cannot be switched off by a version): either an exclusion constraint `EXCLUDE USING gist (technician_id WITH =, tstzrange(window_starts_at, window_ends_at) WITH &&) WHERE (state IN ('SCHEDULED','CONFIRMED','EN_ROUTE','ARRIVED'))` (needs `btree_gist`; availability on Railway PostgreSQL and in the migration gate to be confirmed: question 8), or, if the extension is not approved, a `BEFORE INSERT OR UPDATE` trigger that takes the technician-calendar advisory lock and raises on overlap. Both are tested by writing straight to the table, bypassing the command. A parameter value cannot weaken either: if the founder ever allows overlap, that is a new migration and ADR note, which is the right friction.
  * Identity permission rows for Part B (a fourth migration number, or the same `0043` if Part B is not yet merged when Part A is: lead's call at merge).

**Stays unchanged:** the existing `reject_delete` guards, the active-assignment unique index, the open-offer-per-technician index, the admission composite foreign keys. No price, fee, address, coordinate, urgency or retention column is added (FUL-001 D-14 schema test stays green and gains the two new tables' column lists).

---

## 12. API contract

Routes under `/api/v1`, every `POST` `idempotency: 'required'` (FIX-API-003, header `Idempotency-Key`), versioned updates carry `expected_version` (FIX-API-004; `VERSION_CONFLICT` 409 with `details.current_version`), `contracts/api/openapi.yaml` and the generated artefacts updated per part, the drift check (`pnpm contracts:validate`, currently 135 operations) must pass. Path shapes (resource-oriented, staff routes under `/api/v1/manage`):

* Homeowner: `POST /service-requests`, `GET /service-requests`, `GET /service-requests/{id}`, `POST /service-requests/{id}/cancel`, `POST /appointments/{id}/reschedule`, `POST /appointments/{id}/cancel`, `GET /appointments/{id}`, `GET /service-requests/{id}/eta`.
* Technician: `GET /technician/job-offers`, `GET /technician/job-offers/{id}`, `POST /technician/job-offers/{id}/accept`, `POST /technician/job-offers/{id}/decline`, `GET /technician/appointments`, `POST /technician/service-requests/{id}/appointment` (schedule), `POST /technician/appointments/{id}/reschedule`, `.../cancel`, `.../en-route`, `.../arrived`, `POST /technician/location` (always 422 `FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED`).
* Staff (`/manage`): `GET /manage/dispatch-exceptions`, `GET /manage/service-requests/{id}/candidates`, `POST /manage/service-requests/{id}/start-matching`, `.../generate-candidates`, `.../offer`, `.../escalate`, `.../assign`.

Final paths are fixed when the Part A / Part B route files are written; the OpenAPI response lists include the stable error codes of section 13 and `503` on the mutation routes that retry serialization failures. Request bodies are strict (`additionalProperties: false`), ids are lower-case uuids, no body field names an actor.

---

## 13. Error codes (stable, new, owner `FIX-FUL-002`)

FUL-003's twelve rule codes stay; this requirement adds (HTTP status in brackets): `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE` (422), `FULFILLMENT_TRADE_NOT_BOOKABLE` (422), `FULFILLMENT_URGENCY_NOT_SUPPORTED` (422), `FULFILLMENT_WINDOWS_REQUIRED` / `FULFILLMENT_WINDOW_INVALID` (422), `FULFILLMENT_APPOINTMENT_WINDOW_INVALID` (422; `details.reason` from a closed list: `LENGTH`, `TOO_SOON`, `TOO_FAR`, `OUTSIDE_HOMEOWNER_WINDOWS`, `OUTSIDE_TECHNICIAN_AVAILABILITY`), `FULFILLMENT_APPOINTMENT_OVERLAP` (409), `FULFILLMENT_RESCHEDULE_REFERRED` (200 with `outcome: 'referred'`, or 409: question 10), `FULFILLMENT_POLICY_UNAVAILABLE` (503 retryable), `FULFILLMENT_ELIGIBILITY_STALE` (422, `ops_review: true`), `FULFILLMENT_IDEMPOTENCY_MISMATCH` (409), `FULFILLMENT_REQUEST_INVALID` (400; strict input), `FULFILLMENT_PORT_UNAVAILABLE` (503 retryable; the caller's transaction rolled back, S6). Reason codes are never sent raw to clients (PE-10): the command translates policy reason codes into these.

---

## 14. Test plan

All under `domains/marketplace-fulfillment/src` unless noted; integration tests run on real PostgreSQL (16 locally, 16 and 18 in CI) in the style of `state-machine-rules.integration.test.ts` (gated pause hooks, forced interleavings, N rounds, both write orders observed). The test-support glue (`rules.test-support.ts`) is **not** reused by production code; the commands are the production composition and a test proves the commands and the glue produce the same rows for the same inputs on the FUL-003 scenarios (a consistency test, so the proof FUL-003 gave carries over).

**Unit (pure, over fakes and an in-memory policy source):** ranking (T-R1 soonest availability; T-R2 tie broken by least-recently-offered; T-R3 never-offered first; T-R4 an ineligible technician with rank 1 stays refused, the ranker throws if asked about a refused technician; T-R5 no feasible window); booking window arithmetic (length, lead, horizon, within homeowner windows, within technician availability, overlap with other requests' appointments); reschedule side counting; each command with its refusals; DTO key allowlists (G-7); policy definitions (`evaluate` outcomes, closed-list `orderingRule`, bad context rejected); actor-from-context (bodies naming an actor rejected); the finding max-age refusal.

**Integration, concurrency (T-C):**
* **T-C1 Two technicians accept the same request's offers at once (5 rounds).** Exactly one `ASSIGNED` request, one assignment, one `ACCEPTED` offer, the other offer `WITHDRAWN`. The loser's error is asserted as *one of* `VERSION_CONFLICT`, `FULFILLMENT_INVALID_STATE_TRANSITION`, `FULFILLMENT_OFFER_ALREADY_ACCEPTED` (never a bare success, never another code); both timing outcomes must be observed across rounds (assert the set of observed codes is non-empty and a subset; do not require all three to appear).
* **T-C2 One technician accepts twice (sequential and simultaneous).** One assignment; the second returns the prior result as `unchanged` (sequential after commit) or one of the three loser codes (simultaneous).
* **T-C3 Two `OfferJob`s race.** Never two open offers when `maxSimultaneousOffers = 1`; the loser gets `VERSION_CONFLICT`.
* **T-C4 Accept racing a late `OfferJob`/send.** Never an `OFFERED` beside an `ACCEPTED`; a leftover `CREATED` offer is withdrawn by the acceptance transaction (hand-off d) or is unsendable; after commit, `listOffersForRequest` has no open offer.
* **T-C5 The Q1 forced interleaving (siblings read before the request) fails without the request-first order.** The test builds the command variant with the reversed read order and asserts the invariant breaks, then asserts the production command holds (break-by-hand twin).
* **T-C6 Accept racing an admission withdrawal (both write orders, forced pauses).** Never an assignment on a withdrawn admission (FUL-003 P3-P6 repeated through the commands).
* **T-C7 Accept racing `CancelServiceRequest`, accept racing `EscalateManualDispatch`.** One outcome wins, consistent final state.
* **T-C8 Deadlock case.** Reproduce the FUL-003 admission-first versus claim-first deadlock using raw repository calls, assert `DATABASE_SERIALIZATION_FAILURE` surfaces unmodified; then show `withdrawAdmission` (request-first) racing an accept produces no deadlock over many rounds; and the `runFulfillmentUnitOfWork` wrapper retries only that code (never `VERSION_CONFLICT` or `DATABASE_COMMIT_UNKNOWN`) and converges.
* **T-C9 Two requests book overlapping windows for the same technician at once.** Exactly one schedule commits; the other `FULFILLMENT_APPOINTMENT_OVERLAP`; **and** a direct `INSERT` of an overlapping appointment is rejected by the database guard (G-8).
* **T-C10 Reschedule counting under a race.** Two reschedules by the same side at count 1 of 2: exactly one succeeds; the third is referred.
* **T-C11 Manual dispatch racing an offer acceptance on a request that was escalated mid-flight.** One assignment.

**Policy/port fail-closed integration:** no active matching version -> `GenerateMatchCandidates` lands `MANUAL_DISPATCH` with reason `NO_ACTIVE_POLICY` and no offer exists; an eligibility port that throws, times out or returns `UNDETERMINED`/unknown for every technician -> manual dispatch with `ELIGIBILITY_UNDETERMINED`; a port returning a finding for the wrong request or older than the max age -> refused; a technician with an active block, an expired credential, the wrong zone or `INACTIVE` status never appears in `match_candidates` **even when the candidate-list port still lists them** (the acceptance criterion, with a stale list fake); `AssignTechnician` for an ineligible technician writes nothing.

**API / pipeline (`apps/api`):** route allow/deny matrix for each permission of section 10 (homeowner of another property, technician of another organization, staff without the permission, the staff-who-is-the-technician independence case); strict bodies; replay with the same `Idempotency-Key` returns the stored result with the replay header; the OpenAPI drift check; serialization-retry option (if approved).

**Architecture:** `pnpm test:architecture` (no cross-domain import, no repository export, ports only), `boundary.test.ts` extended to the application directory (no SQL naming another schema, no import of another domain package, `withdrawCandidate` only from `withdrawAdmission`, `upsertLocation` still only the repository), `transaction-required` for the new repository methods, the contract test for the facade export list.

---

## 15. Mechanical guards (rules future changes must follow)

| ID | Rule | Guard |
| --- | --- | --- |
| G-1 | Every state-changing command records its transitions | registry-driven contract test with a recording sink; source scan that a new file under `application/commands` exports only registered commands |
| G-2 | Events stay in the transaction | `PENDING_TRANSITION_SINK` pin; FUL-004 flips it |
| G-3 | Request-first lock order | helper `claimRequestFirst(tx, request)` is the only way commands obtain the first write; a scan forbids `saveJobOffer`, `createAssignment`, `createJobOffer` or `withdrawCandidate` in `application/` before a claim in the same function (a call-order test over each command with a recording repository fake, plus the T-C integration tests) |
| G-4 | Request-first read order | the same recording-fake test asserts `loadServiceRequest` precedes `listOffersForRequest` in `AcceptJobOffer`, `OfferJob`, `StartMatching` paths |
| G-5 | Only `withdrawAdmission` withdraws an admission | `boundary.test.ts` caller scan |
| G-6 | No number from a founder decision in code | a scan of `application/` and `policies/` forbids numeric literals other than 0, 1, small structural bounds named in an allowlist (page size, max windows per request), and fails on the literals 120, 14 inside the domain; the policy-definition tests run with fixture versions only |
| G-7 | Technician DTOs are area-only | key-allowlist tests over `GetJobOffer`, `GetAssignment`, `ListMyJobOffers`, `ListMyAppointments`; adding a field fails the test |
| G-8 | No overlapping appointments per technician | database guard (section 11), tested by direct insert |
| G-9 | Location capture stays refused | repository constant plus command test; switching the constant fails a named test |
| G-10 | Actor never from a body | a schema scan: no request schema of a fulfillment route contains `actor`, `userId`, `technicianId`-as-caller or `requesterUserId` properties; per-route negative test |
| G-11 | Ports fail closed | the contract test for each port adapter: rejection, timeout, `null`, `undefined`, `UNKNOWN` all map to "not eligible/not available" |
| G-12 | Eligibility before ranking | extended `eligibility.test.ts` rank-throws test, plus the candidate generation integration test with a stale list |

## 16. Break-by-hand list (each rule broken once, the named test must fail)

Request claim not saved first in `AcceptJobOffer`; sibling offers read before the request; stale `CREATED` offer not withdrawn in the acceptance transaction; acceptance and assignment split into two units; `assignTechnician` called on the un-reloaded request; replay branch accepting another technician's request; max-age check removed; max-age check using the admission time; candidate list trusted without the per-technician finding; rank used to admit an ineligible technician; no-active-policy path creating an offer; `maxSimultaneousOffers` replaced by a constant; offer expiry replaced by a constant; arrival window length constant; reschedule counting by request instead of by side; reschedule counting outside the claim; calendar lock removed; overlap guard removed from the migration; `withdrawCandidate` called outside `withdrawAdmission`; `UpdateOperationalLocation` accepting a body when capture is switched on; technician DTO gains `propertyId`; actor read from a body; sink not called by one command; pending sink replaced silently; address given to a technician at offer; serialization failure swallowed by a command; `VERSION_CONFLICT` retried by the wrapper.

---

## 17. Files and shared-file ownership

| Area | Files | Shared with |
| --- | --- | --- |
| Domain | `domains/marketplace-fulfillment/src/application/{commands,queries,ports}/**`, `src/policies/**`, `src/domain/booking/**` (pure ranking and window arithmetic), `src/domain/errors/**`, DTOs, repository additions (a `listLastOfferedAt`, `listLiveAppointmentsForTechnician`, `availability windows` repository, `appointment_reschedules` repository) | nobody |
| Public contract | `src/contracts/public.ts`, `application.ts` (facade for route composition), policy exports | the domain's own contract tests |
| Migrations | `0042`, `0043` (Identity), `0044` (+ Identity permissions for Part B) | every lane that adds a migration: renumber at merge |
| Registries | `platform/database/src/testing.ts` bundled lists; system actor registry (`contracts/schemas/…` system actors); policy definitions list in `apps/api` and `apps/worker` composition roots | every lane that adds a table or actor |
| API | `apps/api/src/routes/fulfillment.ts` (new), `apps/api/src/composition/fulfillment.ts` (new: ports, sink, policy port, decision pool), route registration in `routes/index.ts`; `apps/api/src/http/pipeline.ts` only if the retry option is approved (question 4) | the API lane |
| Cross-domain additive reads | Supply facade (`listTechniciansForTradeAndArea`, `evaluateEligibilityNow`, `availabilityWindows`, `technicianIdOfUser`), Trust & Risk facade (`readDecidedPolicyValues`), Diagnosis facade (case readiness) | owning domains; each addition carries its own tests; the lead approves the waiver (questions 2, 3) |
| Contracts | `contracts/api/openapi.yaml` + generated artefacts; `contracts/schemas/policy-context/*.json` (three schemas) | the API lane |
| Docs | this plan, `docs/04-domains/05-marketplace-fulfillment.md` amendment (appendix A), `docs/execution/wave-4/founder-decisions-needed.md` (OD-W4-14 row, round-12 decided markers by the reconciliation PR), progress report (the lead's) | lead |
| Not touched | `apps/technician`, `apps/homeowner`, `apps/operations`, `domains/marketplace-fulfillment/src/domain/state-machines/**` (FUL-003 settled; any rule change is a FUL-003 follow-up), existing repository SQL | |

---

## 18. Open decisions touched

| OD | Use in this requirement | State |
| --- | --- | --- |
| OD-W4-01 | audited script runs the staff routes and `ListOpenDispatchExceptions` | decided (round 11) |
| OD-W4-02 | matching policy parameters | **A, founder round 12** |
| OD-W4-03 | ordering rule | **A, founder round 12** |
| OD-W4-04 | scheduling policy; availability windows; overlap; reschedule | **A, founder round 12** |
| OD-W4-05 | `UpdateOperationalLocation` refuses | open, fails closed |
| OD-W4-06 | `GetTechnicianETA` returns no ETA | open, fails closed |
| OD-W4-07 | nothing is notified; in-app only | open (in-app only for now) |
| OD-W4-08 | no price or wording in any DTO | open, fails closed |
| OD-W4-09 | technician DTOs area-only before and after acceptance | open, fails closed (plan toward area-only at offer, full detail after acceptance, **marked pending**) |
| OD-W4-10 | cancellation, no-show, unfulfilled: outcomes recorded in `fulfillment_decisions`/`appointment_reschedules`, no fee, no penalty, no suspension | open (A recommended), fails closed |
| OD-W4-11 | Supply `SetAvailability` is the technician's own (screen in FIX-TECH-004) | **A, founder round 12** |
| OD-W4-12 | `bookableTradeCodes` parameter; standard urgency only | **A, founder round 12** |
| OD-W4-14 (new, proposed) | `eligibilityFindingMaxAgeSeconds` | **open founder item**, proposal 5 minutes |

---

## 19. Questions for the lead (numbered)

1. **Split.** Accept the two-part split (A: requests and candidates; B: offers, assignment, appointments), stacked, one catalog row, HIGH review on both? Accept provisional migration numbers 0042/0043 (Part A) and 0044 (+ Identity grants) (Part B), renumbered at merge?
2. **Policy values.** Approve one additive, allowlisted Trust & Risk facade read `readDecidedPolicyValues` (section 6.4, option A) as a shared-file waiver in Part A? Without it the offer expiry, ordering rule and arrival-window length cannot be read as data.
3. **Provider facades.** Approve the additive reads in Supply (candidate list, live eligibility recompute with `evaluatedAt` = compute time, availability windows, user-to-technician id) and Diagnosis (case readiness/trade/not safety-held) as shared-file waivers? Does Supply's recompute already cover the Trust & Risk block state at depth 1 (P2) or must Fulfillment add a second port to Trust & Risk's block-state reader (I assumed the latter is available as `createEligibilityBlockStateReader`; verify)?
4. **Serialization retry location.** Approve a `serializationRetries` route option in `apps/api/src/http/pipeline.ts` (shared file), default 0, Fulfillment mutations set 2, plus `runFulfillmentUnitOfWork` for jobs? Or accept client-side retry on 503 with the same `Idempotency-Key` only?
5. **Event window.** Accept the pending-sink window between FUL-002 and FUL-004 (state changes with no events, no active policy so no data in any environment), or mount the Fulfillment routes only in the FUL-004 PR?
6. **A-8: who confirms an appointment?** Recommendation: a window the *assigned technician* schedules is confirmed in the same transaction (two transitions, two records); a window staff schedules on their behalf waits for a new `ConfirmAppointment` command by the technician (16th command, route). Alternative: confirmation by the homeowner. This is a state decision the specification leaves open, so a source is needed.
7. **Who picks the arrival window, and what does "booking opens 1 day ahead" mean?** Plan assumes: the system proposes the earliest feasible 2-hour window inside homeowner windows and technician availability (the same arithmetic as the ranking) and the assigned technician schedules it (or another feasible one) after accepting; "opens 1 day ahead" is read as a minimum lead of one day (`leadDays = 1`) and "up to 14 days out" as the horizon. Confirm, or state the intended reading; also confirm that windows start at the earliest feasible instant (no alignment to the hour: grain is not a founder value and is not invented).
8. **Overlap guard.** Is `btree_gist` approved for the platform (exclusion constraint, preferred), or should the migration use the advisory-lock trigger? Adding `appointments.technician_id` is expand-only; confirm.
9. **Cancellation (OD-W4-10, A-1).** The plan lets only the requester cancel (staff via `/manage` for the script), from any non-terminal state (the transition table's own rule), always recording a reason code and applying nothing. Confirm that is a sufficient reading of "fail closed", and who supplies the closed reason list (a founder item for OD-W4-10; the plan validates the grammar only).
10. **Reschedule limit reached.** "Then it goes to a person": the plan commits a referral (a decision row plus a dispatch exception, surfaced by `ListOpenDispatchExceptions`) and answers the caller 200 `outcome: referred` rather than rolling back with an error. Confirm, or prefer a 409.
11. **OD-W4-14.** Add the row, and propose 5 minutes (option A) to the founder in the next round? Until answered, matching and acceptance are disabled (everything goes to manual dispatch, where the same bound applies).
12. **After decline or expiry.** Next-candidate offering is triggered by FUL-004's consumer/job (`DispatchRetry`), not inline in the decline transaction, because an inline offer would put an eligibility-port failure in the same transaction as a decline and could roll the decline back. Until FUL-004, the audited script or `OfferJob` advances it. Confirm. (The alternative, an inline best-effort second transaction, adds a window where a decline commits and the next offer is lost without a retry owner.)
13. **Homeowner scope and existence oracles.** Permission is `property`-typed with a command-level requester check for create/cancel, so household owners can read, only the requester cancels; `member` reads. Is that the intended reading of "homeowner scope is the owner of the request"? Also confirm that an unknown or foreign offer id answers `FULFILLMENT_ACTOR_NOT_PERMITTED`/404-equivalently for a technician (no existence oracle).
14. **Address-exposure rule.** The requirement lists it as part of the matching policy; the plan defers declaring it until OD-W4-09 is decided (a placeholder-only policy would add no behaviour, and technician DTOs are fixed area-only). Confirm.
15. **Staff authority.** Only `platform_admin` exists as a staff role today; the plan grants it the `dispatch.*` permissions for the audited script and does not invent a `dispatcher` role (Operations, Wave 8). Confirm; also whether the script's actions need step-up per ADR-0014.
16. **Contractor-admin visibility** of technicians' offers and appointments is left to a FIX-CON follow-up. Confirm it is out of Wave 4.
17. **`StartMatching` trigger before FUL-004.** After `CreateServiceRequest` the request waits in `CREATED` until a staff/system call (the plan does not auto-chain create and start). Acceptable until `MatchServiceRequest` exists in FUL-004, or should `CreateServiceRequest` also run `StartMatching` in the same transaction?

---

## 20. Risks

* The cross-domain additive reads (Supply, Trust & Risk, Diagnosis) are the largest schedule risk: three owners' code in one lane. Mitigation: each is a few dozen lines with its own tests and is Part A's first commit group.
* The calendar guard depends on `btree_gist` or a trigger; a trigger takes an advisory lock inside a trigger function, which must be reviewed for the lock order (it is always after the request row by construction because only commands that claim first reach the appointments tables).
* `AcceptJobOffer` holds the transaction across a decision-pool port call between reads and the first write. No row lock is held at that point (reads only), the pool wait is bounded (P3), and a timeout rolls back with `FULFILLMENT_PORT_UNAVAILABLE`; the cost is a slightly older read set, which the claim's compare-and-set detects (`VERSION_CONFLICT`) rather than hides.
* The pending-sink window (question 5).
* The ranking arithmetic depends on the quality of Supply's availability windows (time zones, recurring versus dated windows); the Supply availability shape must be read before implementing, and any ambiguity there becomes an additional question rather than an assumption.

---

## Appendix A. Specification amendment wording proposed (W4-C2; written when FUL-002 is planned)

To be added to `docs/04-domains/05-marketplace-fulfillment.md` under the 2026-11-10 amendment, replacing the three "wording written at FIX-FUL-002 planning" notes:

* **Section 7 (commands):** add `CancelServiceRequest` (Mutation; idempotent when externally retryable; the requester or an Operations actor; moves the request to `CANCELLED`, ends any active assignment, withdraws open offers and live appointments; records a closed reason and applies no fee, penalty or suspension until OD-W4-10 and FD-09 decide); add `ConfirmAppointment` if question 6 is accepted.
* **Section 8 (queries):** add `ListMyJobOffers`, `ListMyAppointments` (technician scope, A-5) and `ListMyServiceRequests` (homeowner scope).
* **Section 9 (events):** `SERVICE_REQUEST_CANCELLED` is published by Fulfillment (A-1); payload ids and a closed reason code only.
* **Section 10 (consumed events):** `ELIGIBILITY_BLOCK_CLEARED` is deliberately **not** consumed (A-4): a clearing can only add candidacy, and Fulfillment re-adds candidacy only through a fresh Supply query.
* **Section 14 (policy):** the three policies `fulfillment.matching`, `fulfillment.scheduling`, `fulfillment.eligibility-freshness` and their parameters (names only; values are policy data).

---

## Appendix B. Lead rulings on section 19 (lead ruling, 2026-11-10; the founder may overrule any of them)

Where a ruling differs from the text above, **the ruling governs**.

| Q | Ruling |
| ---: | --- |
| 1 | Split accepted: two stacked parts, one catalog row, HIGH review on both. Migration numbers 0042/0043/0044 are provisional; the renumber-at-merge convention stands (check `ls platform/database/migrations` at merge). Each PR targets `main`. |
| 2 | `readDecidedPolicyValues` approved as an additive, allowlisted, read-only Trust & Risk facade read: values only from DECIDED (ACTIVE) versions, fails closed on unresolved. Follows the `isTechnicianOfContractor` facade precedent; no ADR. Note recorded here. |
| 3 | Additive Supply and Diagnosis facade reads approved, same pattern (subject to the verification below). |
| 4 | Pipeline `serializationRetries` approved: opt-in per route, at most 2 retries, each retry a FRESH transaction through the same unit of work; a mechanical guard proves only `DATABASE_SERIALIZATION_FAILURE` triggers it. The client-side-503 fallback is not used. |
| 5 | Pending `TransitionSink` accepted with guards G-1/G-2. Commands executed before FIX-FUL-004 emit no events; FUL-004's plan must state whether a backfill is needed (expected: no, alpha only). |
| 6 | A-8: the technician's `ScheduleAppointment` is the confirming act (no homeowner round trip, founder model A). `ConfirmAppointment` stays internal. |
| 7 | The TECHNICIAN picks the 2-hour arrival window, entirely inside one homeowner availability window. "1 to 14 days" is a rolling clock: a homeowner window must start at or after 24h and at or before 14*24h from submission time. This is the lead's interpretation of the founder's numbers. |
| 8 | Overlap guard: `btree_gist` exclusion constraint. EARLY in Part B, prove `CREATE EXTENSION IF NOT EXISTS btree_gist` on CI postgres:16, local PG16 and the PG18 cluster; ask the lead before any trigger fallback if Railway refuses it. |
| 9 | Homeowner cancels their OWN request; post-assignment cancellation also cancels the appointment through FUL-003's `cancelAppointment`; no consequence applied; reason recorded against a PROVISIONAL closed enum marked "provisional pending OD-W4-10/counsel" in code and plan. Technician/staff appointment cancellation = the FUL-003 operations. |
| 10 | Reschedule limit: refuse with `FULFILLMENT_RESCHEDULE_LIMIT` (409-style), response carries a plain referral to support; no silent 200 (replaces the 200 "referred" in section 13/question 10). |
| 11 | **OD-W4-14 DECIDED by the founder, 2026-11-10 (founder round 12 addendum): 5 minutes (300 seconds).** Still a versioned `fulfillment.eligibility-freshness` policy value, never a constant; the `unresolved('OD-W4-14')` placeholder in section 7 is replaced by this decided value when the version is entered. The Supply port returns `evaluatedAt` as compute time. |
| 12 | Next-offer progression via FUL-004's `DispatchRetry`; during the FUL-002-only window progression is the audited script (OD-W4-01) calling `OfferJob`. |
| 13 | Follow the 403-not-404 withheld-key precedent and the Wave 3 scope-oracle rules; nothing novel. |
| 14 | Address-exposure deferral accepted: DTOs area-only, fixed in code until OD-W4-09. |
| 15 | Staff grant strength (8h + authenticator, H-S1 wrapper) applies; NOT added to the 15-minute POWER_ACTIONS list (routine, reversible, lead-recorded; the founder may overrule at the OD-W4-05..10 round). |
| 16 | Contractor-admin visibility recorded as a FIX-CON follow-up hand-off, not built. |
| 17 | `CreateServiceRequest` and `StartMatching` stay separate; FIX-HO-008 decides composition at its route. |

## Appendix C. Verification of the three marked assumptions (2026-11-10, before building)

1. **Supply recompute depth (P2): FAILS as assumed.** Supply's eligibility (`readOutsideInputs`, `eligibility-inputs.ts`) obtains the requirement set, the block state and service-area coverage through Supply's own ports, which the composition root wires to Trust & Risk and Home Intelligence. A Supply facade read that recomputes eligibility for Fulfillment would therefore make Supply call Trust & Risk and Home Intelligence from inside a facade that Fulfillment reached through a port: depth 2, forbidden by ADR-0011 P2. Further, Supply stores no `evaluatedAt` anywhere, so "compute time" would be set by the facade at call time. Options for the lead (none built): (a) a composition-root adapter that calls Supply's pure eligibility function (exported for the purpose) after reading Supply's data through one facade call and TR/HI inputs through their own facades, each depth 1 (needs Supply to export the pure check and data read, and the adapter to live in `apps/api` composition); (b) amend ADR-0011 P2 to allow the one named Supply->TR edge; (c) a Supply-owned eligibility projection kept current by events, which ADR-0011 R2 forbids for hard-eligibility decisions. Recommendation: (a).
2. **Diagnosis readiness read: PASSES at the route level.** `getDiagnosticCase` exists in the Diagnosis application contract and is already composed by `apps/api/src/routes/diagnosis.ts`; the status vocabulary has `RESULT_READY` and `SAFETY_ESCALATION`. The Diagnosis public entry (`contracts/public.ts`) exports types only, so the route composes the application query (ADR-0011 S4/R1) and no Diagnosis facade addition is needed. Whether the case DTO carries a trade code must be checked when the route is written.
3. **Availability-window shape: PASSES.** Supply's `AvailabilityWindow` is `{ startsAt: Date, endsAt: Date }`, absolute instants: no recurrence and no time-zone ambiguity for the ranking arithmetic.

**Consequence:** implementation of Part A is held at the lead's instruction until assumption 1 is resolved; the plan commit contains only this document.

**Lead ruling on assumption 1, 2026-11-10 (the founder may overrule): option (a).** The `apps/api` composition root implements Fulfillment's eligibility port by calling Supply's pure eligibility check plus one Supply data read, Trust & Risk, and Home Intelligence, each at depth 1, and stamps `evaluatedAt` itself at compute time. Precedents: FIX-CON-007's service-zone-options route (Home and Supply composed at the API layer) and ADR-0011 S4. No ADR amendment. Constraints: (1) the adapter is the ONLY place that assembles cross-domain eligibility for Fulfillment, enforced by a mechanical guard (an architecture/source scan that fails if a domain facade wires a Supply-to-Trust-&-Risk call); (2) the stamped `evaluatedAt` is what the 5-minute freshness policy checks, and the finding stays bound to `serviceRequestId` and `evaluatedAt` as FUL-003's `eligibility.ts` demands; ranking never overrides a block.

## Appendix D. Part A implementation status (2026-11-10, not pushed)

**Part A is built and the full battery passes at `319967f2`** (lint, format, typecheck, architecture, unit, build, contracts, db:validate, PG16 and PG18 integration including all of `apps/api`, recovery, planning, e2e). Lead review of that head passed; the rulings below are recorded here.

Built (Part A):
- Migration `0042` (availability windows, rotation index) and Identity migration `0043` (six permission rows; census tests updated in the same commit). Neither uses an extension.
- Trust & Risk `readDecidedPolicyValues` (additive, allowlisted, read only); the registered system actor `fulfillment.matching-job` (registry v14), admitted by `EvaluatePolicy`.
- The three policy definitions (matching, scheduling, eligibility freshness; OD-W4-14 is a version value), their context schemas and snapshot entries, joined at each bootstrap.
- Pure booking arithmetic and ranking; the six commands (`CreateServiceRequest`, `StartMatching`, `GenerateMatchCandidates`, `OfferJob`, `EscalateManualDispatch`, `CancelServiceRequest`) and four queries; the policy, candidate-pool and pending transition-sink ports.
- Supply additive facade reads (`techniciansForTrade`, `technicianEligibilityFacts`) and the pure eligibility export; the `apps/api` composition adapter that is the single assembly point of cross-domain eligibility (assumption 1, option (a)).
- Nine routes (three homeowner, six dispatch under `/manage`), OpenAPI operations and regenerated artefacts; the opt-in `serializationRetries` pipeline option (at most 2, only `DATABASE_SERIALIZATION_FAILURE`).

Lead rulings on the review items (2026-11-10): the trade is the caller's choice in the booking body, checked against the decided scheduling version's bookable list (provisional; FIX-HO-008 decides the real source); `BOOKABLE_CASE_STATUSES` and the reuse of `FULFILLMENT_TRADE_NOT_BOOKABLE` for a non-bookable case status are provisional, no new code now; a ZIP-only zone with an exact ZIP match counts as COVERED (fail-closed input assembly, richer geography is FIX-HOME-006's); dispatch gating needs no extra matrix test (staff wrapper, `staff-routes.test.ts`, the real-Authorizer test).

Break-by-hand (nine guards, one violation each, the named test must fail, each reverted): G-1 `handOver` removed from `cancelServiceRequest` (G-1 test); G-2 the pending sink reports kind `OUTBOX` (G-2 test); G-3 the offer-creation claim not saved (G-3 claim test); G-4 offers listed before the request is read (**did not fire at first**: the scan matched a helper's `loadRequest` that precedes the real read; the guard was fixed to anchor on the loading statement and now fires); G-6 a literal `120` in the application (G-6 test); G-10 a route reading `body.user_id` (route test); `withdrawCandidate` named in the application (its test); the Supply facade importing the outside-input ports (facade scan); any `AppError` triggering a retry (three retry tests).

Not built (Part B): `AcceptJobOffer`, `DeclineJobOffer`, `ExpireJobOffer`, `AssignTechnician` (manual), `ScheduleAppointment`, `RescheduleAppointment`, `CancelAppointment`, `MarkTechnicianEnRoute`, `MarkTechnicianArrived`, `UpdateOperationalLocation` (refusing), internal `withdrawAdmission` and `ConfirmAppointment`; the technician queries; migration `0044` (reschedule record, technician calendar, `btree_gist` overlap guard) and its Identity grants; the concurrency integration battery; the requester's own list route (FIX-HO-009).

## Appendix E. Part A fix round (2026-11-10): HIGH review of `7d07ceca` (1 Major, 8 Minor)

Appendix C rulings recorded (lead, 2026-11-10; the founder may overrule): (1) the trade comes from the booking body and is checked against the decided scheduling version's `bookableTradeCodes` (provisional; FIX-HO-008 decides the real source); (2) `BOOKABLE_CASE_STATUSES` (`PRELIMINARY_RESULT_READY`, `CUSTOMER_DECISION`) and the reuse of `FULFILLMENT_TRADE_NOT_BOOKABLE` for a non-bookable case status are provisional, no new code now; (3) a ZIP-only zone is COVERED on an exact ZIP match (fail-closed assembly at the composition root; richer geography is FIX-HOME-006's); (4) dispatch gating needs no extra matrix test.

| Finding | Fix |
| --- | --- |
| F1 scope divergence (Major) | Migration `0042` (never left this branch) adds `service_requests.geography_scope jsonb` and fixes it in the identity guard. `CreateServiceRequest` stores the scope it evaluated under; `GenerateMatchCandidates` and `OfferJob` read it back from the request; the staff routes and `scopeOfRegion` no longer build a scope. A request with no stored scope goes to manual dispatch (`GEOGRAPHY_UNKNOWN`), never a Global default. Tests: a market-scoped version with no region resolves the same version at booking, matching and offer; a version that does not match the stored scope sends the request to a person; a request with no stored scope fails closed. |
| F2 ranking tie | Both-null `lastOfferedAt` (and both-null arrival) no longer produce `NaN`; the technician id decides; tests in both input orders. |
| F3 dispatch exceptions | The live-offer filter is in SQL (`CREATED`, or `OFFERED` with `expires_at > now`); an expired offer does not hide a request. `OfferJob`'s open-offer refusal is unchanged (expiring an offer is Part B's `ExpireJobOffer`). Own-database tests: 51 offering requests with live offers do not crowd out a newer manual-dispatch request; an expired-offer request is listed. |
| F4 freshness rounding | Age rounded up (`Math.ceil`): exactly at the limit is fresh, a fraction of a second past is stale. |
| F5 input errors | Urgency, window count and window order are checked structurally before any policy call (`TOO_MANY_WINDOWS`, `NO_WINDOWS`, `WINDOW_ORDER`); the context minute counts are clamped to the schema bounds so an extreme window is refused by the policy (`TOO_FAR`), not rejected by the schema; `POLICY_CONTEXT_INVALID` maps to `FULFILLMENT_REQUEST_INVALID`, never the retryable unavailable code. The test policy port now validates the committed context schemas. |
| F6 matching-job actor | `EvaluatePolicy` refuses `fulfillment.matching-job` for any policy outside the three `fulfillment.*` policies (the FIX-RISK-013 m-3 precedent); a Trust & Risk integration test. |
| F7 ADR-0011 S3 ordering | **Branch taken: the mechanical move.** Decision rows are held in a ledger and written only after every policy evaluation of the command has finished (a test reads the transaction's own rows at each evaluation and requires none). `claimOperation` IS the idempotency claim S3 exempts (the caller's transaction may already hold its platform idempotency claim): this is the plan's interpretation. For multi-evaluation commands (`GenerateMatchCandidates`, `OfferJob`, whose freshness check runs per candidate inside a loop) S3 is read as: all `EvaluatePolicy` calls of one command precede that command's first domain write other than the operation claim; the read-only candidate-pool calls interleave. The lead records the ADR note under delegated authority. |
| F8 assembly guard | `apps/api/src/composition/fulfillment-eligibility-assembly.test.ts`: `evaluateEligibility`, `technicianEligibilityFacts` and `techniciansForTrade` are named by no non-test source outside Supply except the Fulfillment composition module. |
| F9 trade re-check | Matching reads the decided scheduling values and refuses to manual dispatch (`TRADE_NO_LONGER_BOOKABLE`) when the trade is no longer on `bookableTradeCodes`; tested. |
| Test gaps | `OfferJob` with a stale finding, with no active freshness policy, and with unreadable policy values each refuse rather than proceed. |

Break-by-hand of the new rules (each violation made, the named test failed, reverted): F8 a second import of `evaluateEligibility` in the worker; F6 the restriction removed; F2 the NaN tie restored; F4 `ceil` back to `floor`; F3 the expiry ignored in the SQL; F1 the scope not stored; F9 the trade re-check removed; F5 the urgency check removed; F7 a decision row written between evaluations.

## Appendix F. Part B plan delta (2026-11-10, branch `req/FIX-FUL-002-part-b` on `e9a0a3c0`)

Status: planning only; every question below has a recommended answer consistent with Appendices B to E, so each is adopted and Part B is built without waiting. The lead may overrule any of them in review.

### F.1 What Part B builds

* **Migrations (final numbers; drafted one lower, renumbered when FIX-HOME-007 took 0046 at merge).** `0047_fulfillment-calendar-and-reschedules.sql` (owner `marketplace-fulfillment`): `CREATE EXTENSION IF NOT EXISTS btree_gist`; `appointments.technician_id` (expand: added nullable, backfilled from the assignment, then `NOT NULL`), `UNIQUE (id, technician_id)` on `assignments` and a composite foreign key binding the appointment's technician to its assignment's, immutable after insert (guard trigger extended); the exclusion constraint `appointments_technician_no_overlap` (`technician_id WITH =`, `tstzrange(window_starts_at, window_ends_at) WITH &&`, live states only); `fulfillment.appointment_reschedules` (append only, side vocabulary `HOMEOWNER|TECHNICIAN|OPERATIONS`). `0048_identity-fulfillment-part-b-permissions.sql` (owner `customer-identity`, R11): the Part B permission rows and grants, census tests updated in the same commit.
* **Commands (all in `application/commands/`).** `AcceptJobOffer` (one transaction, request claim first, replay as `unchanged`, loser-refusal set unchanged), `DeclineJobOffer`, `ExpireJobOffer`, `WithdrawJobOffer` (internal), `AssignTechnician` (manual dispatch, staff), `ScheduleAppointment`, `RescheduleAppointment` (counted per side), `CancelAppointment`, `ConfirmAppointment` (internal), `MarkTechnicianEnRoute`, `MarkTechnicianArrived`, `UpdateOperationalLocation` (always refuses), `withdrawAdmission` (internal; request claim saved before `withdrawCandidate`, guard G-5 stays: it is the only caller). Queries: `GetJobOffer`, `GetAssignment`, `GetAppointment`, `GetTechnicianETA`, `ListMyJobOffers`, `ListMyAppointments`.
* **Ports.** `TechnicianIdentityPort.technicianIdOfUser` declared by Fulfillment (plan section 8), composed in `apps/api` over one additive Supply facade read `technicianOfUser(userId)` (ids only). Technician identity is never a body field (G-10): the route resolves it from `request.actor` for the organization check and the command resolves it again through the port.
* **Calendar lock.** `lockTechnicianCalendar(tx, technicianId)` (`pg_advisory_xact_lock` over `hashtextextended`), taken after the request claim and before any offer, admission, assignment or appointment write, by Schedule and Reschedule only. Lock order (binding): request row, calendar lock, offers (asc id), admissions, assignments, appointments.
* **Routes.** Technician (organization-typed, resolved from the actor's own technician row; staff-session rules do not apply, technician session age does): list and get offers, accept, decline, list appointments, schedule, reschedule, cancel, en-route, arrived, location (always 422). Homeowner (property-typed like Part A): get appointment, ETA, reschedule, cancel. Staff (`/manage`, H-S1 wrapper): assign. All mutations `idempotency: required` with `serializationRetries: 2`. OpenAPI and generated artefacts, route-count and census tests updated in the same commits.
* **Registry.** `fulfillment.offer-expiry-job` (registry v16, kind `job`) for `ExpireJobOffer` only. `WithdrawJobOffer` accepts a user or the matching job (`userOrMatchingJob`), not the expiry job.
* **Concurrency battery (T-C1 to T-C11)** in `application/commands/concurrency.integration.test.ts`, run in the PG16 and PG18 integration lanes.

### F.2 Questions found while reading, all adopted with their recommendation

1. **"Assignment start/complete/end" in the lane brief.** FUL-003 ships no start or complete rule and the plan names none. Part B ships the manual `AssignTechnician` and relies on Part A's `CancelServiceRequest` for `endAssignment` (the rule is legal only on a closed request). No start/complete command is invented; progress is the appointment's en-route and arrived. Recommendation adopted: nothing more.
2. **Permission key clash.** The plan gives `appointment.reschedule` to both the homeowner (`property`) and the technician (`organization`), but a key has one resource type. Adopted: homeowner keys `appointment.reschedule` and `appointment.cancel` (property); technician keys `job-offer.read`, `job-offer.respond`, `technician.appointment.read`, `.schedule`, `.reschedule`, `.cancel`, `.progress`, `technician.location.update` (organization); staff `dispatch.assign`. Reading an appointment or the ETA as a homeowner reuses `service-request.read`.
3. **Who confirms a rescheduled appointment.** Ruling 6 makes the technician's schedule the confirming act. A homeowner reschedule has no technician round trip, and an appointment left `SCHEDULED` could never reach `EN_ROUTE`. Adopted: every appointment a Part B command creates is validated against the technician's own declared availability (their advance consent) and confirmed in the same transaction (two transitions, two records); `ConfirmAppointment` stays internal for the staff-on-behalf path FUL-004 or a later requirement adds.
4. **Homeowner reschedule window.** The technician picks inside one homeowner availability window (ruling 7). A homeowner reschedule has a new window of their own: it must have the policy's arrival length, lie inside the technician's availability, and pass the scheduling policy's lead and horizon on a rolling clock from now (`windowStats(now, [window])`); the technician's reschedule must lie inside one of the request's recorded homeowner windows.
5. **Staff self-acceptance (OD-SEC-H-S1-01).** `AssignTechnician` refuses a staff actor who is the technician being assigned (`FULFILLMENT_ACTOR_NOT_PERMITTED`, nothing written); `AcceptJobOffer` is technician-only and refuses a technician whose id is not the offer's.
6. **Dispatch exceptions for a cancelled appointment** (plan section 4: `SCHEDULED` with no live appointment) is not extended in Part B: the reschedule referral it served was replaced by ruling 10, and `ASSIGNED` without an appointment is the normal state after acceptance. Recorded as a FUL-005 hand-off.

## Appendix G. Part B implementation status (2026-11-10, not pushed)

Built as planned in Appendix F, with these differences from the text above (the plan delta governs):

* **Migrations:** `0047` (btree_gist, `appointments.technician_id`, `appointments_technician_no_overlap`, `appointment_reschedules`) and `0048` (eleven permission rows). **`db:validate` did not certify `CREATE EXTENSION`** (README: "unclassified, an extension is database-wide", FIX-RISK-001 D7), so the scanner gained exactly one recognised form, `CREATE EXTENSION IF NOT EXISTS btree_gist`, with tests that every other extension form stays unclassified. This follows lead ruling 8; it is a `platform/database` shared-file change the lead should confirm.
* **Registry v16:** `fulfillment.offer-expiry-job`.
* **Supply facade:** `technicianOfUser(userId)` (exactly one `ACTIVE` or `SUSPENDED` technician row, else `null`).
* **Technician routes declare no technician session age.** ADR-0014's rule (12 hours) and its mechanical guard (`staff-routes.test.ts`) cover `technician.self.*` keys only; extending it to these routes is the lead's call.
* **No `runFulfillmentUnitOfWork` wrapper** for non-HTTP callers was built (the pipeline option of Part A is the only retry; FIX-FUL-004's job runner owns the wrapper). T-C8 proves the request-first order and shows the raw inversion surfacing `DATABASE_SERIALIZATION_FAILURE`.
* **"Assignment start/complete/end"** have no rule or command in FUL-003; none was invented (Appendix F item 1).
* **Accept** re-reads the offer after the request, so a winner committing between the two reads cannot leave a stale OFFERED offer beside a fresh ASSIGNED request (an unlisted refusal code, `FULFILLMENT_PRECONDITION_NOT_MET`).
* **Without the calendar lock** the exclusion constraint alone still holds the invariant, but the race loser surfaces `DATABASE_SERIALIZATION_FAILURE` instead of `FULFILLMENT_APPOINTMENT_OVERLAP`; the lock gives the stable code.
* **Homeowner reschedule and cancel** are limited to the requester (as Part A's cancel), not every household owner.

### Appendix G addendum: fix round (2026-11-10), HIGH review of `78d3f83f`

* **Identity resolves per resource (M1, M2).** The Supply facade returns `techniciansOfUser` (all `ACTIVE` or `SUSPENDED` rows: id, contractor, status); the null-on-several collapse is gone. `AssignTechnician` refuses when the ASSIGNEE row's own user is the acting user (`technicianAffiliation` precedent; a failed read is the retryable port error). Technician commands ask "is this offer's, assignment's or appointment's technician one of MY rows" and take the technician from that row; the list queries union across all of the user's rows. Organization-typed technician routes resolve the organization from the resource (offer, appointment or the request's active assignment, then the technician row's contractor); the two list routes and the location route use the user's first working row.
* **Schedule re-checks eligibility** like accept (freshness policy, then `requireEligible`): a non-ELIGIBLE finding refuses scheduling a NEW visit. En route, arrived, reschedule and cancel stay operational and are not eligibility-gated; **suspension-driven assignment termination is FIX-FUL-004's hand-off.**
* **The requirement file is DONE in the branch on purpose.** CLAUDE.md's "a feature branch never marks itself DONE" governs the PROGRESS REPORT; the requirement file must flip in the branch or the evidence test reddens `main` at merge (the FUL-001 deadlock lesson; DIAG-008 did the same).
* `getAssignment` answers an unknown request and an unassigned one alike (ruling 13); `listMyJobOffers` drops expired offers in SQL before the page limit; the stray `ithdraw-admission.ts` is deleted; the registry description now says the expiry job bumps the request claim and appends a dispatch attempt.
