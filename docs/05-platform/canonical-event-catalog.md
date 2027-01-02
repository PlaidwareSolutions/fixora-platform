# FIXORA
# Canonical Event Architecture & Event Catalog
## Versioned Business Facts for Domain Integration

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Purpose

This specification defines the canonical event envelope, naming/versioning rules, transactional outbox behavior, delivery semantics, consumer requirements and the initial catalog of Fixora business events.

# 2. Event Principle

An event states that something **already happened**.

Good:

```text
SCOPE_CHANGE_APPROVED
PAYMENT_CAPTURED
TECHNICIAN_ASSIGNED
```

Not an event:

```text
APPROVE_SCOPE_CHANGE
CAPTURE_PAYMENT
ASSIGN_TECHNICIAN
```

Those are commands.

# 3. Canonical Envelope

```json
{
  "event_id": "uuid",
  "event_type": "fixora.service_execution.scope_change_approved",
  "event_version": 1,
  "aggregate_type": "WorkOrder",
  "aggregate_id": "uuid",
  "occurred_at": "ISO-8601",
  "recorded_at": "ISO-8601",
  "actor_type": "user",
  "actor_id": "uuid",
  "market_id": "uuid|null",
  "correlation_id": "uuid",
  "causation_id": "uuid|null",
  "payload": {},
  "metadata": {
    "producer": "service-execution",
    "schema": "fixora.service_execution.scope_change_approved.v1"
  }
}
```

Field names follow the Day-4 Target Architecture section 13.1 (flat `actor_type` and `actor_id`); the type segment follows the registry's owner-derived naming rule of section 4. The machine-readable schema is `contracts/events/envelope.v1.schema.json` (FIX-EVT-001, owner decision D7, 2026-10-31).

# 4. Event Naming

Machine event type:

```text
fixora.<domain>.<past_tense_fact>
```

Examples:

```text
fixora.customer_identity.consent_granted
fixora.marketplace_fulfillment.technician_assigned
fixora.service_execution.work_completed
fixora.commerce.payment_captured
```

`<domain>` is the owning domain directory with `-` written as `_`, and `<past_tense_fact>` is the catalog constant in lower case; every identity in the registry follows this rule (FIX-EVT-001, owner decision D7, 2026-10-31).

Catalog constant names may remain uppercase snake case.

# 5. Versioning

`event_version` starts at `1`.

Compatible additive payload changes MAY remain same version if consumers tolerate unknown optional fields.

Breaking semantic/required-field changes require a new version.

Never repurpose an old field to mean something different.

# 6. Delivery Semantics

Initial delivery is **at least once**.

Therefore:

- Consumers MUST be idempotent.
- Duplicate event IDs MUST be safe.
- Global exactly-once is not assumed.
- Global ordering is not assumed.
- Per-aggregate sequence/version MAY be used where ordering matters.

# 7. Transactional Outbox

Critical state change and event intent are committed together.

```text
BEGIN
  domain state mutation
  outbox insert
COMMIT
```

The worker dispatches later.

# 8. Consumer Inbox / Dedupe

Consumers SHOULD persist processed event ID or use an equivalent idempotency mechanism when duplicate side effects matter.

External side effects require stronger dedupe.

# 9. Correlation and Causation

`correlation_id` connects the end-to-end business journey.

`causation_id` points to the command/event that directly caused the current event where known.

Example:

```text
POST approve scope change
  correlation=A
  -> SCOPE_CHANGE_APPROVED event B
       causation=request/command A1
  -> payment adjustment job/event C
       correlation=A
       causation=B
```

# 10. Event Payload Rule

Payload contains the business facts consumers need, not an uncontrolled database row dump.

Avoid:

- Secrets.
- Raw sensitive documents.
- Large media.
- Provider credentials.
- Entire mutable aggregate snapshots unless specifically designed.

Use IDs/object references.

# 11. Initial Canonical Event Catalog

