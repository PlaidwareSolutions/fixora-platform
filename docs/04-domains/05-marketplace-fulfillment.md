# FIXORA
# Domain 5: Marketplace Fulfillment
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own service demand, matching, job offers, assignment, scheduling, dispatch, ETA and operational technician location projections.

**Owning PostgreSQL schema:** `fulfillment`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `fulfillment` tables directly.

# 2. Responsibilities

The domain MUST:

- Maintain authoritative state for the entities listed below.
- Expose explicit commands and queries.
- Validate actor authorization and domain invariants.
- Invoke versioned policy where policy applies.
- Write canonical events through the transactional outbox for material state changes.
- Generate audit records for sensitive/manual/high-impact actions.
- Remain independent of client technology.
- Support later service extraction without redefining ownership.

# 3. Owned Entities

| Entity | Schema | Ownership |
|---|---|---|
| `ServiceRequest` | `fulfillment` | Authoritative domain entity |
| `MatchCandidate` | `fulfillment` | Authoritative domain entity |
| `JobOffer` | `fulfillment` | Authoritative domain entity |
| `Assignment` | `fulfillment` | Authoritative domain entity |
| `Appointment` | `fulfillment` | Authoritative domain entity |
| `DispatchAttempt` | `fulfillment` | Authoritative domain entity |
| `TechnicianOperationalLocation` | `fulfillment` | Authoritative domain entity |
| `ETARecord` | `fulfillment` | Authoritative domain entity |
| `FulfillmentDecision` | `fulfillment` | Authoritative domain entity |

The Data Architecture Specification defines exact columns, keys, indexes and cross-domain reference conventions.

# 4. Aggregate Guidance

Claude SHOULD organize repositories around transactional aggregates rather than one repository per table.

Guidance:

- Keep aggregate transactions inside this domain.
- Load only data required to enforce the command's invariants.
- Cross-domain context comes through public interfaces or approved projections.
- Do not construct distributed aggregates across schemas.
- Version concurrency-sensitive aggregates.

# 5. State Machines

```text
ServiceRequest:
CREATED -> MATCHING -> OFFERING -> ASSIGNED -> SCHEDULED
         -> MANUAL_DISPATCH
         -> CANCELLED/UNFULFILLED

JobOffer:
CREATED -> OFFERED -> ACCEPTED
                   -> DECLINED
                   -> EXPIRED
                   -> WITHDRAWN

Appointment:
UNSCHEDULED -> SCHEDULED -> CONFIRMED -> EN_ROUTE -> ARRIVED
           -> RESCHEDULED / CANCELLED / NO_SHOW
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Hard eligibility filters run before ranking.
2. Exactly one active assignment exists for an exclusive service request.
3. Job-offer acceptance is concurrency-protected and idempotent.
4. Ranking score cannot override credential, insurance, policy, trade, zone or availability blocks.
5. Operational location is ephemeral/projection data and does not become technician identity truth.
6. Manual dispatch uses the same eligibility checks unless an explicitly authorized/audited policy override exists.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateServiceRequest` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `StartMatching` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `GenerateMatchCandidates` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `OfferJob` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AcceptJobOffer` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `DeclineJobOffer` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ExpireJobOffer` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AssignTechnician` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ScheduleAppointment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RescheduleAppointment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CancelAppointment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `MarkTechnicianEnRoute` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `UpdateOperationalLocation` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `MarkTechnicianArrived` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `EscalateManualDispatch` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

Each command handler follows:

```text
authenticate actor
  -> authorize resource/action
  -> load aggregate
  -> validate expected version/idempotency
  -> evaluate applicable policy
  -> validate domain invariants
  -> mutate aggregate
  -> persist state + outbox in one transaction
  -> return stable result/error
```

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetServiceRequest` | Query | Authorized projection/aggregate read |
| `GetMatchCandidates` | Query | Authorized projection/aggregate read |
| `GetJobOffer` | Query | Authorized projection/aggregate read |
| `GetAssignment` | Query | Authorized projection/aggregate read |
| `GetAppointment` | Query | Authorized projection/aggregate read |
| `GetTechnicianETA` | Query | Authorized projection/aggregate read |
| `ListOpenDispatchExceptions` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `SERVICE_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `MATCHING_STARTED` | v1 | Published after authoritative state change where applicable |
| `MATCH_CANDIDATES_GENERATED` | v1 | Published after authoritative state change where applicable |
| `JOB_OFFERED` | v1 | Published after authoritative state change where applicable |
| `JOB_ACCEPTED` | v1 | Published after authoritative state change where applicable |
| `JOB_DECLINED` | v1 | Published after authoritative state change where applicable |
| `JOB_OFFER_EXPIRED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_ASSIGNED` | v1 | Published after authoritative state change where applicable |
| `APPOINTMENT_SCHEDULED` | v1 | Published after authoritative state change where applicable |
| `APPOINTMENT_RESCHEDULED` | v1 | Published after authoritative state change where applicable |
| `APPOINTMENT_CANCELLED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_EN_ROUTE` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_ARRIVED` | v1 | Published after authoritative state change where applicable |
| `MANUAL_DISPATCH_REQUIRED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `DIAGNOSTIC_RESULT_READY`
- `TECHNICIAN_AVAILABILITY_CHANGED`
- `TECHNICIAN_SUSPENDED`
- `ELIGIBILITY_BLOCK_CREATED`
- `SERVICE_REQUEST_CANCELLED` (reserved, no producer: ambiguity A-1; not consumed, see the amendment of 2026-11-14)

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Supply for current eligibility/availability.
- Trust & Risk for blocks/policy.
- Geospatial for distance/route/zone.
- Service Execution to create work-order handoff after assignment.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `fulfillment`.

Rules:

- Repository implementations live inside this domain.
- Other domains do not import these repositories.
- Use globally unique IDs for externally referenced records.
- Add `created_at`, `updated_at` where appropriate.
- Use explicit business timestamps.
- Use immutable/version records for historically significant decisions.
- Avoid universal soft-delete.
- Cross-domain IDs are references, not ownership.
- Index state/time/foreign-reference fields used by operational queries.

# 13. Concurrency and Idempotency

Commands that can be retried externally MUST accept/use an idempotency key or stable operation ID.

Concurrency-sensitive transitions MUST use one or more of:

- Aggregate version check.
- Unique constraint.
- Row-level lock.
- Compare-and-set update.
- Idempotency record.

A retry MUST return the prior committed result where safe rather than duplicate side effects.

# 14. Policy Integration

Policy evaluation is explicit and versioned.

A policy decision record SHOULD retain:

```text
policy_name
policy_version
subject/context references
decision
reason_codes
evaluated_at
```

Domain code MUST NOT scatter business/risk thresholds as ungoverned constants.

# 15. Audit Requirements

Audit material actions including:

- Privileged/manual actions.
- State overrides.
- Approvals/rejections.
- Access/eligibility/financial/risk changes where relevant.
- Policy-driven blocks and exceptions.

Audit payloads summarize change without copying unnecessary sensitive content.

# 16. Background Jobs

- `MatchServiceRequest`
- `ExpireJobOffers`
- `RecalculateETA`
- `DispatchRetry`
- `AppointmentReminderProjection`
- `UnfulfilledRequestEscalation`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

If automation cannot match safely, create Ops case/manual dispatch. Never relax hard eligibility silently.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Location data is purpose-limited. Customer address exposure to technicians follows assignment/access rules.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=marketplace-fulfillment
operation
request_id
correlation_id
causation_id
actor_id
market_id
aggregate_type
aggregate_id
duration_ms
result
error_code
```

Domain health metrics SHOULD include state-machine backlog, command failures, event/outbox lag and business exceptions.

# 20. Operations Integration

Automation failure that requires human resolution creates or links an `OpsCase`.

Operations may invoke approved commands but MUST NOT directly edit `fulfillment` tables.

# 21. Client Mapping

The Homeowner, Technician, Operations, Contractor and Management clients consume this domain only through API/query contracts appropriate to their authorization.

No client receives repository or database semantics.

# 22. Testing Requirements

Minimum:

- State transition unit tests.
- Invariant tests.
- Authorization negative tests.
- Policy version tests.
- Idempotency tests.
- Concurrency tests for exclusive transitions.
- Repository integration tests.
- Outbox atomicity tests.
- Consumer duplicate-delivery tests.
- Failure/retry tests.
- API contract tests.

# 23. Service Extraction Readiness

High-priority extraction candidate once matching/dispatch/realtime/location load needs independent scaling.

Before extraction, an ADR MUST show evidence for scale, isolation, security/compliance, team ownership, technology specialization, release independence, stable data boundary or regional need.

# 24. Claude Build Rules

Before changing this domain Claude MUST identify:

```text
aggregate
command/query
state transition
invariants
authorization
policy
persistence owner
sync dependencies
published events
consumed events
idempotency
audit
failure behavior
tests
```

Claude MUST NOT add a cross-domain repository import to make implementation easier.

# 25. Initial Definition of Done

The domain foundation is complete when:

1. Domain manifest exists.
2. Schema migrations exist.
3. Aggregate/repository interfaces exist.
4. Commands and queries use explicit DTOs.
5. State transitions are tested.
6. Canonical events are registered.
7. Outbox integration works.
8. Authorization/policy hooks exist.
9. Audit requirements are implemented.
10. Idempotency/concurrency behavior is tested.
11. Ops fallback exists for material automation failure.
12. Architecture dependency tests pass.

# Amendment 2026-11-10: Wave 4 gaps (OD-W4-13, correction W4-C2)

