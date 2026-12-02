# FIX-OPS-004 - Operations: canonical events and consumers

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 04 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Two parts: Part A (producers merged today), Part B (Commerce and claims, Wave 6).
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations; producers Diagnosis & AI, Marketplace Fulfillment, Marketplace Supply, Engagement (Part A), Commerce and Trust & Risk (Part B)
**Client applications:** none directly
**Dependencies:** FIX-OPS-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-DIAG-004, FIX-FUL-004, FIX-SUP-004, FIX-ENG-004; Part B: FIX-COM-004, FIX-RISK-009 (Wave 6)
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 9, 10, 16, 17, 20; Canonical Event Catalog and `contracts/events/registry.json`; Day-4 target architecture sections 29 and 40; the FIX-ENG-004 and FIX-SVC-004 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Publish the nine Operations events through the outbox and consume the failure signals of the other domains, so that an automation failure that needs a person becomes exactly one case in the right queue, and run the four Operations jobs.

## User / Actor

System actors: the consumers and the jobs, each a registered system actor.

## Preconditions

- FIX-OPS-002 is DONE.
- OD-W8-14 decided in founder round 23 (2026-11-27) (A): every failure that today ends in "a person must act" opens a case (the seven events of section 10 as their producers exist, `SAFETY_ESCALATED`, `TECHNICIAN_SUSPENDED` with open work, `CREDENTIAL_EXPIRED`, the needs-person records once their owners publish an event); one case per subject and kind, no count threshold.
- OD-W8-05 decided (B, age only): no SLA target until the FD-15 values are named.
- Part B: FIX-COM-004 and FIX-RISK-009 DONE (Wave 6).

## Primary Flow

1. Register and publish `OPS_CASE_CREATED`, `OPS_CASE_ASSIGNED`, `OPS_CASE_ESCALATED`, `OPS_CASE_RESOLVED`, `OPS_CASE_CLOSED`, `MANUAL_ACTION_PROPOSED`, `MANUAL_ACTION_EXECUTED`, `MANUAL_ACTION_FAILED`, `SLA_AT_RISK` (section 9), each written in the transaction of its state change; payloads hold identifiers and closed codes, never note text or personal detail.
2. Part A consumers: `HUMAN_REVIEW_REQUESTED` (Diagnosis; whether it opens a case or only feeds the AI review tile is OD-W8-15), `MANUAL_DISPATCH_REQUIRED` (Fulfillment), `CREDENTIAL_REJECTED` (Supply), `NOTIFICATION_FAILED` (Engagement), and any further registered signal OD-W8-14 confirms (for example `SAFETY_ESCALATED`, `TECHNICIAN_SUSPENDED`, `CREDENTIAL_EXPIRED`). Each creates or links one case per subject and kind, deduplicated by `consumeOnce` (FIX-EVT-004).
3. Part B consumers: `PAYMENT_CAPTURE_FAILED`, `PAYOUT_FAILED` (Commerce), `CLAIM_OPENED` (Trust & Risk), when their producers merge.
4. Jobs of section 16: `QueueRouting` (assigns a queue, never a person, OD-W8-15); `TimelineProjection` (OD-W8-18); `SLAMonitor` and `StaleCaseReminder` exist and compute nothing while no target is set (OD-W8-05).
5. Each job defines idempotency, retryability, timeout, backoff and terminal failure (section 16); a terminal failure writes `platform.job_failures` and is visible to staff through FIX-PLAT-009.

## Business Rules / Invariants

- Consumers are idempotent; consumption creates no hidden cross-domain write (section 10).
- A consumer reads nothing from another schema; any context it needs comes in the event or through the producer's facade.
- Needs-person audit rows of other domains (for example `work-order.creation-needs-person`, `engagement.notification.needs-person`) are not read by Operations; they become cases only when their owner publishes an event for them (outline section 9).
- No threshold, count or age opens or escalates a case (OD-W8-05, OD-W8-14).

## Policy Decisions

None of its own.

## Authorization

System actors registered in the system-actor registry; no route.

## API Contracts

None.

## Events Published

The nine events above.

## Events Consumed

