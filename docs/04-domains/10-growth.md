# FIXORA
# Domain 10: Growth & Demand Orchestration
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own lifecycle, campaigns, audience/segment definitions, offers, campaign runs/recipients, attribution and capacity-aware demand orchestration.

**Owning PostgreSQL schema:** `growth`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `growth` tables directly.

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
| `Campaign` | `growth` | Authoritative domain entity |
| `CampaignVersion` | `growth` | Authoritative domain entity |
| `AudienceDefinition` | `growth` | Authoritative domain entity |
| `Segment` | `growth` | Authoritative domain entity |
| `CampaignTrigger` | `growth` | Authoritative domain entity |
| `EligibilityRule` | `growth` | Authoritative domain entity |
| `SuppressionRule` | `growth` | Authoritative domain entity |
| `Offer` | `growth` | Authoritative domain entity |
| `Promotion` | `growth` | Authoritative domain entity |
| `CampaignRun` | `growth` | Authoritative domain entity |
| `CampaignRecipient` | `growth` | Authoritative domain entity |
| `Attribution` | `growth` | Authoritative domain entity |
| `ExperimentVariant` | `growth` | Authoritative domain entity |
| `LifecycleState` | `growth` | Authoritative domain entity |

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
Campaign:
DRAFT -> VALIDATED -> SCHEDULED -> RUNNING -> PAUSED -> COMPLETED
                         \-> CANCELLED

Recipient:
CANDIDATE -> ELIGIBLE -> SEND_REQUESTED -> SENT -> CONVERTED
          -> SUPPRESSED / INELIGIBLE / FAILED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Growth decides WHO/WHY/WHEN; Engagement decides HOW.
2. Current consent/preferences/suppression are checked immediately before promotional send.
3. LLM-generated content may assist messaging but cannot independently determine legal/operational contact eligibility.
4. Campaign version is immutable once run starts.
5. Attribution is derived and never mutates transactional truth.
6. Capacity-driven campaigns must respect market/service eligibility and economics rules.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateCampaign` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateCampaignVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ValidateCampaign` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ScheduleCampaign` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `StartCampaignRun` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `PauseCampaign` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `EvaluateRecipient` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RequestCampaignSend` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordCampaignConversion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateOffer` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateSegment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `UpdateLifecycleState` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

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
| `GetCampaign` | Query | Authorized projection/aggregate read |
| `GetCampaignRun` | Query | Authorized projection/aggregate read |
| `GetRecipientStatus` | Query | Authorized projection/aggregate read |
| `GetSegment` | Query | Authorized projection/aggregate read |
| `GetLifecycleState` | Query | Authorized projection/aggregate read |
| `GetAttribution` | Query | Authorized projection/aggregate read |
| `GetCapacityOpportunity` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `CAMPAIGN_CREATED` | v1 | Published after authoritative state change where applicable |
| `CAMPAIGN_SCHEDULED` | v1 | Published after authoritative state change where applicable |
| `CAMPAIGN_RUN_STARTED` | v1 | Published after authoritative state change where applicable |
| `CAMPAIGN_RUN_FAILED` | v1 | Published in the transaction of a job's `RUN_FAILED` pause (FIX-GROW-006) |
| `CAMPAIGN_RECIPIENT_ELIGIBLE` | v1 | Published after authoritative state change where applicable |
| `CAMPAIGN_RECIPIENT_SUPPRESSED` | v1 | Published after authoritative state change where applicable |
| `CAMPAIGN_SEND_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `CAMPAIGN_CONVERTED` | v1 | Published after authoritative state change where applicable |
| `LIFECYCLE_STATE_CHANGED` | v1 | Published after authoritative state change where applicable |
| `OFFER_CREATED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_CAPACITY_OPPORTUNITY_CREATED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `MAINTENANCE_DUE`
- `WARRANTY_EXPIRING`
- `DIAGNOSTIC_RESULT_READY`
- `TECHNICIAN_AVAILABILITY_CHANGED`
- `WORK_COMPLETED`
- `REVIEW_SUBMITTED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Identity for consent/preferences.
- Home Intelligence for maintenance/warranty/equipment signals.
- Fulfillment/Supply for capacity.
- Trust & Risk for promotional policy.
- Engagement for delivery.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `growth`.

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

- `EvaluateCampaignAudience`
- `ProcessCampaignRecipients`
- `CapacityDemandScan`
- `AttributionProjection`
- `LifecycleRecalculation`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

