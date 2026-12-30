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


# Amendment 2026-11-05: FIX-DIAG-005 (OD-W2-04, founder decisions of 2026-11-05)

These amendments record the founder's three decisions of 2026-11-05 on safety outcomes and the operations they need, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. No hazard, review threshold, severity or guidance wording is stated here: those stay open (OD-W2-04) and the guidance text is counsel's. A guidance reference in this amendment is a placeholder that is not for release.

- **A-12. A named reviewer closes a safety case.** A case that is safety-sticky is concluded only by a named human reviewer, who closes it with approved safety guidance. Safety-sticky means either a recorded `SAFETY_ESCALATION` analysis, or a case the safety check refused (A-13). The transition is `REVIEWING` to `CLOSED` and the review goes `IN_PROGRESS` to `COMPLETED` with outcome `SAFETY_ESCALATION`. The reviewer is a recorded person: a user, the same user the review names as its reviewer, never a system actor. The close names an approved guidance reference (id and version); the reference must be in the governed list of approved guidance, which a release composition must supply with counsel-approved references (the production composition passes none today, so a production API does not start until it does), and which holds one placeholder reference marked not for release in the default non-production governance. The close is audited, publishes `DIAGNOSTIC_CASE_SAFETY_CLOSED`, and is not a result: it never reaches `PRELIMINARY_RESULT_READY` or `CUSTOMER_DECISION`, creates no recommendation or scope, and publishes no `DIAGNOSTIC_RESULT_READY`.
- **A-13. A refused case reaches a reviewer, and no further.** Closing the open question of A-7 and applying the proposal A-10: a case in `MEDIA_PROCESSING` moves to `REVIEW_REQUIRED` (with its `REQUESTED` review) when its latest stored safety check is not `allow` (including no stored check and "no active policy"), or when one of its uploaded media assets is `FAILED`, or `REJECTED` with a recorded failure code (an abandoned upload carries no code and is not a failure). The move is made by the AI worker or by a reviewer. A reviewer may take a refused case and close it with safety guidance (A-12). A reviewer may not clear the refusal and may not send the case to AI analysis: the review of a refused case completes only by that close, and the outcomes `RESULT_READY` and `MORE_EVIDENCE_REQUIRED` are refused; `StartAnalysis` keeps refusing the case. A review outcome the founder has not routed stays refused. For a case held only because its media failed (the safety check allowed), the routing of DIAG-003 is unchanged.
  - *Note, founder decision round 4 (2026-11-05), not applied here:* `no active policy` means held for a person, not refused. A reviewer may conclude such a case with a preliminary result they write themselves; AI analysis stays off until a policy is active; a real `deny` still ends only in a safety close. This changes the A-13 rule for the no-policy case only and is built with the routing in FIX-DIAG-007 (no new catalog row).
- **A-14. No do-it-yourself outcome in Wave 2.** `DIY_RESOLVED` is not a status, no analysis or review outcome is a do-it-yourself outcome, and no transition reaches or leaves it. A later wave adds it with its own decision and a table row.
- **A-15. A safety escalation is sticky.** Nothing but the named-reviewer close of A-12 ends it. A review cannot complete `MORE_EVIDENCE_REQUIRED` on an escalated case (the case would leave review for capture), and a cancel of a safety-sticky case is refused. The close must not be reachable from any other command.
- **Open, not decided here.** The hazards that always stop automation and the review thresholds (OD-W2-04); the guidance wording and its approval (counsel); whether the close should wait for the Trust and Risk finding raised by the escalation to be closed (RISK-006 hand-off H-1: no founder decision asks for it, so the close does not read the finding); a reason code for the review request of a media-failed case (the registered `HUMAN_REVIEW_REQUESTED` v1 carries none); the caller of A-13 on the automatic path (the orchestrator of FIX-DIAG-007).
- **Section 7, command added by A-13.** `RouteHeldCaseToReview` (AI worker or a reviewer): moves a held case from `MEDIA_PROCESSING` to `REVIEW_REQUIRED` and creates its review.
- **Section 7, command added by A-12.** `CloseWithSafetyGuidance` (the named reviewer only): the close of A-12.
- **Section 9, event added by A-12.** `DIAGNOSTIC_CASE_SAFETY_CLOSED` v1: published once by the close, with identifiers, the guidance reference, the closed basis and the status `CLOSED`; no note and no guidance text.

# Amendment 2026-11-05: FIX-HO-004

This amendment transcribes what FIX-HO-004 (start diagnostic intake) needs from the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It states a route and the shape of governed data. It chooses no question, trade, hazard, threshold or emergency wording: those stay open (OD-W2-03, OD-W2-04, OD-W2-07).

