# FIXORA
# Domain 7: Commerce
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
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

Recorded under founder round 18 (`docs/01-business/founder-decisions/founder-round-18.md`): OD-W6-02 decided at option level as FD-11 (`FD-11-merchant-of-record.md`), and OD-W6-01 option A (correction W6-C8: the specification amendments land as dated notes with wording closed at planning). The text above is unchanged and reads together with this note. This note records decisions; where it describes the schema it says what FIX-COM-001 built, not a rule of this specification (`docs/implementation/FIX-COM-001-plan.md`).

- **The payee (decided, FD-11).** The contractor sells the repair and Fixora takes a platform fee through the payment provider; the payee is the **contractor company**, not the individual technician. The payee's share is therefore not a technician's amount.
- **Section 3, `TechnicianAmount` reads `PayeeAmount`.** The entity is the contractor company's share; it is persisted as `commerce.payee_amounts` and names the payee organization, held equal to the payment's. Day-4 section 24.1's "Technician amount" record is this entity.
- **The fee basis (decided, ADR-0018 M-12).** The platform fee is computed from the exact price the homeowner approved for a named Service Execution scope version, and the payee's share is the rest.
- **Built by FIX-COM-001 as the foundation's current shape, not a rule of this specification** (plan D-9, D-11 and D-29), pending OD-W6-07 (payout frequency) and OD-COM-001-01 (whether a capture may ever differ from the approved price): one fee split per capture, taken only on a capture equal to the approved price; the card processing fee the contractor absorbs (founder round 18, OD-W6-05) recorded per capture as its own amount (`commerce.processing_fees`, an entity this section does not list, added as a record of the founder's rule); one payout per payee share, paying the share less that capture's processing fee.
- **Unchanged.** No other entity, command, query, event or state is renamed or added by this note. The query `GetTechnicianEarnings` keeps its name; what a technician may see through it is OD-W6-20 (lead-adopted option A: a technician sees their own jobs' payout status, not amounts, while the payee is the contractor company). Who carries chargeback and refund losses stays open (FD-11 follow-up F-6).

# Amendment 2026-11-24: FIX-COM-003 (the state machines as built; outline A-1 and A-2)

Recorded under founder round 18 (OD-W6-03 decided: the card is held when the technician confirms the job on site, the hold rises when extra work is approved, a named staff member presses charge in the alpha) and OD-W6-01 option A (correction W6-C8: amendments land as dated notes with wording closed at planning). The text above is unchanged and reads together with this note. It adds **no arrow** to section 5; it records how FIX-COM-003 reads and enforces it (`docs/implementation/FIX-COM-003-plan.md`).

- **How section 5 is read (plan D-3).** The block is read as drawn: `\->` branches from the state above whose text covers the backslash, and the indented `-> DISPUTED` branches from `CAPTURED`, the state before the arrow at that column. The machines are exactly those arrows: eight for `Payment`, six for `Payout`. `AUTH_FAILED`, `REFUNDED`, `DISPUTED`, `PAID` and `FAILED` have no exit; every other pair is refused with `COMMERCE_INVALID_STATE_TRANSITION`.
- **What causes each move (outline A-2; plan D-4).** The payer's `AuthorizePayment` asks for the hold; a person's `CapturePayment` asks for the charge; `EvaluatePayoutEligibility` makes a payout eligible and holds it; a person's `ReleasePayout` asks for the release. Every move into `AUTHORIZED`, `AUTH_FAILED`, `CAPTURED`, `PARTIALLY_REFUNDED`, `REFUNDED`, `DISPUTED`, `RELEASED`, `FAILED` and `PAID` needs a provider-backed fact (a recorded provider event, the provider's answer to Fixora's own call, or a reconciliation), reached through `RecordProviderEvent`, `RecordPayoutStatus`, the command that called the provider (`OpenDispute` for the provider's dispute), or `ReconcilePayment`. An unknown outcome moves nothing (section 17), a confirmation that records money must carry the provider's amount, and any refusal on such a path opens a reconciliation item. Only a change an operation produced is saved, and only onto a row still in the state it was computed from. Every payout passes `HOLD` on the way to release.
- **The hold rises without a state (plan D-7).** A raised hold for an approved scope change is a new authorization row while the payment stays `AUTHORIZED`; whether a scope change that keeps or lowers the price changes the hold is open (OD-COM-003-02).
- **No full refund from `CAPTURED` yet (plan D-9).** The chain reaches `REFUNDED` only through `PARTIALLY_REFUNDED`, so a single refund of the whole capture is refused until an arrow `CAPTURED -> REFUNDED` is decided (OD-COM-003-01).
- **`SETTLED` and `REVERSED` (outline A-1; plan D-17).** Not added. Settlement is a provider fact (invariant 1) no Wave 6 step waits on; a reversal after payout needs the recovery rule that FD-11 leaves open. The states without an exit or a source (a declined capture, a refund the provider declines, a refund the provider completes after the payment became `DISPUTED`, a dispute after a partial refund, a dispute's outcome, a failed payout's retry, a reversal) are OD-COM-003-03.

# Amendment 2026-11-25: FIX-COM-006 Part 1 (the provider-call protocol, sections 13 and 17; correction W6-C8)

Recorded under founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-17: no provider chosen) and the provider-call record drafted for OD-W6-24 as `docs/adr/ADR-0019-provider-call-idempotency.md` (accepted by the owner on 2026-11-25, with PC-5a option B: a person confirms). The text above is unchanged and reads together with this note. It records what FIX-COM-006 Part 1 built (`docs/implementation/FIX-COM-006-plan.md`); it adds no state, arrow, entity or event.

- **How a provider call is made once (section 13; ADR-0019 PC-1 to PC-6, PC-8).** Every call that may change state at the payment provider carries a Fixora operation id, sent as the provider's idempotency key where it offers one, and runs through the provider-call record of `@fixora/platform-payments`: claimed in a transaction that commits before the call, sent with no transaction open, and completed from the answer by compare-and-set in a transaction of the payments package's own; Commerce applies the resulting fact in its own later transaction (ADR-0011 unchanged). A repeated claim of an answered call returns the recorded outcome without calling again. The record keeps the amount asked, the amount answered and the provider's own time of the answer.
- **An unknown outcome (section 17; PC-5).** A timeout, a lost or unusable answer, or a call in flight past its lease is never retried and never reported as success or failure: it is resolved only by reading the provider's own record of that operation, and what the read does not settle reaches a person through a reconciliation item (OD-W6-25).
- **What a provider fact is (invariant 6; PC-7; revised after the FIX-COM-006 review).** The rules of FIX-COM-003 accept only a provider fact `@fixora/platform-payments` created (from the call record, a verified and deduplicated webhook, or a status read) about the subject of the move, with a Commerce source that names the same origin (the call's operation id, the provider's event id, or a reconciliation item). A fact about an object Fixora asked for (an authorization, a raised authorization, a capture, a refund, a payout) is joined inside the payments package to the call record of that ask, by the operation id or the provider reference the record holds, whatever its source, and carries the asked amount; one that cannot be joined is not applicable and becomes a reconciliation item. A dispute has no ask. A confirmation always carries the provider's amount, which must equal both the amount the move records and the asked amount, checked before an already-applied answer.
- **A fact that settles a lost answer (ADR-0019 PC-5a, option B, decided by the owner on 2026-11-25; second review).** A fact established by a provider status read, or by a verified webhook matched to a call whose answer was lost, and every replay of such a settlement, is applied only with an operator passed to the operation as its confirmer: a person, never a job and never the payer; the transition record carries that operator. A webhook for a call whose answer was not lost needs no person.
- **The ask under its own operation (second review).** Every confirmation names the operation id Commerce asked under (its `aggregate_operations` record); a fact whose recorded ask names another operation, or another amount, is refused (`RECORDED_ASK_MISMATCH`). A fact not yet matched to its ask is held, not applied (FIX-COM-004 keeps and re-matches it).


# Amendment 2026-11-27: FIX-COM-002 Part 1 (the payment-side commands; sections 7, 8, 11, 13 and 14; correction W6-C8)

Recorded under founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-03, OD-W6-04 option A, OD-W6-05 shape, OD-W6-08 option A, OD-W6-09 option A) and ADR-0019 (accepted 2026-11-25, PC-5a option B). The text above is unchanged and reads together with this note. It records what FIX-COM-002 Part 1 built (`docs/implementation/FIX-COM-002-plan.md`); it adds no state, arrow or event.

- **Section 7: a command that asks the provider runs in two steps (plan D-2 to D-4); no command is added.** The ask runs in the command's transaction: the actor, the version, the policy and the FIX-COM-003 rule, the pending state, and the intent recorded under the operation id the provider will receive (`commerce.provider_call_intents`, with the same id in `commerce.aggregate_operations`). The provider is called only after that transaction commits, outside any transaction, through `@fixora/platform-payments`; its answer is applied in a later transaction of Commerce's own. A repeated request answers from the stored response and the call record, so the provider is asked at most once. An unclear answer opens a reconciliation item and is never retried.
- **Section 8.** `GetPayment` has a payer view (amounts, holds, capture, refunds, the calls still waiting; OD-W6-19 option A, OD-SVC-006-03 option C) and a staff view (with the fee split, every call and its reconciliation items). `GetPaymentStatus` answers a work order's newest payment. Neither returns a provider reference, token or card field.
- **Section 11.** The approved price is Service Execution's `GetApprovedScopeVersion`, read on the decision pool and never as zero (no confirmed scope, no price, a pending change: refused); the payer is the request's creator and the payee the contractor company of the live assignment (Fulfillment and Marketplace Supply); the confirming staff member's organizations are Customer & Identity's. Holds and claims (outline A-6) are read in Part 2.
- **Section 13.** At most one live payment per work order is held by a partial unique index (a payment that failed authorization ends it). A recovered outcome (a status read that settled a lost answer) is applied only when a staff member with a recent two-factor sign-in confirms it, never the payer and never a member of the payee company (`ReconcilePayment`, ADR-0019 PC-5a option B).
- **Composing a provider (review M1, MINOR-3).** No deployable composes a payment provider until FIX-COM-004's `ReconcilePayments` sweep exists (an unresolved intent with no reconciliation item is otherwise invisible, G-COM-002-4) and its transition writer exists (the composition refuses a provider with the pending sink, G-COM-002-3). A retried request with the same key re-runs the idempotent advance of its intent.
- **Section 14.** `commerce.platform-fee` (`feeRateBps`, a rate in basis points) and `commerce.refund` are declared with parameters and no version: capture and refund are refused until a version is activated, and a capture's fee split is computed from the exact version its request took.

# Amendment 2026-11-27: FIX-COM-004 Part 1 (events, consumers and the intent sweep; sections 9, 10, 15, 16 and 20; correction W6-C8)

Recorded under founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-03, OD-W6-09 option A, OD-W6-17) and ADR-0019 (accepted 2026-11-25). The text above is unchanged and reads together with this note. It records what FIX-COM-004 Part 1 built (`docs/implementation/FIX-COM-004-plan.md`); it adds no state, arrow, command, query or event to the catalog.