| Event constant | Owning domain | Version | Meaning |
|---|---|---:|---|
| `USER_REGISTERED` | `customer-identity` | v1 | Business fact |
| `USER_VERIFIED` | `customer-identity` | v1 | Business fact |
| `USER_SUSPENDED` | `customer-identity` | v1 | Business fact |
| `USER_REINSTATED` | `customer-identity` | v1 | Business fact |
| `USER_CLOSED` | `customer-identity` | v1 | Business fact |
| `HOUSEHOLD_CREATED` | `customer-identity` | v1 | Business fact |
| `HOUSEHOLD_MEMBER_INVITED` | `customer-identity` | v1 | Business fact |
| `HOUSEHOLD_MEMBER_JOINED` | `customer-identity` | v1 | Business fact |
| `HOUSEHOLD_OWNER_PROMOTED` | `customer-identity` | v1 | Business fact |
| `PROPERTY_ACCESS_GRANTED` | `customer-identity` | v1 | Business fact |
| `PROPERTY_ACCESS_REVOKED` | `customer-identity` | v1 | Business fact |
| `CONSENT_GRANTED` | `customer-identity` | v1 | Business fact |
| `CONSENT_WITHDRAWN` | `customer-identity` | v1 | Business fact |
| `TERMS_ACCEPTED` | `customer-identity` | v1 | Business fact |
| `COMMUNICATION_PREFERENCE_CHANGED` | `customer-identity` | v1 | Business fact |
| `ROLE_ASSIGNED` | `customer-identity` | v1 | Business fact |
| `ROLE_REVOKED` | `customer-identity` | v1 | Business fact |
| `USER_DELETION_DUE` | `customer-identity` | v1 | Business fact |
| `ACCOUNT_DELETION_REQUESTED` | `customer-identity` | v1 | Business fact |
| `ACCOUNT_DELETION_CANCELLED` | `customer-identity` | v1 | Business fact |
| `ACCOUNT_ERASURE_REQUESTED` | `customer-identity` | v1 | Business fact |
| `PRIVACY_EXPORT_REQUESTED` | `customer-identity` | v1 | Business fact |
| `PRIVACY_EXPORT_READY` | `customer-identity` | v1 | Business fact |
| `ORGANIZATION_MEMBERSHIP_STARTED` | `customer-identity` | v1 | Business fact |
| `ORGANIZATION_MEMBERSHIP_ENDED` | `customer-identity` | v1 | Business fact |
| `ORGANIZATION_INVITATION_CREATED` | `customer-identity` | v1 | Business fact |
| `ORGANIZATION_INVITATION_ACCEPTED` | `customer-identity` | v1 | Business fact |
| `PROPERTY_CREATED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_UPDATED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_SYSTEM_ADDED` | `home-intelligence` | v1 | Business fact |
| `EQUIPMENT_ADDED` | `home-intelligence` | v1 | Business fact |
| `EQUIPMENT_IDENTIFIED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_FACT_INFERRED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_FACT_CONFIRMED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_FACT_DISPUTED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_FACT_SUPERSEDED` | `home-intelligence` | v1 | Business fact |
| `WARRANTY_RECORDED` | `home-intelligence` | v1 | Business fact |
| `WARRANTY_EXPIRING` | `home-intelligence` | v1 | Business fact |
| `MAINTENANCE_DUE` | `home-intelligence` | v1 | Business fact |
| `MAINTENANCE_COMPLETED` | `home-intelligence` | v1 | Business fact |
| `PROPERTY_DOCUMENT_ATTACHED` | `home-intelligence` | v1 | Business fact |
| `HOME_WAITLIST_DELETION_REQUESTED` | `home-intelligence` | v1 | Business fact |
| `DIAGNOSTIC_CASE_CREATED` | `diagnosis-ai` | v1 | Business fact |
| `DIAGNOSTIC_CASE_SUBMITTED` | `diagnosis-ai` | v1 | Business fact |
| `MEDIA_UPLOAD_AUTHORIZED` | `diagnosis-ai` | v1 | Business fact |
| `MEDIA_UPLOADED` | `diagnosis-ai` | v1 | Business fact |
| `MEDIA_PROCESSING_COMPLETED` | `diagnosis-ai` | v1 | Business fact |
| `AI_ANALYSIS_STARTED` | `diagnosis-ai` | v1 | Business fact |
| `AI_ANALYSIS_COMPLETED` | `diagnosis-ai` | v1 | Business fact |
| `MORE_EVIDENCE_REQUESTED` | `diagnosis-ai` | v1 | Business fact |
| `SAFETY_ESCALATED` | `diagnosis-ai` | v1 | Business fact |
| `HUMAN_REVIEW_REQUESTED` | `diagnosis-ai` | v1 | Business fact |
| `HUMAN_REVIEW_COMPLETED` | `diagnosis-ai` | v1 | Business fact |
| `DIAGNOSTIC_RESULT_READY` | `diagnosis-ai` | v1 | Business fact |
| `PRELIMINARY_SCOPE_CREATED` | `diagnosis-ai` | v1 | Business fact |
| `ESTIMATE_CREATED` | `diagnosis-ai` | v1 | Business fact |
| `DIAGNOSTIC_CASE_SAFETY_CLOSED` | `diagnosis-ai` | v1 | Business fact |
| `DIAGNOSIS_MEDIA_DELETION_REQUESTED` | `diagnosis-ai` | v1 | Business fact |
| `DIAGNOSIS_MEDIA_DELETED` | `diagnosis-ai` | v1 | Business fact |
| `CONTRACTOR_CREATED` | `marketplace-supply` | v1 | Business fact |
| `TECHNICIAN_INVITED` | `marketplace-supply` | v1 | Business fact |
| `TECHNICIAN_CREATED` | `marketplace-supply` | v1 | Business fact |
| `CREDENTIAL_SUBMITTED` | `marketplace-supply` | v1 | Business fact |
| `CREDENTIAL_VERIFIED` | `marketplace-supply` | v1 | Business fact |
| `CREDENTIAL_REJECTED` | `marketplace-supply` | v1 | Business fact |
| `CREDENTIAL_EXPIRING` | `marketplace-supply` | v1 | Business fact |
| `CREDENTIAL_EXPIRED` | `marketplace-supply` | v1 | Business fact |
| `INSURANCE_RECORDED` | `marketplace-supply` | v1 | Business fact |
| `TECHNICIAN_APPROVED` | `marketplace-supply` | v1 | Business fact |
| `TECHNICIAN_ACTIVATED` | `marketplace-supply` | v1 | Business fact |
| `TECHNICIAN_SUSPENDED` | `marketplace-supply` | v1 | Business fact |
| `TECHNICIAN_AVAILABILITY_CHANGED` | `marketplace-supply` | v1 | Business fact |
| `SERVICE_ZONE_CHANGED` | `marketplace-supply` | v1 | Business fact |
| `SERVICE_REQUESTED` | `marketplace-fulfillment` | v1 | Business fact |
| `MATCHING_STARTED` | `marketplace-fulfillment` | v1 | Business fact |
| `MATCH_CANDIDATES_GENERATED` | `marketplace-fulfillment` | v1 | Business fact |
| `JOB_OFFERED` | `marketplace-fulfillment` | v1 | Business fact |
| `JOB_ACCEPTED` | `marketplace-fulfillment` | v1 | Business fact |
| `JOB_DECLINED` | `marketplace-fulfillment` | v1 | Business fact |
| `JOB_OFFER_EXPIRED` | `marketplace-fulfillment` | v1 | Business fact |
| `TECHNICIAN_ASSIGNED` | `marketplace-fulfillment` | v1 | Business fact |
| `APPOINTMENT_SCHEDULED` | `marketplace-fulfillment` | v1 | Business fact |
| `APPOINTMENT_RESCHEDULED` | `marketplace-fulfillment` | v1 | Business fact |
| `APPOINTMENT_CANCELLED` | `marketplace-fulfillment` | v1 | Business fact |
| `TECHNICIAN_EN_ROUTE` | `marketplace-fulfillment` | v1 | Business fact |
| `TECHNICIAN_ARRIVED` | `marketplace-fulfillment` | v1 | Business fact |
| `MANUAL_DISPATCH_REQUIRED` | `marketplace-fulfillment` | v1 | Business fact |
| `REQUEST_CLOSED_BEFORE_WORK` | `marketplace-fulfillment` | v1 | Business fact |
| `HOMEOWNER_QUESTION_ASKED` | `marketplace-fulfillment` | v1 | Business fact |
| `WORK_ORDER_CREATED` | `service-execution` | v1 | Business fact |
| `WORK_ORDER_ACCEPTED` | `service-execution` | v1 | Business fact |
| `TECHNICIAN_FINDING_RECORDED` | `service-execution` | v1 | Business fact |
| `SCOPE_CONFIRMED` | `service-execution` | v1 | Business fact |
| `SCOPE_CHANGE_REQUESTED` | `service-execution` | v1 | Business fact |
| `SCOPE_CHANGE_APPROVED` | `service-execution` | v1 | Business fact |
| `SCOPE_CHANGE_REJECTED` | `service-execution` | v1 | Business fact |
| `WORK_STARTED` | `service-execution` | v1 | Business fact |
| `WORK_TASK_COMPLETED` | `service-execution` | v1 | Business fact |
| `PART_INSTALLED` | `service-execution` | v1 | Business fact |
| `COMPLETION_EVIDENCE_ATTACHED` | `service-execution` | v1 | Business fact |
| `WORK_COMPLETED` | `service-execution` | v1 | Business fact |
| `CUSTOMER_SIGNED_OFF` | `service-execution` | v1 | Business fact |
| `SERVICE_OUTCOME_RECORDED` | `service-execution` | v1 | Business fact |
| `WORK_ORDER_CLOSED` | `service-execution` | v1 | Business fact |
| `WORK_ORDER_CANCELLED` | `service-execution` | v1 | Business fact |
| `WORK_STOPPED_UNFINISHED` | `service-execution` | v1 | Business fact |
| `WORK_COMPLETED_IN_ENDED_VISIT` | `service-execution` | v1 | Business fact |
| `PAYMENT_CREATED` | `commerce` | v1 | Business fact |
| `PAYMENT_AUTHORIZED` | `commerce` | v1 | Business fact |
| `PAYMENT_AUTHORIZATION_FAILED` | `commerce` | v1 | Business fact |
| `PAYMENT_AUTHORIZATION_VOIDED` | `commerce` | v1 | Business fact |
| `PAYMENT_CAPTURED` | `commerce` | v1 | Business fact |
| `PAYMENT_CAPTURE_FAILED` | `commerce` | v1 | Business fact |
| `REFUND_REQUESTED` | `commerce` | v1 | Business fact |
| `REFUND_COMPLETED` | `commerce` | v1 | Business fact |
| `DISPUTE_OPENED` | `commerce` | v1 | Business fact |
| `DISPUTE_RESOLVED` | `commerce` | v1 | Business fact |
| `PAYOUT_ELIGIBLE` | `commerce` | v1 | Business fact |
| `PAYOUT_HELD` | `commerce` | v1 | Business fact |
| `PAYOUT_RELEASED` | `commerce` | v1 | Business fact |
| `PAYOUT_PAID` | `commerce` | v1 | Business fact |
| `PAYEE_SETUP_REQUESTED` | `commerce` | v1 | Business fact |
| `PAYOUT_FAILED` | `commerce` | v1 | Business fact |
| `RECONCILIATION_EXCEPTION_CREATED` | `commerce` | v1 | Business fact |
| `MEMBERSHIP_ACTIVATED` | `commerce` | v1 | Business fact |
| `MEMBERSHIP_CANCELLED` | `commerce` | v1 | Business fact |
| `POLICY_VERSION_ACTIVATED` | `trust-risk` | v1 | Business fact |
| `POLICY_VERSION_RETIRED` | `trust-risk` | v1 | Business fact |
| `RISK_FINDING_CREATED` | `trust-risk` | v1 | Business fact |
| `TRUST_RISK_DELETION_VETOED` | `trust-risk` | v1 | Business fact |
| `TRUST_RISK_DELETION_CLEARED` | `trust-risk` | v1 | Business fact |
| `TRUST_RISK_DELETION_REOPENED` | `trust-risk` | v1 | Business fact |
| `INCIDENT_OPENED` | `trust-risk` | v1 | Business fact |
| `COMPLAINT_OPENED` | `trust-risk` | v1 | Business fact |
| `COMPLAINT_RESOLVED` | `trust-risk` | v1 | Business fact |
| `CLAIM_OPENED` | `trust-risk` | v1 | Business fact |
| `CLAIM_DECIDED` | `trust-risk` | v1 | Business fact |
| `CLAIM_CLOSED` | `trust-risk` | v1 | Business fact |
| `ELIGIBILITY_BLOCK_CREATED` | `trust-risk` | v1 | Business fact |
| `ELIGIBILITY_BLOCK_CLEARED` | `trust-risk` | v1 | Business fact |
| `ENTITY_SUSPENDED` | `trust-risk` | v1 | Business fact |
| `MANUAL_OVERRIDE_RECORDED` | `trust-risk` | v1 | Business fact |
| `NOTIFICATION_CREATED` | `engagement` | v1 | Business fact |
| `NOTIFICATION_SENT` | `engagement` | v1 | Business fact |
| `NOTIFICATION_DELIVERED` | `engagement` | v1 | Business fact |
| `NOTIFICATION_FAILED` | `engagement` | v1 | Business fact |
| `MESSAGE_SENT` | `engagement` | v1 | Business fact |
| `MESSAGE_DELIVERED` | `engagement` | v1 | Business fact |
| `REVIEW_REQUESTED` | `engagement` | v1 | Business fact |
| `REVIEW_SUBMITTED` | `engagement` | v1 | Business fact |
| `REFERRAL_CREATED` | `engagement` | v1 | Business fact |
| `REFERRAL_QUALIFIED` | `engagement` | v1 | Business fact |
| `SUPPRESSION_CREATED` | `engagement` | v1 | Business fact |
| `CAMPAIGN_CREATED` | `growth` | v1 | Business fact |
| `CAMPAIGN_SCHEDULED` | `growth` | v1 | Business fact |
| `CAMPAIGN_RUN_STARTED` | `growth` | v1 | Business fact |
| `CAMPAIGN_RUN_FAILED` | `growth` | v1 | Business fact |
| `CAMPAIGN_RECIPIENT_ELIGIBLE` | `growth` | v1 | Business fact |
| `CAMPAIGN_RECIPIENT_SUPPRESSED` | `growth` | v1 | Business fact |
| `CAMPAIGN_SEND_REQUESTED` | `growth` | v1 | Business fact |
| `CAMPAIGN_CONVERTED` | `growth` | v1 | Business fact |
| `LIFECYCLE_STATE_CHANGED` | `growth` | v1 | Business fact |
| `OFFER_CREATED` | `growth` | v1 | Business fact |
| `TECHNICIAN_CAPACITY_OPPORTUNITY_CREATED` | `growth` | v1 | Business fact |
| `OPS_CASE_CREATED` | `operations` | v1 | Business fact |
| `OPS_CASE_ASSIGNED` | `operations` | v1 | Business fact |
| `OPS_CASE_ESCALATED` | `operations` | v1 | Business fact |
| `OPS_CASE_RESOLVED` | `operations` | v1 | Business fact |
| `OPS_CASE_CLOSED` | `operations` | v1 | Business fact |
| `MANUAL_ACTION_PROPOSED` | `operations` | v1 | Business fact |
| `MANUAL_ACTION_EXECUTED` | `operations` | v1 | Business fact |
| `MANUAL_ACTION_FAILED` | `operations` | v1 | Business fact |
| `SLA_AT_RISK` | `operations` | v1 | Business fact |
| `EXPERIMENT_STARTED` | `intelligence` | v1 | Business fact |
| `EXPERIMENT_ASSIGNED` | `intelligence` | v1 | Business fact |
| `EXPERIMENT_COMPLETED` | `intelligence` | v1 | Business fact |
| `MODEL_EVALUATION_RECORDED` | `intelligence` | v1 | Business fact |
| `DEMAND_FORECAST_GENERATED` | `intelligence` | v1 | Business fact |
| `SUPPLY_FORECAST_GENERATED` | `intelligence` | v1 | Business fact |
| `PROJECTION_REBUILT` | `intelligence` | v1 | Business fact |
| `PARTNER_CREATED` | `ecosystem` | v1 | Business fact |
| `INTEGRATION_CONFIGURED` | `ecosystem` | v1 | Business fact |
| `INTEGRATION_ACTIVATED` | `ecosystem` | v1 | Business fact |
| `INTEGRATION_DEGRADED` | `ecosystem` | v1 | Business fact |
| `INTEGRATION_DISABLED` | `ecosystem` | v1 | Business fact |
| `EXTERNAL_IDENTIFIER_MAPPED` | `ecosystem` | v1 | Business fact |
| `WEBHOOK_DELIVERY_FAILED` | `ecosystem` | v1 | Business fact |
| `EXTERNAL_CATALOG_SYNCED` | `ecosystem` | v1 | Business fact |

