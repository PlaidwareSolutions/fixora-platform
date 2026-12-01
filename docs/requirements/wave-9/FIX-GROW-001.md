# FIX-GROW-001 - Growth & Demand Orchestration: schema, aggregate and repository foundation

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 01 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Goes first and alone: it sets the `growth` layout.
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration
**Client applications:** -
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012
**Required reading:** Growth & Demand Orchestration Domain Specification (`docs/04-domains/10-growth.md`); Data Architecture Specification; Initial Deployment Specification section 10 (`growth` tables); Day-4 target architecture sections 7.9, 26 and 27; Architecture Constitution sections 24 and 33; ADR-0011, ADR-0012, ADR-0017; the FIX-ENG-001 record (the most recent foundation pattern); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Create the `growth` tables, the aggregates and the repositories for the entities Wave 9 uses, with no routes and nothing exposed, so that the later Growth requirements build on one layout.

## User / Actor

Engineers building the domain; no end user.

## Preconditions

- Every dependency is DONE (all are DONE on `main` today).
- The Wave 9 sequence is approved (OD-W9-01); OD-W9-02 decides whether this may start beside the running waves.

## Primary Flow

1. Write `docs/implementation/FIX-GROW-001-plan.md` with the decision list of specification section 24.
2. Create one migration in the existing `growth` schema (empty today; `domains/growth/src/domain/` holds only `.gitkeep`) for `Campaign`, `CampaignVersion`, `AudienceDefinition`, `Segment`, `CampaignTrigger`, `EligibilityRule`, `SuppressionRule`, `CampaignRun`, `CampaignRecipient`, `Attribution` and `LifecycleState`. `Offer` and `Promotion` are created only as OD-W9-08 decides (placeholder: no amount column, or not created); `ExperimentVariant` only if OD-W9-11 keeps experiments in (outline A-4). Exact columns, keys and indexes follow the Data Architecture Specification; the Initial Deployment Specification's table list differs from the specification's entities (outline A-5) and the plan records which it follows.
3. Organize repositories around transactional aggregates (specification section 4), inside the domain, with an aggregate version column on `Campaign` and `CampaignRun`.
4. Register each table's retention class at the deferred value (OD-W9-21) and include person-linked tables in the erasure fan-out (ADR-0017).

## Business Rules / Invariants

- Recipients, properties and other domains' records are references by id, not foreign keys across schemas.
- A `CampaignVersion` is immutable once a run starts (invariant 4): the schema refuses an update to a version that a run references.
- No contact address, consent record or preference is stored in `growth`: they are Customer & Identity's (FD-14 statement 1; the Engagement precedent of FIX-ENG-001 D-14).
- No amount, price, discount or credit column exists (OD-W9-08 placeholder).
- No other domain imports these repositories; nothing writes `growth` tables from outside the domain.

## Policy Decisions

None built here.

## Authorization

None: no route.

## API Contracts

None. No route and no OpenAPI change.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

One migration creating the `growth` tables above, with the next free migration number at the time (the last on `main` today is `0079`, `0079_identity-claim-permissions.sql`). Set by the plan: column lists, indexes, how a recipient identifies its person without a contact address, how suppression evidence is kept for consent proof (OD-W9-21).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-ENG-001 and FIX-SVC-001 records.

## Acceptance Criteria

- [ ] The migration applies and rolls forward on a clean database and on one with the latest `main` data.
- [ ] Repositories exist for each aggregate and are tested against real PostgreSQL.
- [ ] A version referenced by a run cannot be changed (tested).
- [ ] The domain manifest and architecture dependency tests pass; no cross-domain repository import.
- [ ] No client, route, event or job exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- State machines and invariants (FIX-GROW-003).
- Commands, queries, routes (FIX-GROW-002).
- Events, consumers and jobs (FIX-GROW-004).
- Delivery of anything (Engagement; FIX-ENG-007).
- Referrals (Engagement; FIX-ENG-008, OD-W9-09).

## Hand-offs Carried In

- H-14 (FD-14 consequences row "Marketing messages | Engagement and Growth"): the schema holds references only.

## Open Decisions

OD-W9-08 (offers), OD-W9-11 (experiment variants), OD-W9-21 (retention class).

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