- **Section 9: eight events are published, version 1.** `PAYMENT_CREATED`, `PAYMENT_AUTHORIZED` (the first hold and each raised hold), `PAYMENT_AUTHORIZATION_FAILED`, `PAYMENT_CAPTURED`, `PAYMENT_CAPTURE_FAILED` (a capture the provider declined; the payment stays `CAPTURE_PENDING` with a reconciliation item, OD-COM-003-03), `REFUND_REQUESTED`, `REFUND_COMPLETED` and `RECONCILIATION_EXCEPTION_CREATED`, each appended through the transactional outbox in the transaction of the change, `CONFIDENTIAL`, with identifiers, closed codes, instants and amounts only (never a provider reference, a payer id, a fee or a reason text). The pending asks (`requestAuthorization`, `requestCapture`) announce nothing. `DISPUTE_OPENED`, `DISPUTE_RESOLVED` and the five payout events stay registered as pending until their producers exist (FIX-COM-004 Part 2, after FIX-COM-002 Part 2); a dispute or payout move is refused until then rather than left unpublished.
- **Section 10: what each consumed event does.** `CLAIM_OPENED` records the payout hold of the claim's work order and `CLAIM_CLOSED` lifts exactly that claim's hold (`commerce.payout_claim_holds`; the OD-W6-16 placeholder: an open claim always holds payout); `WORK_COMPLETED` and `CUSTOMER_SIGNED_OFF` record the completion and sign-off facts payout eligibility reads (`commerce.work_order_service_facts`); `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (version 2) and `ELIGIBILITY_BLOCK_CREATED` apply nothing: no decision lets a consumer create a payment (OD-COM-002-01) or raise a hold for the homeowner, and whether an eligibility block is a payout risk hold is OD-W6-07's (`ELIGIBILITY_BLOCK_CLEARED` is not consumed). Every consumer is idempotent: the runner's marker first, then a natural key with a compare on conflict. Claims opened before the consumer is deployed never reach it (G-COM-004-3).
- **Section 15.** An applied provider answer that no person confirmed is audited under the registered system actor that applied it (`payment.provider-answer.apply`); a claim hold placed or released is audited under its consumer (`payout.claim-hold.place`, `payout.claim-hold.release`).
- **Section 16: `ReconcilePayments`, part 1.** A scheduled job of `fixora-worker` advances every unresolved provider-call intent with no reconciliation item, asked more than ten minutes ago, from Fixora's own call record only: it never calls or reads the provider and never sends a call again. A call never sent and every unclear outcome becomes a reconciliation item a person resolves; a recorded answer with no Commerce step is applied (ADR-0019 PC-4). The provider-calling half (bound reads, re-settling recorded webhook events, re-joining held facts) runs on the `payments` queue with Part 2.
- **Cross-domain hand-offs (W6-C6).** Service Execution consumes no `PAYMENT_AUTHORIZED`: OD-W6-03 does not make authorization a prerequisite to work. Commerce joins no account-erasure list: its rows hold internal identifiers, provider references and amounts, no personal data (OD-W6-14 placeholder). A cancelled work order is never charged: the approved-scope read now carries Service Execution's work-order state, and `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization` and `CapturePayment` refuse a `CANCELLED` or `CLOSED` work order (and an unknown state) before any write, and no call is sent for one (FIX-COM-004 review fix rounds; G-COM-004-1 a; OD-COM-004-01, decided by the owner on 2026-11-28: create, hold and capture are allowed through completion and customer review and refused once the work order is closed). An answer to a call sent before the cancellation or the close is still applied, and a hold already placed is not released (no cancellation event, no release operation: G-COM-004-1 b and c). A capture the provider declines publishes `PAYMENT_CAPTURE_FAILED` once even when the intent already holds an item, which keeps its first kind (G-COM-004-5).

# Amendment 2026-11-28: FIX-COM-004 Part 2 (the provider webhook recorder; sections 16 and 17)

Recorded under founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-09 option A, OD-W6-17) and ADR-0019 (accepted 2026-11-25, PC-5a option B, PC-7, PC-9). The text above is unchanged and reads together with this note. It records what FIX-COM-004 Part 2 built (`docs/implementation/FIX-COM-004-plan.md`, Part 2); it adds no state, arrow, command, query or event to the catalog.

- **Section 16: `ProcessProviderWebhook`.** Commerce's recorder of a verified payment webhook runs in the webhook receipt's own transaction (the API's `/webhooks/payments/<provider>` route, after the payments package has verified, deduplicated and normalised the delivery) and never opens another or calls a provider. It writes the `provider_events` row (the provider's own time as `occurred_at`, the ordering field; Fixora's as `received_at`) and, with it, the fact Commerce keeps (`commerce.provider_event_facts`: subject, outcome, the provider's amount, the operation id the provider echoed, the ask it joined and what was done with it; append only). A fact joined to Fixora's call is applied through the same operations as the call's own answer, under the system actor `commerce.provider-webhook`, with its events and `payment.provider-answer.apply` audit row; the same fact again is already applied. A fact that joins no call yet (a webhook ahead of its call, a refund made on the provider's dashboard) is held, never applied; a dispute, a call Commerce never asked and an intent already with a person are kept. No deployable composes the recorder until a provider is chosen (OD-W6-17) and the sweep that re-joins held facts and surfaces kept ones exists (FIX-COM-004 Part 3; G-COM-004-6).
- **Section 17.** A fact that settles a lost answer, an unknown outcome, a declined capture or refund and a fact the rules refuse each open a reconciliation item naming the provider event; an answer that disagrees with a webhook already applied to the same call opens a `PROVIDER_ANSWER_CONFLICT` item (ADR-0019 PC-9: nothing picks one of the two). Disputes from a webhook are not opened or resolved automatically until the normalised payload can tell an opening from a resolution (G-COM-004-7; OD-W6-13 placeholder: every dispute reaches a person).

# Amendment 2026-11-29: FIX-RISK-009 withdrawal, Part A (`CLAIM_CLOSED` version 2 consumed; section 10)

Recorded under founder round 31 (OD-RISK-009-05 option A: "Commerce keeps one path that releases a payout hold"; `docs/01-business/founder-decisions/founder-round-31.md`) and founder round 25 (OD-RISK-009-04). The text above is unchanged and reads together with this note. It records what the withdrawal plan's Part A built (`docs/implementation/FIX-RISK-009-withdrawal-plan.md`); it adds no state, command, query or event.

- **Section 10.** `commerce.claim-closed` consumes `CLAIM_CLOSED` versions 1 and 2. Version 2 adds `closed_reason` (`DECIDED`, or `WITHDRAWN_IN_ERROR` for a claim withdrawn as opened in error) and makes the two codes nullable; the consumer reads only the claim, work order and service request ids, so a decided close, a withdrawal and a version 1 close release the claim's payout hold through the same operation with the same audit row (`payout.claim-hold.release`). A close delivered before the placement still leaves nothing held. Version 1 stays listed so an event published before Trust & Risk moves to version 2 is still applied; dropping it is a later decision.


# Amendment 2026-11-29: G-COM-DEL-1, reporting half (the held report in the account-deletion run; section 10)

Recorded under the founder's delegation of 2026-11-03 (specification amendments that transcribe what a change builds are merged by engineering), for the reporting half of G-COM-DEL-1 (`docs/execution/wave-5/founder-decisions-needed.md`; `docs/implementation/G-COM-DEL-1-plan.md`), in the shape of G-SVC-DEL-1 (`docs/implementation/G-SVC-DEL-1-plan.md` section 2). The text above is unchanged and reads together with this note; it adds no state, command, query, table or published event.

- **Section 10, Consumed events.** `ACCOUNT_ERASURE_REQUESTED` v1, by the consumer `commerce.erasure-held-report` (system actor of the same name): once per account intent and generation it writes one audit row `account-erasure.held` on the user, whose summary (`account-erasure-held.v1`, domain `commerce`, `erased: 0`) names every `commerce` table with its retention class, `HELD` with the class's blocker as the retention registry states it. It reads and writes no `commerce` row, publishes no event and erases nothing. Composed in `fixora-worker`, which supplies the registry and the intent claim (Commerce takes no idempotency or retention package, FIX-COM-004 D-2).
- **Not decided here.** Erasure of any Commerce record and every retention period (OD-W6-14, counsel with a CPA; FD-14). G-COM-DEL-1 stays open for its erasure half and blocks real customers.

# Amendment 2026-12-01: FIX-COM-002 Part 2 (a person closes the reconciliation loop; sections 7, 15 and 17)

Recorded under founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-08 option A), OD-W6-25 option A and ADR-0019 (PC-5a option B, PC-9). The text above is unchanged and reads together with this note. It records what FIX-COM-002 Part 2 built (`docs/implementation/FIX-COM-002-plan.md`, Part 2). It adds one command, `ResolveReconciliationItem`, and no state, arrow, query or event.

- **Section 7: `ResolveReconciliationItem` (G-COM-004-8).** A staff member with two factors within 15 minutes, never the payer and never a member of the payee company, resolves one open reconciliation item of a payment by id, with a reason. It is the only path for an item that `ReconcilePayment` can no longer reach: an item whose provider call is already resolved (a later answer or webhook applied it, or it was handed to a person) and an item opened about a call already applied (a `PROVIDER_ANSWER_CONFLICT` or an unknown fact naming a provider event). An item whose call is still open is refused (`INTENT_OPEN`): it is settled through `ReconcilePayment`, which closes it. It moves no money and no payment state; the item makes its one move, `OPEN` to `RESOLVED` by that person (section 17). Route `POST /api/v1/manage/payments/{paymentId}/reconciliation-items/{reconciliationItemId}/resolve`, permission `payment.reconcile`; the expected version is the item's.
- **Section 7: `ReconcilePayment` `CONFIRM` of a webhook-settled fact.** A fact that a verified webhook established for a call whose answer was lost (PC-5a option B) is confirmed by the same `CONFIRM`, with Commerce's record of that webhook (`commerce.provider_events`) as the fact's source; without that record nothing is confirmed (`EVENT_NOT_RECORDED`). A read-settled fact keeps the reconciliation item as its source.
- **Section 15.** A resolution is audited as `payment.reconciliation-item.resolve` with the reason, the item, its kind and its call's operation id; a confirmation of a webhook-settled fact adds the provider event to its `payment.reconcile.confirm` row.

# Amendment 2026-12-01: FIX-COM-004 Part 3 (the provider-calling half of `ReconcilePayments`; sections 16, 17 and 20)

Recorded under founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-09 option A, OD-W6-17), OD-W6-25 option A and ADR-0019 (PC-5, PC-5a option B, PC-7 as amended 2026-12-01, PC-9, PC-11). The text above is unchanged and reads together with this note. It records what FIX-COM-004 Part 3 built (`docs/implementation/FIX-COM-004-plan.md`, Part 3); it adds no state, arrow, command, query or event to the catalog.

- **Section 16: `ReconcilePayments`, the provider-calling half (`ReconcileProviderFacts`).** It runs on the `payments` queue of `fixora-worker` (one job per five-minute slot, one run at a time, bounded), under the system actor `commerce.reconcile-provider-facts`, outside any transaction. Each fact the recorder kept is rebuilt by the payments package only with the platform receipt of its webhook, with the match run again and the person flag recomputed. A fact joined to Fixora's call has the settlement of a lost answer run again (in the payments package's own transaction, before Commerce records anything); a fact held at receipt that joins now is applied, already applied or reconciled exactly as the recorder would, oldest `occurred_at` first; a fact about an intent already with a person joins that person's item (or, once resolved, an item of its own). A fact still held is left for ten minutes, then handed to a person. What the sweep concluded about each fact is recorded once (`commerce.provider_event_fact_sweeps`, append only); the kept fact itself never changes.
- **Section 16: unknown calls.** With a provider composed (none is, OD-W6-17), an intent with a person whose call is unknown or lapsed is read with a read bound to that operation, at most three times an hour apart (G-COM-004-10), each read claimed and committed before it is made and its outcome recorded afterwards (`commerce.provider_call_read_attempts`, append only). A call settled by the read, or before it, goes through the record-only advance: a read-settled fact always needs a person, so the intent's item stays open for that person's confirmation and nothing moves. A call never recorded, already settled or still within its lease is never read, and nothing is ever sent.
- **Section 16: a fact against the call's own answer (ADR-0019 PC-9).** A webhook fact joined to a call whose record already holds the call's own final answer, when Commerce has not applied that answer, is compared with it (outcome, and reference and amount when both carry one): any difference hands the intent to a person with a `PROVIDER_ANSWER_CONFLICT` item and nothing is applied. This holds for the recorder and for the sweep.
- **Section 16: a call in flight.** An advance (and so the record-only sweep) reads a call still in flight within its lease as in progress and waits; it opens no item (G-COM-004-4).
- **Section 17.** A fact with no payment (a dispute, a call Commerce never asked, a held fact that never joined, a fact with no receipt, a fact the sweep failed on) is recorded as awaiting a person with its reason and no reconciliation item, because `RECONCILIATION_EXCEPTION_CREATED` version 1 requires a payment (G-COM-004-9).
- **Section 20 (retention).** Two deferred classes, `commerce-provider-event-fact-sweep` and `commerce-provider-call-read-attempt`, blocked by OD-W6-14 like every Commerce record.

# Amendment 2026-12-01: FIX-COM-002 Part 3 (payout evaluation and person-initiated release; sections 7, 8, 9, 14, 15 and 20)

Recorded under founder round 34 (OD-W6-07 option A: a payout is eligible once the work is complete with no open claim, no open dispute, no risk hold and an active payee; a person releases each eligible payout; nothing releases automatically), founder round 18 (OD-W6-01 option A: amendments land as dated notes with wording closed at planning; OD-W6-08 option A, OD-W6-09 option A, OD-W6-17) and ADR-0019 (PC-1, PC-3, PC-4, PC-5a option B, PC-8). The text above is unchanged and reads together with this note. It records what FIX-COM-002 Part 3 built (`docs/implementation/FIX-COM-002-plan.md`, Part 3). It adds no state or arrow; it builds two commands and one query of the catalog and publishes four catalogued events.

- **Section 7: `EvaluatePayoutEligibility`.** A staff member with two factors within 15 minutes evaluates one `NOT_ELIGIBLE` payout. The inputs are read fresh: Commerce's own completion and sign-off records of the work order (none recorded is unknown, never "not completed"), its claim holds (any in force blocks), the payment's dispute and refund rows (any blocks), Trust & Risk's eligibility-block state of the payee contractor company on the decision pool (`BLOCKED` is a risk hold; `UNKNOWN`, a failure or no port is unknown), and the payee's recorded provider reference (the payee is active exactly when it is recorded). An eligible payout moves `NOT_ELIGIBLE -> ELIGIBLE -> HOLD` in one transaction; a payout that is not eligible does not move and the answer lists every reason. Route `POST /api/v1/manage/payouts/{payoutId}/evaluate`, permission `payout.evaluate`.
- **Section 7: `ReleasePayout`.** A staff member with two factors within 15 minutes, never a member of the payee company, releases one `HOLD` payout with a reason. Every input and the release rule are read again, and anything not eligible is refused (`COMMERCE_PAYOUT_NOT_ELIGIBLE`). `HOLD -> RELEASE_PENDING` and the release request (`commerce.payout_release_intents`: the operation id the provider receives, the amount, the payee reference, the rule version, the person) are recorded in the request transaction; the payout provider is asked only after the commit, outside any transaction, at most once per request (ADR-0019 PC-4, PC-8). A confirmed answer moves `RELEASED`, a declined one `FAILED`; any other outcome opens one reconciliation item naming the payout and its payment, and nothing is retried. With no payout provider composed (none is, OD-W6-17) the release is refused before anything is written. **No job, consumer or sweep releases a payout:** `ReleaseEligiblePayouts` is not built (OD-W6-07 option A). Route `POST /api/v1/manage/payouts/{payoutId}/release`, permission `payout.release`.
- **Not built (register G-COM-002-6 to 8).** Nothing creates a payout yet: its processing fee is the provider's to report and no provider is chosen, and its share needs a fee version (G-COM-002-6); no command records a payee's provider reference (G-COM-002-7); `RecordPayoutStatus`, the payout half of `ReconcilePayment`, a sweep of unresolved release requests and `PAYOUT_PAID` (G-COM-002-8, a precondition before any payout provider is composed); `EvaluatePayouts`; `RetryFailedPayout` (OD-COM-003-03).
- **Section 8.** `GetPayout` has a staff view (`GET /api/v1/manage/payouts/{payoutId}`, permission `payment.staff-read`): the payout's amounts, state and version and each release request with its resolution and reconciliation item; never a provider or payee reference.
- **Section 9.** `PAYOUT_ELIGIBLE`, `PAYOUT_HELD`, `PAYOUT_RELEASED` and `PAYOUT_FAILED` are published at version 1 (`CONFIDENTIAL`, aggregate `Payout`): the payout, payment and payee company ids, the payout amount and the payout state, never a provider reference, fee or reason. The release request announces nothing. `PAYOUT_PAID` stays registered as pending.
- **Section 14.** `commerce.payout-release` (`requireCustomerSignoff`, `reviewPeriodSeconds`) is declared with no version: nothing is eligible until the owner activates a version. Option A's version is `{ requireCustomerSignoff: false, reviewPeriodSeconds: 0 }`; option B's window is a later version and a later decision.
- **Section 15.** An evaluation is audited as `payout.eligibility.evaluate` (the reasons and the rule version), a release as `payout.release` (the reason, the operation id and the rule version), and the provider's answer applied after the commit as `payout.provider-answer.apply` under the system actor `commerce.provider-answer`.
- **Section 20 (retention).** Two deferred classes, `commerce-payee-provider-reference` and `commerce-payout-release-intent`, blocked by OD-W6-14 like every Commerce record.

# Amendment 2026-12-01: FIX-TECH-013 (`GetTechnicianEarnings`)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-TECH-013-plan.md`, decisions D-2 to D-8; OD-W6-20 option A under FD-11). The text above is unchanged and reads together with this note; it adds no command, event, state or table.

