# FIX-COM-001 - Commerce: schema, aggregate and repository foundation

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 01 of 14 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Goes first and alone: it sets the `commerce` layout and the money representation. Early start approved (round 18) alongside Wave 5 once the money-representation ADR (OD-W6-23) is accepted; Wave 5 keeps priority.
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce
**Client applications:** -
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012; OD-W6-02, OD-W6-23 (the money-representation ADR, accepted first)
**Required reading:** Commerce Domain Specification (`docs/04-domains/07-commerce.md`); Architecture Constitution sections 14, 15 and 33; Day-4 Target Architecture section 24; Initial Deployment Specification sections 10 and 41; Data Architecture Specification; ADR-0010, ADR-0011, ADR-0012; FIX-FUL-001 and FIX-SVC-001 records (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Create the tables, aggregates and repositories of the `commerce` schema for the payment and payout entities of specification section 3, with no routes and nothing exposed, so the later requirements build on one layout and one money representation.

## User / Actor

Engineers building the domain; no end user.

## Preconditions

- Every dependency is DONE and the money-representation ADR is Accepted on `main`.
- The Wave 6 sequence is approved; OD-W6-01, OD-W6-02 (option level) and OD-W6-09 are decided.

## Primary Flow

1. Write `docs/implementation/FIX-COM-001-plan.md` with the decision list of specification section 24.
2. Create one migration in the existing `commerce` schema for `Payment`, `PaymentAuthorization`, `PaymentCapture`, `PlatformFee`, `TechnicianAmount`, `Refund`, `Dispute`, `Payout`, `PayoutAdjustment`, `ReconciliationItem`, `ProviderEvent` and `CustomerPaymentProfileReference`. Exact columns, keys and indexes follow the Data Architecture Specification and the ADR. `Subscription`, `Membership` and `Entitlement` are not created (W6-C7).
3. Organize repositories around transactional aggregates (specification section 4), inside the domain, with an aggregate version column on concurrency-sensitive aggregates (payment, payout).
4. Register a deferred retention class for each table (OD-W6-14).

## Business Rules / Invariants

- Amounts follow the ADR of OD-W6-23 everywhere; no floating-point amount exists.
- Authorizations, captures, refunds, fees, technician amounts, payout adjustments and provider events are immutable or append-only records (Day-4 section 24.1).
- Cross-domain ids (work order, scope version, homeowner, payee organization or technician) are references, not foreign keys across schemas.
- Provider identifiers are integration metadata, never primary identity (Constitution section 14 rule 3).
- No card number, card security code, bank account number or tax identifier column exists; payment methods are provider references only (section 18; OD-W6-11).
- The meaning of `PlatformFee`, `TechnicianAmount` and `Payout` follows OD-W6-02; where it is decided only at option level, columns are neutral about who carries a loss.
- No other domain imports these repositories; nothing writes `commerce` tables from outside the domain.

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

One migration creating the `commerce` tables above; retention registry entries (deferred). Set by the plan: column list, indexes, the payee reference (OD-W6-02), whether the provider-event table keeps any payload (normalised fields only, never raw card data).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-SVC-001 records. The plan records the operation-key table the provider-call ADR (OD-W6-24) will need, or states that FIX-COM-002 adds it.

## Acceptance Criteria

- [ ] The migration applies and rolls forward on a clean database and on one with Wave 5 data.
- [ ] Repositories exist for each aggregate and are tested against real PostgreSQL.
- [ ] The amount columns follow the accepted ADR; a schema test refuses a float or unbounded numeric amount.
- [ ] A schema test refuses any column named for a card number, security code, bank account or tax identifier.
- [ ] The domain manifest and architecture dependency tests pass; no cross-domain repository import.
- [ ] No route, event or client exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- State machines and invariants (FIX-COM-003).
- Commands, queries, routes and provider calls (FIX-COM-002).
- Events, consumers, webhooks and jobs (FIX-COM-004).
- Memberships, subscriptions and entitlements (W6-C7).
- Any tax field (OD-W6-10).

## Open Decisions

OD-W6-02, OD-W6-09, OD-W6-14 (retention classes), OD-W6-23.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
