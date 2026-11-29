# @fixora/domain-diagnosis-ai

Diagnosis & AI domain module. Owning PostgreSQL schema: `diagnosis`. Specification:
[docs/04-domains/03-diagnosis-ai.md](../../docs/04-domains/03-diagnosis-ai.md).

> Own diagnostic cases, guided intake, media metadata, AI analyses, hypotheses, safety findings, human review, recommendations and preliminary estimates while preserving separation from technician-confirmed truth.

## Status

FIX-DIAG-001 (Wave 2, sequence 01) adds the schema, aggregate and repository foundation. Commands,
queries, state transitions, events and jobs are not here: they arrive with FIX-DIAG-002 to
FIX-DIAG-005. `manifest.yaml` is unchanged (it already lists the fifteen entities). The record is
[docs/implementation/FIX-DIAG-001-plan.md](../../docs/implementation/FIX-DIAG-001-plan.md).

## What the package holds

| Layer                         | Content                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/value-objects`        | The closed vocabularies (`vocabulary.ts`), input checks, the media object key, the log context                                                                                              |
| `domain/aggregates`           | The aggregate types and repository interfaces (`model.ts`), the public DTOs (`dto.ts`)                                                                                                      |
| `domain/errors`               | `DIAGNOSIS_CASE_NOT_FOUND`, `DIAGNOSIS_REVIEW_NOT_FOUND`, `DIAGNOSIS_ESTIMATE_NOT_FOUND`, `DIAGNOSIS_VERSION_RECORD_CONFLICT`, `DIAGNOSIS_WRITE_REJECTED`                                   |
| `infrastructure/repositories` | Five repositories over the `diagnosis` tables of migration `0021`: `DiagnosticCaseRepository`, `AnalysisRepository`, `HumanReviewRepository`, `ResultRepository`, `VersionRecordRepository` |
| `contracts/public.ts`         | Type-only identifiers and DTOs plus the closed vocabulary constants; no repository or persistence type                                                                                      |

The migration is `platform/database/migrations/0021_diagnosis-foundation.sql` (owner `diagnosis-ai`).
It creates one table for each of the fifteen entities of specification section 3 and `case_operations`,
the retry key of decision D-14.

## Repository rules

- Every method takes the caller's `Transaction` and opens none; a call outside one is a `TypeError`.
  The repositories write no audit row and no event (commands do, FIX-DIAG-002 and FIX-DIAG-004), and
  they log nothing: the `database.transaction` line is their record. `diagnosisLogContext` gives the
  commands the `domain`, `aggregate_type` and `aggregate_id` fields.
- `DiagnosticCase` and `HumanReview` are saved by compare-and-set on `version`: a stale save writes
  nothing and fails with `VERSION_CONFLICT` (409, `details.current_version`).
- Model, prompt and rule versions, estimate versions, preliminary scopes, analyses, hypotheses and
  safety findings have no update method, and the database refuses UPDATE, DELETE and TRUNCATE of
  each (they hold opaque codes and references; the personal data is in intake answers, transcripts,
  reviewer notes and media metadata, which stay deletable).
- A transcript has a `revision` per media asset: the AI original is 1, a human correction a later
  one. Saving a stored transcript id again with different content is `DIAGNOSIS_TRANSCRIPT_CONFLICT`
  (409); a taken revision, scope or estimate version, a second estimate or a second open review is
  `DIAGNOSIS_WRITE_CONFLICT` (409).
- An `AIAnalysis` needs its provider key, model, prompt and rule version, at least one input
  reference and the property-context version, in the repository and again in the table.
- `human_reviews` and `ai_analyses` are separate tables with no shared evidence column. No table has
  a technician finding, a final outcome or a price column.
- `user_id`, `household_id`, `property_id`, `equipment_id` and `reviewer_user_id` are bare ids of
  other domains; no foreign key crosses a schema.

## Classification (Data Architecture section 9)

CONFIDENTIAL: intake answers, transcripts, media metadata, safety findings, reviewer notes. RESTRICTED:
the media objects themselves, which live in private R2 and are never stored here (`media_assets` holds
the section 17 metadata only). No DTO carries a bucket, an object key, a checksum, a transcript, an
answer or reviewer notes.

## State machine (FIX-DIAG-003)

`domain/state-machines` holds the transition table (`transitions.ts`) and the pure operations that
are the only code allowed to choose a case status: the case operations, `startHumanReview` and
`completeHumanReview`, `classifyProviderOutput`, `guardEstimateVersionInput`, the governed settings
(`maxEvidenceReturns`, `maxWaitSeconds`, both `null` and not for release until OD-DIAG-003-01) and the
`diagnosis.case_transition` counter. `application/commands/transition-service.ts` runs one operation in the
caller's transaction with an operation id and a compare-and-set save. The operations are service-only (the service loads the history their guards read). A completed review cannot be
saved over; the reviewer queue leaves out cancelled cases. `SERVICE_REQUESTED`, `DIY_RESOLVED` and `ESCALATED` are not reachable. No migration. The
record is [docs/implementation/FIX-DIAG-003-plan.md](../../docs/implementation/FIX-DIAG-003-plan.md).

## Safety close and held cases (FIX-DIAG-005)

The founder decisions of 2026-11-05 (OD-W2-04), recorded in specification amendments A-12 to A-15,
are built as two commands, two table rows and one event; the record is
[docs/implementation/FIX-DIAG-005-plan.md](../../docs/implementation/FIX-DIAG-005-plan.md).

- **`RouteHeldCaseToReview`** (AI worker or a reviewer; `MEDIA_PROCESSING` to `REVIEW_REQUIRED`): a
  case whose latest stored safety check is not `allow` (or is absent), or whose uploaded media
  failed, reaches a reviewer with a `REQUESTED` review. It stores and changes no check: the refusal
  stands, `StartAnalysis` keeps refusing the case and the case never reaches analysis.
- **`CloseWithSafetyGuidance`** (the named reviewer, a user; `REVIEWING` to `CLOSED`): the only way a
  safety-sticky case (a recorded escalation, or a refused check) ends. The acting user must be the
  reviewer the review names; the guidance is a reference (id and version) in the governed list
  `approvedSafetyGuidance`, which a release composition must fill with counsel-approved references (production passes none today and refuses to start); the
  placeholder reference is not for release. The close is audited, publishes
  `DIAGNOSTIC_CASE_SAFETY_CLOSED` and is never a result: no recommendation, scope or
  `DIAGNOSTIC_RESULT_READY`, and the result and technician-brief reads refuse a case with no
  recommendation.
- **A reviewer cannot clear a refusal**: completing the review of a refused case with a result or
  with more evidence is `DIAGNOSIS_CASE_HELD`; an escalated case is `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`,
  and a cancel of a safety-sticky case is refused too.
- **No do-it-yourself outcome**: `DIY_RESOLVED` is not a status, outcome or table row (A-14).
- Migration `0028` adds `safety_guidance_id` and `safety_guidance_version` to `human_reviews`.
- Open: the hazards and review thresholds (OD-W2-04), the guidance wording (counsel), a reason code
  for a media-failed review request. The automatic caller of the routing is the orchestrator of
  `FIX-DIAG-007` (below).

## Orchestrator support, held cases and the reviewer's result (FIX-DIAG-007, Part 1)

Amendments A-19 to A-22 of the specification. Part 2 (the real AI provider adapter) is not built.

- **`GetOrchestrationPlan`** (internal read, AI worker only, not routed): one snapshot of a case for
  the orchestrator in `apps/ai-worker` - status, version, `safety_hold`, `media_failed`, the number of
  uploaded assets still unfinished, and the evidence an analysis may use (`PROCESSED`, active,
  verified objects only). The keys and texts in it are private and never logged.
- **One definition of held.** `safetyHoldOf(check)`: `NONE` (the check allowed), `NO_ACTIVE_POLICY`
  (a stored check that names no policy and did not allow: held for a person) or `REFUSED` (a `deny`,
  a check that names a policy and did not allow, an absent check). `mediaFailed` counts a failed or
  rejected-with-code upload only if no later upload of the same kind (object class and media
  family) is `PROCESSED` and verified later (A-21).
- **`ConcludeHeldCaseWithResult`** (`POST /api/v1/manage/diagnostic-reviews/{reviewId}/conclude-with-result`):
  the named reviewer of a `NO_ACTIVE_POLICY` case writes a recommendation code (checked for shape and
  for figures; no vocabulary is defined) and an optional figure-free scope; the review completes
  `RESULT_READY`, the case goes `REVIEWING -> PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION`, source
  `HUMAN_REVIEWED`. One audit row (identifiers only). It stores and changes no check and does not
  send the case to AI analysis. A `REFUSED` case is `DIAGNOSIS_CASE_HELD`, an `allow` case is
  `DIAGNOSIS_NOT_HELD_FOR_PERSON`, an escalated case is `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`.
  `CompleteHumanReview` is unchanged and still cannot give a refused or no-policy case a result.
- **Round 5 (A-24 to A-27).** A policy's `review` is held for a person like no policy (`safetyHoldOf`
  returns `HELD_FOR_PERSON`; only a `deny` and an absent check are `REFUSED`); a held case may go back
  for more evidence under the return limit, and no check is cleared; the reviewer's scope prose is
  refused in a release composition unless `approvedReviewerWording` is governed (`runtime.scopeProseApproved`);
  a written result needs one verified, processed upload and none arriving
  (`DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT`). The held list and the review queue show the hold reasons
  and the evidence counts.
- **`ListHeldCases`** (`GET /api/v1/manage/diagnostics/held`, `diagnostic.review.read`): the held
  cases in `MEDIA_PROCESSING`, oldest first, with the case version to route at and closed reasons.
- No migration, no system actor, no event contract was added. `stepOperationId(base, step)` derives
  the operation ids of the orchestrator and of the second transition of the conclusion.

## Authorization, audit and failure tests (FIX-DIAG-005)

`apps/api/src/diagnosis-matrix.integration.test.ts` is the authorization matrix: the 19 Diagnosis
routes against six actors on the real `Authorizer`. A new Diagnosis route must be added to its table
(a test holds the table equal to the running routes). Each sensitive action writes one audit row
with identifiers only; the failure suites are `failures.integration.test.ts` here and
`diagnosis-safety.integration.test.ts` in the API. The reviewer fallback is
[docs/runbooks/diagnosis-review.md](../../docs/runbooks/diagnosis-review.md).

## Open decisions this package leaves open

OD-W2-01 (AI vendor: `provider_key` is an opaque token), OD-W2-02 (media limits: none checked),
OD-W2-03 (trades), OD-W2-04 (hazards and recommendations are opaque codes; no threshold),
OD-DIAG-001-01 (whether a transcript can ever be an anonymised property fact; account deletion
deletes the transcript, and no deletion path is written here), OD-DIAG-001-02 (photos and the
extracted audio track in `DIAGNOSTIC_RAW_MEDIA`, which means original video and audio until confirmed). Proposed amendments A-1 to A-3 are in the plan. FIX-DIAG-003 adds OD-DIAG-003-01 and keeps OD-W2-04 open (who may clear a safety escalation; routing of safety and unsupported review outcomes).

## Application layer (FIX-DIAG-002)

`@fixora/domain-diagnosis-ai/application` is the composition-root entry (imported by `apps/*` only):
`createDiagnosisApplication(options)` returns the sixteen commands (the fourteen of the
specification plus the internal `StartMediaProcessing` and `StartHumanReview`), the seven queries,
and the permission declarations. Commands run in the caller's request transaction, write their audit
row there and never authorise (the route's `access` declaration does). A caller that catches a
refusal must roll back (FIX-DIAG-003 D-18).

- **Ports** (manifest `ports`): `MediaConsent` over `GetEffectiveConsent`, `SafetyPolicy` over
  `EvaluatePolicy`, `RetentionHold` over `GetRetentionHolds` (declared, not consulted in Wave 2). The
  composition root implements each over the other domain's facade on the decision pool.
- **Safety check** at submit: the declared policy `diagnosis.safety-check` (structure only; no
  hazard, no threshold). No active policy is a stored `review`; only `allow` lets a later result
  reach the customer (`SafetyPolicyRef.allowsResult`).
- **Governed placeholders** (not for release): `MediaLimits` is `null` (OD-W2-02), so
  `RequestMediaUpload` refuses; `maxEvidenceReturns` is `null` (OD-DIAG-003-01). A production
  composition (`release: true`) refuses both.
- **Migrations**: `0023` (`case_openings`, `safety_checks`) and `0024` (the seven permission rows,
  owned by Customer & Identity).
- **A production API cannot start** until OD-W2-02 (media limits) and OD-DIAG-003-01 (evidence returns) are answered and the governed values are wired into the composition: with `release: true` (`APP_ENV` production) the placeholders are refused.
- **Links**: upload links live 900 seconds and evidence links 300, or less when the store is configured shorter. A replay of an upload request through the HTTP idempotency record returns the same link; it mints none. A held case (stored safety check not `allow`) is not analysed. The upload surface of the edge baseline is `active`: that means a route reaches it, nothing is enforced at the edge until OD-SEC-002 is answered.
- **Not here**: the AI provider, media processing, the version list (empty
  until OD-W2-01 and OD-W2-04), any estimate figure (OD-W2-06). Events are below. Plan and decisions:
  `docs/implementation/FIX-DIAG-002-plan.md`.

## Events (FIX-DIAG-004 Part A)

The fourteen events of specification section 9 are registered (`contracts/events/diagnosis-ai/`,
producer `diagnosis-ai`, aggregate `DiagnosticCase`, `pii_classification` `INTERNAL`,
`retention_class` `delivered-outbox-event`). `createDiagnosisApplication` takes a **required**
`outbox` and each command appends its events after the state change and the audit row, in the
route's transaction, so a failed append rolls the change back and a replay appends nothing:

| Command                                                    | Events                                                                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `CreateDiagnosticCase`                                     | `DIAGNOSTIC_CASE_CREATED`                                                                                                    |
| `SubmitDiagnosticCase`                                     | `DIAGNOSTIC_CASE_SUBMITTED`                                                                                                  |
| `RequestMediaUpload`                                       | `MEDIA_UPLOAD_AUTHORIZED`                                                                                                    |
| `ConfirmMediaUpload` (verified)                            | `MEDIA_UPLOADED`                                                                                                             |
| `StartAnalysis`                                            | `AI_ANALYSIS_STARTED`                                                                                                        |
| `RecordAIAnalysis`, `EscalateSafety`, `RequestHumanReview` | `AI_ANALYSIS_COMPLETED`, then as the transition did: `SAFETY_ESCALATED`, `MORE_EVIDENCE_REQUESTED`, `HUMAN_REVIEW_REQUESTED` |
| a failed or rejected analysis                              | `HUMAN_REVIEW_REQUESTED` (with the closed failure reason)                                                                    |
| `CompleteHumanReview`, `RequestMoreEvidence`               | `HUMAN_REVIEW_COMPLETED`, and `MORE_EVIDENCE_REQUESTED` when the case returns to `DRAFT`                                     |
| `PublishPreliminaryResult`                                 | `DIAGNOSTIC_RESULT_READY`, and `PRELIMINARY_SCOPE_CREATED` when a scope is stored                                            |
| `CreateEstimateVersion`                                    | `ESTIMATE_CREATED`                                                                                                           |

- Payloads are identifiers, closed statuses and counts. Version references are record ids; there is
  no provider key, finding code, hypothesis code, recommendation code, note, answer, key, link,
  scope or estimate content. `case_version` is the saved version; events of one transition share it
  and are not ordered among themselves by the platform, so a consumer must not rely on their order. `CreateEstimateVersion` does not bump the case, so every `ESTIMATE_CREATED` of a case carries one `case_version`: order and de-duplicate those by `estimate_version_id` or `version_number`.
- `MEDIA_PROCESSING_COMPLETED` is appended by `BeginMediaProcessing` (a rejected asset) and
  `CompleteMediaProcessing` (processed, rejected or failed), once per source asset, in the same
  transaction as the status change (FIX-DIAG-006). Its v1 schema fit the media model and was not
  changed: `object_class` is the class of the source asset (`original` or `audio`), `failure_code`
  a closed code (plan D-1, D-5).
- `market_id` is `null` (the commands are not given one); a consumer that needs the market reads
  Home Intelligence.
- Diagnosis consumes no event in Part A: the route reads property and equipment context
  synchronously, and `PROPERTY_FACT_CONFIRMED`, `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED`
  have no contract and no producer before Waves 5 to 7 (plan D-3). Part B adds the consumer
  `diagnosis.media-uploaded` (below); the consumers of Part D (`USER_DELETION_DUE`,
  `CONSENT_WITHDRAWN`) run under `consumeOnce` too.
- No escalated-case operation exists: `SAFETY_ESCALATED` announces the escalation an analysis
  records; clearing one waits for the specification amendment (OD-W2-04).

Plan and decisions: `docs/implementation/FIX-DIAG-004-plan.md`.

## The case-owner reader (FIX-ENG-004)

`createDiagnosisCaseOwnerReader` (`src/application/queries/case-owner.ts`, the `./application`
entry) is a system reader for Engagement's `DiagnosticCaseOwner` port: the id of the user who opened
a case, nothing else, read in one transaction on the decision pool that `fixora-worker` passes in. It
is not routed and authorises nobody (specification amendment of 2026-11-25).

## Tests

`pnpm test` (unit and contract), `pnpm test:integration` (needs `DATABASE_URL` naming the dedicated
test database; each package runs in its own `<base>__<package>` database, four packages at a time
in CI), `pnpm test:contract`.

## Boundary

- The public surface is the exports map only: `@fixora/domain-diagnosis-ai` resolves to
  `src/contracts/public.ts` and `@fixora/domain-diagnosis-ai/events` to `src/contracts/events.ts`. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported
  by another package.
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3); how synchronous
  public-interface calls are wired between modules is not decided by FIX-REPO-004 (see
  `domains/README.md`).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/node.json` since FIX-DIAG-001 (the repositories use `node:crypto`).
- Other domains never write the `diagnosis` schema, and this domain never writes theirs.

## Media processing (FIX-DIAG-006, Part B)

The AI worker (`apps/ai-worker`) runs the media jobs `ValidateMedia`, `ExtractFrames`,
`ExtractAudio` and `TranscribeMedia` on a fake toolkit and a fake provider; this domain owns the
state they change. Per uploaded asset: `UPLOADED` to `PROCESSING` to `PROCESSED`, `REJECTED` or
`FAILED` (plan D-4, D-5).

- `BeginMediaProcessing` (actor `diagnosis.media-uploaded`, the consumer of `MEDIA_UPLOADED`, run
  under `consumeOnce`) checks the stored row against the governed limits (OD-W2-02: with none set it
  refuses and changes nothing); a type or size outside them is `REJECTED` before any object is read.
  An asset that is not in the case the event names is `DIAGNOSIS_MEDIA_NOT_FOUND` and nothing changes.
- `RecordMediaDerivatives`, `RecordTranscript` and `CompleteMediaProcessing` (actor
  `diagnosis.ai-worker`) record the frames and the audio track of a video (assets of their own, with
  `source_asset_id`, ids that are a function of source, step and index), revision 1 of a transcript,
  and the final status with `MEDIA_PROCESSING_COMPLETED`. Every one is idempotent by recorded state.
- Frames and photos are `DIAGNOSTIC_DERIVED` (kept with the home record); raw video and the
  extracted audio track are `DIAGNOSTIC_RAW_MEDIA` (the audio track is the default reading of
  OD-DIAG-001-02, still open). Derived objects are not the homeowner's uploads: they do not count
  toward the media limit, the submit's unverified check or the safety context, and are not in the
  case response or the reviewer's evidence list.
- Nothing here moves the case: routing a case whose media was rejected or failed is open (plan D-15,
  proposed amendment A-10).

## Deletion and retention (FIX-DIAG-008, ADR-0017)

The Diagnosis side of the two-phase deletion protocol, built and **not switched on** (`docs/runbooks/diagnosis-media-deletion.md`). Migration `0044` (provisional number; renumbered at merge) adds `diagnosis.deletion_intents` (the tombstone: scope, reason, generation, state `REQUESTED`/`CLEARED`/`VETOED`/`DELETED`, the end of the veto window; a guard keeps identity fixed, state moves one-way, `DELETED` final and no row deletable) and `diagnosis.media_use_blocks`, and relaxes the media guard so only the delete erases the uploader link.

| Export of `./application`                     | What it does                                                                                                                                                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recordRetentionIntents`                      | Phase 1 for raw media of a closed or cancelled case before a cutoff (actor `retention-expiry`); photos, key frames and processed outputs are never selected                                                |
| `createDiagnosisRawMediaRetention`            | The `RetentionOperation` of the class `diagnosis-raw-media` (registered deferred): `expire` records INTENTS and returns them as `{ deleted }`; no byte is touched                                          |
| `recordAccountDeletionIntents`                | Phase 1 for `USER_DELETION_DUE`: intents for the user's media (photos included) and personal data                                                                                                          |
| `applyClearance`, `applyVeto`, `reopenIntent` | Store Trust & Risk's answers; a stale generation is skipped; a re-open is a new generation with a fresh window                                                                                             |
| `runHardDeletePass`                           | Phase 3: under the intent's row lock, deletes the object through `ObjectStore.delete` (absent is success) then marks it `DELETED`; fails closed on anything but a cleared intent past its window           |
| `createDeletionConsumers`                     | `diagnosis.user-deletion-due`, `diagnosis.consent-withdrawn` (block-new-use flag only), `diagnosis.deletion-cleared`, `diagnosis.deletion-vetoed`, `diagnosis.deletion-reopened`, each under `consumeOnce` |

Diagnosis never asks for a hold: the check is Trust & Risk's consumer, so the `RetentionHoldPort` stays declared and unused. No window is a constant here: the one year is the registry's, the veto window is policy data, and nothing deletes without a clearance that exists only when an ACTIVE veto-window version was read.