- **Section 8 (`GetTechnicianEarnings`, already listed; its route and answer).** Route `GET /api/v1/technician/contractors/{contractorId}/earnings` (`getMyEarnings`; the API specification's illustrative `/technician/earnings` names the company in the path, because technician keys are organization-typed), permission `technician.self.earnings.read` (organization-typed, the `technician` role only). It answers the caller's own completed jobs in that company: the work orders that the caller's `ACTIVE` technician rows there completed (Marketplace Supply and Service Execution through a Commerce port, read before Commerce's transaction; a failure is `COMMERCE_PORT_UNAVAILABLE`, no active row is the non-participant refusal), newest 50, with each payout of each job **paid to that company** and its state as Commerce records it. **Status only, never an amount** (OD-W6-20 A: the payee is the contractor company, FD-11, so the technician is never the payee): the answer names no amount, share, fee, currency, payment, payout id, provider or payee reference.
- **Section 7.** No payout action exists for a technician.

# Amendment 2026-12-01: FIX-CON-010 (`GetContractorPayouts`)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-CON-010-plan.md`, decisions D-2 to D-6; OD-W6-20 option A under FD-11). The text above is unchanged and reads together with this note; it adds no command, event, state or table.

- **Section 8, Query contract.** `GetContractorPayouts` (new query, authorized projection read). Route `GET /api/v1/contractors/{contractorId}/payouts` (`listContractorPayouts`, as the API specification section 16 names it), permission `contractor.payout-report.read` (organization-typed, the `contractor_admin` role only; no technician or staff role holds it). It answers the payouts **paid to that company**, newest recorded first, at most 100 with `has_more`: each payout's id, its payment's work order, its state and the time of the state, when it was recorded and **the amount paid out** (OD-W6-20 A: own-organization payout amounts and statuses). It names no payee share, processing fee, platform fee, payment, provider or reference. Commerce reads only its own tables.
- **Section 7.** No payout action exists for a contractor company.

# Amendment 2026-12-01: G-COM-002-1 (`PreparePaymentEntry`, the payer's card entry; sections 7, 15, 18 and 20)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/G-COM-002-1-plan.md`, decisions D-1 to D-11), ADR-0019 (PC-1, PC-4, PC-5, PC-8) and ADR-0021 (SC-2 option A, direct charges; SC-3 item 1). The text above is unchanged and reads together with this note. It adds one command and no state, arrow, query or event.

- **Section 7, Command contract.** `PreparePaymentEntry` (Mutation): the payer of a `CREATED` payment, with a sign-in within the recent window (`payment.authorize`), asks for the provider's card entry. Commerce reuses the payer's customer reference recorded on the payee's provider account, or asks the provider once to create it (`createCustomerReference` with the payee's recorded provider reference: under direct charges the customer belongs to the payee's connected account), recorded first under the operation id the provider receives (`commerce.customer_reference_intents`; at most one open ask per payer, provider and payee). It then asks for a fresh entry (`createPaymentEntry`) and answers `{ payment_id, provider, entry }`: the entry kind, the provider's short-lived client handle and the provider account it belongs to (hosted fields) or the provider's page address (hosted page), and its expiry. Every provider call runs outside any transaction. It moves no payment state and writes nothing to the payment. Not idempotent by key: each call is a new entry, and the handle is never stored (PC-8). Route `POST /api/v1/payments/{paymentId}/payment-entry` (`preparePaymentEntry`, answer 201). Refusals: every non-payer answers exactly like the Authorizer's deny; a payment past `CREATED` is `COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE`; a payee with no recorded provider reference is `COMMERCE_PARTIES_UNAVAILABLE`; a provider that did not take a call is `COMMERCE_PAYMENT_ENTRY_UNAVAILABLE` (503, retryable; the same ask is sent again under the same operation id, or a new one after a final rejection); a customer call whose outcome is unknown is `COMMERCE_PAYMENT_ENTRY_HELD` (409) and is never re-sent.
- **Section 7 (`AuthorizePayment`).** The customer reference it sends is the one recorded for the payment's payee (one per payer, provider and payee).
- **Section 15.** The ask is audited as `payment.customer-reference.ask` and its recorded answer as `payment.customer-reference.record`, each with the operation id and never a reference, handle or address. A prepared entry writes no audit row.
- **Section 18.** The customer reference is `CONFIDENTIAL` and never answered, logged, audited or published; the client receives no key.
- **Section 20 (retention).** One deferred class, `commerce-customer-reference-intent`, blocked by OD-W6-14 like every Commerce record.
- **Not built (register G-COM-002-9, which blocks live keys).** An unknown customer call has no reconciliation item kind and no staff close; it stays in the provider-call record.

---

# Amendment 2026-12-02: FIX-COM-002 Part 4 (payout creation after a confirmed capture; sections 7, 11, 14 and 15)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-COM-002-plan.md`, decisions P4-D1 to P4-D7), ADR-0019 (PC-4, PC-5) and ADR-0021 (SC-3 item 4). The text above is unchanged; this amendment adds to it.

- **Job `CreateCapturePayouts`.** A pass of the provider-reading job on the `payments` queue. For each capture with a provider reference and no processing fee, it reads the provider's record of that capture by its reference, outside any transaction. When the record shows exactly the captured amount, one transaction records the provider's card processing fee and creates the payout from the capture's recorded payee share, in `NOT_ELIGIBLE`. It sends no call, makes nothing eligible and releases nothing.
- **Fail closed.** One reconciliation item of kind `PAYOUT_NOT_CREATED` and no payout when the provider's record shows another amount, when the payee share does not exceed the fee (the fee is recorded; who carries the loss is FD-11 follow-up F-6, open), or when the fee cannot be read within 24 hours of the capture. A payment holding such an item is not read again.
- **Contract.** `PAYOUT_NOT_CREATED` joins the `kind` enum of `RECONCILIATION_EXCEPTION_CREATED` v1. No payout event is published for a creation.
- **Audit.** `payout.create`, under the system actor `commerce.reconcile-provider-facts`, with the payout's state, version and payment id; no amount or provider reference.

---

# Amendment 2026-12-02: FIX-COM-002 Part 5 (a payout fact from a webhook; sections 7, 9 and 15)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-COM-002-plan.md`, decisions P5-D1 to P5-D5), ADR-0019 (PC-5a, PC-7, PC-9) and ADR-0021 (SC-6, SC-7). The text above is unchanged; this amendment adds to it.

- **`ProcessProviderWebhook` and payouts.** A payout fact joined to the release's recorded call is applied under the release intent's lock: a confirmed release moves the payout to `RELEASED`, a declined one to `FAILED`, and a paid report moves a `RELEASED` payout to `PAID`. The same fact again changes nothing.
- **To a person.** Any other payout fact opens one reconciliation item naming the payout, the event and the operation, and moves nothing: an unknown fact, one that needs confirmation, a rule refusal, a report about a payout not yet released, a failure reported after the release, or a disagreement with what was applied.
- **Event.** `PAYOUT_PAID` version 1 is registered, with the five fields of the other payout events and `payout_state: PAID`.

---

# Amendment 2026-12-02: FIX-COM-002 Parts 6 to 8 (payout release reconciliation; sections 7, 9, 14 and 15)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-COM-002-plan.md`, decisions P6-D1 to P6-D3, P7-D1 to P7-D3 and P8-D1 to P8-D6), ADR-0019 (PC-5, PC-5a option B, PC-7, PC-9) and ADR-0021 (SC-6, SC-7). The text above is unchanged; this amendment adds to it.

- **Job `ReconcilePayments`, payout half.** After the payment half, unresolved release requests older than 10 minutes are advanced from Fixora's call record only. A release never sent, or still pending, opens one reconciliation item and stays open; an answered call is applied. Nothing is sent.
- **Job `ReconcileProviderFacts` and payouts.** A payout fact held at receipt is re-joined to its release and applied with the rules of `ProcessProviderWebhook`.
- **Section 7: `ReconcilePayout` (Mutation).** The payout half of `ReconcilePayment`, for one release request. A staff member with two factors within 15 minutes, never the payer and never a member of the payee company, asks for a `READ` or gives a `CONFIRM`, with a reason. `READ` sends nothing: after the commit an unknown release call is read from the provider's own record, bound to that call. `CONFIRM` applies a fact that a read or a recorded webhook established for a lost answer: `RELEASED` or `FAILED`, the release request resolved, its reconciliation item closed by that person. Nobody sets a payout state by hand. Route `POST /api/v1/manage/payouts/{payoutId}/reconcile`, permission `payment.reconcile`; the expected version is the payout's.
- **Section 15.** `payout.reconcile.read` and `payout.reconcile.confirm`, each with the reason and the operation id; the confirmation adds the item, the confirmer, the result and the provider event when a webhook is its source.
- **Not built (register G-COM-002-10).** A release the provider answered `PENDING` and never reported on is not settled by a `READ`. (Superseded by the amendment of 2026-12-24 at the end.)

---

# Amendment 2026-12-02: FIX-COM-002 Part 9 (the `EvaluatePayouts` job; section 14)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-COM-002-plan.md`, decisions P9-D1 to P9-D7) and OD-W6-07 option A. The text above is unchanged; this amendment adds to it.

- **Job `EvaluatePayouts`.** It runs inside each run of `ReconcilePayments`, after its sweeps. Each payout still `NOT_ELIGIBLE` is evaluated with the inputs and the rule of `EvaluatePayoutEligibility`, 100 a run. An eligible payout moves to `ELIGIBLE` and then `HOLD` in one transaction, with `PAYOUT_ELIGIBLE`, `PAYOUT_HELD` and one audit row `payout.eligibility.evaluate` under the job's system actor. A payout that is not eligible is left as it is and nothing is written.
- **It never releases.** A held payout waits for a person's `ReleasePayout`. `ReleaseEligiblePayouts` stays not built.
- **Fail closed.** No active release rule, or a block state that cannot be read, leaves the payout `NOT_ELIGIBLE`.

---

# Amendment 2026-12-02: a failed payout and its retry (owner decision; sections 5, 7, 9 and 15)

Recorded on the owner's decision of 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 1: OD-COM-003-03, the failed payout) and `docs/implementation/FIX-COM-002-plan.md`, decisions P10-D1 to P10-D7. OD-W6-07 option A is unchanged: a person sends every payout. The text above is unchanged; this amendment adds to it.