Recorded when founder round 11 approved the Wave 4 catalog corrections and specification amendments (OD-W4-13 option A). These are notes of gaps found while deriving the Wave 4 dependencies (`docs/execution/wave-4/outline.md` sections 3 and 9); the text above is unchanged and reads together with it. The notes choose no value and add no command, state or query. The wording that closes each one is written at FIX-FUL-002 planning.

- **Section 8, Query contract.** The list queries that FIX-TECH-002 and FIX-TECH-004 need (a technician's offers and appointments) are missing (ambiguity A-5). They are added to this section by amendment at FIX-FUL-002 planning.
- **Section 7 or 9, request cancellation.** Section 10 consumes `SERVICE_REQUEST_CANCELLED`, but no specification names who cancels a service request or who publishes the event (ambiguity A-1). The producer is named by amendment at FIX-FUL-002 planning; who may cancel is OD-W4-10.
- **Section 10, Consumed events.** `ELIGIBILITY_BLOCK_CLEARED` is not in the consumed list, though Marketplace Supply consumes it (ambiguity A-4). Whether to add it is decided by amendment at FIX-FUL-002 or FIX-FUL-004 planning.

# Amendment 2026-11-14: FIX-FUL-004

Proposed by the FIX-FUL-004 build; the lead accepts or drops it at merge. It adds **no operation or event name**: the fourteen events, the five consumed events and the six jobs are already in sections 9, 10 and 16, so the manifest names do not change (the bullets below deliberately do not open with a section code span, as the Supply amendment of 2026-11-08 does not). It also **closes the Wave 4 gap notes above that concern events**: request cancellation (A-1) is resolved as below, and `ELIGIBILITY_BLOCK_CLEARED` is answered (A-4).

- **Which transition publishes which event (section 9).** Each event is appended through the outbox in the transaction of the state change that names it, from the transition records the commands hand over, never from a separate step: creating a request publishes `SERVICE_REQUESTED`; starting matching `MATCHING_STARTED`; admitting candidates `MATCH_CANDIDATES_GENERATED` (a count only); sending an offer `JOB_OFFERED`; accepting, declining and expiring an offer `JOB_ACCEPTED`, `JOB_DECLINED` and `JOB_OFFER_EXPIRED`; the one assigning move, by an accepted offer or by manual dispatch, `TECHNICIAN_ASSIGNED` (its handoff fact for Service Execution carries the assignment source); scheduling `APPOINTMENT_SCHEDULED`; a reschedule `APPOINTMENT_RESCHEDULED` for the retired appointment (naming its replacement and the side) and `APPOINTMENT_SCHEDULED` for the replacement; a cancelled appointment `APPOINTMENT_CANCELLED`; the two technician taps `TECHNICIAN_EN_ROUTE` and `TECHNICIAN_ARRIVED`; and every escalation to manual dispatch, whether staff or a fail-closed routing, `MANUAL_DISPATCH_REQUIRED` with the closed reason of the decision record. No event is published for a withdrawn offer, a confirmed appointment, a no-show, the end of an assignment or a cancelled or unfulfilled request: section 9 names none, and none is invented.
- **Payloads carry no restricted value (section 18).** A payload holds identifiers, closed statuses, a count and instants. An address, a postal code, a name, a phone number, coordinates, the homeowner's availability windows and free text never leave Fulfillment. `SERVICE_REQUESTED` holds the requester, the property and the diagnostic case by reference and is therefore `CONFIDENTIAL`; the other thirteen are `INTERNAL`.
- **Request cancellation (A-1), resolved by the review ruling.** Exactly fourteen events are published and `SERVICE_REQUEST_CANCELLED` is **not registered, not published and not consumed**: section 9 names fourteen, and a consumer without a producer is dead code. Cancelling a request is a Fulfillment command whose effects (open offers withdrawn, the assignment ended, live appointments cancelled) commit in its own transaction, and each cancelled appointment publishes `APPOINTMENT_CANCELLED`. The entry in section 10 is marked reserved, with no producer. Any future cross-domain trigger must be an explicit request-to-cancel event owned by the requesting domain, consumed by invoking the cancel command, never by an event that changes state itself.
- **Consumed events (section 10).** `TECHNICIAN_SUSPENDED`, `ELIGIBILITY_BLOCK_CREATED` (technician subjects only) and `TECHNICIAN_AVAILABILITY_CHANGED` (only when no availability window is left) withdraw the technician's admissions and open offers on requests still being matched, and flag each assigned request that is theirs for a person (no automatic reassignment: the machines have no way out of `ASSIGNED`, A-9). An event can only remove candidacy, never add it, so staleness is handled by direction, not by ordering; re-adding goes through a fresh Supply query at offer time. `DIAGNOSTIC_RESULT_READY` records one decision on each open request of the case and changes nothing else. Each effect claims a durable operation key besides the platform's marker (per event and per admission or request), so a redelivery after the marker is gone acts once per admission; an admission reinstated since is removed again, which is the removal direction. After a withdrawal the request is offered the next candidate by the `DispatchRetry` job, never inline.
- **`ELIGIBILITY_BLOCK_CLEARED` (A-4).** It is deliberately **not consumed**: a clearing can only add candidacy, and Fulfillment re-adds candidacy only through a fresh Supply query.
- **Jobs (section 16).** `ExpireJobOffers` closes each sent offer past its expiry as the registered offer-expiry actor; `MatchServiceRequest` starts matching and admits candidates; `DispatchRetry` makes the next serial offer to an `OFFERING` request with no live offer, and the matching policy decides to offer, to wait or to send the request to manual dispatch once the candidates are used up. A step that keeps failing is skipped for a growing delay and, after the configured consecutive failures, the request is routed to manual dispatch with the reason `JOB_FAILED`, which `ListOpenDispatchExceptions` lists. `UnfulfilledRequestEscalation` is a governed placeholder: when a request is declared unfulfilled is OD-W4-10 and open, so every run logs `deferred` and moves nothing. `RecalculateETA` and `AppointmentReminderProjection` are not built: their values are OD-W4-06 and OD-W4-07, both open.
- **The dispatch exception list (section 8).** `ListOpenDispatchExceptions` gains two further sources: an `ASSIGNED` or `SCHEDULED` request whose active assignment is to a technician recorded as suspended or blocked since the assignment was made (only a reassignment clears it, no later decision hides it), and a request a job failed past its limit on and could not send to a person (one write-once `JOB_FAILED` decision), in `CREATED` or `MATCHING`.

# Amendment 2026-11-15: FIX-TECH-006 (the technician diagnostic brief route)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It adds no command, event, table or state.

- **The brief route (section 8).** The technician diagnostic brief, operation getTechnicianDiagnosticBrief at the path /api/v1/technician/service-requests/{requestId}/diagnostic-brief, is a Fulfillment-owned route: Fulfillment answers who may see it and until when (it owns the assignment); Diagnosis and Home Intelligence answer what it says, composed in the API layer (ADR-0011 R1, S4). Access is the live assignment: the route proves the caller is the technician of the request's active assignment (`ended_at IS NULL`, `GetAssignment`'s own check) before it names the organization, then authorises the new permission `technician.diagnostic-brief.read` in that contractor, and the handler proves the assignment again right before any data is read. Every other case (unknown request, no live assignment, an ended one, a colleague's, another company's, a user who is no technician, a technician whose Supply row is not `ACTIVE`) answers the one `FULFILLMENT_ACTOR_NOT_PERMITTED`: the brief is a privacy read, so it refuses a `SUSPENDED` or removed assignee until the founder's suspended-but-assigned rule (OD-W4-10) decides otherwise; the other technician routes are unchanged. The next read after the assignment ends is that refusal. Completion does not end an assignment today (only a cancel does), so access follows the request state until Wave 5 ends assignments on completion; nothing further is granted after completion (the period is OD-W4-09's open half).
- **Request facts.** `RequestFacts` (the route-side lookup, never returned to a client) gains `diagnosticCaseId`, so the composition can read the case server-side. The brief never returns the case id, the property id or the requester.

# Amendment 2026-11-24: FIX-FUL-007 (the visit read model)

Recorded under the delegated authority of the engineering lead for spec amendments (founder round 20, D-1 approved the row); the text above is unchanged and reads together with it. It adds one query and no command, event, table, state or permission. The plan is `docs/implementation/FIX-FUL-007-plan.md`.

