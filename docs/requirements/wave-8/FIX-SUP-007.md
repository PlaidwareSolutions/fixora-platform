# FIX-SUP-007 - Marketplace Supply: reviewer reads and trade and skill retirement

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row (`-`) before sequence 07 of the Wave 8 sequence (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Needed by FIX-OPSW-007 and by FIX-MGMT-003's retire control.
**Priority:** P0
**Owner:** marketplace-supply
**Participating domains:** Marketplace Supply
**Client applications:** none directly (consumed by FIX-OPSW-007 and FIX-MGMT-003)
**Dependencies:** FIX-SUP-002, FIX-SUP-004, FIX-SUP-006, FIX-DIAG-010; OD-W8-23
**Required reading:** Marketplace Supply Domain Specification (`docs/04-domains/04-marketplace-supply.md`) with the FIX-SUP-006 amendments; `docs/implementation/FIX-SUP-002-plan.md` (line 54: the reviewer's read of the document is the Wave 8 tool); `docs/implementation/FIX-SUP-004-plan.md` (D-10, H-5: `TechnicianActivationReviewProjection` not built); `docs/implementation/FIX-SUP-006-plan.md` (gap G-SUP-006-1); `docs/implementation/FIX-DIAG-010-plan.md` (H-3); `docs/runbooks/staff-script.md`; ADR-0014; `docs/execution/wave-8/outline.md` (H-2, H-9, W8-C6); `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-23, OD-W8-24)

> Draft written with correction W8-C6 (`docs/execution/wave-8/outline.md` section 8), approved in founder round 23 (2026-11-27) (OD-W8-01 A; `docs/01-business/founder-decisions/founder-round-23.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Build the Supply server work the credential and trade screens need and no row carries: the reviewer's read of credential evidence, the `TechnicianActivationReviewProjection`, and a retire flag for trades and skills so a mistyped or obsolete code has a remedy.

## User / Actor

A staff reviewer holding the credential-review permission (`platform_admin`, and `ops_agent` for credential reviews under OD-W8-03 B); staff holding `trade.manage` for retirement.

## Preconditions

- Every dependency is DONE.
- OD-W8-23 adopted (A): a retire flag; retired codes are hidden from new choices and refused for new results, kept for history; no rename, no delete; retiring is a power action with a reason.
- OD-W8-24 adopted (A): retiring is added to the power-action list, the founder told.

## Primary Flow

1. Write `docs/implementation/FIX-SUP-007-plan.md`.
2. The reviewer's evidence read: an authorized, audited, short-lived read of a credential's document from private storage for the reviewer (FIX-SUP-002 line 54).
3. `TechnicianActivationReviewProjection`: the review queue's read model (FIX-SUP-004 D-10, H-5), a projection that decides nothing.
4. Retire a trade or a skill: a power action with a reason, audited; `listTradeCodes` and the option lists answer active codes only; a retired code is refused for new results (FIX-DIAG-010 H-3) and kept on every existing record.

## Business Rules / Invariants

- A code is never renamed or deleted (the runbook); retirement is a flag.
- Evidence stays in private storage; the read issues a short-lived link to the authorized reviewer only, audited.
- The projection is not authority (Constitution section 25).

## Policy Decisions

None.

## Authorization

Server-side: the evidence read and the projection by the credential-review permission; retirement by `trade.manage` with a sign-in within 15 minutes (power action, ADR-0014, OD-W8-24).

## API Contracts

The routes the plan adds to `contracts/api/openapi.yaml` (evidence read, review projection read, retire trade, retire skill), with stable error codes.

## Events Published

Set by the plan (whether retirement publishes an event).

## Events Consumed

The Supply events the projection is built from (set by the plan).

## Background Jobs

The projection's builder, if the plan builds it from events (idempotent, rebuildable).

## Data Changes

A retire flag on trades and skills, and the projection's table if built; one migration (number reserved per lane).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Retiring an already retired code is idempotent.
- Every evidence read writes an audit row; no evidence link appears in a log.

## Acceptance Criteria

- [ ] A reviewer reads a credential's evidence through a short-lived link; the read is audited; a non-reviewer is refused (tested).
- [ ] A retired trade or skill disappears from new choices and `listTradeCodes`, stays on existing records, and a new result naming it is refused (tested).
- [ ] Retiring without a recent sign-in or a reason is refused (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The screens (FIX-OPSW-007, FIX-MGMT-003).
- The credential-code vocabulary and per-trade licensing (OD-W3-02, counsel).

## Hand-offs Carried In

- FIX-SUP-002: "A reviewer reading the document is the review path of OD-W3-11 (Wave 8 tool); no read link is issued here" (outline H-2).
- FIX-SUP-004 H-5: `TechnicianActivationReviewProjection` not built.
- G-SUP-006-1 and FIX-DIAG-010 H-3: the retire flag (outline H-9).

## Open Decisions

OD-W8-23 (adopted A), OD-W8-24 (adopted A).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan recorded, independent review at tier HIGH (staff authority and private evidence), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
