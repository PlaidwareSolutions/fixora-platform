# FIX-FUL-001 - Marketplace Fulfillment: schema, aggregate and repository foundation

**Status:** DONE (merged via pull request #300 on 2026-11-10, merge commit `b88023ef`)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 01 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner of the `fulfillment` schema); Customer & Identity, Home Intelligence, Diagnosis & AI and Marketplace Supply by reference only (identifiers, no foreign keys across schemas)  
**Client applications:** none  
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 (all DONE); Wave 3 domain rows FIX-SUP-001 to 005 (DONE) as the supply side to reference  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) (sections 1 to 8, 12, 13, 17 to 19, 22, 24); Data Architecture sections 5 to 10, 15 to 17 and 25; FIX-SUP-001 to FIX-SUP-005 records (the pattern to repeat); ADR-0010, ADR-0011, ADR-0012; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give Marketplace Fulfillment its own schema, aggregates and repositories so that later requirements can add commands, state rules and events without redefining ownership. This repeats the pattern of FIX-ID-001, FIX-RISK-001, FIX-HOME-001, FIX-DIAG-001 and FIX-SUP-001.

## User / Actor

No end-user actor. Callers are the application layer of FIX-FUL-002.

## Preconditions

- FIX-DATA-002, 003, 004, FIX-SEC-003 and FIX-ID-001 are DONE.
- The `fulfillment` schema exists from FIX-DATA-001.
- Wave 3 domain rows are DONE (the Supply side exists to be referenced).

## Primary Flow

1. Read the required sources; write `docs/implementation/FIX-FUL-001-plan.md` with the decision list.
2. Define the aggregates around transactions, not tables (specification section 4) for the nine entities of section 3: `ServiceRequest`, `MatchCandidate`, `JobOffer`, `Assignment`, `Appointment`, `DispatchAttempt`, `TechnicianOperationalLocation`, `ETARecord`, `FulfillmentDecision`. Which entities share an aggregate is the plan's decision.
3. Write one migration in the layout FIX-ID-001 fixed: state as constrained text with the values of specification section 5, a `version` column on each aggregate root, a unique `(aggregate, operation id)` key for retries, explicit business timestamps.
4. Write repository interfaces and the PostgreSQL implementations inside the domain; export nothing but identifiers, DTO types and closed vocabularies through `contracts/public.ts`.
5. Add repository integration tests on a real PostgreSQL, the contract surface test and the README. Leave `manifest.yaml` unchanged unless the specification changes.

## Business Rules / Invariants

- Hard eligibility cannot be expressed in a ranking column: a candidate row stores the eligibility result it was admitted under (invariant 1, 4).
- A database constraint enforces at most one active `Assignment` per exclusive service request (invariant 2).
- `TechnicianOperationalLocation` is ephemeral projection data and holds no identity truth (invariant 5). Whether any location row is ever written is OD-W4-05; the table and its expiry column may exist with nothing writing to it.
- No cross-schema foreign key and no write to another schema (Constitution section 3). References to technicians, homes, diagnostic cases and service regions are opaque identifiers.
- No fee, price, payment or estimate column exists (Commerce is Wave 6; OD-W4-08).
- A column whose meaning no source defines is omitted and recorded as a plan decision.

## Policy Decisions

None in this requirement.

## Authorization

None: repositories take an already-authorised context. Authorization is FIX-FUL-002 and FIX-FUL-005.

## API Contracts

None.

## Events Published

None (FIX-FUL-004).

## Events Consumed

None (FIX-FUL-004).

## Background Jobs

None.

## Data Changes

New tables in `fulfillment` for every entity of specification section 3, plus `aggregate_operations` (idempotency key) and the indexes specification section 12 asks for on state, time and foreign references. Expand-then-contract rules of FIX-DATA-002 apply. Retention classes for location rows are named placeholders with no duration (OD-W4-05).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] One migration passes `pnpm db:validate` and the expand-then-contract check.
- [ ] Every entity of section 3 has a repository; none is reachable from another domain.
- [ ] A repository call outside a transaction is refused.
- [ ] The exclusivity constraint rejects a second active assignment on a real PostgreSQL.
- [ ] The contract surface test lists only identifiers, DTOs and vocabularies.
- [ ] The architecture dependency tests pass.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands, queries and state transitions (FIX-FUL-002, 003).
- Events and consumers (FIX-FUL-004).
- Any location capture, ETA or routing (OD-W4-05, OD-W4-06).
- A policy kind for matching (the plan names it with FIX-FUL-002).

## Open Decisions

OD-W4-05 (location retention class only, as a named placeholder), OD-W4-08 (confirms no price or payment column).

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
