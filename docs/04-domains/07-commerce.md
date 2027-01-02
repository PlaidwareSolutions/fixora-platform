# FIXORA

# Domain 7: Commerce

## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Two files, one document (2026-12-30):** this file and [`07-commerce-amendments-1.md`](07-commerce-amendments-1.md) together are the Commerce domain document, with the same authority. Some amendments of 2026-11-24 to 2026-12-25 stand there word for word, because this file had come close to its size limit. Every one of them keeps its heading and a link here, and is as much in force as the text in this file. New amendments are added at the end of this file.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---

# 1. Mission and Boundary

Own Fixora's financial ledger/projection for customer payments, authorizations, captures, fees, refunds, disputes, payouts, reconciliation, memberships and entitlements.

**Owning PostgreSQL schema:** `commerce`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `commerce` tables directly.

# 2. Responsibilities

The domain MUST:

- Maintain authoritative state for the entities listed below.
- Expose explicit commands and queries.
- Validate actor authorization and domain invariants.
- Invoke versioned policy where policy applies.
- Write canonical events through the transactional outbox for material state changes.
- Generate audit records for sensitive/manual/high-impact actions.
- Remain independent of client technology.
- Support later service extraction without redefining ownership.

# 3. Owned Entities

| Entity | Schema | Ownership |
|---|---|---|
| `Payment` | `commerce` | Authoritative domain entity |
| `PaymentAuthorization` | `commerce` | Authoritative domain entity |
| `PaymentCapture` | `commerce` | Authoritative domain entity |
| `PlatformFee` | `commerce` | Authoritative domain entity |
| `TechnicianAmount` | `commerce` | Authoritative domain entity |
| `Refund` | `commerce` | Authoritative domain entity |
| `Dispute` | `commerce` | Authoritative domain entity |
| `Payout` | `commerce` | Authoritative domain entity |
| `PayoutAdjustment` | `commerce` | Authoritative domain entity |
| `ReconciliationItem` | `commerce` | Authoritative domain entity |
| `Subscription` | `commerce` | Authoritative domain entity |
| `Membership` | `commerce` | Authoritative domain entity |
| `Entitlement` | `commerce` | Authoritative domain entity |
| `ProviderEvent` | `commerce` | Authoritative domain entity |
| `CustomerPaymentProfileReference` | `commerce` | Authoritative domain entity |

The Data Architecture Specification defines exact columns, keys, indexes and cross-domain reference conventions.

# 4. Aggregate Guidance

Claude SHOULD organize repositories around transactional aggregates rather than one repository per table.

Guidance:

- Keep aggregate transactions inside this domain.
- Load only data required to enforce the command's invariants.
- Cross-domain context comes through public interfaces or approved projections.
- Do not construct distributed aggregates across schemas.
- Version concurrency-sensitive aggregates.

# 5. State Machines

```text
Payment:
CREATED -> AUTHORIZATION_PENDING -> AUTHORIZED -> CAPTURE_PENDING -> CAPTURED
                         \-> AUTH_FAILED
CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED
         -> DISPUTED
AUTHORIZED -> VOID_PENDING -> VOIDED
CAPTURE_PENDING -> VOID_PENDING
VOID_PENDING -> AUTHORIZED
VOID_PENDING -> CAPTURE_PENDING
VOID_PENDING -> CAPTURED
AUTHORIZED -> CAPTURED
AUTHORIZATION_PENDING -> CAPTURED
AUTH_FAILED -> CAPTURED
CAPTURE_PENDING -> AUTHORIZED
PARTIALLY_REFUNDED -> DISPUTED

Payout:
NOT_ELIGIBLE -> ELIGIBLE -> HOLD -> RELEASE_PENDING -> RELEASED -> PAID
                                      \-> FAILED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Provider is authoritative for provider settlement facts; Fixora ledger/projection is authoritative for Fixora financial workflow.
2. Every externally mutating operation is idempotent.
3. Provider webhook IDs are deduplicated before processing.
4. Financial state is separate from service state.
5. Payout eligibility respects completion/signoff, dispute/claim, risk hold and payee status.
6. No client or Ops UI can directly set captured/paid states without provider-backed operation/reconciliation.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreatePayment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AuthorizePayment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AdjustAuthorization` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CapturePayment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RefundPayment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordProviderEvent` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `OpenDispute` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ResolveDispute` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `EvaluatePayoutEligibility` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `PlacePayoutHold` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ReleasePayout` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordPayoutStatus` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ReconcilePayment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateMembership` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CancelMembership` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

Each command handler follows:

```text
authenticate actor
  -> authorize resource/action
  -> load aggregate
  -> validate expected version/idempotency
  -> evaluate applicable policy
  -> validate domain invariants
  -> mutate aggregate
  -> persist state + outbox in one transaction
  -> return stable result/error
```

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetPayment` | Query | Authorized projection/aggregate read |
| `GetPaymentStatus` | Query | Authorized projection/aggregate read |
| `GetRefund` | Query | Authorized projection/aggregate read |
| `GetPayout` | Query | Authorized projection/aggregate read |
| `GetTechnicianEarnings` | Query | Authorized projection/aggregate read |
| `GetReconciliationStatus` | Query | Authorized projection/aggregate read |
| `GetMembership` | Query | Authorized projection/aggregate read |
| `GetEntitlements` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `PAYMENT_CREATED` | v1 | Published after authoritative state change where applicable |
| `PAYMENT_AUTHORIZED` | v1 | Published after authoritative state change where applicable |
| `PAYMENT_AUTHORIZATION_FAILED` | v1 | Published after authoritative state change where applicable |
| `PAYMENT_CAPTURED` | v1 | Published after authoritative state change where applicable |
| `PAYMENT_CAPTURE_FAILED` | v1 | Published after authoritative state change where applicable |
| `REFUND_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `REFUND_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `DISPUTE_OPENED` | v1 | Published after authoritative state change where applicable |
| `DISPUTE_RESOLVED` | v1 | Published after authoritative state change where applicable |
| `PAYOUT_ELIGIBLE` | v1 | Published after authoritative state change where applicable |
| `PAYOUT_HELD` | v1 | Published after authoritative state change where applicable |
| `PAYOUT_RELEASED` | v1 | Published after authoritative state change where applicable |
| `PAYOUT_PAID` | v1 | Published after authoritative state change where applicable |
| `PAYOUT_FAILED` | v1 | Published after authoritative state change where applicable |
| `RECONCILIATION_EXCEPTION_CREATED` | v1 | Published after authoritative state change where applicable |
| `MEMBERSHIP_ACTIVATED` | v1 | Published after authoritative state change where applicable |
| `MEMBERSHIP_CANCELLED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `SCOPE_CONFIRMED`
- `SCOPE_CHANGE_APPROVED`
- `WORK_COMPLETED`
- `CUSTOMER_SIGNED_OFF`
- `CLAIM_OPENED`
- `CLAIM_CLOSED`
- `ELIGIBILITY_BLOCK_CREATED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Service Execution for approved scope/completion/signoff.
- Trust & Risk for holds/claims.
- Payment/payout provider adapters.
- Identity for payer/payee context.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `commerce`.

Rules:

- Repository implementations live inside this domain.
- Other domains do not import these repositories.
- Use globally unique IDs for externally referenced records.
- Add `created_at`, `updated_at` where appropriate.
- Use explicit business timestamps.
- Use immutable/version records for historically significant decisions.
- Avoid universal soft-delete.
- Cross-domain IDs are references, not ownership.
- Index state/time/foreign-reference fields used by operational queries.

# 13. Concurrency and Idempotency

Commands that can be retried externally MUST accept/use an idempotency key or stable operation ID.

Concurrency-sensitive transitions MUST use one or more of:

- Aggregate version check.
- Unique constraint.
- Row-level lock.
- Compare-and-set update.
- Idempotency record.

A retry MUST return the prior committed result where safe rather than duplicate side effects.

# 14. Policy Integration

Policy evaluation is explicit and versioned.

A policy decision record SHOULD retain:

```text
policy_name
policy_version
subject/context references
decision
reason_codes
evaluated_at
```

Domain code MUST NOT scatter business/risk thresholds as ungoverned constants.

# 15. Audit Requirements

Audit material actions including:

- Privileged/manual actions.
- State overrides.
- Approvals/rejections.
- Access/eligibility/financial/risk changes where relevant.
- Policy-driven blocks and exceptions.

Audit payloads summarize change without copying unnecessary sensitive content.

# 16. Background Jobs

- `ProcessProviderWebhook`
- `ReconcilePayments`
- `EvaluatePayouts`
- `ReleaseEligiblePayouts`
- `RetryFailedPayout`
- `SubscriptionRenewalProjection`
- `ComparePayouts` (amendment 2026-12-30, a payout that the provider never reported)
- `WatchCardHolds` (amendment 2026-12-31, a card hold that ends before it is charged)

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Financial ambiguity fails closed and creates reconciliation/Ops case. Never infer success from timeout.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

PCI-sensitive data should remain with provider where possible. Never log payment credentials. Audit refunds, holds, releases and manual finance actions.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=commerce
operation
request_id
correlation_id
causation_id
actor_id
market_id
aggregate_type
aggregate_id
duration_ms
result
error_code
```

Domain health metrics SHOULD include state-machine backlog, command failures, event/outbox lag and business exceptions.

# 20. Operations Integration

Automation failure that requires human resolution creates or links an `OpsCase`.

Operations may invoke approved commands but MUST NOT directly edit `commerce` tables.

# 21. Client Mapping

The Homeowner, Technician, Operations, Contractor and Management clients consume this domain only through API/query contracts appropriate to their authorization.

No client receives repository or database semantics.

# 22. Testing Requirements

Minimum:

- State transition unit tests.
- Invariant tests.
- Authorization negative tests.
- Policy version tests.
- Idempotency tests.
- Concurrency tests for exclusive transitions.
- Repository integration tests.
- Outbox atomicity tests.
- Consumer duplicate-delivery tests.
- Failure/retry tests.
- API contract tests.

# 23. Service Extraction Readiness

Strong early extraction candidate due to financial risk, provider integrations, security and independent release requirements.

Before extraction, an ADR MUST show evidence for scale, isolation, security/compliance, team ownership, technology specialization, release independence, stable data boundary or regional need.

# 24. Claude Build Rules

Before changing this domain Claude MUST identify:

```text
aggregate
command/query
state transition
invariants
authorization
policy
persistence owner
sync dependencies
published events
consumed events
idempotency
audit
failure behavior
tests
```

Claude MUST NOT add a cross-domain repository import to make implementation easier.

# 25. Initial Definition of Done

The domain foundation is complete when:

1. Domain manifest exists.
2. Schema migrations exist.
3. Aggregate/repository interfaces exist.
4. Commands and queries use explicit DTOs.
5. State transitions are tested.
6. Canonical events are registered.
7. Outbox integration works.
8. Authorization/policy hooks exist.
9. Audit requirements are implemented.
10. Idempotency/concurrency behavior is tested.
11. Ops fallback exists for material automation failure.
12. Architecture dependency tests pass.

# Amendment 2026-11-24: FIX-COM-001 (FD-11: the payee is the contractor company)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-24-fix-com-001-fd-11-the-payee-is-the-contractor-company).

# Amendment 2026-11-24: FIX-COM-003 (the state machines as built; outline A-1 and A-2)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-24-fix-com-003-the-state-machines-as-built-outline-a-1-and-a-2).

# Amendment 2026-11-25: FIX-COM-006 Part 1 (the provider-call protocol, sections 13 and 17; correction W6-C8)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-25-fix-com-006-part-1-the-provider-call-protocol-sections-13-and-17-correction-w6-c8).

# Amendment 2026-11-27: FIX-COM-002 Part 1 (the payment-side commands; sections 7, 8, 11, 13 and 14; correction W6-C8)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-27-fix-com-002-part-1-the-payment-side-commands-sections-7-8-11-13-and-14-correction-w6-c8).

# Amendment 2026-11-27: FIX-COM-004 Part 1 (events, consumers and the intent sweep; sections 9, 10, 15, 16 and 20; correction W6-C8)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-27-fix-com-004-part-1-events-consumers-and-the-intent-sweep-sections-9-10-15-16-and-20-correction-w6-c8).

# Amendment 2026-11-28: FIX-COM-004 Part 2 (the provider webhook recorder; sections 16 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-28-fix-com-004-part-2-the-provider-webhook-recorder-sections-16-and-17).

# Amendment 2026-11-29: FIX-RISK-009 withdrawal, Part A (`CLAIM_CLOSED` version 2 consumed; section 10)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-29-fix-risk-009-withdrawal-part-a-claim_closed-version-2-consumed-section-10).

# Amendment 2026-11-29: G-COM-DEL-1, reporting half (the held report in the account-deletion run; section 10)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-11-29-g-com-del-1-reporting-half-the-held-report-in-the-account-deletion-run-section-10).

# Amendment 2026-12-01: FIX-COM-002 Part 2 (a person closes the reconciliation loop; sections 7, 15 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-01-fix-com-002-part-2-a-person-closes-the-reconciliation-loop-sections-7-15-and-17).

# Amendment 2026-12-01: FIX-COM-004 Part 3 (the provider-calling half of `ReconcilePayments`; sections 16, 17 and 20)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-01-fix-com-004-part-3-the-provider-calling-half-of-reconcilepayments-sections-16-17-and-20).

# Amendment 2026-12-01: FIX-COM-002 Part 3 (payout evaluation and person-initiated release; sections 7, 8, 9, 14, 15 and 20)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-01-fix-com-002-part-3-payout-evaluation-and-person-initiated-release-sections-7-8-9-14-15-and-20).

# Amendment 2026-12-01: FIX-TECH-013 (`GetTechnicianEarnings`)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-01-fix-tech-013-gettechnicianearnings).

# Amendment 2026-12-01: FIX-CON-010 (`GetContractorPayouts`)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-01-fix-con-010-getcontractorpayouts).

# Amendment 2026-12-01: G-COM-002-1 (`PreparePaymentEntry`, the payer's card entry; sections 7, 15, 18 and 20)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-01-g-com-002-1-preparepaymententry-the-payers-card-entry-sections-7-15-18-and-20).

# Amendment 2026-12-02: FIX-COM-002 Part 4 (payout creation after a confirmed capture; sections 7, 11, 14 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-02-fix-com-002-part-4-payout-creation-after-a-confirmed-capture-sections-7-11-14-and-15).

# Amendment 2026-12-02: FIX-COM-002 Part 5 (a payout fact from a webhook; sections 7, 9 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-02-fix-com-002-part-5-a-payout-fact-from-a-webhook-sections-7-9-and-15).

# Amendment 2026-12-02: FIX-COM-002 Parts 6 to 8 (payout release reconciliation; sections 7, 9, 14 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-02-fix-com-002-parts-6-to-8-payout-release-reconciliation-sections-7-9-14-and-15).

# Amendment 2026-12-02: FIX-COM-002 Part 9 (the `EvaluatePayouts` job; section 14)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-02-fix-com-002-part-9-the-evaluatepayouts-job-section-14).

# Amendment 2026-12-02: a failed payout and its retry (owner decision; sections 5, 7, 9 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-02-a-failed-payout-and-its-retry-owner-decision-sections-5-7-9-and-15).

# Amendment 2026-12-02: a staff member starts a payee's provider onboarding (owner decision; sections 7 and 15)

Recorded on the owner's decision of 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 3: G-COM-002-7, OD-W6-21 option A confirmed) and `docs/implementation/FIX-COM-002-plan.md`, decisions P11-D1 to P11-D8. The text above is unchanged; this amendment adds to it.

- **Section 7, Command contract.** `StartPayeeOnboarding` (Mutation): a staff member with two factors within 15 minutes names a contractor company (the payee, FD-11) and gives a reason. The company is read from Marketplace Supply. Its account at the payment provider is created once, under an ask recorded before the call (ADR-0019 PC-1, PC-4), and its reference is recorded as the payee's provider reference: the payee is active from then on. The answer is the provider's hosted onboarding address with its validity, which the staff member passes to the company. Route `POST /api/v1/manage/payees/{organizationId}/onboarding`, permission `payee.onboard`. It moves no aggregate through a state machine and publishes no event.
- **The hosted address is never stored, logged or audited.** A request answered from the provider-call record carries none.
- **Two first requests at once (added 2026-12-30).** Requests for one company look for and record the ask one after the other, before anything else is read. The second one goes on with the open ask under the same operation id, or reads that the company has its account (`COMMERCE_PAYEE_ALREADY_ONBOARDED`). So no second account is asked for. `PreparePaymentEntry` does the same for a payer's customer reference at a company.
- **An older request still open beside a recorded reference (added 2026-12-30).** An older version of the server, also one that runs beside the new one during a release, can leave this. The recorded reference stays: the company is answered `COMMERCE_PAYEE_ALREADY_ONBOARDED`, the payer goes on to the card with the recorded customer. The older ask is ended and never sent (`NOT_APPLIED` when the provider took none of its attempts, otherwise `RECORDED`), except while its call may still be answered: then its own request ends it. If the provider made a second account or customer, or nobody knows, staff get one `CONFIRMATION_REQUIRED` item about it, unless they have an item about that ask already. This item holds back neither a card nor a new setup address, and staff close it as any other. The setup address of a second account is never answered.
- **Closing the item of such an older request (added 2026-12-30).** When a customer reference or an account is recorded already and no answer is expected any more, closing the request's open item (`resolveReconciliationItem`, `resolveUnmatchedReconciliationItem`) ends the request in the same step, by the same rule; nobody has to start a card entry or a setup for that. While its call may still be answered, closing is refused with a reason of its own (`ANSWER_EXPECTED`): try again later. An item about a customer record never stands in for the one that tells of a reported charge of an ended payment; where only it is left, it stays (`REQUEST_STUCK`) until a read at the provider opens an item of its own. Staff read `record_held` on such an item: nothing waits for the request, and it is neither looked for nor sent again.
- **An item about a customer record says nothing about money (added 2026-12-30).** It names the payment it was first asked for. Of the kinds `CONFIRMATION_REQUIRED`, `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_ANSWER_CONFLICT`, it does not hold back another try of a declined charge or refund, no confirmation of a charge closes it, and it does not take the place of an item that tells of the payment's hold or charge. `PROVIDER_CALL_MISMATCH` still does all of that: the request that went out under this number may have been about money.
- **Refusals.** A company that is not a contractor company; a company whose reference is recorded; an earlier request whose outcome is unclear (nothing is sent again until a person settles it); no payout provider composed.
- **Section 15.** `payee.onboarding.ask` (with the reason), `payee.onboarding.record`, `payee.onboarding.close`: the company, the provider label, the operation id and the resolution. No provider reference and no address.
- **Not decided.** A contractor's own onboarding screen; a new hosted address for a company that has its account; reading the payee's status at the provider before a payout is evaluated.

# Amendment 2026-12-02: disputes are recorded from the provider's reports and handled by staff (owner decision; sections 7, 9, 15 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-02-disputes-are-recorded-from-the-providers-reports-and-handled-by-staff-owner-decision-sections-7-9-15-and-17).

# Amendment 2026-12-24: every capture carries a reason (G-COM-005-1; sections 7 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-every-capture-carries-a-reason-g-com-005-1-sections-7-and-15).

# Amendment 2026-12-24: a dispute reported before its capture (G-COM-005-2)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-dispute-reported-before-its-capture-g-com-005-2).

# Amendment 2026-12-24: a payout the provider never reported on (G-COM-002-10; sections 7, 14 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-payout-the-provider-never-reported-on-g-com-002-10-sections-7-14-and-15).

# Amendment 2026-12-24: a claim Commerce never heard of still holds the payout (G-COM-004-3; sections 6 and 11)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-claim-commerce-never-heard-of-still-holds-the-payout-g-com-004-3-sections-6-and-11).

# Amendment 2026-12-24: the payout after a dispute has ended (G-COM-005-2; sections 5 and 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-the-payout-after-a-dispute-has-ended-g-com-005-2-sections-5-and-7).

# Amendment 2026-12-24: what staff can read about a payment (FIX-OPSW-008; section 8)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-what-staff-can-read-about-a-payment-fix-opsw-008-section-8).

# Amendment 2026-12-24: a provider report that matches no payment (G-COM-004-9, G-COM-005-7; sections 7, 9, 16 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-provider-report-that-matches-no-payment-g-com-004-9-g-com-005-7-sections-7-9-16-and-17).

# Amendment 2026-12-24: two people for a disputed payout (G-COM-005-4; sections 7 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-two-people-for-a-disputed-payout-g-com-005-4-sections-7-and-15).

# Amendment 2026-12-24: old operation keys expire (FIX-COM-004 Part 4; section 14)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-old-operation-keys-expire-fix-com-004-part-4-section-14).

# Amendment 2026-12-24: a declined charge may be tried again (OD-COM-003-03; sections 5, 7, 9, 15 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-declined-charge-may-be-tried-again-od-com-003-03-sections-5-7-9-15-and-17).

