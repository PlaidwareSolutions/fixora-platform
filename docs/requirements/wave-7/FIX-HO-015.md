# FIX-HO-015 - Service history

**Status:** READY
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 11 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Home Intelligence through the API
**Client applications:** Homeowner
**Dependencies:** FIX-HOME-008 Part 1 (amendment A-1), FIX-HO-003, FIX-ID-005
**Required reading:** Homeowner App Specification (sections 4, 5, 7 journey 6, 11, 16, 17); Home Intelligence Domain Specification sections 3, 6 (invariant 6), 8, 18 and amendments; FD-14 statements 2 and 6 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`); Client Experience Standard; FIX-HO-003 record; ADR-0011, ADR-0012, ADR-0013; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the homeowner see the past professional work on a property and what it changed in the home record, as the property's history rather than a list of transactions.

## User / Actor

Members of the household with access to the property, as OD-W7-09 decides.

## Preconditions

- Every dependency is DONE (for FIX-HOME-008, Part 1 DONE is enough: amendment A-1); FIX-HOME-008 exists only if correction W7-C5 is approved.

## Primary Flow

1. Open `/history` (or the property's history panel) for a property the actor may access.
2. List the service-history entries from Home Intelligence's projection: date, trade, technician-confirmed findings and outcome, installed parts, with provenance labels.
3. Link each entry to its work order where the actor may still read it; with no entry show the honest empty state.

## Business Rules / Invariants

- The history is a projection; Service Execution remains the authority for work-order truth (Home Intelligence invariant 6). The screen never edits it.
- Technician-confirmed facts are labelled apart from reported, template and AI-inferred facts.
- No price, estimate or payment appears (W7-C10; OD-W2-06).
- What a later owner of the house sees follows FD-14 statement 6 and OD-W7-09; evidence photos are not shown unless OD-W7-09 allows.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. Property access is authorised in the API pipeline (ADR-0011 S5). The client hides what the server refuses; it never grants.

## API Contracts

The authorised history route and its OpenAPI operation, added by this requirement (amendment A-1 below) over Home Intelligence's `ListServiceHistory` query, which FIX-HOME-008 Part 1 added by specification amendment. Set by the plan within A-1.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (no migration; local cache and drafts follow the Client Experience Standard and are non-authoritative). The route of amendment A-1 reads existing projections only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour (FIX-HO-019 may cache this read if OD-W7-20 allows), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative.

## Acceptance Criteria

- [ ] Entries come from the server and carry provenance labels.
- [ ] A property the actor may not access is unreachable, indistinguishable from not-found.
- [ ] No price or payment text appears (source scan).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The projection itself (FIX-HOME-008).
- Warranties and maintenance (FIX-HO-016).
- Documents and manuals (FD-14 F-4).

## Open Decisions

OD-W7-09, OD-W7-20.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Amendments

**2026-11-27, A-1: the history route moves here from FIX-HOME-008.** Was: the history read "added by FIX-HOME-008" and this requirement client only ("Data Changes: None (client only)"). Now: FIX-HOME-008 Part 1 delivers the consumers, the five projections and the `ListServiceHistory` query with no route; this requirement adds the authorised history read route (for example `GET /api/v1/properties/{propertyId}/service-history`) and its OpenAPI operation, regenerated contracts and API client. (1) The route authorises property access in the API pipeline (ADR-0011 S5) and passes the principal's internal user id to `ListServiceHistory`, which returns only entries whose linked service request that user created: OD-W7-09 placeholder C, enforced in the query; the route neither widens nor repeats it. (2) FIX-HOME-008 does not store `trade_code`, nor any finding or part text: the route reads the trade of each entry's request, and any text the placeholder lets the creator see ("findings, parts and outcome as text"), from the owning domain through its port or facade by route composition (ADR-0011 S4), by the ids the entry carries, never from Home's tables (FIX-HOME-008 plan hand-offs H-1 and H-2). (3) A route test must prove that a household member who did not create the request, and a later owner of the house, see no entry (and that a property the caller may not access is indistinguishable from not-found). The review tier of the part that adds the route is HIGH (a new API contract and an authorization path), the screen STANDARD. Lead ruling of 2026-11-27 on the FIX-HOME-008 review, under delegated spec-amendment authority.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