Part A: `HUMAN_REVIEW_REQUESTED`, `MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `NOTIFICATION_FAILED` and the OD-W8-14 additions. Part B: `PAYMENT_CAPTURE_FAILED`, `PAYOUT_FAILED`, `CLAIM_OPENED`.

## Background Jobs

`SLAMonitor`, `QueueRouting`, `StaleCaseReminder`, `TimelineProjection`.

## Data Changes

Payload schemas and examples under `contracts/events/operations/`; registry entries moved from `pending` to `registered`; the projection table of OD-W8-18 if the plan chooses one (an expand migration).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-004 and FIX-SVC-004 records: duplicate and out-of-order delivery tests; exhaustion into `job_failures`; outbox atomicity.

## Acceptance Criteria

- [x] Each Part A event received twice creates one case (tested against real PostgreSQL and Redis).
- [x] Each published event is written in the same transaction as its state change (outbox atomicity test).
- [x] With no SLA target, `SLAMonitor` publishes nothing (tested).
- [x] Part B consumers exist and are tested once their producers merge; until then the row is not DONE.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Notifications to staff beyond in-app signals (OD-W8-25).
- Any automatic resolution of a case.

## Hand-offs Carried In

- FIX-ENG-004 H-6: "What a flagged notice creates once Operations exists | FIX-ENG-005, Wave 8" (`docs/implementation/FIX-ENG-004-plan.md`).
- FIX-SUP-004 H-4 and H-14: a newly ineligible technician and a persistently failing recalculation reach no person (`docs/implementation/FIX-SUP-004-plan.md`).
- FIX-SUP-005 H-1: an undetermined gate creates no `OpsCase` (`docs/implementation/FIX-SUP-005-plan.md`).
- FIX-DIAG-006 and FIX-DIAG-004: "the `OpsCase` link of specification section 20 arrives with the Operations domain in Wave 8".
- FIX-RISK-004: "a version that fails repeatedly ... An `OpsCase` arrives with Operations (Wave 8)" (`docs/requirements/wave-1/FIX-RISK-004.md`).
- FIX-ID-006: "Failed or overdue requests appear in the job failure list for staff; an Operations case arrives in Wave 8" (`docs/requirements/wave-2/FIX-ID-006.md`).
- FIX-COM-004: "The Operations consumer of `PAYMENT_CAPTURE_FAILED` (Wave 8)" (`docs/requirements/wave-6/FIX-COM-004.md`): Part B.
- FIX-OPS-005 (2026-12-01): Part A2 and Part B extend FIX-OPS-005's battery in their own pull requests: each new Operations route a row of `apps/api/src/operations-matrix.integration.test.ts` (its inventory fails on an unlisted route), each new consumer the duplicate and out-of-order cases of `case-intake.integration.test.ts` (or its own suite), each new audit action a line of `audit-inventory.test.ts` (`docs/implementation/FIX-OPS-005-plan.md`).

## Open Decisions

OD-W8-05, OD-W8-14, OD-W8-15, OD-W8-18, OD-W8-25.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan recorded, independent review at the tier the plan assigns (HIGH expected: staff authority), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Hand-off from FIX-OPS-001 (2026-11-28)

Carried from the FIX-OPS-001 record (`docs/implementation/FIX-OPS-001-plan.md`, section 7; register entry G-OPS-001-1, option A recommended). They add to the criteria above; dependencies and scope are unchanged except as G-OPS-001-1 option A adds, if the lead assigns it here.

- [x] **One case per subject and kind** (OD-W8-14 A). FIX-OPS-001 built only the non-unique lookup index `ops_cases_subject_kind_idx`; this row decides when a repeat signal links to an open case and when a new case may open (after `RESOLVED`, after `CLOSED`), and adds the unique rule by an expand migration with a test. A unique violation aborts the transaction, so the consumer uses an `ON CONFLICT` insert or a locked lookup, never a caught violation.
- [x] **Consumers and `VERSION_CONFLICT`.** A consumer that writes a case child at a version a concurrent command moved reloads the case and retries once inside `consumeOnce`; a second conflict fails the delivery for redelivery.
- [x] **Note text never in an event or audit payload.** Event payloads hold identifiers and closed codes only.
- [x] **No SLA target** (OD-W8-05): `operations.slas` refuses every row, so `SLAMonitor` computes nothing and publishes no `SLA_AT_RISK`.
- [ ] *Not assigned to this row (2026-12-02, FIX-OPS-004 plan section 11):* no record exists of the lead assigning the erasure half here (the item applies only "if the lead assigns it here"); it stays open under G-OPS-001-1 and blocks real customers, not this row. **The Operations account-erasure participant (G-OPS-001-1 option A).** A consumer of `USER_DELETION_DUE` and `ACCOUNT_ERASURE_REQUESTED`, a tombstone like `engagement.erasure_intents`, and an expand migration that relaxes only the DELETE guards it needs under ADR-0017, with an explicit rule for the notes of cases whose subject is the erased person (a note's free text may name a person that no erasure by user id can find). The Operations section of the privacy export waits for counsel's answer to OD-W8-07. Until merged, account erasure is not activated for real users (`docs/runbooks/account-erasure.md`). *Amended 2026-11-29 (founder round 31):* the reporting half is built outside this row (`operations.erasure-held-report`, `docs/implementation/FIX-OPS-001-erasure-report-plan.md`); this item keeps the erasure half only, and its `ACCOUNT_ERASURE_REQUESTED` consumer is a second consumer beside the held report.
