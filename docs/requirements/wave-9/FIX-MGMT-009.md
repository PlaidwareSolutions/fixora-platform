# FIX-MGMT-009 - Partner/integration administration

**Status:** DRAFT
**Wave:** 9 - Growth + Intelligence in the catalog today; moved to Wave 10 by founder round 24 (2026-11-27; `docs/01-business/founder-decisions/founder-round-24.md` on branch `docs/founder-round-23`, being written)
**Sequence:** none in Wave 9 (see `docs/execution/wave-9/execution-sequence.md`). Correction W9-C8, the same move as the Wave 10 package's W10-C4, is decided by round 24; this file moves out of `docs/requirements/wave-9/` with the catalog edit, so the catalog row keeps its file until then.
**Priority:** P1
**Owner:** platform
**Participating domains:** Ecosystem ("Partners | Ecosystem | commands", Management App Specification section 8)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005 (Wave 8, round 23), FIX-ECO-002, FIX-ECO-005 (Wave 10)
**Required reading:** Management App Specification sections 5, 7 (journey 5), 8, 13, 17 (`docs/03-apps/management-app-specification.md`); Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`); Day-4 target architecture section 33; revised roadmap section 17 (Phase K); FIX-API-005 record (inbound webhooks); FIX-SEC-001 record (secrets); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **DRAFT: the Wave 9 sequence is a PROPOSAL and the founder has not approved it.** On approval this draft moves to READY for planning, as the Wave 3 to Wave 7 drafts did. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C2, a proposal). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Moved to Wave 10 (W9-C8, decided by round 24).** This row administers partners and integrations of the Ecosystem domain, which is Wave 10 (FIX-ECO-001 to 005 and FIX-VS-012 "Partner integration/webhook flow" are `wave: 10` in the catalog; round 24 adds FIX-ECO-006 and allows a pretend partner only) and has no code on `main`. The Wave 10 package plans it; this draft is kept only until the catalog edit.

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

None in Wave 9: W9-C8 is decided (round 24).

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 8 Management drafts: plan recorded, independent review at tier HIGH (partner credentials), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