- **Section 5: two arrows are added to the Payout machine.**

```text
RELEASED -> FAILED -> RELEASE_PENDING
```

- **`RELEASED -> FAILED`.** The provider reports that a released payout failed (a verified report about the payout, joined to its release). `PAYOUT_FAILED` is published. A payout already `PAID` is not moved: that report reaches a person as one reconciliation item.
- **A payout reported failed before its release was applied** is `RELEASE_PENDING -> FAILED`, the release request resolved.
- **Section 7: `RetryFailedPayout` (Mutation).** `FAILED -> RELEASE_PENDING`. A staff member with two factors within 15 minutes, never a member of the payee company, asks again with a reason. Every input and the release rule are read again and anything not eligible is refused (`COMMERCE_PAYOUT_NOT_ELIGIBLE`). A new release request with a new operation id is recorded in the request transaction, and the provider is asked after the commit, as for `ReleasePayout`. The failed attempt keeps its own request and call record; its provider reference leaves the payout, which records the new attempt's. Route `POST /api/v1/manage/payouts/{payoutId}/retry`, permission `payout.release`. **No job, consumer or sweep retries a payout.**
- **One open release request per payout.** A payout may carry several release requests over time, at most one of them unresolved.
- **A report about a replaced attempt moves nothing.** A repeated failure is already applied; anything else reaches a person as one reconciliation item.
- **Section 15.** `payout.release.retry`, with the reason, the new operation id, the operation id it retries and the release rule's name and version.
- **Not decided.** A payout the provider reports failed after it was `PAID`; every other case of OD-COM-003-03.

# Amendment 2026-12-02: a staff member starts a payee's provider onboarding (owner decision; sections 7 and 15)

Recorded on the owner's decision of 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 3: G-COM-002-7, OD-W6-21 option A confirmed) and `docs/implementation/FIX-COM-002-plan.md`, decisions P11-D1 to P11-D8. The text above is unchanged; this amendment adds to it.

- **Section 7, Command contract.** `StartPayeeOnboarding` (Mutation): a staff member with two factors within 15 minutes names a contractor company (the payee, FD-11) and gives a reason. The company is read from Marketplace Supply. Its account at the payment provider is created once, under an ask recorded before the call (ADR-0019 PC-1, PC-4), and its reference is recorded as the payee's provider reference: the payee is active from then on. The answer is the provider's hosted onboarding address with its validity, which the staff member passes to the company. Route `POST /api/v1/manage/payees/{organizationId}/onboarding`, permission `payee.onboard`. It moves no aggregate through a state machine and publishes no event.
- **The hosted address is never stored, logged or audited.** A request answered from the provider-call record carries none.
- **Two first requests at once (added 2026-12-30).** Requests for one company look for and record the ask one after the other, before anything else is read. The second one goes on with the open ask under the same operation id, or reads that the company has its account (`COMMERCE_PAYEE_ALREADY_ONBOARDED`). So no second account is asked for. `PreparePaymentEntry` does the same for a payer's customer reference at a company.
- **An older request still open beside a recorded reference (added 2026-12-30).** An older version of the server, also one that runs beside the new one during a release, can leave this. The recorded reference stays: the company is answered `COMMERCE_PAYEE_ALREADY_ONBOARDED`, the payer goes on to the card with the recorded customer. The older ask is ended and never sent (`NOT_APPLIED` when the provider took none of its attempts, otherwise `RECORDED`), except while its call may still be answered: then its own request ends it. If the provider made a second account or customer, or nobody knows, staff get one `CONFIRMATION_REQUIRED` item about it, unless they have an item about that ask already. This item holds back neither a card nor a new setup address, and staff close it as any other. The setup address of a second account is never answered.
- **Refusals.** A company that is not a contractor company; a company whose reference is recorded; an earlier request whose outcome is unclear (nothing is sent again until a person settles it); no payout provider composed.
- **Section 15.** `payee.onboarding.ask` (with the reason), `payee.onboarding.record`, `payee.onboarding.close`: the company, the provider label, the operation id and the resolution. No provider reference and no address.
- **Not decided.** A contractor's own onboarding screen; a new hosted address for a company that has its account; reading the payee's status at the provider before a payout is evaluated.

# Amendment 2026-12-02: disputes are recorded from the provider's reports and handled by staff (owner decision; sections 7, 9, 15 and 17)

Recorded on the owner's decision of 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 2: OD-W6-13 for now) and `docs/implementation/FIX-COM-002-plan.md`, decisions P12-D1 to P12-D10. The text above is unchanged; this amendment adds to it.

- **`OpenDispute` and `ResolveDispute` run from the provider's verified report**, in the webhook receipt's transaction. The payment is the one whose capture the report disputes. The first report of a dispute moves the `CAPTURED` payment to `DISPUTED` and records the dispute. A closing report resolves it and records the provider's outcome on it: `WON`, `LOST` or `OTHER`. The payment stays `DISPUTED`.
- **A staff member handles each dispute.** Each opening and each closing opens one reconciliation item for a person (`DISPUTE_OPENED`, `DISPUTE_CLOSED`), which a staff member closes with `ResolveReconciliationItem` and a reason. The staff payment read lists the payment's disputes with their outcome.
- **No evidence is sent.** Commerce makes no provider call about a dispute.
- **Section 9.** `DISPUTE_OPENED` and `DISPUTE_RESOLVED` are published, version 1 (earlier text, superseded: "`DISPUTE_OPENED`, `DISPUTE_RESOLVED` ... stay registered as pending until their producers exist"): the payment, the work order, the dispute, its amount and, on the resolution, the outcome. No provider reference.
- **What the rules refuse reaches a person and moves nothing.** A report about a payment that is not `CAPTURED`, an amount above the capture, a second dispute, a report with no amount, another outcome for a resolved dispute.
- **Section 15.** `payment.dispute.open` and `payment.dispute.resolve`, under the webhook recorder: the payment, its states and versions, the dispute and the outcome.
- **Not decided.** Any exit from `DISPUTED`; who carries a chargeback loss (FD-11 F-6); what a dispute does to a payout; evidence (counsel, OD-W6-13).

# Amendment 2026-12-24: every capture carries a reason (G-COM-005-1; sections 7 and 15)

Recorded on OD-W6-08 option A (founder round 18: a reason and an audit record for every money action) and `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-1. The text above is unchanged; this amendment adds to it.

- **Section 7: `CapturePayment` requires a reason**, as `RefundPayment` does. Without one it is refused before anything is read, written or asked.
- **Section 15.** The `payment.capture` audit row holds the reason. No event, log line or provider call carries it.
- **The API.** `capturePaymentV2` requires the reason. The first version is retired in place and captures nothing.

# Amendment 2026-12-24: a dispute reported before its capture (G-COM-005-2)

Recorded on OD-W6-07 option A (a payout with an open dispute is not eligible) and `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-2. The text above is unchanged; this amendment adds to it.

- A dispute can be reported before the answer of the capture it disputes is recorded. The report is kept with the stage and the disputed charge it stated.
- A payout is not eligible (`DISPUTE_RECORDED`) while a reported dispute of its payment's capture is not dealt with: not yet joined to the payment, or refused by the rules and still with a person. When a staff member closes that item with a reason, the report no longer counts. A report the provider declines never counts.
- Once a capture holds the disputed charge, the provider sweep applies the kept report exactly as a live one, if the webhook receipt still exists. A failed attempt is tried again; after five, counted at least 30 minutes apart, or without a receipt, a person gets an item on the payment. Its kind is `DISPUTE_NOT_RECORDED`: the dispute may be real, so staff close it only after seeing at the provider that no dispute of the charge is open.
- Until a capture holds the charge the report stays open and each run counts it. After one day it is listed among the facts that await a person.
- `RefundPayment` is refused while a report waits to be joined, as it is once the payment is `DISPUTED`. Three cases differ:
  - without a receipt, refunds wait until staff close the item;
  - after five failures, the same;
  - when the rules refuse the report, refunds are allowed again once the sweep has concluded it, while the payout stays refused until staff close the item.
- **Reasons of money actions.** A reason needs a visible character and is refused when it holds a payment card number: a known number range and length, with a valid check digit, written whole or in groups. The refusal says so (`details.problem`). One rule for every command that takes a reason. It looks for card numbers only: bank account numbers, social security numbers, security codes and keys are not detected and must never be typed.

# Amendment 2026-12-24: a payout the provider never reported on (G-COM-002-10; sections 7, 14 and 15)

Recorded on ADR-0019 PC-5 as amended on 2026-12-24 and `docs/implementation/FIX-COM-002-plan.md`, Part 13. The text above is unchanged except where it says so; this amendment adds to it.

- **Section 7: `ReconcilePayout` also serves a silent payout.** The provider accepted it and reported neither paid nor failed. Either its release is still open, its call `PENDING`, and handed to a person, or it is `RELEASED`, however its call was settled. `READ` keeps what the provider shows for exactly that payout; the latest answer replaces the earlier one. `CONFIRM` applies what the latest read found: paid (released first, if it was not) or failed. Nobody types a result. `CONFIRM` names the read it confirms (`provider_read_id`) and is refused when a newer one replaced it.
- **What counts.** Only a paid, failed or canceled payout with the recorded reference and the asked amount. Anything else changes nothing.
- **Webhooks stay the ordinary flow.** One that disagrees with a read nobody has confirmed moves nothing, reaches a person and blocks the confirmation. A paid report that arrives while a failure was reported and not applied moves nothing either.
- **A paid report before the created one** is applied as released, then paid. It no longer needs a person.
- **Job `ReconcilePayments`.** A payout `RELEASED` for 7 days (an engineering setting) with no paid or failed report is handed to a person once. The job asks the provider nothing.
- **Section 15.** `payout.reconcile.confirm` also records what the read found and when it was made.

# Amendment 2026-12-24: a claim Commerce never heard of still holds the payout (G-COM-004-3; sections 6 and 11)

- Payout eligibility asks Trust & Risk whether the work order has a claim that is not closed, beside Commerce's own record of the claim events. Either one saying yes blocks the payout (`CLAIM_OPEN`).
- If Trust & Risk cannot answer, the claim status is unknown (`CLAIM_STATUS_UNKNOWN`) and the payout is not eligible.
- It is asked at the evaluation, at the release or retry, and again just before the provider is called. There, no answer sends nothing, opens one item for a person and leaves the request open, so repeating the request asks again.
- **Limit.** Only the person who released can repeat it, with the same request key, while that key is kept (30 days). If the key is lost or gone, no command moves the payout: it stays `RELEASE_PENDING` (G-COM-005-9).
- **With the two-person rule (G-COM-005-4).** Just before the call, a known reason refuses first, then a dispute item closed by the person who released. Both end the request. Only when neither applies does a missing answer leave it open.

# Amendment 2026-12-24: the payout after a dispute has ended (G-COM-005-2; sections 5 and 7)

**Status: in force for test money only, decided by a part-owner on 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition of 2026-12-24). The owners look at it again with counsel before real money; this blocks live keys.** Implementation record: `docs/implementation/FIX-COM-005-plan.md`, section "The payout after a dispute has ended". The text above is unchanged; this amendment adds to it. The provider names the outcome from the merchant's side: `WON` means the homeowner lost, `LOST` means the homeowner won.

1. **While a dispute is open, its payment's payout is refused.** Unchanged.
2. **The homeowner lost.** When the provider closes the dispute with the outcome `WON` (the charge stands), that dispute no longer refuses the payout, but only if all of these hold:
   - a. The payment has exactly one recorded dispute, and its outcome is `WON`.
   - b. Every dispute report Fixora holds for the payment was applied to that dispute or kept as a report about it. A report belongs to the payment through the payment itself, the disputed charge or the dispute's own reference. One report that was refused, is still waiting, lost its receipt or failed too often keeps the payout refused, even after a person closes its item. **This is deliberately strict:** a refused payout can be looked at again, a wrong one cannot be taken back.
   - c. No report contradicts the result. None has another closing outcome, and none that shows the dispute open (opened, updated, funds withdrawn) is dated by the provider at or after the closing report. A report whose stage was not kept counts as contradicting.
   - d. A person has closed every item about the dispute. When 2c refuses a payout after a win, one `PROVIDER_FACT_REFUSED` item tells a person, whichever report came first (G-COM-005-8). Closing an item with a reason does not by itself make a, b or c true.
3. **The homeowner won (`LOST`).** The payout stays refused until the owner decides who bears the loss (G-COM-005-6).
4. **Closed any other way (`OTHER`).** The payout stays refused and a person looks at it.
5. **A second dispute that Fixora can link to the payment, or `LOST` reported after `WON`, keeps the payout refused.** One that names a new reference and a charge no capture holds is not linked, so it is not seen (G-COM-005-7). Fixora records neither: the report is refused and an item is opened, and that refused report is what 2b sees. No command lifts this refusal (G-COM-005-5).
6. **The payment stays `DISPUTED`.** When 2 holds, and only then, the payout rule treats the payment as captured, so neither `DISPUTE_RECORDED` nor `PAYMENT_NOT_CAPTURED` is given. In every other case a `DISPUTED` payment gives both. Any other payment state still gives `PAYMENT_NOT_CAPTURED`.
7. **Every other release check applies unchanged:** refunds, completed work, review period, sign-off, claims, risk hold and active payee. The whole rule is checked at evaluation, at release, on a retry, and again just before the provider is called. A contradicting report that lands in between withholds the send, and a person gets an item. That payout stays `RELEASE_PENDING`: release, retry and the read of the provider's answer are all refused, and no command moves it (G-COM-005-9). A person releases; no job does. No refund becomes possible on a `DISPUTED` payment.

