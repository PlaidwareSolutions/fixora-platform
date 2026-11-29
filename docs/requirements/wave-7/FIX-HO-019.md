# FIX-HO-019 - Offline/read-only resilience

**Status:** READY
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 17 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** None (client only)
**Client applications:** Homeowner
**Dependencies:** FIX-HO-018, FIX-HO-003, FIX-HO-015
**Required reading:** Homeowner App Specification (sections 11, 12, 14, 17); Client Experience Standard sections 10, 12, 14, 26, 31; Architecture Constitution section 17; FIX-HO-003 and FIX-HO-005 records; FIX-HO-018 record; ADR-0013; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Keep the homeowner app useful and honest on a poor connection: the app shell loads, approved safe reads are shown marked as possibly out of date, drafts survive, and nothing critical is ever treated as done while offline.

## User / Actor

Homeowners and household members.

## Preconditions

- Every dependency is DONE.
- OD-W7-20 decides which reads may be kept.

## Primary Flow

1. Serve the app shell offline (network-first with safe fallback, Client Experience Standard section 10).
2. Keep the approved low-risk reads (OD-W7-20; for example the property summary and service history text) stale-while-revalidate, each shown with its last-confirmed time and an offline state.
3. Preserve unsent form work and draft diagnostic answers; recover an interrupted media upload as FIX-HO-005 does.
4. During a critical mutation offline, keep the intent locally where safe and require server confirmation after reconnect; on reconnect refetch authoritative state.

## Business Rules / Invariants

- Never treat offline as committed for booking, scope approval, payment, cancellation, policy or safety decisions or sign-off (Homeowner App Specification section 11).
- Never cache the never-cache list (section 10) or the notification inbox.
- Cached reads clear at sign-out; the device retention window is the founder's (FD-14 F-4).
- Cached data is never presented as current (FIX-HO-003's rule).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. A cached read never outlives the session that fetched it. The client hides what the server refuses; it never grants.

## API Contracts

None new.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan against the Client Experience Standard; network and offline transitions are telemetry (section 29).

## Acceptance Criteria

- [ ] The app shell and the approved reads load offline, marked with their last-confirmed time.
- [ ] No critical mutation commits offline (tested for each).
- [ ] Sign-out clears every cached read (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- An offline mutation queue (homeowner offline support is deliberately limited, section 12).
- Push notifications.

## Open Decisions

OD-W7-20.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
