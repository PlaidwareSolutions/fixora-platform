# FIX-HO-018 - PWA install/update behavior

**Status:** IN PROGRESS (plan and build on `req/FIX-HO-018-pwa-install-update`: `docs/implementation/FIX-HO-018-plan.md`)
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 08 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). No domain dependency: may start as soon as the wave opens, beside Wave 5 if OD-W7-02 allows.
**Priority:** P1
**Owner:** platform
**Participating domains:** None (client only)
**Client applications:** Homeowner
**Dependencies:** FIX-HO-001
**Required reading:** Homeowner App Specification (sections 1, 11, 17 to 22); Client Experience Standard sections 9 to 11, 14, 32; Architecture Constitution section 17; FIX-HO-001 record; FIX-TECH-015 draft or record (Wave 5, the same behaviour for the technician app); ADR-0013; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make the homeowner app installable and update-safe: manifest, service worker, versioned caches and an update that never interrupts a critical workflow.

## User / Actor

Homeowners and household members.

## Preconditions

- Every dependency is DONE.
- If FIX-TECH-015 (Wave 5) has merged, its pattern is reused; if not, this plan sets the pattern and records it for FIX-TECH-015.

## Primary Flow

1. Add the web app manifest, icons and a service worker with the default cache policy of Client Experience Standard section 10.
2. Expose app name, version, build id, deploy time and the supported API contract range (section 11).
3. Detect a new build, decide whether the current workflow can safely reload, notify when action is needed, version caches, preserve compatible drafts and safely reject incompatible local state.
4. Offer installation at the moment OD-W7-20 decides, never at first launch.

## Business Rules / Invariants

- Never cache payment state, scope approvals, eligibility or policy decisions, privileged responses or signed media URLs (section 10).
- A new service worker never silently interrupts a critical workflow: scope approval (FIX-HO-012), sign-off (FIX-HO-014), media capture and upload (FIX-HO-005), and payment when it exists.
- The service worker requests no push permission; push is not in Wave 7 (OD-W7-03).
- Update failures are telemetry (section 11, item 7).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour, accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. The content security policy and the session transport (ADR-0013) bound what the service worker may intercept. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] The app is installable on the browsers the plan names, and exposes its build identity.
- [ ] A new build during a critical workflow does not reload until the workflow allows it (tested).
- [ ] No never-cache response is ever stored by the service worker (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Offline reads beyond the app shell (FIX-HO-019).
- Push notifications (not in Wave 7, OD-W7-03).

## Open Decisions

OD-W7-20 (lead-adopted, option A). Raised at planning: OD-HO-018-01 (re-offering the install), OD-HO-018-02 (icons and artwork).

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
