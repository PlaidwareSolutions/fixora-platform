# FIX-SVC-004 - Service Execution: canonical events and consumers

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 04 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution, Marketplace Fulfillment, Home Intelligence
**Client applications:** -
**Dependencies:** FIX-SVC-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-FUL-004
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`); Marketplace Fulfillment Domain Specification (boundary); Data Architecture Specification; ADR-0010, ADR-0011, ADR-0012; FIX-FUL-001 to FIX-FUL-005 records (the pattern); `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Write the fifteen canonical events of specification section 9 through the transactional outbox, consume the events of section 10 idempotently, and run the background jobs of section 16.

## User / Actor

System: outbox dispatcher, consumers and jobs.

## Preconditions

- FIX-SVC-002 is DONE.
- The event registry already holds the fifteen event names; versions and payloads are set by the plan.

## Primary Flow

1. Attach an outbox row to each transition record of FIX-SVC-003 in the transaction of the state change.
2. Consume `TECHNICIAN_ASSIGNED` (creates the work order, per the plan's answer to A-1) and `TECHNICIAN_ARRIVED`; consume `PAYMENT_AUTHORIZED` and `CLAIM_OPENED` only as far as a producer exists, otherwise the consumer waits (outline G-6).
3. Close the assignment-end hand-off: the plan decides which Fulfillment operation ends an assignment on `WORK_COMPLETED` and who calls it (G-9; OD-W5-11).
4. Implement `CompletionEvidenceValidation`, `StaleScopeChangeReminder`, `CustomerSignoffReminder` and `HomeIntelligenceProjection` with idempotency, retry, timeout, backoff, terminal failure and Ops escalation; the plan decides which exist in Wave 5 (G-7; OD-W5-06, OD-W5-09).

## Business Rules / Invariants

- Events are appended in the transaction of the state change; none is published from a separate step.
- Consumers are idempotent and create no hidden cross-domain write access.
- No event is invented for a transition the specification names none for (A-2).
- Installed parts and outcome feed Home Intelligence asynchronously (invariant 6); the Digital Twin learning slice is Wave 7.

## Policy Decisions

None new; jobs read policy values from the versioned configuration.

## Authorization

None: no route. Consumers act as the system actor.

## API Contracts

None.

## Events Published

`WORK_ORDER_CREATED`, `WORK_ORDER_ACCEPTED`, `TECHNICIAN_FINDING_RECORDED`, `SCOPE_CONFIRMED`, `SCOPE_CHANGE_REQUESTED`, `SCOPE_CHANGE_APPROVED`, `SCOPE_CHANGE_REJECTED`, `WORK_STARTED`, `WORK_TASK_COMPLETED`, `PART_INSTALLED`, `COMPLETION_EVIDENCE_ATTACHED`, `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, `SERVICE_OUTCOME_RECORDED`, `WORK_ORDER_CLOSED` (all v1).

## Events Consumed

`TECHNICIAN_ASSIGNED`, `TECHNICIAN_ARRIVED`, `PAYMENT_AUTHORIZED`, `CLAIM_OPENED` (the last two have no producer before Wave 6).

## Background Jobs

`CompletionEvidenceValidation`, `StaleScopeChangeReminder`, `CustomerSignoffReminder`, `HomeIntelligenceProjection`. Set by the plan.

## Data Changes

Outbox and dedupe rows only; no new domain tables unless the plan shows one is needed.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-FUL-002 records.

## Acceptance Criteria

- [ ] Each event is written in the same transaction as its state change (atomicity test).
- [ ] Duplicate delivery of each consumed event changes nothing.
- [ ] Each job has a documented idempotency, retry and terminal-failure behaviour and an Ops escalation.
- [ ] The assignment-end hand-off is closed or explicitly handed on with its reason.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Notifications (Wave 7).
- Home Intelligence consumption and the Digital Twin learning slice (FIX-VS-008, Wave 7).
- Commerce consumers of `SCOPE_CHANGE_APPROVED` and `WORK_COMPLETED` (Wave 6).

## Open Decisions

OD-W5-06, OD-W5-09, OD-W5-11.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 and Wave 4 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
