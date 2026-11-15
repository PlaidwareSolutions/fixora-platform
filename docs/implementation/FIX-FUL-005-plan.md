# FIX-FUL-005 - Implementation Record (Marketplace Fulfillment: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-4/FIX-FUL-005.md` (Wave 4, sequence 05 of 14, P0; owner `marketplace-fulfillment`). Review tier **HIGH** (authorization, the scheduling of people, personal-data exposure to technicians).
**Branch / worktree:** `req/FIX-FUL-005-authz-policy-audit-tests`, `/Users/nawaz/projects/fixora-ful005`, from `origin/main` at `fe9ee6c5`.
**A proving requirement** (the shape of FIX-SUP-005): no route, event, contract, permission, screen or migration is added. The deliverable is test evidence. A source change is allowed only where a test exposes a real gap; each is its own commit, named for what it fixes and listed in section 6.
**Decision rule:** the owner auto-adopts recommended answers on process and mechanics; every decision below is the recommended option, marked **lead-adopted**. None sets a founder, legal or commercial value. OD-W4-05, 06, 07, 08, 09, 10 stay open and fail closed; every test proves a refusal or a stable outcome, never a threshold. Fixture policy values are test data only (as in the FUL-002 suites).
**Binding:** FIX-FUL-002 plan (guards G-1..G-10, hand-off H-3 below), FIX-FUL-004 plan section 9.3 (H-1..H-13), FIX-SUP-005 (matrix shape, independence persons, nothing-written fingerprint), ADR-0010 (policy versions), ADR-0011 (S4, S6), ADR-0012 (R9, R15, as amended), OD-W4-01 (audited script), OD-W4-09 (technician sees area only).

## 1. Check before building

