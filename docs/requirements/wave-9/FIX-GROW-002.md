# FIX-GROW-002 - Growth & Demand Orchestration: command/query application layer

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 03 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration; Customer & Identity (consent and preferences, through a port); Home Intelligence (properties and geography, through a port); Trust & Risk (promotional policy)
**Client applications:** - (staff routes used later by Management)
**Dependencies:** FIX-GROW-001, FIX-GROW-003, FIX-ID-002, FIX-ID-005, FIX-HOME-002, FIX-HOME-006, FIX-RISK-002, FIX-PLAT-006, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014
**Required reading:** Growth & Demand Orchestration Domain Specification sections 7, 8, 11, 13 to 18 (`docs/04-domains/10-growth.md`); API and Contract Specification; ADR-0010, ADR-0011 (rule S4 and the port graphs), ADR-0012, ADR-0014; FD-14 statement 1; the FIX-ENG-002 record (consent read live at decision time); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give authorized staff governed commands to build, validate, approve, schedule, run and pause a campaign, and give the domain the queries a campaign screen and the slice need, with consent and preference read from their owner at decision time.

## User / Actor

Staff holding the Growth permissions OD-W9-06 decides (`platform_admin` only; the operations-agent role of founder round 23 holds none); the system for recipient evaluation.

## Preconditions

- FIX-GROW-001 and FIX-GROW-003 are DONE.
- OD-W9-06 (role: `platform_admin` only, lead-adopted) and OD-W9-07 (the allowlist) are decided in founder round 27.

## Primary Flow

1. Implement the commands of specification section 7 in scope: `CreateCampaign`, `CreateCampaignVersion`, `ValidateCampaign`, `ScheduleCampaign`, `StartCampaignRun`, `PauseCampaign`, `EvaluateRecipient`, `RequestCampaignSend`, `RecordCampaignConversion`, `CreateSegment`, `UpdateLifecycleState`; `CreateOffer` only if OD-W9-08 brings offers in. Each follows the section 7 handler order and persists state and outbox in one transaction.
2. Implement the queries of section 8 in scope: `GetCampaign`, `GetCampaignRun`, `GetRecipientStatus`, `GetSegment`, `GetLifecycleState`, `GetAttribution`; `GetCapacityOpportunity` is not built while capacity campaigns are not recommended (OD-W9-04, outline A-9).
3. Declare ports under `src/application/ports/` (ADR-0011 S2) for: current consent and communication preference (Customer & Identity, as Home Intelligence reads `GetEffectiveConsent` in the Wave 1 port graph); service region, and equipment type and past service (Home Intelligence and Service Execution reads; on the allowlist founder round 27 built, but gated fail-closed until counsel answers the purpose-limitation question of the marketing-and-analytics annex, OD-W9-07 and OD-W9-22); the promotional policy decision (Trust & Risk, `EvaluatePolicy`). The plan confirms the port graph stays acyclic (S4) and each failed read fails closed (S6): the recipient is suppressed.
4. Evaluate the promotional frequency policy (OD-W9-05) and the suppression rules before `RequestCampaignSend`; record the policy decision (section 14 fields).
5. Expose staff routes under `/api/v1/manage/` (names set by the plan, added to `contracts/api/openapi.yaml`), idempotent where externally retryable (FIX-API-003) and with an expected version (FIX-API-004); high-impact actions (schedule, start a run) require a recent sign-in (ADR-0014).

## Business Rules / Invariants

- Growth decides who, why and when; it never calls a delivery provider and never renders a message (invariant 1).
- Consent, preference and suppression are read live immediately before a send request; a projection is never the authority (invariant 2; Constitution section 24).
- No AI output decides an audience or eligibility (invariant 3).
- A segment uses only the closed allowlist of OD-W9-07 (founder round 27): open service region, marketing consent, communication preference, equipment type and past service. Equipment type and past service are refused with a stable code until counsel answers the purpose-limitation question; until then only region, consent and preference choose recipients. Diagnosis outcomes are not on the list.
- Only the seasonal maintenance reminder is a valid campaign type (OD-W9-04 option (i), founder round 27); staff pick the date per run; every other type is refused.

## Policy Decisions

The promotional frequency and suppression policy (OD-W9-05; Trust & Risk, versioned, no active version until the founder names values, so every recipient is suppressed).

## Authorization

Server-side, deny by default (FIX-ID-005). Permissions as OD-W9-06 decides (lead-adopted A: `platform_admin` only, `ops_agent` none); a campaign send needs approval by a second staff member, different from the proposer (founder round 27). Negative tests for every route and actor kind.

## API Contracts

New staff routes; the plan lists them. No homeowner route.

## Events Published

None here (FIX-GROW-004 registers and writes them); the outbox writes are added there.

## Events Consumed

None.

## Background Jobs

None (FIX-GROW-004).

## Data Changes

None expected beyond FIX-GROW-001; the permission seed rows the plan names.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Every staff mutation is audited with actor, reason and the version changed (section 15). Set by the plan otherwise, following FIX-ENG-002.

## Acceptance Criteria

- [ ] Each command in scope is implemented with the section 7 order, idempotency and expected version, tested against real PostgreSQL.
- [ ] A consent withdrawn between evaluation and send request results in `SUPPRESSED` (tested).
- [ ] A failed consent, preference, property or policy read suppresses the recipient (tested per port).
- [ ] A segment with a disallowed attribute is refused (tested).
- [ ] Routes are in the OpenAPI contract; every route has authorization negative tests.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events, consumers and jobs (FIX-GROW-004); the authorization and failure battery (FIX-GROW-005).
- Delivery (FIX-ENG-007); the Management screen (FIX-MGMT-010, moved here by W8-C9, approved in founder round 23; sequence 10).
- Monetary offers (OD-W9-08 A, founder round 27: information only); referrals (FIX-ENG-008).

## Hand-offs Carried In

- H-14 (marketing consent): the consent port is the only consent source.

## Open Decisions

OD-W9-04, OD-W9-05, OD-W9-06, OD-W9-07, OD-W9-08.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
