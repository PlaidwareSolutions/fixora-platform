# FIX-COM-002 - Commerce: command/query application layer

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 05 of 16 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Likely two parts (payment side; payout and reconciliation side); the plan decides.
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce, Service Execution (approved scope, read), Trust & Risk (policy and holds), Customer & Identity (payer and payee context)
**Client applications:** - (routes for Homeowner, Technician, Contractor and the interim fallback)
**Dependencies:** FIX-COM-001, FIX-COM-003, FIX-SVC-002 (Wave 5), FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014; FIX-COM-006 (Part 1), FIX-SVC-006; OD-W6-04, OD-W6-05, OD-W6-24 (the provider-call ADR, accepted first)
**Required reading:** Commerce Domain Specification sections 7, 8, 11, 13, 14, 15, 17 and 18; API and Contract Specification sections 8, 13, 14, 16 and 17; Initial Deployment Specification sections 7 and 41; `platform/adapters/README.md`; `platform/idempotency/README.md`; ADR-0010, ADR-0011, ADR-0012, ADR-0014; FIX-FUL-002 and FIX-SVC-002 records (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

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

The routes above; request and response DTOs carry amounts in the ADR's representation; card entry is the provider's (FIX-COM-006), so no route accepts card data.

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

- [x] Each command is idempotent: a replay with the same key returns the prior result and calls the provider at most once.
- [x] A provider timeout leaves the payment pending with a reconciliation item; a later read of the provider's state settles it.
- [x] An amount supplied by a client is ignored or refused; the authorized amount equals the approved scope amount.
- [x] Capture, refund and payout release are refused with no active fee, refund or release policy.
- [x] A non-payer, another organization's administrator and a technician are refused with the non-participant answer.
- [x] No route accepts or returns card data.

## Hand-off from FIX-COM-003 (2026-11-25)

Acceptance items added by the FIX-COM-003 review (`docs/implementation/FIX-COM-003-plan.md`, sections 4 and 8). They add to the criteria above; nothing above is changed.

- [x] Every route authorizes its actor (the non-participant answer) before calling a FIX-COM-003 rule: the rules check their own actor before the state, but no state may be revealed to an actor the route refuses.
- [x] Each command reads the root, then its children, in one transaction; saves the change the rule minted (the save compares the change's own version, the root version read); then writes each child under the version the save returned (FIX-COM-003 D-22).
- [ ] Any refusal on a provider path (`details.reconciliation_required` true) records the provider fact and opens a reconciliation item; it is never retried as if it had succeeded (OD-W6-25, OD-W6-24). An `ALREADY_APPLIED` outcome (the same fact delivered again) is acknowledged with nothing written and no reconciliation item.
- [x] A `VERSION_CONFLICT` or `COMMERCE_WRITE_CONFLICT` on a provider path (the from-state one carries `details.conflict: 'STATE_CHANGED'`) re-reads and re-runs the rule, or opens a reconciliation item; the provider fact is never dropped (second review m-3).
- [x] Every confirmation passes Fixora's clock as `appliedAt`; the provider's time is never compared with Fixora's (FIX-COM-003 D-26).
- [x] At most one live payment per work order holds under concurrency: migration `0055` has only the non-unique `payments_work_order_idx`, so a partial unique index on `payments (work_order_id) WHERE state <> 'AUTH_FAILED'` or a work-order lock, with a racing-creation test (FIX-COM-003 D-2, D-13).
- [x] The payout release rule (OD-W6-07) is read as a versioned governed configuration and passed to the eligibility rule; with none, nothing is eligible; each eligibility fact the command cannot read is passed as unknown (`null`).

## Hand-off from FIX-SVC-006 (2026-11-25)

Acceptance items added by the FIX-SVC-006 review (`docs/implementation/FIX-SVC-006-plan.md`, section 6). They add to the criteria above; nothing above is changed.

- [x] Declare a port in Commerce's own vocabulary over Service Execution's facade read `GetApprovedScopeVersion` (`createServiceExecutionFacade(...).getApprovedScopeVersion(workOrderId)`, exported from `@fixora/domain-service-execution`; manifest port on `service-execution GetApprovedScopeVersion`, kind `query`), composed in `apps/api` on the decision pool (ADR-0011 S2, P1).
- [x] Pass `approvedPrice = { scopeVersionId: current.scopeVersionId, amount: current.price.total }` (the `Money` as returned, never re-parsed) to `requestAuthorization`, `confirmAuthorization`, the adjustment operations and `requestCapture`.
- [x] Refuse with a stable code, and never read as zero: an unknown work order, `current: null` (no confirmed scope), `current.price: null` (a version recorded without a price, OD-SVC-006-02) and `changePending: true` (a proposal's price is not approved).
- [x] Never call the read inside a Commerce transaction: it opens its own (ADR-0011 T2; review lesson 8).
  - Lead ruling, 2026-12-24 (plan D-7): this means never inside Commerce's own `tx`. The read may run while the route's request transaction is open, on the decision pool and in a transaction of its own (ADR-0011 T2, P1).
- [x] The payment authorization is the homeowner's approval of the FIRST price: only the request's creator may give it, with a recent sign-in (founder round 18, OD-W6-18 option A), and it is bound to the scope version id it was given for; Service Execution has no separate approval of the first confirmed scope (FIX-SVC-006 D-6).

## Tests

Set by the plan, against the scripted fake of the payments port. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events, webhooks and jobs (FIX-COM-004).
- The concrete provider adapter (FIX-COM-006 Part 2).
- Memberships (W6-C7); tax (OD-W6-10).
- The Operations workbench (FIX-OPSW-008, Wave 8).

## Open Decisions

OD-W6-03, OD-W6-04, OD-W6-05, OD-W6-06, OD-W6-07, OD-W6-08, OD-W6-18, OD-W6-24.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Hand-off from FIX-COM-006 (2026-11-25, second review)

Acceptance items added by the FIX-COM-006 Part 1 reviews (`docs/implementation/FIX-COM-006-plan.md`, section 11; ADR-0019, accepted by the owner on 2026-11-25). They add to the criteria above.

- [x] Every provider call goes through `callPaymentProvider` of `@fixora/platform-payments`, **never inside the command's own transaction** (it refuses there: `isInsideTransaction` of `@fixora/platform-database`); a source scan of this domain's `application/` holds that no call sits inside a `database.transaction` callback.
- [x] Before calling, the command records its intent, the operation id it will send, in its own transaction (`commerce.aggregate_operations`, FIX-COM-001 D-16), and uses that same id as the provider call's operation id (ADR-0019 PC-1, PC-4); every confirmation passes it as `askedUnder` (second review Maj2), so a fact whose recorded ask names another operation is refused (`RECORDED_ASK_MISMATCH`).
- [x] The command applies the call's fact in its own later transaction; after a crash between the completion and that transaction, `readPaymentCall` returns the same result (PC-8).
- [x] A fact with `needsConfirmation` (a read or a webhook that settled a lost answer; PC-5a option B) is applied only with an operator passed as the operation's `confirmer`; it otherwise opens a reconciliation item.
- [ ] `MISMATCH`, `IN_PROGRESS`, `RECONCILE`, a `conflict` result, `UNRESOLVED`, `NOT_RESOLVABLE` and a `HELD` fact each map to a stable code and, where the provider may have acted, a reconciliation item; nothing is retried blindly.
- [x] **Who may confirm (ADR-0019 PC-5a option B; FIX-COM-006 third review Maj4).** The `confirmer` of a fact that settles a lost answer, on payments and payouts alike, is Fixora staff with a recent step-up sign-in (ADR-0014: two factors within 15 minutes), never the payer and never a member of the payee organization (the contractor company being paid). The domain rules already refuse a job and the payer; the staff, step-up and payee-membership checks need the Customer & Identity and Supply reads that only the application layer makes, so they are this requirement's (with FIX-COM-005's matrix). The persisted audit row and transition record store `confirmedByUserId`.
  - Lead ruling, 2026-12-24 (plan, completion evidence, row 24): the audit row is the durable record of who confirmed; the transition record holds it in memory only, and no table is added. The engineering lead's reading of the box, a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; the part-owner may overrule it.

## Hand-off from FIX-COM-006 (2026-11-25, final check)

- [x] **The ask of a refund.** `askedUnder` for a refund's completion comes from that refund's own `commerce.aggregate_operations` record (the operation id the `RefundPayment` command recorded before calling the provider); the rules do not tie a `refundId` to an operation id themselves.
- [ ] **A confirmation refused after an applied decline.** When a declining webhook was applied and the provider's own answer then confirms (or the other way round), the call record reports `conflict: true` and the rules refuse the second fact; that refusal becomes a reconciliation item, never a retry.