# Amendment 2026-12-24: a stuck payout stays visible (G-COM-005-9; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-stuck-payout-stays-visible-g-com-005-9-section-7).

# Amendment 2026-12-24: a person reads a stuck payout at the provider (G-COM-005-9; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-person-reads-a-stuck-payout-at-the-provider-g-com-005-9-section-7).

# Amendment 2026-12-24: a second person sends a stuck payout again (G-COM-005-9; sections 7 and 14)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-second-person-sends-a-stuck-payout-again-g-com-005-9-sections-7-and-14).

# Amendment 2026-12-24: a payout answer that contradicts an applied report (FIX-COM-002 Part 14; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-payout-answer-that-contradicts-an-applied-report-fix-com-002-part-14-section-7).

# Amendment 2026-12-24: an unclear customer-record or onboarding request reaches a person (G-COM-002-9, G-COM-002-11 b; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-an-unclear-customer-record-or-onboarding-request-reaches-a-person-g-com-002-9-g-com-002-11-b-section-7).

# Amendment 2026-12-24: a declined refund may be sent again (OD-COM-003-03; sections 5, 7, 8, 9, 15 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-declined-refund-may-be-sent-again-od-com-003-03-sections-5-7-8-9-15-and-17).

# Amendment 2026-12-24: no second hold, raise or refund while the first may still succeed (G-COM-002-14; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-no-second-hold-raise-or-refund-while-the-first-may-still-succeed-g-com-002-14-section-7).

# Amendment 2026-12-25: a payout is retried only once the earlier one is settled (G-COM-002-19, OD-COM-002-04; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-25-a-payout-is-retried-only-once-the-earlier-one-is-settled-g-com-002-19-od-com-002-04-section-7).

# Amendment 2026-12-25: a payout report without a request is recognised by its payout (G-COM-002-20, part 1; sections 7 and 17)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-25-a-payout-report-without-a-request-is-recognised-by-its-payout-g-com-002-20-part-1-sections-7-and-17).

# Amendment 2026-12-24: a fee that could not be read is read again (G-COM-005-9, rule E; section 14)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-fee-that-could-not-be-read-is-read-again-g-com-005-9-rule-e-section-14).

# Amendment 2026-12-25: a charge whose amount differs is read again on request (G-COM-005-9; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-25-a-charge-whose-amount-differs-is-read-again-on-request-g-com-005-9-section-7).

# Amendment 2026-12-24: a hold the provider did not take (G-COM-002-2; sections 5 and 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-hold-the-provider-did-not-take-g-com-002-2-sections-5-and-7).

# Amendment 2026-12-24: disputes that the reports cannot settle (G-COM-005-5, G-COM-005-8; sections 5, 7, 8 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-disputes-that-the-reports-cannot-settle-g-com-005-5-g-com-005-8-sections-5-7-8-and-15).

# Amendment 2026-12-24: starting a refused or withheld payout again (G-COM-005-9, rules C and D; section 7)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-starting-a-refused-or-withheld-payout-again-g-com-005-9-rules-c-and-d-section-7).

# Amendment 2026-12-24: a payout evaluation that keeps failing reaches a person (FIX-COM-004; section 14)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-payout-evaluation-that-keeps-failing-reaches-a-person-fix-com-004-section-14).

# Amendment 2026-12-24: an answer nobody compared is found again (G-COM-002-13; sections 7 and 16)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-an-answer-nobody-compared-is-found-again-g-com-002-13-sections-7-and-16).

# Amendment 2026-12-24: a staff member settles an unclear customer record (G-COM-002-9; sections 7 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-staff-member-settles-an-unclear-customer-record-g-com-002-9-sections-7-and-15).

# Amendment 2026-12-24: a staff member settles an unclear company account (G-COM-002-11 b; sections 7, 8, 14 and 15)

In force, text unchanged, in [part 1 of the amendments](07-commerce-amendments-1.md#amendment-2026-12-24-a-staff-member-settles-an-unclear-company-account-g-com-002-11-b-sections-7-8-14-and-15).

# Amendment 2026-12-24: a refund that was paid although its request was closed (G-COM-005-13; sections 7, 8 and 15)

**Status: in force for test money only; looked at again before live keys.** The recommended options, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`). Recorded on ADR-0019 PC-5, second amendment of 2026-12-24. Implementation record: `docs/implementation/FIX-COM-005-plan.md`.

- **Section 7: `ReconcilePayment` also serves a refund whose request was closed without a result.** `READ` keeps what the provider's own record shows for exactly that refund and moves nothing. `CONFIRM` names that read (`provider_read_id`) and records the refund as paid; the payment moves as for any completed refund. Nobody types a result.
- **Refused** (`COMMERCE_RECONCILIATION_NOT_APPLICABLE`): `OPEN` while the call's own answer may still come; `NOTHING_TO_CONFIRM` when nothing was read, or the read did not show it paid; `READ_REPLACED` when a newer read exists; `REPORT_DISAGREES` when a provider report, or the call's own answer, stands against the read (another amount or another refund), also after its alert was closed; `SECOND_PERSON_NEEDED` for whoever closed an alert about conflicting answers on this refund; `RESOLVED` once it is recorded.
- **Who.** One staff member, as for every `ReconcilePayment`: two factors within 15 minutes, a reason, never the payer, never a member of the payee company. Since 2026-12-25 this holds for every `READ` too, not only for `CONFIRM`: what a `READ` shows holds back other refunds. (Since 2026-12-29 a `READ` sends nothing at all.)
- **Until it is recorded.** While the latest read that found anything says paid, no other refund of that payment is asked for or sent (`COMMERCE_PRECONDITION_NOT_MET`, `EARLIER_REQUEST_UNDECIDED`), because the money may have moved. A read that shows it as not paid lifts this.
- **A refund shown as paid is not sent again.** `RetryDeclinedRefund` is refused (`REFUND_REPORTED_PAID`), when staff ask and in the claim. If the refund was replaced already, the read makes it count again and the new one is not sent. This settles the first case that the declined-refund amendment left open; the withdrawal below settles the second, a new refund that was not sent.
- **One refund at the provider is one refund here.** A confirmation is refused when another refund of the payment already holds that reference (`PROVIDER_REFERENCE_MISMATCH`).
- **Alerts.** A read that shows the refund as paid opens `CONFIRMATION_REQUIRED`, unless that alert or one about conflicting answers is open. The read and its alert are saved together, or neither is. The last such alert cannot be closed by hand (`CONFIRMATION_WAITING`). The confirmation closes every open item about that request, an open alert about conflicting answers included: the provider's record is the answer to them.
- **Later reports, and the call's own late answer.** One that says the same changes nothing. One that says otherwise moves nothing and opens an alert.
- **Section 8.** `getPaymentAsStaff` shows the latest read of each refund request (`provider_read`).
- **Section 15.** `payment.reconcile.read` records who asked and why, `payment.reconcile.read-result` what the provider's record said, and `payment.reconcile.confirm` who confirmed which read.
- **Not covered.** A refund shown as not paid stays with a person. A charge that worked but reads as declined is the next amendment.

# Amendment 2026-12-24: a charge that worked although its attempt reads declined or unknown (G-COM-005-12; sections 7, 8 and 15)

**Status: in force for test money only; looked at again before live keys.** The recommended options, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`). Recorded on ADR-0019 PC-5, third amendment of 2026-12-24, and ADR-0021 SC-7. Implementation record: `docs/implementation/FIX-COM-005-plan.md`.

- **Section 7: `ReconcilePayment` also serves the last request to charge that was sent, while the payment waits for its charge.** `READ` keeps what the provider shows about the hold and moves nothing. `CONFIRM` names that read (`provider_read_id`) and records the charge of exactly the held amount; the payment moves to `CAPTURED` as for any charge. A request whose answer was lost is closed as applied; a closed one keeps its resolution.
- **Refused** as in the amendment above. Reports about, and own answers to, every request to charge this payment count. In addition an earlier request answers `RESOLVED`, because the last one speaks for all of them, and `OPEN` while another request to charge is still open. Without a named read, a lost charge is refused as `OPEN`, as before.
- **Different fees (`FEES_DIFFER`, added 2026-12-25).** A second try reads the fee rule again. The hold shows that it was charged, not by which try, so when the tries that were sent carried different platform fees nobody can record the charge: the contractor's share would be a guess. The payment stays `CAPTURE_PENDING`, its item stays open, and the card is not asked again (register G-COM-005-21). A newer version of the rule with the same rate is not a different fee. A try that was never sent does not count. **Changed 2026-12-29 (recommended option under the part-owner's standing instruction, test money only):** the read also keeps the platform fee that the provider's record names on the charge. When a try that was sent for the charged amount asked for exactly that fee, its rule splits the charge. A named fee that no such try asked for refuses with `FEES_DIFFER`, also when every try was sent at the same rate. When the record names none, the charge is recorded if every try was sent at the same rate, and `FEES_DIFFER` stands otherwise. **Changed 2026-12-30 (same standing instruction, test money only):** where `FEES_DIFFER` stood, two people can record the charge itself. The read is kept with who asked for it, and another person confirms it (point 4b of the amendment of 2026-12-28); the one who asked gets `SECOND_PERSON_NEEDED`. The charge is recorded with no fee, so no payout follows and the company's pay waits (G-COM-005-16). A charge that staff had decided for an unfinished job, made as decided, keeps its decision; staff read it as decided also when its request had been said to take nothing and a newer proposal was written. The same holds when one person confirms such a charge with its fee: the newer proposal ends, and the homeowner and the company are told of the decision that was charged. A charge of another amount, or one of another request that the number had carried, ends the decision. `FEES_DIFFER` remains for a read that no person asked for, or that was made before this rule: ask again.
- **Alerts and people.** Alerts about any request to charge this payment count: whoever closed one about conflicting answers may not confirm, and the confirmation closes every open one.
- **The card is not asked again** once the hold was shown as charged (`CHARGE_REPORTED`), when staff ask and just before the send.
- **Later reports.** One that repeats the confirmed charge changes nothing. One that says otherwise moves nothing and opens an alert.
- **Section 8 and section 15.** As in the amendment above.
- **Not covered.** A hold shown as cancelled records nothing: the payment keeps waiting and a person keeps the item (G-COM-005-14).

# Amendment 2026-12-24: a refund that was never sent may be withdrawn (G-COM-005-13; sections 7, 8, 15 and 17)

**Status: in force for test money only; looked at again before live keys.** The recommended options, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer (`docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-refund-retry.md`). Implementation record: `docs/implementation/FIX-COM-005-plan.md`. The text above is unchanged; this amendment adds to it.

- **The case.** Staff send a declined refund again. Before the new one leaves, a report says that the first one was paid, so Fixora does not send it. Until now it kept counting for good, and that amount could not be refunded again.
- **Section 7, Command contract.** `WithdrawUnsentRefund` (Mutation): a staff member with two factors within 15 minutes and a reason, never the payer and never a member of the company the payment pays, withdraws a refund that was never sent. Route `POST /api/v1/manage/payments/{paymentId}/refunds/{refundId}/withdraw`, permission `payment.refund`. The refund becomes `FAILED`, stops counting, and its open item is closed. The provider is not asked. No job, consumer or sweep withdraws one. Refused:
  - when a call was ever made for it, whatever came of it (`REFUND_SENT`);
  - when anything reported it as paid, or a refund it replaced that does not count (`REFUND_REPORTED_PAID`);
  - while its request is still open, because it may be sent at any moment (`REFUND_REQUEST_OPEN`);
  - when it is completed, replaced or withdrawn already (`REFUND_NOT_REQUESTED`).
- **Section 8.** `getPaymentAsStaff` names the refund of each refund request (`refund_id`), so the page can tell which refund was never sent.
- **Section 9.** A withdrawal publishes no event, so the staff timeline shows the refund as asked for, without an end (register G-COM-005-22).
- **Section 15.** `payment.refund.withdraw`: the reason, the refund id, the operation id and the item closed.
- **Section 17: at the same moment.** The request is locked before the payment, as for a send. Either the send's record is seen and the withdrawal is refused, or the request is closed and nothing can be sent any more. The record of a call (`platform.payment_provider_calls`) must therefore never be expired while the payment can still be refunded.
- **A report that a withdrawn refund was paid** means that something impossible happened: Fixora never sent it. The report joins no call, so the refund does not count again. The next check hands the report to a person as one that matches no payment (G-COM-004-9).
- **Section 7: no further refund.** `RefundPayment` and `RetryDeclinedRefund` are refused (`EARLIER_REQUEST_UNDECIDED`), when staff ask and just before the call, while a refund of the payment that does not count is reported as paid and that report joined no call: the money may be gone.

# Amendment 2026-12-24: a refund the provider refused to take may be sent again (G-COM-005-17; section 7)

**Status: in force for test money only; looked at again before live keys.** The recommended option, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer (`docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-refund-retry.md`). It widens condition b of `RetryDeclinedRefund`; everything else in that amendment stays.

- **Condition b also holds** when the provider itself refused to take the refund for another reason than a decline, and the refund was sent exactly once. It paid nothing. A provider that was unavailable is not that, and neither is a refusal at a second attempt.
- **Its own open item** (`PROVIDER_NOT_APPLIED`) does not stop the retry, which closes it. Any other open item about the payment still does.
- **A report that such a refund was paid** gets an item of its own, as for a declined one, and the refund is never sent again.

# Amendment 2026-12-25: a rejected charge may be tried again, and a stuck request stays in sight (FIX-COM-005 box 4, G-COM-005-12 c; section 7)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer.** Record: `docs/implementation/FIX-COM-005-plan.md`, section "Box 4". No state, arrow, event or permission changes. It replaces "a rejection for another reason" in condition a of the amendment on a declined charge.

- **`RetryDeclinedCapture`** also accepts an earlier attempt that the provider itself rejected for another reason than the card, when that request was sent exactly once. It took no money. A request the provider was too busy to take, one that was sent more than once, an unclear answer and a report are still not enough (`DECLINE_NOT_PROVEN`). Conditions b to e stay as they are. The person who tries again closes the item about the rejection.
- **A charge reported for a rejected attempt** opens its own item, as for a declined one, and stops every further try.
- **`ResolveReconciliationItem`** refuses the last open item about a request (`COMMERCE_RECONCILIATION_NOT_APPLICABLE`, reason `REQUEST_STUCK`) while its payment has not moved, for: a hold or charge that the provider made for another amount than asked; a charge the provider rejected; a charge that was sent more than once and whose last answer is a decline or a rejection. When a charge of any attempt was reported and is not recorded, the last open item about all attempts to charge the payment is refused too. So the item stays among the open items. **Refunds are not held back:** while an item about a refund is open, nothing more of that payment can be refunded (G-COM-002-14), so its item must stay closable.
- **A doubt is still closed first.** An item about a rejected charge that was opened for an unclear answer can be closed. Another staff member then tries the charge again (OD-COM-002-05).
- **Also held back, added 2026-12-25 with the completion evidence of FIX-COM-005 (`REQUEST_STUCK`).** The last open item about (1) any charge that was sent and that nothing proves took no money: its answer was lost or is still pending, or only a report or a status read said declined; (2) a hold whose request id already carried another request, or whose own answer and a report disagree. No command moved these payments then (register G-COM-005-14, G-COM-005-29; for most of them one does now, see the amendments below). A charge that was never sent, and one that is proven to have taken nothing, stay as above.
- **Not solved, only kept in sight.** A hold of another amount ends by the next amendment, once it is gone. A charge or refund of another amount, and a charge sent more than once, have no ending of their own (G-COM-005-12, G-COM-005-16). A refund of another amount stays `REQUESTED` and counts in full; once staff have looked at it and closed its item, the rest can be refunded.

# Amendment 2026-12-25: a hold of another amount than asked ends once it is gone (G-COM-005-15; sections 7, 8 and 15)

