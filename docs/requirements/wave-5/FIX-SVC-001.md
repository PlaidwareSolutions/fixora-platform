# FIX-SVC-001 - Service Execution: schema, aggregate and repository foundation

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 01 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Goes first and alone: it sets the `service` layout.
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution
**Client applications:** -
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`); Marketplace Fulfillment Domain Specification (boundary); Data Architecture Specification; ADR-0010, ADR-0011, ADR-0012; FIX-FUL-001 to FIX-FUL-005 records (the pattern); `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Create the `service` schema, the aggregates and the repositories for the eleven entities of specification section 3, with no routes and nothing exposed, so that the later requirements build on one layout.

## User / Actor

Engineers building the domain; no end user.

## Preconditions

- Every dependency is DONE.
- The Wave 5 sequence is approved and OD-W5-01 is decided.

## Primary Flow

1. Write `docs/implementation/FIX-SVC-001-plan.md` with the decision list of specification section 24.
2. Create one migration for the `service` schema: `WorkOrder`, `TechnicianFinding`, `ScopeVersion`, `ScopeConfirmation`, `ScopeChange`, `WorkTask`, `InstalledPart`, `CompletionEvidence`, `TechnicianCompletion`, `CustomerSignoff`, `ServiceOutcome`. Exact columns, keys and indexes follow the Data Architecture Specification.
3. Organize repositories around transactional aggregates (specification section 4), inside the domain, with an aggregate version column on the concurrency-sensitive aggregates.
4. Add the retention class of each table at its decided or deferred value (OD-W5-11).

## Business Rules / Invariants

- Cross-domain ids (service request, assignment, appointment, technician, property) are references, not foreign keys across schemas (Data Architecture Specification section 10).
- Scope versions, installed parts and outcomes are immutable or append-only history (invariants 2 and 6).
- No price, amount or payment column exists (OD-W5-04).
- No other domain imports these repositories; nothing writes `service` tables from outside the domain.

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

One migration creating the `service` tables above. Set by the plan: column list, indexes, the work-order reference key (A-1, G-11 of the outline).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-FUL-002 records.

## Acceptance Criteria

- [ ] The migration applies and rolls forward on a clean database and on one with Wave 4 data.
- [ ] Repositories exist for each aggregate and are tested against real PostgreSQL.
- [ ] The domain manifest and architecture dependency tests pass; no cross-domain repository import.
- [ ] No client, route or event exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- State machines and invariants (FIX-SVC-003).
- Commands, queries, routes (FIX-SVC-002).
- Events and consumers (FIX-SVC-004).
- Any price or payment field (Wave 6).

## Open Decisions

OD-W5-04, OD-W5-11 (retention class).

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 and Wave 4 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