**Statements 2a, 2c and 5 are changed** by the amendment "disputes that the reports cannot settle" at the end (G-COM-005-5, G-COM-005-8).

**Not decided:** who bears a lost dispute or the provider's dispute fee, refunds after a dispute, a new payment state, and anything for real money.

# Amendment 2026-12-24: what staff can read about a payment (FIX-OPSW-008; section 8)

Three reads for the payment workbench, all on `payment.staff-read`. No command, event, state, table or key changes. Record: `docs/implementation/FIX-OPSW-008-commerce-reads.md`.

- **`GetReconciliationStatus`** is built: `GET /api/v1/manage/reconciliation-items?status=OPEN`, oldest first, at most 50, and `truncated` when more exist. An item names a payment, a payout, both or neither (G-COM-004-9).
- **`GetPayment`, the staff view,** lists the payment's payouts (identifier, state, version, amount, time), at most 50, and `payouts_truncated`.
- **`provider_answer`** on each provider request of the staff payment and payout views says what the provider answered: `NOT_ASKED`, `IN_PROGRESS`, `PENDING`, `NOT_APPLIED`, `UNKNOWN`, `CONFIRMED` or `DECLINED`. `UNKNOWN` is never a success or a decline, and is also the answer when the provider reported another amount than was asked. `needs_confirmation` says that a person must still confirm the answer (ADR-0019 PC-5a); it is false once the request is resolved. It is the answer to the call itself: a later report about a call already answered (`PENDING`, then a webhook) shows in the state and the resolution, for payments and payouts alike.
- **Never answered:** a provider reference, event or text, card data, a person's name.

# Amendment 2026-12-24: a provider report that matches no payment (G-COM-004-9, G-COM-005-7; sections 7, 9, 16 and 17)

Recorded under ADR-0019 PC-7 and OD-W6-25 option A, with the plan `docs/implementation/G-COM-004-9-plan.md`. The text above is unchanged and reads together with this note. It replaces, in the amendment of 2026-12-01 (FIX-COM-004 Part 3), the statement that a fact with no payment has no reconciliation item. No state, arrow, table or permission changes.

- **Section 17.** The provider sweep opens one reconciliation item, naming no payment and no payout, for a report it concludes with no payment: a refund, capture, hold, raise or payout report that joins nothing after the margin, a call Commerce never asked, a dispute that names no charge, a report without its receipt and one the sweep failed on. A dispute whose charge no capture holds after a day gets one too, and stays unconcluded so a later capture still joins it. The kinds are `UNMATCHED_AUTHORIZATION`, `UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_DISPUTE` and `UNMATCHED_PAYOUT`; the difference is zero, because nothing is compared.
- **One report never opens two items.** Reports about the same provider object join its open item. A report that arrives later opens a new one.
- **Section 7: `ResolveUnmatchedReconciliationItem`.** A staff member with two factors within 15 minutes and `payment.reconcile` closes such an item with a reason and one audit row. It changes no payment and no payout. No payment is known, so the payer and payee checks of `ResolveReconciliationItem` cannot be made.
- **Closing an item never settles a report.** The rule that refuses a payout reads the report's own record, which names no item for a dispute that names its charge. A live dispute therefore still refuses the payout after its item is closed.
- **Closing the last item can free a payout whose dispute has ended.** An `UNMATCHED_DISPUTE` item that is open holds the payout like the payment's own items, because its report belongs to a dispute of the payment. Whoever closed it may not release that payout (the next amendment, item 1).
- **Section 9.** `RECONCILIATION_EXCEPTION_CREATED` is published at version 2 for every item, with `payment_id` null when no payment is known. Version 1 is retired and stays registered.
- **Decided and built for test money:** from the moment a dispute that matches no payment is recorded, staff see a warning before they release any payout; it does not block (G-COM-005-7). It does not wait for the `UNMATCHED_DISPUTE` item, which can open a day later. It ends when a person closes that item or when a payment gets the dispute. The staff payout view answers `unmatched_dispute_open`, and the payout's page and its confirmation show it. It is decided again before live keys.

# Amendment 2026-12-24: two people for a disputed payout (G-COM-005-4; sections 7 and 15)

**Status: in force, decided by a part-owner on 2026-12-24** (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition "two people for a disputed payout"). Implementation record: `docs/implementation/FIX-COM-005-plan.md`, section "Two people for a disputed payout".

1. **Who is refused.** Whoever closed an item about a dispute of a payment may not release its payout (`ReleasePayout`) or retry it (`RetryFailedPayout`). The items are `DISPUTE_OPENED`, `DISPUTE_CLOSED`, `DISPUTE_NOT_RECORDED`, and `PROVIDER_FACT_REFUSED` when the refused report is about a dispute. **Added with G-COM-004-9:** `UNMATCHED_DISPUTE`, which names no payment, when its report names a charge of the payment or is about a dispute recorded for it. It does not matter whether it was closed before or after the payment was known.
2. **Several closers.** Each person who closed one is refused. Someone who closed none must act.
3. **Read from the record.** The server reads who closed the item from the item itself. Every closed item has always named its closer, so items closed before this rule count too.
4. **The answer.** `COMMERCE_PRECONDITION_NOT_MET` with `details.precondition` `SECOND_PERSON_NEEDED`. It names no person. The other release checks are made first.
5. **Before the call.** The check is repeated just before the provider is called, for the person who released. If that person closed an item about a dispute in between, nothing is sent and a person gets a `PROVIDER_CALL_NOT_SENT` item.
6. **Not covered.** Evaluating the payout, and confirming what the provider shows about one already sent, stay open to the same person. One person with two logins cannot be detected.

# Amendment 2026-12-24: old operation keys expire (FIX-COM-004 Part 4; section 14)

- `commerce.aggregate_operations` rows are deleted 30 days after `recorded_at` by the retention expiry job of `fixora-worker` (owner decision 2026-12-24, `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-operation-keys-30-days.md`). It is the only Commerce table that expires: every other one is a financial or personal record and waits for OD-W6-14.
- No second money action becomes possible: each key is a new id made in the command that records it. What stops a repeated charge, refund or payout is the version the request must name (`expected_version`), the call's own record (ADR-0019) and the state of the payment or payout, and none of them expires.

# Amendment 2026-12-24: a declined charge may be tried again (OD-COM-003-03; sections 5, 7, 9, 15 and 17)

**Status: in force for test money only, on a part-owner's answer of 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-charge-retry.md`).** Implementation record: `docs/implementation/FIX-COM-005-plan.md`, section "A declined charge may be tried again". The text above is unchanged; this amendment adds to it.

- **The invariant.** A payment has at most one successful capture, whatever order the answers and the reports arrive in. An unknown answer to any attempt blocks every further attempt.
- **Section 5.** No state and no arrow is added. A declined capture stays `CAPTURE_PENDING`, and so does the payment while it is tried again.
- **Section 7, Command contract.** `RetryDeclinedCapture` (Mutation): a staff member with two factors within 15 minutes, never the payer, asks for the same charge again with a reason. Route `POST /api/v1/manage/payments/{paymentId}/capture/retry`, permission `payment.capture`. **No job, consumer or sweep tries again.** Everything `CapturePayment` checks is checked again. It is the same hold and exactly the held amount, under a new operation id; earlier attempts keep their own records. It is refused unless all of these hold:
  - a. The provider's own answer to every earlier attempt was a decline, and each was sent exactly once (`DECLINE_NOT_PROVEN`). When an earlier send of the same request failed as unavailable, the last answer says nothing about it, so the charge stays with a person. An unclear or missing answer, a rejection for another reason, and a decline learned only from a status read are not that. Neither is a report that says "declined" while the attempt is still on its way: it counts only once the attempt itself has answered the same.
  - b. Nothing ever said that an attempt charged the card (`CHARGE_REPORTED`). Closing the alert does not change this.
  - c. No other alert about the payment is open (`RECONCILIATION_ITEM_OPEN`).
  - d. The person did not close an alert that an earlier charge of this payment was in doubt: any alert about one, other than the plain declined one (`SECOND_PERSON_NEEDED`; OD-COM-002-05, test money only).
  - e. The hold is still the approved price (`HOLD_NOT_CURRENT`) and was made less than 7 days ago (`HOLD_LAPSED`). Seven days is how long the chosen provider keeps a hold (ADR-0021), not a business rule.
- **Just before the call is sent, a, b and the hold's age are checked again,** because a call can be sent later than the press (a staff `SEND_AGAIN`, or a replayed request). If one no longer holds, nothing is sent and the attempt is closed with an open item: `PROVIDER_CALL_NOT_SENT`, or the `PROVIDER_NOT_APPLIED` it already had. Once the hold has lapsed, a new try answers `HOLD_LAPSED`.
- **The declined item.** The staff member who tries again closes it. A second decline opens its own.
- **Section 9.** `PAYMENT_CAPTURE_FAILED` is published for the first declined attempt of a payment only, because Trust & Risk records a fraud signal for each one.
- **Section 15.** `payment.capture.retry`: the reason, the new operation id, the one it follows, the attempt number, the closed item and the fee policy version. The platform fee is read again on each try, so the contractor's share can change if the fee rule changed in between; the audit records the version used.
- **Section 17.** A charge reported for an attempt recorded as declined opens its own `PROVIDER_ANSWER_CONFLICT` item, also while the declined one is open. Nothing is applied. This needs a report that names its attempt. After a second try, a report that names only the hold matches no single attempt: it is kept `HELD`, stops every further try, and opens no item (G-COM-004-9).
- **Words for people.** "The charge did not go through". Nothing says that the bank declined it unless the provider's code says so.
- **Not decided.** Another card, what follows when the second try fails too, and what the homeowner is told. A charge that worked although its attempt reads declined: see the amendment for G-COM-005-12.

# Amendment 2026-12-24: a stuck payout stays visible (G-COM-005-9; section 7)

Recorded under the delegated authority of the engineering lead. Record: `docs/implementation/G-COM-005-9-plan.md`. No state, arrow, event or permission changes.

- **Stuck** means: the payout is `RELEASE_PENDING` and its last release request was handed to a person as `RECONCILIATION`. No command moves it.
- **`ResolveReconciliationItem`** refuses every item about that request (`COMMERCE_RECONCILIATION_NOT_APPLICABLE`, reason `PAYOUT_STUCK`) until the payout has moved.
- **`ReconcilePayments`** opens a new item for a stuck payout that no open item shows, with the kind and difference of the first. It asks the provider nothing.
- **A later provider report** about a stuck payout moves nothing: it is kept with the payout's open item. Only when no item is open does it open one of its own.

# Amendment 2026-12-24: a person reads a stuck payout at the provider (G-COM-005-9; section 7)

Approved by the engineering lead, for test money only. Record: `docs/implementation/G-COM-005-9-read-stuck-plan.md`. It changes "No command moves it" in the amendment above for the cases below only. No state, arrow, event or permission changes.

- **`ReconcilePayout`** also serves a stuck payout when the provider named a payout for its last request. `READ` asks the provider about every payout named by the call or by a report. The finding is `PAID` when exactly one is paid with the asked amount and every other one failed, `FAILED` when every one failed, and otherwise `NOTHING`.
- **`CONFIRM`** applies the finding the person names: `RELEASED` then `PAID`, or `FAILED`. It closes every open item of the request. It is refused (`REPORT_SINCE_READ`) when a report or a payout was added since the read. When the request's own answer was kept and never compared (Part 14 below), it is marked as compared only when it agrees with the finding.
- **`RetryFailedPayout`** after such a `FAILED` refuses the person who confirmed it (`SECOND_PERSON_NEEDED`). It also refuses (`EARLIER_ANSWER_IN_CONFLICT`) once a later report does not say "failed", also after a person closed that report's item. The same holds once a slower read shows a payout pending or paid, or a late answer of the request names another payout. A report without a request id counts when it names a payout already held for the request.
- **Still without a command:** another amount was paid, two payouts are paid, or a reported payout cannot be found.

# Amendment 2026-12-24: a second person sends a stuck payout again (G-COM-005-9; sections 7 and 14)

**Status: in force for test money, decided by a part-owner on 2026-12-24** (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition "sending a stuck payout again within 24 hours"; ADR-0019, amendment 2026-12-24, part A). Implementation record: `docs/implementation/G-COM-005-9-repeat-plan.md`. It changes "No command moves it" in the amendment "a stuck payout stays visible" for this one case. No state or arrow is added.

- **Section 7, Command contract.** `RepeatPayoutRelease` (Mutation), by the rules below.