- **A-17. The intake questions are served by the domain.** Guided intake (section 1) needs the questions to come from the owning domain, not from a client. `GetIntakeQuestions` is exposed as `GET /api/v1/diagnostics/{id}/intake-questions` (permission `diagnostic.read` on the case's property; a deny or an unknown case is the same `DIAGNOSIS_CASE_NOT_FOUND`). It returns the governed question set: an id and version, a release status, the questions (key, section `intake` or `safety`, prompt, answer type `text` or `yes_no`, whether required) and the wording the server states for each outcome of the submit-time safety check (`allow`, `review`, `deny`). A client shows the wording whose outcome equals the one the submit returned and decides nothing about danger. The set is governed data supplied by the composition like the media limits; the set that exists today is a placeholder, and a production composition refuses it. Since the owner decision of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`) the set is a draft that reads as the finished product and ends each card with "(Placeholder)"; its release status is `NOT_FOR_RELEASE`. Its two safety prompts are sentences to read, not hazard questions, because no answer had an effect when they were written (gap G-HO-004-1; since A-58 an answer can bring the case to a person). The same set serves every case until OD-W2-03 defines how it depends on trade and problem. The server does not check that a recorded answer's `question_key` belongs to the set (A-5 is unchanged); tightening that waits for the real set.
- **Section 8, query added by A-17.** `GetIntakeQuestions`

# Amendment 2026-11-05: FIX-HO-004 (founder decision round 4)

This amendment records the safety order the founder decided on 2026-11-05 (round 4, decision 1) and the operation it needs, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It chooses no hazard, threshold or wording (OD-W2-04, counsel).

- **A-18. A server safety check runs before the camera opens.** The deterministic check that `SubmitDiagnosticCase` runs also runs after the safety questions and before any media is requested; the check at submit stays the final record, and submit moves after capture (FIX-HO-005). `CheckCaseSafety` (`POST /api/v1/diagnostics/{id}/safety-check`, permission `diagnostic.submit`, a draft case only) evaluates the same policy with the same input as the submit (counts of answers and verified media, whether audio is present, the property-context version and the property's geography scope; it reads no answer content) and answers `{ safety_check: { outcome, allows_result, reason_codes } }`. It is a **command, not a query**: section 8 queries read and write nothing, while this operation causes a policy decision to be recorded in Trust & Risk and, on a `deny`, writes one audit row (`diagnostic-case.safety-check-denied`, case identifier and outcome only, no answer, no reason text). It changes no case state, stores **no** safety check row (so "the latest stored check" still means the submit-time record that `StartAnalysis` and A-13 read), and publishes no event. The wording shown for each outcome is the governed set of A-17. A stop is the server's: `RequestMediaUpload` runs the same check before it issues a link and refuses a `deny` with `DIAGNOSIS_SAFETY_CHECK_DENIED` (422, not retryable), with no Diagnosis row written (Trust & Risk keeps its own record of the decision, one per check, so one per page load and upload request); `review` and "no active policy" do not refuse it; a policy or port failure fails closed with the retryable `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE` for both operations. Retrying the check with the same idempotency key replays the stored answer (one audit row). The refusal has two stated limits: a replay of an earlier upload request with the same key returns the link it already issued, and `ConfirmMediaUpload` does not re-run the check, so a short-lived link issued before a `deny` can still complete; the check at submit is the backstop. The check does not yet read what the person answered: by founder decision (round 4, decision 3) the safety answers become policy input as closed values with the policy work, and until then no screen may imply they were assessed.
- **Section 7, command added by A-18.** `CheckCaseSafety`


# Amendment 2026-11-05: FIX-DIAG-007

This amendment transcribes what FIX-DIAG-007 Part 1 (the orchestrator and the routing of held cases; the real provider adapter is Part 2 and is not built) needs from the Diagnosis domain, and applies the founder's decision of round 4, decision 2 (2026-11-05), under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It chooses no hazard, threshold, severity, recommendation vocabulary or wording (OD-W2-04, counsel) and no AI vendor (OD-W2-01).

- **A-19. A submitted case is driven by an orchestrator.** The AI worker consumes `DIAGNOSTIC_CASE_SUBMITTED` as a job and drives the case from its stored state, one command per step, each with an operation id derived from the event id and the step: `SUBMITTED` to `MEDIA_PROCESSING` (`StartMediaProcessing`); a held case from `MEDIA_PROCESSING` to `REVIEW_REQUIRED` (`RouteHeldCaseToReview`, A-13), before `StartAnalysis` and without a provider call (a case the check refused is routed at once; a case held for a person, A-20 and A-25, or whose media failed, first waits for unfinished uploads); any other case from `MEDIA_PROCESSING` to `ANALYZING` (`StartAnalysis`), then a call to the AI provider port, the validation of its structured output against a versioned schema, and `RecordAIAnalysis`. A provider timeout, error, malformed or unsupported-schema output and an unsupported-content answer never become a result: the case goes to `REVIEW_REQUIRED` (invariant 4). The orchestrator waits while an uploaded asset is still `UPLOADED` or `PROCESSING`, except for a refused case. A delivery whose step replays with no change of state (an old event after the case went back for more evidence and was resubmitted) ends as skipped and changes nothing; the newer delivery drives the case. It reads the stored state through an internal read of the application (`GetOrchestrationPlan`), which is not one of the section 8 queries and is not routed. Only the registered AI worker acts. The pipeline is a composable unit and is not switched on in any deployed environment.
- **A-20. No active safety policy is held for a person, and a reviewer may conclude it.** Closing the note of A-13 (founder decision, round 4, decision 2). Of the cases whose latest stored check does not allow a result, those whose check names **no policy** (the outcome is `review`, no policy was active) are *held for a person*; every other such case (a `deny`, a check that names a policy and did not allow, an absent check) stays *refused*. A case held for a person is routed to review as A-13 says and is never analysed by the AI (`StartAnalysis` still refuses it) until a policy is active. Its named reviewer may conclude it with a preliminary result the reviewer writes: `ConcludeHeldCaseWithResult` records a reviewer-written recommendation code (checked for shape and for figures only; no vocabulary of codes is defined here) and an optional scope, completes the review with outcome `RESULT_READY`, and moves the case `REVIEWING` to `PRELIMINARY_RESULT_READY` and on to `CUSTOMER_DECISION`. The result is labelled preliminary, has source `HUMAN_REVIEWED`, carries no price, range or estimate figure (OD-W2-06) and is audited with identifiers only. It clears no check and does not send the case to AI analysis. A `deny`, a policy-named non-allow and an absent check remain refused (`DIAGNOSIS_CASE_HELD`) and end only in the safety close (A-12, A-13); an escalated case stays sticky (A-15); a case whose check allowed uses `CompleteHumanReview`. Whether a stored check that names a policy and says `review` may also be concluded by a reviewer is not decided here (OD-W2-04). The review of a no-policy case may still be ended by the safety close.
- **A-20 note (review).** "No active policy" is the absence of any active version of the safety policy only. A governed placeholder version and a policy resolution fault are not that: they refuse the submit (`DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE`) and store no check. No recommendation may be a do-it-yourself outcome (A-14) or carry a figure (OD-W2-06); both are refused by code (`DIAGNOSIS_DIY_OUTCOME_REFUSED`, `DIAGNOSIS_ESTIMATE_FIGURE_REFUSED`).
- **A-21. A failed upload that was replaced does not hold a case.** The media half of "held" (A-13) counts a `FAILED` asset, or a `REJECTED` asset with a recorded failure code, only when no later asset of the same kind (the same object class and media family) was verified later and is `PROCESSED`. An abandoned upload still carries no code and is no failure. A failed asset with no good replacement still holds the case.
- **A-22. A reviewer finds held cases.** `ListHeldCases` is exposed as `GET /api/v1/manage/diagnostics/held` (permission `diagnostic.review.read`): the cases in `MEDIA_PROCESSING` that are held, oldest first, each with the case id, the case version the reviewer acts on, the status, the closed hold reasons (`SAFETY_CHECK_REFUSED`, `NO_ACTIVE_SAFETY_POLICY`, `MEDIA_FAILED`) and the time of the last change. It returns no answer, media key, link, transcript or note.
- **Open, not decided here.** The real provider adapter, per-call cost in money, `ClassifySafetySignal` and `GenerateCustomerExplanation` (Part 2: OD-W2-01, OD-W2-09, OD-W2-12 and an AI provider ADR); the rule that turns an analysis into a recommendation shown to the household, so an AI result stays at `PRELIMINARY_RESULT_READY` (hand-off H-Result); whether a reviewer may conclude a case whose check names a policy and says `review` (OD-W2-04); a case whose uploaded media never becomes final (it stays in `MEDIA_PROCESSING` with a job failure record).
- **Section 7, command added by A-20.** `ConcludeHeldCaseWithResult` (the named reviewer only): the reviewer-written preliminary result for a case held for a person.
- **Section 8, query added by A-22.** `ListHeldCases`
- **Section 10, consumed event added by A-19.** `DIAGNOSTIC_CASE_SUBMITTED` (own), consumed by the orchestrator job of the AI worker.

# Amendment 2026-11-06: FIX-DIAG-007 (founder decisions, round 5)

This amendment records the four founder decisions of round 5 (2026-11-06) about cases held for a person, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it, and it corrects A-20 where it says otherwise. It chooses no template, wording, hazard or threshold (OD-W2-04, counsel) and does not settle the minimum evidence a case needs (OD-DIAG-002-02 stays open).

- **A-24. Reviewer free text is gated.** *(The release rule below is superseded by A-30: approved templates only, and no free prose for invited users.)* The scope prose a reviewer writes for the household (the `scope_content` of `ConcludeHeldCaseWithResult`) is allowed in the internal alpha. A production (release) composition refuses it, with `DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`, unless the governed settings list an approval of reviewer wording; the list is empty by default and is supplied by a composition once counsel approves a template or wording. A result with a recommendation code and no scope prose is not gated. The reviewer's private notes are never shown to the household and are not gated. No template is defined here.
- **A-25. A policy's `review` is held for a person.** Correcting A-20: a case whose latest stored check did not allow a result and whose outcome is `review` is *held for a person*, whether or not a policy was active when it was taken. Its named reviewer may conclude it with a result they write (A-20); AI analysis stays off for it (`StartAnalysis` still refuses it); routing does not clear the check. Only a `deny` and an absent check are *refused*, and end only in the safety close (A-12, A-13). The held list gives the reason `SAFETY_POLICY_REVIEW_REQUIRED` for a policy's `review` and `NO_ACTIVE_SAFETY_POLICY` for none.
- **A-26. A held-for-person case may go back for more evidence.** Correcting A-13 and A-15 for this kind of hold only: a reviewer may complete the review of a case held for a person with `MORE_EVIDENCE_REQUIRED` (or `RequestMoreEvidence`), which returns the case to `DRAFT` under the governed return limit (`maxEvidenceReturns`, OD-DIAG-003-01; with none configured the return is unroutable, as before). No stored check is cleared or changed: the safety check runs again at the next submit and appends a new one. A case with a recorded escalation (A-15) or a refused check (`deny`, absent) cannot go back.
- **A-27. A floor for a written result.** `ConcludeHeldCaseWithResult` requires at least one verified, processed, active media asset of the case and no upload in progress (an uploaded asset still `PENDING_UPLOAD`, `UPLOADED` or `PROCESSING`). Otherwise it is refused with `DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT` (the closed `details.reason` is `NO_USABLE_MEDIA` or `UPLOAD_IN_PROGRESS`) and writes nothing; the reviewer asks for more evidence or closes the case. A failed or rejected upload beside good evidence does not block the result, and the reviewer sees it in the hold reasons (`MEDIA_FAILED`) of the held list and the review queue. This is a floor, not the minimum-evidence rule of OD-DIAG-002-02.

# Amendment 2026-11-06: FIX-DIAG-007 (founder decisions, round 5 additions)

These amendments record three further founder decisions of 2026-11-06 and correct A-24 and A-26 where they say otherwise, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. They write no code list and no template (OD-W2-04, counsel).

- **A-28. A case may go back for more evidence twice.** OD-DIAG-003-01, the count only: the governed `maxEvidenceReturns` is 2, set as configuration on the API composition (not a code default) and used by Development and Staging as well as production. `maxWaitSeconds` (how long a case may wait) stays open. The limit is the one A-26 reads.
- **A-29. Recommendation codes are governed for invited users.** In a release (production) composition `ConcludeHeldCaseWithResult` refuses a recommendation code that is not on the governed list `approvedRecommendationCodes` (`DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`); an empty or absent list approves nothing. The internal alpha is unchanged: any code of the right shape (and no figure and no do-it-yourself word) is accepted. The list is supplied by a composition once counsel and the founder approve it; none is written here. `assertReleaseSettings` refuses a list that holds the placeholder code.
- **A-30. Approved templates only; free prose is off for invited users.** Replacing the yes/no gate of A-24: in a release composition `scope_content` is refused entirely (`DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`), and a release composition never accepts free prose. A counsel-approved template, picked by id and version, is a named hand-off: no template exists, so release refuses all scope content until one does (a later, additive shape change to the command). The internal alpha still accepts scope prose. The setting `approvedReviewerWording` of A-24 is removed.
- **A-31. The gates apply only to a production composition.** A-24, A-29 and A-30 key off the composition's `release` flag, which the API sets from `APP_ENV` (`production`). Development, Staging and tests are the internal alpha.
- **A-14 note (review).** The do-it-yourself refusal also reads the compact form of a code (`DIYRESOLVED`, `D_I_Y`, `SELF_REPAIR`, `SELF_FIX`) and, in the alpha, the words of scope prose (`do it yourself`); only the words of A-14 are read, no vocabulary is invented.


# Amendment 2026-11-05: FIX-HO-005

This amendment transcribes what FIX-HO-005 (guided video capture and upload) needs from the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It states a route and the shape of governed data. It chooses no limit, consent wording, people-in-frame wording or guidance text: those stay open (OD-W2-02, OD-W2-07).

- **A-23. The capture requirements are served by the domain.** A client that captures media validates against the limits the server enforces and shows consent and people-in-frame text that is the server's, not its own. `GetCaptureRequirements` is exposed as `GET /api/v1/diagnostics/{id}/capture-requirements` (permission `diagnostic.read` on the case's property; a deny or an unknown case is the same `DIAGNOSIS_CASE_NOT_FOUND`). It returns the media limits as the application holds them (allowed content types, the largest size, the most assets per case, the longest duration or `null`; the whole value is `null` while the limits are not set, OD-W2-02), a wording-set id and version and a release status, the purpose text of the `media_capture` and `audio_narration` consents, the people-in-frame statement with `confirmation_key`, the sentence for a homeowner who declines media capture, the sentence a homeowner explicitly confirms before a case with no verified asset is sent (`no_evidence_notice`), and an ordered list of guidance prompts (key and text). The wording is governed data supplied by the composition like the media limits; the set that exists today is a placeholder, and a production composition refuses it. Since the owner decision of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`) the set is a draft that reads as the finished product and ends each card with "(Placeholder)"; its release status is `NOT_FOR_RELEASE`. The query reads no personal data and the same set serves every case.
- **A-23, people-in-frame confirmation.** The confirmation is recorded with the case by the existing `RecordIntakeAnswer` under the key the response names (`confirmation_key`), as the answer `true`. No new command, table or migration. The server does not require it before `RequestMediaUpload`: the order (confirmation, then the first asset) is the client's, which is stated as a limit rather than hidden. Whether the server should refuse an upload request without it is open (counsel, OD-W2-07).
- **A-23, resuming an upload.** An upload request always creates a new asset (it cannot re-issue a link for an existing one). A client that must not reuse an expired link, or whose upload did not complete, calls `AbandonMediaUpload` (A-8) on the unverified asset and requests a new one; the abandoned asset is rejected and frees its slot, so no asset is duplicated in the evidence. A link that has not expired may be used again for the same asset (the store refuses to overwrite, so a second complete upload cannot replace an object).
- **A-23, withdrawing consent and the links already issued.** `ConfirmMediaUpload` does not read consent, so a link issued before a withdrawal can still be completed and confirmed. The client cancels its own uploads on a withdrawal (abort, abandon), which is a courtesy and not a guarantee. A server check at confirmation is handed to FIX-DIAG-008; this requirement leaves the command unchanged.
- **A-23, a case with no evidence.** No minimum of verified evidence is required to submit (OD-DIAG-002-02 stays open and is not decided here); the client asks for an explicit confirmation of `no_evidence_notice` before sending a case with no verified asset. Founder decision round 5 (recorded here, built elsewhere): a reviewer's written result needs at least one verified asset and no upload in progress.
- **Section 8, query added by A-23.** `GetCaptureRequirements`

# Amendment 2026-11-06: FIX-HO-006

This amendment transcribes what FIX-HO-006 (diagnostic processing status) needs from the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It states two reads and the shape of governed data. It chooses no wording, no turnaround, no waiting age and no reason vocabulary: those stay open (OD-W2-05, OD-W2-07, OD-DIAG-003-01 `maxWaitSeconds`). Numbered A-32 and A-33 because FIX-DIAG-007 holds A-19 to A-31.

- **A-32. The household's status is served by the domain.** `GetAnalysisStatus` (section 8, already named, not yet routed) is exposed as `GET /api/v1/diagnostics/{id}/analysis-status` (permission `diagnostic.read` on the case's property; a deny or an unknown case is the same `DIAGNOSIS_CASE_NOT_FOUND`). It keeps `status`, `version`, `latest_analysis_outcome` and `review_status` and adds `step`, one of `NOT_SENT`, `MORE_EVIDENCE`, `RECEIVED`, `PROCESSING`, `ANALYSING`, `WAITING_FOR_PERSON`, `WITH_A_PERSON`, `PREPARING_RESULT`, `READY`, `STOPPED`, `CANCELLED`, derived by one pure function that is total over the case statuses: `DRAFT` is `NOT_SENT`, or `MORE_EVIDENCE` when a completed review or an analysis ended `MORE_EVIDENCE_REQUIRED`; `SUBMITTED` is `RECEIVED`; `MEDIA_PROCESSING` is `PROCESSING`; `ANALYZING` is `ANALYSING`; `REVIEW_REQUIRED` is `WAITING_FOR_PERSON`; `REVIEWING` is `WITH_A_PERSON`; `PRELIMINARY_RESULT_READY` is `PREPARING_RESULT` (the result read does not answer in that status, so it is never `READY`); `CUSTOMER_DECISION` is `READY`; `CLOSED` is `READY` when a recommendation exists and `STOPPED` when none does (the safety close of A-12, by the rule `GetPreliminaryResult` already uses); `CANCELLED` is `CANCELLED`. A stop overrides every step except `CANCELLED` when the latest stored safety check is `deny`, an analysis ended `SAFETY_ESCALATION`, or a review ended `SAFETY_ESCALATION`. The read decides nothing about danger: it states what stored facts say.
- **A-32, wording.** The title and text of the current step, the sentence for a case that waited too long and the turnaround sentence are governed data supplied by the composition like the intake and capture wording (`statusWording`, with an id, a version and a release status). The set that exists today is a placeholder, claims only what the step name states and names no time; a production composition refuses it. Since the owner decision of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`) the set is a draft that reads as the finished product and ends each card with "(Placeholder)"; its release status is `NOT_FOR_RELEASE`. The turnaround sentence is `null` until the founder sets one (OD-W2-05) and is returned only while a person has or awaits the case. The safety sentences are the A-17 `outcome_notices`, verbatim but for the draft mark, which is left out where the step's own sentence beside it carries it: `safety_notice` is the notice for `deny` when the step is `STOPPED`, and the notice for `review` when the latest stored check is `review` and the step is in progress; it is `null` otherwise. An `allow` wording is never returned: no all-clear is shown while no policy is active and the safety answers are not policy input (founder round 4, decision 3).
- **A-32, stuck.** `stuck` is true only when the step is automatic (`RECEIVED`, `PROCESSING`, `ANALYSING`, `PREPARING_RESULT`) and the case has been in its status longer than the governed `maxWaitSeconds`; with the setting open (`null`, A-28) no case is ever stuck. A wait for a person is never stuck: a time there is the turnaround of OD-W2-05. `stuck_notice` carries the governed sentence only when `stuck` is true.
- **A-32, what is not returned.** No answer, transcript, media key, reviewer note, reviewer, policy name, reason code or time is returned. **No reason for a return to capture exists**: a review keeps its outcome and confidential notes, an analysis its outcome, and `MORE_EVIDENCE_REQUESTED` carries only `requested_by`. A closed reason vocabulary is the founder's and counsel's, so this read returns none; a later amendment adds one with the vocabulary. Recorded as a hand-off of FIX-HO-006.
- **A-32, time in state.** Each read records `diagnosis.case_state_age` (a histogram in milliseconds, labelled by `step` only), so support sees time in state from server metrics.
- **A-33. The open cases of a property are listed.** `ListDiagnosticCases` is exposed as `GET /api/v1/diagnostics?property_id=` (permission `diagnostic.read` on that property; a property the caller may not read is refused 403 by the authoriser). It returns the cases of the property that are neither `CLOSED` nor `CANCELLED`, newest first, at most 20 (an engineering page size, not a business value), each with the case id, the status, the version and the creation time. It returns no answer, media or wording; the status read owns the step. It exists so a household can resume a case; no read listed a household's cases before.
- **Section 8, query added by A-33.** `ListDiagnosticCases`

