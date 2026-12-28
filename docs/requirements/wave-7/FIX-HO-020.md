# FIX-HO-020 - Accessibility and analytics baseline

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 19 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** None (client only)
**Client applications:** Homeowner
**Dependencies:** FIX-HO-014, FIX-HO-015, FIX-HO-016, FIX-HO-017, FIX-HO-018, FIX-HO-019, FIX-OBS-002
**Required reading:** Homeowner App Specification (sections 15, 16, 18, 20, 21, 22); Client Experience Standard sections 22, 28, 29; FIX-HO-001 record (the four funnel events already named); FIX-TECH-019 draft or record (Wave 5, the technician equivalent); ADR-0012, ADR-0013; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Bring the homeowner screens to the accessibility target and give the homeowner journey its documented funnel events, so drop-offs and failures are visible without exposing personal data.

## User / Actor

Homeowners; engineers.

## Preconditions

- The screens it covers are DONE. If FIX-HO-016 is still waiting on FD-13, this covers the merged screens and the plan records that FIX-HO-016 carries its own checks.

## Primary Flow

1. Audit the homeowner screens on `main` against WCAG 2.2 AA where practical: keyboard, labels, focus, error association, status announcements, touch targets, reduced motion, media alternatives (Homeowner App Specification section 16).
2. Emit the documented funnel events of section 15 that have a screen (for example `diagnosis_started`, `upload_failed/recovered`, `scope_change_viewed/approved/rejected`, `service_signed_off`, `review_submitted` if reviews are in, `pwa_install_prompt_shown/accepted`) through the observability abstraction (FIX-OBS-002), with the fields of Client Experience Standard section 28.
3. Document each event and what it does not carry.

## Business Rules / Invariants

- Only non-personal operational fields are emitted until OD-W7-21 says otherwise: no address, no free text, no customer content.
- Server events, not client analytics, decide booking, approval, sign-off and payment truth (section 15).
- `payment_ui_opened` belongs to FIX-HO-013 (Wave 6, not yet planned; W7-C10).
- No numeric performance target is invented; targets wait for production telemetry (section 18).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

None.

## Events Published

None (client analytics events are not canonical events).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan against the Client Experience Standard. No analytics vendor is added.

## Acceptance Criteria

- [ ] The agreed accessibility checks pass on every covered homeowner screen, with a recorded screen-reader pass. The automatic checks pass on every page of the app (`tests/e2e/src/specs/ho-020-a11y-baseline.spec.ts`, `ho-020-a11y-service-live.spec.ts`, `ho-019-offline.spec.ts`; the payment page's states in `ho-013-payment-states.spec.ts`); the screen-reader pass by a person is left (G-HO-020-1).
- [x] Correlation ids appear in client and server telemetry for the covered journeys. Evidence: `tests/e2e/src/specs/ho-020-a11y-service-live.spec.ts` (the client report's id is found in the API's own request line: booking, scope approval, sign-off, refused reads); `apps/homeowner/src/lib/telemetry/telemetry-scan.test.ts` T-TS-5 and T-TS-7; `field-telemetry.test.ts`.
- [x] No analytics field carries personal data or free text (tested). Evidence: `apps/homeowner/src/lib/telemetry/telemetry-fields.test.ts` T-TF-0 to T-TF-4, `telemetry-scan.test.ts`, and `nothingPersonal` in the live spec.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- An analytics vendor or warehouse (Wave 9).
- Numeric SLOs.
- FIX-HO-013's screen and events.

## Open Decisions

OD-W7-21.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