1. **`RepeatPayoutRelease`** sends the same release request again, under the same operation id, when the provider was too busy or could not be reached. A staff person asks, with the reason, permission and sign-in of a release (`POST /manage/payouts/{payoutId}/repeat`).
2. **A second person.** Whoever released cannot repeat (`SECOND_PERSON_NEEDED`); the server and the database both refuse. (Changed on 2026-12-29 for the person who released: see the amendment "who may send a payout again when its releaser judged something".) Neither person may have closed an item about a dispute of the payment, or one about two answers that disagree about the payout (OD-COM-002-04), or have confirmed that an earlier, stuck request of the payout failed (the amendment above; a confirmed failure of a payout the provider never reported on does not count). The payer and members of the paid company are refused too.
3. **The window** ends 23 hours after the first request (`REPEAT_WINDOW_OVER`); a repeat does not restart it. The missing hour is engineering's choice.
4. **Refused** also after any provider report about the payout, also one that names only a provider payout known for one of its requests (`PROVIDER_REPORTED`, G-COM-002-20), while an earlier request may still turn out to have paid (`EARLIER_REQUEST_UNDECIDED`, G-COM-002-19), while an earlier answer is in conflict (`EARLIER_ANSWER_IN_CONFLICT`), when the payout's last request ended in any other way (`REPEAT_NOT_APPLICABLE`), and when any release check fails.
5. **Checked again.** Just before the claim: the release checks of point 4 (the amount, disputes, claims, risk and the rule). In the claim itself, the last moment before the call: who released, who repeats and who closed a dispute's or a conflict's item (point 2), the window (point 3), provider reports, an answer in conflict and the item (point 4), and any earlier request of the payout that may still turn out to have paid (G-COM-002-19). If a check fails, or the process stopped, nothing goes out; a person has to ask again. One repeat is sent once at most.
6. **The result.** Taken: the ordinary release, and the item closes under the person who repeated. Not taken again: the item stays, and it may be repeated once more inside the window. Unclear: one `PROVIDER_OUTCOME_UNKNOWN` item takes over, and nothing repeats it.
7. **No new id while an earlier attempt's outcome is unknown.** A repeat that the provider refuses, or declines without making a payout, says nothing about the first request. The payout stays `RELEASE_PENDING` with its item, never `FAILED`, so `RetryFailedPayout` stays refused. A later provider report about the payout is applied once, by the ordinary rules; it does not contradict the repeat's answer. When that report says the payout failed, `RetryFailedPayout` is allowed only if the provider's own answer to every attempt is kept and none says that a payout was made, every payout that a report or an own answer names was reported failed, by the last report about it, and none was ever reported paid (G-COM-005-19); otherwise it is refused (`EARLIER_REQUEST_UNDECIDED`). It is refused too when two or more payouts are named and the request was sent more often than that.
8. **An older "not taken" ends nothing.** Before "not taken" is applied, the call record is read again under the request's lock. If the call was sent again since, nothing changes: that attempt's answer decides. A repeat not sent yet is ended only by the reconciliation sweep, after its margin, never by a repeated key or a person's `READ`.
9. **Record.** `commerce.payout_release_repeats`: one row for each repeat, with the number of attempts made before it; what was asked is fixed and the result written once. The request's own row does not change. Audit: `payout.release.repeat`. Kept like every Commerce record (OD-W6-14).
10. **What staff read** (`getPayoutAsStaff`, 2026-12-25, FIX-OPSW-008). `way_out` is `SEND_SAME_AGAIN` when points 3 and 4 allow a repeat, otherwise null. The command and the read ask one function. It is a hint about the payout: it leaves out who is reading (point 2) and the release checks, which the command makes and names. Each release request also carries `asked_by_user_id`, as a payment's requests do.
    - **`stuck_step`** (added the same day) says in the same way what else moves the payout: `START_NEW` when `StartPayoutAgain` may make a new request, `ASK_PROVIDER` when `ReconcilePayout` can read it, `CONFIRM_FOUND` when the latest read found it paid or failed and nothing was added since, otherwise null. At most one of the two fields has a value.
    - **An open item of a payment** (`getPaymentAsStaff`) says what it is `about`: `CUSTOMER_RECORD`, `PAYOUT` or `PAYMENT`. It names no person, identifier or provider reference.

# Amendment 2026-12-24: a payout answer that contradicts an applied report (FIX-COM-002 Part 14; section 7)

Recorded on ADR-0019 PC-9 and `docs/implementation/FIX-COM-002-plan.md`, Part 14. The text above is unchanged; this amendment adds to it.

- **The late answer.** When a report about a payout was applied and the provider's own answer to the release then disagrees, the payout does not change and nothing is sent. A person gets one `PROVIDER_ANSWER_CONFLICT` item. An answer that agrees, or says nothing clear, opens none. "Pending" is no result, so it opens none when it names the same payout; when it names another payout, that payout may still pay, and a person gets the item.
- **`RetryFailedPayout` waits for that person.** While such an item is open for any release request of the payout, a retry is refused (`COMMERCE_PRECONDITION_NOT_MET`, `EARLIER_ANSWER_IN_CONFLICT`): the first payout may have been made. The check is repeated just before the provider is called; when it fails there, nothing is sent and the new request is closed with an item. That payout stays `RELEASE_PENDING`.

# Amendment 2026-12-24: an unclear customer-record or onboarding request reaches a person (G-COM-002-9, G-COM-002-11 b; section 7)

Recorded under the delegated authority of the engineering lead, on ADR-0019 PC-5 and `docs/implementation/FIX-COM-002-plan.md`, decisions P15-D1 to P15-D5. It changes "Not built (register G-COM-002-9 ...)" in the amendment of 2026-12-01: the item exists, the staff command does not yet. The rest of the text above is unchanged.

- **Reconciliation item.** When it is not clear whether the provider created a payer's customer record or a company's account, a person gets one item (`PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_ANSWER_CONFLICT` or `PROVIDER_CALL_MISMATCH`). While it is open, nothing new is sent. The first call's own answer is still recorded when it arrives late: a success stores the reference and ends the request, and the item stays open for a person. After a late refusal, no new request is sent until a person closes the item.
- **`ResolveReconciliationItem`** refuses the item of an open customer-record request.
- **Event.** A customer-record item is announced by `RECONCILIATION_EXCEPTION_CREATED`. An onboarding item has no payment, so it is not announced until version 2 of that event is in use (G-COM-004-9), no staff list shows it, and no command closes it (G-COM-002-11 b).
- **Card entry.** An unclear answer to a request for a card entry opens no item: the next request makes a new entry, and nothing waits for the old one.

# Amendment 2026-12-24: a declined refund may be sent again (OD-COM-003-03; sections 5, 7, 8, 9, 15 and 17)

**Status: in force for test money only. Lead-adopted at the recommended option under a part-owner's standing instruction of 2026-12-24** (`docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-refund-retry.md`). Implementation record: `docs/implementation/FIX-COM-005-plan.md`, section "A declined refund may be sent again". The text above is unchanged; this amendment adds to it.

- **The aim.** The homeowner gets a refund once. When something says that a refund counted as failed was paid, it counts again and a person is told.
- **Refund status `FAILED`.** The provider declined the refund and another refund replaced it. It no longer counts against what can still be refunded. A declined refund that nobody sent again stays `REQUESTED` and counts. `FAILED` has no event of its own.
- **Section 7, Command contract.** `RetryDeclinedRefund` (Mutation): a staff member with two factors within 15 minutes and a reason, never the payer and never a member of the company the payment pays, sends a declined refund again. Route `POST /api/v1/manage/payments/{paymentId}/refunds/{refundId}/retry`, permission `payment.refund`. In one transaction the declined refund becomes `FAILED` and a new refund for the same amount, with a new operation id, names it. **No job, consumer or sweep sends one again.** Everything `RefundPayment` checks is checked again. It is refused unless all of these hold; a, b and d are asked of this refund and of every refund it replaced:
  - a. Nothing ever reported it as anything but declined (`REFUND_REPORTED_PAID`). Closing the alert does not change this. A report that came before the provider answered may name only the provider's reference. It counts too: once the sweep joined it to the refund, and before that when the refund's own answer names the same reference.
  - b. The provider's own answer was a decline, and the refund was sent exactly once (`DECLINE_NOT_PROVEN`). A report, a status read, a missing answer and a rejection for another reason are not that. When an earlier attempt failed as unavailable, the last answer says nothing about it.
  - c. No other alert about the payment is open (`RECONCILIATION_ITEM_OPEN`).
  - d. The person did not close an alert about conflicting answers to it (`SECOND_PERSON_NEEDED`).
- **Just before the call is sent, a and b are checked again.** If one no longer holds, nothing is sent and the new refund's request is closed with an open item.
- **Section 8.** Staff see the failed refund. Its published status stays `REQUESTED`, because a client built earlier reads a third value as a broken answer, and `failed_at` is set. A payer's payment shows only the refund that replaced it.
- **Section 9.** The new refund publishes `REFUND_REQUESTED`.
- **Section 15.** `payment.refund.retry`: the reason, both refund ids, both operation ids, the item closed and the policy version.
- **Section 17: a late report.** When a refund the provider declined is then reported as paid, or as unclear, a person gets an item of its own, also while the declined one is open. If the refund was `FAILED` it becomes `REQUESTED` and counts again, in the same transaction. Nothing else is applied.
- **Payouts are unchanged.** Any refund, a failed one too, still blocks the payout.
- **Not decided.** No command settles a refund that counts again (G-COM-005-13). A new one that was not sent: see the amendment on withdrawing it.

# Amendment 2026-12-24: no second hold, raise or refund while the first may still succeed (G-COM-002-14; section 7)

Recorded under the delegated authority of the engineering lead, on ADR-0019 PC-9 and `docs/implementation/FIX-COM-002-plan.md`, Part 17. The text above is unchanged; this amendment adds to it.

- **Refused at the request.** `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization` and `RefundPayment` are refused (`COMMERCE_PRECONDITION_NOT_MET`) while an earlier request of the same kind is in the way. A hold is looked for on every payment of the work order, a raise and a refund on their own payment. `details.precondition` is `EARLIER_ANSWER_IN_CONFLICT` while an open `PROVIDER_ANSWER_CONFLICT` item names the earlier request, and `EARLIER_REQUEST_UNDECIDED` otherwise.
- **When the earlier request is out of the way.** It was never sent; it succeeded and that is applied; the call itself answered, at its only attempt, that it took nothing; or, once it has ended, a person closed an item about it after the call could no longer answer, and no item about it is open. A decline that only a report states is not enough: the call may still answer that it succeeded. While a decline is reported, the call's own "succeeded" is not enough either: the two disagree, and Commerce may not have compared them yet. Times are the database's, for the call and the item alike.
- **Checked again before the send.** The same check runs in the claim. When it fails there, nothing is sent and the request stays open; the sweep hands it to a person (`PROVIDER_CALL_NOT_SENT`).
- **The late answer.** When a call answers "succeeded" after a report declined it, or "pending" under another reference, a person gets one `PROVIDER_ANSWER_CONFLICT` item, also when the report had not settled the call record.
- **No answer at all.** `ReconcilePayments` opens one `PROVIDER_OUTCOME_UNKNOWN` item for an ended request that is still in the way (its call never answered for itself, or its answer was saved and not compared), unless an item about it is open already. A request sent twice whose second answer is a decline gets that item at once.
- **An open request.** While the earlier request itself is still open, no person can clear it: its item cannot be closed (`INTENT_OPEN`). For a lost answer Stripe knows nothing about, two people end it since 2026-12-29 (last amendment; G-COM-002-16).
- **Not covered.** A capture and a payout have rules of their own.

# Amendment 2026-12-25: a payout is retried only once the earlier one is settled (G-COM-002-19, OD-COM-002-04; section 7)

Recorded under the delegated authority of the engineering lead, on ADR-0019 PC-9 and `docs/implementation/FIX-COM-002-plan.md`, Part 18. Test money only. The text above is unchanged; this amendment adds to it.

- **`RetryFailedPayout` waits for the earlier call.** It is refused (`COMMERCE_PRECONDITION_NOT_MET`, `EARLIER_REQUEST_UNDECIDED`) while an earlier request of the payout may still turn out to have paid. A request is settled when it was never sent, when its call answered for itself (a refusal only when every attempt was answered), or when no answer can come any more, it was sent once and the provider reported the failure.
- **What the reports say.** A payout that a report calls paid after its last reported failure is not sent again (`EARLIER_REQUEST_UNDECIDED`), also after a person closed the item about it. When the request's own call was declined, or not taken at the last of several attempts, the rule is stricter: after several attempts at least one report must say that the payout failed; a payout ever reported paid refuses, one reported made refuses unless a later report says that it failed, and so does a report that names no payout. For a request sent once and not taken, any report refuses. Reports count in the order the provider dates them, and each only for the payout it names: when a request turns out to have a second payout, the failure of one says nothing about the other. A payout the call's own answer names counts as made, also when that answer contradicts what a report had recorded. **Changed 2026-12-27 (G-COM-005-19):** after several attempts a payout that an own answer names while it says "declined" needs its own failure report too; the failure of another payout does not stand for it. And when two or more payouts are named for one request, the provider did not join its attempts: a request sent more often than payouts are named refuses, also when all of them failed and a person confirmed it, because one attempt may have made a payout nobody named.
- **A second person.** Whoever closed a `PROVIDER_ANSWER_CONFLICT` item about the payout may not retry it (`SECOND_PERSON_NEEDED`).
- **Checked again before the send,** and in its claim. When it fails there, nothing is sent and the new request is closed with an item (`PROVIDER_CALL_NOT_SENT`).
- **A known failure reported again is no news.** The report that the payout failed, about the same call and with the same provider reference as one already applied, changes nothing and no longer holds back the retry. Any other report about a replaced request still goes to a person.