**Status: in force for test money only; looked at again before live keys.** The recommended option, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`). Recorded on ADR-0019 PC-5, fourth amendment. Implementation record: `docs/implementation/FIX-COM-005-plan.md`.

- **The case.** Fixora asks for a hold of $300 and the provider holds $280. Fixora does not use that hold, and until now the payment stayed `AUTHORIZATION_PENDING` for good.
- **Section 7: `ReconcilePayment` also serves that request.** `READ` keeps whether the provider shows the wrong hold as cancelled, and moves nothing. `CONFIRM` names that read (`provider_read_id`) and ends the payment (`AUTH_FAILED`). The homeowner may then enter a card again. A staff member's word alone is never enough.
- **Refused** (`COMMERCE_RECONCILIATION_NOT_APPLICABLE`): `NOTHING_TO_CONFIRM` when the read shows the hold still there, charged, or nothing; `CHARGE_REPORTED` when a charge of this hold was ever reported, before or after the read; `REPORT_DISAGREES` when the hold was reported since the read; `SECOND_PERSON_NEEDED` for whoever closed an alert about conflicting answers on this request; and as in the amendments above for a read that is not the latest, the payer, and a member of the company.
- **No declined card is announced,** because no card was declined.
- **Fixora does not cancel the hold.** Staff cancel it at the provider, or wait until it lapses.
- **Later reports** about that hold move nothing and open an alert.
- **A reported charge of a hold Fixora never recorded.** Fixora charges only a hold it recorded, so somebody or something else charged the card. The payment gets one open item at once (`PROVIDER_ANSWER_CONFLICT`), also when the report names only the hold. While that report exists the payment cannot end this way, no new card is held for the job, and the last open item about it cannot be closed (`REQUEST_STUCK`), also after the payment ended. No command settles it yet (register G-COM-005-15). **Since 2026-12-25 a dispute that names the hold counts the same** (G-COM-005-27), because only a charge can be disputed. When a dispute comes after the payment ended, it opens an item on that payment at once (added 2026-12-28), and the general item about an unmatched dispute still follows a day later; before that the payment's own open item shows it.
- **A read that comes back after the ending.** A colleague's `READ`, asked later than the confirmed one, can answer after the payment ended. When it does not show the hold gone, it is no proof that it is: no new card is held, and a person gets an open item (`PROVIDER_OUTCOME_UNKNOWN`). Closing it after a look at the provider lets a new card through.
- **Section 8 and section 15.** As in the amendments above. The audit record names the read and who confirmed it.
- **Not covered** (most of it is since 2026-12-29: amendment "every hold of a request is gone"). A hold the provider reported without a reference, two different holds for one request (also when the call's own answer names the second one as still pending), and a raise of a hold: a person keeps the item. A second hold reported without naming the request or the first hold is not seen, so the payment can end beside it (register G-COM-005-15, before live keys). When the wrong hold is reported as charged only after a new card was held, nothing stops the charge of that new card (register G-COM-005-24, before live keys).

# Amendment 2026-12-25: the status read says whether the hold can be raised (FIX-HO-013 H-5; section 8)

Recorded under the delegated authority of the engineering lead. No state, arrow, event, command or permission changes.

- **`GetPaymentStatus`** also answers `hold_raise` for the newest payment: whether the payer can have the hold raised to the newly approved price (`AdjustAuthorization`, OD-W6-03). `NEEDED`: not asked for this price yet. `WAITING`: asked, no final answer yet. `NOT_RAISED`: the last request ended without a confirmed raise, and it may be asked again. `CHECKING`: the answer is unclear and an open item about it is with a person. Null: nothing to raise, or it cannot be asked now, for example because the approved price is equal or lower (OD-COM-003-02).
- **The read and the command share one function,** so the read never offers what the command refuses. It is a statement at the time of the read; the command checks again.
- **A price that Service Execution cannot give is a failed read,** never "nothing to raise".

# Amendment 2026-12-25: who is paid after the work is completed (section 11; G-COM-002-21)

This supersedes the words "the contractor company of the live assignment" in the amendment of 2026-11-27, section 11. The payee is the contractor company of the technician of the work order's **own** assignment, while it is live or once the completion of the work ended it. An assignment ended by a takeover, a cancellation, or an unrecorded or unknown reason names no payee, and `CreatePayment` is refused with `COMMERCE_PARTIES_UNAVAILABLE`. No other assignment of the request is read.

# Amendment 2026-12-25: no new charge once a job is taken from a company (sections 7 and 11; G-COM-002-22)

- **The rule.** `PreparePaymentEntry`, `AuthorizePayment`, `AdjustAuthorization`, `CapturePayment` and `RetryDeclinedCapture` are refused once the work order's own assignment ended by a takeover or a cancellation before the work was completed. The refusal is `COMMERCE_APPROVED_PRICE_UNAVAILABLE` with the reason `ASSIGNMENT_TAKEN_BACK`, or `ASSIGNMENT_END_UNKNOWN` when the end is unrecorded or unknown. Nothing is written.
- **Before the send.** The same is asked again just before the provider is called. A job taken back sends nothing: the request is closed with a `WORK_ORDER_NOT_CHARGEABLE` item. An unknown end leaves it open for a person. Refunds, reads, confirmations and the answer of a request already sent never ask.
- **Completed work stays payable.** This supersedes one sentence of the amendment for G-COM-002-21 above. While the work order is `COMPLETED` or `CUSTOMER_REVIEW`, an assignment ended by a takeover or a cancellation still names its company: Fulfillment had not yet heard of the completion. `CLOSED` refuses as before (OD-COM-004-01).

# Amendment 2026-12-25: a refund is always sent (G-COM-002-23; sections 7 and 16)

No state, arrow, event, permission or table changes.

- **`RefundPayment`** and **`RetryDeclinedRefund`** are sent whatever became of the work order. Only a hold, a raise and a charge are checked against the work order just before the send.
- **A refund that ended and took nothing no longer counts** against what may still be refunded: its request is closed, no provider report is about it, the provider's own record never showed it paid (G-COM-005-13), and it was never sent, or its only attempt was answered as not taken. Staff may then ask for the same amount again. The audit row of the new refund names the ones left out. A declined refund still counts, and is sent again by `RetryDeclinedRefund`. This settles the refund that was not sent in G-COM-005-13.
- **Asked again in the claim, just before the send, under the payment's lock.** This refund and every other one that was paid or may be paid must fit in the captured amount. If a report about an earlier refund arrived since staff asked, that refund counts again: the new one is closed as not sent (`PROVIDER_CALL_NOT_SENT`) and a person gets the item. When both would fit, the new one waits until a person has closed the item about the report.
- **A report that such a refund was paid opens its own item** (`PROVIDER_ANSWER_CONFLICT`), also when the refund was not taken or never sent. Before, it was kept silently under the item that says nothing was paid.

# Amendment 2026-12-25: a new setup address for a company that has its account (G-COM-002-11 a; sections 7 and 15)

**Status: in force for test money.** Recorded under the delegated authority of the engineering lead; `docs/implementation/G-COM-002-9-plan.md`, section 7. No state, arrow, event or permission changes.

- **`StartPayeeOnboarding` refuses a member of the company** (`COMMERCE_ACTOR_NOT_PERMITTED`), as the payout and the recovery of the account do. The amendment of 2026-12-02 did not say so, and the command let them through: a staff member who also belongs to the company could have received its setup address.
- **Section 7, Command contract.** `RenewPayeeOnboardingAddress` (Mutation): a staff member asks the provider for another setup address for a company that already has its account, because the first was lost or ran out. Permission `payee.onboard`, two factors, a sign-in within 15 minutes and a reason; never a member of the company. Route `POST /api/v1/manage/payees/{organizationId}/onboarding-address`. It moves no money, creates nothing that lasts and publishes no event.
- **Each press asks anew.** The request carries no operation id and is not a recorded provider call (ADR-0019 PC-1, note of 2026-12-25). It is sent once and never again by itself. When the answer is lost, staff ask for another address. Fixora does not claim that an earlier address stopped working.
- **Refusals, before the provider is asked for an address.** No recorded account (`COMMERCE_PAYEE_NOT_ONBOARDED`); an open item about the company's account (`COMMERCE_PAYEE_ONBOARDING_HELD`); a setup the provider says is finished (`COMMERCE_PAYEE_SETUP_FINISHED`), because the address lets its holder enter bank details; a status the provider did not answer (`COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE`, retryable).
- **Finished, but not held** (added 2026-12-29). When the provider says that the setup is finished but does not confirm that only Fixora starts the company's payouts, the answer is `COMMERCE_PAYEE_PAYOUTS_NOT_HELD`, and no address is asked for. A person changes the setting at the provider.
- **Refused for good.** When the provider refuses the status or the address for good, or setup is withheld, the answer is `COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED`. It is not retryable: asking again does not help while nothing else has changed (the company's account at the provider, or Fixora's setting). Fixora does not claim that it can never succeed later.
- **The address is never stored, logged or audited.** Section 15: `payee.onboarding.address` (with the reason, written before the request goes out) and `payee.onboarding.address-answer` (whether an address came).
- **Not decided.** ~~Whether one person may receive an address and later release the company's payouts (OD-COM-002-06).~~ For test money it is refused: amendment 2026-12-29, "whoever sets up a company's account does not pay it".

# Amendment 2026-12-25: a second, different customer record or company account is found again (G-COM-002-28; section 7)

**Status: in force for test money.** Recorded on ADR-0019 PC-9 (clarification of the same date) and `docs/implementation/G-COM-002-28-plan.md`. No state, arrow, event, permission or kind of item changes. It extends the amendment "an answer nobody compared is found again" to the two requests that move no money.

- **`ReconcilePayments`** also looks for a second, different customer record or company account that the provider named for one request, when nobody was told because a server stopped. It opens one `PROVIDER_ANSWER_CONFLICT` item, whether the request has ended or not. An item a person closed is not opened again for it.
- **`RecoverCustomerRecord` and `RecoverPayeeAccount`** answer `CONFLICT` and store nothing while such a difference is saved, also when no item is open yet. A first answer that arrives while the repeat is on its way counts too.
- **`CONFIRM` with the time that was shown** also works when the request was answered, and stored, since. The provider's list is then read again. Another record there gives `CONFLICT`; the same one closes the item. When the list cannot be read the answer is `UNREADABLE` and nothing changes. `CONFIRM` without a time stores the answer that arrived and reads no list, as before.
- **A late refusal** after a record was confirmed opens no item: it names no second record.
- **`RenewPayeeOnboardingAddress`** is refused (`COMMERCE_PAYEE_ONBOARDING_HELD`) while a second account is kept, also before its item is open.
- **Nothing is chosen.** A record that was stored before the second one was answered stays. Nothing is sent, and nothing is removed at the provider.

# Amendment 2026-12-25: no refund while the charge may be disputed (G-COM-002-26; sections 7 and 16)

No state, arrow, event, permission or table changes.

- **Asked again in the claim of every refund, just before the send, under the payment's lock.** Nothing is sent when the payment is `DISPUTED`, or when the provider reported a dispute of its charge that waits to be joined or for a person to close its item. The request is closed and a person gets `PROVIDER_CALL_NOT_SENT`, or keeps the `PROVIDER_NOT_APPLIED` it already had. One case stays open: the refund was tried before, and the payment does not read `DISPUTED`. Its item then cannot be closed, and a staff `READ` sends the same request again once the dispute's item is closed. This is the one exception to "a refund is always sent" above, which is about the job.
- **`RefundPayment` and `RetryDeclinedRefund`** refuse with `DISPUTE_REPORTED` under the same rule. Before, a dispute the rules refused (every dispute of a partly refunded payment is one) did not refuse a refund.
- **A dispute reported after the send** changes nothing here: the refund went out once, and a person gets both items.

# Amendment 2026-12-25: a refused refund that is also reported as declined (G-COM-002-25; section 7)

No state, arrow, event, permission or table changes. It replaces the second point of the amendment "a refund is always sent" (G-COM-002-23).

- **A refund that ended and took nothing no longer counts** when it was never sent, or its only try was refused by the provider, no report about it says anything other than declined, and the provider's own record never showed it paid. Before, a report that said "declined" made it count for good.
- **A refund whose provider could not be reached counts,** also once its request is closed. That is no refusal. Two people free such an amount with the provider's record (`CONFIRM_NOT_TAKEN`, amendments of 2026-12-29; G-COM-002-29).
- **A report is about a refund** also when it names only a reference that another report of that refund named.

# Amendment 2026-12-28: a refund asked for before the news is not sent after it (G-COM-002-23; section 7)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/G-COM-002-23-refund-news-plan.md`. No state, arrow, event, permission or table changes. It replaces the last sentence of the third point of the amendment "a refund is always sent".

- **News about an ended refund** is a report that says anything but "declined" about it, or an item about it that does not say it took nothing.
- **While the news is open** no other refund of the payment is asked for or sent. A report counts as soon as it is recorded, also before the scheduled check has looked at it.
- **Once a person dealt with it,** a refund that was asked for before is not sent: its request is closed and a person gets `PROVIDER_CALL_NOT_SENT`. Staff ask for it again if it is still meant. One asked for afterwards is sent.
- **The same when the first refund was recorded as paid** by a confirmed read (G-COM-005-13).
- **The same when a refund recorded as paid** is later reported for another amount.
- **A read that shows the refund** as paid for another amount or under another reference, or an answer that cannot be read, opens a `PROVIDER_ANSWER_CONFLICT` item. Nothing can be confirmed from it, as before. Only money shown as gone back makes a refund that was sent again count once more; a later read that shows it as not paid undoes that.
- **A read that shows the refund as still pending** opens a `CONFIRMATION_REQUIRED` item. No other refund of the payment is asked for or sent, and the item cannot be closed (`CONFIRMATION_WAITING`), until a read shows that same refund as paid (it is confirmed), as paid for another amount (an item of its own says so) or as not paid. What a read showed, and which refund it was about, is kept with the read (migration `0166`, a provisional number; G-COM-002-33).
- **Section 15.** `payment.reconcile.read-result` also says what an answer that proves nothing showed. `payment.refund.not-sent` records a refund that was closed instead of sent, with a fixed reason code and the operation ids: `SAME_PERSON` when the refund itself could leave, but whoever asked for it had dealt with the dispute; `DISPUTE` while the dispute stops every refund. `payment.refund.changed-by-read` records a refund that a read made count, or fail, again.

# Amendment 2026-12-28: a refund that took nothing no longer stops the payout (G-COM-005-28; section 7)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/G-COM-005-28-plan.md`. No state, arrow, event, permission or table changes.

- **The release rule (`REFUND_RECORDED`)** counts only a refund that took money or may still take it. A refund is left out when its request is closed, a person closed every item about it, it provably paid nothing, and neither a report nor the provider's record says otherwise.
- **Provably paid nothing** means: never sent; or declined or refused in the provider's own answer to its only try; or accepted by the provider and then shown as failed under the same reference, by a report or by the provider's record when a person asked. Once an answer about the refund was in conflict, a newer read counts only when it is about the same refund of the provider's, or the one that the call itself named.
- **Every other refund still refuses:** one that was paid in part or in full (OD-W6-06), that waits, is unclear, could not be reached or was sent more than once. So does a report of a paid refund that Fixora cannot join to any request, until a person has dealt with it.
- **Asked at the evaluation, the release, the retry, "send again", "start again", just before the send, and once more in the claim** under the payment's lock. A report, a read or a new refund that comes first stops the payout.
- **A second person (`SECOND_PERSON_NEEDED`).** Whoever closed an item that held the payout because of a refund may not release, retry, repeat or start it again: a `PROVIDER_ANSWER_CONFLICT` or `CONFIRMATION_REQUIRED` item about a refund of the payment, or an `UNMATCHED_REFUND` item closed after a refund of the payment was asked for. Asked again just before the send, as for a dispute's item.
- **The refund's own record does not change.** A refund that was sent is never withdrawn (C-20: adopted by the lead for test money; no owner was asked).

# Amendment 2026-12-25: a check that keeps failing (G-COM-002-31; section 14)

No state, arrow, event or permission changes.

- **`commerce.check_failures`** counts how often in a row a scheduled check failed: the check of payment requests, of provider reports, of the provider's answers, and the check of one payout. It holds a check name, a payout id, a number, a code and instants. No row is deleted (OD-W6-14).
- **Five counted failures in a row, at least 30 minutes apart,** are told to staff once: one payout by its own item, as before; a whole check by one record on the list of failed jobs (`platform.job_failures`), which the first run that works closes.
- **It only tells.** No money moves, nothing is sent again, and no payment, payout or request changes.

# Amendment 2026-12-28: a request is sent again for 23 hours only (G-COM-005-25; sections 6 and 7)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`. No state, arrow, event, permission or table changes.

- **A raise, a charge or a refund that the provider did not take** goes out again, by a staff `SEND_AGAIN` (until 2026-12-29 a `READ`), for 23 hours after its first try only: the limit of a payout, a customer record and a company account. It is checked in the claim, before every other check, by the database's clock. A second try does not start the time again.
- **After that** nothing is sent. The request is closed, its item stays open, and a `READ` asks the provider's record about a charge or a refund. Money shown as moved waits for `CONFIRM`, as before.
- **What ends the case.** A raise can be asked for again. The payment of a charge ends once its hold is gone (next amendment). A refund that the provider does not show as paid goes on counting against what may be refunded: a refund that was sent is never withdrawn (C-20, adopted by the lead for test money). Two people can confirm that it took nothing (amendments of 2026-12-29; G-COM-002-29).
- **Section 15.** `payment.request.not-sent-again` records the end with a fixed reason code.

# Amendment 2026-12-28: a payment whose hold ended before the charge ends too (G-COM-005-14, G-COM-005-24; sections 5, 7 and 15)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`. No event, permission or table changes.

One arrow is added to section 5:

```text
CAPTURE_PENDING -> AUTH_FAILED
```

- **Section 7: `ReconcilePayment`.** When a `READ` about a charge showed its hold as cancelled, `CONFIRM` of that read ends the payment, and the homeowner may enter a card again. A read alone moves nothing. Refused once anything said that the hold was charged (`CHARGE_REPORTED`): an answer, a report, the provider's record, or a dispute of it.
- **Section 7: `ResolveReconciliationItem`.** When no charge of the payment was ever sent, there is no call to ask the provider about. Once the hold is older than the provider keeps one (seven days), closing the last item ends the payment.
- **Until then the last item about a waiting charge stays** (`REQUEST_STUCK`), also about a charge that was declined once or never sent. Trying a declined charge again closes it, as before. A doubt about a charge that is proven to have taken nothing can be closed, because that retry asks for it; an item that says "declined" or "not taken" is opened in its place.
- **Nothing is announced about the homeowner:** no `PAYMENT_AUTHORIZATION_FAILED`, because nobody declined the card at this step.
- **The next payment of the job.** Once anything says that the hold of an ended payment was charged after all, no other card is held for the job, and no other hold of it is charged (`CapturePayment` and `RetryDeclinedCapture` refuse with `CHARGE_REPORTED`; asked again in the claim). The same for a payment that ended after a hold of another amount.
- **A report of such a charge that names only the hold, or a dispute that names it,** opens an item on the ended payment (`PROVIDER_ANSWER_CONFLICT`), so that staff see why the new payment is refused. All such reports share one open item. A report that names the request of the charge opens an item of its own, so two can stand side by side. The payment is locked for each.
- **The last open item of such an ended payment cannot be closed** (`REQUEST_STUCK`), whatever it is about: no command moves the payment, and nothing else shows why no card is held. A report that is false is set aside by two people (amendment 2026-12-28 below).

# Amendment 2026-12-25: the hold of an ended job is freed (sections 5, 7 to 10 and 16; G-COM-004-1 step 3)

Recorded under the owner's decision of 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`) and ADR-0023. **In force for test money only.** Section 5 above shows its five arrows; the last two, `VOID_PENDING -> CAPTURED` and `CAPTURE_PENDING -> AUTHORIZED`, belong to the amendment of 2026-12-28 below.

- **Section 5: two states.** `VOID_PENDING`: Fixora asked the provider to free the whole hold. `VOIDED`: the hold is gone; final. Nothing is charged, and no fee is taken or recorded. No charge, raise or new payment of that work order is possible in either state. A payment returns from `VOID_PENDING` only by the way back below.
- **`CAPTURE_PENDING -> VOID_PENDING`** is only for a charge that took nothing for certain: it was held back before it was sent, or its only attempt was answered as not taken, and no report says otherwise.
- **Section 7, Command contract.** `ReleaseAuthorization` (Internal): frees the whole hold of a job that ended before a charge. It has no route and no permission. Fixora runs it by itself, once for each payment: the database refuses a second one.
- **When a job has ended:** its work order was cancelled, or the job was taken back from the company, and Service Execution says that no work was started (`workStart` is `NOT_STARTED`; added 2026-12-28, founder direction 3 of that date). When work was started or completed, or nobody can tell, the company may be owed money: the hold stays and a person decides. No fee and no part payment is decided.
- **Taken back only moments ago counts as still running.** A start that began before may still be saved, so nothing is freed until ten minutes after the end of the assignment (the platform's longest lease of a running request; the API's request limit may be half of it at most). A cancelled work order needs no wait.
- **Before the send** Fixora asks both again: did the job end, and did a charge, a hold or a raise turn out to be open after all? When in doubt nothing is sent and a person gets a `HOLD_NOT_RELEASED` item. The payment stays `VOID_PENDING`, so nothing can be charged meanwhile.
- **That item stays until the case is decided.** `ResolveReconciliationItem` refuses it (`REQUEST_STUCK`) until the payment was charged or the hold was freed: while the payment is `AUTHORIZED` or `CAPTURE_PENDING`, also once the hold is older than the provider keeps one, and also when the payment ended without a charge (`AUTH_FAILED`). Work and materials may be owed, and time alone decides nothing about them. It never closes by itself. Added 2026-12-28 (FIX-COM-005 box 4); it replaces an earlier version of the same day, in which the item could be closed after seven days. Staff decide such a case with the commands of the amendment of 2026-12-28 below.
- **The way back, only when nothing was ever sent.** Work was started or completed after the ask, or nobody can tell, or a report says that the card may have been charged: the request is closed and the payment stands again where it stood before, `AUTHORIZED` or `CAPTURE_PENDING`. The company's work is then charged as usual. The call's record must show no attempt at all, or only attempts that the provider itself answered with "not done" (since 2026-12-28), and no report may be about the request; both are read under the lock that every send takes. Fixora itself never asks for the release of that payment again; staff may (amendment of 2026-12-28 below).
- **A refused release, and later the provider reports that this very hold is gone:** the payment becomes `VOIDED`, unless a charge is not ruled out. The item stays open for a person to close.
- **A refused release, and nobody reports anything** (added 2026-12-28; FIX-COM-005 box 4; recommended option, test money): staff ask the provider about the hold (`ReconcilePayment`, `READ`). When that read shows it gone, because it lapsed or somebody cancelled it there, `CONFIRM` of exactly that read makes the payment `VOIDED` and closes its items. The read alone moves nothing. Refused with `CHARGE_REPORTED` once anything said that the hold was charged, also the answer to the release itself.
- **Section 9, Events published.** `PAYMENT_AUTHORIZATION_VOIDED`, version 1: the payment, its work order, the amount that was held and the state. No fee, no reason and no provider reference.
- **Section 8: what the API says.** A published list of states may not grow, so `state` keeps its known values and a new field `hold_release` tells the rest. While the hold is being freed, `state` is `AUTHORIZED` and `hold_release` is `PENDING`. Once it is gone, `state` is `CREATED` and `hold_release` is `RELEASED`. Otherwise `hold_release` is null. The commands refuse in both cases, whatever a reader makes of `state`.
- **Section 10:** Commerce also consumes `WORK_ORDER_CANCELLED`, version 1. The ask for the release is recorded with the event. Nothing is sent there.
- **Section 16, the regular check of the card holds:** on the `payments` queue, every five minutes. It sends the releases asked for, looks at every payment that holds money, frees the hold of each job that ended, and gives a person one item for a hold it cannot free.

# Amendment 2026-12-28: the ways out for a payment that no command could move (sections 5, 7, 8 and 9; FIX-COM-005 box 4)

Recorded as "recommended option taken under the part-owner's standing instruction, 2026-12-28". It follows founder direction 3 of that date (authorized work and materials are protected once work starts) and direction 5 (authority, reason, audit, no duplicates). **In force for test money only.** The charge for unfinished work blocks live keys until the customer wording and the legal side are approved ("Blocks live keys" in `docs/execution/wave-11/paid-pilot-readiness-checklist.md`).

**1. The hold of a job that ended after work was started and before it was completed.** Fixora frees nothing by itself and opens a `HOLD_NOT_RELEASED` item. Staff decide, once:

- **Section 7, Command contract.** `FreeKeptHold` (Mutation). Nothing is charged, and the whole hold is freed the ordinary way. One person, with a reason. Also allowed when nobody knows whether work was started. When the payment ended meanwhile without a charge, the decision is only recorded and closes the case, also when the work was completed later and paid with another card.
- **Section 7, Command contract.** `ProposeKeptHoldCharge` (Mutation). The first person names an amount, what it is for (work, materials, or both), a record of the job that shows it (a photo, a recorded part or a visit), and a reason. Nothing is sent and no amount is suggested.
- **Section 7, Command contract.** `ConfirmKeptHoldCharge` (Mutation). A second person sees the amount, the limit, the reason and the record, and confirms. Then the charge is asked for once: `AUTHORIZED -> CAPTURE_PENDING`, or a new try after an earlier charge that certainly took nothing. The existing exception holds: outside Production one person may do both steps (founder round 25 item 3).
- **Section 7, Command contract.** `WithdrawKeptHoldCharge` (Mutation). Any staff member takes back a proposal that nobody confirmed yet.
- **The limit** is the hold, or the price the homeowner approved when that is lower. Zero is not a charge: that is `FreeKeptHold`. The rest of the hold is freed by the provider with the charge.
- **Refused** when the work was completed (`WORK_COMPLETED`; it is charged as usual), when the start of the work is not certain (`WORK_START_NOT_KNOWN`), while a problem report or a dispute about the job is open (`PROBLEM_REPORT_OPEN`), when the record is not one of the job (`EVIDENCE_NOT_FOUND`), when anything says that the hold was charged (`CHARGE_REPORTED`), and while another decision is open (`DECISION_OPEN`). Never the payer, and never a member of the company that is paid.
- **One decision for each payment**, held by the database, also with two staff at once. Another one is possible only when the first charge certainly took nothing.
- **All of it is asked again when the charge is confirmed and again just before it is sent.** When the work was completed or a problem report was opened meanwhile, nothing is sent: `CAPTURE_PENDING -> AUTHORIZED`, or it waits again for the earlier charge, and the decision ends as overtaken. The ordinary charge wins. When another domain cannot be read, nothing is sent and the request waits. When a report of a charge of this hold, or a dispute, came after the confirmation, nothing is sent either: the request is closed with an open item (`PROVIDER_CALL_NOT_SENT`), and the item of the kept hold stays open.
- **The decision ends when the finished work is charged.** `CapturePayment` and `RetryDeclinedCapture` end an open proposal as overtaken and a decided charge that was declined as `NOT_CHARGED`. Nobody is told the old amount any more.
- **A lost answer** goes the existing way: unknown, `READ`, `CONFIRM`. It is never sent a second time.
- **The fee** is taken from the amount really charged, at the recorded policy version. The payout of such a charge stays refused, because the work was not completed (invariant 5); how the company is paid for it is open (register).

