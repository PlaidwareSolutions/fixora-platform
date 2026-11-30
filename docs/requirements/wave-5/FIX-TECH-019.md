# FIX-TECH-019 - Accessibility and field observability

**Status:** IN PROGRESS (Part 1: the accessibility baseline of the Wave 5 screens and the field telemetry, merged from `req/FIX-TECH-019-a11y-observability`; Part 2, critical workflow abandonment (G-TECH-019-2), built on `feat/tech-019-part2`: plan `docs/implementation/FIX-TECH-019-part2-plan.md`)
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 21 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** None (client only)
**Client applications:** Technician
**Dependencies:** FIX-TECH-007, FIX-TECH-008, FIX-TECH-009, FIX-TECH-010, FIX-TECH-011, FIX-TECH-012, FIX-TECH-014, FIX-TECH-015, FIX-TECH-016, FIX-TECH-017, FIX-TECH-018, FIX-OBS-002
**Required reading:** Technician App Specification (sections 15, 16, 18, 20, 21); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`; Client Experience Standard sections 22, 28, 29

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Bring the Wave 5 technician screens to the accessibility target and give the field workflow its telemetry, so failures in poor connectivity are visible without exposing customer data.

## User / Actor

Approved technicians; engineers.

## Preconditions

- The screens it covers are DONE.

## Primary Flow

1. Audit the Wave 5 screens against WCAG 2.2 AA where practical: keyboard, labels, focus, error association, status announcements, touch targets, reduced motion, media alternatives.
2. Emit the documented analytics events and observability fields (build, route, runtime and API errors, correlation ids, network state, media and permission failures, workflow abandonment, feature-flag exposure).
3. Document the analytics events and what each does not carry.

## Business Rules / Invariants

- Only non-personal operational fields are emitted until OD-W5-16 says otherwise: no location, no customer content, no free text.
- Server events, not client analytics, decide assignment, completion and payout truth.
- No numeric performance target is invented; targets wait for production telemetry.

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

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] The agreed accessibility checks pass on every Wave 5 technician screen.
- [ ] Correlation ids appear in client and server telemetry for the field workflow.
- [ ] No telemetry field carries customer content or location (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Numeric SLOs.
- Analytics retention beyond OD-W5-16.

## Open Decisions

OD-W5-16.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
