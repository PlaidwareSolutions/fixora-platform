# FIXORA
# Domain 3: Diagnosis & AI
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own diagnostic cases, guided intake, media metadata, AI analyses, hypotheses, safety findings, human review, recommendations and preliminary estimates while preserving separation from technician-confirmed truth.

**Owning PostgreSQL schema:** `diagnosis`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `diagnosis` tables directly.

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
| `DiagnosticCase` | `diagnosis` | Authoritative domain entity |
| `IntakeAnswer` | `diagnosis` | Authoritative domain entity |
| `MediaAsset` | `diagnosis` | Authoritative domain entity |
| `Transcript` | `diagnosis` | Authoritative domain entity |
| `AIAnalysis` | `diagnosis` | Authoritative domain entity |
| `AIHypothesis` | `diagnosis` | Authoritative domain entity |
| `SafetyFinding` | `diagnosis` | Authoritative domain entity |
| `Recommendation` | `diagnosis` | Authoritative domain entity |
| `HumanReview` | `diagnosis` | Authoritative domain entity |
| `PreliminaryScope` | `diagnosis` | Authoritative domain entity |
| `Estimate` | `diagnosis` | Authoritative domain entity |
| `EstimateVersion` | `diagnosis` | Authoritative domain entity |
| `ModelVersion` | `diagnosis` | Authoritative domain entity |
| `PromptVersion` | `diagnosis` | Authoritative domain entity |
| `RuleVersion` | `diagnosis` | Authoritative domain entity |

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
DiagnosticCase:
DRAFT -> SUBMITTED -> MEDIA_PROCESSING -> ANALYZING
                                      -> REVIEW_REQUIRED -> REVIEWING
                                      -> PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION
                                      -> CLOSED/CANCELLED

Analysis outcome:
RESULT_READY | MORE_EVIDENCE_REQUIRED | HUMAN_REVIEW_REQUIRED | SAFETY_ESCALATION | UNSUPPORTED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. AIAnalysis, HumanReview, TechnicianFinding and FinalOutcome are distinct records.
2. Every AI result records provider/model/prompt/rule versions, input references and property-context version.
3. Safety policy may deterministically block routing regardless of model confidence.
4. Malformed/unstructured provider output cannot directly mutate business state.
5. Preliminary estimate/scope is versioned and explicitly non-final until technician confirmation.
6. Raw media is private in R2; signed access is short-lived.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateDiagnosticCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SubmitDiagnosticCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordIntakeAnswer` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RequestMediaUpload` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ConfirmMediaUpload` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `StartAnalysis` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordAIAnalysis` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RequestMoreEvidence` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `EscalateSafety` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RequestHumanReview` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CompleteHumanReview` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `PublishPreliminaryResult` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateEstimateVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CloseDiagnosticCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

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
| `GetDiagnosticCase` | Query | Authorized projection/aggregate read |
| `GetAnalysisStatus` | Query | Authorized projection/aggregate read |
| `GetPreliminaryResult` | Query | Authorized projection/aggregate read |
| `GetDiagnosticEvidence` | Query | Authorized projection/aggregate read |
| `GetTechnicianDiagnosticBrief` | Query | Authorized projection/aggregate read |
| `GetAITrace` | Query | Authorized projection/aggregate read |
| `ListHumanReviewQueue` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `DIAGNOSTIC_CASE_CREATED` | v1 | Published after authoritative state change where applicable |
| `DIAGNOSTIC_CASE_SUBMITTED` | v1 | Published after authoritative state change where applicable |
| `MEDIA_UPLOAD_AUTHORIZED` | v1 | Published after authoritative state change where applicable |
| `MEDIA_UPLOADED` | v1 | Published after authoritative state change where applicable |
| `MEDIA_PROCESSING_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `AI_ANALYSIS_STARTED` | v1 | Published after authoritative state change where applicable |
| `AI_ANALYSIS_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `MORE_EVIDENCE_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `SAFETY_ESCALATED` | v1 | Published after authoritative state change where applicable |
| `HUMAN_REVIEW_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `HUMAN_REVIEW_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `DIAGNOSTIC_RESULT_READY` | v1 | Published after authoritative state change where applicable |
| `PRELIMINARY_SCOPE_CREATED` | v1 | Published after authoritative state change where applicable |
| `ESTIMATE_CREATED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `PROPERTY_CREATED`
- `EQUIPMENT_IDENTIFIED`
- `PROPERTY_FACT_CONFIRMED`
- `WORK_COMPLETED`
- `SERVICE_OUTCOME_RECORDED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Identity for access.
- Home Intelligence for property/equipment context.
- Trust & Risk for safety/DIY policy.
- AI provider adapters and R2 storage.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `diagnosis`.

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

