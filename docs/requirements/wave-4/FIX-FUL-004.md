# FIX-FUL-004 - Marketplace Fulfillment: canonical events and consumers

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 04 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner of the `fulfillment` schema); Diagnosis & AI, Marketplace Supply, Trust & Risk as event producers  
**Client applications:** none  
**Dependencies:** FIX-FUL-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-DIAG-004, FIX-SUP-004, FIX-RISK-004  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) (sections 1 to 8, 12, 13, 17 to 19, 22, 24); Data Architecture sections 5 to 10, 15 to 17 and 25; FIX-SUP-001 to FIX-SUP-005 records (the pattern to repeat); ADR-0010, ADR-0011, ADR-0012; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`; Event Architecture; FIX-SUP-004 record

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Register and publish the fourteen canonical events of specification section 9 through the transactional outbox, and consume the events of section 10 idempotently.

## User / Actor

No end-user actor.

## Preconditions

- FIX-FUL-002 is DONE.
- FIX-EVT-001 to 004 and FIX-EVT-003B are DONE.

## Primary Flow

1. Write `docs/implementation/FIX-FUL-004-plan.md`.
2. Register `SERVICE_REQUESTED`, `MATCHING_STARTED`, `MATCH_CANDIDATES_GENERATED`, `JOB_OFFERED`, `JOB_ACCEPTED`, `JOB_DECLINED`, `JOB_OFFER_EXPIRED`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `APPOINTMENT_RESCHEDULED`, `APPOINTMENT_CANCELLED`, `TECHNICIAN_EN_ROUTE`, `TECHNICIAN_ARRIVED` and `MANUAL_DISPATCH_REQUIRED` at version 1 with payloads that carry identifiers and closed vocabularies only (no address text, no location coordinates).
3. Write each event in the same transaction as its state change.
4. Consume `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `TECHNICIAN_SUSPENDED`, `ELIGIBILITY_BLOCK_CREATED` and `SERVICE_REQUEST_CANCELLED` with the dedupe foundation. A consumer withdraws or expires open offers and re-evaluates open requests; it writes only `fulfillment` rows.
5. Add the jobs of specification section 16 that react to time (`ExpireJobOffers`, `DispatchRetry`, `UnfulfilledRequestEscalation`, `MatchServiceRequest`); `RecalculateETA` and `AppointmentReminderProjection` are built only to the extent OD-W4-05, OD-W4-06 and OD-W4-07 allow.

## Business Rules / Invariants

- Consumers are idempotent and hide no cross-domain write (specification section 10).
- A stale availability or suspension event can only remove candidacy, never add it: re-adding goes through a fresh Supply query.
- `SERVICE_REQUEST_CANCELLED` has no producer in any specification (ambiguity A-1). The plan records whether Fulfillment publishes it itself or consumes it from Diagnosis or Home Intelligence; until then the consumer is registered and unreachable.
- `TECHNICIAN_ASSIGNED` is the handoff fact for Service Execution (Wave 5); nothing consumes it until FIX-SVC-004.

## Policy Decisions

None decided here.

## Authorization

Not applicable to events; jobs run as the system actor with the permissions the plan lists.

## API Contracts

None.

## Events Published

The fourteen events above, at version 1.

## Events Consumed

`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `TECHNICIAN_SUSPENDED`, `ELIGIBILITY_BLOCK_CREATED`, `SERVICE_REQUEST_CANCELLED`. `ELIGIBILITY_BLOCK_CLEARED` is not listed by the Fulfillment specification; the plan decides whether to add it by amendment.

## Background Jobs

`MatchServiceRequest`, `ExpireJobOffers`, `DispatchRetry`, `UnfulfilledRequestEscalation`; `RecalculateETA` and `AppointmentReminderProjection` conditionally. Idempotency, retry, timeout, backoff, terminal failure and Ops escalation set by the plan per specification section 16.

## Data Changes

Event registry entries and consumer dedupe rows; no new domain tables unless the plan finds one needed.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] All fourteen events are registered and validate against the envelope.
- [ ] Outbox atomicity test: a rolled-back command writes no event.
- [ ] Duplicate delivery of each consumed event changes nothing the second time.
- [ ] A suspension event withdraws open offers to that technician.
- [ ] An offer left unanswered expires on schedule, and the request is re-offered or escalated per policy.
- [ ] A terminal job failure creates a dispatch exception visible to `ListOpenDispatchExceptions`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Notifications for any event (Wave 7).
- A consumer in Service Execution (Wave 5).
- Analytics projections (Wave 9).

## Open Decisions

OD-W4-02 (expiry and retry values), OD-W4-05, OD-W4-07, OD-W4-10; ambiguities A-1 and A-2.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