**2. The provider answered a release with "the hold was charged".** Staff ask the provider (`ReconcilePayment`, `READ`). When that read shows exactly the held amount as charged under the hold, `CONFIRM` of it records the charge: `VOID_PENDING -> CAPTURED`. Fixora never asked for this charge, so it records no fee and no company share, and no payout follows from it. Then the ordinary refund applies. Another amount, or something that contradicts the read, needs a second person (point 4b).

**3. A release that was asked for and never done, while the work was completed.** The way back of the amendment of 2026-12-25 now also covers a request that the provider itself answered with "not done" every time, and one it refused: a person's `READ` finds the work completed and takes the request back. The completed work is then charged at the agreed price. Never when any answer is missing or a report is about the request.

**4. A false report that the hold of an ended payment was charged.** Such a report refuses every new card of the job (`CHARGE_REPORTED`). One person asks the provider with `READ`; when it shows the hold gone, another person confirms exactly that read (`SECOND_PERSON_NEEDED`; here there is no exception). Reports from before the read then no longer count, and the homeowner may enter a card again. A report made since the read began refuses the confirmation, and a dispute is never set aside.

**4a. The kept hold of an ended job was reported as charged, or disputed, while nobody had charged it** (decision of 2026-12-28 under the part-owner's standing instruction; test money only). Every decision of point 1 is refused then (`CHARGE_REPORTED`), so staff need the provider's own record. Possible only while the `HOLD_NOT_RELEASED` item is open, every charge that Fixora asked for certainly took nothing, and no request of the hold is unclear.

- **Two different people, always.** One asks with `READ`, another confirms exactly that read with `CONFIRM` (`SECOND_PERSON_NEEDED`; no exception, and the database holds it too). Neither is the payer or a member of the paid company. No money moves by either step.
- **The provider shows a charge.** It is recorded as it is, also when it is less than the hold: `AUTHORIZED -> CAPTURED` or `CAPTURE_PENDING -> CAPTURED`. No fee, no company share and no payout follow. A decision that was open ends. More than the hold is refused. Then the ordinary refund applies.
- **The provider shows the hold still on the card, or gone, without a charge.** The report is false: reports from before the read no longer count. The payment does not move and the item of the kept hold stays open, so staff decide about the hold as in point 1. Never when the charge was disputed.
- **A report since the read began** that says something else refuses the confirmation (`REPORT_DISAGREES`): the provider is read once more.
- **A dispute stays.** The charge it is about is recorded, and the regular check then joins the dispute to it, or a person gets it.
- The homeowner is told the charge and that nobody at Fixora decided it, and the company sees `CHARGED` with that amount.

**4b. Any other payment that waits, when what the provider shows does not fit what it said before, or what Fixora asked for** (same decision). The same two people and the same rules as in 4a. One person's `READ` keeps the case; the confirmation of that read by one person alone is refused from then on (`SECOND_PERSON_NEEDED`).

- **The hold is gone, although something said that it was charged:** a charge that waits ends without a charge, a hold that was to be freed is recorded as freed, a hold of another amount than asked ends.
- **A hold that Fixora asked to free was charged,** with the held amount against an earlier report, or with less than the hold: recorded as it is, no fee, no payout.
- **A charge that staff decided for an unfinished job was made with another amount,** up to the hold: recorded as it is, no fee, no payout.
- **A charge was made exactly as asked, although an answer or a report names another amount:** recorded the ordinary way, with the fee that was asked.
- **A release whose answer was lost and that is found done, although something said that the hold was charged:** its request is closed with a person, and the hold itself is read. One person never settles it.
- **Never:** after a dispute, when the provider shows no charge (only a charge can be disputed); more than the hold; when a report or an answer names **another hold** as charged, because a read of this one says nothing about it; when the provider shows nothing at all; ~~when the provider's fee is not known (`FEES_DIFFER`, G-COM-005-21)~~ (superseded 2026-12-30: recorded by the same two people with no fee, no payout).
- **Whoever closed an item about contradicting answers of the request** records none of these charges either, whatever their amount (`SECOND_PERSON_NEEDED`; 2026-12-30).
- ~~**Not decided by anybody, so it stays blocked with an open item (G-COM-005-16):** a charge of another amount than asked for work that goes on or was completed, and a charge of a hold that Fixora had not recorded or had ended. It would also settle what the company is paid.~~ Superseded by the amendment of 2026-12-29 at the end of this file, and with it the limits "up to the hold" and "more than the hold" in 4a and 4b.
- Every combination is listed in `docs/implementation/FIX-COM-005-plan.md`, "Every payment that waits".

**5. A charge that was held back and never sent, for work that was completed after all.** The job was taken back while the technician's completion was still being saved, so the charge was closed unsent (`WORK_ORDER_NOT_CHARGEABLE`). `RetryDeclinedCapture` now also follows such a charge: it took nothing and never will. Everything else that command checks stays, also that the work reads completed or the company still has the job.

- **Section 8, Query contract.** `GetKeptHoldOptions` (new query, staff): what may be decided about the hold now, the reason when not, the hold, the limit and the records of the job. It suggests no amount.
- **What the API says.** Staff see the decisions of a payment. The homeowner sees the amount, what it is for, the date, and how to object: through Fixora support, where staff open a problem report, which can lead to a refund. It is told in the app; no message is sent yet. The company sees the decision and the amount. Neither sees the staff member's reason or name. **What was really charged always comes first:** when a hold that was to be freed turns out to be charged, the homeowner is told that charge and that nobody at Fixora decided it, and the company sees `CHARGED` with that amount after a staff decision to free the hold. While a person checks a request, the company sees `BEING_CHECKED` and no amount. A staff member who is the payer or a member of the paid company gets the refusals only: no records, no proposal and no words of the first person.
- **Section 9.** No new event: the charge is announced by `PAYMENT_CAPTURED`, a freed hold by `PAYMENT_AUTHORIZATION_VOIDED`.

# Amendment 2026-12-29: a charge of another amount is recorded as it is (G-COM-005-16; sections 5, 7, 8 and 15)

Recommended option, taken under the part-owner's standing instruction; test money only, looked at again before live keys. It replaces the last point of 4b in the amendment of 2026-12-28.

- **Two different people record the fact.** When the provider shows that a hold was charged, for another amount than asked, more than the hold, or of a hold that Fixora had not recorded or had ended, one person asks (`READ`) and another confirms exactly that read (`CONFIRM`). The rules of points 4a and 4b hold: neither is the payer or a member of the paid company, a later report refuses, no money moves. New state changes: `AUTHORIZATION_PENDING -> CAPTURED` and `AUTH_FAILED -> CAPTURED`, only by `confirmReportedCharge`; and `PARTIALLY_REFUNDED -> DISPUTED`, only for a charge recorded this way.
- **What the homeowner authorized is the measure.** What was charged above it is owed back and leaves only by `RefundPayment`. When less was charged, Fixora charges nothing more by itself.
- **What became of the job decides what the charge is for,** never Commerce's own items or decisions: `ENDED` when the job ended, `APPROVED_PRICE` when it goes on or was completed. When nobody can tell, nothing is recorded (`JOB_UNKNOWN`). The job can turn out otherwise later, so the regular check asks again and corrects the one into the other. What the homeowner, the company and staff are shown follows, and the audit record says when and why.
- **The company's pay waits.** No fee and no share is recorded for this charge, so no payout is created from it, also not after a refund. A named owner decides what the company is paid; that rule does not exist yet and blocks live keys.
- **Beside a newer payment.** When the payment had ended and another payment of the job stands, the charge is recorded on the ended one and is owed back whole. Invariant: a job has at most one payment that can still be held or charged; beside it only one whose money was already taken. The newer payment is not charged, and no other card is asked for, until all of the earlier charge was given back: by refunds that the provider confirmed, by a dispute that the bank decided for the homeowner, or by both. When the newer payment was charged before the earlier charge was found, its payout is **not** held: it goes its ordinary way, and nobody is told that it waits.
- **When the homeowner disputes such a charge.** While a dispute is open, is only reported, is in a person's hands or its reports contradict each other, nothing leaves and the newer payment waits. The same while a report was never recorded as a dispute, whatever state the payment reads and also after its item was closed: closing an item is no answer. **The way out** of the last two is `CheckPaymentDisputes`, which a person may ask for on such a charge whenever a dispute of it was reported: once the provider lists every known dispute as ended, exactly what the bank gave back in all counts. Whoever asked for that check, or closed an item about the dispute, cannot ask for or repeat the refund (`SECOND_PERSON_NEEDED`). Once there is a check, only the latest one decides, also against reports that agree with each other, as for a payout. A report that comes after a check that showed a loss leaves it open again. `LOST` gives back exactly the disputed amount, so a rest stays owed. `WON`, or an inquiry that ended without a chargeback, gives nothing back: the amount is still owed, and the ordinary refund is open again with every rule it has. The payment stays `DISPUTED`; nothing is sent by itself. An ordinary disputed payment still has no refund. Who bears a lost dispute stays with the owner (G-COM-005-6).
- **Whether payment is taken (section 8; added 2027-01-02).** The payment status a payer reads also states `payment_available`: false where no payment provider is composed, so every command that needs one is refused and a page asks for no card before the press.
- **Section 8.** `GetPaymentStatus` answers with the job's own payment: the one that is held or was charged for it, else the newest that failed, never one beside it. The payer and staff see `charge_difference` (what was authorized, what is still owed back, whether a dispute leaves that undecided, whether another payment was charged) and `dispute_return` (what the bank gave back, or that nobody knows it yet); an item says whether it is about a dispute; the company's unfinished jobs say what the homeowner has back of a charge (`given_back`); the payment status of a job lists `charged_beside`; the company's payout report lists `pay_waiting`, the job and the date only.
- **Section 9.** No new event: the charge is announced by `PAYMENT_CAPTURED`. When such a payment stays `DISPUTED`, the `payment_state` of `REFUND_COMPLETED` tells how much of the charge was refunded, by the rule it always had.
- **Section 16.** `commerce.dispute_check_returns` (migration `0175`): what the provider's list of a check showed as given back by the bank, in all. Rows are never changed. A check that did not see every dispute ended has none.

# Amendment 2026-12-29: news about the hold before the first charge (G-COM-005-24; sections 5, 8 and 15)

Recommended option, taken under the part-owner's standing instruction; test money only, looked at again before live keys.

- **No charge of a hold that was said to be charged.** `CapturePayment` refuses with `CHARGE_REPORTED` once a report, an answer, a read or a dispute said so, and the claim of the call asks again: such a call is not sent, and its request is closed with a person.
- **The way out is the one of point 4a, also while the job goes on:** one person asks (`READ`, on the request of the hold), another confirms (`CONFIRM`). A charge is recorded as in the amendment above; otherwise the report is set aside, and:
  - **the hold still stands:** the payment stays as it is. When its charge was already asked for, that charge is still owed, so an open item goes on saying it (`PROVIDER_CALL_NOT_SENT`, or `PROVIDER_NOT_APPLIED` when it was sent), until the charge is tried again (`RetryDeclinedCapture`). Once the hold is older than the provider keeps one, closing that item ends the payment, as for every charge that was never sent.
  - **the hold is gone:** the payment ends at once (`AUTHORIZED` or `CAPTURE_PENDING` to `AUTH_FAILED`), and the homeowner can enter a card again. Not when the job has ended: what is owed then is a staff decision, as before.
- **No raise either.** `AdjustAuthorization` refuses with `CHARGE_REPORTED` once something said that the hold was charged, and the claim of the call asks again: the raise is not sent, and its request is closed with a person.
- **A dispute of the hold waits for the payment** while the hold can be charged, as a report does: a charge sees it, or was sent before it came.
- **Section 8.** The payer and staff see `charge_in_doubt`: the card is held and something said that this hold was charged.

# Amendment 2026-12-29: a further refund waits for a check of the earlier one (G-COM-005-13, G-COM-002-23, G-COM-002-29; sections 6, 7, 8, 15 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, arrow, event or permission changes.

- **Section 7.** `RefundPayment` and `RetryDeclinedRefund` are refused with `EARLIER_REFUND_NOT_CHECKED` until every earlier refund of the payment that was sent and is not recorded as paid was checked at the provider: `ReconcilePayment` with `READ` on its request. The provider must show that it paid nothing, and its list of refunds must agree with Fixora's records. A check counts only if it began after every earlier one that was not clear was kept. The same is asked just before the send; when it no longer holds, nothing is sent and the request stays open for a person. This also holds for a payment that ended.
- **Two people.** If the outcome of the earlier refund was ever in doubt, whoever asks for the new one is not the only person who checked (`SECOND_PERSON_NEEDED`). A refund whose only request the provider itself declined or rejected needs no second person. Code holds this rule, not the database.
- **A question never sends a refund.** `ReconcilePayment` has a third action, `SEND_AGAIN`, for an open refund that the provider did not take or that was never sent (`NOTHING_TO_SEND` otherwise). It is refused while an item about a dispute is open (`DISPUTE_REPORTED`), to whoever closed one (`SECOND_PERSON_NEEDED`), and while an earlier refund is not checked (`EARLIER_REFUND_NOT_CHECKED`). The next amendment does the same for every other request.
- **A list that does not agree with Fixora's records** opens a `PROVIDER_ANSWER_CONFLICT` item and stops every further refund of the payment, whatever becomes of the refund that was asked about, until a later list agrees. For a refund recorded as paid, `READ` then reads only the list (`refund_list_operation_id`), until two different people have seen it agree; no other action is accepted on it.
- **Section 15.** `payment.refund.send-again` records who sent a refund again.
- **Section 16.** `commerce.refund_checks` (migration `0172`): who checked which request and when, whether the answer was clear, and whether the list agreed. Rows are never changed.

# Amendment 2026-12-29: a request that never arrived can be ended by two people (G-COM-002-16; sections 5, 6, 7, 8, 15 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No event, state or permission is new.

**The case.** The answer to a first hold, a raise, a charge or a refund was lost, and the provider knows nothing about it. Until now nobody could end it: the homeowner could not enter another card, and nothing further could be asked for.

- **Section 7: a question sends nothing, for every kind of request.** `ReconcilePayment` with `READ` only asks. `SEND_AGAIN` sends a raise, a charge, a refund or the release of a hold again, if the provider did not take it or it was never sent (`NOTHING_TO_SEND` otherwise). It never sends a first hold: the homeowner enters the card again. All checks before a send and the 23 hours stay as they are.
- **Section 7: `CONFIRM_NOT_TAKEN`,** a fourth action. It names the read (`provider_read_id`) that shows that the request never arrived. It is refused:
  - to the person who asked for that read (`SECOND_PERSON_NEEDED`), and to the payer and the members of the paid company, as every `ReconcilePayment`;
  - when the read does not prove it, or the outcome is known (`NOTHING_TO_CONFIRM`), or a newer read exists (`READ_REPLACED`);
  - while the request may still arrive (`TOO_EARLY`): only a read that began after the 23 hours in which Fixora may send it, and after the last answer it may still give, counts;
  - when anything ever said that the money moved: a report, an answer, another read, or a conflict item, also a closed one, unless it was about another refund in the provider's list and a newer list agrees (`REPORT_DISAGREES`). Reads can overlap: one counts only if it began after every read that did not prove it was kept.
- **What proves it.** "Not found" alone never does. A first hold: the customer's whole list of holds since the request, read to its end, has none with its id. A refund: the same for the charge's list of refunds, and Fixora knows every refund in it. A charge: the hold still stands uncharged. A raise: the hold still has its earlier amount, or it is gone and was never charged.
- **What follows. No money moves.** The request is closed as one that took nothing, and its open items are closed under the second person.
  - **First hold:** the payment ends (`AUTHORIZATION_PENDING` to `AUTH_FAILED`), and the homeowner can enter a card again.
  - **Raise:** it can be asked for again. When its hold is gone, the payment ends as well, and the homeowner can enter a card again.
  - **Charge:** it can be tried again (`RetryDeclinedCapture`). An open `PROVIDER_NOT_APPLIED` item goes on saying that it is owed.
  - **Refund:** it no longer counts against what may be refunded, and an open `PROVIDER_NOT_APPLIED` item says that it is owed, until a refund that covers it is asked for. The payer reads that it did not go through (`not_paid`) and that Fixora still owes it, until a later refund covers it or a staff member closes the item. A further refund still needs the check of the amendment above.
- **One arrow is added to section 5,** for a raise whose hold is gone. The payment ends as in the amendment of 2026-12-28 about a hold that ended, and what is said there about the next payment holds here too:

```text
AUTHORIZED -> AUTH_FAILED
```

- **News that comes later all the same** opens an item and stands in the way again. So does a slow read that shows something of the request; one that shows nothing does not. A colleague who confirms at the same moment reads `RESOLVED`.
- **Section 8.** Staff see on a request from when it can be proven, what the last read showed, when, and by whom (`not_taken`; `hold_gone` for a raise whose hold is gone), and when it was ended (`not_taken_at`).
- **Section 15.** `payment.request.send-again`, `payment.reconcile.not-taken-read` and `payment.reconcile.confirm-not-taken`: who, the reason, and which read.
- **Section 16.** `commerce.not_taken_reads` and `commerce.not_taken_confirmations` (migration `0173`). The database itself refuses the same person twice and a read that proves nothing. Rows are never changed.
- **Added 2026-12-30 (G-COM-005-46): a hold that did arrive and is cancelled.** When the provider shows the only hold under the request's number as cancelled, with nothing received, the read counts as well (`hold_gone`). The payment of a first hold ends without a hold; a new hold leaves the earlier one and the payment as they were. A report of another hold since the read refuses the confirmation.

# Amendment 2026-12-29: a refund that the provider shows otherwise (G-COM-005-17, G-COM-005-20, G-COM-005-13 point 6; sections 6, 7, 8, 15 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, arrow, event type or permission is new.

- **Section 7: `CONFIRM` on a refund.** One person is enough when the provider shows exactly what was asked and nothing says otherwise. When it shows another amount, or something said otherwise before, another person than the one who asked for the read confirms it (`SECOND_PERSON_NEEDED`). It is refused when a report since the read says something else (`REPORT_DISAGREES`) and when the provider's list of refunds was not read to its end (`NOTHING_TO_CONFIRM`: ask again).
- **Section 6: the amount that counts** is the one the provider gave back. The refund keeps the asked amount beside it. The limit for further refunds, the state of the payment and `REFUND_COMPLETED` use what was given back. Together never more than was charged.
- **Section 7: `CONFIRM_NOT_TAKEN` on two more refunds,** which did arrive and gave nothing back themselves: one that was sent more than once and then declined, and one that the provider shows only under the reference of another recorded refund. All limits of the amendment above hold.
- **Section 8.** Staff see on the request what can be confirmed, with which amount and whether it takes a second person (`refund_shown`). A refund that was paid with another amount shows both (`amount` is what was given back, `asked_amount` what was asked for).
- **What is still owed (beside section 8).** A declined refund reads `not_paid` too, not only one that never arrived. The payer reads `CLOSED` while the bank decides a dispute, because nothing is promised then; staff still read `OWED`. An item for staff names the refund that it is about (`refund_id`). One rule says what is still owed, for the payer, for staff and for the commands: other refunds of the payment that are paid or on their way and give back as much cover it. Each amount counts once, for the oldest one that is owed first. Staff then read `CLOSED` and `covered` (and `given_back` once they were paid), and `RetryDeclinedRefund` is refused (`REFUND_COVERED`). When they give back a part, both read what is left (`still_owed_amount`), and only a new refund of the rest is possible (`REFUND_PARTLY_COVERED`). A later refund that was not paid and that a person closes as not owed covers nothing any more; when the item of the earlier one is closed already, a new one is opened.
- **Section 6: a declined refund that is given back stops counting.** Once paid refunds gave all of it back, or a part while the one that is asked for now gives the rest, or once a person closed it as not owed (G-COM-002-29), it no longer counts against what can still be refunded, under the proof that sending it again needs. That is read when staff ask and once more under the payment's lock before the send. Its record does not change: a refund that was sent is never withdrawn (record of 2026-12-24).
- **Section 15.** The audit row of the confirmation names both people and both amounts.
- **Section 16.** `commerce.refund_confirmations` (migration `0183`): which read, who asked, who confirmed. The database refuses the same person twice. Rows are never changed.

# Amendment 2026-12-29: a refund that failed after it was recorded as paid (G-COM-005-37; sections 5, 7, 8, 15 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, event type or permission is new.

**The case.** The provider answers a refund as paid, and says later that it failed. Until now the payment went on reading as refunded, and the amount could never be given back again.

- **A report alone changes nothing.** It opens a `PROVIDER_ANSWER_CONFLICT` item, as before. While that is not settled, no other refund of the payment is sent, also when the alert about it was closed before (`EARLIER_REFUND_NOT_CHECKED`): staff check the refund with the provider first.
- **Section 8.** Until it is settled, the payer and staff read `in_question` on the refund. The payer's page says that Fixora is checking the refund, never that the money went back. The payer reads the same while a refund that was taken back is said to be paid after all. Staff also see when the last read shows the refund as failed, and who asked for it (`refund_failed`).
  The company reads that its pay for the job waits (`pay_waiting`) from the report on, when that refund was of a charge beside the job's own payment: the homeowner does not have that money back. However many charges were given back, none of them takes the place of one whose refund failed: the answer reads on until its limit of jobs really wait, or no charge is left.
- **Section 7: `READ` asks for the provider's record of exactly that refund. `CONFIRM` of that read takes the recorded refund back.** It is refused:
  - to the person who asked for the read (`SECOND_PERSON_NEEDED`), and to the payer and the members of the paid company, as every `ReconcilePayment`;
  - when the read does not show this very refund as failed (`NOTHING_TO_CONFIRM`), or a newer read exists (`READ_REPLACED`);
  - when a report since the read says that it was paid (`REPORT_DISAGREES`).
- **What follows. No money moves.** The refund is asked for but not paid (`COMPLETED` to `REQUESTED`), and every sum leaves it out. From then on it is a refund that took nothing, as in the two amendments above: it reads as owed, an open `PROVIDER_NOT_APPLIED` item says so, a new refund is possible under the same checks, and the same rule says when another refund covers it. Only refunds asked for after it was taken back do: one that was paid before was a refund of its own. No amount covers two of them.
- **Section 5: two arrows.** The payment stands where its other refunds leave it. It stays `PARTIALLY_REFUNDED` while another refund is paid.

```text
REFUNDED -> PARTIALLY_REFUNDED
PARTIALLY_REFUNDED -> CAPTURED
```

- **Only what was said about that very refund is set aside.** A report, an answer of the call or the provider's list may tell of another refund at the provider that names the same request. That still counts against the limit, and its item stays open for a person. While the provider's list does not agree with Fixora's records, no item is closed by the confirmation.
- **A report that it was paid after all** never records it by itself. It opens a `PROVIDER_ANSWER_CONFLICT` item, which stops every other refund of the payment. A new read and its confirmation settle it, never by the person who took the record back, and never above what was charged.
- **`ResolveReconciliationItem`** does not close the last item about such a refund while the provider's last word is that it failed (`CONFIRMATION_WAITING`): the way out is the read and its confirmation.
- **An answer can be older than the report.** The same request sent again gets the provider's first answer back unchanged. When the provider has already reported that this very refund failed, "paid" is not recorded: the request ends with a person, under a `PROVIDER_ANSWER_CONFLICT` item, and no `REFUND_COMPLETED` is published. The same for a report "paid" that was kept and is looked at after the failure is known, whichever of the two came first. Only two people who read the provider's record can then record it. "Pending" never replaces a report that it was paid.
- **The same news again.** Once two people settled that a refund took nothing, a report that it failed agrees with them and opens nothing, also one that was kept from before. Once a read showed the refund as paid, a failure reported before that read opens nothing either; one reported after it is news and reaches a person.
- **Its end, and that of every refund that was answered as paid or pending, was never recorded as paid, and failed afterwards:** `CONFIRM_NOT_TAKEN`, as in the two amendments above, with all their limits. One person asks, the provider shows that refund as failed and its list agrees with Fixora's records, and another person confirms. Until then it counts.
- **Other domains** are not told with an event that a published `REFUND_COMPLETED` no longer holds. None of them keeps an amount from it today; one that does must read the payment.
- **Section 15.** `payment.refund.take-back` names both people, the reason, the read and the time of the record that was taken back.
- **Section 16.** `commerce.refund_take_backs` (migration `0184`): which read, who asked, who confirmed. The database lets a refund leave `COMPLETED` only with such a row, and refuses the same person twice. Rows are never changed.

# Amendment 2026-12-29: a refund given back another way than to the card (G-COM-005-40; sections 7, 8, 15 and 16)

**Status: in force for test money only; which way is allowed is an owner's rule that is still open, before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, RO-1 to RO-21. No state, arrow, event type or permission is new.

- **Section 7, Command contract.** `ProposeRefundOutside` (Mutation; `payment.refund`, the refund policy, two factors within 15 minutes): the provider did not pay a refund out, and staff gave the money back another way. One staff member writes down the day, the amount, a reference and a reason. Fixora sends nothing and asks no provider, and the record counts for nothing yet.
- **Section 7, Command contract.** `ConfirmRefundOutside` (Mutation; the same rights): another staff member confirms exactly the newest record. From then on so much less is owed for that refund and can still be refunded, and the company's payout is held as for any refund. The refund stays `REQUESTED` and the payment keeps its state. No event is published. Once nothing is left to give back, the refund's open item is closed.
- **Section 7, Command contract.** `WithdrawRefundOutside` (Mutation; `payment.refund`, two factors within 15 minutes): the newest record waits no more. By whoever wrote it, or another person who may refund, whatever became of the refund. It never counted, so nothing about the money changes.
- **While a record waits**, `RefundPayment` and `RetryDeclinedRefund`, and `ReconcilePayment` `SEND_AGAIN` for a refund, refuse every refund of that payment (`OUTSIDE_RECORD_WAITING`), under the payment's lock. The same is asked just before a refund is sent: then nothing is sent and the request ends with a person (`PROVIDER_CALL_NOT_SENT`). While a refund is on its way no record is written (`EARLIER_REQUEST_UNDECIDED`). A refund that Fixora never asked for is not recorded either while one waits (amendment below), and it has no request, so nothing is written down for it (`REFUND_NOT_REQUESTED`).
- **Refused**, at the first two steps: a refund that is not owed (`REFUND_NOT_OWED`) or was never sent (`REFUND_NEVER_SENT`), more than is left of it (`MORE_THAN_OWED`), more than the charge together with every other refund, a record that is not the newest or was decided (`OUTSIDE_RECORD_REPLACED`), the same person twice (`SECOND_PERSON_NEEDED`), and everything `RefundPayment` refuses. Whoever may not ask for the refund again (OD-COM-002-05) may not write one down.
- **After a refund made by hand** (one that Fixora never asked for, amendment below) was recorded that covers this one, the money can still be written down, by the same two steps and with the same refusals (G-COM-005-47). The most is what is still owed plus what only refunds made by hand cover. From the confirmation on that refund stands for the others that were owed when it was recorded, and their open item is closed once nothing is left. So whichever is recorded first, the same amount is owed in all, as long as no refund that Fixora asked for was paid in between; then the order can make a difference. A refund that a person closed as not owed stays closed, also when one made by hand is recorded after that. And when a refund made by hand that covered only a part of this one is taken back, that part is owed again and gets an item; the rest stays closed if a person had closed it.
- **A report that it was paid after all** records nothing by itself. It opens an item for a person, as for every refund that did not go through.
- **Section 8.** Staff read `outside_limit_amount` when a refund made by hand covers something of this one: the most that can still be written down, and beside it `covered_by_hand_amount`, how much of this one that refund covers. The payer reads `given_back_outside` (amount and day) and what is still owed. Staff also read `outside_records` with the reference, both people, and whether a record waits, counts, was withdrawn or was replaced. The payer reads `covered` beside `given_back_outside` once other refunds give back what is left.
- **Section 15.** `payment.refund.outside.propose`, `payment.refund.outside.confirm` and `payment.refund.outside.withdraw` name the refund, the record, the person and the reason; the last two name both people. The reference is in neither.
- **Section 16.** `commerce.refund_outside_records` and `commerce.refund_outside_decisions` (confirmed or withdrawn; migration `_commerce-refund-outside-records.sql`). The database refuses a confirmation by whoever wrote the record, a second decision about a record, more than the refund, and a confirmation for a refund that is recorded as paid. Rows are never changed or deleted.

# Amendment 2026-12-30: a raise or a refund that the provider answered with "pending" (G-COM-002-16, G-COM-002-33; sections 7, 8 and 15)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, part "A raise or a refund that stays pending". No action, state, event, table or permission is new.

**The case.** The provider took a raise or a refund, answered "pending" and never reported on it. The request stayed open, and nobody could ask.

- **Section 7: `ReconcilePayment READ`** now asks the provider for such a request, and nothing is sent again. A refund is asked for by the provider's own number from that answer. For a raise the hold itself is read.
- **Section 7: `CONFIRM`** records what the read showed, by its id. A refund that was paid is recorded as paid. One that failed ends its request as a report of it would (`PROVIDER_DECLINED`), and the money is still owed. A hold that names this very raise and keeps exactly the asked amount is recorded as the raised hold. The same serves a raise that did arrive and whose answer was lost.
- **Nothing is in the way afterwards.** Once it is confirmed, the raised hold is charged or freed, and a further refund can be asked for, also when no report ever comes.
- **Once only.** A report that comes after the confirmation changes nothing. One that comes before it settles the request, and the confirmation is refused.
- **Proves nothing:** a refund that is still pending, not found or unreadable, and a hold that keeps the old amount or any other one, or that does not name this raise. The request goes on waiting. A hold that names this raise and keeps the old amount is no proof either that nothing arrived: a person looks.
- **Section 7: `CONFIRM_NOT_TAKEN`** also ends a raise that is pending, by two people, but only when its hold is gone and was never charged.
- **An ended refund that was shown as pending once** and is then not found by Fixora's number is asked for once more by the provider's own number from that read (G-COM-002-33).
- **Section 8.** Staff read `provider_read` for these requests too. The page says since when a request is pending and when it was last asked about.
- **Not decided:** what follows when a refund stays "pending" for good. That is an owner's question. A raise ends with its hold.
- **Not covered here:** a first hold, a new hold in place of another, a charge and a release that were answered with "pending". The next amendment serves them (G-COM-005-44).

# Amendment 2026-12-30: a hold, a charge or a release that the provider answered with "pending" (G-COM-005-44; sections 7, 8, 15 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, part "A hold, a charge or a release that stays pending". No action, state, event or permission is new.

- **Section 7: `ReconcilePayment READ`** asks the provider for such a request by the provider's own number of the hold. Nothing is sent again.
- **Section 7: `CONFIRM`, one person, by the id of the read.** What an answer means goes by what was asked for:

| Asked for | The hold stands with exactly the asked amount | The hold is cancelled or was never completed | The hold was charged |
| --- | --- | --- | --- |
| a first hold | recorded as made | the payment ends without a hold, and a new card can be entered | never recorded as a hold; an item stays with a person |
| a new hold in place of another | recorded as made, and the earlier one is freed | the earlier hold stays, and the new one can be asked for again | the same |
| a charge | proves nothing: the request waits | the payment ends uncharged | recorded as charged |
| a release | proves nothing: the request waits | recorded as freed | never recorded as freed: two people settle it |

- **"Never completed" counts as no hold** (ADR-0021: Fixora asks for a hold while the homeowner is not there, and never hands out what would be needed to complete it). Another amount, "not found" and an unreadable answer prove nothing.
- **The state of the moment decides.** A report, a dispute, a charge or another answer that came between the look and the confirmation refuses it. When the job has ended meanwhile, the recorded hold is freed by the regular check like every other one.
- **A hold confirmed late keeps its age.** It counts from the request, not from the confirmation, so a hold that has run out is not charged as if it were new: the homeowner is asked for a new one.
- **Reported as made after all, once "no hold" was confirmed:** nothing is recorded. One open item tells staff, however often the report comes, and a first hold takes no new card until that item is closed. Fixora has no record of such a hold, so staff cancel it at the provider.
- **Reported as made after the provider itself declined it (G-COM-005-59, 2026-12-30):** the same, also while the item that says "declined" is still open. The report gets an item of its own, once. Until two people settled that item no other card is held and nothing is charged; afterwards the payment goes on.
- **Another hold than the answered one is reported under the number of a decided request (G-COM-005-60, 2026-12-31):** the payment is known, so staff get the same item on it at once, whether the request had made a hold or was declined. Nothing more is held or charged until two people settled it. When the job was cancelled, its own hold is freed only after that too.
- **Section 8.** The staff view of a read names what it showed of the hold (`hold_shown`: `MADE`, `CANCELED`, `UNFINISHED`).
- **Section 15.** `payment.reconcile.read-result` and `payment.reconcile.confirm` name it too.
- **Section 16.** One new column, `platform.payment_closed_call_reads.hold_shown`, only on reads of a request for a hold. "Made" is never kept as the finding `SUCCEEDED`, which for a hold means "charged".
- **Two holds were named for one such request (G-COM-005-48).** For a first hold one person looks at every hold of the homeowner, and another one confirms that nothing was taken, never before 23 hours after the request; the same when only one was named and a hold was also reported that names no request of Fixora. For a new hold in place of an earlier one, and for a first hold once one of them was said to be charged, each is asked about by its own reference, one at a time, and two people settle each: gone, or charged and then recorded. One that stands settles nothing, also with exactly the asked amount: staff cancel it at the provider first. Once every one is settled, the payment of a first hold ends and a new card can be entered; an earlier hold stays.
- **The lost answer to such a request was found later (G-COM-005-51).** What a look or a report shows is about one hold. While more than one is named, one person cannot confirm it, and the same two ways serve the request. An answer of the call's own is applied all the same, and its item stays open: it stops a new card, also after a decline or a refusal, until two people closed it; and while the payment itself waits for the look at every hold, only that look ends the item. A report without an amount names a hold as any other. When a charge or a hold is recorded, a person keeps an item about another hold of the payment that is said to be charged.
- **Not decided:** what follows when a request stays "pending" at the provider for good. The same owner's question as for a refund.

# Amendment 2026-12-30: Fixora's fee after a refund, as the provider shows it (G-COM-005-41; sections 8 and 16)

**Status: in force for test money only. Recommended option taken under the part-owner's standing instruction.** No command, state, event type or permission is new.

- **Why.** A refund gives its share of Fixora's fee back to the company. When the refund fails later, that share can stay with the company (seen in the sandbox, 2026-12-29).
- **Section 8.** Staff read `provider_platform_fee`: what was taken, what went back to the company, what Fixora keeps, and when the provider showed it. It is the provider's own statement, read together with its list of refunds whenever staff check a refund. Fixora never works it out, and the fee split of the charge stays as recorded. The payer and the company do not read it.
- **Section 16.** `commerce.refund_fee_readings` (migration `_commerce-refund-fee-readings.sql`): one row beside a check of a refund, when the provider said it. The newest check with a row counts. Never changed or deleted.
- **Nothing moves by it.** A payout is worked out as before and is not too high by it. Whether the company gives that share back is an owner's question.

# Amendment 2026-12-29: whoever sets up a company's account does not pay it, and whoever confirms a refund took nothing does not repeat it (OD-COM-002-06, OD-COM-002-05; sections 7, 8 and 16)

**Status: in force for test money only; the final rule is the owner's, before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, arrow, event type or permission is new.

- **Section 7: `ReleasePayout`, `RetryFailedPayout`, `RepeatPayoutRelease` and `StartPayoutAgain`** refuse a person who had a hand in setting up the company's account at the provider (`PAYEE_SET_UP_BY_YOU`), for good and for that company only. The first two now also refuse the homeowner who pays for the job, as the other two did.
- **Section 7: `StartPayeeOnboarding`, `RenewPayeeOnboardingAddress` and `RecoverPayeeAccount`** (not its `LOOK`) record that person before the provider is asked. They refuse a person who released or repeated a payout of that company (`PAYOUT_SENT_BY_YOU`), so the rule holds in both orders; another staff member does the setup.
- **Section 16.** `commerce.payee_setup_people` (migration `0185`): company, provider, person, since when. Rows are never changed. The database itself refuses such a release and such a repeat, and the record of a person who already released or repeated. Commands and database take one lock per company and provider, so that a release and a setup at the same moment cannot both pass. Just before the money is sent Fixora looks once more at who released and who repeated; if one of them is in this list, nothing is sent (`PROVIDER_CALL_NOT_SENT`) and another person starts the payout again.
- **Refunds (OD-COM-002-05).** Whoever confirmed that a refund took nothing (`CONFIRM_NOT_TAKEN`), or that a recorded refund failed (G-COM-005-37), is refused by `RefundPayment` and `RetryDeclinedRefund` on that payment (`SECOND_PERSON_NEEDED`), until later refunds that are recorded as paid cover it. The one who asked the provider is not refused for that. Staff see who confirmed it (`not_taken_by_user_id`). The check of earlier refunds stays as it is.

# Amendment 2026-12-29: a charge that was sent more than once and then declined (G-COM-005-12 d; sections 7 and 8)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. It widens the amendment "a request that never arrived can be ended by two people" to one more case; no action, state, event, table or permission is new.

**The case.** A charge got no answer, was sent again under the same number, and that try was declined. The decline answers the last try only. The earlier one may have charged the card, so the charge was not tried again and nobody could end it.

- **Section 7: `CONFIRM_NOT_TAKEN` serves it too,** with every condition of that amendment. The proof is the hold itself: the provider shows it still on the card and not charged, in a read that began after the 23 hours and after the last possible answer. A hold is charged at most once, so this answers for every try.
- **Not proof:** a hold that was freed or ran out, that was charged with any amount, or that the provider does not show clearly. No new charge follows from this path. A hold that is gone ends its payment as before (G-COM-005-14).
- **When only a report said "declined"** and no try had an answer of its own, it is asked about as any lost answer, and the report refuses the confirmation (`REPORT_DISAGREES`). A charge declined at its only try needs none of this.
- **What follows.** The charge is still owed, and a `PROVIDER_NOT_APPLIED` item says so. A further try is `RetryDeclinedCapture`, with all its checks, by another person than the one who confirmed (`SECOND_PERSON_NEEDED`).
- **Section 8.** `not_taken` and `not_taken_at` are shown for it as well. The page says that the card was not charged, not that the request never arrived: it did arrive.

# Amendment 2026-12-29: a payout whose reports contradict each other (FIX-COM-005 box 4; G-COM-005-19, G-COM-005-26; sections 5, 7, 8 and 15)

Recorded as "recommended option taken under the part-owner's standing instruction, 2026-12-29" (`docs/01-business/founder-decisions/owner-decision-2026-12-29-payout-outcome-by-two-people.md`). **In force for test money only; the owner confirms it before live keys.** The text above is unchanged except where it says so.

It goes further than the owner's decision of 2026-12-02. That decision let a report move a released payout to `FAILED`, and left open what follows when a payout already `PAID` is reported failed ("Not decided" in the amendment "a failed payout and its retry"). It is decided now for one way only: two staff members, on the provider's own record. A report still never does it.

- **Section 5: two arrows are added to the Payout machine.**

```text
PAID -> FAILED
FAILED -> PAID
```

- **When.** The reports about a request contradict each other, came in an order that proves nothing, name a payout that nobody reported, or leave an answer unexplained. No rule picks one of them. Also when the payout was released by a report while the request itself was turned down.
- **Section 7: `ReconcilePayout`, `READ`,** for any request of the payout, also one that a later request replaced. The provider is asked about every payout named for that request. The read is kept with the person who asked. An open item shows the request from then on.
- **`CONFIRM` needs a second person** (`SECOND_PERSON_NEEDED`; the database refuses it too). Neither may be the payer or a member of the paid company. It names the read, and that must be the newest read of any request of this payout (`READ_REPLACED`; from now on also for the reads of the amendments above). A report or an answer added since refuses it (`REPORT_SINCE_READ`).
- **Found failed:** `PAID -> FAILED` or `RELEASED -> FAILED`. For a request that a later one replaced, or a payout that is `FAILED` already, the finding is recorded and no state moves. **No new money follows by itself:** another person than the one who confirmed starts the retry, with every check of a retry.
- **Found paid:** `FAILED -> PAID`, or `RELEASED` then `PAID`, only when exactly one payout is paid with exactly the asked amount and currency, every other one named for the request failed, and no other request of the payout can have paid (`OTHER_REQUEST_UNDECIDED`).
- **The recorded reference on `FAILED -> PAID`.** A payout keeps the reference of its last request, written once; until now only a retry could clear it (amendment "a failed payout and its retry"). Second exception: when an earlier request is found paid, the payout takes the reference of that one. The database allows `FAILED -> PAID` only when the newest confirmed check of this payout found exactly this reference paid, and it refuses every other change of a recorded reference. Amount, currency, company and payment stay fixed. The replaced reference stays on its own request's call record.
- **Paid twice is not settled.** When two requests of the payout may have paid, neither is confirmed and the item stays open. When a second one is reported paid after the payout was recorded as paid, an item opens again.
- **One item stays open until then.** `ResolveReconciliationItem` refuses the items of such a request (`PAYOUT_STUCK`). `ReconcilePayments` opens one when a request that was sent again is undecided and nothing shows it, once no answer can come any more. It asks the provider nothing.
- **`RepeatPayoutRelease`** is refused (`PROVIDER_REPORTED`) only by a report about the request that is sent again, or one that names no request of the payout. This replaces "any provider report about the payout" in point 4 of the amendment "a second person sends a stuck payout again". A report about an earlier request is judged by the rules of a retry. The same request number, the 23 hours and the second person stay.
- **Section 8.** Each release request also carries `outcome_step` (`ASK_PROVIDER`, `CONFIRM_FOUND` or null), `outcome` (`PAID`, `NOT_PAID`, or null while it is not certain), and `provider_read` carries `read_by_user_id` when another person must confirm.
- **Section 9.** No new event: `PAYOUT_FAILED` and `PAYOUT_PAID` announce the two moves, so the last event says what is true.
- **Section 15.** `payout.reconcile.read` and `payout.reconcile.confirm` with the reason, the read and its result. `commerce.payout_outcome_reviews` keeps who read, who confirmed and the reference found paid; a read is confirmed once and no row is deleted.
- **Still without a command** (register G-COM-005-19): a request sent more often than payouts are named for it, a payout that no reference names (both have one since the next amendment), a `RELEASED` or `PAID` payout that holds the reference of another provider payout than the one found paid (`PROVIDER_REFERENCE_MISMATCH`; the item stays open), one paid with another amount, and two that were paid.

# Amendment 2026-12-29: a payout request that no named payout explains (G-COM-005-19, G-COM-005-9; section 7)

Recorded as "recommended option taken under the part-owner's standing instruction, 2026-12-29". **In force for test money only; the owner confirms it before live keys.** It extends the amendment above to two cases: a request that was sent more often than several payouts are named for it, and a request for which nobody named a payout. No state, event, permission, route or Commerce table changes.

- **Section 7: `ReconcilePayout`, `READ`,** then asks the provider for every payout of the company's account since the request, instead of the named ones. It serves a stuck payout (`RELEASE_PENDING`) too, also one whose request was sent again and then refused or declined: that one could only wait for a report. Two people settle it, by all the rules above.
- **Which payouts belong to the request:** those named for it, and those that carry its operation id in their own data.
- **Found paid:** exactly one of them is paid, with exactly the asked amount and currency, and every other one failed.
- **Found failed:** there is at least one, and every one failed. That finding then answers for every attempt of the request, so the rules of a retry accept it.
- **Nothing is settled** when the list is not complete, a payout named for the request is missing from it, none belongs to the request, one is still on its way, two were paid, or the amount differs. Nor when a payout that a report named for this request carries the operation id of another request: nobody can say whose it is. Nor when the list was read within five minutes of the moment until which the request's last attempt could answer. Also not when the list holds a payout of the same amount that did not fail and carries no operation id: it may be the one. The payout stays blocked, with its item open.
- **An empty list proves nothing.** Nobody can confirm from it that the request never arrived.
- **A "paid" report that names the request only in the payout's own data** (G-COM-002-20) still moves nothing, and it still ends one person's read of the named payouts. The whole list can be read after it, and must show that payout. A report that names no payout stops this read too.
- **Payouts that carry no operation id, did not fail and have another amount** settle nothing by themselves. `provider_read.unnamed_payouts` says how many there are, and the staff page tells whoever confirms to look at them first. When the list settled nothing, the page says why: `provider_read.too_early_until` when it was asked for too soon, or these payouts, because one of the same amount may be the one.
- **Not offered** for a request that provably moved no money (`StartPayoutAgain` serves it), nor for one that the provider was too busy for and about which nothing was said, while `RepeatPayoutRelease` can still send it.
- **`CONFIRM` is refused** once the request was sent again or anything was reported since the read (`REPORT_SINCE_READ`).

# Amendment 2026-12-29: a new hold for a new total, or for a hold that ran out (sections 5, 7, 8 and 16; ADR-0023 RH-11 to RH-15; G-HO-013-H5-1)

**Status: in force for test money only, with the independent approval of the pull request that adds it; looked at again before live keys.** Recommended option taken under the part-owner's standing instruction; not a separate answer.

- **Section 5: no state and no arrow is new.** The payment stays `AUTHORIZED`. The new hold is its next numbered hold, and a charge takes the newest one, as after a raise.
- **Section 7: `AdjustAuthorization`** (the payer) now has two ways. The hold is raised where the account can do that. Otherwise, after a declined raise, and always with another card, a new hold is asked for and takes the place of the old one. The command accepts the reference of another card.
- **Also for a hold that ran out.** A hold older than the provider keeps one (seven days) can be replaced for the same approved price. A younger one of the same price cannot (`SCOPE_VERSION_ALREADY_HELD`).
- **The company's account (G-COM-002-7).** A new hold of the same total, once the earlier one ran out, needs an active account at the provider, as a first hold does, on any card; otherwise `COMMERCE_PAYEE_NOT_READY`. A higher total for approved extra work never waits for it, on any card.
- **Refused** while an earlier request of the kind is open or unclear, once a charge was asked for, and once anything says that a hold of this payment was charged (`CHARGE_REPORTED`). The database holds the rule of one open replacement for each payment.
- **Section 7, Command contract.** `ReleaseReplacedHold` (Internal): frees one replaced hold, whole and once. It has no route and no permission. It is recorded together with the new hold and sent by the regular check of the card holds. The payment does not move. When it is refused or unclear a person gets an item, and nothing waits for it.
- **`CapturePayment`** is refused with `CHARGE_REPORTED` when anything says that a replaced hold was charged. The same is asked again just before the send.
- **Declined.** Nothing changes: the old hold stays, the new total is not shown as held, and a person gets an item. The homeowner can come back at any time and enter another card.
- **Unclear.** Nobody is charged and nothing further is asked for until it is settled. A person asks the provider; what it shows is confirmed as for a first hold. When it shows nothing, two people end the request after the 23 hours (G-COM-002-16), and it can be asked for again.
- **`PreparePaymentEntry`** also serves a payment that waits for a new hold, not only one without any hold.
- **Section 8: `GetPaymentStatus`** says besides `hold_raise` why a new hold is needed and that two holds may show for a short time (`hold_replacement`).
- **Not decided, so not built: OD-COM-001-01.** Whether staff may charge the old total when no card holds the new one, and who then carries the difference.

# Amendment 2026-12-29: one of two card holds is in doubt (sections 5, 7, 8 and 15; ADR-0023 RH-14; G-HO-013-H5-1)

**Status: in force for test money only, with the independent approval of the pull request that adds it; looked at again before live keys.** Recommended option taken under the part-owner's standing instruction; not a separate answer. It adds no command, state, event, permission or table: `ReconcilePayment` settles both cases, one person with `READ` and another with `CONFIRM`.

- **A hold that a new one replaced is said to be charged.** The provider is asked about that hold, by the request that made it. What it shows is about that hold only, and so is what a confirmation sets aside: anything said about another hold of the payment still counts.
  - **Charged:** the charge is recorded with its real amount, as in the amendments above, and every other recorded hold is freed (`ReleaseReplacedHold`), so Fixora never charges two. Refused while a charge of another hold is unclear, and when a charge is already recorded (`CAPTURE_ALREADY_RECORDED`).
  - **Gone, or still on the card, and not charged:** the report is set aside, and the new hold can be charged. When the replaced hold is still on the card, an open item says that it has to be freed. When the newest hold is the one that is gone, the payment ends as for every hold that is gone; what is said about the earlier one keeps an item until it is settled too. A charge of the new hold that was asked for and stopped is still owed, and an item says so.
- **The answer to the charge of the new hold was lost, and that hold is gone.** The confirmation that nothing was charged needs every other hold settled, so staff are offered the other hold in doubt first. The look that shows the hold gone closes the request with a person; its item stays open until a second person confirms. After that look a report or an answer that says "charged" is no longer applied by itself: two people record it.
- **A charge that answers late.** The provider's own answer that a charge worked counts from the moment it is saved. It refuses the confirmation that nothing was charged, every other charge, new hold, release or new card that a report of a charge refuses, and the closing of the last item. When the request was closed by then, also after the payment ended, a person gets an open item (`PROVIDER_ANSWER_CONFLICT`).
- **A new hold for another amount than asked.** It is never recorded as the hold of the payment and never charged. Once the provider shows it gone, the request ends, the earlier hold goes on, and the homeowner can ask again. One person confirms that, unless something ever said that it was charged: then two. When it was charged, two people record that charge. While it stands, the item stays and no other new hold is asked for. It is settled first: only then can the provider be asked about the earlier hold.
- **The item stays as long as the doubt.** While something says that a hold was charged and that charge is not the recorded one, the payment has an open item about that hold, and the last one cannot be closed (`REQUEST_STUCK`). It opens at once when a report names a hold that a newer one replaced, also after that hold was reported freed.
- **Section 8.** Staff see each such hold and can ask about it from the payment. The homeowner reads that a person is checking while a doubt lasts, and after a recorded charge that the bank may still show another hold for a short time, that a hold is not a charge, and to contact support about a second charge.
- **Not decided, so without a command:** two charges of one job. The first is recorded; the second keeps an open item that cannot be closed while the provider shows that charge or a dispute of it was reported, nothing is paid out or refunded by itself, and an owner's rule is needed. Who bears the difference when the charge is lower than the approved price is OD-COM-001-01.
- **One request about which several holds were named** is settled hold by hold: the amendment of 2026-12-30 below.

# Amendment 2026-12-30: one request, several holds, and one of them may be charged (sections 5, 7 and 8; ADR-0023 RH-16; G-HO-013-H5-1)

**Status: in force for test money only, with the independent approval of the pull request that adds it; looked at again before live keys.** Recommended option taken under the part-owner's standing instruction; not a separate answer. It adds no command, state, arrow, event, permission or table: `ReconcilePayment` settles each hold, one person with `READ` and another with `CONFIRM`.

**The case.** The provider named two different holds for one request: a request for a new hold in place of an earlier one, or a first request once something said that one of its holds was charged. One that is gone says nothing about the other, so until now nobody could ask and the payment waited for good.

- **One hold at a time.** Fixora picks the hold and asks for exactly that one: first one that something says was charged, then the others. After a look that showed the hold neither gone nor charged, the next look asks about another one. While a charge or another request about the money of this payment is on its way, nobody asks.
- **Two people for each hold,** whatever the read showed, never the payer and never a member of the company.
- **A read counts only while it is the newest news.** Any report about any of these holds, or about their request, that is stored after the read began refuses the confirmation (`REPORT_DISAGREES`), and a hold that was already settled is asked about again. Reports about a charge that is recorded are not counted: they are about that one.
- **Gone:** the hold is settled, and nothing else moves while another one is left. The open item stays, and closing the last one is refused (`REQUEST_STUCK`).
- **Charged:** the charge is recorded with its real amount, as in the amendments above. An earlier hold of the payment is freed only after that, by the regular check. The page shows the charged amount beside the approved one before anybody confirms.
- **Every hold is gone:** a first request ends its payment (`AUTHORIZATION_PENDING` to `AUTH_FAILED`), and a card can be entered again. A request for a new hold ends, the earlier hold goes on, and the homeowner can ask again. When a hold of a first request was also told of without its name, or one that names no request, the homeowner's whole list is read next (amendment "every hold of a request is gone").
- **A dispute always wins:** a hold whose charge was disputed is never confirmed as gone.
- **Two of them were charged:** the first is recorded; the second is not, and its item cannot be closed. That case needs an owner's rule (above).
- **Without a command yet:** a request for a new hold that two people had ended as "it never arrived", and for which several holds were reported afterwards, one of them said to be charged. Nobody can ask about one of them, the item stays, and nothing is charged. It blocks live keys (G-HO-013-H5-1).
- **Section 8.** `reported_charge.holds_to_settle` says how many of the holds are left.

# Amendment 2026-12-29: a dispute that an ordinary payment cannot show (G-COM-005-34; sections 7 and 8)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** It extends the rule of the amendment for G-COM-005-16 to every charged payment that does not read `DISPUTED`. No state, arrow, event, permission or table changes.

- **When.** A dispute of the charge was reported, the provider confirmed the report, and the rules refused it or Fixora could not record it. That is always so after a part was refunded.
- **Section 7.** `RefundPayment`, `RetryDeclinedRefund`, `SEND_AGAIN` and the claim just before a send refuse with `DISPUTE_REPORTED` until a staff check at the provider (`CheckPaymentDisputes`) says how every dispute ended. Closing the item alone no longer opens the refund. The check is now taken for such a payment too.
- **What counts.** What the check shows as given back by the bank leaves no second time: refunds and that amount together never exceed the charge. Won, or an inquiry that ended, gives nothing back.
- **The provider shows no dispute at all,** in a list read to its end, and none is recorded on the payment: nothing was given back. This counts only when no report said that the bank took the money (`CLOSED_LOST`, `FUNDS_WITHDRAWN`) and no other check of the payment may have shown a loss (it found a loss, an open or an unknown dispute, or a known one missing); otherwise nothing is settled and the commerce lead is told. A person still closes the item, and another one asks for the refund. Of a charge that two people recorded this answer still settles nothing.
- **The provider never shows a dispute that was reported** (`MISSING_DISPUTE`, and the point above does not settle it). What the bank gave back stays unknown, but what is in no dispute can be refunded: the highest amount that was reported of each dispute stays aside, all of them together, and only the rest of the charge can go. Also for a charge that two people recorded. Only while every report names its dispute and an amount, no item about one is open, and no check of the payment ever showed more than the reports tell of: a dispute nobody reported, a larger amount, or one of them open or ended. It frees nothing else: no payout goes, no newer payment of the job is charged, and the homeowner is not said to have that amount back.
- **Two people, up to the send.** When the person who asked for a refund then closes an item about the dispute, or asks for the check, that refund is not sent. Another person asks for it, or sends it again (`SEND_AGAIN`).
- **Two people.** Whoever asked for the check, or closed an item about the dispute, neither asks for the refund nor repeats it (`SECOND_PERSON_NEEDED`).
- **Any report after the check** leaves it open again.
- **What does not change.** An ordinary payment that reads `DISPUTED` has no refund, and its payout rule is the same. Who bears a lost dispute is not decided (G-COM-005-6).
- **The payout.** Once staff asked for a check of such a payment, its payout is refused with `DISPUTE_RECORDED` unless the latest check says that nothing was given back. Without a check, closing the item lets it go as before (G-COM-005-4). While no item about the dispute is open, one item (`SWEEP_ADVANCE_FAILED`) names the payout that waits; it cannot be closed (`PAYOUT_STUCK`) until a check lets the payout go.
- **Section 8.** Staff see `dispute_return` for such a payment, `dispute_left_aside` (what a refund leaves aside while the provider does not show a reported dispute), and `recorded_charge`: whether two people recorded the charge, so no payout follows. The payer is told nothing of the dispute; while it leaves open what is owed, or gave money back, a refund that did not go through is shown without the words that Fixora still owes it.

# Amendment 2026-12-29: staff find the provider's record, and a refused key is seen (G-COM-002-5, G-COM-004-9; sections 8 and 14)

Plan: `docs/implementation/G-COM-002-5-plan.md`. Test money only; no permission and no table is added.

- **Section 8 (`GetReconciliationStatus`, already listed; its answer).** Each open item also carries `provider_record`: the provider's reference, the reported amount and its time, or null when no report of the provider opened the item. This list and `ListUnreadableProviderEvents` (G-COM-006-3: an event's id, type and account) are the only answers that name something at the provider's side for a report; the card entry names the company's account. The route of this one needs `payment.staff-read`. No answer to a homeowner or a company, no log line and no audit row holds it.
- **Section 14.** A read of the provider that the API makes and that fails is counted by the read and its stable error code (`payment_provider.read_failures`). A wrong key, and an account the key may not use, count as `PROVIDER_REJECTED` here, although the caller gets the unclear code (ADR-0021 SC-8). `PROVIDER_REJECTED` and `PROVIDER_INVALID_RESPONSE` open one record under Job failures, `commerce-staff-provider-reads`; the next read the provider answers closes it. It changes no payment, payout or request.

