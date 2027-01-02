# FIX-DIAG-003 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-003.md` (Diagnosis & AI: state-machine and invariant enforcement; Wave 2, sequence 02 of 12, P0; owner `diagnosis-ai`). Prompt: `docs/prompts/wave-2/FIX-DIAG-003_CLAUDE_PROMPT.md`. Review tier STANDARD.
**Branch and PR:** `req/FIX-DIAG-003-diagnosis-state-machine`, worktree `/Users/nawaz/projects/fixora-diag003`, stacked on `req/FIX-DIAG-001-diagnosis-foundation` (PR #196); draft pull request with that branch as its base. Test database `fixora_test_diag003`, Redis database 13.
**Early start:** lane A, approved 2026-11-03. Wave 1 merges come first; this lane pauses first.
**Binding:** FIX-DIAG-001 record (D-1 status set, D-9 review states, D-14 operation ids, D-18 errors, D-19 repository pattern, section 7a follow-ups); domain specification sections 5, 6, 13, 17; ADR-0010 to ADR-0012; OD-W2-04 open (no safety rule, review threshold or DIY rule is written here); OD-DIAG-003-01 open (governed placeholder).

## 1. Scope and shape

Pure operations over the FIX-DIAG-001 aggregates, in `src/domain/state-machines/`, plus one thin application service (`src/application/`) that runs an operation inside the caller's transaction with an operation id and a compare-and-set save. The layer follows FIX-HOME-003 and FIX-RISK-003: an operation is a pure, synchronous function (no clock, no id generation, no I/O) that returns the next state and a transition record, or throws a stable `AppError`; the repository `save*` methods stay the only writers. Migration: none (D-11).

## 2. Transition table: `DiagnosticCase`

One row per (from, operation, to). A row marked "fallback" is the same operation reaching `REVIEW_REQUIRED` because a guard failed (fail closed). `CANCELLED` and `CLOSED` are terminal: no operation leaves them. Any (state, operation) pair not in this table is refused `DIAGNOSIS_INVALID_STATE_TRANSITION`.

| From                       | Operation              | To                         | Guard                                                                                                                                                                                               |
| -------------------------- | ---------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DRAFT`                    | `submitCase`           | `SUBMITTED`                | none beyond the state (G-0)                                                                                                                                                                         |
| `SUBMITTED`                | `startMediaProcessing` | `MEDIA_PROCESSING`         | none                                                                                                                                                                                                |
| `MEDIA_PROCESSING`         | `startAnalysis`        | `ANALYZING`                | exclusive: case version compare-and-set                                                                                                                                                             |
| `ANALYZING`                | `applyAnalysisResult`  | `PRELIMINARY_RESULT_READY` | outcome `RESULT_READY`; G-1 to G-4 hold                                                                                                                                                             |
| `ANALYZING`                | `applyAnalysisResult`  | `DRAFT`                    | outcome `MORE_EVIDENCE_REQUIRED`; G-5 allows a return                                                                                                                                               |
| `ANALYZING`                | `applyAnalysisResult`  | `REVIEW_REQUIRED`          | fallback: outcomes `HUMAN_REVIEW_REQUIRED`, `SAFETY_ESCALATION`, `UNSUPPORTED`; or `RESULT_READY` with a failed guard; or `MORE_EVIDENCE_REQUIRED` with an escalation recorded or no return allowed |
| `ANALYZING`                | `applyAnalysisFailure` | `REVIEW_REQUIRED`          | timeout, provider error, malformed or unstructured output; no analysis is recorded                                                                                                                  |
| `REVIEW_REQUIRED`          | `startHumanReview`     | `REVIEWING`                | exclusive; open review is `REQUESTED`; reviewer named                                                                                                                                               |
| `REVIEWING`                | `completeHumanReview`  | `PRELIMINARY_RESULT_READY` | exclusive; review outcome `RESULT_READY`; G-3 (G-4 does not apply: the human review is the fail-closed destination)                                                                                 |
| `REVIEWING`                | `completeHumanReview`  | `DRAFT`                    | exclusive; review outcome `MORE_EVIDENCE_REQUIRED`; G-5 allows a return                                                                                                                             |
| `PRELIMINARY_RESULT_READY` | `presentResult`        | `CUSTOMER_DECISION`        | none                                                                                                                                                                                                |
| `CUSTOMER_DECISION`        | `closeCase`            | `CLOSED`                   | none                                                                                                                                                                                                |
| `DRAFT`                    | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                                                |
| `SUBMITTED`                | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                                                |
| `MEDIA_PROCESSING`         | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                                                |
| `ANALYZING`                | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                                                |
| `REVIEW_REQUIRED`          | `cancelCase`           | `CANCELLED`                | none; an open review stays open (D-8)                                                                                                                                                               |
| `REVIEWING`                | `cancelCase`           | `CANCELLED`                | none; an open review stays open (D-8)                                                                                                                                                               |
| `PRELIMINARY_RESULT_READY` | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                                                |
| `CUSTOMER_DECISION`        | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                                                |

`completeHumanReview` with any other review outcome, or with `MORE_EVIDENCE_REQUIRED` when G-5 allows no return, is refused `DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE` (D-5); with `RESULT_READY` on an escalated case, `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE` (D-4). Both write nothing.

Review (`HumanReview`): `REQUESTED` to `IN_PROGRESS` by `startHumanReview`, `IN_PROGRESS` to `COMPLETED` by `completeHumanReview`; `COMPLETED` is terminal (D-10). The command layer creates the `REQUESTED` review (repository `createReview`) when the case enters `REVIEW_REQUIRED`; the transition record says so (`reviewRequested`).

Estimate version: no transition; `NON_FINAL` is its only finality (D-9).

The table lives once in code (`CASE_TRANSITIONS`); a test reads this section and compares the (from, operation, to) triples (AC-7).

## 3. Guards

- G-0 `submitCase`: no completeness rule (intake, media count and limits are OD-W2-02 and FIX-DIAG-002's validators).
- G-1 the analysis belongs to the case and its outcome is a closed outcome; otherwise `DIAGNOSIS_RECORD_MISMATCH` (the same code covers a review of another case).
- G-2 a `RESULT_READY` analysis carrying a safety finding falls back to `REVIEW_REQUIRED` (a finding with a result is contradictory; fail closed).
- G-3 a safety escalation recorded on the case (any earlier analysis with outcome `SAFETY_ESCALATION`, or the one being applied) is sticky: no analysis result and no review result moves the case to `PRELIMINARY_RESULT_READY`. Who may clear one is OD-W2-04 (D-4).
- G-4 the safety policy input (review fix 3): `RESULT_READY` needs a `SafetyPolicyRef` with name, version and the explicit boolean `allowsResult`. `null` means no active safety policy and `allowsResult: false` means the policy does not permit a result; both fall back to `REVIEW_REQUIRED` (reasons `NO_ACTIVE_SAFETY_POLICY`, `SAFETY_POLICY_BLOCKS_RESULT`). The mapping from a Trust & Risk decision to `allowsResult` is FIX-DIAG-002's and OD-W2-04's; only an explicit `true` permits a result. No decision vocabulary is invented.
- G-6 (review fix 1) the applied analysis is bound to the current run: it is the newest analysis of the case and was recorded at or after the case entered `ANALYZING`; otherwise `DIAGNOSIS_ANALYSIS_STALE`. A stale `MORE_EVIDENCE_REQUIRED` cannot loop a case back to capture, and an old `RESULT_READY` cannot be re-applied. A case with a recorded escalation never returns to capture on an analysis: it goes to review. Clock note: `statusChangedAt` is the database time and `recordedAt` the caller's, so a skewed caller clock fails closed (refused as stale) rather than open.
- G-5 more-evidence returns: the count is earlier analyses with outcome `MORE_EVIDENCE_REQUIRED` plus completed reviews with that outcome, derived from records (no new column). The limit is the governed setting `maxEvidenceReturns` (OD-DIAG-003-01), placeholder `null` = unset, "not for release". Unset, or count at or over the limit, means no return.

## 4. Decisions (recommended option adopted inside the delegated boundary)

| #    | Decision                                            | Adopted                                                                                                                                                                                                                                                            | Alternatives                          | What adopting it permits                                           |
| ---- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------ |
| D-1  | Where capture is                                    | `DRAFT` (intake and media are added there; `submitCase` leaves it)                                                                                                                                                                                                 | a new `NEEDS_EVIDENCE` state          | no new state, so no migration and no A-1 widening                  |
| D-2  | Provider failure, timeout, malformed output         | route to `REVIEW_REQUIRED`, record no analysis (FIX-DIAG-001 invariant 2 forbids a version-less analysis)                                                                                                                                                          | stay in `ANALYZING`                   | a case cannot hang on a dead provider; never a result              |
| D-3  | Malformed output                                    | `classifyProviderOutput(raw: unknown)` accepts only an object whose `outcome` is a closed outcome, else `MALFORMED_OUTPUT`; operations take validated records only                                                                                                 | operation accepts raw JSON            | invariant 4                                                        |
| D-4  | Safety escalation                                   | sticky; cleared by no analysis and no review result in Wave 2; who may clear it is OD-W2-04                                                                                                                                                                        | let a human review clear it           | fails closed; a reviewer can still cancel or ask for more evidence |
| D-5  | Review outcomes                                     | a review completes `RESULT_READY` or `MORE_EVIDENCE_REQUIRED` only; the other three are refused as unroutable until OD-W2-04 and A-1 decide where they lead                                                                                                        | route them to `CLOSED`                | no invented routing; the case stays `REVIEWING`                    |
| D-6  | Next state after `SAFETY_ESCALATION` (follow-up 7a) | `REVIEW_REQUIRED`; therefore `ESCALATED` is not reachable in Wave 2                                                                                                                                                                                                | `ESCALATED`                           | no state outside D-1's `CHECK`                                     |
| D-7  | `SERVICE_REQUESTED`, `DIY_RESOLVED`, `ESCALATED`    | none reachable. `SERVICE_REQUESTED` is Wave 4; `DIY_RESOLVED` needs DIY rules (OD-W2-04); `ESCALATED` needs an owner and a destination (A-1). They are absent from `CASE_STATUSES` and the database `CHECK`; a test holds that no table row reaches or leaves them | add them now                          | a later requirement widens by expand migration and a table row     |
| D-8  | Cancel with an open review                          | allowed; the record carries `openReviewId` so the command layer decides (a review has no `CANCELLED`)                                                                                                                                                              | refuse the cancel; add a review state | proposed amendment A-4                                             |
| D-9  | Estimate finality                                   | no operation sets finality; `guardEstimateVersionInput` refuses a `finality` other than `NON_FINAL` with `DIAGNOSIS_ESTIMATE_FINALITY_REFUSED` (invariant 5); the database `CHECK` already refuses it                                                              | none                                  | defense in depth                                                   |
| D-10 | Completed review immutable (follow-up 7a)           | `saveReview` updates only `WHERE status <> 'COMPLETED'`; a change to a completed review is `DIAGNOSIS_REVIEW_COMPLETED` and writes nothing                                                                                                                         | database trigger                      | no migration                                                       |
| D-11 | Migration                                           | none: guards are code plus one SQL predicate; a trigger on `human_reviews` is defense in depth left to a later migration                                                                                                                                           | add `0022`                            | PostgreSQL 18 run not needed                                       |
| D-12 | Idempotency                                         | the service records `(caseId, operationId)` in `case_operations`; a repeat returns the current state with `replayed: true`; the operations themselves are pure                                                                                                     | derive from state alone               | a retried command is safe (specification section 13)               |
| D-13 | Concurrency                                         | compare-and-set on the case version for every transition; review transitions also on the review version, review first then case, in one transaction                                                                                                                | row lock                              | exactly one wins; the loser gets `VERSION_CONFLICT`                |
| D-14 | Observability                                       | counter `diagnosis.case_transition`, labels `operation`, `from`, `to`, `result` (`applied`, `replayed`, `refused`); closed values only                                                                                                                             | none                                  | no id or text in a label                                           |
| D-15 | Errors                                              | stable codes in `diagnosis-errors.ts`, owner `FIX-DIAG-003`; fixed messages, no `details` with ids or text                                                                                                                                                         | reuse                                 | the command layer lists them in the API contract                   |
| D-16 | Wait-time surfacing (OD-DIAG-003-01)                | setting only: `maxWaitSeconds` placeholder `null` in `GOVERNED_SETTINGS`; surfacing is a later job (`listCasesByStatus` already serves it)                                                                                                                         | build a job                           | named open, not invented                                           |

### Review fixes (independent review at c269721)

| #    | Decision                           | Adopted                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-17 | Bind a result to the run           | G-6 above, plus the escalated-MORE_EVIDENCE rule                                                                                                                                                                                                                                                                                                                                                                     |
| D-18 | Replay compares the stored command | `getOperationCommand` on the case repository; a different operation under the same id is `DIAGNOSIS_IDEMPOTENCY_MISMATCH`. Only the operation name is stored, so a payload difference is not detected (a payload hash would need a column; not added). CONTRACT for FIX-DIAG-002: the service records the operation id before applying, so a caller that catches a refusal from `run` MUST roll back its transaction |
| D-19 | Safety policy is explicit          | `allowsResult` (G-4)                                                                                                                                                                                                                                                                                                                                                                                                 |
| D-20 | Pure operations are service-only   | documented in `case-operations.ts`, the service and the README; `contracts/public.ts` exports none (the contract test holds the list). Chosen over making them module-private because the unit tests drive them directly                                                                                                                                                                                             |
| D-21 | Failure reason kept                | `failureReason` on the transition record. Retry of a failed or timed-out analysis belongs to the job layer (FIX-DIAG-005 and later): this domain only routes the case to review and records why                                                                                                                                                                                                                      |
| D-22 | Review creation                    | the service creates the `REQUESTED` review in the same transaction when a transition enters `REVIEW_REQUIRED` (reusing an open one if present), because the atomicity is the point and it adds no command surface; FIX-DIAG-002 receives it as `review`                                                                                                                                                              |
| D-23 | Reviewer queue                     | `listReviewsByStatus` leaves out reviews of `CANCELLED` cases (the review row stays, D-8)                                                                                                                                                                                                                                                                                                                            |
| D-24 | Release gate                       | `assertReleaseSettings` refuses `maxEvidenceReturns: null`; `release-gate.test.ts` fails if non-test source names `GOVERNED_SETTINGS_PLACEHOLDER` or composes the service without calling it                                                                                                                                                                                                                         |

### RELEASE BLOCKER carried to OD-W2-04

An escalated case cannot be concluded by any actor in this release: no analysis or review result clears a recorded escalation (D-4), a review cannot complete with `SAFETY_ESCALATION`, `HUMAN_REVIEW_REQUIRED` or `UNSUPPORTED` (D-5), and `ESCALATED` is not reachable (D-7); only cancel ends it. What concluding means (a safety-guidance close, a referral, who may clear an escalation) is the founder's and counsel's decision under OD-W2-04 (`docs/execution/wave-2/founder-decisions-needed.md`). Also under OD-W2-04: the specification's `EscalateSafety` and `RequestHumanReview` commands have no operation in this requirement, so a policy-triggered or human-triggered escalation cannot be recorded; escalation is recorded only by a provider analysis with outcome `SAFETY_ESCALATION`.

## 5. Files

| Area        | Files                                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operations  | `src/domain/state-machines/{transitions,case-operations,review-operations,analysis-input,estimate-guard,settings,metrics,operation-support}.ts` and tests beside them |
| Errors      | `src/domain/errors/diagnosis-errors.ts` (added codes)                                                                                                                 |
| Application | `src/application/commands/transition-service.ts` and its integration test                                                                                             |
| Repository  | `review-repository.ts` (`saveReview` guard, `listReviewsForCase`), interface in `model.ts`                                                                            |
| Package     | `package.json` (`@fixora/platform-observability` moves from dev to runtime dependencies), `pnpm-lock.yaml`, README section                                            |

Shared-file ownership: nothing a Wave 1 lane owns. The lockfile line for the dependency move is the one shared file.

## 6. Acceptance criteria mapped to tests

| Criterion                                                                     | Test                                                                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Every legal transition implemented once and tested                            | `case-operations.test.ts`, table-driven over `CASE_TRANSITIONS`                                                          |
| Every illegal (state, operation) pair refused with a stable code and no write | property test over `CASE_STATUSES x CASE_OPERATIONS`; integration: a refused transition leaves row and version unchanged |
| Provider failure or malformed output never reaches `PRELIMINARY_RESULT_READY` | `analysis-input.test.ts`, `case-operations.test.ts`                                                                      |
| A safety escalation cannot be cleared                                         | `case-operations.test.ts`, G-3 cases                                                                                     |
| Two concurrent `StartAnalysis` start one                                      | `transition-service.integration.test.ts` (PostgreSQL)                                                                    |
| An estimate version cannot be set final                                       | `estimate-guard.test.ts`; repository integration                                                                         |
| The plan table matches the code                                               | `plan-table.test.ts` reads section 2 and `CASE_TRANSITIONS`                                                              |
| Stale version refused with the conflict code                                  | integration                                                                                                              |

## 7. Plan critique (fresh pass before code)

1. Routing a failed provider call to `REVIEW_REQUIRED` contradicts a literal reading of "leaves the case unchanged". Kept: recorded facts are unchanged and no result is produced; staying in `ANALYZING` forever is the worse failure (D-2).
2. G-2 is not in the specification. It is the fail-closed reading of "safety may deterministically block routing", adds no threshold or code and is removable. Kept.
3. A sticky escalation derived from analyses would unstick if an analysis were deleted. Analyses are append-only and undeletable (FIX-DIAG-001 D-5). Kept; a later case flag would replace the derivation.
4. D-5 leaves a reviewer unable to conclude a safety case except by cancelling. A real operational gap, surfaced under OD-W2-04 instead of guessed.
5. With the placeholder, a `MORE_EVIDENCE_REQUIRED` outcome always goes to review. Acceptable: not for release; the founder value only changes a setting.
6. `listReviewsForCase` is an additive read on the FIX-DIAG-001 repository.
7. The observability dependency move changes the lockfile; low risk.

## 8. Open decisions and proposed amendments

| ID             | Decision                                                                                                | Owner            | Effect here                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| OD-W2-04       | safety rules, who may clear an escalation, DIY rules, routing of safety and unsupported review outcomes | Founder, counsel | D-4, D-5, D-7 stay refused or unreachable                                          |
| OD-DIAG-003-01 | maximum evidence returns; maximum time in a state                                                       | Founder          | `maxEvidenceReturns` and `maxWaitSeconds` placeholders `null`; surfacing not built |

Proposed amendments (specifications untouched): A-1 (existing) the case status set; A-3 a review outcome set narrower than the analysis outcome set; A-4 a review `CANCELLED` state.

## 9. As built (deltas from the plan above)

- Files as section 5. Operations: `case-operations.ts` (`submitCase`, `startMediaProcessing`, `startAnalysis`, `applyAnalysisResult`, `applyAnalysisFailure`, `presentResult`, `closeCase`, `cancelCase`), `review-operations.ts` (`startHumanReview`, `completeHumanReview`), `analysis-input.ts` (`classifyProviderOutput`), `estimate-guard.ts`, `settings.ts`, `metrics.ts`, `transitions.ts`; service `src/application/commands/transition-service.ts`.
- Error codes (owner `FIX-DIAG-003`): `DIAGNOSIS_INVALID_STATE_TRANSITION` (409, details `from`, `operation`), `DIAGNOSIS_RECORD_MISMATCH` (422), `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE` (422), `DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE` (422), `DIAGNOSIS_REVIEW_COMPLETED` (409), `DIAGNOSIS_ESTIMATE_FINALITY_REFUSED` (422). A stale version is the platform `VERSION_CONFLICT`.
- `DIAGNOSIS_TRANSITION_ERRORS` is a separate list from `DIAGNOSIS_ERRORS` (the FIX-DIAG-001 test pins that list to its owner).
- A refusal rolls back the caller's transaction, so the operation id is not kept and a corrected retry may reuse it; a caller that catches a refusal must roll back (D-18).
- Not done by design: progress report edit, manifest change, migration, API routes, events.

## 10. Completion evidence

Written at the end of implementation (2026-11-04), on this branch, for PR #199. FIX-DIAG-001 (#196) has merged and `origin/main` is merged into this branch. This branch sets no row of the progress report: DONE there means merged to `main`, and the post-merge reconciliation sets the row. The requirement file is marked DONE here as the completion step, as FIX-HOME-004's was, with the boxes ticked that this record proves.

### 10.1 What was built

- **Operations** (`domains/diagnosis-ai/src/domain/state-machines`): the transition table `transitions.ts`; pure case operations (`submitCase`, `startMediaProcessing`, `startAnalysis`, `applyAnalysisResult`, `applyAnalysisFailure`, `presentResult`, `closeCase`, `cancelCase`) and review operations (`startHumanReview`, `completeHumanReview`); `classifyProviderOutput`; the estimate finality guard; the governed settings and their release gate; the transition counter.
- **Service** (`application/commands/transition-service.ts`): one operation per transaction, compare-and-set on the case version (and the review version), the operation id recorded in `case_operations`, the `REQUESTED` review created in the same transaction as entry to `REVIEW_REQUIRED`.
- **Errors:** six stable codes owned by `FIX-DIAG-003`; a stale version is the platform `VERSION_CONFLICT`.
- **Repositories:** `saveReview` refuses a change to a completed review; `listReviewsForCase`; the reviewer queue leaves out reviews of cancelled cases.
- No migration, no routes, no events, no manifest change, no new variable. Nothing is exposed: the pure operations are not in `contracts/public.ts`.

### 10.2 Battery (branch head `94d8ae4`, 2026-11-04)

Logs are kept in the lead's scratchpad `diag003-battery` directory. Every step exited 0.

| Check                          | Result                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------- |
| `pnpm lint`                    | 82 tasks                                                                                     |
| `pnpm format:check`            | all files use Prettier style                                                                 |
| `pnpm typecheck`               | 80 tasks                                                                                     |
| `pnpm build`                   | 53 tasks                                                                                     |
| Browser bundle and geography   | 5 web clients, 97 files, 0 findings; geography 64 files, 0 findings                          |
| Contracts, events, db validate | 64 operations; 27 registered event contracts; db validation 54 tasks                         |
| Planning docs                  | OK (69 files)                                                                                |
| Architecture                   | 27 passed                                                                                    |
| Unit                           | root `node:test` 1,293 pass, 0 fail; 63 Turbo tasks; Diagnosis 188 (11 files)                |
| Contract                       | 35 tasks; Diagnosis 3, API 5                                                                 |
| Integration, local PostgreSQL  | 42 of 42 tasks, 1,247 tests passed; Diagnosis 64 (8 files)                                   |
| Integration, PostgreSQL 18     | 42 of 42 tasks, 1,247 tests passed; Diagnosis 64 (8 files)                                   |
| Recovery drill                 | 9 of 9                                                                                       |

### 10.3 Acceptance criteria to proof

| Criterion                                                                    | Proof                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every legal transition implemented once and tested                           | `case-operations.test.ts`, `review-operations.test.ts`, `transitions.test.ts`, table-driven over `CASE_TRANSITIONS`                                    |
| Every illegal pair refused with a stable code and no write                   | Property test over `CASE_STATUSES x CASE_OPERATIONS`; integration "an illegal transition writes nothing, not even the operation id"                     |
| Provider failure or malformed output never reaches `PRELIMINARY_RESULT_READY` | `analysis-input.test.ts`, `case-operations.test.ts`; integration "a provider failure leaves no analysis and routes to review, never to a result"        |
| A safety escalation cannot be cleared by any analysis result                 | G-3 cases in `case-operations.test.ts`; integration "a safety escalation is not cleared by a later model result or a review result"                     |
| Two concurrent `StartAnalysis` start one                                     | Integration "two concurrent StartAnalysis calls start one analysis (AC-5)", and the same operation id; review start and completion exclusive           |
| An estimate version cannot be set final                                      | `estimate-guard.test.ts`; repository integration; the database `CHECK`                                                                                |
| The plan table matches the code                                              | `plan-table.test.ts` reads section 2 and `CASE_TRANSITIONS`                                                                                            |
| Stale version refused with the conflict code                                 | Integration "a stale version is VERSION_CONFLICT with the current version, and writes nothing"                                                         |

Also covered: replay with the same operation id returns the current case and applies nothing; the same id for a different operation is `DIAGNOSIS_IDEMPOTENCY_MISMATCH`; the counter carries operation, from, to and result and no identifier; the release gate (`release-gate.test.ts`).

### 10.4 Review record

An independent STANDARD review ran at `c269721`: approve with fixes. The eight items (decisions D-17 to D-24) are closed at `a84c36f`.

- **What was not proven by mutation.** The fixes were not reverted to watch their tests fail, apart from the release gate: a planted violation (non-test source naming the placeholder) made `release-gate.test.ts` fail, as intended. The other seven fix tests have been seen passing only.
- `/security-review` did not run; its box is not ticked.

### 10.5 Open limitations and decisions, stated plainly

- **RELEASE BLOCKER (OD-W2-04).** An escalated case cannot be concluded by any actor. No analysis or review result clears a recorded escalation, a review cannot complete with `SAFETY_ESCALATION`, `HUMAN_REVIEW_REQUIRED` or `UNSUPPORTED`, and `ESCALATED` is not reachable; only cancel ends it. What concluding means is the founder's and counsel's decision under OD-W2-04.
- **Safety placeholders are not for release.** `maxEvidenceReturns` and `maxWaitSeconds` are `null` (OD-DIAG-003-01). `assertReleaseSettings` refuses the placeholder and `release-gate.test.ts` enforces that nothing composes the service without it.
- **No operation yet for `EscalateSafety` and `RequestHumanReview`.** A policy-triggered or human-triggered escalation cannot be recorded; only a provider analysis with outcome `SAFETY_ESCALATION` records one.
- **Freshness check.** An analysis must be the newest and recorded at or after the case entered `ANALYZING`. It compares the caller's `recordedAt` with the database clock and fails closed on skew: a skewed caller clock is refused as stale.
- **Replay compares the operation name only, not the payload.** A different payload under the same id and operation is not detected (D-18).
- **No migration, no routes, so nothing is exposed.** A caller that catches a refusal from the service must roll back its transaction (D-18).

### 10.6 Lifecycle and after merge

- **Lifecycle.** The requirement file is marked DONE on this branch, with the proven boxes ticked; the progress report is not edited here, and its DONE comes after merge through reconciliation.
- **After merge.** No migration and no new Railway variables. The smoke check must pass on Development and Staging.

## Security review by hand, 2027-01-01

The code on `main` at `929c2453a` was reviewed by hand. This was not a run of the `/security-review`
command, and no box is ticked for it. The scope and its code were read. Illegal moves, late results
and concurrent reviewers were tried against the running application. No finding of medium severity
or higher.