# Amendment 2026-11-06: FIX-OPSW-005

This amendment transcribes the one read-only addition the reviewer screens of FIX-OPSW-005 need from the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It chooses no hazard, threshold, vocabulary or wording.

- **A-40. The review queue says who started a review, whether an escalation is recorded and how often the case went back.** `ListHumanReviewQueue` (`GET /api/v1/manage/diagnostic-reviews`) adds three fields to each entry, derived from data the domain already stores (the review row, and the case's analyses and reviews, which cost two more reads per review: up to about 200 more reads for one read of the 100-review cap, a known cost to be watched, not measured): `reviewer_user_id` (the user the review names, null until it is started), `safety_escalation_recorded` (any analysis of the case recorded a safety escalation, the test of A-15) and `evidence_returns_used` (earlier `MORE_EVIDENCE_REQUIRED` analyses plus completed reviews with that outcome, the count A-26 and A-28 compare with the governed limit). Without them a screen cannot tell the named reviewer from another administrator, a safety-sticky case from an ordinary one, or a case with returns left from one without, and would offer actions the server refuses. The governed limit itself is not returned. No route, command, column, event or permission is added; the entry stays closed (`additionalProperties: false`).

# Amendment 2026-11-06: FIX-HO-007

This amendment transcribes what FIX-HO-007 (diagnostic result and safety guidance) needs from the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It states the shape of governed data and one refusal. It chooses no wording, no recommendation text, no confidence band, no hazard and no template: those stay open (OD-W2-04, OD-W2-07, counsel and the founder). Numbered A-45 and A-46 because FIX-OPSW-005 holds A-40 to A-44.

- **A-45. The result is served with its governed words.** `GetPreliminaryResult` (section 8, already routed as `GET /api/v1/diagnostics/{id}/result`; permission, 404 for a case the caller may not read and the 409 `DIAGNOSIS_RESULT_NOT_READY` until the result read answers are unchanged) adds, to the label, the `technician_confirmed: false` flag, the recommendations and the scope it already returned: a `text` on each recommendation (the governed text for the recommendation code, else the generic summary sentence; the raw code is not words for a household) and a `presentation` block: the wording set's id, version and release status, the preliminary label, the confidence sentence, the limitations sentence, the standing safety instruction, the next-step sentence, the booking sentence (booking is not available before Wave 4) and `reviewed_notice`, which is returned only when a recommendation has source `HUMAN_REVIEWED` and carries no reviewer detail. The wording is governed data supplied by the composition like the intake, capture and status wording (`resultWording`, with an id, a version and a release status). The set that exists today is a placeholder, claims nothing about what was assessed, names no figure (but the emergency number), time or hazard, and holds no recommendation texts; a production composition refuses it and refuses an absent set. Since the owner decision of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`) the set is a draft that reads as the finished product and ends each card with "(Placeholder)"; its release status is `NOT_FOR_RELEASE`. One sentence covers the confidence of every result: no threshold exists to word bands (OD-W2-04). The raw numeric `confidence` and the code stay in the response for contract continuity; a client does not render them. No price, range or estimate is returned (OD-W2-06); the response has no field for one.
- **A-46. A recorded stop is never a result; no scope prose in a release.** `GetPreliminaryResult` also answers `DIAGNOSIS_RESULT_NOT_READY` when a stop is recorded by the rule `GetAnalysisStatus` already uses (A-32: the latest stored check is `deny`, or an analysis or a review ended `SAFETY_ESCALATION`), whatever the case status or recommendations: safety overrides everything (invariant 3), and the two reads cannot disagree. In a release (production) composition the scope's `content` is returned as `null` whatever is stored: approved templates only for invited users (founder round 5 additions, A-30); the scope version is still returned. The stop itself, and the A-17 wording for it, remain the status read's (A-32): a household that is stopped reads the status, not a result. The text of the guidance a safety close names (A-12) is not served: the close names a reference (id and version), and counsel's text store and its read are not built (a hand-off of FIX-HO-007).

# Amendment 2026-11-09: FIX-DIAG-007 (Part 2, the real provider adapter)

This amendment transcribes what FIX-DIAG-007 Part 2 (ADR-0016: Anthropic, `claude-sonnet-5-5`) needs from the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It adds no command, query, event, port or table and chooses no hazard, threshold, vocabulary or wording.

- **A-47. A real provider is sent nothing without a fresh consent, and is off by default.** Before **every** send to a real AI provider (each attempt, not once per case) the orchestrator re-reads the case owner's effective media-capture consent, and the audio-narration consent when a transcript would be sent, through the existing media-consent port; anything but a grant (a withdrawal, a missing grant, a read that fails) stops the send. A withdrawal sends nothing and routes the case to a person (the nearest closed failure reason, `PROVIDER_ERROR`, is recorded and the telemetry names the truth); an unreadable consent is a retryable failure and sends nothing. The consent to AI training and evaluation use is not a send condition (FD-14 statement 7: vendors never train on Fixora media). The internal read `GetOrchestrationPlan` returns the case owner's user id for this purpose. At most one provider call per case is in flight (a per-case lease taken before the call; coordination, not correctness: the domain still records one analysis). The provider is chosen by configuration per environment, defaults to none, and is refused in production until the signed vendor terms (OD-W2-09) are recorded; only images are sent, by short-lived private read links, and a provider answer is the model's content only: the provider key, version ids, input references and property-context version are written by the adapter, never by the model.

# Amendment 2026-11-10: FIX-DIAG-008 (raw-media retention and deletion)

This amendment transcribes what FIX-DIAG-008 builds in the Diagnosis domain under ADR-0017 (founder, 2026-11-10), under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It chooses no length of time and no erasure semantics: the one-year raw-media window is FD-14 statement 5 (registry data), the veto window is the policy value `trust-risk.deletion-veto-window`, and OD-0011-2 (erasure timing and semantics, founder with counsel) stays open.

- **A-48. Deletion is two-phase.** Section 3 gains `DeletionIntent` (`diagnosis.deletion_intents`): a tombstone of one media asset (`MEDIA_ASSET`) or of one user's personal data (`PERSONAL_DATA`), its reason (`RETENTION_EXPIRY`, `ACCOUNT_DELETION`), a generation, a state (`REQUESTED`, `CLEARED`, `VETOED`, `DELETED`) and the instants of the request and of the end of its veto window. Phase 1 records the intent and appends `DIAGNOSIS_MEDIA_DELETION_REQUESTED` in one transaction and marks the asset `DELETION_PENDING`; nothing is deleted. Trust & Risk answers with `TRUST_RISK_DELETION_VETOED`, `TRUST_RISK_DELETION_CLEARED` or `TRUST_RISK_DELETION_REOPENED`; Diagnosis stores the answer on the intent. Phase 3 (`RunHardDeletePass`) deletes only an intent that is `CLEARED` and past its window on the clock, under its row lock so that a veto recorded before the delete is seen and one that arrives during it waits; the object is removed through the storage adapter first (an absent object is success) and the row is marked `DELETED` only after the adapter confirmed. The asset row is kept as a metadata tombstone and the person link (the intent's user, the asset's uploader) is erased. A failed or unconfirmed storage call leaves the intent and the row for the next pass.
- **A-48, what is selected.** Retention expiry selects `DIAGNOSTIC_RAW_MEDIA` assets (uploaded video and the extracted audio track, the default reading of OD-DIAG-001-02) of a case that is `CLOSED` or `CANCELLED` and whose `status_changed_at` is before the cutoff the retention job computes from the registry window. Photos, key frames and processed outputs (`DIAGNOSTIC_DERIVED`) are never selected: they are kept with the home record (founder 2026-11-04) and go on account deletion. `USER_DELETION_DUE` records an intent for every asset of the user's cases (photos and frames included) and one `PERSONAL_DATA` intent whose hard delete removes the user's intake answers and transcripts, empties reviewer notes of their cases and replaces the user link of their cases with an anonymous marker; the case shell, analyses, recommendations and confirmed findings stay with the home record (FD-14 statement 2). A re-opened intent (the hold was released) returns to `REQUESTED` at the next generation with a fresh requested-at and so a fresh veto window.
- **A-48, consent withdrawal.** `CONSENT_WITHDRAWN` for `media_capture`, `audio_narration` or `ai_training_evaluation` records a flag (`diagnosis.media_use_blocks`) that new use is blocked; stored data is kept and nothing is deleted (the OD-DIAG-004-01 default). No Wave 2 code reads the flag: uploads are already gated by the effective consent, and there is no training pipeline.
- **Section 9, Published events.** `DIAGNOSIS_MEDIA_DELETION_REQUESTED`: aggregate `DeletionIntent`; the intent, its generation, the user, the scope and reason and the requested-at; identifiers and closed values only.
- **Section 9, Published events.** `DIAGNOSIS_MEDIA_DELETED`: the intent, generation, scope, reason and deleted-at; no person, no key.
- **Section 10, Consumed events.** `USER_DELETION_DUE`: records the account-deletion intents (consumer `diagnosis.user-deletion-due`).
- **Section 10, Consumed events.** `CONSENT_WITHDRAWN`: records the block-new-use flag (consumer `diagnosis.consent-withdrawn`).
- **Section 10, Consumed events.** `TRUST_RISK_DELETION_CLEARED`: stores the clearance (consumer `diagnosis.deletion-cleared`).
- **Section 10, Consumed events.** `TRUST_RISK_DELETION_VETOED`: freezes the intent (consumer `diagnosis.deletion-vetoed`).
- **Section 10, Consumed events.** `TRUST_RISK_DELETION_REOPENED`: re-opens the intent at the next generation (consumer `diagnosis.deletion-reopened`).
- **A-48, the hold port.** Diagnosis no longer asks Trust & Risk whether a subject is held: the hold check is Trust & Risk's own consumer (ADR-0017). The `RetentionHoldPort` of FIX-DIAG-002 stays declared and unused.
- **A-48, not switched on.** The retention class `diagnosis-raw-media` is registered deferred (blocked by OD-0011-2 and by the owner activating a veto-window policy version), and the consumers, the sweep and the hard-delete pass are composable units that no deployable composes. See `docs/runbooks/diagnosis-media-deletion.md`.

# Amendment 2026-11-14: The privacy export section (FIX-ID-006 Part C)

**Recorded by the FIX-ID-006 plan (section 11, decisions C2 and C10) under founder round 15 (OD-W2-08); the text above is unchanged and reads together with it.**

- **Section 10, Consumed events.** `PRIVACY_EXPORT_REQUESTED`: consumed by `diagnosis-ai.privacy-export`, which builds the requester's cases and a list of their media assets (id, type, size, state; never an object key, a link or the bytes) from this domain's own tables and writes it as a private object `exports/privacy/<export-id>/diagnosis-ai.json` through the storage port. Customer & Identity assembles the bundle; this domain reads no other domain's table and writes no table. FIX-ID-006 Part C, founder round 15: consumes `PRIVACY_EXPORT_REQUESTED` (customer-identity) to write the requester's own export section as a private object via the storage port; the domain depends on the platform storage package (`@fixora/platform-storage`) for that port.

# Amendment 2026-11-15: FIX-TECH-006 (the technician diagnostic brief)

This amendment transcribes what FIX-TECH-006 Part A builds in the Diagnosis domain, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It adds no table, no event and no route of this domain. It chooses no wording, no consent and no value: the technician-voiced wording is counsel's (OD-W2-04, OD-W2-07) and the media consent is OD-W4-15.

- **A-49. `GetTechnicianDiagnosticBrief` is rewritten and applies the stop rule.** The query (named in section 8 and unrouted since FIX-DIAG-002) returns the result part of a technician's brief: `state`, a `safety.notice`, the recommendations as governed text (the `GetPreliminaryResult` wording of A-45, never a raw recommendation code), the audience-neutral part of the presentation (label, confidence, limitations, reviewed notice; not the homeowner-voiced next-step and booking sentences), the case's equipment id (for the API composition only) and nothing else: no case id, no property id, no scope prose. A case that is not `CUSTOMER_DECISION` or `CLOSED`, or has no recommendation, answers `DIAGNOSIS_RESULT_NOT_READY`. A recorded stop (A-46: a stored `deny` check, an escalated analysis or an escalated review) is **not** an error here: it answers `state: STOPPED` with the A-17 `deny` notice as the only content, so a technician about to travel is told. Who may call it is the route's: it checks no access (the assignment is Marketplace Fulfillment's). The stop rule is the shared A-46 rule: it reads the latest safety check, so a later `allow` check clears a stored `deny` (inherited from FIX-HO-007, not new here). A stop recorded while the case is not yet `CUSTOMER_DECISION` or `CLOSED`, or on a safety-closed case with no recommendation, answers `DIAGNOSIS_RESULT_NOT_READY` (the status and recommendation checks precede the stop check), not `STOPPED`: "the technician is told" holds for a stop after a result exists.
- **A-50. `GetTechnicianBriefMedia` (section 8).** The verified, accepted, active `original` and `audio` objects of a case as short-lived signed read links through the existing `ObjectStore` (lifetime 300 seconds, the store may shorten it), with the same asset filter as `GetDiagnosticEvidence`. The audit row (`technician-brief.media-read`, the technician as actor, resource `diagnostic_case`, `after` holding the asset count and the service request id, never a link) is written in the read's own transaction before any link is returned. Every call mints fresh links; none is stored. It is **off**: until the founder and counsel decide whether a technician may see the homeowner's media and under which consent (OD-W4-15) the composition leaves `technicianMediaReleased` unset, and the query answers `NOT_RELEASED` with no link, no store call and no audit row. A stopped or unreadable case is `NOT_RELEASED` even when it is on.
- **A-51. An AI result is published only under a governed code, in every environment.** `PublishPreliminaryResult` (the AI worker's publish path) refuses, with `DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED` and before any read or write, a recommendation code that is not on the governed list `approvedRecommendationCodes`; an absent or empty list approves nothing, so a composition that supplies no list publishes no AI result. Unlike A-29 (the reviewer's gate, which binds only where `release` is true because a named person writes that result) this check does not read `release`: a model's result reaches a household only under a code a person approved. The figure and do-it-yourself checks (A-14) run first and keep their own codes. The worker path also applies A-30: in a release composition any scope content is refused with `DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`, as for a reviewer. A replay of an already committed publish whose code has since left the list is refused (fails closed) rather than replayed. No result-to-code mapping exists (H-Result, open): the check does not create one. FIX-VS-002 Part 2.
- **Section 8, query added by A-50.** `GetTechnicianBriefMedia`