# Amendment 2026-12-29: the company's account must be active at the provider (G-COM-002-7; sections 7, 9, 11, 15 and 16)

Recorded as "recommended option taken under the part-owner's standing instruction", with ADR-0021, amendment "a company is charged for and paid out only while Stripe says its account is active". In force for test money. The text above is unchanged except where it says so.

It replaces "the payee is active exactly when it is recorded" (amendment 2026-12-01) and "the payee is active from then on" (amendment 2026-12-02, onboarding). A recorded account says only that the company has one.

- **The rule.** A company is active when the provider's last answer about its account is `ACTIVE` and is no older than 15 minutes. No recent answer is unknown, and unknown allows nothing.
- **Section 7: `PreparePaymentEntry` and `AuthorizePayment`** are refused with `COMMERCE_PAYEE_NOT_READY` otherwise. The payment stays `CREATED`. No card is asked for and nothing is held.
- **Section 7: payouts.** `PAYEE_NOT_ACTIVE` and, new, `PAYEE_STATUS_UNKNOWN` make a payout not eligible. Just before a payout is sent the provider is asked once more, and only that answer counts. `PAYEE_NOT_ACTIVE` ends the request without sending it. `PAYEE_STATUS_UNKNOWN` ends it only when no call of it was ever recorded, so it is certain that nothing was sent. The item `PROVIDER_CALL_NOT_SENT` stays, and staff can start the payout again (`StartPayoutAgain`), with every check. A request that was tried before stays open, except for a repeat, which can be asked for again. This differs from an unanswered claim or risk read, which always leaves an untried request open.
- **Never blocked:** `CapturePayment`, `AdjustAuthorization`, a hold that replaces one for approved extra work under way, `RefundPayment`, the release of a hold, disputes, reads, and every answer of the provider.
- **Job.** The provider is asked on the `payments` queue about the companies whose waiting payouts lack only this answer. A payout whose company has a recent answer is evaluated right there, in a transaction of its own after the question, exactly as `EvaluatePayouts` does it: at most it goes to `HOLD`, and it is never released. The two jobs walk the payouts page by page at different places, so with several pages the answer would otherwise have run out before `EvaluatePayouts` came to the payout. `EvaluatePayouts` itself still calls no provider.
- **Time limit.** Where somebody waits for the reply, the question gets 3 seconds (an engineering setting). After that a recent stored answer decides; just before a payout is sent it counts as no answer. An answer that comes later is stored for the next decision.
- **Section 9.** `RECONCILIATION_EXCEPTION_CREATED` version 2 has the new kind `PAYEE_NOT_READY`: one open item per company. It names no payment and no payout; the staff list names the company. Staff close it with a reason; a member of the company may not.
- **Section 15.** A refusal writes no audit row, because nothing changed. The item and its closing are recorded as every item is.
- **Section 16.** `commerce.payee_status_readings` (each answer and when it was asked) and `commerce.payee_status_items` (the company of an item). Rows are never changed or deleted.

