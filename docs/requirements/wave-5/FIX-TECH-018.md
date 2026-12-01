# FIX-TECH-018 - Location/ETA permission behavior

**Status:** DONE
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 20 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Inherits the Wave 4 location and ETA decisions (OD-W4-05, OD-W4-06), decided option A for the alpha in founder round 31 (2026-11-29) and to be decided again before the invited beta.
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

- **Part 1 (branch `req/FIX-TECH-018-location-eta-permissions`):** the no-location, no-ETA behaviour pinned (OD-W4-05 and OD-W4-06 option A, fail closed when built; decided option A for the alpha by founder round 31). The app requests no location permission, reads no position, sends no coordinates, offers no arrival estimate and promises no location in its words; the en-route and arrival taps work with the browser's geolocation permission not granted, granted, or revoked. Source scans, unit tests and an unmocked browser spec hold it.
- **The rest (Primary Flow steps 1 and 3): not built for the alpha.** OD-W4-05 and OD-W4-06 are decided, option A for both, for the alpha (founder round 31, 2026-11-29), so there is no location to ask for and no arrival estimate to offer. **Ask again:** "To be decided again before the invited beta." If that later answer allows location or an arrival estimate, steps 1 and 3 are built then (plan section 6).

**Decisions of 2026-11-29 (recorded 2026-11-30).** OD-W4-05 and OD-W4-06, founder round 31 (2026-11-29), owner decision: "option A for both, for the alpha. No location is captured and no ETA is shown; en route and arrival are taps. To be decided again before the invited beta." (`docs/01-business/founder-decisions/founder-round-31.md`). Part 1's fail-closed behaviour is now the decided behaviour for the alpha.

**Where the criteria stand once Part 1 merges** (restated 2026-11-30 after founder round 31; each criterion has exactly one status; this is not a statement that the requirement is complete, and its status is decided by the lead at reconciliation):

- **"With location disallowed, no permission request and no coordinates are sent":** built (evidence: unit and scans `apps/technician/src/lib/location-eta.test.ts`; unmocked `tests/e2e/src/specs/tech-018-location-eta.spec.ts`; plan sections 3 and 8.2 B1 to B3).
- **"Denial and revocation leave the en-route and arrival taps working":** built (evidence: unmocked `tech-018-location-eta.spec.ts`, its "not granted", "granted" and "granted, then revoked" journeys; plan section 3).
- **"Where allowed, location stops on arrival":** not applicable under OD-W4-05 option A (founder round 31) for the alpha: location is never allowed, so nothing is sent and nothing has to stop; revisit when OD-W4-05 is decided again before the invited beta.

The third criterion is a deferral for the alpha with a named revisit point, not a met criterion. **The requirement stays IN PROGRESS.**

**Closed 2026-12-01 (reconciliation after train 3; founder round 32, `docs/01-business/founder-decisions/founder-round-32.md`):** DONE with the deferrals named above: no location is captured and no ETA is shown (OD-W4-05 and OD-W4-06, decided again before the invited beta). The lines above that say the requirement stays IN PROGRESS describe it before that decision.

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

Carried OD-W4-05, OD-W4-06: decided option A for both, for the alpha (founder round 31, 2026-11-29); to be decided again before the invited beta. Their register is `docs/execution/wave-4/founder-decisions-needed.md`.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
