# FIX-MGMT-007 - AI/model rollout management

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 14 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Needs the Wave 8 Management shell, FIX-DIAG-011 and the Intelligence evaluation records.
**Priority:** P1
**Owner:** platform
**Participating domains:** Diagnosis & AI (versions and the rollout record, through FIX-DIAG-011); Intelligence (evaluation evidence)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005 (Wave 8, round 23), FIX-DIAG-007, FIX-DIAG-011 (correction W9-C5, approved in founder round 27), FIX-INT-002, FIX-INT-004, FIX-DIAG-012 and FIX-INT-006 (added 2026-12-02, G-MGMT-007-1; Part 2 only), ADR-0016
**Required reading:** Management App Specification sections 4, 5, 7 (journey 3), 8, 13 to 17 (`docs/03-apps/management-app-specification.md`); Day-4 target architecture section 19; Architecture Constitution section 11; ADR-0016; `apps/ai-worker/src/analysis/real-provider/config.ts`; `domains/diagnosis-ai/src/application/commands/versions.ts`; Wave 2 amendment A-2 (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C2, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Real data waits for the staff backend-for-frontend** (Rule R-1 of `apps/operations/README.md`, applied to staff screens by the Wave 8 drafts until FIX-SEC-005's live proof).

## Business Objective

Let an authorized administrator see which registered AI model, prompt and rule versions run in each environment, compare a candidate with the live version on evaluation evidence, roll it out as OD-W9-17 allows, and roll it back, without the change ever bypassing human review or the safety rules.

## User / Actor

Staff holding the AI rollout permission OD-W9-17 decides (`platform_admin` only; the operations-agent role holds no AI permission); the owner, who approves each model version switch (OD-W9-17, founder round 27); a second staff member for a prompt or rule change.

## Preconditions

- FIX-MGMT-001 and FIX-MGMT-014 (Wave 8), FIX-DIAG-011 and FIX-INT-002 and 004 are DONE; OD-W9-17 is decided (founder round 27).

## Primary Flow

1. `/manage/ai`: per use case (today the diagnosis analysis), the active model, prompt and rule versions per environment, as the rollout record holds them (today they are the AI worker's `DIAGNOSIS_AI_MODEL_VERSION_ID`, `_PROMPT_VERSION_ID` and `_RULE_VERSION_ID`, `apps/ai-worker/.env.example`).
2. Register or select a candidate version through FIX-DIAG-011's commands.
3. Attach evaluation evidence from Intelligence (`GetModelEvaluation`: agreement with human review and technician findings, for consented cases only, OD-W9-14), shown as aggregates under the same minimum group size as every other count (OD-W9-15; placeholder: none shown until N is named), never as per-case records, and the cost evidence the AI worker records against the $50 monthly ceiling (ADR-0016).
4. Roll out as OD-W9-17 allows (placeholder: none; mechanics recommended: one version live per environment, no market or percentage staging; the owner approves each model change and a second staff member each prompt or rule change (founder round 27), with no engineering recommendation), monitor, roll back as a new governed change.

## Business Rules / Invariants

- "AI output remains governed and comparable to human/technician outcomes" (journey 3).
- A rollout never removes human review or the deterministic safety rules (Constitution section 11 rules 4 and 8; Day-4 section 19.2).
- A provider change is not offered: it is a founder decision with its own ADR (ADR-0016).
- `DIAGNOSIS_AI_PROVIDER=none` remains the switch-off and is not controlled from this screen.

## Policy Decisions

None: the client holds no policy.

## Authorization

Server-side; recent sign-in for an activation (ADR-0014); the client hides what the server refuses.

## API Contracts

`GET`/`POST /api/v1/manage/ai-rollouts` (API and Contract Specification), delivered by FIX-DIAG-011.

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Expected version on every change; a conflict refetches. `ai_rollout_started/expanded/rolled_back` analytics with actor accountability (section 15; OD-W9-25).

## Acceptance Criteria

- [x] AC-1 The screen shows the live versions per environment as the server reports them.
- [x] AC-2 A rollout and a rollback complete against FIX-DIAG-011's routes in the browser tests, with the approval OD-W9-17 decides.
- [x] AC-3 No control changes the provider or the switch-off (tested).
- [x] AC-4 Accessibility checks pass the agreed gates.
- [x] AC-5 The evaluation figures of the set that runs and of the proposal waiting are shown as the server answers them; as main composes it every figure is withheld and no number reaches the page.
- [x] AC-6 A figure is shown only when the server shows it, as the counts sent; nothing is worked out.
- [x] AC-7 The month's recorded AI cost is shown beside the monthly ceiling as a statement with no control.
- [x] AC-8 An evidence read that fails leaves the versions and every command as they are and says what could not be read.

AC-5 to AC-8 were added by the plan for Part 2 (`docs/implementation/FIX-MGMT-007-plan.md` section 7) from flow step 3.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The register and rollout commands (FIX-DIAG-011); evaluation computation (FIX-INT-004).
- Feature flags (FIX-MGMT-006; outline A-6).
- Choosing or changing the AI provider (founder; ADR).

## Hand-offs Carried In

- H-10 (Wave 2 A-2; FIX-PLAT-007 F-6).
- H-8 (AI evaluation): evidence displayed, not computed.

## Open Decisions

OD-W9-14, OD-W9-15, OD-W9-17, OD-W9-25.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 8 Management drafts: plan recorded, independent review at tier HIGH (AI behaviour for customers), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE in the diff of the pull request that completes it (owner decision 2026-11-29), which is Part 2's. Earlier text, superseded: "DONE only by the reconciliation after merge to `main`."

## Implementation

Part 1 is built: the screen `/manage/ai` over the eight FIX-DIAG-011 routes (the version set of this environment, a prompt or rule change and a rollback with a second person, the three registrations), recorded in `docs/implementation/FIX-MGMT-007-plan.md` section 5. Part 2 is built (sections 7 to 9 of the same record): beside the set that runs and the proposal waiting, the evaluation figures of that exact set (`getModelEvaluationAgreement`, FIX-INT-006), each the server's answer and all withheld on main until the owner names the minimum group size (OD-W9-15); and the month's recorded AI cost beside the $50 monthly ceiling (`getAiCost`, FIX-DIAG-012), a statement with no control. G-MGMT-007-1 is closed. A candidate set has no figures before it runs (G-MGMT-007-3), and only the current month's cost is shown (G-MGMT-007-4). A model version switch and the first set of an environment are not offered: the server refuses both until the owner's approval mechanism is built (G-MGMT-007-2).