If consent/eligibility is uncertain, suppress. Campaign failure must not affect service operations.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Segmentation must avoid inappropriate sensitive targeting; preserve consent and suppression evidence.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=growth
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

Operations may invoke approved commands but MUST NOT directly edit `growth` tables.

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

Early extraction candidate when fanout, scheduling, experimentation or marketing workload needs independent scaling.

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

# Amendment 2026-12-01: FIX-GROW-001 (column contract and entity readings)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and the decisions of founder round 27 (2026-11-28), when FIX-GROW-001 was planned (`docs/implementation/FIX-GROW-001-plan.md`, decisions D-1 to D-26). The text above is unchanged and reads together with this note. It records two kinds of content: the columns section 3 leaves to the Data Architecture Specification, and engineering decisions taken in the plan (its D-n entries, cited below). The lead may overturn those decisions; this note is not a founder decision. It adds no state, arrow, command, query or event.

- **Section 3, entities built.** `Campaign`, `CampaignVersion`, `AudienceDefinition`, `Segment`, `CampaignTrigger`, `EligibilityRule`, `SuppressionRule`, `CampaignRun`, `CampaignRecipient`, `Attribution` and `LifecycleState` have tables (migration `_growth-foundation.sql`), with the domain's idempotency keys in `growth.aggregate_operations`.
- **Section 3, entities not built.** `Offer` and `Promotion` (OD-W9-08 A: no monetary offer; no table holds an amount) and `ExperimentVariant` (OD-W9-11 A: no experiment runs on real people; Intelligence owns experiments). Each arrives, if ever, by expand migration with its own decision.
- **Section 3, `Campaign` (OD-W9-04 (i)).** The only campaign type is `SEASONAL_MAINTENANCE_REMINDER`, and the only trigger is `STAFF_SCHEDULED` (staff pick the date of each run). Another type or trigger needs a founder answer and an expand migration.
- **Section 3, `Segment` (OD-W9-07).** A segment uses one attribute of the closed allowlist (`OPEN_SERVICE_REGION`, `MARKETING_CONSENT`, `COMMUNICATION_PREFERENCE`, `EQUIPMENT_TYPE`, `PAST_SERVICE`) and a value that is an upper-case code or a uuid reference, never free text or a free-form query (plan D-7, review m-4); marketing consent carries no value. `EQUIPMENT_TYPE` and `PAST_SERVICE` are refused by the schema (`segments_attribute_gated_check`) until counsel answers the purpose-limitation question (OD-W9-22). An audience definition and its segments are append only, and a definition a campaign version names gains no segment.
- **Section 3, `CampaignRecipient` (FD-14 statement 1).** A recipient is a person by reference (a Customer & Identity user id and, optionally, a Home Intelligence property id), once per run; no contact address, consent or preference record is stored in `growth`. A refusal (`SUPPRESSED`, `INELIGIBLE`, `FAILED`) names its reason code. A send request and every later state hold the instant consent was read live (invariant 2 in storage), and that instant is written once (plan D-11, review m-2).
- **Section 3, `Attribution`.** A derived fact naming the recipient and the canonical event observed, by reference, once per event per recipient and append only; no window, weight, credit or score (OD-W9-10 deferred). *Decided 2026-12-24: see the amendment "what followed a reminder, recorded as facts" below.*
- **Section 3, `LifecycleState` (OD-W9-26 A).** One row per person holding one of `REGISTERED`, `PROPERTY_CREATED`, `FIRST_DIAGNOSIS`, `FIRST_SERVICE_REQUEST`, `FIRST_COMPLETED_JOB`; never a score.
- **Sections 4 and 13.** `Campaign` (with its versions, trigger and rules as children) and `CampaignRun` carry an aggregate version; recipients and lifecycle states are saved by compare-and-set on their state.
- **Section 6, invariant 4 in storage.** A campaign version that has a run accepts no change to its audience, trigger or rules: the schema refuses it (`*_run_started`) and serializes a run start against a concurrent version edit. The guards assume READ COMMITTED, the platform's isolation level, and refuse a write made at any other level (plan D-26, review m-1).
- **Section 5, a run.** No `CampaignRun` state machine exists; a run holds only its scheduled date, its start and its end (lead item G-GROW-001-3).
- **Retention (OD-W9-21).** Every `growth` table is a deferred retention class; the erasure participant is FIX-GROW-004's, and erasure is not activated for real users before it (`docs/runbooks/account-erasure.md`).

