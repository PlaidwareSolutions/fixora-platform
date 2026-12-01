# FIX-RISK-011 - Trust & Risk: fraud signals

**Status:** IN PROGRESS
**Progress:** built on branch `local/risk-011` (OD-W6-22 option A, record only); plan and record `docs/implementation/FIX-RISK-011-plan.md`. Migrations `0105` (risk) and `0106` (Customer & Identity permission) are provisional numbers. Permission `risk.fraud-signal.read` (no resource type, platform_admin only); staff route `GET /api/v1/manage/fraud-signals`.
**Wave:** 6 - Commerce
**Sequence:** 10 of 15 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). After FIX-COM-004, whose `PAYMENT_CAPTURED` it consumes; may run beside the client lanes.
**Priority:** P1
**Owner:** trust-risk
**Participating domains:** Trust & Risk
**Client applications:** -
**Dependencies:** FIX-RISK-002, FIX-RISK-004, FIX-COM-004; OD-W6-22
**Required reading:** Trust & Risk Domain Specification sections 3, 6 (invariant 6), 10, 14, 16 and 18; Commerce Domain Specification section 9; ADR-0010, ADR-0011, ADR-0012; FIX-RISK-006 and FIX-RISK-010 records; `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Record fraud signals derived from Commerce facts as governed Trust & Risk records that a person can see, without any adverse action unless a governed policy allows it.

## User / Actor

System (the consumer and the job); staff reading signals.

## Preconditions

- FIX-COM-004 is DONE.
- OD-W6-22 is decided, or the record-only placeholder is built.

## Primary Flow

1. Write the plan: the `FraudSignal` record (a new `risk` migration; the specification lists the entity with no command, query, event or state, outline A-4), a closed list of signal kinds named from Commerce events, and the specification amendment adding the command and query.
2. Consume `PAYMENT_CAPTURED` (specification section 10) and any further Commerce event the plan names, with `consumeOnce`.
3. Implement `RiskSignalEvaluation` to derive signals from recorded facts only.
4. Expose a staff read of signals by subject.

## Business Rules / Invariants

- Fraud signals do not become adverse action unless governed policy allows it (invariant 6): no hold, block, suspension or refusal follows under the placeholder.
- A signal holds identifiers, a kind, a source event and an instant; no card data, no free text.
- Signals are least-privilege and audited on read (section 18).

## Policy Decisions

A consequence would be a founder-approved policy (OD-W6-22 option B); none is built here.

## Authorization

Staff read only; the consumer and job act as registered system actors.

## API Contracts

One staff read route set by the plan, or none if the fallback reads through an existing path.

## Events Published

None unless the amendment adds one (outline A-4).

## Events Consumed

`PAYMENT_CAPTURED`; others as the plan names.

## Background Jobs

`RiskSignalEvaluation`.

## Data Changes

A new `risk` migration for `FraudSignal`; a deferred retention class.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-RISK-006 record.

## Acceptance Criteria

- [ ] Each signal kind is recorded once per source event; duplicate delivery records nothing new.
- [ ] No signal causes any hold, block or refusal.
- [ ] Reads are staff-only and audited with a count.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Any automatic consequence (OD-W6-22 option B).
- Identity or device fingerprinting; external fraud providers (a vendor decision).

## Open Decisions

OD-W6-14, OD-W6-22.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