# Amendment 2026-12-29: a company sees its own payout amounts only (OD-W6-20 option A; sections 8 and 9)

Recorded under the delegated authority of the engineering lead for spec amendments. The text above is unchanged and reads together with this note. **Replaced here:** the statements above that the company sees the amount of a decision, that it sees `CHARGED` with that amount, and that its answer has `given_back`.

- **Section 8.** In the answer of `GetContractorPayouts`, `unfinished_jobs` holds `work_order_id`, `outcome` and `decided_at`. What the homeowner was charged and what the homeowner got back are no longer answered, and the query no longer reads them. OD-W6-20 option A gives a company its own payout amounts and statuses; the amounts of the homeowner went beyond it. The owner may widen it again.
- **The company's own amount.** A payout of such a job, if there is one, is in `payouts` with its amount and the same `work_order_id`.
- **Route.** `GET /api/v1/contractors/{contractorId}/payouts/v2` (`listContractorPayoutsV2`), same permission. `listContractorPayouts` is retired in place: its contract stays, and its `unfinished_jobs` is always empty.
- **Unchanged.** What the homeowner and staff see, `pay_waiting`, the outcomes and when each applies.

# Amendment 2026-12-29: a provider event that cannot be read reaches a person (G-COM-006-3; sections 7, 8, 9, 15 and 16)