# 12. Identity Event Payload Minimums

Identity/access events SHOULD include subject/user/household/resource references and effective time.

Consent events include:

```text
consent_type
scope
status
policy_or_terms_version where applicable
effective_at
```

# 13. Home Intelligence Event Payload Minimums

Property/equipment events include:

```text
property_id
equipment_id when applicable
provenance_reference
fact_status/confidence when applicable
```

# 14. Diagnosis Event Payload Minimums

AI/diagnosis events include:

```text
diagnostic_case_id
analysis_id when applicable
model/prompt/rule version references
result status
safety classification references
```

Do not embed raw media.

# 15. Supply Event Payload Minimums

Eligibility/credential events include technician/contractor IDs, credential type/status and effective/expiration time as appropriate.

Sensitive credential contents are not included.

# 16. Fulfillment Event Payload Minimums

Include service request, offer, assignment, appointment and technician references as applicable.

Location events should be separate/limited if high-frequency realtime transport is introduced; do not flood canonical business event history with raw GPS samples.

# 17. Service Event Payload Minimums

Scope events include:

```text
work_order_id
scope_version_id
previous_scope_version_id when applicable
approval actor
commercial delta references where applicable
```

Completion events include outcome/evidence references, not binary evidence.

# 18. Commerce Event Payload Minimums