- `ValidateMedia`
- `ExtractFrames`
- `ExtractAudio`
- `TranscribeMedia`
- `RunMultimodalAnalysis`
- `ValidateStructuredAIOutput`
- `AIProviderRetry`
- `ModelEvaluationProjection`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Safety and access fail closed. AI/provider uncertainty routes to more evidence or human review; provider failure must never fabricate a diagnosis.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Diagnostic media may reveal home interiors and people. Minimize retention/access, avoid raw media in logs, and audit reviewer access where appropriate.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=diagnosis-ai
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

Operations may invoke approved commands but MUST NOT directly edit `diagnosis` tables.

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

Strong early extraction candidate because media/AI workloads scale independently and may require specialized runtime/cost controls.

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

# Amendment 2026-11-04: FIX-DIAG-002

These amendments transcribe what FIX-DIAG-002 built (pull request #207) under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with them. Any decision they leave open is named and not decided here.

- **A-2. Version records are registered by a reviewed seed.** No command in section 7 creates `ModelVersion`, `PromptVersion` or `RuleVersion`; the reviewed list is registered idempotently at deployment (`registerReviewedVersions`). The list is empty until the AI vendor (OD-W2-01) and the safety rules (OD-W2-04) are decided.
- **A-5. Intake answers have a route.** `RecordIntakeAnswer` is exposed as `POST /api/v1/diagnostics/{id}/intake-answers` (permission `diagnostic.create`, at the version the client read, while the case is a draft). The case response returns the household's own answers; they are never logged, audited or published.
- **A-6. Two commands the state machine needs.** `StartMediaProcessing` (`SUBMITTED` to `MEDIA_PROCESSING`, the AI worker) and `StartHumanReview` (`REVIEW_REQUIRED` to `REVIEWING`, a reviewer, route `POST /api/v1/manage/diagnostic-reviews/{id}/start`) are added to section 7.
- **A-7. A held case is not analysed.** A submit stores the outcome of the deterministic safety check. A case whose latest stored check is not `allow` (including "no active policy") is refused `StartAnalysis` (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`) and waits. **Open, not applied:** whether a reviewer may take such a case, which would add a transition from `MEDIA_PROCESSING` to `REVIEW_REQUIRED` (OD-W2-04, founder).
- **A-8. Abandoning an upload.** `AbandonMediaUpload` (`POST /api/v1/diagnostics/{id}/media/{assetId}/abandon`, permission `diagnostic.media.upload`) rejects an unverified asset, which frees its slot; a submit is refused while any non-rejected asset is unverified (`DIAGNOSIS_MEDIA_UNVERIFIED`). How much verified evidence a case needs before it may be submitted is open (OD-DIAG-002-02, founder) and no minimum is set.
- **Section 7, command added by A-6.** `StartMediaProcessing`
- **Section 7, command added by A-6.** `StartHumanReview`
- **Section 7, command added by A-8.** `AbandonMediaUpload`


# Amendment 2026-11-05: FIX-DIAG-006

These amendments transcribe what FIX-DIAG-006 built (media processing jobs, Part B of FIX-DIAG-004) under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with them. Any decision they leave open is named and not decided here.

- **A-11. Media processing is per asset and starts at the upload.** `MEDIA_UPLOADED` is published while the case is a draft, so the jobs of section 16 act on one verified asset, not on a submitted case. An asset moves `UPLOADED` to `PROCESSING` and then to `PROCESSED`, `REJECTED` (validation: a type or size outside the governed limits, a corrupt or unsupported object, a duration over the limit) or `FAILED` (a step whose retries ran out). Each final status is announced once by `MEDIA_PROCESSING_COMPLETED`, with a closed reason code. Frames and the audio track extracted from a video are stored as assets of their own that name their source; a photo is kept with the home record. The AI worker reads what it needs to run or resume the jobs of an asset through an internal read of the application (`GetMediaProcessingPlan`), which is not one of the section 8 queries and is not routed. None of this moves the case: routing a case whose media was rejected or failed (to more evidence or to review) is open and proposed as A-10 (a `MEDIA_PROCESSING` to `REVIEW_REQUIRED` row beside A-7).
- **Section 7, command added by A-11.** `BeginMediaProcessing` (system actor `diagnosis.media-uploaded`): validates the stored row against the governed limits and moves the asset to `PROCESSING`, or rejects it.
- **Section 7, command added by A-11.** `RecordMediaDerivatives` (AI worker): records the frames or the audio track extracted from a video.
- **Section 7, command added by A-11.** `RecordTranscript` (AI worker): stores revision 1 of the transcript of an audio asset, with the registered model version.
- **Section 7, command added by A-11.** `CompleteMediaProcessing` (AI worker): the final status of an asset and `MEDIA_PROCESSING_COMPLETED`.
- **Section 10, consumed event added by A-11.** `MEDIA_UPLOADED` (own), consumed by `diagnosis.media-uploaded` under `consumeOnce`.
