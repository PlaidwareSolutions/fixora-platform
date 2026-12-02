# FIX-OPSW-009 - Complaint/claim workbench

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 25 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Waits for FIX-RISK-007 (Wave 5) and FIX-RISK-008, 009 (Wave 6).
**Priority:** P1
**Owner:** platform
**Participating domains:** Trust & Risk (incidents, complaints, claims); Operations (cases)
**Client applications:** Operations
**Dependencies:** FIX-RISK-007 (Wave 5), FIX-RISK-008, FIX-RISK-009 (Wave 6), FIX-OPS-004 (Part B), FIX-OPSW-010
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); journey 5 ("Handle Complaint/Claim"); Day-4 journey 8; Trust & Risk Domain Specification; `docs/requirements/wave-6/FIX-RISK-008.md`, `FIX-RISK-009.md`; `docs/requirements/wave-5/FIX-RISK-007.md`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give staff a workbench for incidents, complaints and claims: triage, evidence, the Trust & Risk state, the allowed actions and closure, with role separation.

## User / Actor

Staff with the Trust & Risk complaint and claim permissions those rows declare.

## Preconditions

- Every dependency is DONE.
- OD-W6-15 and OD-W6-16 decided or their placeholders accepted (staff-only, no consequence; an open claim holds payout).
- OD-W8-04 decided in founder round 23 (2026-11-27) (B): a second person only for policy version approval and staff role changes and, above an amount not yet named, money; a complaint or claim action that is not on that list is one person with a recorded reason. OD-W8-06 decided (A): evidence only on an explicit logged reveal.

## Primary Flow

1. `/ops/claims`: the queue of complaint and claim cases (FIX-OPS-004 Part B consumes `CLAIM_OPENED`).
2. A claim's workbench: the Trust & Risk record, its evidence under OD-W8-06, the allowed Trust & Risk commands with what each changes.
3. Closure through Trust & Risk commands only; the Operations case closes after.

## Business Rules / Invariants

- "Preserve evidence, audit, and role separation" (journey 5).
- No consequence, remediation or payout effect beyond what OD-W6-15 and OD-W6-16 decide.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

The Trust & Risk routes FIX-RISK-007, 008 and 009 add; Operations case routes.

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

- [ ] Every allowed complaint and claim action is reachable and server-confirmed.
- [ ] With OD-W6-16 on its placeholder, the screen shows that an open claim holds payout and offers no remediation.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Claims policy, categories and response targets (OD-W6-16).
- Quality scoring (FD-09).

## Hand-offs Carried In

- FIX-RISK-008 and FIX-RISK-009: "The complaint workbench (FIX-OPSW-009, Wave 8)"; "The claim workbench (FIX-OPSW-009, Wave 8)" (`docs/requirements/wave-6/`).
- FIX-RISK-007: "The Operations workbench for incidents (Wave 8)" (`docs/requirements/wave-5/FIX-RISK-007.md`).

## Open Decisions

OD-W6-15, OD-W6-16, OD-W8-04, OD-W8-06.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