- **Section 8, Query contract.** `ListMyAssignments` is added: the live assignments (`ended_at` null) of the signed-in technician's own technician rows, offer-born and staff-assigned alike, oldest first by assignment time, one keyset page (at most 50; the cursor is looked up among the caller's own rows). Area level only (OD-W4-09 open): trade, ZIP, service region and the homeowner's availability windows, with the current appointment OF THAT ASSIGNMENT (the latest one not in a terminal state, or none) and whether the scheduling command's state rule accepts a new visit time (request assigned or scheduled, assignment live, no live appointment; eligibility, freshness, policy and the window remain the command's to judge); no address, name, contact, requester, property, case or technician id. It is read under the existing `technician.appointment.read` at `GET /api/v1/technician/assignments`.
- **The allowed actions of a visit (sections 7 and 8).** `GetAppointment` answers, per viewer, which visit actions the server would accept from that viewer now. The answer is not a rule set of its own: one Fulfillment function asks the commands' own pure operations (reschedule, cancel, en route, arrived) with the facts each command would gather, the command's identity check (the requester; the owner of the assignee's technician row), the permission of the route that serves the action (asked of the authorizer at read time) and, for a technician reschedule, the active scheduling version, evaluated with the command's own context as a Trust & Risk **preview** that records nothing (ADR-0010 PE-22). It is listed only when the assignee's declared availability can be read and some window exists that the command would accept at the same instant (judged by the command's own window and calendar rules). With no active version, an unreachable source or any refusal the action is not offered and no reason is given. The technician's list reads carry the other words only; the reschedule word is answered by the single read. The input of an action (a proposed window, a reason code) is the command's to judge. The household's answer has the homeowner shape (`reschedule.windows`, `cancel.reason_codes`); the assignee's has the four words `RESCHEDULE`, `CANCEL`, `MARK_EN_ROUTE`, `MARK_ARRIVED`; the two never share a schema. The homeowner is offered no replacement window until OD-FUL-007-01 is decided (fails closed).
- **The technician's own appointment read.** GetAppointment for the assigned technician is served at `GET /api/v1/technician/appointments/{appointmentId}` under `technician.appointment.read`: the route proves the caller owns the technician row of the appointment's live assignment before it names the organization, so an unknown appointment, a colleague's, another company's, a user who is no technician and the technician of an ended assignment all answer the one `FULFILLMENT_ACTOR_NOT_PERMITTED`. After an assignment ends the displaced technician reads none of its appointments (the access-after period is undecided); `ListMyAppointments` keeps only appointments of live assignments.
- **The request's current appointment.** `GetServiceRequest`, as the household reads it, names the request's current appointment: the latest appointment that was not replaced by a reschedule, or none. A reschedule creates the replacement in the same transaction, so the answer follows it; a cancelled visit stays current until another is scheduled.
- **Organizations of the technician lists.** `ListMyJobOffers`, `ListMyAppointments` and `ListMyAssignments` are refused only when no organization of the caller authorises the list, and keep only the caller's technician rows whose contractor the caller is authorised in for the read, decided before the page limit, so a technician of two companies is never shown one company's work on the authority of the other.


# Amendment 2026-11-24: FIX-DIAG-010 (the booking's trade comes from the published result)

Recorded under the delegated authority of the engineering lead for spec amendments (founder round 20, D-2b lead-adopted: the reviewer names the bookable trade with the result); the text above is unchanged and reads together with it. It adds no command, query, event, table, state or permission. The plan is `docs/implementation/FIX-DIAG-010-plan.md`.

- **The trade of a booking (section 7, `CreateServiceRequest`).** The route reads the trade from Diagnosis with the case (ADR-0011 S4, one composition reader `readBookingCase`): the trade the named reviewer gave the published result (Diagnosis amendment A-52), present only when the case is `CUSTOMER_DECISION` and its result is served. The command receives that trade, never a client's; the decided scheduling version's `bookableTradeCodes` check is unchanged. The request field `trade_code` is optional and kept for compatibility: absent is accepted; a value that differs from the result's trade, and any booking from a result that names no trade, are refused `FULFILLMENT_TRADE_NOT_BOOKABLE` before the policy is read, and nothing is written. This replaces the provisional "the trade is the caller's choice" of FIX-FUL-002 Part A. The route passes the property the caller was authorised on, and Diagnosis answers nothing for a case of another property, before any result is read: a foreign case and an unknown case are the same not-found refusal. The read runs on the decision pool (ADR-0011 P1). A case is bookable only in `CUSTOMER_DECISION`: `PRELIMINARY_RESULT_READY`, formerly also listed, has no served result and so no trade, and is refused `FULFILLMENT_TRADE_NOT_BOOKABLE` like any case that is not ready.

# Amendment 2026-11-24: FIX-FUL-008 (the suspended-assignee rule and the staff takeover)

Recorded under founder round 17 (GAP-1 and GAP-2 of OD-W4-10: "a Marketplace Fulfillment specification amendment, wording closed at the consuming plan"), founder round 20 (D-1 approved the row; D-6 lead-adopted the build now) and the founder's decision of OD-SVC-003-01, option N, on 2026-11-24; the text above is unchanged and reads together with this note, which closes the wording. It adds one command, one state edge, one stored fact and two optional event fields, and no permission, table, event type or state. The plan is `docs/implementation/FIX-FUL-008-plan.md`.

- **Section 7, Command contract.** `TakeOverServiceRequest` (Mutation; idempotent when externally retryable; validates actor, policy and current state): a person at Fixora moves an `ASSIGNED` or `SCHEDULED` request back to `MANUAL_DISPATCH` under the request version they read, with a closed reason code. In the same transaction every open offer is withdrawn, the live assignment ends with the end reason `STAFF_TAKEOVER`, every visit not yet under way (`UNSCHEDULED`, `SCHEDULED`, `CONFIRMED`) is cancelled, and the actor, the authority (`dispatch.assign`), the reason and the ids and states before and after are audited. `AssignTechnician` then assigns another technician under the same eligibility check (invariant 6; never waived). A visit already `EN_ROUTE` or `ARRIVED` has no cancel move, so the takeover is refused and writes nothing (`VISIT_UNDER_WAY`, OD-FUL-008-01). Served at `POST /api/v1/manage/service-requests/{requestId}/take-over` for platform staff holding `dispatch.assign`, a staff power action (a sign-in within 15 minutes; OD-FUL-008-02).
- **Section 5, the takeover edge.** The added arrows:

```text
ServiceRequest takeover (founder round 17, GAP-2):
ASSIGNED/SCHEDULED -> MANUAL_DISPATCH
```

- **Why an assignment ended (sections 3, 9 and 11).** An assignment records why it ended, a closed value: `REQUEST_CANCELLED` (the homeowner cancelled the request), `STAFF_TAKEOVER` (the takeover above), or `UNRECORDED` (an assignment ended before the reason was stored; never written by a command). It is fixed once set and present exactly when the assignment has ended. Service Execution reads it through its Fulfillment port (`assignmentContext`), and its rule N closes a superseded work order only on `STAFF_TAKEOVER`. `MANUAL_DISPATCH_REQUIRED` v1 gains two optional fields, present only when the move into manual dispatch ended an assignment (only the takeover does): the ended assignment's id and its end reason; its `reason_code` is then `STAFF_TAKEOVER` (a compatible additive change, canonical event catalog section 5). No assignment-ended event is added: section 9 names none.
- **The suspended assignee (sections 6, 7 and 18; GAP-1).** The technician's schedule, reschedule, cancel, en-route and arrived commands act only for an assignee whose Supply row is `ACTIVE`, the proof the diagnostic-brief route uses; any other assignee meets the same `FULFILLMENT_ACTOR_NOT_PERMITTED` as a stranger, a colleague, an unknown visit and a displaced technician, byte for byte. They also act only on a live assignment: after an assignment ends the displaced technician can do nothing with its visits. The visit's allowed actions and the job list's `can_schedule` follow the same rule, so a frozen visit offers the technician nothing. A suspended assignee's frozen visit reaches a person through `ListOpenDispatchExceptions` (the request is flagged when the suspension is consumed) and is resolved by the takeover. A **deactivated** assignee (Supply `INACTIVE`) is refused the same way but is **not** listed: Supply publishes no event on deactivation and the canonical catalog names none, so none is invented here (OD-FUL-008-03 records the follow-up). A visit already en route or arrived when its technician is suspended cannot be taken over (`VISIT_UNDER_WAY`) and no operation resolves it today (OD-FUL-008-01, the founder's with OD-W4-10). An eligibility block on a technician whose Supply row stays `ACTIVE` is not this rule: the request is flagged the same way and a person takes it over.

# Amendment 2026-11-24: FIX-TECH-020 (what a technician is told to place an arrival window)

Recorded under the delegated authority of the engineering lead for spec amendments (lead ruling of 2026-11-24 after the FIX-TECH-020 review: the additive read fields that close gaps G-TECH-020-1 and G-TECH-020-2); the text above is unchanged and reads together with it. No command, rule, state, event, permission or table changes.

- **The arrival length on the technician's job list** (review M1 and m1 of the same day folded in). Every item of `ListMyAssignments` states `arrival_window_minutes`; the technician's own `GetAppointment` does not (no screen reads it there, and it would need a second preview beside the allowance's): the decided arrival length of the scheduling version that applies to the request's stored geography scope, asked exactly as `ScheduleAppointment` asks (its own context builder over the homeowner's stored windows at the request's submission time, a Trust & Risk preview that records nothing, then the decided values of the version the preview named, read by the command's own reader). It is null when the request holds no scope, no version is active, the source fails, the value is not a number, or the version DENIES this request (its stored windows too soon, too far or too short, judged by the scheduling policy's own evaluation over the command's own context): in every such case the command refuses whatever start is chosen. A window the technician sends must be exactly this long. The list previews once per distinct scope, reads values once per version and evaluates each request with the policy's own pure function, after the read transaction closed.
- **Section 11, a synchronous dependency added: Home Intelligence `ListMarkets` through `RegionTimeZonePort`** (declared in the manifest's `ports:`; ADR-0011 Wave 4 note), display only.
- **The zone on the technician's reads.** `ListMyAssignments` items and the technician's own `GetAppointment` state `time_zone`: the IANA zone of the request's service region, which is its market's zone, owned by Home Intelligence and read through a declared port (`RegionTimeZonePort`) that the API composition implements over Home Intelligence's own `ListMarkets` (one read per page or single read). It is for display only: every instant stays UTC on the wire and no rule of this domain reads a zone. It is null when the request has no region, the region is unknown or the source fails; the client then shows UTC with the label.
- **Not added: an earliest and latest start.** `ScheduleAppointment` measures the lead time and horizon on the homeowner's stored windows from the request's submission time, not on the start the technician chooses; the only bound on that start is that it is not in the past. No start bounds are stated, because none exists that the command enforces on the technician's choice.
- Neither field appears on `ListMyAppointments` rows. (Amended by FIX-FUL-006 review m7: the household's `GetAppointment` now states `time_zone` too, see below; it never states the arrival length.)

# Amendment 2026-11-24: FIX-FUL-009 (automatic matching in the worker)

Recorded under the delegated authority of the engineering lead for spec amendments (founder round 20, D-1 approved the row; D-7 lead-adopted: automatic matching is wired for the exit, the staff commands stay the fallback). The text above is unchanged and reads together with it. It adds no command, query, event, table, state, permission or policy value. The plan is `docs/implementation/FIX-FUL-009-plan.md`.

- **One assembly of eligibility (sections 11 and 17).** Cross-domain eligibility is assembled once, by Fulfillment's own candidate pool, over sources each deployable's composition forwards to the providers: Supply's plain facts and pure eligibility rule, Trust & Risk's requirement set and block state, Home Intelligence's region check, each one read at depth 1. The API (staff-driven matching, the technician's accept) and the worker (automatic matching) compose the same module; the guard of FIX-FUL-002 is widened to "assembled once, in this module". Every unknown is still a refusal.
- **Automatic matching (section 16).** With the worker's per-environment switch on, `MatchServiceRequest` starts matching, admits the eligible candidates ranked by the active matching version, and makes the first serial offer in the same run, as the registered matching job; `DispatchRetry` offers the next candidate after an expiry, a decline or a withdrawal, and the matching version decides when the candidates are used up and the request goes to a person. With the switch off, both jobs log `deferred` and move nothing, and staff drive matching through the same commands. A step that another actor overtook (a staff member, the other job, a second worker) is recorded as superseded, not as a job failure; the request claim and the one-open-offer rule let exactly one of them change anything. Neither job touches a request in `MANUAL_DISPATCH`, `ASSIGNED` or `SCHEDULED`, including one a person took over (FIX-FUL-008).
- **Fail closed (section 17).** With no active matching or eligibility-freshness version, no automatic offer is made: the request goes to manual dispatch with the reason the commands record (`NO_ACTIVE_POLICY`) and is listed for a person, exactly as when staff run the commands. The worker refuses to start in production with the switch on; switching matching on in production is a later decision.
- **Review round (same date).** The candidate assembly reads Supply's own coverage answer and Supply's own eligibility rule through Supply's facade instead of re-stating either; Fulfillment keeps one table of Supply's reason codes, held equal to Supply's list by a test, and an unknown reason refuses. The ports are declared in the manifest (ADR-0011, Wave 4 port graph). Each automatic dispatch step (starting matching, admitting candidates, offering, and the job's own escalation to a person) is audited under the matching job's system actor, with the step's routing reason or `AUTOMATIC_DISPATCH_STEP` (a person's step keeps `STAFF_DISPATCH_STEP` and the route's permission), so the two are told apart. When the matching job finds a source unavailable (a policy or eligibility read that failed or timed out, including Trust & Risk's requirement set or block state and Home Intelligence's region check), the step rolls back and is retried on the next run, reaching a person through the job's failure limit (`JOB_FAILED`); a definite answer (no active version, nobody eligible, a refused or stale finding) still goes to a person at once, and a person running the command sees the same routing as before.
- **Eligibility at the decision.** The offer re-assesses the chosen technician from live rows at the moment of the offer (skills, availability, credentials, blocks, zone), so a change after candidate generation is seen without an event.

# Amendment 2026-11-24: FIX-FUL-006 (booking from a published result: the booking offer)

Recorded under the delegated authority of the engineering lead for spec amendments (founder round 20: D-1 approved the row, D-4 decided the two-block shape, D-2b and D-9 lead-adopted); the text above is unchanged and reads together with it. It adds two queries and one policy, and no command, event, table, state or permission. The plan is `docs/implementation/FIX-FUL-006-plan.md`.

- **Section 8, Query contract.** `GetBookingOffer` is added: what the household may book from a case's published result now, answered at `GET /api/v1/booking/offer?property_id&diagnostic_case_id` under `service-request.create` on the property named in the query (Fulfillment's own `/booking` prefix: `/properties` is Home Intelligence's). The case is read from Diagnosis for that property only (an unknown case and a case of another property are one answer); the trade is the one the named reviewer gave the result (A-52). The offer is present only when `CreateServiceRequest` would accept a booking of any one offered block at that instant: the active `fulfillment.scheduling` and `fulfillment.booking-blocks` versions of the property's geography are usable (previewed, nothing recorded), the trade is on the bookable list, the property's service region has a zone, and at least one block lies inside the lead time and horizon. It names the property, the trade, the urgency `STANDARD` (OD-W4-12), the most blocks that may be chosen (the command's structural bound of 20 windows, never more than are offered), the zone and the offered blocks as instants with their part of the day; `notice` is always null (OD-W4-08). Otherwise the offer is null, with no reason. No price, payment or commitment text.
- **Section 8, Query contract.** `ListCaseServiceRequests` is added: the caller's own service requests booked from one case on one property, newest first (at most 50), answered at `GET /api/v1/booking/service-requests?property_id&diagnostic_case_id` under `service-request.read` on the property, in the request shape the commands return. No per-result booking limit exists (founder round 20, D-9); this is how the homeowner gets back to a request.
- **The homeowner's booking blocks (section 7, `CreateServiceRequest`; OD-W4-17).** A new policy, `fulfillment.booking-blocks`, holds the hours of the morning and the afternoon block (wall-clock minutes after local midnight) and the weekdays offered, as values of a version scoped by geography, so they can differ per region. It is a policy of its own because `fulfillment.scheduling` is frozen from its first merge (ADR-0010 PE-17, `ARCH_POLICY_DEFINITION_SNAPSHOT`); lead time, horizon, arrival length and the bookable trades stay in `fulfillment.scheduling`. `CreateServiceRequest` evaluates it after the scheduling policy and records the decision: every window must be exactly one block of an offered weekday in the zone's wall clock, else `FULFILLMENT_WINDOWS_INVALID` with reason `WINDOW_NOT_OFFERED`. With no active version, or no zone for the property's region, the booking is refused `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`; a zone source that fails is `FULFILLMENT_PORT_UNAVAILABLE`. A block whose boundary falls in a skipped or repeated daylight-saving hour is neither offered nor accepted on that date. The request's service region is now always the property's.
- **The zone of the blocks.** The IANA zone of the request's service region (its market's zone, owned by Home Intelligence), read through the declared `RegionTimeZonePort` (FIX-TECH-020), the one zone source of Fulfillment; the offer and the command read it the same way. Here the zone is part of a rule, not only of a display. A property with no service region (no ZIP in a region of its market) has no zone and cannot book: since this amendment every booking carries the property's service region, so a request booked by ZIP alone (`serviceRegionId` null), which the earlier text allowed, can no longer be created.
- **The zone on the household's appointment (review m7).** `GetAppointment`, as the household reads it, states `time_zone`: the IANA zone of the request's service region through the same `RegionTimeZonePort`, `null` when unknown, so the tracking page shows the visit in the zone the blocks were booked in. Additive and optional in the contract; no new route.

# Amendment 2026-11-24: FIX-SVC-004 (the assignment ends at technician completion)

Recorded under founder round 17, OD-W5-01 option A (correction W5-C7, which names "Marketplace Fulfillment specification sections 7 and 10: the command that ends an assignment on completion and the consumer that calls it") and OD-W5-11 option A ("the assignment ends at technician completion and technician access to customer data ends with it"); the text above is unchanged and reads together with this note, which closes the assignment-end hand-off of the FIX-TECH-006 amendment of 2026-11-15. It adds one consumed event and one end reason, and no command, state, permission or published event. The plan is `docs/implementation/FIX-SVC-004-plan.md` (decision D-10).

- **Consumed events (section 10).** Service Execution's `WORK_COMPLETED` is consumed by `fulfillment.work-completed`, a registered consumer actor. It ends the work order's assignment through the existing `endAssignment` operation, in the consumer's transaction, writing Fulfillment rows only, and only when that assignment is still live and names the event's request and technician; an assignment already ended by a cancellation or the staff takeover is left as it is. A redelivery changes nothing (the platform marker and an operation key per event and assignment).
- **Why an assignment ended (sections 3 and 9).** A third recorded reason, `WORK_COMPLETED`, joins `REQUEST_CANCELLED` and `STAFF_TAKEOVER`; it is written only by this consumer, while the request is still `ASSIGNED` or `SCHEDULED`. The request does not move: section 5 has no state after `SCHEDULED`, and none is invented. Ending the assignment publishes no event (section 9 names none). Service Execution's supersession rule reads only `STAFF_TAKEOVER`, so a completed work order is never superseded.
- **Access after completion.** The next read of the diagnostic brief, and every technician visit command, after the assignment has ended is the one refusal the brief amendment describes; nothing further is granted after completion (the after-completion period stays OD-W4-09's open half, today none).

# Amendment 2026-11-27: FIX-CON-009 (assignment counts for the contractor job report)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-CON-009-plan.md`, decisions D-1 and D-2; OD-W5-15 option A); the text above is unchanged and reads together with this note. It adds no command, event, table or state.

- **Application lookup `assignmentCountsOfTechnicians`.** For the technician rows the caller names (Marketplace Supply's answer, passed in by the API composition), how many assignments are live and how many ended by each reason of the closed list (`REQUEST_CANCELLED`, `STAFF_TAKEOVER`, `WORK_COMPLETED`, `UNRECORDED`; an ended row with no stored reason counts as `UNRECORDED`). Counts only: no request, appointment, area, homeowner or technician identifier leaves the read. It runs in its own transaction on the decision pool; a failed read rejects and is never read as zero. It is a lookup for a composition root, not a client query, so no name is added to section 8. Counting live rows stands in for the "read projections" of the Contractor App Specification section 8 for the pilot (gap G-CON-009-1 in the Wave 5 register).

# Amendment 2026-11-29: G-FUL-DEL-1 (retention classes and the held report in the account-deletion run)

Recorded under the delegated authority of the engineering lead for spec amendments, on session A's ruling on the round 31 pattern, 2026-11-29 (the reporting half of G-FUL-DEL-1, on the pattern founder round 31 decided for Service Execution and Operations; the owner has not decided it for Fulfillment; nothing is erased and no period is named) and ADR-0017. The text above is unchanged and reads together with this note; it adds one consumed event and one consumer, and no command, query, state, table or published event (`docs/implementation/G-FUL-DEL-1-plan.md`).

- **Retention (sections 12 and 18).** Eleven tables had shipped with no retention class (migrations 0041, 0042, 0047; found 2026-11-29). Each is now registered under a deferred class owned by this package and blocked by OD-FUL-RET-01 (founder with counsel; `docs/execution/wave-4/founder-decisions-needed.md`); the ETA records and the technician positions are also blocked by OD-W4-06 and OD-W4-05 (option A for the alpha, founder round 31: nothing is written to them). Nothing is purged. The operation keys keep their active class (30 days, FD-14 statement 8).
- **Section 10, consumed events.** `ACCOUNT_ERASURE_REQUESTED` (Customer & Identity, v1), by the consumer `marketplace-fulfillment.erasure-held-report` under its own registered system actor (registry version 31).
- **What it does.** One audit row `account-erasure.held` on the user, per intent and generation, whose summary (`account-erasure-held.v1`, the shape shared with Service Execution and Operations) lists every Marketplace Fulfillment table from the retention registry with its class: `HELD` with the class's blocking decision for a deferred class, `EXPIRES` with its window for an active one (today only `fulfillment.aggregate_operations`), and `erased: 0`. It reads and writes no `fulfillment` row and publishes no event. A redelivery, and a second event for the same intent and generation, write nothing (two consumer markers in `platform.idempotency_records`, 30 days).
- **What it does not say.** The report is per table, never per row or per person, and never content: it does not say whether the person has a request, an appointment or any other row here.
- **Unchanged.** The schema guards stay as built (the aggregate roots refuse DELETE and TRUNCATE; the append-only records refuse UPDATE, DELETE and TRUNCATE; `fulfillment.eta_records` refuses UPDATE only; `fulfillment.technician_operational_locations` refuses no change). The erasure half stays open (G-FUL-DEL-1) and blocks real customers.

# Amendment 2026-12-24: FIX-OPSW-006 (one request for dispatch staff)

**Recorded by the FIX-OPSW-006 plan (`docs/implementation/FIX-OPSW-006-plan.md`, section 12) under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no founder, legal or commercial value is set.**

- **Section 8, Queries.** `GetDispatchRequest`: one service request in any state, for dispatch staff (`GET /api/v1/manage/service-requests/{requestId}`, permission `dispatch.exception.read`, two factors and the staff session age). It returns exactly the fields of an entry of `ListOpenDispatchExceptions`: the request id, state, state change time, trade, ZIP code, the recorded reason code and version. No address, name, contact, requester, property or case. It lets a person act on a request the exceptions do not list. Like the exceptions and the candidates, it writes nothing and records no audit row; every command on a request is audited.

# Amendment 2026-12-26: a request cannot be cancelled once the technician is on the way (G-FUL-002-1; sections 7 and 13)

Recommended option, confirmed by the part-owner on 2026-12-28: once the technician is on the way, only staff can cancel (`docs/implementation/G-FUL-002-1-plan.md`). The text above is unchanged and reads together with this note.

- **Section 7, Command contract.** The homeowner's cancellation of a whole request (CancelServiceRequest) is refused while any visit of the request is EN_ROUTE or ARRIVED, with FULFILLMENT_PRECONDITION_NOT_MET (VISIT_UNDER_WAY), the answer of the staff takeover, and next_step CONTACT_FIXORA. Nothing is written. A visit stays ARRIVED after the work, so the refusal holds then too. Every earlier state cancels as before, with the reason recorded and no consequence.
- **Section 13, Concurrency and Idempotency.** A cancellation and "on the way" at the same moment both claim the request row under the version they read: exactly one succeeds.
- **The way out (sections 7 and 8).** `EndVisitUnderWay` and `ListVisitsForStaff` (amendments G-FUL-002-1 steps 1 and 3 below). A technician suspended on the way, and a job whose "stop" staff confirmed after a rejected change, are both on that list and end there. After `REPLACE` no visit is under way, so the homeowner may cancel again, on the request's page.
- **The request read (section 8).** The homeowner's request read says whether the caller may cancel the whole request now, with the closed reason list: only for the person who made it, and only when the command would accept it.
- **Not decided here (OD-W4-10).** What a cancellation costs after that moment, and no-shows.

# Amendment 2026-12-28: G-FUL-002-1 step 1 (staff end a visit that nobody else can end)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction: an engineering reading of statement 4 of the founder direction of 2026-12-28 ("never leave a customer or work order stranded"). The text above is unchanged. No event, migration, fee, reason code or founder value is added.**

- **Section 7, Commands.** `EndVisitUnderWay` (`POST /api/v1/manage/service-requests/{requestId}/end-visit`): permission `dispatch.assign`, two factors and a sign-in within 15 minutes, as `TakeOverServiceRequest`. It takes the version the person read, a reason of the takeover list and one of two next steps.
  - `REPLACE`: the visit is `EN_ROUTE` or `ARRIVED` and the work has not started. The visit is cancelled and keeps the times it was set out for and arrived at, the open offers are withdrawn, the assignment ends `STAFF_TAKEOVER` and the request returns to `MANUAL_DISPATCH`.
  - `CLOSE`: staff confirmed the technician's "stop" after a rejected change, so the work order is cancelled while the visit is still open. The visit is cancelled, the assignment ends `REQUEST_CANCELLED` and the request is `CANCELLED`.
- **What it refuses.** A visit that is not under way (`VISIT_NOT_UNDER_WAY`: the takeover is the command for it), work that has started (`WORK_STARTED`; its path is not built yet), a stop that is confirmed (`STOP_CONFIRMED`: only `CLOSE` fits) or is not (`STOP_NOT_CONFIRMED`). `TakeOverServiceRequest` is unchanged and still refuses `VISIT_UNDER_WAY`.
- **Section 5, Appointment.** Two moves are added, `EN_ROUTE` and `ARRIVED` to `CANCELLED`, by this command only. No homeowner or technician command reaches them.
- **Who may do it (sections 7 and 18).** Only a person who is independent of the job, in the meaning of OD-SVC-003-04, and who is not a member of the technician's company, with or without a technician row. Anybody else gets `FULFILLMENT_ACTOR_NOT_PERMITTED`, for every reason.
- **Failure model (section 17).** The independence and the state of the work belong to other domains and are read when the command runs. If one cannot be read, the command refuses with the retryable `FULFILLMENT_PORT_UNAVAILABLE`. One exception: `REPLACE` for `SAFETY_CONCERN` goes on. `CLOSE` has none, for any reason and any check. What was not checked (`INDEPENDENCE_NOT_CHECKED`, `WORK_STATE_NOT_CHECKED`) is kept with the decision, in the audit row and as an attempt row. A tie that is known, and work that is known to have started, are refused for safety as well.
- **Concurrency (section 13).** The request row is written first, under the version read, as every command does. Setting out, arriving, a cancellation and a second ending therefore meet `VERSION_CONFLICT`. The start of the work is another domain's write: it is refused once the assignment has ended. The command reads the state of the work a second time as its last step, so a start committed meanwhile refuses the ending (`WORK_STARTED`). A start that commits in the instant after that read stands beside the ending, and the work order is on `ListWorkOrdersWithEndedAssignment`, where staff close it.
- **Section 8, Queries.** `ListVisitsForStaff` (`GET /api/v1/manage/visits-for-staff`, permission `dispatch.exception.read`): the live jobs whose technician is not `ACTIVE`, deactivated included (OD-FUL-008-03: read when the list is read), and those whose stop is confirmed while the visit is open, each with the step staff can take now; and the endings that were not fully checked, for a second person. A source that cannot be read is named in `not_read`. No address, name, contact, requester, property or case.
- **Events (section 9).** Those of the moves it makes: `MANUAL_DISPATCH_REQUIRED` for `REPLACE`, and `APPOINTMENT_CANCELLED`. The staff member's reason is in none of them.
- **What stays open.** Ending a visit after the work started; closing a job before the work started; marking an unchecked ending as looked at; who may act on a job in the neighbouring commands (step 1b). No fee, hold or refund follows from this command.

# Amendment 2026-12-28: `OfferJob` and a live offer

**Recorded under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no command, state, event, error code or founder value is added.**

- **The gap.** `OfferJob` read the matching policy before it said anything about an offer already open. With no active version, or with its source down, the request went to manual dispatch, and that move withdraws every open offer. So a second press of "offer the job" could take away an offer the technician still held.
- **Refused while an offer is live (section 7).** While a technician holds a live offer on the request (`CREATED`, or `OFFERED` and not past its expiry), `OfferJob` never escalates. Whatever keeps it from making another offer (the allowed number is reached; the number cannot be read because the policy is missing, unusable or down; enough candidates were tried; no further candidate is left or can be assessed) is refused with `FULFILLMENT_OPEN_OFFER_EXISTS`, and nothing is written: the request, the offer, the attempts and the decisions stay as they are, and the operation id is not used up. The matching job keeps its retryable `FULFILLMENT_PORT_UNAVAILABLE` when a source is down. Where the policy allows more than one offer, a further one is made as before. When the policy is missing, unreadable or unusable, the refusal is preceded by a warning in the log with the request id and the reason: the request waits for the offer, so no dispatch exception shows the fault.
- **The failure model (section 17) is unchanged** for a request nobody holds a live offer on: no active policy, a source failure or no candidate left ends in manual dispatch. OD-W4-02 option A ("the next only after decline or expiry") gives the order: the live offer is answered or lapses first, then `DispatchRetry` runs the same command and a person is asked. An offer past its expiry that `ExpireJobOffers` has not closed yet is not live: an active policy still counts it as open, and without one the request goes to a person as before.
- **The matching jobs' own escalation (section 16).** After its configured failures a job sends the request to a person (`JOB_FAILED`). In the transaction of that move it looks for a live offer first and, with one, writes nothing; an offer committed while it runs moves the request's version, and the move fails on its claim. In both cases the request is not marked for staff (the write-once `JOB_FAILED` marker), because nobody has to act: once the offer is declined the next step runs, once it lapses `ExpireJobOffers` closes it, and further failures count and escalate as before.
- **A request a job could not send to a person (sections 8, 16 and 17).** When the move to manual dispatch itself fails (a lost connection), the request gets the write-once `JOB_FAILED` marker, so staff see it at once, and it stays in the jobs: the step and then the move are tried again after each backoff, up to its cap. The marker ends the automatic tries only in `CREATED`, the one open state with no edge to manual dispatch, and only until a person starts the matching. `ListOpenDispatchExceptions` lists a marked request in `CREATED` and in `MATCHING`; `MANUAL_DISPATCH` is always listed, and `OFFERING` whenever no offer is live. So no open request is out of every job and out of the list at once, requests marked before this change included.
- **One request never holds up another (section 16).** The backoff and the marker of a request apply to that request alone, for `ExpireJobOffers` too: before this change its query read them over all requests, so one marker stopped the expiry of every offer, and so did a recent failure when it was the attempt with the highest number of all requests.
- **A booking whose times are over is not offered (sections 7 and 16).** Times can pass while a request waits for an answer. `GenerateMatchCandidates` and `OfferJob`, for a job and for staff alike, send a request to a person with the reason `NO_WINDOWS` when no arrival window of the decided length fits into the times booked from now on. `OfferJob` also passes over a technician who has no such time left, by the rule of the admission. `AcceptJobOffer` refuses an offer on such a request with `FULFILLMENT_OFFER_EXPIRED` and writes nothing; the offer then lapses and the request goes to a person. All three read the length from the scheduling policy. When it cannot be read, or the policy refuses the booking, the first two fail as before; `AcceptJobOffer` answers `FULFILLMENT_POLICY_UNAVAILABLE` or `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`, never an eligibility code. At acceptance eligibility asks only that the technician declared some times; whether these meet the homeowner's is looked at when the offer is made, not again: no rule asks for it.
- **An offer ends when no visit can be planned any more (section 7; recommended option taken under the part-owner's standing instruction).** The decided time of an offer (OD-W4-02 A, 2 hours, a value of the matching policy) stays the maximum. An offer ends earlier when the last moment at which an arrival window fits into the homeowner's times comes first: at that moment it can still be accepted, one millisecond later it is over. `expires_at`, and so `JOB_OFFERED` and `JOB_OFFER_EXPIRED`, carry the real end. There is no smallest length: an offer made at the last moment is open for one millisecond, and how much time a technician should have at least is a business value nobody has decided.
- **The page of the exception list (section 8).** `ListOpenDispatchExceptions` returns at most 50 requests, oldest first, and no total. A request marked `JOB_FAILED` in `CREATED`, which is in no job, has its place before all others, so only fifty such requests that are older can keep it off the page. One in `MATCHING` is still in the jobs and is listed by age like the rest. The staff screen says when the page is full.
- **What still withdraws a live offer.** A person's `EscalateManualDispatch`, the takeover, the cancellation, the acceptance of another offer, and the consumers of section 10.

# Amendment 2026-12-28: a technician and a job of their own household

**Recorded as the recommended option taken under the part-owner's standing instruction. The text above is unchanged; no command, state, event, error code, contract or migration is added. OD-SVC-005-01 stays open.**

- **The rule (section 6, invariants 1, 4 and 6).** A technician is independent of the job they work on, in the same meaning of "independent" as OD-SVC-003-04, which is about the staff person who closes a stranded job: not the person who asked for it, and not a person who may access its home as an owner or member of the household. Eligibility has a block for it, `OWN_HOUSEHOLD`, beside the six it had, and it is found in the one assembly, so every caller applies it.
- **Where it holds (section 7).** `GenerateMatchCandidates` passes such a technician over and `OfferJob` offers the next one. `AssignTechnician` refuses with `FULFILLMENT_NOT_ELIGIBLE` and the reason, which staff see. `AcceptJobOffer` and `ScheduleAppointment` check again.
- **What the technician is told.** `FULFILLMENT_NOT_ELIGIBLE` with the general reason `POLICY`, as for other refusals that are not theirs to repair: not who asked for the job or where it is.
- **Failure model (section 17).** The facts are Supply's (the user of the technician row) and Customer & Identity's (`GetPropertyAccess`), read now through ports, never copied. When either cannot be read there is no answer: a matching job tries again, matching run by a person goes to a person (`ELIGIBILITY_UNDETERMINED`), and an assignment, an acceptance or a new visit is refused with the retryable `FULFILLMENT_PORT_UNAVAILABLE`. An offer a technician still holds is never withdrawn for it.
- **What was agreed before.** An assignment that exists stays and is never ended for this, and its visit goes on: it can be moved, cancelled, started and finished. Moving it asks only for the technician's availability, so it does not wait for the household facts. A new visit is refused; staff take the request over and assign another person.
- **How staff learn of it (sections 8 and 14).** A person can become a party to a job after it was assigned. When their new visit is refused, the request gets the decision `ASSIGNED_TECHNICIAN_UNAVAILABLE` with the reason `TECHNICIAN_OWN_HOUSEHOLD`, as for a technician who was suspended, so `ListOpenDispatchExceptions` lists it and `GetDispatchRequest` gives the reason. The refusal rolls back, so this is written in a transaction of its own on the decision pool (ADR-0011 P1), once for each assignment. It leaves the list with the assignment: after a takeover, or when another person is assigned. If it cannot be written, that is logged, the refusal stays the same, and the next refusal writes it.
- **What stays unseen.** Nothing looks through the assignments that exist, those made before this rule included: such a request appears when its next new visit is refused, not earlier.
- **Data (sections 12 and 18).** A decision can now say that a technician belongs to the household of a job. `fulfillment.fulfillment_decisions` is therefore classed `CONFIDENTIAL`, in the table's comment and in the retention registry (`docs/implementation/own-household-matching-plan.md`, D-9 and D-10). The table is append only and keeps its deferred class, so after an account deletion these rows stay until OD-FUL-RET-01 is decided.

# Amendment 2026-12-28: G-FUL-002-1 step 3 (staff end a visit after the work has started)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction: an engineering reading of statements 3 and 4 of the founder direction of 2026-12-28. It changes the amendment of step 1 only where it says so. No event of this domain, migration, fee, reason code or founder value is added.**

- **`EndVisitUnderWay` (section 7).** It takes one more input, `work_started_seen`. Work that has started is ended only when it is `true`; without it the command still refuses with `WORK_STARTED`. Both next steps are possible then:
  - `REPLACE`: as before the start. Staff close the old work order before a replacement can work.
  - `CLOSE`: the job ends, as after a confirmed stop.
- **What it refuses, for every reason.** Completed work (`WORK_COMPLETED`), also when the completion is committed while the visit is being ended. Everything step 1 refuses. The authority, the independence rule and the safety exemption are those of step 1.
- **Payment.** The hold is kept. It is neither freed nor charged by this command or because of it. Commerce refuses a charge once the assignment has ended, unless the work was completed.
- **The staff list (section 8).** After the start `step` stays `NO_STEP_YET` and the new field `step_after_start` says `END_VISIT_WORK_STARTED`; the new field `work_completed` says that the started work is completed. The published values are unchanged, because a client may not know a new one (API contract specification section 31).
- **A start or a completion in the same instant.** Service Execution reports work that had started in an ended visit (`WORK_STOPPED_UNFINISHED`), and work that was completed in the instant of the ending (`WORK_COMPLETED_IN_ENDED_VISIT`), and Operations opens a case. After the second one nobody else is sent.

# Amendment 2026-12-28: G-FUL-002-1, Q7a (staff close a job before its work starts)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction: an engineering reading of statements 2 and 4 of the founder direction of 2026-12-28 (`docs/implementation/G-FUL-002-1-close-before-work-plan.md`). The text above is unchanged. No migration, fee or founder value is added.**

- **Section 7, Commands.** `RecordHomeownerContact` (`POST /api/v1/manage/service-requests/{requestId}/homeowner-contacts`; permission `dispatch.assign`, two factors) records one try to reach the homeowner: the channel and what came of it, each from a closed list, never a number, an address or free text.
- **Section 7, Commands.** `CloseServiceRequestBeforeWork` (`POST /api/v1/manage/service-requests/{requestId}/close-before-work`; the same permission and a sign-in within 15 minutes) closes the request for one of two reasons. HOMEOWNER_NOT_REACHED needs as many tries without an answer, as far apart, and as much time since the first of them, as the active version of the policy fulfillment.unreached-homeowner asks for. HOMEOWNER_ASKED needs the last recorded talk to be the homeowner's wish to close.
- **Section 5, Service request.** One move is added, MANUAL_DISPATCH to CANCELLED by this command. Both commands work only in MANUAL_DISPATCH: a job with a technician comes there first by the takeover or by the ending of its visit.
- **Fail closed (section 17).** No version of the rule, or one marked as a placeholder in Production, closes nothing (CONTACT_RULE_NOT_SET). No number is decided. A tie to the job, work that has started for any assignment of the request, and a fact that cannot be read each refuse, with nothing written.
- **Concurrency (section 13).** Both commands claim the request row, so a recorded try moves its version and a close that did not see it is refused. The state of the work is read a second time as the last step, so work committed meanwhile refuses the close.
- **The reads (section 8).** GetDispatchRequest also returns the recorded tries since the request last came to a person. GetServiceRequest tells the household that a person at Fixora closed the request, with the reason only when it is one of these two.
- **Section 9, Domain Events Produced.** `REQUEST_CLOSED_BEFORE_WORK` version 1: the request, its state, the reason code and the instant. Engagement tells the homeowner from it.
- **Not touched.** The hold on the card, any fee, and the request's old work order.

# Amendment 2026-12-28 (FIX-PROD-005 Part 3: this domain's section of a person's copy)

Content decided under G-PROD-005-3 and OD-W2-08 (recommended option, confirmed by the part-owner on 2026-12-28). Plan: `docs/implementation/FIX-PROD-005-plan.md`, section 17.

- **Section 10, consumed events.** `PRIVACY_EXPORT_REQUESTED` (Customer & Identity, v1), by the consumer `marketplace-fulfillment.privacy-export` under its own registered system actor. It writes the requests the person made as a private object `exports/privacy/<export-id>/marketplace-fulfillment.json`, and one audit row. A request's state and appointments are in it only while the person can still open that home. Never an offer, a match, a technician or a dispatch record.
- **In-process read, no route.** The ids of the requests a person made for given homes, for Service Execution's section, through the worker's composition.

# Amendment 2026-12-28: FIX-COM-005 box 4 (the visits of an assignment, for Commerce)

Recorded under the owner's standing delegation for specification amendments (2026-11-03). It adds one read and no command, event, state, table, route or permission.

- **Section 8, Query contract.** `GetArrivedVisits` (new query, internal; no route): the visits of one assignment on which the technician arrived, each with its id and the time. Commerce reads it when staff decide whether work on a job that ended unfinished is charged. No person, address or reason.
- **After `EndVisitUnderWay` with work started** (amendment of G-FUL-002-1 step 3 above): the command itself still neither frees nor charges the hold. What becomes of it is decided by staff in Commerce (Commerce specification, amendment 2026-12-28): one person frees it, or two people charge a part or all of it, once.

# Amendment 2026-12-28: what the assigned technician is told of the customer (OD-W4-09, recommendation A)

Built off, under the open decision OD-W4-09, which is with counsel; no value is chosen and the decision stays open. The text above is unchanged and reads together with it. Plan: `docs/implementation/customer-disclosure-plan.md`. It adds no table, no event, no route and no permission key.

- **Section 18, address exposure.** An offer shows the area only. The technician of a live assignment is told the address of the job in `customer_disclosure` of their own `GetAppointment`, and nowhere else, while the technician is `ACTIVE`, the visit is not over, and the work is not started or under way with a work order that is not cancelled. In every other case the section is absent, the visit reads as before, and the answer does not say why.
- **Section 11, a synchronous dependency added.** Home Intelligence `GetServiceAddressForTechnician` through `ServiceAddressPort` (declared in the manifest's `ports:`; composed by `fixora-api` only). How far the work is comes from the route, as for `EndVisitUnderWay`; Service Execution now also says whether the work order is cancelled. When the address, the state of the work or the audit row fails, the visit is answered without the address and with `customer_disclosure_status: UNAVAILABLE`, only to the active technician of the live assignment.
- **Audit.** Every answer that carries the section writes one row, `appointment.disclose_customer`: the reader, the visit, the request, the technician and the names of the fields, never a value. The rules are proved again after the address was read, the live assignment in the transaction of that row, and the address is answered only after it committed.
- **Contact.** `contact_name` and `contact_phone` are in the contract and nothing fills them: Fixora holds no name and no phone number of a homeowner.
- **The switch.** `TECHNICIAN_CUSTOMER_DISCLOSURE`, off by default. It starts in Development and Staging only, on made-up homes; Production refuses it at the start and in the manifest check (gate RG-37).

# Amendment 2026-12-28: G-FUL-007-1 ("on the way" on the day of the visit)

**Recorded as the recommended option taken under the part-owner's standing instruction. The text above is unchanged; no command, state, event, error code, route or migration is added, and no number of hours is decided.**

- **The rule (section 7).** `MarkTechnicianEnRoute` is refused before the visit's own calendar day, in the time zone of its area, with `FULFILLMENT_PRECONDITION_NOT_MET` and the precondition `VISIT_DAY_NOT_REACHED`. Nothing is written. From the start of that day it is accepted as before, also long before the arrival window and after it.
- **Why.** Once the technician is on the way, the homeowner can neither move nor cancel the visit, nor cancel the request (amendment of 2026-12-26). One early tap, a week ahead for example, took that from them.
- **No zone (section 17).** The zone is that of the area's market in Home Intelligence. The command asks for it while its transaction is open, over the separate connections kept for decisions; the technician's read asks after its transaction. When it is not known or cannot be read, only what is certain in every zone is refused: a visit 25 hours ahead or more, the longest local day. A failed read therefore never stops a technician on the right day.
- **What the technician is shown (section 8).** `GetAppointment` for the technician lists `MARK_EN_ROUTE` by the same rule. `ListMyAppointments` makes no outside read and so knows no zone: in the 25 hours before a visit it can still list the word. The command decides.
- **Limit.** A visit that starts just after midnight cannot be set out for on the evening before. No offered block starts at such an hour today.
- **A mistaken tap on the day itself** has no undo by the technician. Staff end the visit (`EndVisitUnderWay`, `REPLACE`) and assign again.

# Amendment 2026-12-28: the request names its home and its case

The text above is unchanged and reads together with it. Plan: `docs/implementation/request-names-home-and-problem-plan.md`.

- **Section 8.** `GetServiceRequest`, as the household reads it, also names the property and the diagnostic case of the request, by id only. Who may read a request is unchanged. The ids open nothing: the owning domains answer for the home and the case, each under its own permission.

# Amendment 2026-12-29: who was taken off a request, in `GetMatchCandidates`

- **The candidate read (section 8).** Each candidate of `GetMatchCandidates` says in `assignment_ended_by_takeover` whether the technician's latest assignment to this request ended with `STAFF_TAKEOVER`. Assigning them again clears it. It is a mark for staff and refuses nothing.

# Amendment 2026-12-29: `ListTechniciansForRequest` (who staff can choose from)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. The text above is unchanged; no command, state, event, error code, permission or migration is added.**

- **Section 8, Queries.** `ListTechniciansForRequest` (`GET /api/v1/manage/service-requests/{requestId}/technicians`, permission `dispatch.assign`, two factors and the staff session age): the `ACTIVE` technicians of the request's trade whose zones cover its area by Supply's own rule. Trade and area are read from the request; the caller can filter by nothing.
- **What a row says.** The technician id, the legal name of their company, whether they may take the job now (`YES`, `NO` or `UNKNOWN`) and, for `NO`, the closed reason codes. No name of a person, contact, address, location or credential detail, and nothing about who the job is for. Whatever could not be read is `UNKNOWN`, never `YES`.
- **When.** Only while the request is in `MANUAL_DISPATCH`, read again before the answer. Any other state is answered `FULFILLMENT_SERVICE_REQUEST_NOT_FOUND`, like an unknown request. A request without a stored area is refused as `AssignTechnician` refuses it.
- **Order and limits.** The technician who has been with Fixora longest first; 20 on a page, 100 in all. These are engineering bounds, not business values. `limit_reached` says that there may be more, and a technician can still be assigned by their reference. One page checks its technicians for at most 2 seconds, below the request deadline; whoever is not checked by then is `UNKNOWN`.
- **The caller's own technician records** are left out, and `AssignTechnician` still refuses them (OD-SEC-H-S1-01).
- **It decides nothing.** `AssignTechnician` checks the chosen technician again and waives nothing.
- **Section 11, a synchronous dependency added.** Supply `ListEligibleTechnicians` through `AreaTechniciansPort` (declared in the manifest's `ports:`; composed by `fixora-api` only, on the decision pool). When it cannot be read, or the caller's own records cannot, the answer is the retryable `FULFILLMENT_PORT_UNAVAILABLE`, never an empty list.
- **Audit.** Every page writes one row, `service_request.list_technicians`: the reader, the request, the number of rows, the cursor and the technician ids. It is answered only after that row is committed.

## Amendment 2026-12-29: independence in manual dispatch (G-FUL-002-2)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. The text above is unchanged; no command, state, event, error code, permission or migration is added.**

- **Section 7.** `AssignTechnician` applies the company part of the independence rule of `EndVisitUnderWay` (G-FUL-002-1) to the chosen technician. The refusal is `FULFILLMENT_ACTOR_NOT_PERMITTED`; a fact that cannot be read is the retryable `FULFILLMENT_PORT_UNAVAILABLE`.
- **Section 8.** `ListTechniciansForRequest` answers such a technician `NO` with `POLICY`, and `UNKNOWN` when the fact cannot be read.

# Amendment 2026-12-29: a second request for the same problem names the open one (`CreateServiceRequest`)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. The text above is unchanged. One error code and one optional field are added; no command, state, event, permission or migration. Plan: `docs/implementation/booking-names-open-requests-plan.md`.**

- **Section 7.** While the caller has an open request for the same diagnostic case that `known_request_ids` does not name, `CreateServiceRequest` is refused with `FULFILLMENT_OPEN_REQUEST_EXISTS` (409) and nothing is written. A client that does not send the field is refused too. A repeat with the same Idempotency-Key and body is still answered with the first request. One send can name at most 50 earlier requests.
- **No limit is added.** One result may be booked more than once (founder round 20, D-9): a person who was shown the open request and names it gets another one.
- **What is open.** Every request that is not cancelled or unfulfilled and whose work has not been completed (no assignment of it ended with `WORK_COMPLETED`).
- **Concurrency (section 13).** The check and the insert are under one lock per case, held to the end of the transaction. Of two bookings sent at once, the later one sees the earlier.
- **What the refusal says.** `details.open_request_ids`: the caller's own unnamed open requests, by id. A request that another member of the household made is neither named nor counted (G-HO-BOOKING-1). A named id that is not an own open request changes nothing and is not reported.

# Amendment 2026-12-29: independence in staff dispatch, completed (G-FUL-002-3)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. The text above is unchanged where this does not say so; no command, state, event, error code, permission or migration is added.** It completes the amendment of the same day (G-FUL-002-2).

- **Section 7. One rule:** `AssignTechnician` and `TakeOverServiceRequest` apply the whole independence rule of `EndVisitUnderWay` (G-FUL-002-1): the job's requester and household, and the company of the technician. For the takeover that is the technician whose assignment would end. The refusal is `FULFILLMENT_ACTOR_NOT_PERMITTED`.
- **A fact that cannot be read** is the retryable `FULFILLMENT_PORT_UNAVAILABLE`, and nothing is written. The takeover has no exception for a safety concern: nobody is on the way or at the home yet.
- **An approved manual action** (`DISPATCH_ASSIGN`, `DISPATCH_TAKEOVER`): the rule is asked about the person who proposed it, the one who authorized it and the one who executes it. Operations hands over their ids; Fulfillment decides.
- **Section 8.** `ListTechniciansForRequest` answers every technician `NO` with `POLICY` to a reader with a tie to the job. The reader's homes and companies are read once for a page.

# Amendment 2026-12-29: independence when staff send a job to manual dispatch (G-FUL-002-2, extended)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. No command, state, event, error code, permission or migration is added.**

- **Independence.** `EscalateManualDispatch`: a person who asked for the job, or who belongs to the household of its home, is refused (`FULFILLMENT_ACTOR_NOT_PERMITTED`), because the command withdraws the open offers. A fact that cannot be read is the retryable `FULFILLMENT_PORT_UNAVAILABLE`, and nothing is written. The matching job's own escalation does not change.

# Amendment 2026-12-29: G-ID-009-4, step 1 (staff ask the customer in the app)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. The text above is unchanged. It adds no table, no migration, no event, no permission key and no number. Plan: `docs/implementation/G-ID-009-4-ask-the-customer-plan.md`.**

- **Section 7, Commands.** `AskHomeowner` (`POST /api/v1/manage/service-requests/{requestId}/homeowner-question`; permission `dispatch.assign`, two factors, nobody with a tie to the job) puts one fixed question on the homeowner's page of a request in MANUAL_DISPATCH: if Fixora should go on looking. One question at a time. It carries no text and no contact detail.
- **Section 7, Commands.** `AnswerHomeownerQuestion` (`POST /api/v1/service-requests/{requestId}/homeowner-question/answer`; permission `service-request.cancel`, and only the person who made the request) records the one answer, "keep looking". A "no" is `CancelServiceRequest`: there is no second way to cancel.
- **What the answer means.** The same as a recorded talk in which the homeowner wants to go on: an earlier wish to close is taken back, and the tries of `fulfillment.unreached-homeowner` count anew. An open question is no try, and silence closes nothing.
- **When a question is over.** It is answered, staff record a talk, or the request leaves MANUAL_DISPATCH. The same answer again is accepted and writes nothing.
- **A close because the homeowner asked waits for the question.** While one is open, `CloseServiceRequestBeforeWork` with HOMEOWNER_ASKED is refused (QUESTION_OPEN), because the homeowner's page says that the request stays open. The wish recorded again ends the question. The other reason is read again when its rule is approved (RG-38).
- **Section 14, the record.** Both are dispatch attempts of the mode MANUAL (`APP_QUESTION_ASKED`, `APP_QUESTION_KEEP_LOOKING`) with one audit row each. **The second one holds the homeowner's own id:** until now this table named only staff.
- **The reads (section 8).** GetServiceRequest gives the requester the open question. GetDispatchRequest gives staff the last question and `homeowner_wish`, what the homeowner said last. A client does not work that out from the tries.
- **Fail closed (section 17).** Where no placeholder is accepted, as in Production, the question is refused (QUESTION_WORDING_NOT_SET) until the owner approved the words.
- **Section 10, the person's copy.** It also holds the questions to the person and their answers, never who asked.

# Amendment 2026-12-30: G-ID-009-4, part 2 (the question to the homeowner is announced)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged where this does not say so; no command, state, route, error code, permission or migration is added.**

- **Section 9, Domain Events Produced.** `HOMEOWNER_QUESTION_ASKED` version 1: the request and the instant, never the question or a person. `AskHomeowner` appends it in its own transaction, once for each question. No state moves. A refused or repeated call publishes nothing, and neither does the answer.

# Amendment 2027-01-01: a job with a technician whose times have passed (reads only)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as a lead decision under the part-owner's standing instruction to take the recommended option. The text above is unchanged; one optional field and one reason code are added, and no command, state, event, error code, permission or migration. Plan: `docs/implementation/assigned-times-passed-plan.md`.**

- **The rule.** The request is ASSIGNED or SCHEDULED, its assignment is live, that assignment has no open appointment, and the last of the homeowner's times ended at or before now, by the server's clock. It is worked out when it is read and nothing is stored.
- **Section 8, `ListOpenDispatchExceptions` and `GetDispatchRequest`.** Such a request is listed and read with the reason ASSIGNED_TIMES_PASSED. A reason recorded because the assigned technician may not do the job any more comes before it. The list keeps its limit of 50. When more requests qualify, one that is listed only under this rule gives way to every other, so that it never hides one; within the limit the order stays oldest first.
- **Section 8, `GetServiceRequest`.** The household's read carries the field times_passed (true) while the rule holds, and no such field otherwise.
- **What is not decided here.** New times on the same request (OD-FUL-007-01) and how soon staff must act.

# Amendment 2027-01-01: the times have passed while a request waits for a person (reads only)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as a lead decision under the part-owner's standing instruction to take the recommended option. It extends the amendment above; one optional field is added to a staff read, and no command, state, event, error code, reason code, permission or migration. Plan: `docs/implementation/times-passed-while-waiting-plan.md`.**

- **The rule, extended.** It also holds for a request in MANUAL_DISPATCH when the last of the homeowner's times ended at or before now, by the server's clock. No time on record is not "over".
- **Section 8, `GetServiceRequest`.** The field times_passed is also sent in MANUAL_DISPATCH.
- **Section 8, `ListOpenDispatchExceptions` and `GetDispatchRequest`.** Both carry the same field, for every request under the rule, beside the recorded reason, which does not change in MANUAL_DISPATCH. The place of such a request in the list does not change either: it waits for a person.
- **What does not change.** NO_WINDOWS stays the reason the automation records when it hands a request over. `AssignTechnician` still accepts a request whose times are over.
- **What the fact does not say.** It speaks of the times alone, also when work on the request was started or completed before it came back to a person. Whoever shows the homeowner a way on from it in MANUAL_DISPATCH first reads from Service Execution that no work was started.

# Amendment 2027-01-01: cancelling a request after its visit was ended (G-FUL-002-1; sections 7, 8 and 13)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03). It states the whole rule; where an earlier amendment says otherwise, this one holds. No command, state, event, error code, permission or migration is added. Plan: `docs/implementation/G-FUL-002-1-cancel-after-ended-visit-plan.md`.**

- **Section 7, CancelServiceRequest.** It is refused while a visit is under way (VISIT_UNDER_WAY), and when work was started or completed for any assignment of the request (WORK_STARTED, WORK_COMPLETED): FULFILLMENT_PRECONDITION_NOT_MET with next_step CONTACT_FIXORA. When the state of the work cannot be read or is not known, it is refused with FULFILLMENT_PORT_UNAVAILABLE. Nothing is written. Without a work order, and while none was started, it is free.
- **Where the fact comes from.** Service Execution owns it. The API route reads it and hands it over, as for the staff close (ADR-0011 S4). This domain declares no new port and reads no table of another domain.
- **Section 8, `GetServiceRequest`.** The reasons for cancelling are empty whenever the command would refuse. The work is asked for only for the person who may cancel, and only when nothing else refuses.
- **Section 13, Concurrency.** The work is read again as the last step of the command: a start that was committed meanwhile refuses the cancellation. A start that commits in the instant after that read stands beside the cancellation, and Service Execution tells staff, as for the other endings.
- **What is not decided here.** How a request ends after started work once its visit was ended.