# Amendment 2026-12-25: a payout report without a request is recognised by its payout (G-COM-002-20, part 1; sections 7 and 17)

Test money only. A payout report that carries no request id is about a request when it names a provider payout that the request's own answer, its call record or another report named. It counts in the check before a retry, a start again and a repeat, and it never moves a payout. The provider sweep opens one `PROVIDER_ANSWER_CONFLICT` item that names the payout, instead of an `UNMATCHED_PAYOUT` item. Closing that item does not free the retry.

**Part 2, the same day (ADR-0021, amendment 2026-12-25).** A payout report can also name the request in the payout's own data at the provider. It then counts in the same check and in the item, only for a request of the company whose provider account sent it. It never applies the report. A report whose data disagrees with the echoed key or with the recorded call is joined to nothing and goes to a person.

# Amendment 2026-12-24: a fee that could not be read is read again (G-COM-005-9, rule E; section 14)

Recorded under the delegated authority of the engineering lead. Test money only; the rule is looked at again before real money (decision record of pull request #764). It replaces one sentence of the amendment of 2026-12-02 for FIX-COM-002 Part 4: "A payment holding such an item is not read again." Record: `docs/implementation/G-COM-005-9-fee-read-again-plan.md`.

- **`CreateCapturePayouts` keeps reading** a capture whose fee could not be read, on every run, also after its `PAYOUT_NOT_CREATED` item was opened or closed. When the provider's record shows the captured amount and a fee, the payout is set up as `NOT_ELIGIBLE`. A person releases it, after every check.
- **Another amount, or a fee as large as the payee share, still ends it.** An item with the difference is opened and nothing is read again.
- **The item is closed by a staff member only.** One closed while the fee is still unreadable is opened again by the next read that fails.
- The payment is locked before the job decides, so two runs at once set up one payout.

# Amendment 2026-12-25: a charge whose amount differs is read again on request (G-COM-005-9; section 7)

Approved by the engineering lead: a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer from them. Test money only. Record: `docs/implementation/G-COM-005-9-check-capture-again-plan.md`. It changes "nothing is read again" in the amendment above, for a staff member's request only.

- **Section 7, Command contract.** `CheckCaptureAgain` (Mutation), staff, `payment.reconcile`: the provider's record of a capture that showed another amount is read once more, after the commit. The payout is set up as `NOT_ELIGIBLE` only when the amounts are equal, and the open `PAYOUT_NOT_CREATED` items are then closed under that person.
- **`ResolveReconciliationItem`** refuses an item that shows such a difference (`AMOUNT_DIFFERS`) while no fee is recorded for the capture.
- No state, arrow, event or permission changes.

# Amendment 2026-12-24: a hold the provider did not take (G-COM-002-2; sections 5 and 7)

**Status: in force for test money, decided by a part-owner on 2026-12-24** (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition "entering a card again when Stripe did not take the request"). Implementation record: `docs/implementation/G-COM-002-2-plan.md`.

1. **The rule.** When the request for a hold clearly did nothing at the provider, its payment moves `AUTHORIZATION_PENDING -> AUTH_FAILED`, and the homeowner may start a new payment. No arrow is added; the cause is new.
2. **"Clearly" means** that the call record says so: the provider did not take the call, or no call was ever claimed ten minutes after the request. An unclear answer, a call in flight, any provider report about the request, or an item of another kind leaves the payment as it is, with a person.
3. **A person still gets one item** (`PROVIDER_NOT_APPLIED` or `PROVIDER_CALL_NOT_SENT`), because Fixora could be wrong.
4. **A late report of the first hold** records no hold. It gives a person one `PROVIDER_ANSWER_CONFLICT` item, and that payment can never be charged.
5. **No `PAYMENT_AUTHORIZATION_FAILED` is published.** That event counts against the homeowner in Trust & Risk.
6. **Two holds, then staff look.** After two holds of one work order that the provider did not take, `PreparePaymentEntry` answers `COMMERCE_PAYMENT_ENTRY_HELD` and `AuthorizePayment` answers `COMMERCE_PRECONDITION_NOT_MET` (`EARLIER_HOLDS_NEED_REVIEW`), until staff closed every item of those payments. Recommended option taken under the part-owner's standing instruction of 2026-12-24.

# Amendment 2026-12-24: disputes that the reports cannot settle (G-COM-005-5, G-COM-005-8; sections 5, 7, 8 and 15)

**Status: in force for test money only.** Statements 3, 5 and 6 are lead-adopted at the recommended option under a part-owner's standing instruction of 2026-12-24. They are not a separate answer of the owners, and are looked at again before live keys. Implementation record: `docs/implementation/FIX-COM-005-plan.md`, section "Disputes that the reports cannot settle". It changes statements 2a, 2c and 5 of "the payout after a dispute has ended"; the rest of that amendment is unchanged.

**Example.** The provider says the homeowner lost a $300 dispute, and later says they won it. Fixora cannot tell which is true now. A staff member asks the provider. If it shows every dispute of that charge as `WON`, another staff member can release the payout.

1. **A second dispute is recorded.** One more dispute of a `DISPUTED` payment is recorded beside the first, with its own amount, item and events. The payment's state does not move. Its amount may not be more than was captured.
2. **Several disputes, by the reports alone.** The payout is allowed only when every recorded dispute ended `WON`, each judged by its own reports as in 2b and 2c. One dispute's win says nothing about another. A report that names a recorded dispute, but no charge that a capture holds, belongs to that dispute's payment.
3. **Reports that contradict each other settle nothing.** Another outcome for a closed dispute, or a report that shows it open at or after its win, refuses the payout. No later report lifts that, not even `WON` after `LOST`. Only a staff check does.
4. **The staff check.** A staff member with `payment.reconcile`, two factors and a sign-in within 15 minutes asks, with a reason, for a `DISPUTED` payment. After the commit, Fixora reads the provider's own list of every dispute of each captured charge. It sends nothing about a dispute, moves no money and no state, and publishes no event. The finding is recorded and never changed:

   | Finding | What the provider showed | The payout |
   | --- | --- | --- |
   | `ALL_WON` | The whole list was read. It holds exactly the disputes Fixora knows, and each is won | The disputes no longer refuse it |
   | `OPEN`, `LOST`, `OTHER` | At least one dispute has that standing | Refused |
   | `UNKNOWN_DISPUTE` | A dispute that no report told Fixora about | Refused |
   | `MISSING_DISPUTE` | A dispute Fixora knows is not on the list | Refused |
   | `NOT_READ` | The list failed, changed while it was read, or was not read to its end. Also when it showed `ALL_WON` but a report that came in meanwhile does not fit that | Refused |

5. **The latest check decides.** The latest is the one that started last. `ALL_WON` outranks the reports the check saw, whatever their order, and nothing else. A report received later is judged by itself: it must be about a dispute the check covered and agree with the win. Otherwise the payout is refused again, an item tells a person, and only a new check can lift it. A report received before the check but saved after it refuses the payout until a new check, and an item tells a person, also when the report agrees with the win. A check that finds anything else refuses the payout, also when the reports alone would allow it.
6. **Two people.** Whoever asked for any check of a payment whose finding was recorded may not release, retry, repeat or start again its payout: `SECOND_PERSON_NEEDED`, as for whoever closed an item. The payer and members of the paid company may not ask for a check.
7. **Everything else still applies.** Every item about the dispute must be closed, and every other release check must pass. The whole rule is read at evaluation, at release, on a retry and again just before the provider is called.
8. **What staff see.** `GetPayment`, the staff view, answers `dispute_check`: the finding, its time and `allows_payout`, or `null`. `allows_payout` is false as soon as a later report takes an `ALL_WON` away. An ask whose read was lost (the server stopped in between) records nothing: an earlier check then still decides, and staff ask again. It never holds the provider's reference.

- **Section 7, Command contract.** `CheckPaymentDisputes` (Mutation): statement 4. `POST /api/v1/manage/payments/{paymentId}/disputes/check`, answered 202, with the payment's expected version, an idempotency key and a reason. A payment that is not `DISPUTED` is refused (`COMMERCE_RECONCILIATION_NOT_APPLICABLE`, `NOT_DISPUTED`). A repeated key reads nothing again.

**Not covered.** A dispute that ended `LOST` or `OTHER` (G-COM-005-6). A dispute whose report never arrives: the check finds it (`UNKNOWN_DISPUTE`), but only a report can record it. A payout withheld at the last check: staff start it again (`StartPayoutAgain`, G-COM-005-9). Refunds after a dispute, wording for customers, evidence sent to the provider, and anything for real money.

# Amendment 2026-12-24: starting a refused or withheld payout again (G-COM-005-9, rules C and D; section 7)

**Status: in force for test money only; looked at again before live keys.** Rule C is a part-owner's answer. Rule D and point 4 are recommended options that the lead took under the part-owner's standing instruction of 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`). Implementation record: `docs/implementation/FIX-COM-002-plan.md`, Part 20. It changes "no command moves it" in the amendments above for the cases below only.

- **Section 7, Command contract.** `StartPayoutAgain` (Mutation): as points 1 to 9 say.

1. **What it does.** A staff member asks for a payout again that is still `RELEASE_PENDING` because the provider clearly refused its last request (C, once the cause is fixed), or because Fixora withheld that request and never sent it (D). The payout keeps its state: no arrow is added.
2. **A new request** is recorded under a new operation id before any call. The provider therefore cannot recognise a repeat, so the conditions below replace that protection.
3. **Conditions.** The last request is closed without having moved the payout. Every request of the payout is one of these:
   - **never sent:** it is closed and no provider-call record exists. This is read under the lock that a send takes, and a request's own send never claims it once it is closed;
   - **refused** at its only attempt;
   - **one whose payout ended as failed**, when its call answered for itself and it is settled as for `RetryFailedPayout` (G-COM-002-19). A decline or refusal counts at its only attempt and, since 2026-12-25 (G-COM-005-19), also when the call was sent more than once, every attempt has its own answer and the provider reported the payout as failed (since 2026-12-27 also when a report settled the call while the repeat was out, so that the repeat's answer is only kept beside it): decided by a part-owner on 2026-12-25 (option A), for test money only; looked at again before real money. Record: `docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`. A call that never answered for itself refuses, also when its payout was reported failed: that decision does not cover it, and no command moves such a payout yet (register G-COM-005-26, which blocks live keys). A call sent once whose answer came after a report had settled it refuses as well (a limit, G-COM-005-32).
4. **The two kinds may mix** in one payout, for example withheld first and then refused.
5. **Refused** (`COMMERCE_PRECONDITION_NOT_MET`): `EARLIER_ANSWER_IN_CONFLICT` while two answers about a request wait for a person; `EARLIER_REQUEST_UNDECIDED` when a request is open, unclear, never answered, or was sent more than once without an own answer to every attempt and a failure, or when a provider report speaks against what it proved, even after a person closed the alert about that report: any report about a request that was never sent or was refused; a report about a declined one that names no payout, or one that was paid or did not fail last; a report that a failed payout was paid, unless a later report about that same payout says that it failed; a report of another payout under the same request, unless that one failed last; `SECOND_PERSON_NEEDED` for whoever closed such a conflict about this payout (OD-COM-002-04) or an item about a dispute of the payment.
6. **Every release check runs again**, at the press and just before the send. What points 3 and 5 say about the earlier requests is read once more in the claim itself. When it no longer holds, nothing is sent and a person gets an item.
7. **The old item is closed** under the person who starts the payout again. A later report about the replaced request then opens an item of its own.
8. **`RetryFailedPayout`** asks the same of the earlier requests when one of them ended this way. The rules of the amendment "a payout is retried only once the earlier one is settled" (G-COM-002-19) apply to `StartPayoutAgain` as well. Point 3 is stricter: a request that never answered for itself is not settled here, and neither is one that the provider was too busy to take, or could not be reached for. The last kind is sent again with `RepeatPayoutRelease`, inside its window; that command asks these rules of the requests before it as well.
9. **Who.** As for a release: staff with two factors within 15 minutes, a reason, never a member of the payee company and never the payer. No job starts a payout again.

# Amendment 2026-12-24: a payout evaluation that keeps failing reaches a person (FIX-COM-004; section 14)

Recorded under the delegated authority of the engineering lead. Implementation record: `docs/implementation/FIX-COM-004-evaluation-alert-plan.md`. The text above is unchanged; this amendment adds to it.

- **`EvaluatePayouts` now has an escalation.** When a payout cannot be evaluated five counted times in a row, at least 30 minutes apart, a person gets one open `SWEEP_ADVANCE_FAILED` item that names the payment and the payout.
- **A look fails** when the evaluation throws, or when the only thing missing is an answer from Trust & Risk about a claim or a risk hold. A payout that waits for a known reason opens nothing.
- **The item changes no payout.** It never releases, holds or sends money. The job keeps trying, and a later good evaluation leaves the item open for a person to close.
- **Limit: the count is kept in the memory of one worker.** A restart counts again from none, and each worker counts for itself. A worker that restarts more often than every two hours never opens the item; a run in which an evaluation throws is then only reported as `partial`. Accepted by the engineering lead on 2026-12-24.

# Amendment 2026-12-24: an answer nobody compared is found again (G-COM-002-13; sections 7 and 16)

Recorded on ADR-0019 PC-9 (clarification of the same date) and `docs/implementation/G-COM-002-13-plan.md`. No state, arrow, event or permission changes.

- **`ReconcilePayments`** first compares every own answer of the provider that was saved and never compared, for a hold, a raise, a charge, a refund and a payout. A contradiction opens one `PROVIDER_ANSWER_CONFLICT` item. An answer is compared once, so an item a person closed is not opened again for it. An answer that cannot be compared is counted, and the run is reported as `partial`; the others are still compared. One that still cannot be compared an hour after it was saved is handed to a person with the same item, once.
- **A report that contradicts a saved answer** of a request still open opens the item and settles the answer with it, so there is one item for one cause.
- **`AuthorizePayment`, `AdjustAuthorization` and `RefundPayment`** are refused with `EARLIER_ANSWER_IN_CONFLICT` also when the contradiction about the earlier request is saved and the item is not open yet. A person's check of that request counts from the moment its call answered.
- **`RetryFailedPayout`** is refused (`EARLIER_ANSWER_IN_CONFLICT`) also when the contradicting answer is saved and the item is not open yet. Staff then see no item until the sweep has run. An answer that agrees delays nothing.

# Amendment 2026-12-24: a staff member settles an unclear customer record (G-COM-002-9; sections 7 and 15)

**Status: in force for test money.** Recorded on ADR-0019, amendment 2026-12-24, part B, and `docs/implementation/G-COM-002-9-plan.md`. It adds the staff command that the amendment "an unclear customer-record or onboarding request reaches a person" left out for the customer record; the next amendment adds the one for a company's account.

- **Section 7, Command contract.** `RecoverCustomerRecord` (Mutation): a staff member settles the open item of a customer record whose answer was lost, by the rules below.
- **Three actions.** `LOOK` reads the provider's records for the one that carries this request's id, and shows when it was made. `CONFIRM` looks again and stores it if the time still agrees; when the request has its answer meanwhile, it stores that one, needs no time and has no time limit. `REPEAT` sends the identical request under the same operation id, within 23 hours of the first try. None moves money.
- **Finding nothing proves nothing.** `NONE`, `SEVERAL`, `TAKEN` (Fixora already holds the record for someone else, or another one for this homeowner, however it was stored; a `REPEAT` then sends nothing) and `UNREADABLE` change nothing: the item stays open and nothing new is sent.
- **Who.** A staff member with the permission `payment.reconcile`, two factors, a sign-in within 15 minutes and a reason; never the payer and never a member of the company being paid. Route `POST /api/v1/manage/payments/{paymentId}/reconciliation-items/{reconciliationItemId}/customer-record`.
- **Result.** A stored record ends the request and closes the item under the person who acted; the homeowner can then enter a card. A stored reference is never replaced: a different answer closes this item and opens a `PROVIDER_ANSWER_CONFLICT` item, also when it arrives while a confirmation is being stored.
- **A request that was not taken.** If the provider's own answer says so after the item was opened, nothing was made. For 23 hours the way on is `REPEAT`, under the same id, and closing the item is refused (`INTENT_OPEN`). After that, or at once when the provider refused the request, `ResolveReconciliationItem` ends the request with the item, and the homeowner's next try is a new request. Any other open request keeps its item (`INTENT_OPEN`), also one with two different answers: no command settles that one yet.
- **Section 15.** `payment.customer-reference.look`, `.confirm`, `.repeat` (each with the reason, written before the provider is called), `payment.customer-reference.record`, `payment.customer-reference.conflict` when a new item replaced this one, and `payment.customer-reference.close` when the provider had refused, or never took, the request. No provider reference in any of them, nor in the answer.

# Amendment 2026-12-24: a staff member settles an unclear company account (G-COM-002-11 b; sections 7, 8, 14 and 15)

**Status: in force for test money.** Recorded on ADR-0019, amendment 2026-12-24, part B, and `docs/implementation/G-COM-002-9-plan.md`, section 6. It replaces the sentence about an onboarding item in "Event" of the amendment "an unclear customer-record or onboarding request reaches a person": the item is announced, shown and closed as follows.

- **Section 7, Command contract.** `RecoverPayeeAccount` (Mutation): a staff member settles the open item of a company's account whose answer was lost, with the three actions and the rules of `RecoverCustomerRecord`.
- **Who.** The permission `payee.onboard`, because a repeat may create the account; two factors, a sign-in within 15 minutes and a reason; never a member of that company. Route `POST /api/v1/manage/reconciliation-items/{reconciliationItemId}/payee-account`.
- **The hosted address** comes only with the answer to a `REPEAT` that is stored. It is shown once and never stored, logged or audited. After `CONFIRM` there is none (a new one: the amendment of 2026-12-25).
- **`ResolveUnmatchedReconciliationItem`** also closes the item of an onboarding request that has ended, for example by a late refusal, or that the provider's own answer says was not taken; that one ends with its item, once it can no longer be repeated (23 hours after the first try, or at once when the provider refused it). The company can then be asked for again. Any other open request, also one with two different answers, is refused with `INTENT_OPEN`. A member of the company is refused always.
- **Two different answers** always open a `PROVIDER_ANSWER_CONFLICT` item, also when the first one is already stored.
- **Section 8.** `ListReconciliationItems` names the company of an onboarding item (`payee_organization_id`).
- **Section 14.** An onboarding item is announced by version 2 of `RECONCILIATION_EXCEPTION_CREATED`, in the item's own transaction.
- **Section 15.** `payee.onboarding.look`, `.confirm`, `.repeat` (each with the reason, written before the provider is called), `.record`, `.conflict` and `.close`.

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
- **Different fees (`FEES_DIFFER`, added 2026-12-25).** A second try reads the fee rule again. The hold shows that it was charged, not by which try, so when the tries that were sent carried different platform fees nobody can record the charge: the contractor's share would be a guess. The payment stays `CAPTURE_PENDING`, its item stays open, and the card is not asked again (register G-COM-005-21). A newer version of the rule with the same rate is not a different fee. A try that was never sent does not count. **Changed 2026-12-29 (recommended option under the part-owner's standing instruction, test money only):** the read also keeps the platform fee that the provider's record names on the charge. When a try that was sent for the charged amount asked for exactly that fee, its rule splits the charge. A named fee that no such try asked for refuses with `FEES_DIFFER`, also when every try was sent at the same rate. When the record names none, the charge is recorded if every try was sent at the same rate, and `FEES_DIFFER` stands otherwise.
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
- **Section 15.** `payment.reconcile.read-result` also says what an answer that proves nothing showed. `payment.refund.not-sent` records a refund that was closed instead of sent, with a fixed reason code and the operation ids. `payment.refund.changed-by-read` records a refund that a read made count, or fail, again.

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
- **Never:** after a dispute, when the provider shows no charge (only a charge can be disputed); more than the hold; when a report or an answer names **another hold** as charged, because a read of this one says nothing about it; when the provider shows nothing at all; when the provider's fee is not known (`FEES_DIFFER`, G-COM-005-21).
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

**Status: in force for test money only; which way is allowed is an owner's rule that is still open, before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, RO-1 to RO-15. No state, arrow, event type or permission is new.

- **Section 7, Command contract.** `ProposeRefundOutside` (Mutation; `payment.refund`, the refund policy, two factors within 15 minutes): the provider did not pay a refund out, and staff gave the money back another way. One staff member writes down the day, the amount, a reference and a reason. Fixora sends nothing and asks no provider, and the record counts for nothing yet.
- **Section 7, Command contract.** `ConfirmRefundOutside` (Mutation; the same rights): another staff member confirms exactly the newest record. From then on so much less is owed for that refund and can still be refunded, and the company's payout is held as for any refund. The refund stays `REQUESTED` and the payment keeps its state. No event is published. Once nothing is left to give back, the refund's open item is closed.
- **Section 7, Command contract.** `WithdrawRefundOutside` (Mutation; `payment.refund`, two factors within 15 minutes): the newest record waits no more. By whoever wrote it, or another person who may refund, whatever became of the refund. It never counted, so nothing about the money changes.
- **While a record waits**, `RefundPayment` and `RetryDeclinedRefund`, and `ReconcilePayment` `SEND_AGAIN` for a refund, refuse every refund of that payment (`OUTSIDE_RECORD_WAITING`), under the payment's lock. The same is asked just before a refund is sent: then nothing is sent and the request ends with a person (`PROVIDER_CALL_NOT_SENT`). While a refund is on its way no record is written (`EARLIER_REQUEST_UNDECIDED`).
- **Refused**, at the first two steps: a refund that is not owed (`REFUND_NOT_OWED`) or was never sent (`REFUND_NEVER_SENT`), more than is left of it (`MORE_THAN_OWED`), more than the charge together with every other refund, a record that is not the newest or was decided (`OUTSIDE_RECORD_REPLACED`), the same person twice (`SECOND_PERSON_NEEDED`), and everything `RefundPayment` refuses. Whoever may not ask for the refund again (OD-COM-002-05) may not write one down.
- **A report that it was paid after all** records nothing by itself. It opens an item for a person, as for every refund that did not go through.
- **Section 8.** The payer reads `given_back_outside` (amount and day) and what is still owed. Staff also read `outside_records` with the reference, both people, and whether a record waits, counts, was withdrawn or was replaced. The payer reads `covered` beside `given_back_outside` once other refunds give back what is left.
- **Section 15.** `payment.refund.outside.propose`, `payment.refund.outside.confirm` and `payment.refund.outside.withdraw` name the refund, the record, the person and the reason; the last two name both people. The reference is in neither.
- **Section 16.** `commerce.refund_outside_records` and `commerce.refund_outside_decisions` (confirmed or withdrawn; migration `_commerce-refund-outside-records.sql`). The database refuses a confirmation by whoever wrote the record, a second decision about a record, more than the refund, and a confirmation for a refund that is recorded as paid. Rows are never changed or deleted.

# Amendment 2026-12-30: a raise or a refund that the provider answered with "pending" (G-COM-002-16, G-COM-002-33; sections 7, 8 and 15)

**Status: in force for test money only; looked at again before live keys. Recommended option taken under the part-owner's standing instruction.** Record: `docs/implementation/FIX-COM-005-plan.md`, part "A raise or a refund that stays pending". No action, state, event, table or permission is new.

**The case.** The provider took a raise or a refund, answered "pending" and never reported on it. The request stayed open, and nobody could ask.

- **Section 7: `ReconcilePayment READ`** now asks the provider for such a request, and nothing is sent again. A refund is asked for by the provider's own number from that answer. For a raise the hold itself is read.
- **Section 7: `CONFIRM`** records what the read showed, by its id. A refund that was paid is recorded as paid. One that failed ends its request as a report of it would (`PROVIDER_DECLINED`), and the money is still owed. A hold that names this very raise and keeps exactly the asked amount is recorded as the raised hold. The same serves a raise that did arrive and whose answer was lost.
- **Once only.** A report that comes after the confirmation changes nothing. One that comes before it settles the request, and the confirmation is refused.
- **Proves nothing:** a refund that is still pending, not found or unreadable, and a hold that keeps the old amount or any other one, or that does not name this raise. The request goes on waiting. A hold that names this raise and keeps the old amount is no proof either that nothing arrived: a person looks.
- **Section 7: `CONFIRM_NOT_TAKEN`** also ends a raise that is pending, by two people, but only when its hold is gone and was never charged.
- **An ended refund that was shown as pending once** and is then not found by Fixora's number is asked for once more by the provider's own number from that read (G-COM-002-33).
- **Section 8.** Staff read `provider_read` for these requests too. The page says since when a request is pending and when it was last asked about.
- **Not decided:** what follows when it stays "pending" for good. That is an owner's question.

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
- **Payouts that carry no operation id, did not fail and have another amount** settle nothing by themselves. `provider_read.unnamed_payouts` says how many there are, and the staff page tells whoever confirms to look at them first.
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
- **Without a command yet:** one request for a new hold about which two holds were named, one of them said to be charged. A read asks about one hold, so nobody can ask, the item stays, and nothing is charged. It blocks live keys (G-HO-013-H5-1).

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
- **After the payment ended** by one person or by two: when the provider tells of a hold of the request, the payment gets an open item (`PROVIDER_ANSWER_CONFLICT`) and no new card is held for the job, also not one that was asked for already. Closing that item after a look at the provider lets a new card through. When another report comes while a person closes it, that closing is refused (`VERSION_CONFLICT`) and the person looks again.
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
