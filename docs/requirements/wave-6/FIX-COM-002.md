# FIX-COM-002 - Commerce: command/query application layer

**Status:** DRAFT
**Wave:** 6 - Commerce
**Sequence:** 03 of 12 (PROPOSED; see `docs/execution/wave-6/execution-sequence.md`). Likely two parts (payment side; payout and reconciliation side); the plan decides.
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce, Service Execution (approved scope, read), Trust & Risk (policy and holds), Customer & Identity (payer and payee context)
**Client applications:** - (routes for Homeowner, Technician, Contractor and the interim fallback)
**Dependencies:** FIX-COM-001, FIX-COM-003, FIX-SVC-002 (Wave 5), FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014; the payments port row (W6-C3 Part 1) and, if approved, the price-of-record row (W6-C4); OD-W6-04, OD-W6-05, OD-W6-24 (the provider-call ADR, accepted first)
**Required reading:** Commerce Domain Specification sections 7, 8, 11, 13, 14, 15, 17 and 18; API and Contract Specification sections 8, 13, 14, 16 and 17; Initial Deployment Specification sections 7 and 41; `platform/adapters/README.md`; `platform/idempotency/README.md`; ADR-0010, ADR-0011, ADR-0012, ADR-0014; FIX-FUL-002 and FIX-SVC-002 records (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **DRAFT: the Wave 6 sequence is a PROPOSAL and the founder has not approved it.** On approval this draft moves to READY for planning, as the Wave 3 to Wave 5 drafts did. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W6-C1 and W6-C2, proposals). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Expose the payment, refund, dispute, payout and reconciliation commands and queries of specification sections 7 and 8, each authorized, policy-evaluated, idempotent and calling the provider only through the payments port, so the clients and the interim fallback can act on money without any path that sets a financial state directly.

## User / Actor

The homeowner who pays (OD-W6-18); the payee's contractor administrator and the technician (reads); staff through the interim fallback (OD-W6-08); system jobs.

## Preconditions

- Every dependency is DONE; the provider-call ADR is Accepted on `main`.
- OD-W6-04 is decided (where the approved amount is read from); OD-W6-05's fee shape is decided or the plan builds the general shape with no value.

## Primary Flow

1. Write the plan with the decision list of specification section 24 and the provider-call protocol of the ADR.
2. Implement `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization`, `CapturePayment`, `RefundPayment`, `RecordProviderEvent`, `OpenDispute`, `ResolveDispute`, `EvaluatePayoutEligibility`, `PlacePayoutHold`, `ReleasePayout`, `RecordPayoutStatus`, `ReconcilePayment`. `CreateMembership` and `CancelMembership` are out (W6-C7).
3. Implement `GetPayment`, `GetPaymentStatus`, `GetRefund`, `GetPayout`, `GetTechnicianEarnings`, `GetReconciliationStatus`, and the list queries added by amendment (outline A-5). `GetMembership` and `GetEntitlements` are out.
4. Read the approved amount from Service Execution's public query (deployment specification section 7, `getApprovedScopeVersion()`), never from a client; read holds and claims as the plan decides (outline A-6).
5. Mount the routes the API specification names (`GET /api/v1/payments/{id}`, `POST /api/v1/payments/{id}/authorize`, `POST /api/v1/payments/{id}/capture`, `GET /api/v1/technician/earnings`, `GET /api/v1/contractors/{id}/payouts`) and the staff routes the fallback needs; update `contracts/api/openapi.yaml`.

## Business Rules / Invariants

- Every externally mutating command is idempotent: the API idempotency key for the caller and a stable Fixora operation id passed to the provider (invariant 2; the ADR).
- An authorization amount equals the approved amount the server reads; a client never supplies an amount.
- An unknown provider outcome (`PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_INVALID_RESPONSE`) leaves the operation pending and creates a reconciliation item; it is never retried blindly (section 17; `platform/adapters`).
- Provider failure codes are translated to Commerce codes before they reach a client (`platform/adapters` README, "Failures").
- Fees and payee amounts are computed from one policy version and stored with it; no constant (section 14; OD-W6-05).
- Refunds, holds, releases and manual finance actions are audited (section 15) and need a staff sign-in within 15 minutes and two factors (ADR-0014, round 8).
- No captured or paid state is set without a provider-backed operation or reconciliation (invariant 6).

## Policy Decisions

The fee policy (OD-W6-05), the refund policy (OD-W6-06) and the payout release policy (OD-W6-07) are declared in code with parameters supplied by versions; none has a default value. With no active version the dependent command is refused with a stable code.

## Authorization

Server-side, under the role vocabulary of ADR-0012. The payer is the request's creator (OD-W6-18 placeholder); a contractor administrator reads only its own organization; staff money actions under the fallback only. Permission keys and their migration are set by the plan.

## API Contracts

The routes above; request and response DTOs carry amounts in the ADR's representation; card entry is the provider's (W6-C3), so no route accepts card data.

## Events Published

None (FIX-COM-004).

## Events Consumed

None (FIX-COM-004).

## Background Jobs

None (FIX-COM-004).

## Data Changes

Permission rows (an identity migration, as earlier waves); an operation-key table if FIX-COM-001 did not add it; set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification, the ADR and the FIX-FUL-002 and FIX-SVC-002 records. Payment credentials and provider secrets are never logged (section 18).

## Acceptance Criteria

- [ ] Each command is idempotent: a replay with the same key returns the prior result and calls the provider at most once.
- [ ] A provider timeout leaves the payment pending with a reconciliation item; a later read of the provider's state settles it.
- [ ] An amount supplied by a client is ignored or refused; the authorized amount equals the approved scope amount.
- [ ] Capture, refund and payout release are refused with no active fee, refund or release policy.
- [ ] A non-payer, another organization's administrator and a technician are refused with the non-participant answer.
- [ ] No route accepts or returns card data.

## Tests

Set by the plan, against the scripted fake of the payments port. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events, webhooks and jobs (FIX-COM-004).
- The concrete provider adapter (W6-C3 Part 2).
- Memberships (W6-C7); tax (OD-W6-10).
- The Operations workbench (FIX-OPSW-008, Wave 8).

## Open Decisions

OD-W6-03, OD-W6-04, OD-W6-05, OD-W6-06, OD-W6-07, OD-W6-08, OD-W6-18, OD-W6-24.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
