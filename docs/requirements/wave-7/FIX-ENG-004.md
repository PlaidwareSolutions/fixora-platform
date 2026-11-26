# FIX-ENG-004 - Engagement: canonical events and consumers

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 04 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Two parts: Part A for producers merged today, Part B for Service Execution's events after FIX-SVC-004.
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement, Customer & Identity, Diagnosis & AI, Marketplace Fulfillment, Service Execution (event producers)
**Client applications:** -
**Dependencies:** FIX-ENG-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-ID-006, FIX-DIAG-004, FIX-FUL-004; Part B: FIX-SVC-004
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`), sections 9, 10, 16, 17, 20; Canonical Event Catalog; `contracts/events/README.md` and `registry.json`; Initial Deployment Specification section 16 (`notifications` jobs); ADR-0011, ADR-0017; FIX-SVC-004, FIX-FUL-004 and FIX-ID-006 records (FIX-ID-006 decision C11; FIX-FUL-004 hand-off H-7); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Write Engagement's canonical events through the transactional outbox, turn the business events of the founder's notification catalogue into notifications idempotently, keep the consent and preference projection current, and run the delivery jobs for the in-app channel.

## User / Actor

System: outbox dispatcher, consumers and jobs.

## Preconditions

- FIX-ENG-002 is DONE; for Part B, FIX-SVC-004 (Wave 5) is DONE.
- OD-W7-18 is decided (which events become which notices).

## Primary Flow

1. Register the Engagement events in scope (`NOTIFICATION_CREATED`, `NOTIFICATION_SENT`, `NOTIFICATION_DELIVERED`, `NOTIFICATION_FAILED`, `SUPPRESSION_CREATED`; `REVIEW_REQUESTED` and `REVIEW_SUBMITTED` if reviews are in) with strict payloads (identifiers and closed values only) and attach each to its transition in the transaction of the state change.
2. Part A: consume the events of the notification catalogue whose producers are merged (`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `PRIVACY_EXPORT_READY`, by specification amendment for the last), and the projection and deletion events `CONSENT_WITHDRAWN`, `COMMUNICATION_PREFERENCE_CHANGED` and `USER_DELETION_DUE` (ADR-0017).
3. Part B: consume `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED` and the further Service Execution events the catalogue names (for example `SCOPE_CHANGE_APPROVED`, `SCOPE_CHANGE_REJECTED`, `CUSTOMER_SIGNED_OFF`).
4. `PAYMENT_CAPTURED`, `PAYOUT_FAILED` (Commerce, Wave 6, not yet planned) and `CAMPAIGN_SEND_REQUESTED` (Growth, Wave 9) have no producer: their consumers are not built and the hand-off is recorded (W7-C10).
5. Implement `SendNotification` and `RetryDelivery` for the in-app channel with idempotency, retry, timeout, backoff, terminal failure and the Ops escalation of OD-W7-19; `ProcessProviderDeliveryWebhook` waits for FIX-ENG-006; `RequestReview` only if reviews are in; `ConversationRetention` only if conversations are in.

## Business Rules / Invariants

- Events are appended in the transaction of the state change; none is published from a separate step.
- Consumers are idempotent and create no hidden cross-domain write access; a duplicate event creates one notification.
- A delivery failure never rolls back or changes the business fact that triggered it (invariant 3).
- No time-based reminder runs until OD-W7-10 is decided (FIX-FUL-004 H-7 stays handed on).
- Deletion of a person removes their notification content through the ADR-0017 protocol; nothing is hard-deleted outside it.

## Policy Decisions

None new; jobs read retry and any founder values from versioned configuration.

## Authorization

None: no route. Consumers act as registered system actors.

## API Contracts

None.

## Events Published

`NOTIFICATION_CREATED`, `NOTIFICATION_SENT`, `NOTIFICATION_DELIVERED`, `NOTIFICATION_FAILED`, `SUPPRESSION_CREATED`; `REVIEW_REQUESTED`, `REVIEW_SUBMITTED` if reviews are in (all v1). `MESSAGE_*` and `REFERRAL_*` only if OD-W7-06 and OD-W7-11 bring them in.

## Events Consumed

Part A and Part B as above; the set is the founder's notification catalogue (OD-W7-18) and requires the Engagement specification section 10 amendment (outline section 9).

## Background Jobs

`SendNotification`, `RetryDelivery` (in-app); `RequestReview`, `ConversationRetention` if in scope. Set by the plan.

## Data Changes

Registry entries, outbox and dedupe rows; system-actor registry entries for the consumers; no new domain table unless the plan shows one is needed.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SVC-004 and FIX-FUL-004 records.

## Acceptance Criteria

- [ ] Each event is written in the same transaction as its state change (atomicity test).
- [ ] Duplicate delivery of each consumed event creates one notification.
- [ ] A withdrawn consent or a disabled preference is reflected before the next delivery (tested with a lagging projection).
- [ ] A forced delivery failure leaves the triggering business record unchanged and reaches the OD-W7-19 path.
- [ ] Each consumer without a producer is recorded as handed on with its reason.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- External channels and the provider delivery webhook (FIX-ENG-006).
- Payment and campaign consumers (Wave 6, Wave 9).
- Technician notices unless OD-W7-18 adds them.

## Open Decisions

OD-W7-06, OD-W7-10, OD-W7-11, OD-W7-14, OD-W7-18, OD-W7-19.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`; with two parts, DONE when Part B merges.