# Amendment 2026-11-24: FIX-DIAG-010 (the reviewer names the bookable trade)

Recorded under the delegated authority of the engineering lead for spec amendments (founder round 20: D-1 approved the row, D-2a named the pilot trades as data, D-2b lead-adopted that the reviewer names the trade); the text above is unchanged and reads together with it. It adds no command, query, event, route or permission; it adds one port, one column and two refusals. The plan is `docs/implementation/FIX-DIAG-010-plan.md`. It chooses no trade list (Marketplace Supply holds the trades as data) and no wording.

- **A-52. A reviewer's result may name one bookable trade.** `ConcludeHeldCaseWithResult` accepts an optional `trade_code`: the code of one trade Marketplace Supply holds, or `null`/absent, meaning the result names no trade and offers no booking (every earlier result is such a result). Diagnosis keeps no trade list: the command asks Supply through the `TradeCatalog` port (section 11, ADR-0011 S2; implemented by the API composition over Supply's facade read of its trade codes, `ListTrades`, on the decision pool). The port is read before any Diagnosis read or lock and its answer is applied after the conclude transition, so the named-reviewer, state, version and evidence-floor (A-27) refusals keep their codes and order; a code Supply does not hold is refused `DIAGNOSIS_TRADE_UNKNOWN` (422) and an absent, failing or malformed answer `DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE` (503, retryable), and either refusal rolls the whole conclusion back (nothing stored, no audit row, no event). The code is stored on the `Recommendation` (`trade_code`), written once with it: its source is the review the row names and its time the row's `recorded_at`. It never changes: no correction of a published result is defined, a second conclusion is refused by the state machine, and the table refuses an update of the code. Only a `HUMAN_REVIEWED` recommendation may carry a trade (the table refuses it on an `AI_INFERRED` row): an AI result never names a bookable trade, and `PublishPreliminaryResult` takes none (A-51 unchanged). `CompleteHumanReview` writes no result and takes no trade (its closed body refuses the field). The audit row of the conclusion records the code or `null`. `DIAGNOSTIC_RESULT_READY` is unchanged: no consumer reads a trade from it, and a booking reads the trade synchronously when it decides.
- **A-52, reads.** `GetPreliminaryResult` returns `trade_code`: the trade of the published result (its latest recommendation, when that is a person's), an opaque code or `null`; no trade name and no booking data (a booking offer is Marketplace Fulfillment's read). `GetAITrace` returns `results`: each recorded recommendation of the case with its id, code, source, review id, trade code and time (no scope, no notes), so the reviewer reads back what was stored. The booking route of Marketplace Fulfillment takes the trade from an internal booking read of this domain (`createDiagnosisBookingReader`, not a section 8 query and not routed; the API composes it on the decision pool): for a case **of the property the caller is authorised on** (anything else, decided before any result row is read, is no answer, the same as an unknown case), its status and, only in `CUSTOMER_DECISION` with a served result (the same stop rule and trade rule as `GetPreliminaryResult`), the trade; never from the client. A result with no trade is not bookable.
- **Section 11, synchronous dependency added by A-52.** Marketplace Supply for the trade codes a reviewer may name (`TradeCatalog` port over `ListTrades`; a failure fails closed).
- **Open, not decided here.** Correcting a mistyped trade on a published result (none is possible; plan OD-DIAG-010-01); a trade for a result the AI worker publishes after `CompleteHumanReview` (H-Result); a retired trade (Supply has no retire yet: the facade read must list active codes only once it does).

