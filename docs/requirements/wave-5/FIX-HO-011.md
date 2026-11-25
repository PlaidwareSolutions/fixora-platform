# FIX-HO-011 - Current scope review

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 08 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API
**Client applications:** Homeowner
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-HO-009, FIX-TECH-008
**Required reading:** Homeowner App Specification (sections 1 to 8, 10, 12, 14, 16 to 22); API and Contract Specification section 13; Client Experience Standard; FIX-HO-001 and FIX-HO-009 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the homeowner read the technician-confirmed scope for their visit, clearly apart from the AI preliminary result, and see what the visit stage is.

## User / Actor

The homeowner who owns the service request (OD-W5-05).

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. From the active service page, open `/service/:id/scope`.
2. Show the current confirmed scope and its version, and the history of versions, from the server.
3. Show a plain-words work status derived only from server-confirmed states (OD-W5-10); with no confirmed scope show the honest empty state.

## Business Rules / Invariants

- Technician-confirmed scope is shown distinct from the AI preliminary result (Homeowner App Specification principles).
- The screen shows no price, estimate or payment text (OD-W5-04; OD-W2-06).
- What the screen shows when the request has left `ASSIGNED` or `SCHEDULED` is OD-W5-10; until then the Wave 4 gating stands.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`GetCurrentScope`, `GetScopeHistory`, `GetWorkOrder`.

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

- [ ] The confirmed scope and its version are shown from the server and labelled apart from the AI result.
- [ ] No scope yet shows an honest empty state.
- [ ] Another homeowner's work order is unreachable.

## Hand-off from FIX-SVC-006 (2026-11-25)

Acceptance items added by the FIX-SVC-006 review (`docs/implementation/FIX-SVC-006-plan.md`, section 6). They add to the criteria above; nothing above is changed.

- [ ] Show `price` of the scope version, and in the approval status `base_price`, `proposed_price` and `price_change`, formatted by the client from the M-7 object with the currency's exponent (ADR-0018 M-16); no server string is a formatted amount.
- [ ] Wording around a price is marked not for release until counsel answers (OD-W6-12). Whether household members (not only owners) may see the price is open (OD-SVC-006-03, with FIX-SVC-002 H-7).

**Note 2026-11-25 (FIX-HO-011 plan, contradiction C-1).** The two items above are not built by this requirement: FIX-HO-011 is a Wave 5 row and OD-W5-04 option A, amended by founder round 18 for Wave 6 only, keeps every Wave 5 screen free of amounts ("Wave 5's own rows still carry no amount"); OD-SVC-006-03 is open. The screen reads, shows and sends no money field. The items are held as gap G-HO-011-2 in `docs/execution/wave-5/founder-decisions-needed.md` for the requirement that shows the homeowner a technician-confirmed price.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Approval and rejection (FIX-HO-012).
- Completion and sign-off (FIX-HO-014, Wave 7).
- Payment (FIX-HO-013, Wave 6).

## Open Decisions

OD-W5-04, OD-W5-05, OD-W5-10.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