# Amendment 2026-12-01: FIX-GROW-003 (state machine edges, the approval step, the run)

Proposed under the owner's standing delegation for specification amendments (2026-11-03) when FIX-GROW-003 was planned (`docs/implementation/FIX-GROW-003-plan.md`, decisions D-3 to D-8, as amended by its review record), for the lead to ratify at review. The text above is unchanged and reads together with this note. These are engineering readings of the drawing in section 5; the lead may overturn them; this note is not a founder decision. It adds no state, no column and no event.

- **Section 5, `Campaign`.** The drawing is read as drawn: `DRAFT -> VALIDATED -> SCHEDULED -> RUNNING -> PAUSED -> COMPLETED`, and `SCHEDULED -> CANCELLED` (the backslash sits under `SCHEDULED`). One arrow is added: `RUNNING -> COMPLETED`, so a run that ends normally completes without passing through a pause it never had. A pause is final: `PAUSED` leads only to `COMPLETED`, and no campaign resumes (whether one may, after which kind of pause and by whom, is lead item G-GROW-003-2). Nothing leaves `COMPLETED` or `CANCELLED`; a draft or validated campaign is not cancelled (it sends nothing).
- **Section 5, the approval step (OD-W9-06; outline section 9).** No state is added between `VALIDATED` and `SCHEDULED`: `ScheduleCampaign` is the approval. It carries the approver and the version approved, which must be a version of the same campaign and the version that was validated, and is refused when the approver wrote any part of that version (founder round 27: a second staff member approves each campaign send, in every environment). The run started must be the campaign's own and run the approved version. Who drafted, which version was validated and which approved is recorded by FIX-GROW-002 (lead items G-GROW-001-1 and G-GROW-003-3).
- **Section 5, a run (lead item G-GROW-001-3).** No `CampaignRun` state machine exists. The campaign's `RUNNING`, `PAUSED` and `COMPLETED` are the state of its one run: `StartCampaignRun` starts it, `PauseCampaign` stops further send requests (OD-W9-24: a failed run pauses), and completing ends it. A next season's reminder is a new campaign.
- **Section 5, `Recipient`.** The second line of the drawing (`-> SUPPRESSED / INELIGIBLE / FAILED`) starts under `CANDIDATE` but in the syntax that continues from `CONVERTED`; it is read as follows. `SUPPRESSED` and `INELIGIBLE` are entered from `CANDIDATE` (the evaluation); `SUPPRESSED` is also entered from `ELIGIBLE` (the recheck immediately before a send, invariant 2); `FAILED` is entered only from `SEND_REQUESTED` (Engagement refused or failed the send). Nothing leaves `CONVERTED`, `SUPPRESSED`, `INELIGIBLE` or `FAILED`. An unknown or failed consent or eligibility read is `SUPPRESSED`, never `ELIGIBLE` (section 17). `SENT -> CONVERTED` is refused until the attribution rule is decided (OD-W9-10).
- **Section 6, invariant 2.** A send is requested only while the campaign is `RUNNING`, from a consent, preference and suppression read no older than a governed bound; no bound is decided, so until one is named no send is requested and the recipient stays `ELIGIBLE` (fail closed, lead item G-GROW-003-1). Once a pause commits, no send request commits after it.

```text
Campaign:
RUNNING -> COMPLETED

Recipient:
CANDIDATE -> SUPPRESSED
CANDIDATE -> INELIGIBLE
ELIGIBLE -> SUPPRESSED
SEND_REQUESTED -> FAILED
```

# Amendment 2026-12-01: FIX-GROW-002 (commands, queries, the approval record)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-GROW-002 was planned (`docs/implementation/FIX-GROW-002-plan.md`), for the lead to ratify at review. The text above is unchanged and reads together with this note. It adds no state, no arrow and no event; the lead may overturn it; it is not a founder decision.

