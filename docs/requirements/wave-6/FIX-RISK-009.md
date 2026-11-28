# FIX-RISK-009 - Trust & Risk: claims

**Status:** IN PROGRESS (plan and build on `req/FIX-RISK-009-claims`, `docs/implementation/FIX-RISK-009-plan.md`)
**Wave:** 6 - Commerce
**Sequence:** 07 of 15 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Before FIX-COM-004, which consumes its events (W6-C2 reverses the catalog's FIX-COM-004 dependency).
**Priority:** P0
**Owner:** trust-risk
**Participating domains:** Trust & Risk, Marketplace Supply (the `CLAIM_OPENED` consumer named by W6-C6)
**Client applications:** - (staff through the interim fallback of OD-W6-08)
**Dependencies:** FIX-RISK-002, FIX-RISK-004, FIX-RISK-007 (Wave 5), FIX-SVC-004 (Wave 5); OD-W6-16
**Required reading:** Trust & Risk Domain Specification sections 3, 5 to 10, 15, 16 and 18 and the `RetentionHold` amendment; Marketplace Supply Domain Specification section 10; Operations App Specification journey 5; business plan section 8.13; ADR-0010, ADR-0011, ADR-0012, ADR-0017; FIX-RISK-010 record, the FIX-RISK-007 draft and the FIX-SUP-004 record (G-8); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Add the `Claim` entity, its state machine, commands and events to Trust & Risk, so a claim for damage, injury or defective work is an evidenced, decided and closed record whose opening holds the related payout.

## User / Actor

Staff (under the placeholder); the person deciding a claim.

## Preconditions

- FIX-SVC-004 and FIX-RISK-007 are DONE.
- OD-W6-16 is decided, or the fail-closed placeholder is built.

## Primary Flow

1. Write the plan, including the schema change (a new `risk` migration; no claim table exists), the state machine, the evidence references and the audit.
2. Implement `Claim`: `OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED` with `OpenClaim`, `RecordClaimEvidence`, `DecideClaim` and the commands for the states that have none, by amendment (outline A-3).
3. Implement `GetClaim` and the list query the fallback needs.
4. Write `CLAIM_OPENED`, `CLAIM_DECIDED` and `CLAIM_CLOSED` through the outbox; register their payloads.
5. Implement `ClaimSLAMonitor` as a report only (no target exists, OD-W6-16).
6. Build Supply's `CLAIM_OPENED` consumer in `domains/marketplace-supply` under Supply's own rules, if W6-C6 is approved; what it does is set by the plan and Supply's specification section 10, with no eligibility consequence invented.

## Business Rules / Invariants

- Claim evidence is preserved according to retention and legal policy (invariant 5); a claim may place a `RetentionHold` through the existing command, by a person (FD-14 F-6).
- Evidence is referenced (media ids, work order ids), never copied.
- Categories, response targets and remediation rules are OD-W6-16; none is invented here.
- No suspension or eligibility block follows automatically; the payout hold is Commerce's, from the event (FIX-COM-004).

## Policy Decisions

None invented; evaluated through the policy engine where the plan finds one applies.

## Authorization

Staff only under the placeholder; deciding a claim is separated from opening it where the plan finds role separation required (Operations App Specification journey 5).

As planned (FIX-RISK-009 D-5, D-10): `risk.claim.open` (OpenClaim), `risk.claim.progress` (RecordClaimEvidence, SubmitClaimForReview, StartClaimRemediation, CloseClaim), `risk.claim.decide` (DecideClaim) and `risk.claim.read` (GetClaim, ListClaims), no resource type, `platform_admin` only. Placeholders under OD-RISK-009-03, not settled rules: the person who opened a claim may not decide it, and deciding and closing need a sign-in within 15 minutes.

## API Contracts

Staff routes set by the plan; `contracts/api/openapi.yaml` updated.

## Events Published

`CLAIM_OPENED`, `CLAIM_DECIDED`, `CLAIM_CLOSED` (v1).

## Events Consumed

None unless the plan finds one.

## Background Jobs

`ClaimSLAMonitor` (report only).

## Data Changes

A new `risk` migration for `Claim` and its evidence references (set by the plan); a deferred retention class (OD-W6-14).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-RISK-010 record.

## Acceptance Criteria

- [ ] Every transition has a command and a test; commands are idempotent, audited and staff-only under the placeholder.
- [ ] The three events are written in the transaction of their state change and are registered.
- [ ] `ClaimSLAMonitor` reports and changes nothing.
- [ ] Supply's consumer, if built, is idempotent and applies no consequence the specification does not name.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The payout hold itself (FIX-COM-004).
- The claim workbench (FIX-OPSW-009, Wave 8).
- Insurance claims with an insurer (FD-07, FD-13).

## Open Decisions

OD-W6-14, OD-W6-16.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
