# FIX-OPSW-004 - Customer/property/service timeline

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 16 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Operations (the projection); every producing domain through its events and facades
**Client applications:** Operations
**Dependencies:** FIX-OPS-004 (`TimelineProjection`), FIX-OPS-005, FIX-OPSW-010
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Day-4 target architecture section 29.1; Architecture Constitution section 19 rule 7; Operations Domain Specification invariant 4 and section 16; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Show, inside a case, one chronological timeline across the customer, property, diagnosis, review, technician, appointment, scope, evidence and notification events that concern its subject, without making the timeline a source of truth.

## User / Actor

Staff working a case.

## Preconditions

- Every dependency is DONE.
- Correction (FIX-OPSW-004 plan D-0, 2026-12-02): the dependency is FIX-OPS-004's `TimelineProjection` (Part A2, pull request #622). FIX-OPS-004 stays IN PROGRESS for Part B (payment and claim signals, out of scope here) and the SLA job scheduling.
- OD-W8-06 decided in founder round 23 (2026-11-27) (A): identifiers, status and case facts; address, contact details and photos only on an explicit logged reveal. OD-W8-18 adopted (C, A as written).

## Primary Flow

1. The timeline tab of `/ops/cases/:id` from `GetUnifiedTimeline`: event kind, time, producing domain, identifiers.
2. Detail on request from the owning domain's existing staff read, under OD-W8-06 (reveal is audited).
3. Refetch before any action is enabled (section 11).

## Business Rules / Invariants

- "Unified timeline is a projection and cannot become transactional authority" (invariant 4).
- No personal detail beyond OD-W8-06; no internal note text from another case.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`GetUnifiedTimeline` (FIX-OPS-002 and FIX-OPS-004); existing staff reads for detail.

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

- [ ] The timeline shows only events the server returns and never enables an action by itself.
- [ ] With OD-W8-06 on its placeholder, the timeline shows kinds, times and identifiers only.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Payment and claim spans until their producers exist (Wave 6).
- Messages (OD-W8-10).

## Hand-offs Carried In

- OD-ID-005-02: "a staff support view of households is an Operations-domain concern and arrives with the wave that builds the operations screens, audited" (`docs/implementation/FIX-ID-005-plan.md`).

## Open Decisions

OD-W8-06, OD-W8-18, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
