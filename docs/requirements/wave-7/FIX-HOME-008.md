# FIX-HOME-008 - Home Intelligence: completed-work learning consumers, service history and installed-part projections

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 09 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Added by correction W7-C5 in founder round 19.
**Priority:** P0
**Owner:** home-intelligence
**Participating domains:** Home Intelligence; Service Execution as event producer
**Client applications:** -
**Dependencies:** FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005, FIX-EVT-004, FIX-SVC-004
**Required reading:** Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`), sections 3, 5, 6, 10, 16 to 18 and every amendment (the FIX-HOME-003 fact lifecycle above all); Service Execution Domain Specification sections 3, 6 (invariant 6), 9; Architecture Constitution section 8; FD-14 statements 2 and 6; FIX-HOME-001 plan (deferred entities, OI-1), FIX-HOME-004 plan (H-3) and FIX-SVC-004 record; ADR-0011, ADR-0017; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make a completed professional job change the home record: technician-confirmed equipment facts, installed parts, the outcome and a service-history entry, each with its source, written asynchronously so a failure never undoes the job.

## User / Actor

System: Home Intelligence consumers acting on Service Execution's events.

## Preconditions

- Every dependency is DONE (FIX-SVC-004 is Wave 5).
- OD-W7-08 (decided in round 19: record, compute no scores) and OD-W7-22 (lead-adopted option A) apply.

## Primary Flow

1. Create `ServiceHistory` and `InstalledPartProjection` in `home` (one migration), with their retention class at the deferred value.
2. Consume `TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED`, `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED` idempotently, tolerating duplicate and out-of-order delivery; read any detail the payloads do not carry through Service Execution's public query (ADR-0011), never its tables.
3. Record technician-confirmed facts with the technician as actor, source `TECHNICIAN_CONFIRMED` and the work order as source reference (OD-W7-22 option A), superseding reported, template and inferred facts and never erasing them; keep a replaced unit as a superseded fact with its successor.
4. Add the authorised history read for the homeowner screen (FIX-HO-015) by specification amendment.
5. Register the consumers' system actors and publish `PROPERTY_FACT_CONFIRMED` and the other Home events the plan names.

## Business Rules / Invariants

- Every material fact records provenance, observed time and status (invariant 1); AI-inferred facts never silently become confirmed (invariant 2); confirmed facts supersede but do not erase (invariant 3).
- Service history is a projection; Service Execution remains the authority (invariant 6).
- "Digital Twin enrichment may continue asynchronously; failure must not roll back a completed repair" (section 17); a failure reaches a person.
- Nothing is computed: no score, comparison, variance or maintenance recalculation (OD-W7-08; W7-C9).
- No price, amount or payment is projected (W7-C10).

## Policy Decisions

None.

## Authorization

Consumers act as registered system actors; the history read is authorised by property access in the API pipeline (ADR-0011 S5).

## API Contracts

The history read (set by the plan).

## Events Published

`PROPERTY_FACT_CONFIRMED`, `PROPERTY_FACT_SUPERSEDED`, `EQUIPMENT_IDENTIFIED` as the plan decides (v1, strict payloads).

## Events Consumed

`TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED`, `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED`.

## Background Jobs

`ServiceHistoryProjection` (specification section 16); `PropertyFactReconciliation` only if the plan needs it.

## Data Changes

One migration for `ServiceHistory` and `InstalledPartProjection`; system-actor registry entries.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-HOME-004, FIX-HOME-005 and FIX-SVC-004 records. The fallback is OD-W7-19's audited path.

## Acceptance Criteria

- [ ] Duplicate and out-of-order delivery of each consumed event produce one correct result.
- [ ] Every fact written carries source, actor, observed time and status; prior facts remain.
- [ ] A forced projection failure leaves the work order untouched and reaches a person.
- [ ] No cross-domain table access (architecture suite).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Warranties and maintenance (FIX-HOME-009).
- AI-versus-outcome evaluation and technician quality (W7-C9).
- The homeowner screen (FIX-HO-015).

## Open Decisions

OD-W7-09 (who sees the history), OD-W7-14 (retention class).

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Amendments

**2026-11-27, A-1: two parts; the history route moves to FIX-HO-015.** Lead ruling on the independent review of PR #454, under delegated spec-amendment authority. **Part 1** (PR #454): the five consumers, the five `home` projections and the `ListServiceHistory` query with no route; the query returns only the entries whose linked request the requesting user created (OD-W7-09 placeholder C, enforced in the query). **Part 2**: technician-confirmed equipment facts (primary flow step 3) and `PROPERTY_FACT_CONFIRMED` (step 5's events), which wait on G-HOME-008-1; until then no equipment fact is written and OD-W7-08 option A's equipment-fact half is not delivered. Primary flow step 4 (the authorised history read route and its OpenAPI operation) moves to FIX-HO-015 (its amendment A-1). Person references in the projections on an account erasure, and the technician's export, are G-HOME-008-2. Plan: `docs/implementation/FIX-HOME-008-plan.md` sections 8 and 9. **Status by part:** merging Part 1 to `main` records "Part 1 DONE; Part 2 BLOCKED on G-HOME-008-1" at reconciliation; the requirement as a whole is DONE only when Part 2 merges. A dependent that needs only Part 1 says so in its own dependency line (FIX-HO-015, its amendment A-1); FIX-VS-008 proves the whole chain and depends on both parts. Part 2 is carried by the new Wave 7 equipment-facts row (proposed as FIX-SVC-008 (first drafted as FIX-SVC-007, renamed because Wave 8 published that id); G-HOME-008-1, decided by the owner on 2026-11-27, `docs/01-business/founder-decisions/founder-round-22.md`) once the owner approves that row.

**2026-11-28, A-1 status: Part 2 delivered by FIX-SVC-008 Part A** (branch `req/FIX-SVC-008-equipment-facts`, not yet merged; `docs/implementation/FIX-SVC-008-plan.md`): the technician-confirmed equipment facts (primary flow step 3) through the consumer `home-intelligence.part-installed-equipment-facts` of `PART_INSTALLED` version 2, and `PROPERTY_FACT_CONFIRMED` (step 5). The status by part is set at reconciliation after that branch merges.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
