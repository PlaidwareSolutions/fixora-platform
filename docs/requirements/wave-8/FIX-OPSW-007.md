# FIX-OPSW-007 - Credential review workbench

**Status:** DONE
**Wave:** 8 - Operations Hardening
**Sequence:** 12 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Marketplace Supply and Trust & Risk (staff routes); Operations (case link)
**Client applications:** Operations
**Dependencies:** FIX-OPSW-001, FIX-SUP-002, FIX-SUP-005, FIX-RISK-012, FIX-SEC-004; FIX-SUP-007 and FIX-RISK-014 (approved, W8-C6 and W8-C7); live: FIX-SEC-005 (approved, W8-C3)
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Marketplace Supply Domain Specification with its amendments; Trust & Risk Domain Specification (eligibility blocks, manual overrides); `docs/runbooks/staff-script.md` (the onboarding legs); the FIX-SUP-002, FIX-SUP-004, FIX-SUP-005, FIX-RISK-010, FIX-RISK-012 and FIX-VS-003 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give staff a credential and technician review screen: see what waits for review, read the submitted evidence, verify or reject a credential, confirm onboarding steps and payment readiness, approve, activate, suspend, and clear an eligibility block as an independent person.

## User / Actor

Staff holding the Supply review permissions and, for overrides, `risk.manual-override.create`; never a member of the technician's company (Supply invariant 4).

## Preconditions

- Every dependency is DONE, including the FIX-SUP-007 (evidence read, review projection) and FIX-RISK-014 (block and override reads).
- OD-W8-06 decided in founder round 23 (2026-11-27) (A): identifiers, status and case facts; documents and photos only on an explicit logged reveal. OD-W8-16 (A) places this row in the minimal surface before invited users.

## Primary Flow

1. `/ops/credentials`: the review queue from the Supply review read FIX-SUP-007 adds (`TechnicianActivationReviewProjection`).
2. A technician's workbench: credentials (`listTechnicianCredentials`), evidence through the audited short-lived read FIX-SUP-007 adds, eligibility (`getTechnicianEligibility`).
3. Decisions: `startCredentialVerification`, `verifyCredential`, `rejectCredential`, `confirmOnboardingStep`, `confirmPaymentReadiness`, `recordBackgroundCheck`, `approveTechnician`, `activateTechnician`, `rejectTechnician`, `suspendTechnician`, each with the effect stated first and the expected version.
4. An eligibility block: read the block and its override history (FIX-RISK-014), clear it through `overrideEligibilityBlock` (a power action) as a person independent of the technician's company.

## Business Rules / Invariants

- "Eligibility fail-closed; reason required" (journey 3).
- The state licence lookup is recorded as evidence (OD-W3-11 as decided, `docs/execution/wave-3/founder-decisions-needed.md`).
- Evidence links are short-lived, held in memory only and never written to a URL, log or browser storage (amendment A-44).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

The Supply and Trust & Risk staff routes named in the flow; the reads added by FIX-SUP-007 and FIX-RISK-014.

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

- [x] Every onboarding leg of `docs/runbooks/staff-script.md` can be done from the screen against the stubbed API.
- [x] A reviewer from the technician's own company is refused by the server and the screen shows the refusal (`SUPPLY_SELF_APPROVAL_REFUSED` or the code the route answers).
- [x] Evidence is shown only after an explicit request and the read is audited by the server.

Evidence, box by box: `docs/implementation/FIX-OPSW-007-plan.md`, section 14. DONE before the Staging proof follows a part-owner's decision of 2026-12-25 (OD-OPSW-006-01, which covers this requirement too); rule R-1 above still holds.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Background-check vendor integration (no provider chosen).
- Per-trade licence and insurance requirements (counsel, OD-W3-02, OD-W3-03).

## Hand-offs Carried In

- FIX-SUP-002 H-1: "the reviewer's read of credential evidence are deferred ... OD-W3-11 and the Wave 8 workbench" (`docs/implementation/FIX-SUP-002-plan.md`).
- FIX-SUP-004 H-5: "`TechnicianActivationReviewProjection` is not built (no reader) | the Operations review queue (OD-W3-11, FIX-OPSW-007)" (`docs/implementation/FIX-SUP-004-plan.md`).
- FIX-RISK-010 H-2 and FIX-RISK-012 H-2: no route for block create, clear, the staff read or `GetOverrideHistory` (`docs/implementation/FIX-RISK-010-plan.md`, `FIX-RISK-012-plan.md`).
- Staff script runbook: "no API operation places a staff block" (`docs/runbooks/staff-script.md`): FIX-RISK-014.

## Open Decisions

OD-W8-03, OD-W8-06, OD-W8-16, OD-W8-24, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. The pull request that completes it sets it DONE (owner decision of 2026-11-29).
