# FIX-PROD-002 - Security threat-model review and remediation

**Status:** IN PROGRESS (Part 1 of 3, the infrastructure half, merged; Part 2, the application half, merged for seven journeys, the payment journey on branch `req/FIX-PROD-002-payment-journey`; Part 3, the look at Production as created, is open; plan `docs/implementation/FIX-PROD-002-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 05 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). The infrastructure half may start in group 1; the application half waits for the pilot's features.
**Priority:** P0
**Owner:** platform (security)
**Participating domains:** every domain the pilot uses (findings are fixed inside the owning domain)
**Client applications:** Homeowner, Technician, Contractor, Operations, Management (as used in the pilot)
**Dependencies:** FIX-SEC-001, FIX-SEC-002, FIX-SEC-003, FIX-SEC-004, ADR-0013, ADR-0014, ADR-0015; OD-W11-18 (they gate the infrastructure half, reviewed from the configuration and Staging); application half: FIX-VS-005, FIX-VS-006 (Wave 5), FIX-VS-007 (Wave 6), FIX-VS-008, FIX-VS-010 (Wave 7), and the Wave 8 rows founder round 23 named (OD-W8-16 A; W11-C6): FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011 with FIX-SVC-007 (before invited users) and FIX-OPSW-008 (before real money), none merged; live: FIX-DEP-003, FIX-DEP-008, OD-W11-08 (the review of the Production deployment as created). The prefixes follow outline section 2
**Required reading:** Architecture Constitution section 20; IDS sections 58 to 61; Client Experience Standard section 30; `platform/security/edge/baseline.json` and its README; ADR-0013 to ADR-0015; the FIX-SEC-001 to 004 records; `docs/runbooks/diagnosis-slice.md` (beta checklist item 19); `docs/implementation/FIX-DIAG-009-plan.md` (section 3a, L-1); `docs/runbooks/account-erasure.md` (bucket-wide credential); `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Write down how Fixora's Production deployment and pilot journeys could be attacked or could leak, rate each risk, fix what must be fixed before real people use it, and have the owner accept in writing whatever remains, so that the pilot starts with known, owned risk rather than unknown risk.

## User / Actor

The engineering lead and the independent review stack (write and review the model, fix findings); the owner (accepts residual risk; decides an outside assessment, OD-W11-08).

## Who Does What

| Engineering | Owner | Vendor (only if OD-W11-08 chooses one) |
| --- | --- | --- |
| The threat model document, the findings register, the fixes inside each owning domain, the scope and rules of engagement for any outside test | Accepts each residual Critical or High finding in writing (OD-W11-18); decides and pays for an outside test (OD-W11-08); completes FIX-SEC-004 Part 2 | An outside penetration test of Production |

## Preconditions

- Every dependency is DONE for the half under review: the infrastructure half needs only the entries before any prefix (DONE or accepted on `main`); the application half its named rows; the Production confirmation its `live:` entries.
- OD-W11-18 adopted (method, severity, remediation rule) or overruled.

## Primary Flow

1. Infrastructure half (group 1): trust boundaries of the Production deployment: Cloudflare edge and origin lock (ADR-0015), Railway private network, PostgreSQL and Redis access, R2 credentials and their reach, secrets and their rotation, CI and the repository, the tokens engineering holds (OD-W11-15).
2. Application half: each pilot journey (diagnose, book, execute, scope change, pay, complete, notify, export and erase): authentication and recent sign-in, authorization per route, webhooks, uploads and the media tool, personal data in logs, events and messages.
3. Gather the inputs already recorded: the "before Production" items (bucket-wide credentials, `docs/runbooks/account-erasure.md:70`; the media worker's reach, `docs/implementation/FIX-DIAG-009-plan.md:79`; beta checklist item 19, `docs/runbooks/diagnosis-slice.md`); staff access rule R-1 (`docs/adr/ADR-0015-staff-edge-access.md:7`); the open `/security-review` boxes of earlier requirements (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, section 4).
4. Rate findings (OD-W11-18); fix Critical and High before the pilot inside their owning domain, or record the owner's written acceptance per finding; track Medium and Low.
5. If OD-W11-08 chooses an outside test: draft its scope, schedule it after FIX-DEP-003 Part 2, record its findings in the same register.

## Business Rules / Invariants

- Authorization and policy stay server-side (`CLAUDE.md` core rules); a fix never moves a check into a client.
- No finding is closed by documentation alone when it can be closed by code or configuration.
- A residual risk is accepted per finding, by the owner, in writing; never in bulk.
- No secret, token or personal data appears in the threat model or the findings register.

## Policy Decisions

The severity scale and remediation rule (OD-W11-18). Residual-risk acceptance: the owner's.

## Authorization

The model reviews authorization; it adds none.

## API Contracts

Unchanged unless a finding requires a change, then through the API contract pipeline (FIX-API-002).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None by default; a fix may need one, in its owning domain, under its own review.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. The findings register records each finding's owner, severity, status and evidence.

## Acceptance Criteria

- [x] A threat model document covers every trust boundary of the Production deployment and every pilot journey. Evidence: `docs/05-platform/security-threat-model.md`, sections 2, 3 and 5 (twelve boundaries, eight journeys; Production as configured, read again once it is created).
- [ ] Every Critical and High finding is fixed (with a test that fails before the fix) or accepted by the owner in writing.
- [ ] The "before Production" items of the required reading each have a finding with a decision.
- [ ] If OD-W11-08 chose an outside test, its report's findings are in the register with decisions.

## Tests

Set by the plan. Each fix carries a regression test that fails on the pre-fix code.

## Out of Scope

- Choosing or paying an outside firm (the owner's, OD-W11-08).
- Certification or audit regimes (none required by any source).
- Fixes that need a new deployable or major technology (an ADR and their own row).

## Open Decisions

OD-W11-08, OD-W11-15, OD-W11-18; carried ADR-0015 R-1, FIX-SEC-004 Parts 2 and 4, FIX-DIAG-009 L-1.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan approved, independent review (HIGH: security), CI on the exact head, the threat model and findings register on `main`, each fix with its own review where it changes code, completion record. DONE only by the reconciliation after merge to `main`.
