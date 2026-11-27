# FIX-MGMT-009 - Partner/integration administration

**Status:** DRAFT
**Wave:** 9 - Growth + Intelligence
**Sequence:** 14 of 15 (PROPOSED; see `docs/execution/wave-9/execution-sequence.md`). Proposed to move to Wave 10 beside the Ecosystem domain (correction W9-C8).
**Priority:** P1
**Owner:** platform
**Participating domains:** Ecosystem ("Partners | Ecosystem | commands", Management App Specification section 8)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005 (Wave 8, proposed), FIX-ECO-002, FIX-ECO-005 (Wave 10)
**Required reading:** Management App Specification sections 5, 7 (journey 5), 8, 13, 17 (`docs/03-apps/management-app-specification.md`); Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`); Day-4 target architecture section 33; revised roadmap section 17 (Phase K); FIX-API-005 record (inbound webhooks); FIX-SEC-001 record (secrets); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **DRAFT: the Wave 9 sequence is a PROPOSAL and the founder has not approved it.** On approval this draft moves to READY for planning, as the Wave 3 to Wave 7 drafts did. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C2, a proposal). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Proposed to move (W9-C8).** This row administers partners and integrations of the Ecosystem domain, which is Wave 10 (FIX-ECO-001 to 005 and FIX-VS-012 "Partner integration/webhook flow" are `wave: 10` in the catalog) and has no code on `main`. If the founder keeps it in Wave 9 it waits for Wave 10 and is the last Management row.

## Business Objective

Let authorized administrators configure, test, activate, monitor, rotate and disable a partner integration through the Ecosystem domain's governed commands, once that domain exists.

## User / Actor

Staff holding the partner administration permission the Ecosystem rows declare.

## Preconditions

- FIX-ECO-002 and FIX-ECO-005 (Wave 10) are DONE.

## Primary Flow

1. Set by the plan once the Ecosystem domain exists: "Partner -> credentials/config -> test -> activate -> health -> rotate/disable" (journey 5), over `GET /api/v1/manage/integrations`, `POST /api/v1/manage/integrations/{id}/test` and `POST /api/v1/manage/integrations/{id}/activate` (API and Contract Specification).

## Business Rules / Invariants

- "Secrets not displayed after creation; partner failure must not corrupt core state" (journey 5); "No secret re-display" (section 17).
- External systems remain behind adapters (roadmap Phase K, "Design rule").

## Policy Decisions

None: the client holds no policy.

## Authorization

Server-side; recent sign-in for activation and rotation (ADR-0014).

## API Contracts

Ecosystem routes (Wave 10); none exist today.

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As FIX-MGMT-006; `partner_integration_changed` analytics (section 15).

## Acceptance Criteria

- [ ] Set by the plan once the Ecosystem domain exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Everything in Wave 9: no Ecosystem route exists.

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W9-01 (W9-C8).

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 8 Management drafts: plan recorded, independent review at tier HIGH (partner credentials), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