| Source | Finding |
| --- | --- |
| "Every command and query of sections 7 and 8" | Section 7 lists 15 commands, section 8 seven queries; FUL-002 built them plus `CancelServiceRequest` (A-1), three list queries (A-5) and three internal operations (`ExpireJobOffer`, `withdrawAdmission`, `ConfirmAppointment`). **26 routes** carry the externally reachable ones (`apps/api/src/routes/fulfillment.ts`); the rest have no route and are covered at the command level (D-2). `ListMyServiceRequests` exists as a query with no route (FIX-HO-009 owns its route) and is covered at the query level |
| Seeds (0043, 0048) | `platform_admin` holds the four dispatch keys; the `technician` role holds the eight technician keys (organization-typed); the household `owner` holds the property-typed keys (create, read, cancel, reschedule, cancel-appointment); a household member holds none of the mutating ones; **`contractor_admin` holds no Fulfillment key**, so a contractor administrator is refused on every technician route (a wrong-role cell, not an allow) |
| HTTP composition | The API harness composes the real Fulfillment application with **no policy and no candidate pool** (the production default until the policy values and ports are wired), so every policy-gated command fails closed. An HTTP "allow" is therefore either a 2xx (reads, `startMatching`, `escalate`, `decline`, `cancel*`, progress) or the **specified refusal after authorization passed** (`FULFILLMENT_ELIGIBILITY_UNDETERMINED` for accept and assign, booking-policy unavailable for create/schedule/reschedule, `...CAPTURE_NOT_DECIDED` for location). `generateMatchCandidates` is a committed 200 that routes to manual dispatch. The happy paths with fixture ports stay in the domain suites |
| Audit of manual actions | Rows exist for `assign`, a staff `escalate` and `cancel` (action, resource, reason, actor). **Gap F-1:** none carries `before` or `after`, though the requirement says manual dispatch audits "actor, authority, reason, before and after". **Gap F-2:** a staff user running `StartMatching`, `GenerateMatchCandidates` or `OfferJob` (the audited script's path under OD-W4-01) writes no audit row at all. Both are small and fixed here (section 6) |
| Technician-facing DTOs | `TechnicianOfferDto`, `TechnicianAssignmentDto`, `AppointmentDto` and the list forms; area level only (OD-W4-09 open). Allowlist tests exist for single reads; none scans a response for the **values** of the requester, property, diagnostic case or address (D-6) |
| FUL-004 hand-offs | See section 5: H-3 (the OD-W4-01 fallback, owned here) and H-4 (contractor-subject block not expanded) are this requirement's; both are tested as built, no behaviour change |
| Redis | The Fulfillment commands use no Redis. Redis is used by the queue that delivers consumer events and by the rate limiter. The duplicate-delivery battery therefore has one part over the real queue (D-9) |

## 2. Decisions

| ID | Topic | Adopted option |
| --- | --- | --- |
| D-1 | Where tests live | HTTP matrix, hardening, DTO leak scan and the ops-fallback route test in `apps/api` (the only place that composes the pipeline, the real `Authorizer` and Identity); command-level actor kinds, policy versions, audit, failure classes and the retry battery in the domain package over its real-PostgreSQL world (`createWorld`); the queue-delivered duplicate battery in `apps/worker` (real Redis). **Lead-adopted** |
| D-2 | Actor kinds (requirement step 2) | **anonymous; stranger** (signed in, no role); **owner homeowner** (the requester); **other homeowner** (another household); **household member** (holds `service-request.read` only, migration 0043); **offered technician**; **other technician of another company**; **colleague technician of the same company**; **contractor administrator of the offered technician's company**; **administrator of another organization**; **dispatch staff** (`platform_admin`, two factors, young session); **staff with one factor**; **staff with an old session**; **other staff / staff who is the technician** (the self-dispatch cell); **system** (command level only: no route accepts a system actor). Every actor meets every route; the table names which are allowed, all others are denied and must write nothing |
| D-3 | Inventory guard | A test builds the real route table and asserts the matrix covers exactly the 26 operation ids, each with its permission key; a 27th route without a row, or a row for a route that vanished, fails. A second test lists every command and query the application exposes and asserts each is either routed or named in the "no route" list with its command-level test |
| D-4 | "Nothing written" | A fingerprint scoped to the fixture's own ids, compared before and after each deny sweep. **Domain suites:** the request, its offers, candidates, assignments and appointments (state, version, withdrawal and end markers), the counts of decisions, attempts and `aggregate_operations` of the request, and the **outbox events** of the request and of its offers, assignments and appointments (read through `readOutbox`). A domain names no platform table, so its audit rows are asserted by the audit suite through the platform's reader. **HTTP matrix:** the same rows plus the audit rows of the resource and the outbox events of the same aggregate ids (direct SQL), plus the property's request count (a create). No table-wide count |
| D-5 | Policy-version tests | Through the real policy definitions over fixture values and a policy port that stamps real versions: the decision row keeps name, version, outcome and reason codes for booking, matching, freshness and scheduling; a **new version** between booking and matching is the one used and recorded, and the older decision rows keep the older version; a version that stops matching the stored scope, no active version, an unreadable values source and a schema-invalid context each end in manual dispatch or a refusal with the closed reason code, never an eligible candidate |
| D-6 | Leak scan | Technician-facing responses (offer, offers list, assignment, appointments list; before and after acceptance) are scanned for the values of the fixture's requester id, property id, diagnostic case id, street address, city and coordinates (as strings and as numbers); the key allowlist is asserted too. Staff DTOs may carry ids but never an address or contact. Audit, decision, attempt and outbox rows of a full flow are scanned the same way |
| D-7 | Audit tests | Manual dispatch (assign), staff escalate, cancel and the staff-run StartMatching/Generate/Offer: actor is the signed-in staff member, action, resource, reason code, `before` and `after` (state, version) and the authority (the permission key), the request and correlation ids; a refused manual dispatch (ineligible technician, undetermined finding, self-dispatch) writes **no** audit row and no state; an override cannot be reached (`OVERRIDE_PATH_AUTHORIZED = false`): an ineligible technician is refused whatever the actor, and no override audit row exists |
| D-8 | Failure classes (section 17) | For **each** dependency (candidate pool, policy port, policy values, technician identity) and **each** failure shape (rejects, never settles within the bound, answers null, answers a malformed shape, answers an older or foreign finding), on **each** command that uses it: the outcome is a committed manual-dispatch routing (matching path) or a refusal that writes nothing (acceptance, assignment, scheduling), and no unknown answer produces a candidate or an offer. Each shape has its own expected outcome per command (a table in the suite): matching and offering commit manual dispatch with the closed reason (`ELIGIBILITY_UNDETERMINED` for a rejection, `NO_ELIGIBLE_CANDIDATE` for an unknown or unusable finding, `ELIGIBILITY_STALE` for a stale one); acceptance, dispatch and scheduling refuse with one code (`FULFILLMENT_ELIGIBILITY_UNDETERMINED`, `..._STALE`, `..._NOT_ELIGIBLE` with its block codes) and write nothing. A pool REJECTION reads as unknown (`ELIGIBILITY_UNDETERMINED`), not `PORT_UNAVAILABLE`: that code belongs to the technician identity port. Which commands a shape genuinely reaches: "no availability" is an eligible finding, so only scheduling's window check refuses it (and the list source of generate); "finding for another technician" exists only for the per-technician reads (offer, accept, assign, schedule). A TIMEOUT reaches a command as a rejection; a port that NEVER settles has no command-level bound (O-4, H-F5-1): that case is not proved and the criterion is marked PARTIAL |
| D-9 | Retry and duplicate delivery | Per command: the same `operationId` replayed returns the prior result, writes nothing more, appends no second event; the same id for another command is `FULFILLMENT_IDEMPOTENCY_MISMATCH`; concurrent duplicates of the same id apply once. Over HTTP: the same Idempotency-Key replays the stored response (one row), a reused key with another body is refused. Consumers: a duplicate, a concurrent and a marker-less redelivery apply once (FUL-004's tests are extended over **real Redis**: the same job enqueued twice to the real queue is applied once). Jobs: a rerun after a crash selects nothing; a failing step backs off and ends as a dispatch exception |
| D-10 | Ops fallback (H-3) | Over HTTP with the real pipeline: with the pool failing or no policy composed, `generateMatchCandidates` commits manual dispatch with a closed reason code, `GET /manage/dispatch-exceptions` lists the request with that reason, and the audited script path (`startMatching` -> `generateMatchCandidates` -> `offerJob` / `assignTechnician`) is the only way forward; a worker job that fails past its limit lists the request too (FUL-004 AC-06 re-proved against the HTTP list). The Operations queue and an `OpsCase` do not exist (Wave 8): the proof is "visible to a person through the list", as for Supply (SUP-005 D-10) |
| D-11 | H-4 | A `contractor`-subject block does not withdraw candidates in the consumer; the test proves the **offer-time fresh assessment** refuses that technician (the pool answers ineligible with the `POLICY` block) so no offer or assignment results. No behaviour change; the read model of technicians per contractor is recorded as a follow-up for the next Fulfillment/Supply requirement |
| D-12 | Break by hand | Each key rule is broken once in the source, the named test run and the change reverted; the table is section 7 |

None of D-1 to D-12 is a Constitution section 31 trigger. No ADR. No new route, so `api.contract.test.ts` and `bootstrap.integration.test.ts` route counts do not move.

## 3. Matrix inventory

### 3.1 Routes (26) by actor kind (HTTP, real `Authorizer`)

Legend. **own** = the fixture's owner homeowner; **tech** = the offered technician (own organization, own technician row); **colleague** = another technician-role member of the same company with a technician row; **adm** = administrator of the same company; **staff** = dispatch staff. Every actor of D-2 meets every route; only the allowed set is listed.

| Route | Key | Allowed | Allowed outcome | Notable denials |
| --- | --- | --- | --- | --- |
| createServiceRequest | service-request.create | own | refusal after authorization (no case, no policy) | stranger, other homeowner, every partner and staff role |
| getServiceRequest, getAppointment, getTechnicianEta | service-request.read | own | 200 | other homeowner (403 as unknown), technician, adm, staff |
| cancelServiceRequest | service-request.cancel | own | 200 | as above plus household member without the key |
| rescheduleAppointmentAsHomeowner, cancelAppointmentAsHomeowner | appointment.* | own | refusal or 200 per state | as above |
| listOpenDispatchExceptions, getMatchCandidates | dispatch.exception.read | staff | 200 | one-factor, old session, every non-staff |
| startMatching, generateMatchCandidates, offerJob | dispatch.match | staff | 200 / committed routing | as above |
| escalateManualDispatch | dispatch.escalate | staff | 200 | as above |
| assignTechnician | dispatch.assign | staff | refusal (no eligibility source) | as above plus staff who is the technician (self-dispatch) |
| listMyJobOffers, getJobOffer | job-offer.read | tech | 200 | other technician, colleague (own row, not the offer's), adm (no key), homeowner, staff |
| acceptJobOffer, declineJobOffer | job-offer.respond | tech | refusal (undetermined) / 200 | as above |
| listMyAppointments, getAssignment | technician.appointment.read | tech | 200 | as above |
| scheduleAppointment, rescheduleAppointmentAsTechnician, cancelAppointmentAsTechnician, markTechnicianEnRoute, markTechnicianArrived | technician.appointment.* | tech | per state | as above |
| updateOperationalLocation | technician.location.update | tech | 422 `FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED` | as above |

Every deny asserts the fingerprint (D-4) is unchanged. Unknown ids answer 403 exactly as foreign ones (the existing rule), asserted for each resource-bound route.

### 3.2 Command level (no HTTP): actor kinds against commands

Commands: the 15 of section 7, `CancelServiceRequest`, `ExpireJobOffer`, `withdrawAdmission`, `ConfirmAppointment`. Actor kinds: owner, other homeowner (user who is not the requester), offered technician, other technician, user with no technician row (stands for the contractor administrator), staff user, staff user who is the technician, system actors (the matching job, the expiry job, an unregistered system actor id). Cells: allow where the command's own rule permits, deny with the closed code `FULFILLMENT_ACTOR_NOT_PERMITTED` (or the command's equivalent) and nothing written.

### 3.3 Files

| File | Content |
| --- | --- |
| `apps/api/src/fulfillment-matrix.integration.test.ts` | 3.1, the inventory guard, the staff hardening, the HTTP leak scan, the idempotency-key replay, the HTTP ops fallback |
| `domains/marketplace-fulfillment/src/application/commands/authorization-matrix.integration.test.ts` | 3.2 and the command inventory |
| `.../policy-versions.integration.test.ts` | D-5 |
| `.../audit.integration.test.ts` | D-6 (rows) and D-7 |
| `.../failures.integration.test.ts` | D-8, D-9 (commands, jobs), D-11 |
| `apps/worker/src/fulfillment-delivery.integration.test.ts` | D-9 over real Redis |

## 4. Acceptance criteria mapped to tests

| AC | Test |
| --- | --- |
| Matrix covers every command and query, every denied cell tested | 3.1 and 3.2 plus the inventory guards |
| Audit rows for each manual action, none holding an address or coordinates | `audit.integration.test.ts`, HTTP leak scan |
| Dependency failure, timeout and unknown answer end in manual dispatch | `failures.integration.test.ts`, HTTP ops fallback |
| Retry and duplicate-delivery battery on real PostgreSQL and Redis | `failures.integration.test.ts`, the worker delivery test |
| Architecture dependency tests pass | `pnpm test:architecture` in the battery |

## 5. FUL-004 hand-offs and open items

| ID | Owned here? | Disposition |
| --- | --- | --- |
| H-2 | No (worker wiring of the pool) | The matching jobs stay `deferred` in the worker; the test of D-10 uses the API script path |
| H-3 | **Yes** | D-10 |
| H-4 | **Yes** | D-11, tested as built |
| H-5 to H-7, H-9, H-10 | No (founder) | Unchanged; H-9 (assigned technician suspended: flagged and listed, never reassigned) is re-proved in the ops-fallback test because it is a visible exception |
| H-8 | Resolved | The JOB_FAILED marker is exercised again in D-10 |
| H-11 to H-13 | No | Unchanged |

## 6. Findings and the small fixes the tests force

Three real gaps were found by the tests and fixed, each in its own commit named for what it fixes (the only changes to behaviour in this requirement; each is also listed in the completion record). Observations follow.

| ID | Finding | What was done |
| --- | --- | --- |
| F-1 | **Real gap, fixed.** The audit rows of `assignTechnician`, a staff `escalateManualDispatch` and `cancelServiceRequest` carried no `before` and no `after`, and no authority, though the requirement says manual dispatch audits "actor, authority, reason, before and after" and specification section 15 asks for the change summarised | Commit `FIX-FUL-005 fix: manual dispatch audit carries before and after`. Each row now carries `before: { state, version }` and `after: { state, version, authority }` (the permission key the route authorised). Ids and closed codes only |
| F-2 | **Real gap, fixed.** A staff user running `StartMatching`, `GenerateMatchCandidates` or `OfferJob` (the audited script's path under OD-W4-01) wrote no audit row at all; only escalate, assign and cancel did. The "audited script" was unaudited for three of its five steps | Same commit. `auditedStaffRun` (runtime.ts) wraps the three commands: one row per changing call by a user actor (the matching job is a system actor and is recorded by its transitions), reason = the recorded routing reason or `STAFF_DISPATCH_STEP`, same before/after shape. A replay writes no second row |
| F-3 | **Real gap, fixed.** `POST .../offer` answered `data.offer: null` when the request was routed to manual dispatch; the committed contract declares `offer` as an optional object, never null, so the response failed its own schema (the test harness validates every response against the contract: `ResponseSchemaMismatch`). A client reading the contract would have been told to expect an object | `apps/api/src/routes/fulfillment.ts`: a null offer is omitted, as the contract says. No contract change |
| O-1 | Observation, by design. The command layer holds no role check for the staff-permission commands (`StartMatching`, `GenerateMatchCandidates`, `OfferJob`, `EscalateManualDispatch`, `AssignTechnician`, `WithdrawJobOffer`): the permission is the route's (ADR-0011 S5), and the command accepts any user or the registered job. The command-level matrix records this honestly (any user cell is `ok`) and the HTTP matrix proves the permission | Asserted as built |
| O-2 | Observation. A colleague technician of the same company reaches the command of a resource-bound technician route (the resource's company is theirs) and is refused `403 FULFILLMENT_ACTOR_NOT_PERMITTED`; an unknown id answers `403 AUTH_FORBIDDEN`. A technician can therefore tell "an offer exists in my company that is not mine" from "no such id". Ids are unguessable UUIDs and the answer is inside one company. The fix is an engineering choice (collapse both answers to `AUTH_FORBIDDEN`); it is recorded, not changed here | Asserted as built (the unknown-id cells assert `AUTH_FORBIDDEN`); engineering hand-off H-F5-2 |
| O-3 | Observation. Staff session strength is enforced twice: the route declaration (`staffAccess`) and the grant floor (`requireStaffGrantStrength`, ADR-0014 H-S1). Breaking either alone leaves the matrix green, so the break-by-hand removes both (table row B12) | Recorded |
| O-4 | Observation. The Fulfillment commands carry no per-port deadline. A dependency TIMEOUT reaches a command as a rejection (the composed adapters read on the decision pool with its own bound) and ends in manual dispatch or a refusal that writes nothing, as tested; a port that never settles is bounded only by the pipeline's request deadline (the transaction rolls back) and, for a job, by its run bound. No deadline value is invented here | Hand-off H-F5-1 |
| O-5 | Observation. The list source of `GenerateMatchCandidates` names the technicians and each finding names its own, so "a finding for another technician" is meaningful only for the per-technician reads (offer, accept, assign, schedule), where it is refused; and an eligible finding with an empty availability does not block an offer at the command layer: the `AVAILABILITY` block is the composition adapter's, and the booking window checks the technician's windows at scheduling | Asserted as built |
| O-6 | Observation. `ListMyServiceRequests` has a query but no route (FIX-HO-009 owns it); `GetTechnicianETA` answers `NO_ETA_SOURCE` (OD-W4-06). Neither is a gap here | Recorded |
| O-7 | Observation. With no policy and no candidate pool composed (the API's production default until the values and ports exist) the happy path of accept, assign and schedule cannot be driven over HTTP; those are proved with fixture ports in the domain suites. HTTP proves that authorization passes and that the specified refusal follows | Recorded |

## 7. Break-by-hand table

Each key rule was broken once in the source (a script applied one edit, rebuilt the package where the edit was in a built package, ran the named suite on PostgreSQL 16 and restored the file with `git checkout` semantics; the tree was clean afterwards). 13 of 13 failed as they must.

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | A staff-run dispatch step writes no audit row | audit: "the audited script path: each staff step writes one row ...", "a replay of a staff step writes no second audit row" |
| B2 | Manual assign drops `before` from its audit row | audit: "the audited script path ..." |
| B3 | The self-dispatch guard is removed from `assignTechnician` | authorization matrix: `assignTechnician` (offered technician cell) |
| B4 | `cancelServiceRequest` ignores who the requester is | authorization matrix: `cancelServiceRequest` (five non-requester cells) |
| B5 | `acceptJobOffer` does not check the offered technician | authorization matrix: `acceptJobOffer`, `declineJobOffer` |
| B6 | A stale eligibility answer counts as fresh | failures: "stale finding: ... acceptance, dispatch and scheduling refuse and write nothing" |
| B7 | An ineligible, foreign, future or unknown finding passes the eligibility rule | failures: seven pool-shape tests (finding for another technician, another request, from the future, ineligible, undetermined, malformed, ...) |
| B8 | An unanswered matching policy does not route to a person | policy versions: "the policy source is unreachable ...", "a context the policy schema refuses ..." |
| B9 | The decision keeps no version number | policy versions: booking, new version, deny outcome (4 tests) |
| B10 | The operation claim never reports a replay | failures: eleven "a replay of the same operation changes nothing" tests |
| B11 | The technician offer view carries the requester | queries matrix: "no technician-facing answer holds a requester ..." |
| B12 | The staff strength rule is removed from BOTH layers (the route declaration and the grant floor, O-3) | HTTP matrix: the staff-one-factor and old-session cells of all seven staff routes. The matrix proves the PAIR of layers; each layer alone is evidenced by `staff-routes.test.ts` (the route declaration) and the Customer & Identity and platform-auth authorizer tests (the grant floor) |
| B13 | `OfferJob` answers a null offer again (F-3) | HTTP matrix: `offerJob` row (response schema), and the leak scan |

## 8. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-F5-1 | A per-port deadline wrapper in the composition (O-4): no value is given here; the founder or the platform owner names it with the dependency budgets | composition / platform |
| H-F5-2 | Collapse the colleague's `FULFILLMENT_ACTOR_NOT_PERMITTED` and the unknown id's `AUTH_FORBIDDEN` into one answer on the resource-bound technician routes (O-2). An engineering choice; OD-W4-09 is context only | next Fulfillment requirement |
| H-F5-3 | The read model of technicians per contractor that would make the contractor-block consumer exact (FUL-004 H-4): the offer-time assessment is tested as the stop | next Supply or Fulfillment requirement |
| H-F5-4 | The worker still defers the matching jobs (FUL-004 H-2), so the audited script of OD-W4-01 is how a created request advances in a real environment; its audit trail is now complete (F-1, F-2) | FIX-VS-004 (forced-failure run) |

## 9. Completion record

**Fix round (review, test and document level only; no production code):** command-inventory guard (a 20th command without a row fails); outbox events added to both deny fingerprints (D-4); per-shape expected codes replace the shared refusal set (D-8; an earlier "PORT_UNAVAILABLE for a rejection" expectation was wrong: a pool rejection reads as unknown); the timeout criterion is PARTIAL (H-F5-1; no never-settling test, a hung command would hold its transaction and fight the harness teardown); household-member actor kind; unknown-id cells assert `AUTH_FORBIDDEN`; the audit PII scan covers assign, escalate and cancel with the fixture's property and case ids; the TypeError cells assert the refused-actor message; the simultaneous OfferJob test asserts exactly one `OFFERED` attempt (its earlier `OFFER_SENT` code never existed, so the old `<= 1` check was vacuous). Accountability statements: the matching job (a system actor) is accountable through its transitions and outbox events handed over by `handOver`, not through an audit row; the F-1 `authority` strings are command literals, and only `dispatch.match` is pinned by the HTTP suite (the others by the domain audit suite).


**Deliverable:** test evidence plus the three fixes F-1 to F-3. No route, event, contract, permission, screen or migration was added (the next migration number, 0052, is unused); the event registry stays version 20 and the route counts of `api.contract.test.ts` and `bootstrap.integration.test.ts` are unchanged (26 Fulfillment routes).

| Suite | File | Tests |
| --- | --- | ---: |
| Command layer: 19 command rows x 11 actor kinds | `domains/marketplace-fulfillment/src/application/commands/authorization-matrix.integration.test.ts` | 22 |
| Query layer and technician-facing leak scan | `.../queries-matrix.integration.test.ts` | 6 |
| Policy versions, decisions and reason codes | `.../policy-versions.integration.test.ts` | 9 |
| Audit of manual actions | `.../audit.integration.test.ts` | 7 |
| Failure, timeout and unknown answers; retry and duplicate battery | `.../failures.integration.test.ts` | 29 |
| HTTP matrix: 26 routes x 13 actor kinds (338 cells; the household member is the 13th), inventory guard, suspended and removed actors, self-dispatch, leak scan, idempotent replay, ops fallback | `apps/api/src/fulfillment-matrix.integration.test.ts` | 34 |
| Duplicate delivery over real PostgreSQL and Redis | `apps/worker/src/fulfillment-delivery.integration.test.ts` | 1 |

New tests: 109 (domain integration 179 to 253, API +34, worker +1). Shared fixtures: `proving.test-support.ts`; two test-support additions (`policyPort` `version`, `createWorld` `pool`).

**Acceptance criteria:** matrix covers every command and query of sections 7 and 8 with every denied cell tested (met; the six actor-taking queries and the four route-authorised ones are named); audit rows exist for each manual action and none holds an address or coordinates (met after F-1 and F-2); dependency failure and unknown answer each end in manual dispatch or a write-nothing refusal with the expected closed code (met, 11 shapes, per-shape table); **timeout: PARTIAL**: a timeout-shaped rejection is proved, but a port that never settles has no command-level bound (only the request deadline or a job's run bound), so that case is not proved (H-F5-1); the retry and duplicate-delivery battery passes on a real PostgreSQL and Redis (met); architecture dependency tests pass (battery).

**Open decisions:** OD-W4-01 (decided, option A: the audited script is now fully audited) and OD-W4-09 (open: technician DTOs are area level only, scanned for the values of the requester, property, case, address and coordinates, before and after acceptance). No value was invented.
