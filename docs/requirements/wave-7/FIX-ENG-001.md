# FIX-ENG-001 - Engagement: schema, aggregate and repository foundation

**Status:** DRAFT
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 01 of 14 (PROPOSED; see `docs/execution/wave-7/execution-sequence.md`). Goes first and alone: it sets the `engagement` layout.
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement
**Client applications:** -
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`); Customer & Identity Domain Specification (consent and communication preferences, the boundary); Data Architecture Specification; Day-4 target architecture section 28; ADR-0010, ADR-0011, ADR-0012, ADR-0017; FIX-SVC-001 and FIX-FUL-001 records (the pattern); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **DRAFT: the Wave 7 sequence is a PROPOSAL and the founder has not approved it.** On approval this draft moves to READY for planning, as the Wave 3 to Wave 5 drafts did. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, proposals). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Create the `engagement` tables, the aggregates and the repositories for the entities Wave 7 uses, with no routes and nothing exposed, so that the later requirements build on one layout.

## User / Actor

Engineers building the domain; no end user.

## Preconditions

- Every dependency is DONE.
- The Wave 7 sequence is approved and OD-W7-01 is decided; OD-W7-02 decides whether this may start beside Wave 5.

## Primary Flow

1. Write `docs/implementation/FIX-ENG-001-plan.md` with the decision list of specification section 24.
2. Create one migration in the existing `engagement` schema for `Notification`, `MessageTemplate`, `TemplateVersion`, `DeliveryAttempt`, `PreferenceProjection` and `Suppression`. `Review` is created only if OD-W7-06 is decided for reviews; `Referral`, `Conversation` and `Message` only if OD-W7-06 and OD-W7-11 bring them into Wave 7. Exact columns, keys and indexes follow the Data Architecture Specification.
3. Organize repositories around transactional aggregates (specification section 4), inside the domain, with an aggregate version column on the concurrency-sensitive aggregates.
4. Register the retention class of each table at its decided or deferred value (OD-W7-14).

## Business Rules / Invariants

- Recipients and other domains' records are references by id, not foreign keys across schemas (Data Architecture Specification section 10).
- `PreferenceProjection` is a projection of Customer & Identity's consent and preferences, never the authority (invariant 1).
- Template versions are immutable once used, so historical sends are reproducible (invariant 4).
- Provider-specific ids are adapter metadata columns, never keys (invariant 5).
- No contact address (email, phone) is stored in `engagement` (outline G-5; proposed FIX-ID-008 owns it if chosen).
- No other domain imports these repositories; nothing writes `engagement` tables from outside the domain.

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

One migration creating the `engagement` tables above. Set by the plan: column list, indexes, the recipient reference, how a suppression identifies its subject without holding a contact address (OD-W7-14).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SVC-001 and FIX-FUL-001 records.

## Acceptance Criteria

- [ ] The migration applies and rolls forward on a clean database and on one with Wave 6 data, or Wave 5 data if Wave 6 has not merged.
- [ ] Repositories exist for each aggregate and are tested against real PostgreSQL.
- [ ] The domain manifest and architecture dependency tests pass; no cross-domain repository import.
- [ ] No client, route, event or job exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- State machines and invariants (FIX-ENG-003).
- Commands, queries, routes, the in-app channel (FIX-ENG-002).
- Events, consumers and jobs (FIX-ENG-004).
- External channels and provider adapters (proposed FIX-ENG-006).
- Contact addresses (proposed FIX-ID-008).

## Open Decisions

OD-W7-06 (whether `Review` and `Referral` exist), OD-W7-11 (conversations), OD-W7-14 (retention class).

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
