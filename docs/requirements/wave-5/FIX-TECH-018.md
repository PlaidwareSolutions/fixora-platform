# FIX-TECH-018 - Location/ETA permission behavior

**Status:** IN PROGRESS (Part 1: the no-location, no-ETA behaviour pinned; the rest waits on OD-W4-05 and OD-W4-06)
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 20 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Inherits the open Wave 4 location and ETA decisions (OD-W4-05, OD-W4-06).
**Priority:** P1
**Owner:** platform
**Participating domains:** Marketplace Fulfillment through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-005, FIX-TECH-016
**Required reading:** Technician App Specification (sections 7 (journey 2), 17); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`; Client Experience Standard section 18; `docs/execution/wave-4/founder-decisions-needed.md` (OD-W4-05, OD-W4-06)

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make location and ETA permission purpose-specific and explicit: ask at the moment of use, explain why, handle denial, and send nothing the Wave 4 decisions do not allow.

## User / Actor

Approved technicians with a scheduled appointment.

## Preconditions

- Every dependency is DONE.
- OD-W4-05 and OD-W4-06 are decided, or the no-location, no-ETA behaviour is built.

## Primary Flow

1. When OD-W4-05 allows location, ask for permission when the technician marks en route, say what it is used for, send only while en route and stop on arrival.
2. Handle denial and revocation with a clear state; the explicit en-route and arrival taps keep working.
3. When OD-W4-06 allows a technician-entered arrival estimate, offer it; otherwise show none.

## Business Rules / Invariants

- Location supports operations but never replaces an explicit state transition (Technician App Specification journey 2).
- No background location promise until supported and approved (section 17).
- With location disallowed, the app requests no permission and sends no coordinates (tested).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`UpdateOperationalLocation` only if OD-W4-05 allows; otherwise none.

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

## Parts

Set by `docs/implementation/FIX-TECH-018-plan.md` (section 0.1, lead ruling of 2026-11-29). This requirement **stays IN PROGRESS after the Part 1 merge**; nothing in Part 1 marks it DONE.

- **Part 1 (branch `req/FIX-TECH-018-location-eta-permissions`):** the no-location, no-ETA behaviour pinned (OD-W4-05 and OD-W4-06 option A, fail closed). The app requests no location permission, reads no position, sends no coordinates, offers no arrival estimate and promises no location in its words; the en-route and arrival taps work with the browser's geolocation permission not granted, granted, or revoked. Source scans, unit tests and an unmocked browser spec hold it.
- **The rest (gated on OD-W4-05 and OD-W4-06, founder; to the owner in the next question round):** whatever the founder decides. If location or an arrival estimate is allowed, the behaviour of Primary Flow steps 1 and 3 is built then (plan section 6). If the founder decides there is never location and never an estimate, the requirement is closed as built.

**Where the criteria stand once Part 1 merges.** Met: "With location disallowed, no permission request and no coordinates are sent" and "Denial and revocation leave the en-route and arrival taps working". Open: "Where allowed, location stops on arrival", which cannot be met while OD-W4-05 and OD-W4-06 are open. **The requirement therefore stays IN PROGRESS.**

## Acceptance Criteria

- [ ] With location disallowed, no permission request and no coordinates are sent.
- [ ] Denial and revocation leave the en-route and arrival taps working.
- [ ] Where allowed, location stops on arrival.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Background location (a native-client question).
- A routing provider (OD-W4-06, owner decision).

## Open Decisions

Carried OD-W4-05, OD-W4-06.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
