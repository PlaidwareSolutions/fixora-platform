# FIX-TECH-012 - Complete work

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 13 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); API and Contract Specification section 14; Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let the technician complete the work through a checklist, with the server validating that the configured evidence conditions are met.

## User / Actor

Approved, active technicians assigned to a visit.

## Preconditions

- Every dependency is DONE.
- OD-W5-08 is decided, or the screen shows the fail-closed refusal.

## Primary Flow

1. Open `/jobs/:id/complete`; show the checklist and what is still missing, from the server.
2. Submit completion; show the server-confirmed result or the refusal with its reason.
3. After completion show what the server says happens next (waiting for the homeowner; no price or payment text).

## Business Rules / Invariants

- Final completion needs live server validation when required evidence or policy must be validated; it is not queued offline (Technician App Specification section 11).
- Completion is refused when the evidence conditions are unmet or unconfigured (OD-W5-08).
- What the technician may still see after completion follows OD-W5-11; the interim is none.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`CompleteWork`, `GetCompletionEvidence`, `GetWorkOrder`.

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

- [ ] Completion round-trips and publishes its event through the server.
- [ ] With evidence missing the server refuses and the screen explains what is missing.
- [ ] After completion the customer-data views close as the server decides.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Homeowner sign-off screen (FIX-HO-014, Wave 7).
- Earnings and payout (FIX-TECH-013, Wave 6).

## Open Decisions

OD-W5-08, OD-W5-09, OD-W5-11.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 4 client requirement files, with independent review at tier HIGH (the plan's D-3 changes the server read `GetCompletionEvidence` and the Service Execution policy port; the screen alone would be STANDARD, presentation). DONE only by the reconciliation after merge.

## Note 2026-11-27 (planning, FIX-TECH-012 plan)

Recorded by the plan (`docs/implementation/FIX-TECH-012-plan.md`); the text above is unchanged.

- **Built:** the completion screen (`/jobs/:id/complete`, reached from the scope screen) shows the server's statement of what completion needs and what is still missing, and offers "Complete the work" only when the server says the work can be completed now, through an in-place confirmation; one request per confirmed completion, the result shown only from the server's answer. With nothing configured (OD-W5-08) it shows the refusal. After completion it shows no job data and says the job waits for the homeowner.
- **Server:** `GetCompletionEvidence` states `can_complete_work`, `work_order_version` and `completion_check`, computed by `CompleteWork`'s own steps with the completion policy previewed (no decision recorded). No route, permission, event or migration.
- **Gaps:** G-TECH-012-1 (access stays open between completion and the Fulfillment consumer) and G-TECH-012-2 (the checklist holds evidence minimums only) in the Wave 5 register.
