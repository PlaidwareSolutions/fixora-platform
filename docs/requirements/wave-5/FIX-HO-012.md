# FIX-HO-012 - Scope-change approval/rejection

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 10 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution, Customer & Identity through the API
**Client applications:** Homeowner
**Dependencies:** FIX-HO-011, FIX-TECH-009, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-ID-005, ADR-0014
**Required reading:** Homeowner App Specification (sections 1 to 8, 10, 12, 14, 16 to 22 and journey 5); API and Contract Specification section 13; Client Experience Standard; FIX-HO-001 and FIX-HO-009 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the homeowner review a proposed scope change as a delta and approve or reject it, with the server deciding, so no extra work happens without their current approval.

## User / Actor

The homeowner entitled to approve (OD-W5-05).

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. From the service page, open the pending scope change: show what changes against the current version.
2. Approve or reject; require recent sign-in where ADR-0014 and the server demand it.
3. Show the server-confirmed outcome; on a stale version show a conflict and the current delta, never an overwrite.

## Business Rules / Invariants

- Approval is server-authoritative; no extra work without valid approval; a stale scope version conflicts (invariants 3 and 4).
- Approval and rejection require strong identity and are audited (specification section 18).
- The screen shows no price or payment commitment until OD-W5-04 is decided, and release to real homeowners is gated on counsel-approved wording.
- Pending approvals are never cached by a service worker (Client Experience Standard section 10).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`ApproveScopeChange`, `RejectScopeChange`, `GetCustomerApprovalStatus`, `GetCurrentScope`.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] Approve and reject round-trip and show the server-confirmed outcome.
- [ ] A stale version shows a conflict and writes nothing.
- [ ] A non-entitled actor is refused with the non-participant answer.
- [ ] A weak or expired sign-in is asked to re-authenticate.

## Hand-off from FIX-SVC-006 (2026-11-25)

Acceptance items added by the FIX-SVC-006 review (`docs/implementation/FIX-SVC-006-plan.md`, section 6). They add to the criteria above; nothing above is changed.

- [ ] The approval shows `base_price`, `proposed_price` and `price_change` from `GetCustomerApprovalStatus`, formatted by the client (ADR-0018 M-16); approving the proposed version approves exactly its price (FIX-SVC-006 D-6).
- [ ] Wording of an approval with a price is marked not for release until counsel answers (OD-W6-12).

**Note 2026-11-26 (FIX-HO-012 plan, contradiction C-1).** The two items above are not built by this requirement: FIX-HO-012 is a Wave 5 row and OD-W5-04 option A, amended by founder round 18 for Wave 6 only, keeps every Wave 5 screen free of amounts; and founder round 21 (OD-SVC-006-03, the request's creator only) requires the server to limit the price to the creator before any screen shows one. The screen reads, shows and sends no money field, and its decision wording is marked not for release. The items stay held as gap G-HO-011-2 in `docs/execution/wave-5/founder-decisions-needed.md`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The technician's screen (FIX-TECH-009).
- Notifications (Wave 7; OD-W5-07).
- Payment adjustment (Wave 6).

## Open Decisions

OD-W5-03, OD-W5-04, OD-W5-05, OD-W5-06, OD-W5-07.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