# Amendment 2026-11-25: FIX-ENG-004 (the case-owner reader for Engagement)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-004 was reviewed (`docs/implementation/FIX-ENG-004-plan.md` D-7; review m-3). The text above is unchanged and reads together with it. It adds no command, section 8 query, event, route or permission.

- **A system reader of the case owner.** `createDiagnosisCaseOwnerReader` (the application entry, not a section 8 query and not routed) answers, for one diagnostic case, the id of the user who opened it, and nothing else: no status, result, media, household or property. It is composed by `fixora-worker` on the **decision pool** (ADR-0011 P1) for Engagement's `DiagnosticCaseOwner` port, declared against `GetDiagnosticCase`, so the `DIAGNOSTIC_RESULT_READY` notice goes to the case's own person. One read in one transaction, no cross-domain call (P2); an unknown case and a malformed id answer alike (no answer). The caller is a registered system consumer, never a user: the reader authorises nobody and exposes nothing to a route.

# Amendment 2026-12-01: FIX-DIAG-011 (version registration and the AI rollout record)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), on the founder's decisions of round 27 (OD-W9-17, OD-W9-06 A). The text above is unchanged and reads together with it. The plan is `docs/implementation/FIX-DIAG-011-plan.md`. It closes Wave 2 amendment A-2.

