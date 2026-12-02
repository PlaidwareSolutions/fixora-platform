# FIX-GROW-004 - Growth & Demand Orchestration: canonical events and consumers

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 07 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). The row is Part A (publication and the producers that exist); the send outcomes from Engagement are the named follow-up `FIX-GROW-004 Part B`, delivered after FIX-ENG-007, so that FIX-ENG-007 depends on this row and this row depends on nothing in FIX-ENG-007 (no row cycle).
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration; Diagnosis & AI, Marketplace Supply, Service Execution and Customer & Identity as producers; Engagement as consumer of the send request and producer of the outcome
**Client applications:** -
**Dependencies:** FIX-GROW-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-SVC-004, FIX-ENG-004
**Follow-up `FIX-GROW-004 Part B` dependencies:** FIX-GROW-004 Part A, FIX-ENG-007 (correction W9-C6, approved in founder round 27)
**Required reading:** Growth & Demand Orchestration Domain Specification sections 9, 10, 16 and 17 (`docs/04-domains/10-growth.md`); Canonical Event Catalog and Registry; `contracts/events/registry.json`; Engagement Domain Specification Wave 7 notes (published events); ADR-0017; the FIX-ENG-004 record; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Publish Growth's business facts through the transactional outbox, consume the events that start or stop a campaign for a person, and run the Growth jobs the decisions allow, so that a campaign's send requests reach Engagement exactly once and a person's withdrawal or erasure reaches Growth.

## User / Actor

The system (consumers and jobs); staff indirectly through FIX-GROW-002's commands.

## Preconditions

- FIX-GROW-002 is DONE. For the follow-up Part B: this row (Part A) and FIX-ENG-007 are DONE.

## Primary Flow

1. Part A. Register and publish the section 9 events in scope (all `pending` today in `contracts/events/registry.json`): `CAMPAIGN_CREATED`, `CAMPAIGN_SCHEDULED`, `CAMPAIGN_RUN_STARTED`, `CAMPAIGN_RECIPIENT_ELIGIBLE`, `CAMPAIGN_RECIPIENT_SUPPRESSED`, `CAMPAIGN_SEND_REQUESTED`, `CAMPAIGN_CONVERTED`, `LIFECYCLE_STATE_CHANGED`; `OFFER_CREATED` only with OD-W9-08; `TECHNICIAN_CAPACITY_OPPORTUNITY_CREATED` not while capacity campaigns are not recommended (OD-W9-04). Payloads carry identifiers and closed codes, never message content or contact data.
2. Part A. Consume the section 10 events whose producers exist (`registered` today): `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `WORK_COMPLETED`, each only as the decided campaign type needs (OD-W9-04 (i), the seasonal maintenance reminder, needs none of them as a trigger); and, by amendment A-2, `CONSENT_WITHDRAWN`, `COMMUNICATION_PREFERENCE_CHANGED` (a pending recipient is suppressed) and `USER_DELETION_DUE` (erasure of person-linked rows, ADR-0017).
3. Part A. Implement the section 16 jobs in scope: `EvaluateCampaignAudience`, `ProcessCampaignRecipients`, `LifecycleRecalculation` (OD-W9-26), `AttributionProjection` only to record facts (OD-W9-10 placeholder); `CapacityDemandScan` is not built. Each job defines idempotency, retry, timeout, backoff, terminal failure and the Ops fallback (OD-W9-24).
4. Follow-up Part B (not part of this row's DONE). Move recipients to `SENT` or `FAILED` from Engagement's `NOTIFICATION_SENT` and `NOTIFICATION_FAILED` carrying the recipient reference FIX-ENG-007 adds (amendment A-1); a provider ambiguity stays `SEND_REQUESTED`, never `SENT`.
5. Record the consumers not built, each with its reason pinned by a test: `MAINTENANCE_DUE`, `WARRANTY_EXPIRING` (Home Intelligence, no producer: OD-W7-05, FD-13) and `REVIEW_SUBMITTED` (Engagement, refused until OD-ENG-001-01) (W9-C12).

## Business Rules / Invariants

- Consumers are idempotent (FIX-EVT-004); a duplicate event changes nothing and requests no second send.
- A send request is written in the same transaction as the recipient's move to `SEND_REQUESTED`.
- A campaign failure never writes another domain's state and never blocks service operations (section 17).
- Event consumption creates no hidden cross-domain write (section 10).

## Policy Decisions

The frequency policy is re-evaluated by `ProcessCampaignRecipients` for each recipient immediately before the send request (OD-W9-05).

## Authorization

Consumers and jobs act as a `system` actor; no route is added.

## API Contracts

None.

## Events Published

As step 1, version 1 each, registered with payload schema, examples, PII classification and retention class.

## Events Consumed

As steps 2 and 4.

## Background Jobs

As step 3.

## Data Changes

Set by the plan (consumer dedupe records; job run state through `@fixora/platform-scheduler` as FIX-DATA-007 provides).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-004 record; a job's terminal failure pauses the run and reaches a person (OD-W9-24).

## Acceptance Criteria

- [ ] Each published event is registered and written through the outbox in its state change's transaction (outbox atomicity test).
- [ ] Each consumer is tested for duplicate delivery and out-of-order arrival.
- [ ] A consent withdrawal or erasure suppresses or removes pending recipients (tested).
- [ ] Follow-up Part B (its own acceptance, recorded on its own merge): a provider timeout never moves a recipient to `SENT` (tested).
- [ ] The unbuilt consumers are listed with their reasons and pinned by a test.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Delivery and the unsubscribe link (FIX-ENG-007).
- Maintenance and warranty triggers (no producer).
- Capacity campaigns and forecasts (OD-W9-04, OD-W9-16).

## Hand-offs Carried In

- H-2 (`CAMPAIGN_SEND_REQUESTED`, `docs/implementation/FIX-ENG-004-plan.md` hand-off H-2): published here; consumed by FIX-ENG-007.
- H-4 (warranty and maintenance messages): recorded as having no producer.
- From FIX-GROW-002 (`docs/implementation/FIX-GROW-002-plan.md` section 7):
  - activate the `growth-aggregate-operation` retention class with its expiry operation and worker binding (the FIX-GROW-002 commands are idempotent by state and write no key, plan D-13);
  - the erasure participant covers the staff ids FIX-GROW-002 records (`created_by_user_id` on campaigns, versions, audience definitions and segments; `validated_by_user_id` and `approved_by_user_id` on campaigns) as well as recipients;
  - register the Growth job actor and add its key to Trust & Risk `EVALUATE_SYSTEM_ACTOR_KEYS` (until then the frequency evaluation is refused and every recipient is suppressed, G-GROW-002-3);
  - declare the Trust & Risk definition `growth.promotional-frequency` with no values (OD-W9-05 stays open: no active version, so every recipient stays suppressed);
  - write `CAMPAIGN_SEND_REQUESTED` v1 in the `RequestCampaignSend` transaction with the payload agreed with FIX-ENG-007 (I-1 of the Homeowner lane's FIX-ENG-007 plan draft: `sendRequestFor`'s references plus `campaign_type`, which `sendRequestFor` gains).

## Open Decisions

OD-W9-04, OD-W9-05, OD-W9-08, OD-W9-10, OD-W9-24, OD-W9-26.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`, with Part A; the follow-up Part B is tracked as a named follow-up that FIX-VS-011 depends on, and its merge is recorded against this row's register entry.
