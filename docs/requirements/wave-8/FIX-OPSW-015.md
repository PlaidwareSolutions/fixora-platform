# FIX-OPSW-015 - Accessibility/security baseline

**Status:** IN PROGRESS (Part 1 of 2: the repository evidence, `docs/implementation/FIX-OPSW-015-plan.md`; Part 2, the Staging and screen-reader checks, waits on FIX-SEC-005)
**Wave:** 8 - Operations Hardening
**Sequence:** 27 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Last in lane B: it audits the screens that exist.
**Priority:** P1
**Owner:** platform
**Participating domains:** none (client baseline)
**Client applications:** Operations
**Dependencies:** FIX-OPSW-002, FIX-OPSW-003, FIX-OPSW-004, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-010, FIX-OPSW-011, FIX-OPSW-012, FIX-OPSW-013, FIX-OPSW-014, FIX-SEC-005, FIX-OBS-002
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); specification sections 15 to 17, 20 to 22; Client Experience Standard (accessibility and security sections); ADR-0013, ADR-0015; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Make the Operations application meet its release criteria: WCAG 2.2 AA where practical, the security checks of a privileged application, documented analytics and correlation ids end to end.

## User / Actor

Staff, including keyboard and screen-reader users.

## Preconditions

- The screens named in the dependencies are DONE; FIX-OPSW-008 and 009 are covered if merged, otherwise they carry their own checks (the plan records it).
- OD-W8-26 decided or its placeholder accepted.

## Primary Flow

1. Automated axe checks on every screen and state; a recorded keyboard and screen-reader pass per screen.
2. Security checks: content security policy, no data outside the gate, no secret or evidence link in storage, URLs or logs, the backend-for-frontend session (FIX-SEC-005).
3. The analytics events of section 15 documented and emitted with identifiers and categories only.
4. The acceptance criteria of section 22 checked one by one against Staging.

## Business Rules / Invariants

- "Sensitive analytics should use IDs/categories rather than raw case text" (section 15).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

None new.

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

- [ ] Every screen passes the agreed accessibility gates.
- [ ] Section 22 items 1 to 10 are each evidenced.
- [x] The FIX-OPSW-001 axe waiver is closed. (2026-12-29: `apps/operations/e2e/specs/baseline.spec.ts` runs axe with the WCAG 2.0, 2.1 and 2.2 A and AA rules on all 21 pages in every state, and on the last page `global-error.tsx`; `second-factor.spec.ts` runs its own. This is automated axe only: the screen-reader pass by a person belongs to the first box, which stays open. Chromium only, still undecided by the founder.)

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- New screens.

## Hand-offs Carried In

- FIX-OPSW-001: axe browser checks "Not waived: they are required before FIX-OPSW-005 ships its first data screen and before the invited beta" (`docs/implementation/FIX-OPSW-001-plan.md`, line 167).
- FIX-OPSW-005: AC-04 and AC-18 unticked (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, row 19 of Wave 2).

## Open Decisions

OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