- **Section 7.** `CompleteCampaign` is added (`RUNNING` or `PAUSED` to `COMPLETED`, the run's end written in the same transaction), the complete step the FIX-GROW-003 amendment names. `ScheduleCampaign` is the approval and creates the campaign's run with the date staff picked. `CancelCampaign` and `CreateOffer` are not built (no command names cancel; OD-W9-08 A). `UpdateLifecycleState` and `RecordCampaignConversion` are refused with stable codes until OD-W9-26's derivation rule and OD-W9-10's attribution rule exist. `EvaluateRecipient` and `RequestCampaignSend` are system commands with no route.
- **Section 8.** `GetCapacityOpportunity` is not built (OD-W9-04, outline A-9). `GetAttribution` lists a recipient's facts only.
- **Section 18 (authorization).** The staff routes need four permissions, `campaign.draft`, `campaign.approve`, `campaign.run` and `campaign.read`, all seeded to `platform_admin` only (OD-W9-06 A); the recipient commands are the system's.
- **Section 11.** The synchronous reads go through Growth's ports: Customer & Identity `GetContactFacts` (consent and preference per channel, topic `marketing`) and its staff grants, Home Intelligence `GetProperty` and `ListServiceRegions`, Trust & Risk `EvaluatePolicy` (`growth.promotional-frequency`). Every failed or unknown answer suppresses the recipient (section 17).
- **Invariant 4.** A version is frozen from validation, before any run (lead item G-GROW-003-3).

# Amendment 2026-12-01: FIX-GROW-004 Part A (events, consumers, jobs, erasure)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-GROW-004 Part A was planned (`docs/implementation/FIX-GROW-004-plan.md`, decisions D-1 to D-15), for the lead to ratify at review. The text above is unchanged and reads together with this note. The lead may overturn it; it is not a founder decision. It adds no campaign state and no arrow; the recipient suppression on a person's events reuses the existing move to `SUPPRESSED`.

- **Section 9 (published events, version 1).** Registered and written through the outbox in the transaction of their state change: `CAMPAIGN_CREATED`, `CAMPAIGN_SCHEDULED`, `CAMPAIGN_RUN_STARTED`, `CAMPAIGN_RECIPIENT_ELIGIBLE`, `CAMPAIGN_RECIPIENT_SUPPRESSED` and `CAMPAIGN_SEND_REQUESTED` (payload exactly `campaign_recipient_id`, `campaign_id`, `campaign_run_id`, `recipient_user_id`, `property_id` (nullable), `campaign_type`, `requested_at`, as agreed with FIX-ENG-007). `CAMPAIGN_CONVERTED` (OD-W9-10), `LIFECYCLE_STATE_CHANGED` (OD-W9-26), `OFFER_CREATED` (OD-W9-08) and `TECHNICIAN_CAPACITY_OPPORTUNITY_CREATED` (OD-W9-04) stay `pending`. Payloads carry identifiers, closed codes and instants only.
- **Section 10 (consumed events).** Consumed: `CONSENT_WITHDRAWN` (consent type `marketing`) and `COMMUNICATION_PREFERENCE_CHANGED` (topic `marketing` switched off on any channel) suppress the person's `CANDIDATE` and `ELIGIBLE` recipients in every campaign (reasons `CONSENT_NOT_GRANTED` and `PREFERENCE_OPTED_OUT`); `USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED` and `TRUST_RISK_DELETION_VETOED` make Growth an ADR-0017 erasure participant that follows the account's intent (tombstone `growth.erasure_intents`; deletion due suppresses at once with `ERASURE_REQUESTED`). Not consumed, each with its reason pinned by a test: `MAINTENANCE_DUE`, `WARRANTY_EXPIRING`, `REVIEW_SUBMITTED`, `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `WORK_COMPLETED`.
- **Section 16 (`EvaluateCampaignAudience`, `ProcessCampaignRecipients`).** Built as the scheduled jobs `growth-evaluate-campaign-audience` and `growth-process-campaign-recipients` under their own system actors; a contract fault or an unavailable candidate source pauses the campaign with cause `RUN_FAILED` and one audit row (OD-W9-24 A). `CapacityDemandScan`, `AttributionProjection` and `LifecycleRecalculation` are not built (OD-W9-04, Part B, OD-W9-26). The erasure hard-delete pass is exposed and not scheduled until account erasure is activated.
- **Section 7 (`PauseCampaign`, system path).** The jobs pause a running campaign through `PauseCampaign`'s system path with cause `RUN_FAILED`; as for a staff pause, the pause is final (G-GROW-003-2).
- **Section 12 (retention and erasure).** `growth-aggregate-operation` is active at 30 days (FD-14 statement 8). Erasure deletes the person's campaign recipients, attributions and lifecycle state; the staff columns of campaigns, versions, audience definitions and segments are kept (FD-14 statements 2 and 3). `growth-erasure-intent` is deferred with the other Growth records (OD-W9-21).

# Amendment 2026-12-02: FIX-GROW-004 Part B (the outcome of a requested send)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-GROW-004 Part B was built (`docs/implementation/FIX-GROW-004-plan.md` section 13, decisions P-1 to P-7), for the lead to ratify at review. The text above is unchanged and reads together with this note. It adds no state and no arrow.

- **Section 10 (consumed events).** Consumed from Engagement: `NOTIFICATION_DELIVERED` and `NOTIFICATION_FAILED`, version 2 (FIX-ENG-007 I-2). Only the one event per promotional send that names the recipient is read: `DELIVERED` moves the recipient `SEND_REQUESTED -> SENT`; `REFUSED` and `FAILED` move it `SEND_REQUESTED -> FAILED` (reasons `ENGAGEMENT_REFUSED`, `ENGAGEMENT_FAILED`). Every other event, any other code, an unknown recipient and a recipient no longer `SEND_REQUESTED` change nothing. `NOTIFICATION_SENT` is not consumed: it is published before a provider answers. `SENT` therefore means that at least one channel of the send was delivered (Engagement settles a send on its first delivery), not that every channel was.
- **Section 17 (failure and ambiguity).** A send that is never settled stays `SEND_REQUESTED`, also after its campaign completes, and a late outcome is still recorded. No wait turns an unsettled send into a failure (no such value is decided).
- **Section 16 (`AttributionProjection`).** Still not built, with the `WORK_COMPLETED` consumer and the conversion event: OD-W9-10 is deferred, so no rule relates a completed work to a send (G-GROW-004-9). *Superseded 2026-12-24 by the amendment "what followed a reminder, recorded as facts" below; the conversion event stays unbuilt.*


# Amendment 2026-12-02: FIX-GROW-006 (the run failure event)

Recorded under the owner's standing rule (gap G-VS-011-3, option A) when FIX-GROW-006 was planned (`docs/implementation/FIX-GROW-006-plan.md`, decisions D-1 to D-3 and D-8), for the lead to ratify at review. The text above reads together with this note; the one change to it is the `CAMPAIGN_RUN_FAILED` row in the table of section 9. It adds no state and no arrow.

- **Section 9 (published events).** `CAMPAIGN_RUN_FAILED` v1 is registered and written through the outbox in the transaction of a job's `RUN_FAILED` pause, with the pause's audit row. Payload exactly `campaign_id`, `campaign_type`, `campaign_version_id`, `campaign_run_id`, `failure_code` (the job's closed code) and `failed_at`. A staff pause publishes nothing. A campaign already paused publishes nothing, so a run fails at most once.
- **Section 17 (failure and ambiguity).** Operations opens a case about the run from the event (OD-W9-24 A). The case changes nothing in Growth: the campaign stays paused, and completing it stays a Growth staff step (G-GROW-003-2). If the intake is down, the audit row and the paused campaign remain the record.

# Amendment 2026-12-24: what followed a reminder, recorded as facts (FIX-VS-011; OD-W9-10 A)

Follows the owner decision `docs/01-business/founder-decisions/owner-decision-2026-12-24-reminder-results-as-facts.md`. It replaces the earlier notes that `AttributionProjection` and the `WORK_COMPLETED` consumer are not built. It adds no state, no arrow and no published event.

- **Section 3, `Attribution`.** After a recipient is `SENT`, a later `SERVICE_REQUESTED` or `WORK_COMPLETED` of the same home is one fact per event and recipient. It says what followed, never that the reminder caused it. There is no window: a job booked before the reminder and completed after it is recorded. A fact is recorded only if, when the event is processed, the reminded person's marketing consent stands and no erasure of them is under way. When another person asked for the service, the same must hold for that person (an engineering reading until counsel answers, OD-W9-22). A fact stays when a consent is withdrawn later. It is deleted when the reminded person is erased, not when the requester is.
- **Section 5.** `SENT -> CONVERTED` stays refused, and `CAMPAIGN_CONVERTED` stays `pending`: no attribution rule exists.
- **Section 10.** Consumes `SERVICE_REQUESTED` (added) and `WORK_COMPLETED`.
- **Section 11.** Marketplace Fulfillment, `GetServiceRequest` (a query): the home and the requester of a completed job's request, because `WORK_COMPLETED` names only the request. The requester's id is read for the consent check and never kept.
- **Section 16, `AttributionProjection`.** The two consumers do its work as events arrive; no scheduled job exists, since nothing is ever recomputed.
