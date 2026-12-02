# FIX-INT-004 - Intelligence Platform: canonical events and consumers

**Status:** READY
**Wave:** 9 - Growth + Intelligence
**Sequence:** 08 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** intelligence
**Participating domains:** Intelligence Platform; every domain with registered events, as producers; Customer & Identity (the AI training and evaluation consent, read through its consent port)
**Client applications:** -
**Dependencies:** FIX-INT-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-002, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-FUL-004, FIX-SVC-004, FIX-ENG-004, FIX-GROW-004 (campaign facts)
**Required reading:** Intelligence Platform Domain Specification sections 9, 10, 16 to 18 (`docs/04-domains/12-intelligence.md`); Day-4 target architecture sections 19 and 30; Diagnosis & AI Domain Specification section 16 (`ModelEvaluationProjection`); `contracts/events/registry.json` (status and `pii_classification` per event); FD-14 statement 1; ADR-0016, ADR-0017; the FIX-ENG-004 record; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Turn the registered canonical events into rebuildable projections and metric values, and close the AI evaluation loop for consented cases, without any analytics failure touching diagnosis, booking, service or payment.

## User / Actor

The system (consumers and jobs).

## Preconditions

- FIX-INT-002 is DONE; OD-W9-14 is decided (founder round 27, option A: consenting homeowners only, structured fields only, no video or audio).

## Primary Flow

1. Write the explicit list of consumed events the metrics and evaluation need (amendment to section 10, outline G-17), chosen from `registered` events only, each with its `pii_classification` and the minimal fields kept. Commerce events are all `pending` and are not consumed.
2. Implement `ProjectCanonicalEvents` (idempotent per event id, source reference kept), `ComputeMetrics` (per metric definition version) and `RebuildAnalyticsProjection` (rebuild into a shadow, swap when complete, `PROJECTION_REBUILT`).
3. Implement `EvaluateModels` for cases OD-W9-14 allows (founder round 27: only cases whose homeowner granted the AI training and evaluation consent): join, by identifiers only, the AI result (`DIAGNOSTIC_RESULT_READY`), the human review (`HUMAN_REVIEW_COMPLETED`), the technician finding (`TECHNICIAN_FINDING_RECORDED`) and the outcome (`SERVICE_OUTCOME_RECORDED`) into a `ModelEvaluation` with separate stages (invariant 5), and record the model, prompt and rule versions of the AI result (Day-4 section 19). The `DIAGNOSTIC_RESULT_READY` v1 payload carries a `case_version` but no model, prompt or rule version (`contracts/events/diagnosis-ai/diagnostic_result_ready.v1.schema.json`), so the plan chooses between a Diagnosis read through a port and a new event version, and records the choice. The consent is read live through the Customer & Identity consent port (`GetEffectiveConsent`, FIX-ID-002, under ADR-0011's port graph) before a case is evaluated, and `CONSENT_WITHDRAWN` (FIX-ID-004) is consumed so that a withdrawal reaches records already made; the plan chooses which of the two carries which duty and records it. A withdrawn consent excludes the case from later evaluations; the owner chose to keep records made before a withdrawal de-identified, which needs counsel's yes (OD-W9-14, founder round 27); until counsel answers, a withdrawal deletes the person's existing records (fail-closed). Whether consent is judged at capture or at evaluation time was not asked; the placeholder stands: judged at evaluation time.
4. Register and publish the section 9 events in scope (all `pending` today): `MODEL_EVALUATION_RECORDED`, `PROJECTION_REBUILT`; `EXPERIMENT_*` only with OD-W9-11; forecast events not built (OD-W9-16).
5. Consume `USER_DELETION_DUE` to erase person-linked rows (ADR-0017), keeping only de-identified aggregates; consume `CONSENT_WITHDRAWN` for the AI training and evaluation consent as step 3 says.

## Business Rules / Invariants

- Analytics never writes another domain's truth (invariant 1) and never sends a command.
- A consumer failure or lag never blocks a producer (section 17); a stale projection is marked `STALE`.
- No media, transcript or free text enters `intelligence` (OD-W9-14 placeholder).
- Diagnosis & AI's `ModelEvaluationProjection` job is not duplicated: the plan records which side computes what (outline A-3).

## Policy Decisions

None.

## Authorization

Consumers and jobs act as a `system` actor.

## API Contracts

None new.

## Events Published

As step 4, version 1 each.

## Events Consumed

As steps 1, 3 and 5.

## Background Jobs

`ProjectCanonicalEvents`, `ComputeMetrics`, `EvaluateModels`, `RebuildAnalyticsProjection`; `AssignExperiment` only with OD-W9-11; `GenerateForecasts` not built. Each defines idempotency, retry, timeout, backoff, terminal failure and the Ops fallback (OD-W9-24).

## Data Changes

Set by the plan (consumer dedupe records, job run state).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-004 record.

## Acceptance Criteria

- [ ] A rebuild from the same events yields the same projection and metric values (tested).
- [ ] Each consumer is tested for duplicate and out-of-order delivery.
- [ ] An evaluation keeps the four stages separable and is created only for allowed cases (tested, including a withdrawn consent).
- [ ] A failing consumer or job does not affect any producer's transaction (tested).
- [ ] Erasure removes person-linked rows (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Forecasts (OD-W9-16); experiments on real people (OD-W9-11).
- Client analytics events (OD-W7-21).
- A warehouse or export (OD-W9-12).

## Hand-offs Carried In

- H-8 (AI evaluation, Wave 7 W7-C9; `docs/implementation/FIX-DIAG-007-plan.md` P2-2 "`ModelEvaluationProjection` is a later requirement").
- H-17 (AI training and evaluation consent, FD-14 statement 1).
- FIX-INT-002 plan D-14 (upheld at its review): activate the retention class `intelligence-aggregate-operation` with the first consumer that writes a domain operation key: export its expiry operation from the domain, bind it in `apps/worker`, and activate it in `platform/retention/src/registry.ts` with FD-14 statement 8's 30 days, by one reviewed registry change. FIX-INT-002 writes no key.
- FIX-INT-002 plan section 7: every writer of facts or metric values locks the projection `FOR SHARE` (or writes under its version), so nothing lands after a rebuild's delete.

## Open Decisions

OD-W9-11, OD-W9-13, OD-W9-14, OD-W9-16, OD-W9-24.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns (HIGH proposed: consented AI data), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