Recorded as "recommended option taken under the part-owner's standing instruction", with ADR-0021, amendment "an event that cannot be read reaches a person". In force for test money. The text above is unchanged.

- **Section 7: `ProcessProviderWebhook`** also takes an event that the adapter proved authentic and cannot read (not one that a defect of Fixora's own code stopped: that one is refused, so the provider sends it again). It keeps the event's id, type and account, and opens one item of the new kind `UNREADABLE_PROVIDER_EVENT` for the provider, or adds the event to the open one. No payment, refund, dispute or payout is read or changed.
- **None is lost.** Every such event is kept with an item, once and ever, also in a flood: the provider is answered 2xx and does not send it again. Only what the staff list shows at once is bounded: at most 10 of one type and 50 in all, one of each type before a second of any, with the total.
- **Section 8: `ListUnreadableProviderEvents`** (`payment.staff-read`) answers every event of one such item, open or closed, 50 a page. Here and in `GetReconciliationStatus` each event names the company Fixora holds the account for, or none.
- **Closing.** `ResolveUnmatchedReconciliationItem`, with a reason. The item's version moves with every event added, so it cannot be closed on a list that lacks one. The next new event opens a new item.
- **Section 9.** `RECONCILIATION_EXCEPTION_CREATED` version 2 has the kind, with a null `payment_id`. It is published when an item opens, not for each event, and names no event.
- **Section 15.** Nothing new: the closing is audited as before.
- **Section 16.** `commerce.unreadable_provider_events`. Rows are never changed or deleted.

# Amendment 2026-12-29: a hold names what the payer saw (G-COM-005-33; sections 7, 8 and 15)

Recommended option, taken under the part-owner's standing instruction; test money only, looked at again before live keys.

- `AuthorizePayment` and `AdjustAuthorization` carry the approved scope version that the payer read with its price (`scope_version_id`). When another one stands, the answer is `VERSION_CONFLICT` and nothing is asked. The payment's own version does not tell, because approving extra work does not change the payment.
- **The API.** `authorizePaymentV2` and `adjustAuthorizationV2` require it. The first versions are retired in place and hold nothing.
- The amount is still read by the server and never sent. `CreatePayment` holds nothing and names no scope.

# Amendment 2026-12-29: a payout report that names nobody holds back a second payout (G-COM-002-20, part 3; sections 7 and 16)

Recorded as "recommended option taken under the part-owner's standing instruction" (design adopted 2026-12-25), with ADR-0021, amendment "a payout report always says whose account it came from". In force for test money. The text above is unchanged except where it says so.

- **The rule.** `RetryFailedPayout`, `StartPayoutAgain`, `RepeatPayoutRelease` and the claim just before a send refuse with `PAYOUT_REPORT_UNMATCHED` while the provider reported, from the account of the payout's company, a payout "made" or "paid" that names no request and no payout Fixora knows. The report must not be older than the first request of the payout that was sent before; when a request is sent again (`RepeatPayoutRelease`), its own first send counts, also when the payout has no other request; five minutes are allowed for clocks that differ (an engineering setting). The amount need not match.
- **What ends it.** Another report or answer ties that payout to a request: the ordinary rules then decide. Or a person closes its `UNMATCHED_PAYOUT` item with a reason. That person does not send the payout again (`SECOND_PERSON_NEEDED`); another person does. When the person who released the payout closed it, a third person sends it again, after that (next amendment, G-COM-005-23). A later report about the same payout needs a new look.
- **This changes, for payouts only,** "closing an item never settles its report" (G-COM-004-9 plan, D-4).
- **Section 7: `ResolveUnmatchedReconciliationItem`** refuses a member of the company whose account sent the report, because closing the item lets a payout to that company go.
- **Section 8: `GetReconciliationStatus`** names that company on the item (`payee_organization_id`).
- **Not held:** the first send of a payout, because nothing of it was sent before. A payout report of another company, or of an account Fixora does not hold.
- **Two at the same moment.** A report that joins no call locks its company until it is saved, and so does the claim of a send. The claim therefore waits for the report and then sees it. The order is: requests, company, payment.
- **Section 16.** `commerce.provider_event_facts.payee_provider_reference_id`: the company whose account sent a payout report. Empty for every other report, for an account Fixora does not hold, and for rows from before; those stop nothing.

# Amendment 2026-12-29: who may send a payout again when its releaser judged something (G-COM-005-23; section 7)

Recorded as "recommended option taken under the part-owner's standing instruction", not a separate answer. In force for test money only and looked at again before live keys. It changes points 2 and 5 of the amendment "a second person sends a stuck payout again" (2026-12-24).

- **The case.** Ana releases a payout and the provider is too busy. Then Ana closes the item about a dispute, or asks for a check. Until now nobody could send the payout again.
- **The rule.** `RepeatPayoutRelease` is allowed to a person who neither released the payout nor judged anything about it, and who asks after the releaser's last judgement. "Judged" is the list of point 2, the item of a payout report that names nobody (G-COM-002-20, part 3), and the confirmation of what the provider shows of a refund of the payment: that it was paid, that it took nothing, or that one recorded as paid had failed (G-COM-005-17, G-COM-005-37). Such a confirmation counts for every command that sends the payout. Whoever only asked the provider about the refund has judged nothing, as in OD-COM-002-05: the read decides nothing until another person confirms it. A check of the disputes is different: its answer takes effect by itself, so asking for it counts.
- **Who is refused for good:** whoever released (server and database), and whoever judged anything about the payout, at any time (`SECOND_PERSON_NEEDED`).
- **The releaser judges after the press.** Nothing is sent. The repeat ends, and somebody has to ask again. This is checked before the send and once more in the claim.
- **What "after" means.** The database clock at the moment the judgement is written, against the start of the transaction that recorded the repeat. An item closed but not yet committed is still open to the press, and an open item refuses it. An item keeps that moment in its own column (`closed_at`), which only this rule reads; `updated_at` stays the start of the transaction. An item closed before the column existed counts as closed after every press. When the releaser has such an item, every send would be stopped, so nobody is offered or allowed the repeat (`JUDGED_AT_UNKNOWN_TIME`).
- **Unchanged:** the same operation id, the window of 23 hours, one send for each press, and every other check. `StartPayoutAgain` stays refused in this case (`EARLIER_REQUEST_UNDECIDED`), because the first request may have arrived.
- **The staff view.** `way_out` now says `SEND_SAME_AGAIN` in this case. `way_out_refused` says why it does not when the releaser closed an item at an unknown time; the page then says what to do instead.

# Amendment 2026-12-29: a hold or a charge about which the provider's words do not fit together (G-COM-005-29; sections 7 and 8)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, arrow, event, permission or table is new.

- **When.** The request for a first hold is closed because its answer and a report disagree (`PROVIDER_ANSWER_CONFLICT`), or because its number had already carried another request (`PROVIDER_CALL_MISMATCH`), and the payment still waits (`AUTHORIZATION_PENDING`). The second also for a charge.
- **Section 7: `READ`** asks about the hold itself when everything that was said about the request names exactly one hold. It sends nothing.
- **Section 7: `CONFIRM`** ends the payment (`AUTHORIZATION_PENDING` to `AUTH_FAILED`) when that read showed the hold gone and never charged. The homeowner can enter a card again. A second person always confirms (`SECOND_PERSON_NEEDED`), and a report since the read refuses it (`REPORT_DISAGREES`).
- **The hold was charged.** After a disagreement two people record it, as every reported charge. When the hold is that of the other request under the number, nobody records it (`NOT_CONFIRMABLE`).
- **Nothing names a hold,** because the number had carried another request for one: `CONFIRM_NOT_TAKEN` applies with its rules. The read also searches all of this company's own account at the provider for the number, because the other request may have been for another homeowner. A hold found there, or a search without an answer, proves nothing to the good.
- **A charge whose number had carried another request** is judged by the payment's own hold. Gone: the payment ends; one person confirms that, or two when something had said that it was charged, also the saved answer of the other request when it names this hold or none. Charged, whatever the amount and also exactly the one asked: two people record it without a fee, because this request was never sent. Standing: it can be tried again when the other request's answer was lost, or it was declined or not taken.
- **The other request.** After such a charge is settled, its item stays open unless that request took nothing by its one answer, or charged this payment's own hold and that charge is recorded: it may have charged another homeowner's. The item stops neither a new try nor a new card, and a person closes it.
- **Two holds are named, or a conflict names no hold, also beside a named one:** see the next amendment.
- **Still without a command** (register G-COM-005-29): a number used for another kind of request; a valid hold of another homeowner; a charged hold of the other request; a hold that only the search finds; a charge whose number had carried a charge that succeeded on another hold, or a request for a hold, while its own hold is not gone. The last item stays (`REQUEST_STUCK`).
- **Section 8.** No field is new: staff see the read in `provider_read` and `reported_charge`, or in `not_taken`. When no read can settle it, or a confirmation of what was shown is always refused, every field of `reported_charge` is null, and the page sends staff to the commerce lead.

# Amendment 2026-12-29: every hold of a request is gone (G-COM-005-15; sections 7, 8 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction, not a separate answer.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, arrow, event or permission is new; one table is (section 16).

**The case.** The provider told of a hold for a first request, and no single one can be asked about: two different holds were named, one was told of without its name, or beside the one known hold another one was reported that names no request of Fixora. One hold that is gone says nothing about the other, so nobody could end the payment.

- **When.** The payment waits (`AUTHORIZATION_PENDING`), the request was sent, and it is closed or its own answer was lost. A request whose number had carried another one is never served: that one may have been for another homeowner, whose holds this list does not show (G-COM-005-29).
- **Section 7: `READ`** asks the provider for every hold of this homeowner at this company since the request, once the request can no longer arrive (23 hours, and the last possible answer). It sends nothing. The read counts only when all of this is true:
  - the list was read to its end;
  - it shows at least one hold of this request, and every hold that an answer or a report named;
  - every hold of this request in it is cancelled, and nothing was ever received on it or reported as charged or disputed;
  - every other hold in it names another request of Fixora. One that names none stops it, also when it is gone.
- **Section 7: `CONFIRM_NOT_TAKEN`** by another person ends the payment (`AUTHORIZATION_PENDING` to `AUTH_FAILED`), and the homeowner can enter a card again. Refused as in the amendment of G-COM-002-16, and when anything was told of a hold since the read began (`REPORT_DISAGREES`).
- **One person's `CONFIRM` of a wrong hold that is gone** (amendment of 2026-12-25) is refused (`REPORT_DISAGREES`) while a hold was reported since the request that names no request and no hold that Fixora knows. Two people then decide on the whole list.
- **After the payment ended** by one person or by two: when the provider tells of a hold of the request, the payment gets an open item (`PROVIDER_ANSWER_CONFLICT`) and no new card is held for the job, also not one that was asked for already. Closing that item after a look at the provider lets a new card through. When another report comes after the person loaded the page or while they close the item, that closing is refused (`VERSION_CONFLICT`) and the person looks again. The same for every report that joins an open item, of its request, also a payout's, or of the same record at the provider when no payment is known: it raises the item's version, once. A report that finds the item just closed gets one of its own. A dispute report whose charge nobody knows does not join: after the closing it gets its own item.
- **A hold that only the list showed** counts like a named one: a charge or a dispute of it refuses the confirmation, and after the end it opens the item and stops a new card for good.
- **"It never arrived" for a hold request** (amendment of G-COM-002-16), a first one or a new one in place of an earlier one, needs the list as well when a hold was reported since the request that names nothing that Fixora knows: read to its end, with holds of other requests of Fixora only.
- **A new hold in place of an earlier one (ADR-0023)** is not ended this way: the hold that counts stays. Its request is closed only by "it never arrived". In the list it counts as another request of Fixora.
- **Section 8.** `not_taken.every_hold` says that the question is about every hold; `hold_gone` is true when the read proves it.
- **Section 16.** `commerce.not_taken_reads.hold_gone` is also used for a first hold, with this meaning. New: `commerce.not_taken_read_holds`, the provider's references of the holds of the request that such a read showed. Append only, CONFIDENTIAL, kept like the read.
- **A raise of a hold to another amount than asked** needs no command of its own: the earlier hold stays the recorded one, nothing is charged beside it, a person looks at the item and closes it, and the homeowner can ask for the raise again. A provider that holds more than the approved price may refuse to lower it; the raise then reads as not raised, and staff are told.
- **Still without a command** (register G-COM-005-15): a hold in this homeowner's own list that names no request of Fixora. The payment waits, and the last item stays (`REQUEST_STUCK`).

# Amendment 2026-12-30: a payment is shown as of one moment (section 8)

- `GetPayment`, `GetRefund`, the staff view and, for a held payment, `GetPaymentStatus` read a payment with several statements. When the payment, one of its requests or, for staff, one of its items moved meanwhile, everything is read once more under the payment's lock. So a query never shows the state from before a provider's answer beside what the answer brought.
- An unchanged payment is not locked. `GetPaymentStatus` asks Service Execution for the approved price before that lock, never under it.
- Commands answer after they locked or saved the payment. Those that only ask the provider do neither, so their answer is read in the same way: `CheckCaptureAgain`, `CheckPaymentDisputes`, and `ReconcilePayment` with `READ` or `SEND_AGAIN`. What they decide does not change.
- The homeowner's page reads the status and then the payment. Both carry the payment's version. When the two differ, the page reads both again at once, at most twice; if they still differ it shows the last answer and reads again after five seconds.

# Amendment 2026-12-30: a refund that was paid while a dispute was being reported (G-COM-002-26; sections 5, 7 and 8)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last parts. No state, arrow, event, permission or table is new.

- **When.** A refund was sent, and the dispute of the same charge was recorded before the provider's answer. The payment reads `DISPUTED`, and the answer that the refund was paid is refused: a report or an answer alone records no refund beside a dispute.
- **Section 7: `READ` and `CONFIRM` by two people.** Another person than the one who asked the provider confirms it (`SECOND_PERSON_NEEDED`), also when the provider shows exactly what was asked, and only when the provider's list of refunds was read to its end. For a charge that two people recorded (G-COM-005-16) one person is enough, as before.
- **Section 5.** The payment stays `DISPUTED`. `REFUND_COMPLETED` says how much of the charge was refunded. When that refund fails afterwards, its record is taken back by two people (G-COM-005-37), and the payment stays `DISPUTED` too.
- **What does not change.** No refund can be asked for or sent beside a dispute. Together never more than was charged, and the whole charge as one refund is refused as on a `CAPTURED` payment (OD-COM-003-01). The payout stays refused (`REFUND_RECORDED`). Who bears a lost dispute is not decided (G-COM-005-6).

# Amendment 2026-12-30: a card that does not accept the raise of a hold (G-HO-013-H5-1; sections 7 and 8; ADR-0023 RH-11)

**Status: in force for test money only; looked at again before live keys.**

- **Section 7: `AdjustAuthorization`.** A raise that the provider refused outright counts like a declined one: the next request is a new hold in place of the old one, not the same raise again. A raise that never arrived is still raised again.
- **Section 8: `GetPaymentStatus`.** `hold_replacement.method_not_accepted` says which card was declined for the new total: `EARLIER_CARD`, `ENTERED_CARD` or `BOTH_CARDS`. The homeowner's page then offers another card or support, and the earlier card only when that one was not declined. A request that the provider refused for another reason says nothing about the card. No text of the provider is shown.

# Amendment 2026-12-30: staff are told of pay that waits for an owner's rule (FIX-COM-005 box 4; sections 7, 9 and 14)

**Status: in force for test money only.** Recommended option taken under the part-owner's standing instruction. It decides no rule: it invents no share, pays nothing and gives nothing back.

- **When.** A company's pay waits, nothing failed, and only a rule that no owner has made could move it. One open item for each payment says which:
  - `PAY_WAITS_CHARGE_DIFFERS` (G-COM-005-16): two people recorded the charge, so it has no fee and no payout. The condition is that of the company's own list `pay_waiting`. Besides, a charge recorded for a job that ended, until the homeowner has all of it back: no list says that this pay waits.
  - `PAY_WAITS_UNFINISHED_JOB` (G-COM-004-1): two people charged the work of a job that ended before it was completed, and no completion is on record. How a company is paid for unfinished work is not decided, so the payout stays refused (`WORK_COMPLETION_UNKNOWN`).
  - `PAY_WAITS_DISPUTE_LOST` (G-COM-005-6): a payout waits, and the bank decided for the homeowner.
  - `PAY_WAITS_DISPUTE_UNSETTLED` (G-COM-005-6): a payout is refused for a dispute that was neither won nor lost for certain, and its items are closed: an inquiry that ended without a decision, reports that do not agree, or a dispute that is still open. Only a win lets the payout go, as before.
  - `PAY_WAITS_REFUND_PAID` (OD-W6-06): a payout waits, and a refund was paid, a part or the whole charge, or two people recorded that the customer got its money another way (G-COM-005-40).
  - `PAY_WAITS_REFUND_UNCLEAR`: no rule is missing here, but no alert was left. A payout is refused because of a refund that may have been paid (`REFUND_RECORDED`): its outcome is unclear, or it was tried more than once, and no open item tells of that refund. Not beside `PAY_WAITS_REFUND_PAID`.
- **Only for work that is owed.** The last four need the completion of the work on record, or a charge for the work of an unfinished job that two people decided. Without either the open question is whether the company gets anything at all for that job (G-COM-002-27), and these items say nothing. That question is asked only for a charge that nobody decided, and `PAY_WAITS_UNFINISHED_JOB` only for one that two people decided, so one payment never has both. A decided charge that was first said to have taken nothing stays their decision. When the completion comes late, an open `CHARGED_JOB_ENDED` counts as told; once a person closed it, one of these items follows if its cause holds.
- **One item.** When several causes hold, the unfinished job is told first, then a dispute, then a refund. The other one follows once the first item is closed. A payout that a dispute check holds back keeps the item it has (`SWEEP_ADVANCE_FAILED`, G-COM-005-34). When the check comes after an item of these kinds, it opens its own item all the same.
- **Section 7: `ResolveReconciliationItem`** refuses such an item (`PAY_UNDECIDED`) while its cause holds. Fixora never closes it. Once the cause is gone, a person closes it like any other. It stops no refund and no second try of one.
- **Section 14.** `ReconcilePayments` looks for such pay after the payouts were evaluated. It asks no provider. A payment that nobody could be told of makes the run `partial` and counts as a failure of the check.
- **Section 9.** `RECONCILIATION_EXCEPTION_CREATED` version 2 has the six kinds, with the payment's id.

# Amendment 2026-12-29: a refund that Fixora never asked for (FIX-COM-005 box 4; sections 5, 7, 8, 15 and 16)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part. No state, arrow, event type or permission is new.

**The case.** Somebody gives money back by hand at the provider. The provider's list of refunds then never agrees with Fixora's records, so no further refund of the payment goes out, and until now nothing could record it.

- **Section 7: finding it.** When a `READ` reads the provider's whole list of refunds and the list differs, every refund in it that was paid and that no request, answer or report of a request of Fixora names is kept with the person who asked. Pending and failed ones are not, and a list that was not read to its end keeps nothing.
- **Asking for the list.** While a report of a refund that belongs to no request is not looked into, the list can be asked for at the newest refund that is recorded as paid, or at the charge when Fixora never asked for a refund of the payment. Only the list is read; the charge itself is not asked about or changed.
- **`ReconcilePayment` with `RECORD_FOUND_REFUND`** records exactly one of them, with the amount the provider shows. It names what was found and is refused:
  - to the person who asked for the list (`SECOND_PERSON_NEEDED`), and to the payer and the members of the paid company;
  - when a newer look at the whole list replaced it, or it was recorded already (`READ_REPLACED`);
  - when a refund of any payment has the same name at the provider (`RESOLVED`);
  - when a report since says that it failed (`REPORT_DISAGREES`);
  - while a refund that Fixora asked for is undecided, because it may be that very one (`OTHER_REQUEST_UNDECIDED`);
  - while the same list shows as failed another one that was recorded that way: this one may have been made in its place, so that record is taken back first (`RECORDED_REFUND_FAILED`);
  - while a record that money was given back another way waits for its second person, because it may be the same money (`OUTSIDE_RECORD_WAITING`, G-COM-005-40);
  - when the refunds, and what was given back another way, together would be more than the charge (`REFUND_EXCEEDS_REFUNDABLE`), or it is the whole charge in one step (OD-COM-003-01, `FULL_REFUND_FROM_CAPTURED`);
  - while the payment is disputed.
- **What Fixora cannot know.** The provider does not say who made a refund by hand. So the rule of two people is about who asked for the list and who confirms, and the page asks whoever made the refund to leave the confirmation to a colleague. The server cannot hold that.
- **What follows. No money moves.** It is a refund that is `COMPLETED` from the start. It counts against the limit, is told with `REFUND_COMPLETED`, and stops the payout as every paid refund does (OD-W6-06). By the one rule for refunds that took nothing, it can also cover one that is still owed; the item that says only that the covered one is owed is closed with it. Recording is not a look at the list: a further refund waits until the list was asked for again and agrees.
- **When it fails afterwards.** It has no request of Fixora that could be asked about, so the provider's whole list answers for it. From the report on, or from a look at the whole list that does not show it as paid with its amount, until the list was asked for again and agrees, it is in question: the payer reads that Fixora is checking it, it does not count as money that the customer has back, no further refund goes out, and it has an open item of its own (`PROVIDER_ANSWER_CONFLICT`), under the request that was asked about when it was found, that cannot be closed before. An open item about another refund or about a hold does not stand in for it, and a command that closes it together with another doubt opens a new one at once. Whoever asks for the next refund is another person than the one who looked.
- **When it really failed: `ReconcilePayment` with `TAKE_BACK_FOUND_REFUND` (G-COM-005-42).** When the newest look at the whole list shows exactly that refund as failed, another person than whoever looked and whoever recorded it takes the record back (`SECOND_PERSON_NEEDED`; never the payer or a member of the paid company). One that is only missing from the list, pending, or listed with another amount proves nothing. Refused after any newer look (`READ_REPLACED`), and when a report since says anything but that it failed (`REPORT_DISAGREES`). No money moves. The refund is `FAILED` for good, because no request of Fixora could still pay it: it counts against no limit, and the payer does not see it any more. What it covered is owed again, once, with an item of its own, unless another refund made by hand covers it: what is left of such a one goes against that too, whichever of the two was settled first, so the money cannot go back twice. It holds no payout any more. Because recording, taking back and closing the alert can each let the payout go, whoever did one of them does not send that payout again; another person does (G-COM-005-23). The alert stays for a person to close. A further refund waits until the list was asked for again and agrees. If the provider calls it paid once more after that, in a report or in the list, it counts again against the payout and against every refund about to be sent, the payment has an open item (`PROVIDER_ANSWER_CONFLICT`) that cannot be closed, and staff read it on the refund. That ends when a whole list, asked for after that, shows it otherwise; while it stays paid, the payment stays held with a person.
- **Section 5.** The two arrows of a paid refund, reached by this command: `CAPTURED` to `PARTIALLY_REFUNDED`, and `PARTIALLY_REFUNDED` to `REFUNDED`. Taking one back uses the two arrows of G-COM-005-37.
- **Section 8.** Staff read `found_refunds` on the payment: the amount, when it was found and by whom, never the provider's reference. The payer reads the refund once it is recorded.
- **Section 15.** `payment.refund.record-found` names both people, the reason and the read; `payment.refund.take-back-found` names all three.
- **Section 16.** `commerce.found_refunds`, `commerce.found_refund_records`, `commerce.found_refund_looks` (a later look that did not show such a refund as paid) and `commerce.found_refund_take_backs` (who took a record back, and by which look; the database holds that this person neither looked nor recorded it, that the look showed the refund as failed, and that it happens once). The database holds that the two people differ and that what was found is recorded once, and one refund of a provider on one payment only. Rows are never changed.

# Amendment 2026-12-30: a charge for a job that ended before its work was completed (G-COM-002-27; sections 7, 9 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** No state, arrow, permission, command or table is new.

- **When.** The card was charged, Commerce has no completion of the work, and the job was taken back from the company or its work order or request was cancelled: while the provider had the charge, or at any time after it. Also when nobody can tell how the job ended.
- **A completion that never reaches Commerce.** The work order reads completed, and Commerce still has no completion three days after the payment last changed its state and, when the assignment ended, three days after that: the same item is opened, because no payout can be made and nothing else would show the charge. The company did the work, so this is no reason to refund: the news of the completion has to be delivered again. Three days is an engineering value. While the visit is still open nothing says when the work was completed, so the next run of the check has to see the same before anybody is told.
- **Section 16, the regular check of the card holds** also looks at these charges, every five minutes, and asks how the job ended. It opens one item of the new kind `CHARGED_JOB_ENDED` for each payment, beside any other open item. A job that was taken back only moments ago is left for the next run.
- **Nothing moves by itself.** Nothing is refunded. The payout stays refused, because it needs the completion of the work (invariant 5).
- **Staff end it with `RefundPayment`.** The whole charge takes two refunds, because one refund of all of it is refused (OD-COM-003-01). An open item of this kind does not stop a refund, nor sending a declined one again.
- **Section 7: `ResolveReconciliationItem`** refuses the item (`REQUEST_STUCK`) until one of these is true: the homeowner certainly has the whole charge back, by refunds or from the bank after a dispute that staff have dealt with; or the completion of the work is on record. A completion that arrives late counts: the company did the work, and its payout goes the ordinary way. When a refund that closed the case is reported as failed, `PROVIDER_ANSWER_CONFLICT` shows that and cannot be closed; a new item of this kind is opened once two people confirmed that it failed.
- **A dispute** does not hide the case: the item is opened beside that of the dispute and waits for how it ends. What a lost dispute gave back counts once staff have dealt with the dispute; after a part refund only once staff also checked at the provider how it ended.
- **Not this case,** because two people decided it already: a charge for the work of an unfinished job (amendment of 2026-12-28, point 1), and a charge that two people took into the record.
- **Not decided, so it stays blocked with the open item:** what a company is paid when work was started and not completed (register G-COM-004-1, checklist Z-100). That is an owner's rule. The same goes for what is left after a dispute that gave back nothing or only a part, because no refund of such a payment is possible.
- **Section 9.** `RECONCILIATION_EXCEPTION_CREATED` version 2 has the kind.

# Amendment 2026-12-30: staff see how far a company's payment setup is (FIX-OPSW-008; section 8)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** No state, arrow, event, permission or table is new, and `StartPayeeOnboarding` is unchanged.

- **Section 8, Query contract.** `GetPayeeSetup` (new query, staff): how far the setup of one contractor company at the payment provider is, so that a page offers its start only where it can work. Permission `payment.staff-read`, two factors. Refused as the start is: for a member of the company, and for a company that is not a contractor company. Route `GET /api/v1/manage/payees/{organizationId}/onboarding`.
- **What it answers.** The company, one state and `addresses_available` (whether a setup address can be made in this environment at all, so that no page offers one where it can only be refused), never the account. `NOT_AVAILABLE`: no account, and none can be made here, because no payment provider is selected or the setup is withheld. `NOT_STARTED`: no account and no request for one. `STARTED`: a request without its final answer; the same start repeats it and makes no second account. `NEEDS_PERSON`: an open item about the account comes first. `HAS_ACCOUNT`: the account is recorded; the company may still have to finish its details.
- **It decides nothing and asks no provider.** It reads Fixora's own records. The start checks everything again under its lock.
- **The payout port says whether accounts can be made** (`onboardsPayees`): a fact of its settings. It is false exactly while the account configuration is not decided.

# Amendment 2026-12-30: a dispute that matches no payment stops every payout (G-COM-005-7; sections 7 and 17)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** It replaces the warning of 2026-12-24 (`07-commerce-amendments-1.md`), because the owner's word for closing FIX-COM-005 says that Fixora stops the next payment in such cases. Plan: `docs/implementation/G-COM-004-9-plan.md`, section 4. No state, arrow, event, permission, table or migration is new.

- **The rule.** While the provider reported a dispute that no payment has, and nobody has closed its `UNMATCHED_DISPUTE` item, `ReleasePayout`, `RetryFailedPayout`, `RepeatPayoutRelease` and `StartPayoutAgain` refuse with `COMMERCE_PRECONDITION_NOT_MET` and the new detail `UNMATCHED_DISPUTE_OPEN`. It starts with the report and does not wait for the item. A payout is still evaluated and held.
- **A release already asked for** is not sent. The claim of the send asks again under a lock that the report of every dispute takes too. The request ends with a `PROVIDER_CALL_NOT_SENT` item, and a person starts the payout again once the rule has ended. A send already claimed goes on under the rules it had.
- **It ends** when a person closes the item, or when a payment gets the dispute; from then on only that payment's payout is refused. A new report about the same dispute starts it again.
- **Section 17.** The item opens after the sweep's margin of 10 minutes, not after a day. The report still stays unconcluded, so a later capture joins it.

# Amendment 2026-12-30: a company sees how far its own payment setup is (FIX-CON-013; section 8)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction, for the owner decision of 2026-12-24 (statement 1, OD-W6-21 option B).** No state, arrow, event, permission or table is new. Starting the setup from the company's side is not in this amendment.

- **Section 8, Query contract.** `GetOwnPayeeSetup` (new query, contractor): how far the setup of the company in the path is at the payment provider. Permission `contractor.payout-report.read`, which only the company's administrator holds. Staff are refused: theirs is `GetPayeeSetup`. Route `GET /api/v1/contractors/{contractorId}/payment-setup`.
- **What it answers.** The company, one state and `provider_answered_at`; never the account, an address, a staff member, an item or a reason. `NOT_AVAILABLE` and `NOT_STARTED`: as in `GetPayeeSetup`. `BEING_PREPARED`: a request without its final answer, an open item about the account, or an account whose payouts are not held for release by a person; the company can do nothing, except send an open request again that nobody has to settle first (`next_step` is then `START`), and is not told which. `DETAILS_NEEDED`: the account exists, and the provider's newest answer is not that it is active, or there is none yet. `READY`: the newest answer is that it is active.
- **The newest stored answer, however old, with its time.** It asks no provider and decides nothing: a hold and a payout still need an answer of the last 15 minutes (G-COM-002-7).

# Amendment 2026-12-30: the order of reports and checks is counted (G-COM-005-39; sections 5 and 7)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, last part.

- **The rule.** Wherever this document says that a check must have begun after a report, an answer, another check or a confirmation, one counter of the database decides it and not the clock. When it is not certain, the check does not count and is asked for again.
- **Rows from before the counter** are older than every numbered one. A check that the version before it keeps while a new one is being deployed proves nothing and has to be made again, but it can end or contradict an earlier one.
- **What does not change.** The time windows, every state, command, event and permission, and who may do what. Where a payout is sent again (G-COM-005-23), "after" still means the database's clock.

# Amendment 2026-12-30: two people end an alert about money (FIX-COM-005 box 4; sections 7, 8 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record, with one table of every kind of item: `docs/implementation/FIX-COM-005-alerts-plan.md`. No state, arrow, event or permission is new.

- **The rule.** An item that says that money may be in the wrong place is no longer closed by one person: `ResolveReconciliationItem` and `ResolveUnmatchedReconciliationItem` answer `OUTSIDE_NEEDS_TWO`. It ends by the command that settles it, or by the command below. Ordinary items stay one person's.
- **Section 7, Command contract.** `SettleReconciliationItemOutside` (Mutation; `payment.reconcile`, staff, two factors within 15 minutes, the item's version). `STATE`: one person says what was found and done at the provider, in one of six fixed findings, with a reason. `CONFIRM`: another person, who neither asked for that money nor recorded what became of it, confirms, and the item is `RESOLVED` by that person. `WITHDRAW`: whoever stated it takes it back. News in between, and the loss of the staff role, void a statement. It changes no payment and no payout, and lifts no refusal.
- **Who judged.** Both people count as having closed the item, wherever this document asks for another person than that one.
- **Section 8.** Staff see `outside` on an open item that two people end, with the statement that waits and whether it still stands, and `waits_for_second_person` in the list.
- **Section 16.** New: `commerce.item_settlements`, what was stated, by whom, and who confirmed it; and `commerce.request_confirmers`, who confirmed by `ReconcilePayment` or `ReconcilePayout` what became of a request, or sent it once more. Both CONFIDENTIAL, never deleted, kept like the item. The words of the reason are in the audit record only.

# Amendment 2026-12-30: a payout that the provider never reported (FIX-COM-005 box 4; sections 7, 16 and 17)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-alerts-plan.md`, section 8. No state, arrow, event or permission is new.

- **The rule.** The provider can make a second payout and never tell Fixora. So once a day `ComparePayouts`, a job of the worker, reads the provider's whole list of payouts of every company, until such a look began 35 days and one hour after the last request to pay it. The list begins at the first request not covered so, or before the last whole look when that is earlier, and at most 90 days back. Each payout in it that did not fail has to be named by an answer, a report or a payout of Fixora, and not only as one that failed. Otherwise staff get one alert.
- **Which alert.** Its own data names a request of that company: `PROVIDER_ANSWER_CONFLICT` on that payout. Otherwise: `UNMATCHED_PAYOUT`, with the company. Two people end either one.
- **What it holds back.** No payout is sent again as long as the found one is not explained: it counts as a report of the provider that names the request only in the payout's own data, or none (G-COM-002-20).
- **What it does not do.** It moves nothing and records nothing as paid. It finds such a payout afterwards, up to a day later; it cannot prevent it.
- **When it cannot look.** No whole list of a company for three days: the worker's list of failed jobs says so (`commerce-check-payout-lists`), until a whole one was read. A list of more than 1,000 payouts is not read to its end.
- **Section 16.** New: `commerce.payout_list_checks` and `commerce.found_payouts`. CONFIDENTIAL, never changed or deleted.

# Amendment 2026-12-30: one payout at the provider, named for two payouts of a company (G-COM-002-20; sections 7 and 16)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** No state, arrow, event or permission is new.

A report can link a payout at the provider to one payout of Fixora while that payout's own data names the request of another one, of the same company. Neither goes out again. Staff now get an alert on each of the two (`PROVIDER_ANSWER_CONFLICT`), not on one only, and nothing moves. Every request that the payout is known for is locked before the report is saved, oldest first. When Fixora's own answer already names the payout, a different request in its data is still not believed. Rules TP-1 to TP-3: `docs/implementation/FIX-COM-005-alerts-plan.md`, section 9.

# Amendment 2026-12-30: the company starts its own payment setup (FIX-CON-013 Part 2; sections 7, 8 and 16)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction, for the owner decision of 2026-12-24 (statement 1, OD-W6-21 option B).** No state, arrow, event or table is new. One permission is new: `payee.onboard-own`, held by `contractor_admin` only.

- **Section 7, Command contract.** `StartOwnPayeeSetup` (Mutation, contractor): the administrator of the company in the path starts the setup at the payment provider. A sign-in within 15 minutes; no reason is asked. Route `POST /api/v1/contractors/{contractorId}/payment-setup`. Staff and every other company are refused.
- **Section 7, Command contract.** `RenewOwnPayeeSetupAddress` (Mutation, contractor): the same person gets another address to go on with the setup. Same permission and sign-in. Route `POST /api/v1/contractors/{contractorId}/payment-setup/address`.
- **One account, whoever asks first.** The recorded request, the lock and the account are those of `StartPayeeOnboarding` and `RenewPayeeOnboardingAddress`. An open request is repeated, also when the other side made it.
- **What the company is told.** While a person has an item about the account, or the account's payouts are not held for release by a person, both answer `COMMERCE_PAYEE_SETUP_BEING_PREPARED` and name neither. Where setup is withheld, they are refused before anything is recorded or sent (`COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED`).
- **The address** is answered once to the administrator who asked, and is never stored, logged or audited. The audit rows are those of the staff commands and say that the company asked. The provider's two return addresses are the Contractor app's `/payouts?setup=back` and `/payouts?setup=expired`; neither proves anything.
- **Section 8: `GetOwnPayeeSetup`** also answers `next_step`: `START` (no request yet, or one that can be repeated), `ADDRESS` (the account exists and is not finished) or `null`. It is `null` wherever setup is withheld. An offer only: each command checks everything again.
- **Section 16.** `commerce.payee_setup_people` also records the company's administrator who asked. Where its comments and those of `payee_onboarding_intents` say "staff member", read "the person who asked". Whoever set a company up never releases its payouts, in either order.

# Amendment 2026-12-30: a request for a company's payment setup is announced (FIX-CON-013 Part 3; section 9)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** No state, command, route, permission, error code, table or migration is new.

- **Section 9, Events published.** `PAYEE_SETUP_REQUESTED`, version 1: the company and the instant. No name, setup address, provider reference or reason.
- **When.** Each time a person is recorded as one who may read the setup address or who settles which account is the company's: `StartOwnPayeeSetup`, `RenewOwnPayeeSetupAddress`, `StartPayeeOnboarding`, `RenewPayeeOnboardingAddress` and `RecoverPayeeAccount` with `CONFIRM` or `REPEAT`. It is written in that transaction, before the provider is asked. A refused request publishes nothing. One that the provider then does not answer is announced all the same.

# Amendment 2026-12-30: whose a payout is, when that is not clear (FIX-COM-005 box 4; G-COM-005-56; sections 7 and 15)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** No state, arrow, event, permission or table is new.

- **No rule picks one of two names.** When what names a provider payout does not name one request, the report proves nothing about any of them, whatever it says. `RetryFailedPayout`, `StartPayoutAgain`, `RepeatPayoutRelease` and the claim just before a send refuse for each of them.
- **Each payout of Fixora that is named has its own alert** (`PROVIDER_ANSWER_CONFLICT`), shared by its requests. `ReconcilePayout` is offered for each request: one person asks the provider, another one confirms. The answer for the request that the payout belongs to ends it for the others.
- **After a payout was released or paid,** an alert about its request that one person could close before needs two while more than one payout is known for the request. A new report or answer opens it again.
- **The regular check** opens an alert for a request that waits and has none.
- The rules in full: PN-1 to PN-9 of `docs/implementation/FIX-COM-005-plan.md`.

# Amendment 2026-12-31: a card hold that ends before it is charged (G-COM-006-1; sections 7, 8, 9 and 16)

**Status: in force for test money only, once its pull request is merged; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** No state, arrow, event or permission is new.

- **The check.** `WatchCardHolds`, a job of the worker, looks once a day at every card hold that stands and is not charged yet, and again when its end or the notice of it is due. The provider's own record says until when it keeps the hold. A hold that is being freed, that was charged, or that a new one took the place of, is not looked at. The daily look goes on until the payment moves or staff were told that the hold ended.
- **Staff are told twice, each once for a hold:** `HOLD_ENDS_SOON` 24 hours before the end (at once when it is learned later), and `HOLD_LAPSED` once the provider's record shows that the hold ended, or still names an end that has passed. The 24 hours are a placeholder and an open question to the owners. One person closes either one. An open one stops no charge, refund, payout or closing.
- **When the provider shows a charge that Fixora never asked for,** staff get one item, `PROVIDER_ANSWER_CONFLICT`, about the request that made the hold. The payment then counts as said to be charged: no charge and no new hold is asked for, and nobody is told that the hold ended, until two people settled it at the provider. When a charge of the same hold was asked for and its outcome is not proven, that request's own check settles it, and no second item is opened.
- **When the provider names no end,** staff are told by the shortest time it documents for a payment made online, four days and 18 hours. That time never says that a hold ended.
- **When it cannot look.** A hold that was not shown for two days: the worker's list of failed jobs says so (`commerce-check-card-holds`).
- **The provider's time takes the place of the seven days** wherever Commerce asks whether a hold is over. The seven days stay where no such time is known; they let a new hold be asked for, and never say that the earlier one ended, so the homeowner is told then that both may show. One place needs both to have passed: closing the last alert of a charge that was never sent, which lets a card be entered again without a question to the provider. Two holds must not stand at once.
- **Section 8.** `GetPayment`, for the homeowner and for staff, has the optional `hold_ended`, only when the provider's record or the end that it named says that a hold that was not charged is over. Operations offers no charge then. The homeowner's page then no longer says that money is reserved.
- **What stays open.** What follows a hold that ended (G-COM-006-1). Fixora holds nothing again by itself.
- **Section 16.** New: `commerce.hold_looks`, what the provider showed of a hold, and what staff were told. CONFIDENTIAL, never changed or deleted.

# Amendment 2027-01-01: a refused second person leaves an audit row (G-COM-005-10)

- **Section 15.** When a step needs another person than the one who asks (`SECOND_PERSON_NEEDED`, `PAYEE_SET_UP_BY_YOU`, `PAYOUT_SENT_BY_YOU`), the attempt is audited as `<payment | payout | payee | reconciliation-item>.second-person.refused`, with the person, the request's name, the rule and the ids in the request; no amount, reason or provider reference. The refused command leaves nothing behind, so the row is written after it, in its own transaction. The refusal and its answer are unchanged, also when the row cannot be written in time; that is logged.

# Amendment 2026-12-31: staff see that a report about a payment waits on the list (FIX-COM-005; section 8)

**Status: in force for test money only, once its pull request is merged.** No state, command, permission, error code, table or migration is new, and no rule about a charge, a refund or a card hold changes.

- **Section 8.** `GetPayment`, for staff only, has the optional `unmatched_report_open`: an open item that names no payment tells of a provider report that Fixora could not match by itself, and the report names a recorded card hold of this payment, or disputes its charge. Present only then, and gone once the item is closed. The staff page says where the report waits, with a link. No command goes by it, and the homeowner and the company see nothing of it. `unmatched_report_item_ids` (2027-01-01) names those items, by the ids of the list.
- **Section 8 (2027-01-01).** `GetReconciliationStatus` answers 50 open items a page; `next_after` starts the next one, so staff can reach every open item.