Financial events include internal payment/payout IDs, amount/currency where appropriate, provider reference IDs and status.

Never include raw card/bank credentials.

# 19. Risk Event Payload Minimums

Risk/claim events include IDs, status/reason-code categories and policy references.

Avoid sensitive narrative/evidence in general event payloads.

# 20. Engagement/Growth Events

Engagement delivery events use notification/message IDs and provider delivery status.

Growth events use campaign/version/run/recipient references.

Consent eligibility is not inferred from an old event; current consent is checked before promotional send.

# 21. Operations Events

Ops events include case, queue, actor and action/result references.

Manual-action events must preserve audit linkage.

# 22. Intelligence Events

Derived intelligence events are allowed for significant platform facts such as experiment assignment or forecast generation, but they remain non-authoritative.

# 23. Ecosystem Events

Integration events include partner/integration IDs and health/sync status, not secrets.

# 24. Event Registry

Maintain a machine-readable registry:

```text
contracts/events/registry.yaml
contracts/events/<domain>/<event>.v1.schema.json
```

Each registry entry includes:

```text
event_type
constant
owner
version
schema_path
description
pii_classification
retention_class
```

As built by FIX-EVT-001 (owner decisions D3 and D7, 2026-10-31): the registry is `contracts/events/registry.json`, mirroring the identities of `canonical-event-registry.yaml` (`event_type`, `constant`, `owner`, `version`, `classification`) and adding `status` (`pending` or `registered`), `payload_schema` (this section's `schema_path`) and `examples`. `description` is not yet recorded per event. Since FIX-HOME-004 (decision D9), `pii_classification` and `retention_class` are recorded for every registered event in `contracts/events/registry.json`, required on a `registered` entry and absent from a `pending` one: `pii_classification` is the Data Architecture section 9 classification of the personal data the payload may carry (`PUBLIC`, `INTERNAL`, `CONFIDENTIAL` or `RESTRICTED`), chosen by the owning domain when it registers the event's contract, and `retention_class` names a class of the FIX-DATA-007 retention registry (`platform/retention`), whose windows follow founder decision FD-14. `contracts/events/README.md` documents the definitions. The registry schema decides no domain's level.

# 25. Schema Validation

Producer tests MUST validate emitted events against registered schema.

Consumer contract tests SHOULD validate supported versions.

Unknown event version is not silently interpreted as an older version.

# 26. Event Evolution

For breaking changes:

1. Add v2 schema.
2. Producer may dual-publish only when explicitly planned.
3. Upgrade consumers.
4. Observe adoption.
5. Retire old version after compatibility window.

# 27. Failure Handling

Outbox dispatch failure:

```text
retry -> backoff -> persistent failure visibility -> Ops if material
```

Consumer failure:

```text
retry -> dead-letter/job failure record -> Ops if business impact
```

Do not delete failed events to clear a queue.

# 28. Event Security

Event transport/storage follows data classification.

Restrict access to sensitive event categories.

Logs should record event ID/type, not full sensitive payload by default.

# 29. Event Observability

Metrics:

- Outbox unpublished count.
- Oldest unpublished age.
- Dispatch latency.
- Consumer lag.
- Consumer retry/failure.
- Duplicate count.
- Unknown version count.
- Dead-letter count.

# 30. Claude Event Rules

Claude MUST:

- Register new canonical events.
- Identify owning domain.
- Define payload schema.
- Add producer tests.
- Add idempotent consumer tests.
- Preserve correlation/causation.
- Use outbox for critical state events.

Claude MUST NOT use events as a hidden command channel with imperative semantics.

# 31. Definition of Done

The event platform is ready when the envelope, registry, schemas, outbox dispatcher, consumer idempotency, failure visibility, metrics and initial catalog are implemented.

# Amendment 2026-11-25: FIX-SVC-006 (version 2 of two Service Execution events; correction W6-C4)

Recorded under founder round 18, OD-W6-01 option A, which approved correction W6-C4 in full ("the amount carried on `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (new event versions)"; `docs/01-business/founder-decisions/founder-round-18.md`; `docs/implementation/FIX-SVC-006-plan.md`, D-9). The tables above are unchanged and read together with this note.

- `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (owner `service-execution`) gain version 2: the version 1 payload plus the total of the named scope version's technician-confirmed price as the ADR-0018 M-7 object, `null` when the version has no price. Both versions are in `canonical-event-registry.yaml` and `contracts/events/registry.json`.
- Section 26 applied: version 2 is published for every confirmation and approval; nothing consumed version 1, so no dual publishing was planned and version 1 is retired at once (it stays registered so delivered events still validate).

# Amendment 2026-11-28: FIX-SVC-008 (`PART_INSTALLED` version 2; `PROPERTY_FACT_CONFIRMED` registered)

Recorded under the owner's question round of 2026-11-27 (round 22, G-HOME-008-1 remedy (a): a new Service Execution event version carrying the identifier facts and the home's equipment id; `docs/01-business/founder-decisions/founder-round-22.md`; `docs/implementation/FIX-SVC-008-plan.md`, D-3 and D-13). The tables above are unchanged and read together with this note.

- `PART_INSTALLED` (owner `service-execution`) gains version 2: the version 1 payload plus the work order's request, the equipment the part was fitted to and the part's make, model and serial number, each nullable; `CONFIDENTIAL`. Section 26 applied: Home Intelligence lists version 2 in the same change, so version 1 is retired at once (it stays registered so delivered events still validate).
- `PROPERTY_FACT_CONFIRMED` (owner `home-intelligence`) is registered at version 1 (from `pending`): a confirmed fact with the fact it superseded, never a value; `INTERNAL`.

# Amendment 2026-11-29: FIX-RISK-009 withdrawal (`CLAIM_CLOSED` version 2)

Recorded under founder round 31, OD-RISK-009-05 option A (`docs/01-business/founder-decisions/founder-round-31.md`), with founder round 25, OD-RISK-009-04 (`founder-round-25.md`), and the plan `docs/implementation/FIX-RISK-009-withdrawal-plan.md`. The tables above are unchanged and read together with this note.

- `CLAIM_CLOSED` (owner `trust-risk`) gains version 2: the version 1 payload with `outcome_code` and `policy_version_id` nullable and a required `closed_reason` (`DECIDED` with both codes, `WITHDRAWN_IN_ERROR` with neither); `CONFIDENTIAL`. Both versions are in `canonical-event-registry.yaml` and `contracts/events/registry.json`.
- Section 26 applied in two deployments: first the consumer (Commerce's `commerce.claim-closed`) lists versions 1 and 2 while the producer still publishes version 1 (Part A); then the producer publishes version 2 for every close and version 1 is retired (Part B). Commerce keeps version 1 so that a version 1 event delivered or still undelivered at the switch is applied; dropping it is a later decision.

# Amendment 2026-12-01: FIX-HO-014 Part 4 (`REVIEW_SUBMITTED` registered)

Recorded under founder round 34, item 5 (OD-ENG-001-01; `docs/01-business/founder-decisions/founder-round-34.md`), with the plan `docs/implementation/FIX-HO-014-plan.md`, section 12 (P4-4). The tables above are unchanged and read together with this note.

- `REVIEW_SUBMITTED` (owner `engagement`) is registered at version 1 (from `pending`): the review, its work order and the instant of submission, never an answer; `INTERNAL`.

# Amendment 2026-12-24: G-COM-004-1 step 1 (`WORK_ORDER_CANCELLED` registered)

Recorded under the owner's decision of 2026-12-24, item 3 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`; `docs/implementation/G-COM-004-1-step-1-plan.md`). The one change to the tables above is the `WORK_ORDER_CANCELLED` row in section 11.

