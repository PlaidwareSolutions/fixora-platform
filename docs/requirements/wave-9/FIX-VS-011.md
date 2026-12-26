# FIX-VS-011 - Lifecycle growth campaign

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 16 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Two parts: CI, then browsers and Staging with a forced-failure run.
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration (including the conversion facts, which are Growth's), Engagement, Customer & Identity, Home Intelligence; the producers of the chosen trigger
**Client applications:** Homeowner/Management (catalog); Homeowner (inbox and preferences, FIX-HO-017) and Management (the campaign screens, FIX-MGMT-010, moved here by W8-C9, approved in founder round 23)
**Dependencies:** FIX-GROW-001, FIX-GROW-002, FIX-GROW-003, FIX-GROW-004, FIX-GROW-005, FIX-ENG-005, FIX-ENG-006, FIX-GROW-004 Part B (the named follow-up), FIX-ENG-007 (correction W9-C6, approved in founder round 27), FIX-ID-008, FIX-HO-017, FIX-MGMT-010; for Part 2: FIX-GROW-006 (added 2026-12-02, G-VS-011-3 A) and FIX-PLAT-011 (added 2026-12-02, G-VS-011-7 A)
**Required reading:** Growth & Demand Orchestration Domain Specification (`docs/04-domains/10-growth.md`); Engagement Domain Specification and its Wave 7 notes; Architecture Constitution section 24; Day-4 target architecture sections 26 and 27; revised roadmap section 16 (Phase J exit gate); FD-14 statement 1; the counsel messaging annex (`docs/01-business/founder-decisions/counsel-annex-messaging-2026-11.md`); the FIX-VS-010 requirement (the slice pattern with email in test mode); `docs/runbooks/staff-script.md`; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C3, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove that a lifecycle campaign built by staff reaches only the homeowners it may reach, once each, through Engagement, with consent, preference, suppression and frequency rechecked immediately before the send and again at delivery; that conversions are recorded as facts; and that a campaign failure never touches service operations and reaches a person.

## User / Actor

The staff member who builds the campaign, the staff member who approves it (`platform_admin`, OD-W9-06; a second staff member, different from the builder, founder round 27), synthetic homeowners, the system, and the person running the fallback.

## Preconditions

- Every dependency is DONE and the Wave 9 plan is approved.
- OD-W9-04 enabled the seasonal maintenance reminder (founder round 27); OD-W9-05 has an active frequency policy or Part 2 runs with test fixtures only.
- Real people are reached only after OD-W9-03, OD-W9-23 and counsel's answers (OD-W9-22); otherwise every run uses synthetic homeowners, test addresses and the provider's test mode.
- Part 2's email leg needs the Wave 7 email provider choice (OD-W7-15) and FIX-ENG-006 merged; without them Part 2 proves the in-app leg only and the run record says so.

## Primary Flow

1. Part 1, server-side in CI against real PostgreSQL and Redis: build, validate, approve, schedule and start a campaign of the enabled type; evaluate an audience that includes a homeowner without marketing consent, one who withdraws consent between evaluation and send, one with the `marketing` preference off, one suppressed and one over the frequency cap; only the eligible ones get a send request; Engagement (FIX-ENG-007) rechecks at delivery and delivers once even on a duplicated event; an unsubscribe creates a suppression and stops the next send; a forced job failure pauses the run, changes no service record and reaches the fallback; a later service request or completed job by a recipient is recorded as a conversion fact (OD-W9-10 placeholder: no attribution claim).
2. Part 2, browser and Staging: the staff steps through FIX-MGMT-010; a synthetic homeowner sees the promotional notice in the inbox (FIX-HO-017) and, with email in test mode, the test address receives it with its unsubscribe link; the unsubscribe stops the next send; a forced failure ends in a recorded resolution by a person.
3. Record the evidence with actor, time and outcome per step; no real customer data unless OD-W9-03 and OD-W9-22 allow it.

## Business Rules / Invariants

- Growth decides who, why and when; Engagement decides how (Constitution section 24).
- If consent or eligibility is uncertain, suppress (Growth section 17); a provider timeout is never recorded as delivered.
- Nothing carries money (OD-W9-08 A, founder round 27: information only) and no AI writes content or picks recipients (OD-W9-20; Constitution section 24).
- Campaign failure must not affect service operations (Growth section 17).

## Policy Decisions

Uses the frequency and suppression policy versions the earlier rows built; creates none for real values.

## Authorization

Each actor acts through its own session; a homeowner cannot read another's campaign notice; staff steps are authorized and audited.

## API Contracts

No new routes.

## Events Published

None new.

## Events Consumed

Proves FIX-GROW-004's and FIX-ENG-007's consumers.

## Background Jobs

Proves `EvaluateCampaignAudience` and `ProcessCampaignRecipients` and their failure path.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Duplicate events send once; every staff step and every suppression has an audit row; the fallback is OD-W9-24.

## Acceptance Criteria

- [x] Part 1 passes in CI with each recheck broken by hand once and the named test failing. (Every recheck, its break and its test: plan section 11.2.)
- [ ] Part 2 passes on Staging with a forced-failure run ending with a person.
- [ ] No real person receives a promotional message unless OD-W9-03 and OD-W9-22 allow it (the run record says which). (Closed by default in every environment, held by tests that CI runs: plan section 11.3. Open: the Staging run record.)
- [ ] The completion record lists the measures recorded as facts and those not evidenced (W9-C11). (The list is prepared in plan section 11.4; the record is written with Part 2.)

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Monetary offers, referrals, experiments, capacity campaigns.
- SMS and push (kept out of Wave 9 (proposal), as round 19 did for Wave 7).
- Maintenance-due and warranty-expiring triggers (no producer, W9-C12).

## Hand-offs Carried In

- H-5 ("Marketing and lifecycle campaigns (FIX-VS-011, Wave 9)", `docs/requirements/wave-7/FIX-VS-010.md`).
- H-3 (marketing email, `docs/requirements/wave-7/FIX-ENG-006.md`).

## Open Decisions

OD-W9-03, OD-W9-04, OD-W9-05, OD-W9-06, OD-W9-10 (not a send gate: its placeholder records facts only), OD-W9-22, OD-W9-23, OD-W9-24; OD-W7-15 (the email provider, Wave 7).

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-VS-001 to FIX-VS-010 slices: plan approved, independent review at the tier the plan assigns (HIGH proposed: contact eligibility), CI on the exact head for Part 1, the Staging run recorded for Part 2, completion record. DONE only by the reconciliation after merge to `main`.
