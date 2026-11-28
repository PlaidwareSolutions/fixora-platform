# FIX-OPSW-003 - Unified operational search

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 17 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Operations (`SearchOperationalEntities`); Customer & Identity (staff user lookup, FIX-ID-009); each domain's lookup through its facade
**Client applications:** Operations
**Dependencies:** FIX-OPS-002, FIX-OPS-005, FIX-ID-009 (approved, W8-C5)
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Initial Deployment Specification section 53 (Search Strategy); Architecture Constitution section 25; Operations App Specification section 17; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Let staff find a customer, property, job, case or payment by an allowed key, with results limited to what their role may see.

## User / Actor

Staff with the search permission.

## Preconditions

- Every dependency is DONE.
- OD-W8-06 decided in founder round 23 (2026-11-27) (A): search by identifier, and by exact address or email for staff holding a named permission; OD-W8-19 adopted (A, PostgreSQL behind `SearchService`).

## Primary Flow

1. `/ops/search`: one input; the server decides which keys are accepted (OD-W8-06).
2. Results list entity kind, identifier and status; opening one goes to its case or workbench.
3. Every search is audited server-side where OD-W8-06 says so; the client logs no search text (section 15: identifiers and categories only).

## Business Rules / Invariants

- "Search results must honor authorization" (section 17).
- "Search is derived and eventually consistent" and never authoritative (Constitution section 25).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`SearchOperationalEntities` (FIX-OPS-002, built behind a `SearchService` port per OD-W8-19).

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; drafts and caches follow amendment A-43 and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-required for authoritative work: no offline mutation queue; on disconnect authoritative actions are switched off and the workspace refetches before re-enabling them (specification section 11; amendment A-43).
- Every action states what it will change and asks for confirmation (section 3); every refusal has its own text; a version conflict refetches.
- Idempotency keys per submission and correlation ids per user action, as the FIX-OPSW-005 screens do; set by the plan.
- Accessibility, analytics events (section 15, identifiers and categories only) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [ ] A search by a key OD-W8-06 does not allow is refused by the server and the screen says so.
- [ ] No search text reaches a URL, a log, analytics or browser storage.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A dedicated search engine (an ADR; OD-W8-19 option B).
- Fuzzy or full-text search.

## Hand-offs Carried In

- Customer & Identity holds no email or phone today (migration `0006`, `identity.user_profiles`); contact addresses arrive with FIX-ID-008 (Wave 7) for delivery only.

## Open Decisions

OD-W8-06, OD-W8-19, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