- `WORK_ORDER_CANCELLED` (owner `service-execution`) is registered at version 1: the work order, its service request, the state, the cause (`REJECTED_SCOPE_CHANGE`, `SUPERSEDED` or `ASSIGNMENT_ENDED`) and the instant; `INTERNAL`. It carries no staff reason, person, price or address.

# Amendment 2026-12-24: G-COM-004-9 (`RECONCILIATION_EXCEPTION_CREATED` version 2)

Recorded under ADR-0019 PC-7 (a provider report that joins nothing reaches a person) and OD-W6-25 option A, with the plan `docs/implementation/G-COM-004-9-plan.md`. The tables above are unchanged and read together with this note.

- `RECONCILIATION_EXCEPTION_CREATED` (owner `commerce`) gains version 2: the version 1 payload with `payment_id` nullable and the kinds `UNMATCHED_AUTHORIZATION`, `UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_DISPUTE` and `UNMATCHED_PAYOUT`, each with a null `payment_id`; `CONFIDENTIAL`. Both versions are in `canonical-event-registry.yaml` and `contracts/events/registry.json`.
- Section 26 applied in two deployments. First the consumer (the Operations timeline) lists versions 1 and 2 while Commerce still publishes version 1. Then, only where that `fixora-worker` is live, Commerce publishes version 2 for every item. Version 1 stays registered, so delivered events still validate.