- **A-53. Version registration.** `RegisterModelVersion`, `RegisterPromptVersion` and `RegisterRuleVersion` record a version idempotently on the unique keys of the foundation migration (an identical repeat returns the stored record, writes nothing and no audit row; the same prompt or rule key and number with another checksum is `DIAGNOSIS_VERSION_RECORD_CONFLICT`). Each is audited with the actor's reason (`ai-version.{model,prompt,rule}.register`). A prompt or rule version carries its content checksum, never its content. A model version of another provider than the one the active set of this environment runs is refused `DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT`: a provider change is a founder decision with its own ADR (ADR-0016), never a rollout. The domain names no vendor (Constitution section 11 rule 6).
- **A-53, entity `AiRollout`.** The versions (model, prompt, rule) one environment (`development`, `staging`, `production`) runs as: `PROPOSED`, then `ACTIVE` or `DECLINED`; an `ACTIVE` row becomes `SUPERSEDED` when another is activated. One active and one open proposal per environment; no market or percentage staging (OD-W9-17). Each row names the active row it was proposed against, an opaque evidence reference (the evaluation evidence the approver reviewed, as a document or ticket id only; recorded, not resolved: OD-W9-14, OD-DIAG-011-02), who proposed and who decided. A rollback is a new `ROLLBACK` row that restores the versions of an earlier superseded row and is governed as any change; no row is ever edited back or deleted. Ids, codes, the reference and instants only (`INTERNAL`).
- **A-53, commands.** `ProposeAiRollout` (a rollout, or a rollback to a superseded row) against the active row the proposer read (`expected_active_rollout_id`, `null` when none; another is `DIAGNOSIS_AI_ROLLOUT_STALE`). `ApproveAiRollout` by a second staff member, never the proposer (`DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED`), who still holds `ai-rollout.decide` (re-read and share-locked in the approval's transaction, `DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE`), for a proposer who still holds `ai-rollout.propose` on an active account (`DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE`; the proposal stays proposed, for a decline); the check is Customer & Identity's, bound by the composition root through a port, at the version read, supersedes the active row and activates the proposal. `DeclineAiRollout` closes a proposal without activating it (the proposer may withdraw). Proposal and approval both refuse, in this order: a provider change; no change (`DIAGNOSIS_AI_ROLLOUT_NO_CHANGE`); a model version switch (`DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED`), because OD-W9-17 needs the owner's recorded approval of each model switch and no mechanism records it yet (OD-DIAG-011-01; the first rollout of an environment sets a model and is a switch too). What passes is a prompt or rule change. The table repeats every rule (a row is born proposed, the approver is not the proposer, the base must still be active, a model switch is refused, nothing is deleted). Each command writes one audit row with the reason.
- **A-53, queries.** `ListAiVersions` (the newest registered versions of each kind, no content), `ListAiRollouts` (the active row of this environment and its history, newest first) and `GetActiveAiRollout` (the active row with the three records it names, or none; the registered AI worker actor only).
- **A-53, the AI worker.** The worker reads the active rollout before each analysis call, never cached, and sends nothing when none is active, it cannot be read, or it names another provider, model or prompt than the adapter runs (the prompt checksum is the SHA-256 of the prompt sent): the case records a provider failure and goes to a person. `DIAGNOSIS_AI_PROVIDER=none` stays the switch-off. Rule versions are recorded, not compared: the deterministic safety rules run in Trust & Risk before analysis.
- **A-53, permissions and routes.** `ai-version.register`, `ai-rollout.read`, `ai-rollout.propose` and `ai-rollout.decide`, held by `platform_admin` only (the operations agent holds none, OD-W9-06 A). Routes under `/api/v1/manage/ai-versions` and `/api/v1/manage/ai-rollouts`; registering, proposing and approving are staff power actions (a sign-in within 15 minutes).
- **Section 7, command added by A-53.** `RegisterModelVersion`
- **Section 7, command added by A-53.** `RegisterPromptVersion`
- **Section 7, command added by A-53.** `RegisterRuleVersion`
- **Section 7, command added by A-53.** `ProposeAiRollout`
- **Section 7, command added by A-53.** `ApproveAiRollout`
- **Section 7, command added by A-53.** `DeclineAiRollout`
- **Section 8, query added by A-53.** `ListAiVersions`
- **Section 8, query added by A-53.** `ListAiRollouts`
- **Section 8, query added by A-53.** `GetActiveAiRollout`
- **Unchanged.** No rollout, command or field removes human review or the deterministic safety rules (Constitution section 11). No event is added.

# Amendment 2026-12-02: FIX-DIAG-012 (the AI provider cost record)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), on the decision on gap G-MGMT-007-1 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`). The text above is unchanged and reads together with it. The plan is `docs/implementation/FIX-DIAG-012-plan.md`.

- **A-54. The AI provider cost record.** `diagnosis.ai_provider_calls` holds one append-only row per provider answer that reported usage, usable or not: the reported input and output units, the cost in whole micro-US-dollars from the committed price list (ADR-0018 M-18; null when the list has no price), the instant, and the model, prompt and rule versions the send ran as (all three or none). It holds no case, no person and no content. It is not a section 3 entity.
- **A-54, command.** `RecordAiProviderCall`: the registered AI worker actor only; idempotent on the worker's id of the call; no audit row and no event. The worker calls it once per billed answer before the answer is judged, in its own transaction; a write that fails or stalls is counted (`diagnosis.ai_cost_record_failures`) and logged, and never fails the analysis.
- **A-54, query.** `GetAiCost`: for one calendar month in UTC, the number of recorded calls, the number with no price, the units, the summed cost and the monthly ceiling of OD-W2-12 ($50, as 50,000,000 micro-US-dollars). Sums only, and no verdict: the ceiling is monitored, never a hard stop (FIX-DIAG-007 P2-9), and nothing refuses or delays a call for cost.
- **A-54, permission and route.** `ai-rollout.read` (`platform_admin` only); `GET /api/v1/manage/ai-cost`, a plain staff read with no audit row.
- **Section 7, command added by A-54.** `RecordAiProviderCall`
- **Section 8, query added by A-54.** `GetAiCost`

# Amendment 2026-12-24: FIX-DIAG-013 (reading an equipment label)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), on OD-W12-02 and OD-W12-03 (`docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`). The text above is unchanged and reads together with it. The plan is `docs/implementation/FIX-DIAG-013-plan.md`.

- **A-55, query.** `ExtractEquipmentIdentity`: one still photo of an equipment label in, a proposal out: make, model and serial number, each a value with `CLEAR` or `UNSURE`, or null when the label does not show it; or "could not read". It is given no case, store, repository or event sink: it writes no home fact, part or diagnosis record, and only the person who saves a form writes a value, through the owning domain's existing command. The photo is never stored. Its position, device and other metadata are removed before any reader sees it.
- **A-55, purposes.** A closed list, each with its own relation and consent, checked before the photo is received and again before it is used, and refused when a check cannot be answered: `HOMEOWNER_EQUIPMENT` (the caller may upload media for the property; the caller's own media capture consent) and `WORK_ORDER_EQUIPMENT` (the caller is the technician the work order is assigned to now, by Service Execution's own rule; the media capture consent of the homeowner who made the request). Until counsel answers OD-W12-04 the second reads synthetic test data only and is refused `DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED` everywhere else; the switch cannot be composed outside `development`.
- **A-55, no replay.** Two answers to one key would need the values kept, so none is: the idempotency key only refuses a second read while the first is running, and a repeat is a new read, bounded by the rate limit `equipment-label-read` (both purposes together, per caller). A reader cannot be composed without that limit; its number is not decided.
- **A-55, record of a read.** Whenever a photo went to the reader, one audit row `equipment-label.read` on the property or the work order: who, the purpose, the outcome. It is committed before a value is returned, and without it none is. Counts and durations by purpose and outcome are measured (`diagnosis.label_reads`, `diagnosis.label_read_duration`). No photo and no value read is in a log, metric, audit row, event or error. A process that stops during a read leaves no audit row.
- **A-55, the reader.** A vendor port of this domain. None is composed: every read answers `DIAGNOSIS_LABEL_READING_NOT_AVAILABLE` (503, not retryable) without receiving the photo, and the forms are typed. A failed, late or malformed answer is `DIAGNOSIS_LABEL_READ_FAILED` (502), never an empty success, and is not marked retryable.
- **A-55, no repeat of a paid read (corrected 2026-12-24, review of #725).** The shared client's `runCommand` repeats a timeout, a lost connection, a 429 and a 503 up to three times, and an `exclusive` key remembers nothing, so a repeat is a second paid read. (1) From the moment the reader is called, every failure of the request, a passed deadline and an unwritten audit row included, is answered `DIAGNOSIS_LABEL_READ_FAILED` (502), which the client does not repeat. (2) An API whose request deadline does not outlast the reader's time limit does not start. (3) The server cannot answer a connection that dropped, so **every app sends this operation with `attempts: 1`**: a hard condition of FIX-HO-023, FIX-TECH-023 and of composing a reader. When the deadline passes, the audit row is written after the answer, or not at all if the process stops.
- **A-55, permissions and routes.** No new permission. `POST /api/v1/properties/{propertyId}/equipment-label-reads` (`diagnostic.media.upload` on the property) and `POST /api/v1/technician/work-orders/{workOrderId}/equipment-label-reads` (Service Execution's `technician.work-order.record` in the technician's company).
- **Section 8, query added by A-55.** `ExtractEquipmentIdentity`
- **Unchanged.** No event, table or state is added. No result, human review or safety rule changes.

# Amendment 2026-12-25: FIX-DIAG-013 step 3 (what a label read costs, and the version set it runs as)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), with ADR-0016 as amended on 2026-12-25. The text above is unchanged and reads together with it; where it says that nothing but an audit row is written, that no table is added, or that an environment has one active rollout, this note replaces it. The plan is `docs/implementation/FIX-DIAG-013-plan.md`.

- **A-56, the purpose of a rollout.** `AiRollout` gains `purpose`: `DIAGNOSIS` (every row and caller before this note) or `LABEL_READING`. One active and one open proposal per environment and purpose. Every rule of A-53 applies within one purpose: the base, the rollback target, the second person, the provider change and the model switch. So the first label rollout needs the owner's recorded approval, which nothing can record yet (OD-DIAG-011-01), and none can be activated. `ProposeAiRollout` and `ListAiRollouts` take the purpose, `diagnosis` when absent; `GetActiveAiRollout` stays the diagnosis worker's read.
- **A-56, before the photo is sent.** `ExtractEquipmentIdentity` answers `DIAGNOSIS_LABEL_READING_NOT_AVAILABLE` unless the active rollout of `LABEL_READING` names the provider, the model and the prompt (by checksum) that the composed reader runs, and the month's limit for label reading has room for one more call. Both are asked before the photo is received and again when the call is recorded.
- **A-56, the record of a call.** `diagnosis.label_read_calls` gets one append-only row, committed before the photo is sent: an id, the three version ids, the most the call can cost in whole micro-US-dollars and the instant. When the provider says what the call used, `diagnosis.ai_provider_calls` gets a row with the same id, purpose `LABEL_READING`, the units and the cost, in the audit row's transaction. A call with no such row (a time-out, a cut-off answer, a stopped process) counts at the most it can cost. Neither row names a photo, a value, a person, a property or a work order. If the first row cannot be written, no photo is sent.
- **A-56, `GetAiCost`.** Its sums hold both purposes. It gains `unanswered_calls` (label reads without a recorded answer) and `label_reading_cost_micro_usd` (the part of the cost that is label reading). The monthly ceiling of OD-W2-12 stays monitored and never a hard stop. The month's limit for label reading is one, and its value is the owner's (OD-W12-08): no reader can be composed without it. A label read counts in the month its row was written before the photo was sent, also when its answer comes after the month has ended.
- **A-56, reads at once.** One process runs a composed number of label reads at once, both purposes together, because each holds its photo in memory. The next is refused `DIAGNOSIS_LABEL_CHECK_UNAVAILABLE` (503) before its photo is received. A read leaves when its work has settled, not when the deadline answered the person.
- **A-56, one attempt.** The contract marks both operations `x-fixora-single-attempt: true`, and the shared client sends such an operation once, whatever the app asks. This replaces point (3) of A-55's note on repeats: the apps need no rule of their own.
- **A-56, the reader.** `fixora-api` composes the reader of ADR-0016 only while its configuration names a provider (`LABEL_READING_PROVIDER`, `none` in every environment) and holds the key, the month's limit, the rate limit and Redis; it does not start with half of them, and refuses a provider in `production` until the signed terms are recorded (OD-W2-09). An answer that is cut off or refused, or that holds anything outside the three fields, is a failed read; it is not repeated and its cost counts.
- **Unchanged.** No environment names a provider, no key exists and nothing is spent. No event is added. The photo and the values read are still written nowhere.

# Amendment 2026-12-28: a reviewer is independent of the case

**Recorded as the recommended option taken under the part-owner's standing instruction. The text above is unchanged and reads together with it; no route, contract field, event, error code or migration is added. OD-SVC-005-01 and OD-OPSW-005-03 (b) stay open.** Plan: `docs/implementation/reviewer-independence-plan.md`.

- **A-57, the rule (section 6).** Whoever starts or decides a review is independent of the case, in the sense OD-SVC-003-04 gave these words for Service Execution: not the person who asked for it, and not a person who may access its home as an owner or member of the household. It holds for `StartHumanReview`, `CompleteHumanReview`, `RequestMoreEvidence`, `CloseWithSafetyGuidance` and `ConcludeHeldCaseWithResult`, is checked each time, and a refusal (`AUTH_FORBIDDEN`) writes nothing.
- **A-57, the take-over (sections 5 and 7).** `StartHumanReview` on a review that is `IN_PROGRESS` puts the acting reviewer in the place of the named one, only when the named one is not independent and the acting one is. Permission, expected version and claim are those of the start. The case stays `REVIEWING` with a new version; the evidence, the notes and the audit row of the first start stay. When the named reviewer is independent it is refused as before (`DIAGNOSIS_INVALID_STATE_TRANSITION`).
- **A-57, audit (section 15).** `diagnostic-review.take-over`: the acting person, the reason `REVIEWER_NOT_INDEPENDENT`, and the named reviewer before and after. No event is published.
- **A-57, dependency (section 11) and failure (section 17).** Customer & Identity's `GetPropertyAccess`, through the port `PropertyAccess`. When it cannot be read, nobody starts, decides or takes over (`AUTH_AUTHORIZER_UNAVAILABLE`, retryable), with the one exemption below: nothing is written, and the case waits as it was.
- **A-57, the safety close during an outage.** `CloseWithSafetyGuidance` by the named reviewer goes on when independence cannot be read, and its audit row says so (the reason `INDEPENDENCE_NOT_CHECKED`). A danger to people does not wait for this check, and the close only makes a case more careful: the household gets no result and no booking and reads the fixed stop notice; the guidance reference is not shown to them. It is final. A person known not to be independent is refused as before, the person who asked for the case always, because Diagnosis holds that fact itself.

# Amendment 2026-12-28: the answers to the safety questions reach a person

**The cautious reading of gap G-HO-004-1. The text above is unchanged and reads together with it. Which answers stop a case, and the wording, stay the owner's and counsel's (OD-W2-04), and gate RG-36 stays open.** Plan: `docs/implementation/G-HO-004-1-plan.md`.

- **A-58, the rule (sections 6 and 7).** A yes to a safety question, or to a key the question set in force does not know, and a safety question with no answer or one that is not yes or no, need a person. A statement to confirm, a question about the problem and the confirmation about people in the picture do not. The answers win over the safety policy and over a model: an `allow` is read as `review`, at the check before the camera, at the submit and whenever a stored check is read. A `deny` is unchanged. No analysis starts, and no result that a person did not decide is published.
- **A-58, a changed answer.** When an answer of a case that was already sent changes, or is given for the first time, what it was stays with it (`yes`, `no`, `unanswered` or `unreadable`, never a text) and counts beside the current one. Whether a changed answer may ever release a case is open (OD-W2-04).
- **A-58, the question set (A-17).** Each yes or no question says what it is (`meaning`: `YES_IS_DANGER`, `STATEMENT` or `NOT_SAFETY`), in agreement with its key, section and answer type; a set that does not agree is refused. A question that does not say it is read as a danger question, and a release composition refuses the set. A question whose no is the danger is not allowed: it is worded the other way round. The field is not sent to a client.
- **A-58, state machine (section 5).** `PRELIMINARY_RESULT_READY` to `REVIEW_REQUIRED` by `RouteHeldCaseToReview`, for a case from before this amendment. No event is added.
- **A-58, reads (section 9).** `GetSafetyAnswers` (`GET /api/v1/manage/diagnostics/{id}/safety-answers`, permission `diagnostic.evidence.read`, a case under review) returns the safety questions, the answers and the set and version each was answered under. `ListHumanReviewQueue` and `ListHeldCases` put the cases that need a person first, a yes before the rest, and say which it is; the queue counts the cases with a yes that no reviewer has taken, and how many of them cannot be routed yet. `GetSafetyAnswers` also says what an answer was before it changed.
- **A-58, audit and privacy (sections 14 and 15).** `diagnostic-safety-answers.read` holds the acting person, the case and the number of questions. No answer and no question is in a log, an event, an audit row, a list or a notice.
- **A-58, failure (section 17).** When the safety policy cannot be read, a case with a yes is taken in as `review`; any other submit is refused as before.
- **A-58, storage.** Migration 0163 keeps the question set and version, and the earlier words, with each answer; an answer from before it has none of them, and is read by the same rule.

# Amendment 2026-12-28: FIX-DIAG-013 step 5 (the limits of one day for label reading)

Recorded under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged and reads together with it. The plan is `docs/implementation/FIX-DIAG-013-plan.md`, D-41 to D-49.

- **A-59, four limits of a day.** Besides the month's limit (A-56) and the request limit (A-55), a label read needs room in four limits: reads of one person, reads of one home, reads of the whole environment, and the money of the whole environment. No reader can be composed without them. Nobody has decided a number: outside `production` a missing one is a low placeholder and the start line of the log says so; in `production` a missing one stops the start.
- **A-59, the environment's reads and money.** They are counted from `diagnosis.label_read_calls` and `diagnosis.ai_provider_calls`, for the UTC calendar day in which the call began, in the same locked transaction that records the call before the photo is sent. So two reads at the same moment cannot both take the last one. No table, column or migration is added.
- **A-59, a person's and a home's reads.** They are counted by the shared rate limiter in Redis, one atomic count each for 24 hours, under a digest and never a name or an address. They are not the authority for money. A read counts after the relation, the consent and the photo were checked and just before the call is recorded; a technician's read counts for the technician and for the home of the work order. A home that cannot be read refuses.
- **A-59, no count, no read.** When Redis cannot be reached, no photo is sent: `RATE_LIMIT_UNAVAILABLE` at the door, before the photo is received, or `DIAGNOSIS_LABEL_CHECK_UNAVAILABLE` after it.
- **A-59, the refusal.** `DIAGNOSIS_LABEL_DAY_LIMIT_REACHED` (429, not retryable), with words that say to type the details. The answer does not say whose limit it was; the metric `diagnosis.label_reads` does. Nothing was sent, so no audit row and no cost is written.
- **Unchanged.** One attempt, the time limit, the month's limit, the audit row of a read that was sent, and the switch: `LABEL_READING_PROVIDER` is `none` in every environment. No event, table or state is added.
