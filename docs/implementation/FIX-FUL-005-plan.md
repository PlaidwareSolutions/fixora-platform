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
| D-2 | Actor kinds (requirement step 2) | **anonymous; stranger** (signed in, no role); **owner homeowner** (the requester); **other homeowner** (another household); **offered technician**; **other technician of another company**; **colleague technician of the same company**; **contractor administrator of the offered technician's company**; **administrator of another organization**; **dispatch staff** (`platform_admin`, two factors, young session); **staff with one factor**; **staff with an old session**; **other staff / staff who is the technician** (the self-dispatch cell); **system** (command level only: no route accepts a system actor). Every actor meets every route; the table names which are allowed, all others are denied and must write nothing |
| D-3 | Inventory guard | A test builds the real route table and asserts the matrix covers exactly the 26 operation ids, each with its permission key; a 27th route without a row, or a row for a route that vanished, fails. A second test lists every command and query the application exposes and asserts each is either routed or named in the "no route" list with its command-level test |
| D-4 | "Nothing written" | A fingerprint scoped to the fixture's own ids: request, offer, candidate, assignment and appointment rows (state, version), `aggregate_operations`, decisions, attempts, audit rows for the resource, outbox rows for the aggregates. Compared before and after each deny sweep. No table-wide count |
| D-5 | Policy-version tests | Through the real policy definitions over fixture values and a policy port that stamps real versions: the decision row keeps name, version, outcome and reason codes for booking, matching, freshness and scheduling; a **new version** between booking and matching is the one used and recorded, and the older decision rows keep the older version; a version that stops matching the stored scope, no active version, an unreadable values source and a schema-invalid context each end in manual dispatch or a refusal with the closed reason code, never an eligible candidate |
| D-6 | Leak scan | Technician-facing responses (offer, offers list, assignment, appointments list; before and after acceptance) are scanned for the values of the fixture's requester id, property id, diagnostic case id, street address, city and coordinates (as strings and as numbers); the key allowlist is asserted too. Staff DTOs may carry ids but never an address or contact. Audit, decision, attempt and outbox rows of a full flow are scanned the same way |
| D-7 | Audit tests | Manual dispatch (assign), staff escalate, cancel and the staff-run StartMatching/Generate/Offer: actor is the signed-in staff member, action, resource, reason code, `before` and `after` (state, version) and the authority (the permission key), the request and correlation ids; a refused manual dispatch (ineligible technician, undetermined finding, self-dispatch) writes **no** audit row and no state; an override cannot be reached (`OVERRIDE_PATH_AUTHORIZED = false`): an ineligible technician is refused whatever the actor, and no override audit row exists |
| D-8 | Failure classes (section 17) | For **each** dependency (candidate pool, policy port, policy values, technician identity) and **each** failure shape (rejects, never settles within the bound, answers null, answers a malformed shape, answers an older or foreign finding), on **each** command that uses it: the outcome is a committed manual-dispatch routing (matching path) or a refusal that writes nothing (acceptance, assignment, scheduling), and no unknown answer produces a candidate or an offer. The timeout class uses the existing decision-pool timeout path where the port is wrapped by the runtime, and an injected never-settling port otherwise (recorded as a finding if the command has no bound) |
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

(Filled in during the build; see the completion record.)

## 7. Break-by-hand table

(Filled in at the end.)