# Amendment 2026-12-25: G-COM-004-1 step 3 (`PAYMENT_AUTHORIZATION_VOIDED` registered)

Recorded under the owner's decision of 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`), ADR-0023 and `docs/implementation/G-COM-004-1-step-3-plan.md`. The one change to the tables above is its row.

- `PAYMENT_AUTHORIZATION_VOIDED` (owner `commerce`) is registered at version 1: the payment, its work order, the amount that was held and the state `VOIDED`; `CONFIDENTIAL`. It says that a hold was freed and nothing was charged. It carries no fee, reason or provider reference.

# Amendment 2026-12-28: G-FUL-002-1 step 3 (`WORK_STOPPED_UNFINISHED` and `WORK_COMPLETED_IN_ENDED_VISIT` registered)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), under statements 3 and 4 of the founder direction of 2026-12-28 (`docs/implementation/G-FUL-002-1-step-3-plan.md`). The one change to the tables above is these two rows in section 11.

- `WORK_STOPPED_UNFINISHED` (owner `service-execution`) is registered at version 1: the work order, its service request and the instant its assignment ended; `INTERNAL`. Work had started and was not completed. Published once for each work order. It carries no reason, person, price or address.
- `WORK_COMPLETED_IN_ENDED_VISIT` (owner `service-execution`) is registered at version 1 with the same fields and class. The work was completed in the instant in which its visit was ended, so nobody else is to be sent. Published once for each work order.

