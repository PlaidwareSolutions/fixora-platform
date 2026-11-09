# FIX-DIAG-007 - Implementation Record (Part C, Part 1: orchestrator and held-case routing)

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-007.md` (Diagnosis & AI: AI provider adapters and orchestrator; Wave 2, sequence 13 of 20, P0; owner `diagnosis-ai`), cut from `docs/requirements/wave-2/FIX-DIAG-004.md` Part C at the start of this lane. No prompt file exists. Review tier **HIGH** (authorization, safety, audit) with `/security-review`. Part 2 (the real adapter) is not built, so the requirement stays READY.
**Branch and PR:** `req/FIX-DIAG-007-orchestrator`, worktree `/Users/nawaz/projects/fixora-diag007`, draft PR #223, from `main` `dcece01`. Migration `0029` and system-actor registry version 10 were reserved for this lane and are **not used** (D-12).
**Binding:** the founder decisions of 2026-11-05 (`docs/execution/wave-2/founder-decisions-needed.md` section 1: round 3 decisions 1 to 3, round 4 decision 2; OD-W2-01 criteria; OD-W2-04; OD-W2-05; OD-W2-06); FIX-DIAG-005 plan (section 7.1, H-FIX-DIAG-007, A-16, the `mediaFailed` scoping); FIX-DIAG-006 plan (D-14, D-15, H-Part-C, m3, m7); FIX-HO-004 plan section 10; the Diagnosis specification with amendments A-7, A-13, A-15, A-18 and the new amendment of 2026-11-05 (A-19 to A-22, written first); `docs/runbooks/diagnosis-review.md`.
**Decision rule:** the owner removed the per-requirement plan approval; every recommendation below lies inside the delegated boundary and is adopted. Nothing here sets a hazard, a severity, a review threshold, a recommendation vocabulary or guidance wording, chooses a vendor, adds spend, an environment, a Railway variable, a queue route or a service, or changes the sequence. What would is listed in section 7 and not built.

## 1. Check of the whole path against what is built (before any code)

The path is: a household submits; a worker drives the case; a held case reaches a person; a person concludes; the household reads. Read on `main` `dcece01`:

| # | What the code does today | Consequence | Handled |
| --- | --- | --- | --- |
| 1 | `StartMediaProcessing` and `StartAnalysis` are commands with **no production caller**. A submitted case stays in `SUBMITTED`. | Nothing is ever analysed or routed. | D-1, D-5: the orchestrator. |
| 2 | `RouteHeldCaseToReview` is legal only from `MEDIA_PROCESSING` (table). A refused case in `SUBMITTED` is refused with `DIAGNOSIS_INVALID_STATE_TRANSITION`. | A refused case has no way to a reviewer. This is H-FIX-DIAG-007 (1). | D-5: the orchestrator moves the case to `MEDIA_PROCESSING` first. No table row is added for `SUBMITTED`. |
| 3 | `StartAnalysis` already refuses a case whose stored check is not `allow` (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`). | The orchestrator must route first, or the case sits in `MEDIA_PROCESSING` forever. | D-5. |
| 4 | With no safety policy active (true in every environment) every submit stores a `review` check with **no policy**. A-13 treats it as refused, so no case can be analysed and a reviewer can only close it with safety guidance. | The Wave 2 exit gate (a result for a person) is unreachable. | D-3, D-9: founder round 4, decision 2. |
| 5 | `completeHumanReview` has no way to carry a recommendation, and `PublishPreliminaryResult` (the step to `CUSTOMER_DECISION`, which is the only status the household's result read serves) is a worker command with a caller-given code that nothing calls. A reviewer-completed `RESULT_READY` therefore never becomes a result the household can read. | A reviewer-written result needs its own command that records the recommendation and presents it. | D-9. |
| 6 | `mediaFailed` reads every original asset: a bad upload followed by a good replacement keeps the case held for good. | A recoverable case becomes a review case. | D-4. |
| 7 | A reviewer has no list of held cases and no read that returns the case version of a case that has no review yet. The queue lists reviews only. | The human routing route cannot be used by a person. | D-11. |
| 8 | Media jobs run per asset when the upload is confirmed (in `DRAFT`), so at submit an asset can still be `UPLOADED` or `PROCESSING`. | The orchestrator must not analyse over unfinished media. | D-5: wait. |
| 9 | The event reaches the worker only if `EVENT_QUEUE_ROUTES` sends `DIAGNOSTIC_CASE_SUBMITTED` to `ai-media`; none does (FIX-DIAG-006 D-14). The media processor treats any non-`MEDIA_UPLOADED` event on its queue as a contract violation. | A second event type on the queue needs a router. | D-13. Switch-on stays an owner item. |
| 10 | No `ModelVersion`, `PromptVersion` or `RuleVersion` is registered in any environment (A-2: the list is empty until OD-W2-01 and OD-W2-04). `RecordAIAnalysis` refuses an unknown version as `MALFORMED_OUTPUT`. | Even with a real provider, no AI result could be recorded yet: every analysis would go to review. This **fails closed** and matches "AI analysis stays off until a policy is active". | Stated; Part 2 and the policy work. |
| 11 | An AI result reaches `PRELIMINARY_RESULT_READY` but nothing turns an analysis into the recommendation code that `PublishPreliminaryResult` needs; the hypotheses are not recommendations and no mapping is defined. | The orchestrator cannot publish an AI result to the household without inventing a rule. | Not built; H-Result (section 7). |
| 12 | A case whose uploaded media never becomes final is not "held" by definition, so the routing operation refuses it. | It cannot be routed. | Job failure record; stated (D-5). |
| 13 | Zero verified evidence is allowed to be submitted (OD-DIAG-002-02 is open). | The provider would be asked about nothing. | `RecordAIAnalysis` requires at least one input reference that belongs to the case, so an answer that cites no evidence is rejected and the case goes to review. Fails closed; no minimum is invented. |

**No founder, legal, vendor, spend, new-environment or ADR decision is needed to build Part 1.** Two questions are *not* decided and stay as they are: a stored check that names a policy and says `review` stays refused (D-3), and no AI result is published (H-Result). Neither blocks.

## 2. State machine: rows added

| From | Operation | To | Guard |
| --- | --- | --- | --- |
| `REVIEWING` | `concludeHeldCaseWithResult` | `PRELIMINARY_RESULT_READY` | the case is held for a person (D-3: its stored check names no policy and did not allow); no escalation is recorded; the review is `IN_PROGRESS` and its named reviewer is the acting user; exclusive on both versions. The command then runs the existing row `PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION` (`presentResult`) in the same transaction. |

Review table: `IN_PROGRESS -> COMPLETED` also by `concludeHeldCaseWithResult`. Nothing else is added: the orchestrator uses existing rows (`SUBMITTED -> MEDIA_PROCESSING`, `MEDIA_PROCESSING -> REVIEW_REQUIRED | ANALYZING`, `ANALYZING -> PRELIMINARY_RESULT_READY | REVIEW_REQUIRED | DRAFT`). No row reaches `ANALYZING` from a held case. `DIY_RESOLVED`, `ESCALATED` stay out (A-14).

## 3. Decisions (recommended option adopted inside the delegated boundary)

| ID | Topic | Adopted (recommended) | Alternatives | What adopting it permits |
| --- | --- | --- | --- | --- |
| D-1 | **Entry: a job, not a state-owning consumer** | The orchestrator is a job of the AI worker for each `DIAGNOSTIC_CASE_SUBMITTED` delivered on `ai-media`. The envelope is validated against the registered contract and must match the outbox row (Redis is non-authoritative), as the media processor does (one shared reader). Every step is a command with an operation id that is a function of (event id, step), so a duplicate delivery or a re-run replays. No `consumeOnce` marker: a marker would end the event before the provider call finished and break resume. A resubmission after more evidence is a new event and so new ids. | `consumeOnce` around the first command only (the FIX-DIAG-006 admission shape): needs a second registry actor (version 10) and makes `StartMediaProcessing` accept a consumer, widening the worker actor matrix, for no gain. | AC-06. |
| D-2 | **The read** | `GetOrchestrationPlan` (AI worker only, internal, not routed, not a section 8 query: the same status as `GetMediaProcessingPlan`). Returns closed facts: case id, status, version, property-context version, `safety_hold` in `{NONE, NO_ACTIVE_POLICY, REFUSED}`, `media_failed`, `pending_media_count`, and the evidence (ids, content types, private keys, transcripts, intake answers) only for assets that are `PROCESSED`, `ACTIVE` and verified. Keys and text are for the provider call and are never logged. | Several reads: races between them. | The orchestrator decides from one consistent snapshot. |
| D-3 | **Hold classification, once** | `safetyHoldOf(check)`: `NONE` when the check allows; `NO_ACTIVE_POLICY` when the latest stored check exists, does not allow and names **no policy**; `REFUSED` for everything else (a `deny`, a check that names a policy and did not allow, an absent check). `safetyCheckRefused` keeps its meaning (anything but `allow`). A check naming a policy with outcome `review` stays `REFUSED`: the decision speaks of "no active policy" only, and a policy that asks for review is a different thing the founder has not routed (OD-W2-04, section 7). `routeHeldCaseToReview`, the review guards and the new command read this one function. | Treat every `review` as held for a person: widens a founder decision. | Decision 2 without loosening anything else. |
| D-4 | **A-21: `mediaFailed` scoping** | A failed or rejected-with-code non-derived asset is *superseded* when a non-derived asset of the same family (object class from the key, `original` or `audio`, and the media major type of the content type) exists that is `PROCESSED`, verified and verified **strictly later**; missing timestamps fail closed (not superseded). `mediaFailed` is true when any failed asset is not superseded. An in-flight replacement does not supersede (the orchestrator waits for it first). Pure, in `safety-operations.ts`. | Count only the latest asset per family: hides a failed asset behind a later in-flight one. | AC-10. |
| D-5 | **Orchestrator steps** | See requirement Primary Flow 1. Wait is a retryable `OrchestratorWaiting` error (the event-job worker re-delivers with its own back-off). Hold takes precedence over analysis. **Only a `REFUSED` case routes at once**; a case held for a person (no active policy) waits for unfinished media like any other and is then routed, so the reviewer meets final evidence (review M2). The route step carries the hold facts the domain re-reads in its own transaction; the orchestrator never passes a decision to the domain. On exhaustion: a job failure row (`ai-media:RunOrchestrator`); if the case is `ANALYZING` it is sent to review with `PROVIDER_ERROR` through `RecordAIAnalysis` (never left in `ANALYZING`); a case in `MEDIA_PROCESSING` that is waiting stays there with the row (item 12 of section 1). | Route a waiting case on exhaustion: the operation refuses a case that is not held; adding a row is a state-machine change nobody asked for. | AC-01, AC-02, AC-06. |
| D-6 | **Provider port and output schema** | `MultimodalReasoningProvider.analyze(request, call)` in `apps/ai-worker/src/analysis/ports.ts`; request: case id, property-context version, evidence references with short-lived read links (a `SecretValue`), transcripts, intake answers; answer: `{ schemaVersion: 1, output: unknown, usage?: { inputUnits, outputUnits } }`. `ValidateStructuredAIOutput` accepts only `schemaVersion === 1` and a plain object `output`, and hands `output` to `RecordAIAnalysis`, whose domain validator is the strict shape check (closed keys, three registered version ids, evidence references of this case). Anything else is `MALFORMED_OUTPUT`. A scripted fake is the only implementation. The other ports of Initial Deployment Specification section 42 and `ClassifySafetySignal` and `GenerateCustomerExplanation` are not built (Part 2; the safety classification is the stored check and the wording is counsel's). | Build all five ports: unused code for a decision (OD-W2-01 option A: one multimodal provider). | AC-03, AC-05. |
| D-7 | **Retry (`AIProviderRetry`) and failure mapping** | In-run: at most `providerAttempts` calls, `backoffMs` between them (injected `sleep`), each call bounded by `callTimeoutMs` with an abort signal; all three are required settings, no default. A timeout or abort on every attempt is `TIMEOUT`; a thrown error on the last attempt is `PROVIDER_ERROR`; a bad answer is `MALFORMED_OUTPUT` and **is not retried**. The reason goes to `RecordAIAnalysis` as `{ kind: 'failure' }`, which sends the case to `REVIEW_REQUIRED` (existing operation, existing event). An analysis whose outcome is `UNSUPPORTED`, `HUMAN_REVIEW_REQUIRED`, `SAFETY_ESCALATION` or `MORE_EVIDENCE_REQUIRED` is recorded by the same call and routed by the existing rules. | Retry via the job queue: re-calls the provider after a state change. | AC-03. |
| D-8 | **Cost and latency (AC-06 of the parent)** | Histogram `diagnosis.ai_call_duration` (`outcome`) and counter `diagnosis.ai_usage_units` (`kind` in `input`, `output`) per call, plus `diagnosis.orchestrator_steps` (`step`, `outcome`) and `diagnosis.orchestrator_exhausted`. Money is **not** computed: no price list exists (OD-W2-12). The version references of each analysis are already stored on its row by `RecordAIAnalysis` and are asserted again here. | A cost column: needs prices. | Part 2 adds money. |
| D-9 | **A-20: `ConcludeHeldCaseWithResult`** | New command, `POST /api/v1/manage/diagnostic-reviews/{reviewId}/conclude-with-result`, permission `diagnostic.review.complete`. Body (closed): `expected_version`, `recommendation_code`, `scope_content?`, `notes?`. Only the **named reviewer** (the actor rule of the safety close, D-7 of FIX-DIAG-005). The pure operation refuses: a case that is not held for a person (`DIAGNOSIS_NOT_HELD_FOR_PERSON`, 422; an `allow` case uses `CompleteHumanReview`); a `REFUSED` case (`DIAGNOSIS_CASE_HELD`); a recorded escalation (`DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`). The command refuses a code with a digit or a number word, and a scope with a figure, with `DIAGNOSIS_ESTIMATE_FIGURE_REFUSED` (the OD-W2-06 guard), before any write. In one transaction: the review completes `RESULT_READY`, the case moves to `PRELIMINARY_RESULT_READY` (`HUMAN_REVIEW_COMPLETED`), a `HUMAN_REVIEWED` recommendation (and the scope, if any) is recorded, the case is presented (`DIAGNOSTIC_RESULT_READY`, `PRELIMINARY_SCOPE_CREATED`), and one audit row is written (ids and closed values only: no code, no scope, no note). `completeHumanReview` is unchanged: it still refuses `RESULT_READY` for every refused case, the no-policy case included, so there is one way to a result and it asks for the code. | Let `completeHumanReview` publish: it has no code to record. A reviewer-callable `PublishPreliminaryResult`: widens a worker command. | AC-07, AC-08. |
| D-10 | **Error** | One new code: `DIAGNOSIS_NOT_HELD_FOR_PERSON` (POLICY, 422, not retryable), listed with `DIAGNOSIS_SAFETY_ERRORS` and published by the new route only. | Reuse `DIAGNOSIS_NOT_SAFETY_CASE`: a different meaning. | The route's response codes stay exact. |
| D-11 | **A-22: `ListHeldCases`** | `GET /api/v1/manage/diagnostics/held`, permission `diagnostic.review.read`, optional `limit` (an integer, at most 200, default 100; an engineering page size, not a business value). Reads cases in `MEDIA_PROCESSING` oldest first, keeps those held by D-3 or D-4, and returns `{ cases: [{ diagnostic_case_id, version, status, hold_reasons[], updated_at }] }`. Reasons: `SAFETY_CHECK_REFUSED`, `NO_ACTIVE_SAFETY_POLICY`, `MEDIA_FAILED`. A held case also appears in the review queue once routed. | A new permission: not needed. A read of every case: exposes unheld cases. | AC-09. |
| D-12 | **No migration, no actor, no event, no registry change** | Reviewer results use the existing recommendation, scope and review tables and events. The orchestrator uses `diagnosis.ai-worker`. `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts` and `contracts/events/*` are untouched. | A column for the reviewer's code on the review: the recommendation row is the record. | No history change. |
| D-13 | **Composition** | `media.analysis?: AnalysisJobsOptions` (provider, settings) in `MediaJobsOptions`; absent, nothing changes. The worker's `process` and `onExhausted` route by `event_type` (`DIAGNOSTIC_CASE_SUBMITTED` to the orchestrator, anything else to the media processor, which is byte-for-byte what it did). `startAiWorker` passes it through. No `EVENT_QUEUE_ROUTES` entry, no variable. | Make the analysis a second queue: a queue name not approved. | AC-11. |
| D-14 | **Docs** | The runbook step 2 and its docs test are updated; READMEs of the domain and the worker; the manifest (names in amendment order); this record. | | |

## 4. Acceptance criteria and proof

| AC | Proof (test) |
| --- | --- |
| AC-01 a submitted case reaches a reviewer | `orchestrator.integration.test.ts` (worker, PostgreSQL, real commands): a refused case, a no-policy case and a failed-media case each go `SUBMITTED -> MEDIA_PROCESSING -> REVIEW_REQUIRED`; `listHumanReviewQueue` lists a `REQUESTED` review; no state is set by the test. |
| AC-02 held never reaches the provider | the same suite: the fake provider's call counter is zero for each held case, `StartAnalysis` is never called, and the stored check row is the same before and after; the positive case (an `allow` case) asserts the counter is one, so the counter can fail. |
| AC-03 no result from timeout, error, malformed, unsupported | the same suite: each ends `REVIEW_REQUIRED`, no recommendation exists, status never `PRELIMINARY_RESULT_READY` at any moment (a status trail is read from the transition counter and the outbox event types); a valid `RESULT_READY` answer for an `allow` case does reach `PRELIMINARY_RESULT_READY` (positive control). |
| AC-04 versions, latency, usage | an analysis row carries provider, model, prompt, rule and context versions; the memory exporter holds the duration and usage points. |
| AC-05 fake only, no vendor name | a source scan test over `apps/ai-worker/src` and `domains/diagnosis-ai/src` for a list of vendor names (kept in the test as data, itself excluded), with a planted-name positive control. |
| AC-06 idempotent | duplicate delivery of one event, and a crash (an injected fault) after each of the four steps, leave one analysis, one `AI_ANALYSIS_STARTED`, one `HUMAN_REVIEW_REQUESTED`, one set of transitions. |
| AC-07 no-policy reviewer result | `reviewer-result.integration.test.ts` (domain, PostgreSQL): submit with no policy, orchestrated route, start, conclude; the household's result read answers `PRELIMINARY`, `HUMAN_REVIEWED`, no figure; one audit row with ids only; the events in order. |
| AC-08 refusals | the same suite: a real `deny`, a policy-named `review` and an absent check answer `DIAGNOSIS_CASE_HELD`; an escalated case `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`; an `allow` case `DIAGNOSIS_NOT_HELD_FOR_PERSON`; another administrator and a system actor are refused; a code with a digit and a scope with a figure are refused; every refusal leaves the case, review, recommendation, audit and outbox rows as they were; `StartAnalysis` still refuses the no-policy case. The pure rules have unit tests (`safety-operations.test.ts`). |
| AC-09 reviewer reads | `apps/api` matrix: both routes against the six actors (the table is held equal to the running routes and the contract); an integration test lists a held case with its version and uses that version to route it and to start the review. |
| AC-10 scoping | unit and integration: bad then good (not held), bad alone (held), good then bad (held), a replacement of another family (held), an in-flight replacement (held), equal timestamps (held). |
| AC-11 not switched on | `bootstrap` tests: no `media.analysis` gives the unchanged start-up; a static check that no queue route, variable or env example changed. |

## 5. Plan critique (fresh pass before code)

1. **Is the no-policy reviewer result a clearing of the refusal?** No. It stores no check and changes none; the check row is the same before and after (asserted), and `StartAnalysis` still refuses the case. The case still has no AI analysis. What the decision allows, and only that, is a result written by the named person.
2. **Is "named reviewer only" too strict?** `CompleteHumanReview` lets any `platform_admin` complete. This result is written by a person for a household; attributing it to the person who read the case is what the safety close already requires, and the single `platform_admin` of OD-W2-05 makes it free in Wave 2. A hand-over is the same open item as the stranded review.
3. **Why not let the orchestrator publish an AI result?** The recommendation code has no source (item 11). Publishing would need a mapping from hypotheses to a vocabulary nobody has defined. It also cannot happen before a policy is active and versions are registered. Recorded as H-Result.
4. **The case moves through `PRELIMINARY_RESULT_READY` inside one transaction.** `HUMAN_REVIEW_COMPLETED` is therefore published with `case_status: PRELIMINARY_RESULT_READY`, which is in its registered enum, and `DIAGNOSTIC_RESULT_READY` with `CUSTOMER_DECISION`; a consumer sees the same order as the worker path. No schema changes.
5. **A-21 and a replacement that fails later.** A later asset that is itself `FAILED` supersedes nothing, and the earlier failure stays unless another good one follows; the case is held until some asset of the family is good. A good asset followed by a *later bad* one holds the case (the later one is not superseded). That is intended: the latest evidence is bad.
6. **Waiting for media is a retry, not a state.** With the queue off, nothing waits. When on, the job's attempts and the back-off are the platform worker's settings; if media never becomes final the job fails with a row and the case stays in `MEDIA_PROCESSING`. The reviewer cannot route it; an engineer finds the row. A bounded, honest gap rather than a new state.
7. **An old delivery replayed after a resubmission.** A resubmission publishes a new `DIAGNOSTIC_CASE_SUBMITTED` with its own event id, so its operation ids differ from the first cycle's. A late redelivery of the *first* event after the second cycle began is **not** a replay of anything: its ids are stale-cycle ids, so it reads the stored state and drives the case by the rules of that state (a `SUBMITTED` case is started, a `MEDIA_PROCESSING` one routed or analysed). That is safe because every step is also guarded by state and version, and it may spend a provider call for a case the second delivery is also driving; the cost of the overlap is a call, never a second result.
8. **`RecordAIAnalysis` opens the `ANALYZING` check** (`DIAGNOSIS_INVALID_STATE_TRANSITION` otherwise), so a stale re-run cannot record twice; the loser rolls back.
9. **Telemetry labels are closed** (steps, outcomes, kinds); no case id, no code.
10. **The provider fake must be able to fail the plan.** Its call counter, scripted outcomes (timeout by hanging until aborted, error, malformed value, unknown schema version) and abort observation are tested; the positive case asserts a call happened.
11. **Contract surface.** Two routes: openapi, generated client, `x-fixora-error-codes`, edge baseline if it lists routes, the matrix, the manifest and the amendment must agree; the existing tests that enumerate them will be updated, not weakened.
12. **The `ListHeldCases` limit is a page size, not a business value** (an integer cap of 200); not a threshold under Constitution section 33.

## 6. Break-by-hand plan (run after the commit that implements each, restore with `git checkout`)

| Break | Expected failing test |
| --- | --- |
| B1 orchestrator calls `StartAnalysis` before routing (hold ignored) | AC-02 provider-call-counter tests for refused, no-policy and media-failed cases |
| B2 orchestrator treats `NO_ACTIVE_POLICY` as `NONE` (AI runs while no policy) | the no-policy case's zero-call test and `StartAnalysis` refusal |
| B3 a provider timeout recorded as a valid result | AC-03 timeout test (status trail contains no `PRELIMINARY_RESULT_READY`) |
| B4 `ValidateStructuredAIOutput` accepts any `schemaVersion` | the unsupported-schema test |
| B5 the `deny` guard removed from `concludeHeldCaseWithResult` (the hold must be `NO_ACTIVE_POLICY`) | the `deny`, policy-named and absent-check refusals |
| B6 the named-reviewer check removed from the command | the other-administrator and system-actor refusals |
| B7 the figure guard removed from the command | the figure refusals |
| B8 A-21 scoping removed (`mediaFailed` as before) | bad-then-good unit and integration tests |
| B9 `ListHeldCases` returns unheld cases (the hold filter removed) | the list integration test |
| B10 a duplicate delivery re-runs without derived operation ids (random ids) | the duplicate-delivery and crash tests |
| B11 `completeHumanReview` allowed for a no-policy case (guard loosened) | the retained refusal test |

Each is recorded with the test name and the failure message in section 8 after it was run.

## 7. Open decisions, hand-offs and proposed amendments

| ID | Item | Owner | Effect |
| --- | --- | --- | --- |
| OD-W2-01, OD-W2-09, OD-W2-12 | Vendor, contract terms, spend ceiling; the AI provider ADR | Founder, counsel | Part 2 only |
| OD-W2-04 | Hazards, thresholds, wording; whether a check that names a policy and says `review` may be concluded by a reviewer | Founder, counsel | Stays refused (D-3) |
| H-Result | The rule that turns an analysis into a recommendation shown to the household | Founder / FIX-HO-007 | An AI result stays at `PRELIMINARY_RESULT_READY` |
| H-Activation | Route `DIAGNOSTIC_CASE_SUBMITTED` to `ai-media` (`EVENT_QUEUE_ROUTES`), the sweep in `apps/worker` knows only `diagnosis.media-uploaded`, the `storage` variables, FFmpeg, a provider, registered version records | Owner (variables, image); engineering | Nothing runs until then |
| H-Ops | A cancel command, the reviewer hand-over, the script for the named engineer, and a state for media that never becomes final | Later requirements | none now |
| H-OPSW-005 | The reviewer screen uses the two routes added here and `GET /manage/diagnostic-reviews` | FIX-OPSW-005 | none now |
| H-DIAG-008 | Deletion must treat a case in `MEDIA_PROCESSING` with a job failure row and a held case | FIX-DIAG-008 | none now |

## 8. As built, tests added, break-by-hand record, completion

### 8.1 As built (deltas from the plan above)

- Built as planned: amendment A-19 to A-22 (first), the hold classification (`safetyHoldOf`), the A-21 scoping of `mediaFailed`, `concludeHeldCaseWithResult` (pure operation, one table row, command, route), `ListHeldCases` (query, route), `GetOrchestrationPlan` (internal read), the orchestrator and its job entry in `apps/ai-worker/src/analysis`, the queue router, the OpenAPI additions and generated client, the runbook and READMEs. **No migration, no system actor (registry stays at 9), no event contract, no Railway variable, no queue route, no new Diagnosis manifest port** (the manifest gained one command, one query and one consumed event name, in amendment order).
- Deltas found while building:
  1. The envelope reader of the media processor was extracted to `apps/ai-worker/src/event-job.ts` and is shared by both job processors (behaviour and log text unchanged, including the media reader's `not a media_uploaded event` issue text; the FIX-DIAG-006 suites still pass).
  2. `createStaticSafetyPolicy` gained `scriptNoActivePolicy()` (additive), because the ai-worker has no dependency on the policy package.
  3. `stepOperationId(base, step)` (a name-based uuid) is new in the domain, and `derived-media.ts` now shares its `uuidFromName`.
  4. A job bound that does not cover every provider call and back-off of one analysis is refused at construction (`assertJobTimeoutCoversAnalysis`), the lesson of FIX-DIAG-006 m2.
  5. **Concurrent deliveries are not prevented, only made safe.** Three simultaneous runs of one event each read the case and may each call the provider; the domain lets one record win and refuses the others (`DIAGNOSIS_IDEMPOTENCY_MISMATCH`, rolled back); their retry reads the finished case and has nothing to drive. One analysis row, one set of events (test). The queue (job id = event id) makes such a race rare; the cost of a race is extra provider calls.
  6. The household's result read serves `CUSTOMER_DECISION`, so the reviewer command also presents the result (second table row `presentResult`, same transaction); the AI path stops at `PRELIMINARY_RESULT_READY` (H-Result).
  7. The `ListHeldCases` route takes no `limit` parameter (the pipeline has no query-parameter support); the read defaults to 100 and its scan is 200 cases.
- Not built, stated: the real adapter and every other port (Part 2); per-call cost in money; publishing an AI result; a state for media that never becomes final; a cancel command; anything switched on in an environment.

### 8.2 Tests added (names are the claims)

| File | What it proves |
| --- | --- |
| `domains/diagnosis-ai/src/domain/state-machines/safety-operations.test.ts` (added) | `safetyHoldOf`; A-21 scoping (bad then good, good then bad, other kind, unfinished, equal time, each failure needs its own replacement); every refusal of the conclusion on pure inputs |
| `domains/diagnosis-ai/src/application/commands/reviewer-result.integration.test.ts` | R-01 to R-11 on PostgreSQL: the result, the household read, one audit row of identifiers, no content in events; `StartAnalysis` still refuses a no-policy case; deny, named non-allow, allow case, escalation, impostors, figures, replay; the held list with versions; the replaced upload; the orchestration plan |
| `apps/ai-worker/src/analysis/orchestrator.integration.test.ts` | a refused, a no-policy and a failed-media case each reach a reviewer through the real commands with the provider counter at zero and the check unchanged; the positive control; twelve bad provider answers never become a result and no case ever reaches `PRELIMINARY_RESULT_READY`; retry; waiting for media; replaced upload; duplicate delivery, crash after each step, derived operation ids, concurrent deliveries; exhaustion; refused envelopes; settings without defaults |
| `apps/ai-worker/src/analysis/analysis.test.ts`, `no-vendor.test.ts` | the versioned envelope; the job bound; no vendor name in source (with a planted-name control) |
| `apps/ai-worker/src/media/media-worker.integration.test.ts` (added) | through a real BullMQ queue and `startAiWorker`: with the orchestrator composed a submitted event reaches a reviewer; without it the job is refused as before |
| `apps/api/src/diagnosis-held.integration.test.ts` | over HTTP: only a reviewer lists; find, route at the listed version, start, conclude; owner, other administrator, figures, bad body, missing key, stale version refused with nothing written; the ordinary completion still refused; the household reads a preliminary, human-written result; a deny ends only in a safety close |
| `apps/api/src/diagnosis-matrix.integration.test.ts`, `api.contract.test.ts` (changed) | 19 routes x 6 actors; the plan read refuses every other actor; the new refusals are published |
| `domains/diagnosis-ai/src/contracts/runbook.test.ts` (added) | the runbook states the list, that the orchestrator is not switched on, the figure-free result and the retained refusals |

### 8.3 Break-by-hand record

Each rule was broken once in the source after the commit, the named tests were run and watched to fail, and the source was restored with `git checkout`.

| Break | Result |
| --- | --- |
| B1 hold ignored (no routing before `StartAnalysis`) | 3 orchestrator integration tests failed (`a case the safety check refused...`, the unfinished-upload test, the duplicate-delivery test), all on the domain's `DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`: the provider counter is not reached because the domain guard answers first |
| B2 `NO_ACTIVE_POLICY` treated as not held | 2 failed (the reach-a-reviewer test, the duplicate-delivery test), same refusal |
| B3 a provider failure not recorded | 2 failed: `timeout: expected 'ANALYZING' to be 'REVIEW_REQUIRED'` and the failure-reason test |
| B4 any schema version accepted | 1 failed: `unknown schema version: expected 'PRELIMINARY_RESULT_READY' to be 'REVIEW_REQUIRED'` |
| B5 refused-case guard removed from the conclusion | unit `a real deny, a named non-allow and an absent check are refused as held` and R-03 failed (`expected a refusal`) |
| B6 named-reviewer check removed | unit `only the named reviewer...` and R-06 failed |
| B7 figure guard removed from the command | R-07 failed (`expected a refusal`) |
| B8 A-21 scoping removed | unit `bad then good...` and `every failed asset needs its own replacement`, and R-10 failed |
| B9 `ListHeldCases` hold filter removed | R-09 and R-10 failed |
| B10 operation ids random | the derived-ids test failed (`start-media: expected <random> to be <derived>`). A first attempt showed the crash and duplicate tests did **not** catch it: the orchestrator also decides from stored state, so the derived ids matter only for the race; the derived-ids test was added for that reason |
| B11 ordinary review may complete a no-policy case with a result | unit `a refused case: RESULT_READY...`, `the ordinary review still cannot complete a no-policy case...` and R-04 failed |

### 8.4 Completion

(The battery result and the CI statement are in the lane report. CI is not run: GitHub Actions is blocked by billing on the account.)

## 9. Review fixes (HIGH review at 13a049b)

| Item | Outcome |
| --- | --- |
| B1 figure guard bypassed | Fixed in `figures-guard.ts`. The string checks run on keys as well as values; a digit is any `\p{Nd}`; any currency symbol (`\p{Sc}`, including full-width) is refused; the money words apply to string values and to a recommendation code; number words match their plurals; `grand`, `bucks` and `buck` are money words. `publishPreliminaryResult` and `createEstimateVersion` share the guard and now also refuse the worker's code; nothing relied on the looser behaviour (the existing suites pass unchanged). **It remains a best-effort filter on prose**: it also refuses some innocent prose ("low airflow", "ones"), and a determined writer can phrase an amount it does not know. R-07, the HTTP test and the guard's unit tests carry every bypass of the review. |
| B2 do-it-yourself outcome | `recommendationCodeViolation` refuses a code whose tokens include `diy` or `yourself` (or `doityourself` written together) with the new `DIAGNOSIS_DIY_OUTCOME_REFUSED`, for the reviewer's code and the worker's. It invents no vocabulary. The runbook says a result may not tell the homeowner to do the repair. The A-14 unit test now sees a recommendation code, and R-07, the HTTP test and the worker publish test cover it. A DIY idea in the scope prose is covered only by the reviewer's duty (the runbook), not by code. |
| M1 `POLICY_UNRESOLVED` is not always "no policy" | Trust & Risk was not changed. The one change is minimal and in `@fixora/platform-policy`: `evaluatePolicy` throws `noActiveVersionError()` (`POLICY_UNRESOLVED` with the closed `details.basis = NO_ACTIVE_VERSION`) only when the source has no active version. A governed placeholder and a resolution fault (ambiguity, moved ancestor) stay a bare `POLICY_UNRESOLVED`. Diagnosis stores a `review` check with no policy only for the basis (`isNoActiveVersion`); anything else is `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE` and refuses the submit and the safety check, storing nothing. **A placeholder version counts as a fault, the safe reading.** Every test that scripted a bare `POLICY_UNRESOLVED` as "no policy" now scripts `noActiveVersionError()`. Tests: platform-policy evaluate and index tests, R-13. |
| M2 no-policy case must wait for media | Fixed: only `REFUSED` routes at once; D-5 reconciled; a test (no-policy with pending media waits, then routes, no provider call). |
| M3 `requiredFactors: 'multi'` | No code change. Recorded as the named pre-beta gate **H-5a** in the requirement and section 7: `concludeHeldCaseWithResult` (`conclude-with-result`), `closeWithSafetyGuidance` (`close-with-safety-guidance`) and `listHeldCases` (`GET /manage/diagnostics/held`) join the H-5a list of FIX-OPSW-001. |
| usage before validation | `readUsage` runs first; a malformed billed answer's units are recorded (test). |
| requirement concurrency line, AC-P2 lease | Corrected; AC-P2-04 added. |
| plan critique item 7 | Corrected (old-event replay). |
| requirement media-never-final line; H-Activation | Corrected; the stranded late-media case is named. |
| `HELD_SCAN` | Handed off by name, H-Scale (requirement and code comment). |
| replacement `deletionStatus` | A replacement must be `ACTIVE`; the test is renamed and tightened, and a deletion-status test added. |
| event-job refusal text | Restored (`wrongEventIssue`). |
| tests added | conclude with pending media (R-12); absent check through R-03; concurrent provider-call count; AC-11 `not-switched-on.test.ts` (no queue route, no deploy or env file names the orchestrator). |
| requirement "not switched on" | Now says the two reviewer routes are live. |
| `stickySafety` and a no-policy case | Commented in `safety-operations.ts` and recorded: a future cancel command cannot cancel a case held for a person (REFUSED reading). |
| consent withdrawal before a send | AC-P2-05 (Part 2 hand-off). |

### 9.1 Break-by-hand record (review fixes)

Each rule was broken once in the source after the commit, the named tests were run and watched to fail, and the source was restored with `git checkout`.

| Break | Result |
| --- | --- |
| B1 keys no longer checked as text in the figure guard | unit `FIX-DIAG-007 review B1: the bypasses are refused` failed (`expected undefined to be 'currency-text'`); R-07 failed (`expected a refusal`, the `$500` key) |
| B2 do-it-yourself codes no longer refused | unit `a recommendation code: figures and do-it-yourself outcomes...` and `and no recommendation can be one...` failed (`DIY_RESOLVED: expected undefined to be 'diy'`); R-07 and the worker publish test (`review, publication and queries`) failed. A first attempt with a `sed` that did not match changed nothing and every test passed, which showed the break had not been applied; it was redone with a script |
| M1 any `POLICY_UNRESOLVED` read as "no policy" | R-13 failed (`expected a refusal`: the bare and the other-basis errors were accepted and stored) |
| M2 a no-policy case routes at once | `review M2: a case held for a person waits for unfinished media...` failed |

## 10. Founder decisions of round 5 (2026-11-06), built from 5ad658d

Recorded first in `docs/execution/wave-2/founder-decisions-needed.md` section 1 and in amendments A-24 to A-27 (A-23 is FIX-HO-005's). No migration, no actor, no event contract, no Railway variable, no new Diagnosis manifest port.

| Decision | Built | Notes |
| --- | --- | --- |
| 1. Reviewer free text: alpha only, release gate | `DiagnosisSettings.approvedReviewerWording` (a governed list of id and version references, never text; empty approves nothing), `reviewerScopeProseAllowed(settings, release)`, `runtime.scopeProseApproved`, and `DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED` (422) on `scope_content` in `ConcludeHeldCaseWithResult` | In the pattern of `assertReleaseSettings` but **not** a start-up refusal: it gates the prose, not the product, so a release composition starts without it and refuses only the prose. No template is written. A code with no prose and the private notes are not gated. Test R-16 goes through `createDiagnosisApplication` with `release: true` (refused with no list, refused with an empty list, a code alone passes, accepted with a governed approval) |
| 2. A policy's `review` is held for a person | `SafetyCheckFacts.outcome`; `safetyHoldOf` returns `NONE`, `HELD_FOR_PERSON` (outcome `review`, with or without a policy) or `REFUSED` (a `deny`, an absent check); the held list gives `SAFETY_POLICY_REVIEW_REQUIRED` for a named review and `NO_ACTIVE_SAFETY_POLICY` for none | `StartAnalysis` is unchanged and still refuses on `allowsResult`, so AI stays off (R-14 asserts it both ways: a policy review is analysed by nobody, a deny is not concluded). `routeHeldCaseToReview` is unchanged. `stickySafety` still reads any non-allow as sticky for cancel |
| 3. Back for more evidence | `completeHumanReview` takes `hold: SafetyHold` (replacing `checkRefused`): `RESULT_READY` is refused for any hold (the result of a held case is the conclusion command), `MORE_EVIDENCE_REQUIRED` is refused only for `REFUSED`; the A-15 escalation refusal still comes first | The governed return limit still applies (`maxEvidenceReturns`; none configured is unroutable, as before, and `OD-DIAG-003-01` stays open). R-15 proves: both kinds of held case go back to `DRAFT`; the stored check rows are identical after; the next submit appends a second check; a deny gives `DIAGNOSIS_CASE_HELD` and an escalated case `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`, each with nothing written. The FIX-DIAG-005 HTTP test that expected `MORE_EVIDENCE_REQUIRED` to be refused for a no-policy case now expects it refused for a deny only (a decision supersedes it) |
| 4. Floor for a written result | `evidenceFloor(assets)` (usable = non-derived, verified, `PROCESSED`, `ACTIVE`; in progress = `PENDING_UPLOAD`, `UPLOADED`, `PROCESSING`); `ConcludeHeldCaseWithResult` is refused with `DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT` (`details.reason` `UPLOAD_IN_PROGRESS` or `NO_USABLE_MEDIA`) after the hold and escalation checks | A failed upload beside good evidence does not block; the held list and the review queue now carry `hold_reasons`, `usable_media_count`, `uploads_in_progress_count` (additive; `HumanReviewQueueEntry`). Runbook line 33 corrected. A floor, not the rule of OD-DIAG-002-02 |

### 10.1 Plan critique

1. **Does decision 2 weaken A-13?** Only for `review`: a `deny` and an absent check are as before. A policy that asks for a person to review is exactly the case a person can now conclude. The reviewer still writes the result and the AI is still off, so the policy's request is honoured, not bypassed.
2. **Is sending a held case back "clearing the check"?** No. Nothing writes or deletes a `safety_checks` row (the table is append-only and R-15 compares the rows); the next submit appends a new one that may differ.
3. **The return limit.** Decision 3 says a reviewer may send it back; the existing limit is a governed safety valve (OD-DIAG-003-01) and was kept rather than removed. If the founder wants returns without a limit, that is a settings change, not code.
4. **The floor counts uploads, not quality.** A processed upload may still be useless; that is the reviewer's judgement and the full rule is OD-DIAG-002-02.
5. **A pending upload blocks even beside good evidence.** The decision says no upload in progress; the reviewer waits or closes. The orchestrator already waits for the same state before routing a held-for-person case.
6. **Scope prose versus the alpha.** The gate keys off the composition's `release` flag, which `apps/api` sets from `APP_ENV`; the internal alpha therefore writes prose and production does not, with no flag store (a founder rule).

### 10.2 Break-by-hand record (round 5)

Each rule was broken once in the source after the commit, the named tests were run and watched to fail, and the source was restored with `git checkout`.

| Break | Result |
| --- | --- |
| D1 the release gate on scope prose removed | R-16 failed (the prose was accepted in a release composition) |
| D2 a policy's `review` read as refused | the `safetyHoldOf` unit test and the conclude-with-policy-review unit test failed; R-14 and R-15 failed |
| D3 a held-for-person case may not go back | the unit test `a case held for a person ... may go back for more evidence` and R-15 failed |
| D3b a refused case may go back (the refusal removed) | the refused-case unit test, `an escalated case and a refused case still cannot go back`, and R-15 failed |
| D4 the evidence floor removed | the unit test `A-27: a result needs a usable asset ...` and R-12 failed |

No break was made for "a stored check is cleared": no operation writes or deletes a check, so R-15 compares the rows instead (identical after the return, a second appended by the next submit).

## 11. Founder decisions of 2026-11-06 and the final review round

Recorded first in `founder-decisions-needed.md` section 1 (round 5 additions) and amendments A-28 to A-31. No migration, actor or event contract; no new Diagnosis manifest port.

| Item | Outcome |
| --- | --- |
| 1. Return count | `GOVERNED_EVIDENCE_RETURNS = 2` in `apps/api/src/composition/diagnosis.ts`, applied through the domain helper `governanceWithEvidenceReturns` (the placeholder governance with the count set; every other value stays the placeholder, so production still refuses it). One composition serves Development, Staging and production. Proved over `composeDiagnosis` itself: a unit test of the options for the three environments, and an integration test in Development and in Staging (a held case goes back twice, the third return is `DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE`). `maxWaitSeconds` stays unset (the other half of OD-DIAG-003-01 is open) |
| 2. Governed code list | `approvedRecommendationCodes` in the settings; `runtime.release` and the list gate `ConcludeHeldCaseWithResult` with `DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`; an absent or empty list approves nothing; the alpha is unchanged; no list is written. `assertReleaseSettings` refuses a list that holds the placeholder code (one line, N4) and a malformed code (a defect) |
| 3. Templates | **The simpler reading.** A release composition refuses all `scope_content` (`DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`, now meaning "no scope content for invited users"); the yes/no setting `approvedReviewerWording` is removed. Approved templates, picked by id and version, are a **named hand-off** (an additive field of the command once counsel supplies one); no shape change was made. The alpha still takes scope prose |
| Scope of the gates | They apply only to a production composition (`release: true`, set by the API from `APP_ENV`); Development, Staging and tests are the alpha |
| N1 | `recommendationCodeViolation` reads the code as letters run together (`DIY`, `YOURSELF`, `SELFREPAIR`, `SELFFIX`): `DIYRESOLVED`, `DIYFIX`, `D_I_Y`, `SELF_REPAIR`, `SELF_FIX`. `contentIsDiy` reads scope prose (keys and values) by words and up to three words joined (`do it yourself`, `a DIY job`, `d i y`); used by the reviewer's scope in the alpha and by `publishPreliminaryResult`. Only the words of A-14; the earlier test code `DIYAN_PART` (a code that merely begins with the letters) is now refused, which is the conservative reading of the compact form |
| N2 | The ambiguous money words (low, high, min, max, rate, range, total) are read in keys only; values and codes read the clear ones (price, cost, fee, dollar, usd, quote, bucks, cent and plurals); `grand` is dropped, so "a few grand" now passes (best-effort, as the header says). `LOW_WATER_PRESSURE`, `HIGH_VOLTAGE_HAZARD`, `REPLACE_RANGE_HOOD`, `CHECK_FLOW_RATE`, `HIGH_PRIORITY`, `gas range igniter`, `unit near Grand Parkway` and `low airflow` pass; `PRICE_LOW` stays refused |
| N5 | Digits are `\p{N}`; a token made only of number words run together (`FIVEHUNDRED`, `TWOTHOUSAND_PLUS`) is a figure, by segmentation, so a real word such as `STONE` or `TENANT` is not. CJK numerals and slang stay best-effort |
| N6 | The orchestrator ends a delivery as `skipped` when a step replayed and the next read shows the same status and version (no failure row, no change); the newer event drives the case. Test: an old event replayed after a return and a resubmit. This corrects plan section 5 item 7 for real |
| N7 | **The header of `safety-check.ts` could not be edited**: the policy-definition snapshot (`contracts/schemas/policy-definitions.json`, ADR-0010 PE-17) hashes the module and freezes it from its first merge to `main`, and a comment change failed `ARCH_POLICY_DEFINITION_SNAPSHOT` in the battery. The edit was reverted. The correction is in the comment of `evaluateSafety`'s error handling in `case-commands.ts`, in amendment the A-20 note, and here: no active version stores a no-policy review; a placeholder version or a resolution fault is a fault and refuses the submit with the retryable `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE`; a placeholder version in an environment is an owner error. The retryable code is kept. Correcting the file itself needs the snapshot's history rule to allow a comment-only change (an architecture decision, not made here) |
| M2 docs | Requirement Primary Flow step 1 and A-19 now say a refused case routes at once and any other held case waits first, and describe the stale-delivery skip |
| M3 | H-5a in section 7 names `concludeHeldCaseWithResult` and `listHeldCases` (above) |

### 11.1 Break-by-hand record (final round)

Each rule was broken once in the source after the commit, the named tests were run and watched to fail, and the source was restored with `git checkout`.

| Break | Result |
| --- | --- |
| E1 the code-list gate removed | R-16 failed (an unlisted code was accepted in a release composition) |
| E2 a release composition accepts scope content | R-16 failed (scope content was accepted) |
| E3 the composition no longer passes the governance (the limit from the real composition) | the options test failed (`development: expected undefined to be 2`) and the integration tests failed in Development and in Staging (the first return was already unroutable) |
| E4 the compact form of a do-it-yourself code not read | the code unit tests, the A-14 unit test, R-07 and R-17 failed |
| E5 (N6) the stale-delivery skip removed | the stale-event test failed (`the orchestrator did not settle the case`: the replayed step looped and would have opened a false failure row) |

## 12. Completion of Part 1

Independent HIGH review at `13a049b` (two blockers, proved by running the real command: a price figure and a DIY code reached the household), re-review at `51dc00c` and final re-review at `83980c0`: nothing blocks merging, and the three decisions of 2026-11-06 held when run with release on. `/security-review` method ran through a subagent on the exact diff at `13a049b` and again up to `83980c0`, because the skill reads the main checkout's branch: nothing at threshold either time. Battery at `83980c0`: all 16 steps exit 0; CI green on the same commit. The commits after it merge `main` and change only this record, the runbook wording and the requirement status.

The requirement is `IN_PROGRESS`, not DONE: Part 2, the real provider adapter, needs OD-W2-01 and an Accepted AI provider ADR.

Hand-offs from the final review:

| ID | Item | When |
| --- | --- | --- |
| F1 | `assertReleaseSettings` should run `recommendationCodeViolation` on every listed code, so a counsel-approved code the guard would refuse (for example `ONE_WAY_VALVE`) fails at start-up, not at use | Before Production |
| F3 | The return count lives only in the API composition; `apps/ai-worker` must receive it when the worker is switched on, or the two processes disagree. Add to H-Activation | At activation |
| F3b | If a newer event is lost and only a stale one is delivered, the case stays in `SUBMITTED` with the stale event skipped; the sweep in `apps/worker` must know the new consumer. Add to H-Activation | At activation |
| F4 | A reviewer has no read of the approved code list (FIX-OPSW-005). `publishPreliminaryResult` is not gated by the list or the scope rule, though it has no production caller (H-Result). `isApprovedRecommendationCode` in `settings.ts` is unused | FIX-OPSW-005; H-Result |
| G-1 | The gates apply only to a production composition, so invited users must only ever be on production | Before the invited beta |

With an empty list a production composition starts but refuses every written result: only a return or a safety close remain until counsel and the founder supply the list and a template shape.

**After merge:** no migration, no new Railway variable, nothing switched on. Smoke on Development and Staging once main CI has finished and the deploy is done.

## 13. Part 2 (the real provider adapter): amendment of 2026-11-09

**Branch:** `req/FIX-DIAG-007-part-2`, worktree `/Users/nawaz/projects/fixora-diag7b`, from `main` `158debb2`. **Binding:** OD-W2-01 decided (Anthropic, `claude-sonnet-5-5`, the founder, 2026-11-09), ADR-0016 (the provider sits behind the adapter; the key is the founder's, sealed; **signed vendor terms meeting FD-14 statement 7 remain the beta entry gate, OD-W2-09: until then only non-customer test media may reach the provider**; the $50 monthly ceiling, OD-W2-12, stands), FD-14 statement 7, Constitution section 11 rule 6, the amendment A-47 (written first). Sections 1 to 12 are Part 1's history and are not changed. Part 2 is **built and merged off**: nothing is switched on in any environment.

### 13.1 Decisions

| ID | Topic | Adopted | Alternatives | AC |
| --- | --- | --- | --- | --- |
| P2-1 | **Merged but off: the selection** | `DIAGNOSIS_AI_PROVIDER` (`none` or `anthropic`, **default `none`**), a new `diagnosisAi` configuration section loaded by every start-up of `fixora-ai-worker` (`apps/ai-worker/src/analysis/real-provider/config.ts`, the pattern of `AUTH_PROVIDER`). `none` composes nothing. With `anthropic`, the key and the three registered version ids are required together and the process refuses to start without them (`ConfigError`, findings name keys, never values). The real adapter is composed only by `resolveAnalysis` in `bootstrap.ts`, and only when the caller asks for analysis **and** the selection names a provider; asking for analysis while the selection is `none` throws, naming an explicit scripted fake while a real one is selected throws (ambiguous), and a real provider without the consent port throws. Every manifest sets `none`. `PRODUCTION_PROVIDER_TERMS_SIGNED = false`: **the real provider is refused in production** (`CONFIG_INVALID` naming OD-W2-09) until a reviewed change flips the constant with the evidence of the signed terms. Development and Staging carry test media only (Part 1 G-1: invited users are only ever on production) | A default of the fake in code (a "fake" in a deployed process is a trap); a flag store (a founder rule); allowing production and relying on the owner not setting the key | AC-P2-01, AC-P2-02 |
| P2-2 | **Which ports get the real adapter** | **`MultimodalReasoningProvider` only** (option A of OD-W2-01: one multimodal provider). `VisionProvider` is that port (images are read by the same model). `TranscriptionProvider` has **no real adapter**: the chosen provider takes no audio, no transcription vendor was chosen, and the media pipeline's `transcription` stays unset; a transcript, when one exists, is sent as text. `ClassifySafetySignal` is not built: the stored safety check decides (invariant 3) and the model never does. `GenerateCustomerExplanation` is not built: the words are counsel's (OD-W2-04). `ModelEvaluationProjection` is a later requirement. The plan's "every other port" is therefore: not built, each for a stated reason, none a gap in this adapter | Build stubs of the other four: unused code for decisions nobody made | AC-P2-01 |
| P2-3 | **Money (AC-P2-03, D-8)** | `real-provider/prices.ts`: a committed price list keyed by model id, each row with its **source** (`docs/01-business/founder-decisions/ai-vendor-evidence-2026-11.md` section 3.1, Anthropic pricing as read 2026-11-07, the same figures as `scripts/ai-bakeoff/prices.json`, which a test compares): `claude-sonnet-5-5` $2 per million input tokens, $10 per million output tokens, **x1.1 for US-only inference** (`inference_geo: us`, which the adapter sends). A model without a sourced row cannot be composed. Cost per call = `ceil((inputTokens x 2 + outputTokens x 10) x 110 / 100)` **micro-US-dollars** (a price per million tokens in USD is the price per token in micro-USD, so no fraction exists until the multiplier, which rounds up: a cost is never understated). The test reproduces the bake-off trial total exactly (13,748 input and 5,184 output tokens: 87,270 micro-USD, the $0.0873 of `RESULTS.md`). The adapter puts `costMicroUsd` on the answer; the orchestrator counts it. Even a malformed answer is billed and counted. A billed call with usage and no cost (the fake, a gap) increments `diagnosis.ai_unpriced_calls`, never counts as free | Cost in the analysis row (a migration, a column nobody asked for); a price from memory | AC-P2-03 |
| P2-4 | **Consent before every send (AC-P2-05)** | The orchestrator takes an optional `consent` (the domain's `MediaConsentPort`) and, when present, re-reads the **case owner's** consents before **each attempt**: media capture always, audio narration also when a transcript would be sent. Anything but `GRANTED` stops the send; a withdrawal records a failure (`PROVIDER_ERROR`, the nearest word of a closed vocabulary that is also an event enum, so no schema change) and the case goes to review, with `diagnosis.ai_sends_blocked{reason=consent}` naming the truth; a consent that cannot be read throws the retryable `AI_CONSENT_UNAVAILABLE` and sends nothing. The consent to AI training and evaluation use is **not** a send condition (FD-14: never training). `GetOrchestrationPlan` gains `owner_user_id` (additive, internal, so the user is read from the stored case and not from a caller). A real provider cannot be composed without the port (P2-1); a scripted fake may omit it because it sends nothing | Check once at `StartAnalysis` (a withdrawal between would be missed); a new failure reason (an event contract change) | AC-P2-05 |
| P2-5 | **What is sent, and what the model may say** | Images (`jpeg`, `png`, `gif`, `webp`) by their **short-lived signed read link** (the worker never downloads or holds the bytes); video and audio objects are not sent (their frames and transcripts are the evidence); transcripts and the household answers as text; at most 20 images and 60,000 characters (engineering bounds, refused beyond). Nothing identifying the case, user or property is sent. The model returns only `outcome`, `confidence`, `hypotheses` and `safetyFindings`; the **adapter** writes `providerKey`, the three registered version ids (from configuration), `propertyContextVersion` and `inputReferences` (exactly the evidence it sent), and sets every finding's `sourceType` to `AI_INFERRED`. A model that names any of those, adds a key, stops early, refuses or answers in anything but one JSON object yields `output: null` (with its usage and cost), which the orchestrator records as `MALFORMED_OUTPUT`; the domain validator stays the strict shape check. The prompt (`real-provider/prompt.ts`) sets no hazard, threshold, vocabulary, price or wording; its SHA-256 is pinned by a test, so an edit forces a new `PromptVersion` record. An image link is fetched by the vendor, so `readLinkSeconds` must cover the whole analysis (new construction check) | Download the bytes and send base64 (the worker holds customer media); let the model name its own version ids | AC-P2-01 |
| P2-6 | **Per-case lease (AC-P2-04)** | `createLock` of `@fixora/platform-queues` (`SET NX PX`, compare-and-delete), key `ai-analysis:<case id>`, taken **before the first attempt and held until the last**, composed by `resolveAnalysis` for a real provider with a lifetime of the job bound (`jobTimeoutMs`, which `assertJobTimeoutCoversAnalysis` already makes cover every attempt). A delivery that meets a held lease throws the retryable `AI_PROVIDER_BUSY` and calls nothing; its retry reads the finished case and skips. Coordination, not correctness (Constitution section 10 item 6): a lost lease costs a call, never a second result (the domain records one analysis). The fake is composed without it so Part 1's race tests keep their meaning | A database advisory lock held across an HTTP call (a connection pinned for seconds) | AC-P2-04 |
| P2-7 | **Failure mapping** | 429 and 5xx are the retryable `AI_PROVIDER_FAILED`; any other 4xx (a rejected key, a request the vendor will never accept) is the non-retryable `AI_PROVIDER_REJECTED` and the orchestrator stops its attempts on a non-retryable error (it would only spend); a transport error or an unreadable body is `AI_PROVIDER_FAILED`; an abort is rethrown and is the timeout. Nothing of the vendor's body, the key or a link is in any thrown error, log or label. Nothing to send (no image, no transcript) is `AI_PROVIDER_NO_INPUT` and no call is made | Retry every 4xx | AC-P2-01 |
| P2-8 | **Environment wiring** | `deploy/railway/development.json` and `staging.json`: `fixora-ai-worker` `variables.DIAGNOSIS_AI_PROVIDER = none` and `sealedVariables = [DIAGNOSIS_ANTHROPIC_API_KEY]`. `scripts/railway/rules.mjs` generalises the Stytch drift rule into `SEALED_SELECTORS` (`AUTH_PROVIDER` and `PUBLIC_AUTH_PROVIDER` at `stytch`, `DIAGNOSIS_AI_PROVIDER` at `anthropic`): the sealed key absent live is `RAILWAY_DRIFT` only while the selector holds its value, so the provider ships off with the key unset. `diagnosisAiSection` joins `SECTION_SOURCES`; `apps/ai-worker/.env.example` names the five keys; the README table row and a section state the owner's steps. The three version ids are variables set at activation (they name records that do not exist yet, A-2) | Put the version ids in the manifest now (ids of nothing) | AC-P2-02 |
| P2-9 | **The $50 ceiling (OD-W2-12) and D-8** | Monitored, never a hard stop, as the Railway budget is. The hook is the counter `diagnosis.ai_cost_micro_usd` (whole micro-USD, no labels): its monthly sum against 50,000,000 is what the progress report reads once the worker's telemetry has an export (H-Ceiling). No in-process total exists: a counter that restarts with the process would understate. `diagnosis.ai_usage_units`, `diagnosis.ai_call_duration` (D-8) are unchanged | An in-process running total with a cut-off (resets on restart, and a hard stop was not decided) | AC-P2-03 |
| P2-10 | **No live call, ever** | Every test of the adapter goes through an injected `fetch`; the shared test config unstubs globals after each test, so the ambient `fetch` is replaced by a tripwire in a `beforeEach` and every test but the tripwire's own asserts it was never called. No key in any file: the tests use `test-key-not-real-0000` (not a vendor key shape), the manifests hold the key's **name** only, and `pnpm secrets:scan` runs in the pre-flight | A recorded-response cassette (a real call to record it) | AC-P2-01 |

### 13.2 Acceptance criteria and proof

| AC | Proof |
| --- | --- |
| AC-P2-01 adapter behind the port, contract tests, no vendor name outside it | `real-provider/anthropic.test.ts` (request shape, answers, 27 cases), `adapter.integration.test.ts` (PostgreSQL, real commands, mocked HTTP); `no-vendor.test.ts` (the vendor is named only in `analysis/real-provider/`, plus two listed tests that name the selector value) |
| AC-P2-02 the ADR is Accepted and OD-W2-01/09/12 are decided | ADR-0016 is on `main` at the base commit with status Proposed in the file; its flip to Accepted is the open pull request `docs/adr-0016-accepted`. OD-W2-01 decided; OD-W2-09 (terms) **not signed**, hence P2-1's production refusal; OD-W2-12 decided ($50) |
| AC-P2-03 cost in money | `prices.test.ts`, `orchestrator.part2.test.ts` (money), the integration test (4,400 micro-USD counted) |
| AC-P2-04 one call per case | `orchestrator.part2.test.ts` (two simultaneous runs, lease released on every path), the integration test (a duplicate delivery racing the first: one fetch, one analysis) |
| AC-P2-05 consent before a send | `orchestrator.part2.test.ts` (withdrawn, narration only with a transcript, withdrawn between attempts, unreadable, owner-only), the integration test (withdrawn: zero fetches, review requested, no analysis) |
| merged off | `not-switched-on.test.ts` (both manifests `none`, no key or version variable, the production constant false), `bootstrap.test.ts` (selection, fail-closed start-up, production refusal), the manifest tests (255) |

### 13.3 Plan critique

1. **A real call by accident.** While writing the first tripwire test the shared config unstubbed the global `fetch` before the test ran, and one test built an adapter with no seam: it reached the real endpoint once with the dummy key `test-key-not-real-0000` and an `example.invalid` link, and was refused (4xx). No real key, customer data or media was involved. The fix is the per-test stub above, and the assertion that fails any test that touches the ambient `fetch`. Recorded because it is the failure P2-10 exists to prevent.
2. **`PROVIDER_ERROR` for a withdrawn consent is imprecise.** The closed reason vocabulary is also the `HUMAN_REVIEW_REQUESTED` event enum; adding a word is a contract change owned by FIX-DIAG-004's events. The telemetry (`diagnosis.ai_sends_blocked`) and the plan carry the truth. A distinct reason is a later amendment (H-P2-Reason).
3. **No version records exist (A-2), so even a switched-on adapter records nothing.** `RecordAIAnalysis` refuses an unknown version as `MALFORMED_OUTPUT` and the case goes to review. This still fails closed; the activation list below says what registers them. The integration test registers fixtures.
4. **The consent port in the worker.** `resolveAnalysis` refuses a real provider without a consent port, but `apps/ai-worker` does not compose Customer & Identity: the activation requirement builds the adapter over `getEffectiveConsent` as `apps/api` does (`createMediaConsentAdapter`).
5. **Prompt content is engineering's baseline, not a reviewed record.** It sets no hazard or wording, but a `PromptVersion` is a reviewed record (A-2): the registration step (hash `37040bff…`) is where the founder or counsel's review sits.
6. **Vendor-side retention is a contract term, not code.** The adapter sends the minimum; the 30-day cap and no-training terms (FD-14 statement 7) are what OD-W2-09 signs. Until then the production refusal holds.

### 13.4 Break-by-hand record

Each rule was broken once in the source, the whole `apps/ai-worker` unit suite was run and watched to fail, and the source was restored.

| Break | Result |
| --- | --- |
| B1 consent never read | 7 tests failed (granted control, withdrawn, narration, between attempts, unreadable, not-granted view, owner) |
| B2 lease skipped | 2 failed (two simultaneous runs; a held lease refuses before any call) |
| B3 keys the model may not say are allowed | 4 failed (extra key, version id, provider key, input references) |
| B4 production refusal removed | 2 failed (config, start-up) |
| B5 every object sent as an image | 3 failed (video not sent, the filled answer, nothing to send) |
| B6 cost rounded down | 1 failed (the bake-off total and the round-up cases) |
| B7 a non-retryable error is retried | 1 failed |
| B8 asking for analysis with provider `none` is allowed | 1 failed |

### 13.5 Hand-offs and the owner's merge cue

| ID | Item | When |
| --- | --- | --- |
| H-Activation (extended) | Route `DIAGNOSTIC_CASE_SUBMITTED` to `ai-media`; give the worker the `storage` variables and FFmpeg; compose `media` in `main.ts` with `analysis: { settings, consent }` where `consent` is the Customer & Identity adapter; register the `ModelVersion` (`anthropic`, `claude-sonnet-5-5`), `PromptVersion` (checksum above) and `RuleVersion` records and set the three `DIAGNOSIS_AI_*_VERSION_ID` variables; the return count (F3) | At activation |
| H-Ceiling | Export the worker's telemetry so the monthly sum of `diagnosis.ai_cost_micro_usd` reaches the progress report beside Railway's spend | Before the key is set |
| H-P2-Reason | A distinct closed failure reason for a withdrawn consent (an event-enum change) | When events next change |
| H-P2-Terms | Signed vendor terms (OD-W2-09), then a reviewed flip of `PRODUCTION_PROVIDER_TERMS_SIGNED` | Before the invited beta |

**Merge cue, per environment (owner).** Merging changes nothing in any environment (`DIAGNOSIS_AI_PROVIDER` is `none`). To switch the provider on in **Development** or **Staging** (test media only), after H-Activation: (1) in Railway, on `fixora-ai-worker` of that environment, create the **sealed** variable `DIAGNOSIS_ANTHROPIC_API_KEY` (the founder's key for that environment, never the bake-off key); (2) set the three non-secret `DIAGNOSIS_AI_*_VERSION_ID` variables to the registered record ids; (3) change `DIAGNOSIS_AI_PROVIDER` from `none` to `anthropic` in that environment's manifest (one line), merge, and `apply`; `verify` then reports the key as drift if step 1 was missed. To switch **off**: set it back to `none`. **Production stays refused** until OD-W2-09 is signed and `PRODUCTION_PROVIDER_TERMS_SIGNED` is flipped in a reviewed change.
