# FIX-INT-001 - Intelligence Platform: schema, aggregate and repository foundation

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 04 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). May start once FIX-GROW-001 merges; lane B is disjoint from lane A.
**Priority:** P0
**Owner:** intelligence
**Participating domains:** Intelligence Platform
**Client applications:** -
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012
**Required reading:** Intelligence Platform Domain Specification (`docs/04-domains/12-intelligence.md`); Data Architecture Specification; Initial Deployment Specification section 10 (`intelligence` tables); Day-4 target architecture sections 7.11, 19 and 30; Architecture Constitution sections 25, 31 and 33; ADR-0017; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Create the `intelligence` tables, aggregates and repositories for the derived records Wave 9 uses, in PostgreSQL, with no routes, so that analytics stay separable from transactional truth from the first table.

## User / Actor

Engineers; no end user.

## Preconditions

- Every dependency is DONE (all are DONE on `main` today).
- The Wave 9 sequence is approved (OD-W9-01); OD-W9-12 confirms PostgreSQL projections (placeholder: yes, no warehouse or vendor).

## Primary Flow

1. Write `docs/implementation/FIX-INT-001-plan.md` with the decision list of specification section 24.
2. Create one migration in the existing `intelligence` schema (empty today; `domains/intelligence/src/domain/` holds only `.gitkeep`) for `BusinessEventProjection`, `AnalyticsFact`, `MetricDefinition`, `MetricValue` and `ModelEvaluation`; `Experiment` and `ExperimentAssignment` as OD-W9-11 decides; `GeospatialCell`, `DemandForecast`, `SupplyForecast` and `FeatureProjection` only if OD-W9-16 brings them in (placeholder: not created). The plan reconciles the Initial Deployment Specification's list, which omits `analytics_facts` and `feature_projections` (outline A-5).
3. Every derived row keeps its source event reference (invariant 2); metric definitions carry a version (invariant 3); a model evaluation row keeps prediction, human review, technician outcome and final outcome in separate fields (invariant 5).
4. Register retention classes at the deferred value (OD-W9-21) and include person-linked rows in the erasure fan-out (ADR-0017).

## Business Rules / Invariants

- No table holds media, transcripts, free text, contact data or an address; identifiers and closed codes only (section 18, "minimize PII"; OD-W9-14 placeholder).
- Nothing in `intelligence` is read by a transactional decision; no other domain imports these repositories.
- Every projection is rebuildable from its sources (invariant 6).

## Policy Decisions

None.

## Authorization

None: no route.

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

One migration with the next free number at the time. Set by the plan: columns, indexes, the source-reference shape, how a household is referenced without being identifiable in a count (OD-W9-15).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-001 record.

## Acceptance Criteria

- [ ] The migration applies and rolls forward on a clean database and on one with the latest `main` data.
- [ ] Repositories exist for each aggregate and are tested against real PostgreSQL.
- [ ] A schema test proves no media, free-text or contact column exists.
- [ ] Architecture tests pass; no cross-domain repository import.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A warehouse, lake or analytics vendor (OD-W9-12; Constitution section 31 needs an ADR).
- Forecasts and geospatial cells unless OD-W9-16 says so.
- Client analytics ingestion (OD-W7-21 keeps client events on the observability abstraction).

## Hand-offs Carried In

- H-6 (analytics vendor or warehouse, `docs/requirements/wave-7/FIX-HO-020.md`): none chosen; PostgreSQL projections.
- H-7 (analytics projections, `docs/requirements/wave-4/FIX-FUL-004.md`): the tables arrive here.

## Open Decisions

OD-W9-11, OD-W9-12, OD-W9-14, OD-W9-16, OD-W9-21.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