# Amendment 2026-12-28: G-FUL-002-1, Q7a (`REQUEST_CLOSED_BEFORE_WORK` registered)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), under statements 2 and 4 of the founder direction of 2026-12-28 (`docs/implementation/G-FUL-002-1-close-before-work-plan.md`). The one change to the tables above is this row beside the other events of Marketplace Fulfillment.

- `REQUEST_CLOSED_BEFORE_WORK` (owner `marketplace-fulfillment`) is registered at version 1: the service request, its state, the reason code (`HOMEOWNER_NOT_REACHED` or `HOMEOWNER_ASKED`) and the instant; `INTERNAL`. Staff closed the job before any work started. It carries no person, way of contact, price or address.

# Amendment 2026-12-29: G-COM-002-7 (`RECONCILIATION_EXCEPTION_CREATED` version 2, one more kind)

Recorded with ADR-0021, amendment "a company is charged for and paid out only while Stripe says its account is active". The text above is unchanged; this amendment adds to it.

- Version 2 gains the kind `PAYEE_NOT_READY`, with a null `payment_id`: the payment provider does not say that a payee company's account is active, and that stopped a payment or a payout. The event names no company. `CONFIDENTIAL`, as before. The change only adds a value; a worker that validates events must know it before an API that publishes it runs.

