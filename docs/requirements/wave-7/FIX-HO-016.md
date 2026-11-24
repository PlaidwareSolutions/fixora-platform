# FIX-HO-016 - Maintenance and warranty center

**Status:** DRAFT
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 11 of 14 (PROPOSED; see `docs/execution/wave-7/execution-sequence.md`). Gated by FD-13; blocks no other row.
**Priority:** P1
**Owner:** platform
**Participating domains:** Home Intelligence through the API
**Client applications:** Homeowner
**Dependencies:** FIX-HOME-009 (proposed, correction W7-C6), FIX-HO-003
**Required reading:** Homeowner App Specification (sections 4, 5, 13, 16, 17); Home Intelligence Domain Specification sections 3, 5 (warranty machine), 7, 8, 16; master business plan sections 8.12 and 11.2 and the Founder Decision Register entry FD-13; FIX-HO-003 record (AC-10, the no-warranty-wording scan); safety-wording interim record (`docs/01-business/founder-decisions/safety-wording-interim-2026-11.md`) and founder round 16 (the interim pattern); ADR-0012, ADR-0013; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **DRAFT: the Wave 7 sequence is a PROPOSAL and the founder has not approved it.** On approval this draft moves to READY for planning, as the Wave 3 to Wave 5 drafts did. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, proposals). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the homeowner keep maintenance and warranty records for their home in one place, as records with their source, never as advice that a repair is or is not covered.

## User / Actor

Members of the household with access to the property.

## Preconditions

- Every dependency is DONE; FIX-HOME-009 exists only if correction W7-C6 is approved.
- FD-13 is answered (OD-W7-04) and OD-W7-05 decided, or the screen ships the parts the placeholders allow.

## Primary Flow

1. Open `/maintenance` for a property: recorded maintenance (from completed work and the homeowner's own entries) with source labels; an honest empty state otherwise.
2. On the equipment view, show warranty records as OD-W7-04 allows (for example provider and dates as entered, labelled "you entered this"), and let the homeowner add or correct their own entry through a server command.
3. Show any reminder or due state only if OD-W7-05 and OD-W7-10 allow one.

## Business Rules / Invariants

- Advisory only; never a definitive coverage determination (business plan section 8.12). No text says or implies a repair is covered, not covered or claimable.
- No insurance content of any kind unless FD-13 allows it.
- Every record shows its source and provenance; homeowner-entered facts read as reported, not confirmed.
- Wording is placeholder or "INTERIM — pending counsel review" until counsel's wording (OD-W7-13); the release composition refuses interim wording.
- The FIX-HO-003 no-warranty-wording scan is replaced by a scan against the approved wording list, never removed.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. Property access is authorised in the API pipeline (ADR-0011 S5). The client hides what the server refuses; it never grants.

## API Contracts

`GetWarrantyStatus`, `GetMaintenanceDue` (or the record reads FIX-HOME-009 adds), `RecordWarranty`, `RecordMaintenanceCompletion`, as OD-W7-04 and OD-W7-05 allow.

## Events Published

None (the server publishes `WARRANTY_RECORDED`, `MAINTENANCE_COMPLETED`).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] No coverage, claim or insurance statement appears anywhere (wording scan against the approved list).
- [ ] Every record shows its source; homeowner entries read as reported.
- [ ] With FD-13 unanswered, no warranty section is shown.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Warranty and maintenance messages (Growth, Wave 9, unless OD-W7-18 adds a transactional one).
- Documents, manuals and document extraction (FD-14 F-4; Ecosystem, Wave 10).
- Fixora-proposed maintenance schedules unless OD-W7-05 option C.

## Open Decisions

OD-W7-04 (FD-13), OD-W7-05, OD-W7-10, OD-W7-13.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation) and the wording release gate recorded. DONE only by the reconciliation after merge.
