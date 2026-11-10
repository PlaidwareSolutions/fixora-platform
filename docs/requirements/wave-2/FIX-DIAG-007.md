# FIX-DIAG-007 - Diagnosis & AI: AI provider adapters and orchestrator (Part C)

**Status:** DONE (Part 1 merged through pull request #223; Part 2, the real provider adapter of ADR-0016, merged through pull request #293 on 2026-11-10 and merges **off**: `DIAGNOSIS_AI_PROVIDER` is `none` everywhere and production refuses the provider until the signed vendor terms, OD-W2-09, are recorded. The conditions the plan named for DONE — OD-W2-01 decided and an Accepted provider ADR — are met; activation is a reviewed change at the owner's cue, plan section 13.5)  
**Wave:** 2 - Diagnosis  
**Sequence:** 13 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI; Trust & Risk (the safety policy port, unchanged); Customer & Identity (none: no new system actor)  
**Client applications:** none (the reviewer routes it adds are read by the Operations app, FIX-OPSW-005)  
**Dependencies:** FIX-DIAG-006, FIX-DIAG-004, FIX-DIAG-005, FIX-PLAT-008, FIX-RISK-002. Part 2 also needs OD-W2-01 (the AI vendor) and an Accepted AI provider ADR (its number does not exist yet).  
**Required reading:** `docs/requirements/wave-2/FIX-DIAG-004.md` (Part C and AC-05 to AC-07); `docs/requirements/wave-2/FIX-DIAG-006.md`; `docs/implementation/FIX-DIAG-005-plan.md` (section 7.1, H-FIX-DIAG-007, A-16); `docs/implementation/FIX-DIAG-006-plan.md` (D-14, D-15, H-Part-C); `docs/implementation/FIX-HO-004-plan.md` section 10; Diagnosis specification sections 5, 6, 7, 13, 16, 22 and amendments A-7, A-13, A-15, A-18; `docs/runbooks/diagnosis-review.md`; Initial Deployment Specification sections 22, 42, 65 and 66; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); `docs/execution/wave-2/founder-decisions-needed.md` (section 1, OD-W2-01, OD-W2-04, OD-W2-05, OD-W2-06); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`)

**Early start (analysis, not an approval):** Part 1 runs on a fake provider and needs no vendor, so it CAN START now; it follows FIX-DIAG-005 and FIX-DIAG-006, which are merged. Part 2 CANNOT START until OD-W2-01 is decided and the AI provider ADR is Accepted. This lane runs under the engineering lead's delegation; the owner has not approved any early start.

This file is Part C of `docs/requirements/wave-2/FIX-DIAG-004.md`, cut from it as that file's Business Objective requires. It has two parts. **Part 1** is built in this pull request. **Part 2**, the real provider adapter, is not built and keeps this requirement READY.

## Business Objective

Make a submitted case reach a result or a person. Today nothing in production calls `StartMediaProcessing`, so a submitted case stays in `SUBMITTED` forever, and a refused case cannot be routed to a reviewer (`RouteHeldCaseToReview` is legal only from `MEDIA_PROCESSING`). Part 1 builds the orchestrator that drives a submitted case on the provider port with a fake behind it; applies the founder decision of round 4, decision 2 (with no active safety policy a case is held for a person, who may conclude it with a preliminary result they write themselves); and gives the reviewer a way to find the cases that need them. Part 2 adds the real adapter once the vendor is chosen.

## User / Actor

No end-user actor for the orchestrator. System actor: the AI worker (`diagnosis.ai-worker`, already registered; no new actor, registry version stays 9). The reviewer is a `platform_admin` assignment (ADR-0012 R12) under the existing permissions `diagnostic.review.read` and `diagnostic.review.complete`.

## Preconditions

- FIX-DIAG-005 (the routing operation, the safety close) and FIX-DIAG-006 (the media jobs) are DONE.
- The provider is a port with a fake. No AI vendor is chosen (OD-W2-01) and no SDK is added.
- No safety policy is active in any environment (OD-W2-04). Every submit therefore stores a `review` check with no policy, which is the case decision 2 is about.

## Trigger

`DIAGNOSTIC_CASE_SUBMITTED` is delivered to the AI worker (queue `ai-media`). The delivery is not switched on in any environment (see "Not switched on").

## Part 1 - Primary Flow (built)

1. **The orchestrator** (`apps/ai-worker`) reads the stored state of the case through an internal read of the application and drives it, one command per step, each with an operation id derived from the event id and the step:
   - `SUBMITTED`: `StartMediaProcessing`.
   - `MEDIA_PROCESSING`: a case the safety check **refused** (a `deny`, an absent check) is routed at once with `RouteHeldCaseToReview`, with no provider call. Any other case first waits while an uploaded asset is still `UPLOADED` or `PROCESSING` (a retryable failure the queue re-delivers with its back-off); then, if it is **held** (held for a person, A-25, or its media failed and was not replaced), `RouteHeldCaseToReview` and stop; otherwise `StartAnalysis`. A step that replays with no change of state (an old event of a case that went back and was resubmitted) ends the delivery as skipped.
   - `ANALYZING`: call the provider on the port (timeout, bounded retries with back-off, all caller-supplied settings), validate the structured output against the versioned output schema, and record it with `RecordAIAnalysis` (an analysis) or as a failure (`TIMEOUT`, `PROVIDER_ERROR`, `MALFORMED_OUTPUT`). Every failure sends the case to `REVIEW_REQUIRED` through the existing operation.
   - Any other state: nothing to drive.
2. **Held** is one definition: the latest stored safety check is absent or does not allow a result, or a media asset failed and was not replaced (step 5). A held case never reaches `StartAnalysis` and never reaches the provider. Routing stores and changes no check (A-13).
3. **A policy's `review`, and no active policy, are held for a person, not refused** (founder, round 4 decision 2 and round 5 decision 2). The stored check's outcome is `review`, whether or not it names a policy. Its review is concluded by a new command, `ConcludeHeldCaseWithResult`, only by the review's named reviewer: it records a reviewer-written recommendation (a code the reviewer enters) and an optional figure-free scope, completes the review with outcome `RESULT_READY`, moves the case `REVIEWING -> PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION`, and publishes the result labelled preliminary, source `HUMAN_REVIEWED`. It writes one audit row (identifiers only) and the events `HUMAN_REVIEW_COMPLETED`, `DIAGNOSTIC_RESULT_READY` and, with a scope, `PRELIMINARY_SCOPE_CREATED`. Route `POST /api/v1/manage/diagnostic-reviews/{reviewId}/conclude-with-result`.
4. **Everything else about a refusal is unchanged.** A real `deny` and an absent check are `REFUSED`: they end only in the safety close (A-12, A-13); a review of them cannot complete a result or more evidence; an escalation stays sticky (A-15). AI analysis stays off for every held case, including one with no active policy, until a policy is active. No do-it-yourself outcome exists (A-14).
5. **A bad upload followed by a good replacement does not hold a case for good.** A failed or rejected asset counts toward "held" only if no later asset of the same kind (the same object class and media family) was verified and `PROCESSED`.
6. **A reviewer finds held cases and reads the version they act on.** `GET /api/v1/manage/diagnostics/held` (permission `diagnostic.review.read`) lists cases in `MEDIA_PROCESSING` that are held, oldest first, with the case id, the case version, the status, the closed hold reasons and the update time. No content.
7. **Fake provider only.** The port (`MultimodalReasoningProvider`) has one implementation, a scripted fake. CI passes on it; no vendor name appears outside a future adapter. Latency and usage units are recorded per call as telemetry; money is not computed (no price list exists, OD-W2-12).

## Part 2 - Primary Flow (built, merged off; plan section 13)

The real adapter behind the port (`TranscriptionProvider`, `VisionProvider`, `MultimodalReasoningProvider`), the capabilities `ClassifySafetySignal` and `GenerateCustomerExplanation`, per-call cost in money, and `ModelEvaluationProjection`. It needs: OD-W2-01 (the vendor, with the criteria decided on 2026-11-05), an Accepted AI provider ADR, a contract that meets FD-14 statement 7 (OD-W2-09), the monthly spend ceiling (OD-W2-12), the reviewed version records (A-2), and counsel's wording for any customer-facing explanation.

## Alternative Flows

- A provider that times out or fails is retried a bounded number of times with back-off; at the end the case goes to review with a failure reason. Nothing is a result.
- A provider answer with an unknown schema version, an unsupported content marker, or a shape the domain validator rejects is `MALFORMED_OUTPUT` or an `UNSUPPORTED` analysis: the case goes to review.
- A case whose media never becomes final: the job fails after its attempts and opens a job failure record visible to the Operations roster. The case stays in `MEDIA_PROCESSING` (it is not held by definition, so it cannot be routed); a person finds it through the job failure record. If its media later becomes final, **nothing redelivers the event**: the case stays stranded until a person or a re-queue acts (H-Activation). Stated, not hidden.

## Failure Flows

- Hold query or safety read failing: not used by the orchestrator (the stored check is read).
- Version conflict on a step: the job retries from the stored state.
- Worker crash after a step: a redelivery reads the stored state and continues; the derived operation ids make a repeated step a replay.

## State Transitions

Added to the case table: `REVIEWING -> PRELIMINARY_RESULT_READY` by `concludeHeldCaseWithResult` (a review row `IN_PROGRESS -> COMPLETED` with it). Driven by the orchestrator from existing rows: `SUBMITTED -> MEDIA_PROCESSING`, `MEDIA_PROCESSING -> REVIEW_REQUIRED | ANALYZING`, `ANALYZING -> PRELIMINARY_RESULT_READY | REVIEW_REQUIRED | DRAFT`. The orchestrator publishes nothing to the customer: the step `PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION` for an AI result waits for the rule that turns an analysis into a recommendation (hand-off H-Result).

## Business Rules / Invariants

- A provider result is `unknown` until validated; invalid, timed-out or unsupported output never becomes a result (Constitution section 11 rule 9, invariant 4).
- Safety classification of a held case is the stored check; the model does not decide it (invariant 3).
- A reviewer cannot clear a refusal and cannot send a refused case to AI analysis (founder, round 3, decision 2); a reviewer-written result for a no-policy case is not a clearing of any check.
- The reviewer's result carries no price, range or estimate figure (OD-W2-06) and is labelled preliminary.
- Raw media, transcripts, answers, notes and signed links are never logged, evented or audited.
- Every operating value of the orchestrator (attempts, back-off, timeouts) is supplied by the caller; none has a default in code.

## Policy Decisions

None set. No hazard, threshold or wording is chosen. The reviewer enters the recommendation code; no vocabulary of codes exists and none is invented here (the code is checked for shape and for figures only).

## Authorization

The orchestrator commands accept only the registered AI worker. `ConcludeHeldCaseWithResult` accepts only the user the review names as its reviewer, never a system actor. The held-case list is under `diagnostic.review.read`; the conclusion route is under `diagnostic.review.complete`. No new permission.

## API Contracts

Two routes added to `contracts/api/openapi.yaml` and the generated client: `GET /api/v1/manage/diagnostics/held` (`listHeldCases`) and `POST /api/v1/manage/diagnostic-reviews/{reviewId}/conclude-with-result` (`concludeHeldCaseWithResult`). The response codes are published per route.

## Events Published

None new. The conclusion uses `HUMAN_REVIEW_COMPLETED`, `DIAGNOSTIC_RESULT_READY` and `PRELIMINARY_SCOPE_CREATED`; routing uses `HUMAN_REVIEW_REQUESTED`; analysis uses the existing events.

## Events Consumed

`DIAGNOSTIC_CASE_SUBMITTED` (own), by the orchestrator job. It is a job, not a state-owning consumer: every step is a command with an operation id derived from the event id, so a duplicate delivery replays; a `consumeOnce` marker would end the event before the provider call completes.

## Background Jobs

`RunMultimodalAnalysis`, `ValidateStructuredAIOutput`, `AIProviderRetry` (specification section 16), run inside the orchestrator job on queue `ai-media`.

## Data Changes

None: no migration (0029 is not used), no registry change. The reviewer's recommendation and scope are stored in the existing recommendation and scope tables; the reviewer's notes in the existing review column.

## Not switched on

`EVENT_QUEUE_ROUTES` stays empty, no storage variable is added, FFmpeg is not in the image, and `startAiWorker` runs the orchestrator only when a composition passes `media.analysis`. The orchestrator changes no deployed behaviour. **Two reviewer routes are live in the API now** (`GET /manage/diagnostics/held` and `POST /manage/diagnostic-reviews/{reviewId}/conclude-with-result`, both behind the existing reviewer permissions, on the staff routes of ADR-0014 decision 3; see the pre-beta gate below); a case reaches them only if it was driven to `MEDIA_PROCESSING` by something else, so none reaches them in a deployed environment today. Turning the orchestrator on is an owner item (route entry for `DIAGNOSTIC_CASE_SUBMITTED` to `ai-media`, the `storage` variables, the image, a provider and registered version records).

## Redis Usage

BullMQ `ai-media` through `@fixora/platform-queues`; operational state only.

## Idempotency

Operation id = a function of (submitted event id, step). A reviewer conclusion is idempotent by the key of the request.

## Concurrency

Case version compare-and-set on every step; the domain records at most one analysis per delivery (a second run of the same step is a replay, and a run that loses the race is refused and rolled back). **The `ANALYZING` state does not serialise provider calls**: concurrent deliveries of one event can each call the provider before one recorded answer wins, so a race costs provider calls, never extra results. A per-case lease is Part 2 (AC-P2-04). The conclusion is exclusive on the case and the review versions.

## Audit Requirements

`diagnostic-review.conclude-with-result` (resource `human_review`): case status, outcome, recommendation id and scope version; no code, no scope content, no notes. The routing audit row of FIX-DIAG-005 is written for the automatic path with the AI worker named by id.

## Observability

Counter `diagnosis.orchestrator_steps` (`step`, `outcome`), histogram `diagnosis.ai_call_duration` (`outcome`), counter `diagnosis.ai_usage_units` (`kind`), counter `diagnosis.orchestrator_exhausted`. Closed labels; no case id.

## Security / Privacy

Provider calls send the minimum evidence; the contract with the vendor must meet FD-14 statement 7 before real customer media is sent (OD-W2-09, Part 2). The fake sends nothing. No media, transcript, answer or link in logs, events or errors.

## Offline Behavior

None.

## Realtime Behavior

None added.

## Ops Fallback

A held case is listed for the reviewer; a stuck job leaves a job failure record. The runbook `docs/runbooks/diagnosis-review.md` is updated: step 2 now works for a case the orchestrator moved to `MEDIA_PROCESSING`.

## Feature Flags

None.

## Acceptance Criteria

Part 1 (this pull request):

- [ ] AC-01 A submitted case reaches a reviewer without any state set by hand: the orchestrator moves a held case `SUBMITTED -> MEDIA_PROCESSING -> REVIEW_REQUIRED` and the reviewer's queue lists its review.
- [ ] AC-02 A held case (refused, no active policy, or failed media) never reaches the provider and never reaches `StartAnalysis`; the stored check is the same before and after.
- [ ] AC-03 (FIX-DIAG-004 AC-05) Provider timeout, provider error, malformed output, an unsupported schema version and unsupported content never produce `PRELIMINARY_RESULT_READY`; each ends in `REVIEW_REQUIRED` with no result.
- [ ] AC-04 (FIX-DIAG-004 AC-06) Every analysis row records provider, model, prompt, rule and property-context versions; latency and usage units are recorded per call.
- [ ] AC-05 (FIX-DIAG-004 AC-07) CI passes with the fake provider only; no vendor name appears in source.
- [ ] AC-06 The orchestrator is idempotent: a duplicate delivery and a re-run after a crash at each step leave one analysis, one set of transitions and one set of events.
- [ ] AC-07 A case held for a person (no active policy, or a policy's `review`) is concluded by its named reviewer with a preliminary result they write; the household reads it as `PRELIMINARY`, source `HUMAN_REVIEWED`, with no figure; one audit row, identifiers only.
- [ ] AC-08 The refusals stay: a real `deny` and an absent check cannot be concluded with a result (`DIAGNOSIS_CASE_HELD`); an escalated case cannot (`DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`); only the named reviewer can; a result with a figure or a do-it-yourself code is refused; no AI analysis happens for a held case (`StartAnalysis` still refuses it); `completeHumanReview` still cannot give a held case a result.
- [ ] AC-09 A reviewer, and only a reviewer, lists held cases and reads each case's version; the matrix covers both new routes.
- [ ] AC-10 A bad upload followed by a good replacement does not hold a case; a bad upload with no replacement does.
- [ ] AC-12 (round 5 additions) In a release (production) composition `ConcludeHeldCaseWithResult` refuses a recommendation code that is not on the governed `approvedRecommendationCodes` (an absent or empty list approves nothing) and refuses all `scope_content`, never accepting free prose; approved templates are a named hand-off. The internal alpha takes any well-formed code and scope prose. Proved through `createDiagnosisApplication` with `release: true`; `assertReleaseSettings` refuses the placeholder code.
- [ ] AC-13 (round 5, decision 2) A policy's `review` is held for a person like no policy: listed with `SAFETY_POLICY_REVIEW_REQUIRED`, concludable, never analysed. A `deny` is safety-close only.
- [ ] AC-14 (round 5, decision 3) A held-for-person case goes back for more evidence to `DRAFT` under the return limit; no stored check is cleared; the next submit appends a new check; an escalated or refused case cannot go back.
- [ ] AC-15 (round 5, decision 4) A written result needs one verified, processed upload and none arriving, else `DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT` (`NO_USABLE_MEDIA` or `UPLOAD_IN_PROGRESS`) with nothing written; a failed upload beside good evidence is allowed and shown in the hold reasons of the held list and the review queue.
- [ ] AC-16 (round 5 additions, OD-DIAG-003-01 count) The API composition governs `maxEvidenceReturns = 2` for every environment; a held case goes back twice and a third return is refused, proved over `composeDiagnosis` in Development and Staging. `maxWaitSeconds` stays open.
- [ ] AC-17 The do-it-yourself refusal reads the compact form of a code and the words of scope prose (A-14); trade language (`LOW_WATER_PRESSURE`, `gas range igniter`, `Grand Parkway`) is not money.
- [ ] AC-18 A stale delivery (a step that replays with no change of state) ends as skipped with no failure row.
- [ ] AC-11 Nothing is switched on: the process without `media.analysis` is the unchanged start-up, and no Railway, queue route or environment variable changed (Part 2 later adds only `DIAGNOSIS_AI_PROVIDER=none`, and the sealed key's name, which switch nothing on).

Part 2 (built on `req/FIX-DIAG-007-part-2`, merged off; the requirement stays IN_PROGRESS until activation, plan H-Activation):

- [x] AC-P2-01 The real adapter sits behind the port, with contract tests against the fake's behaviour; no vendor name outside it.
- [ ] AC-P2-02 The vendor ADR is Accepted and OD-W2-01, OD-W2-09 and OD-W2-12 are decided. (OD-W2-01 and OD-W2-12 are decided and ADR-0016 is awaiting its flip to Accepted; OD-W2-09, the signed terms, is open and is why production refuses the provider.)
- [x] AC-P2-03 Cost per call in money is recorded once a price list exists.
- [x] AC-P2-04 At most one provider call per case is in flight (a per-case lease taken before the call), so a duplicate delivery cannot spend twice.
- [x] AC-P2-05 Before any media, transcript or answer is sent to a real provider, the orchestrator re-reads the household's media-capture and narration consents (the AI training and evaluation consent is not a send condition: vendors never train, FD-14 statement 7); a withdrawal stops the send and routes the case to a person. (Part 1 sends nothing real; the consent port is read at upload time only.)

## Unit Tests

Hold classification; mediaFailed scoping; the reviewer-result operation; the output-schema validator; the orchestrator steps.

## Integration Tests

Real PostgreSQL: the orchestrator over the real commands with the fake provider; the reviewer command; the list read; the job entry with duplicate delivery. Real PostgreSQL and Redis for the queue worker if the platform fixtures allow.

## Contract Tests

OpenAPI and generated client for the two routes; the route table equals the contract; manifest and amendment names agree.

## E2E Tests

None (FIX-VS-002).

## Failure Tests

Provider timeout, error, malformed output, unsupported schema; media never final; version conflict; crash after each step.

## Out of Scope

- The real adapter, any vendor SDK, any vendor name (Part 2, OD-W2-01).
- Safety answers as policy input (decision 3; with the policy work).
- Any switch-on of the pipeline in a deployed environment; Railway, Staging or Development action.
- Hazards, review thresholds, guidance wording, recommendation vocabulary (OD-W2-04, counsel).
- Turning an AI analysis into a customer-visible recommendation (H-Result).
- A cancel command, a reviewer hand-over, a script for the named engineer.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-01 | AI vendor and model | Founder (vendor choice) | Part 2 |
| OD-W2-09 | AI vendor contract terms | Founder with counsel | Part 2, real customer media |
| OD-W2-12 | AI monthly spend ceiling | Founder | Part 2, a paid provider |
| OD-W2-04 | Hazards, thresholds, wording; (decided in round 5: a policy's `review` is held for a person) | Founder, counsel | The policy; that variant |
| H-Result | The rule that turns an analysis into a recommendation shown to the household | Founder / FIX-HO-007 | Publishing an AI result |
| H-5a (pre-beta gate) | ADR-0014 decision 3 says staff routes declare `requiredFactors: 'multi'`; no Diagnosis staff route does yet. `conclude-with-result` and `close-with-safety-guidance` join the H-5a list of FIX-OPSW-001, and the gate holds for every reviewer route before invited users | FIX-OPSW-001 | Not before the invited beta |
| H-Scale | `ListHeldCases` reads the 200 oldest `MEDIA_PROCESSING` cases and filters after the read; filter in SQL or page before the pipeline is switched on | Before activation | none while nothing is switched on |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated): none
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier HIGH (operating model section 3); `/security-review` run
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge, and only when Part 2 is built

## Round 5 decisions (2026-11-06)

Recorded in `docs/execution/wave-2/founder-decisions-needed.md` section 1 and amendments A-24 to A-27: (1) reviewer free text is for the internal alpha; **replaced on 2026-11-06 by approved templates only (A-30): a release composition refuses all scope content, and a recommendation code must be on a governed list (A-29); no template and no code list is written**; (2) a policy's `review` is held for a person like no policy; (3) a held-for-person case may go back for more evidence, the check running again at the next submit; (4) a written result needs one verified, processed upload and none arriving, a floor and not the rule of OD-DIAG-002-02.

## Round 5 additions (2026-11-06)

(1) `maxEvidenceReturns = 2`, governed configuration on the API composition (A-28); (2) invited users pick a recommendation code from a governed list, an empty list approving nothing (A-29); (3) approved templates only, free prose off, release refusing all scope content until a template exists, which is a named hand-off (A-30). The gates apply only to a production composition (A-31). Pre-beta gate H-5a: `conclude-with-result`, `close-with-safety-guidance`, `held` (the `ListHeldCases` route) and the review queue join the staff routes that must declare `requiredFactors: 'multi'` (ADR-0014 decision 3; FIX-OPSW-001).