# Amendment 2026-12-29: G-COM-006-3 (`RECONCILIATION_EXCEPTION_CREATED` version 2, one more kind)

Recorded with ADR-0021, amendment "an event that cannot be read reaches a person". The text above is unchanged; this amendment adds to it.

- Version 2 gains the kind `UNREADABLE_PROVIDER_EVENT`, with a null `payment_id`: the payment provider sent authentic events that Fixora cannot read. The event names none of them. `CONFIDENTIAL`, as before. The change only adds a value; a worker that validates events must know it before an API that publishes it runs.

# Amendment 2026-12-30: G-COM-002-27 (`RECONCILIATION_EXCEPTION_CREATED` version 2, one more kind)

Recorded with the Commerce amendment "a charge for a job that ended before its work was completed". The text above is unchanged; this amendment adds to it.

- Version 2 gains the kind `CHARGED_JOB_ENDED`. It names its payment. `CONFIDENTIAL`, as before. The change only adds a value.
- **Only `fixora-worker` publishes it.** A worker that validates events must know the kind before one that publishes it runs beside it: stop every older `fixora-worker` first, and do not roll the worker back below this change while such an event is on its way.
- **What an older worker does with it:** it refuses the event before any consumer runs and keeps a job failure (`event-router`, `EVENT_CONTRACT_VIOLATION`). It does not try again by itself. The event stays in the outbox and is delivered again by hand (`docs/runbooks/event-redelivery.md`; `docs/implementation/G-COM-004-9-plan.md` section 6). Only the timeline entry waits for that: the item is in Commerce's own table, and staff see it at once.

# Amendment 2026-12-30: G-ID-009-4, part 2 (`HOMEOWNER_QUESTION_ASKED` registered)

Recorded under the owner's standing delegation for specification amendments (2026-11-03); plan `docs/implementation/G-ID-009-4-ask-the-customer-plan.md`. The one change to the tables above is this row beside the other events of Marketplace Fulfillment.

- `HOMEOWNER_QUESTION_ASKED` (owner `marketplace-fulfillment`) is registered at version 1: the service request and the instant; `INTERNAL`. Staff asked the homeowner in the app if Fixora should go on looking. It carries no words of the question, no person, no way of contact and no address. The worker that consumes it is released before the API that publishes it.

# Amendment 2026-12-30: FIX-COM-005 box 4 (`RECONCILIATION_EXCEPTION_CREATED` version 2, six more kinds)

Recorded with the Commerce amendment of the same date. The text above is unchanged; this amendment adds to it.

- Version 2 gains the kinds `PAY_WAITS_CHARGE_DIFFERS`, `PAY_WAITS_UNFINISHED_JOB`, `PAY_WAITS_DISPUTE_LOST`, `PAY_WAITS_DISPUTE_UNSETTLED`, `PAY_WAITS_REFUND_PAID` and `PAY_WAITS_REFUND_UNCLEAR`, with the `payment_id`: a company's pay waits for an owner's rule, and nothing failed; the last one: for a refund that may have been paid, and no other item tells of it. `CONFIDENTIAL`, as before. The change only adds values; a worker that validates events must know them before a process that publishes them runs.
- Version 2 gains the kinds `HOLD_ENDS_SOON` and `HOLD_LAPSED` (G-COM-006-1), with the `payment_id`: a card hold that was not charged ends soon, or ended. `CONFIDENTIAL`, as before. The change only adds values, as above.

# Amendment 2026-12-30: FIX-CON-013 Part 3 (`PAYEE_SETUP_REQUESTED` registered)

Recorded under the owner's standing delegation for specification amendments (2026-11-03); plan `docs/implementation/FIX-CON-013-plan.md`. The one change to the tables above is this row beside the other events of Commerce.

- `PAYEE_SETUP_REQUESTED` (owner `commerce`) is registered at version 1: the company and the instant; `CONFIDENTIAL`. Somebody asked for the payment setup of the company or for a new address of it. It carries no name, no setup address, no provider reference and no reason. As every event it names the acting account by id. The worker that consumes it is released before the API that publishes it.
