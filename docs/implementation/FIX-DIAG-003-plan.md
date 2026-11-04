# FIX-DIAG-003 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-003.md` (Diagnosis & AI: state-machine and invariant enforcement; Wave 2, sequence 02 of 12, P0; owner `diagnosis-ai`). Prompt: `docs/prompts/wave-2/FIX-DIAG-003_CLAUDE_PROMPT.md`. Review tier STANDARD.
**Branch and PR:** `req/FIX-DIAG-003-diagnosis-state-machine`, worktree `/Users/nawaz/projects/fixora-diag003`, stacked on `req/FIX-DIAG-001-diagnosis-foundation` (PR #196); draft pull request with that branch as its base. Test database `fixora_test_diag003`, Redis database 13.
**Early start:** lane A, approved 2026-11-03. Wave 1 merges come first; this lane pauses first.
**Binding:** FIX-DIAG-001 record (D-1 status set, D-9 review states, D-14 operation ids, D-18 errors, D-19 repository pattern, section 7a follow-ups); domain specification sections 5, 6, 13, 17; ADR-0010 to ADR-0012; OD-W2-04 open (no safety rule, review threshold or DIY rule is written here); OD-DIAG-003-01 open (governed placeholder).

## 1. Scope and shape

Pure operations over the FIX-DIAG-001 aggregates, in `src/domain/state-machines/`, plus one thin application service (`src/application/`) that runs an operation inside the caller's transaction with an operation id and a compare-and-set save. The layer follows FIX-HOME-003 and FIX-RISK-003: an operation is a pure, synchronous function (no clock, no id generation, no I/O) that returns the next state and a transition record, or throws a stable `AppError`; the repository `save*` methods stay the only writers. Migration: none (D-11).

## 2. Transition table: `DiagnosticCase`

One row per (from, operation, to). A row marked "fallback" is the same operation reaching `REVIEW_REQUIRED` because a guard failed (fail closed). `CANCELLED` and `CLOSED` are terminal: no operation leaves them. Any (state, operation) pair not in this table is refused `DIAGNOSIS_INVALID_STATE_TRANSITION`.

| From                       | Operation              | To                         | Guard                                                                                                                                                                     |
| -------------------------- | ---------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DRAFT`                    | `submitCase`           | `SUBMITTED`                | none beyond the state (G-0)                                                                                                                                               |
| `SUBMITTED`                | `startMediaProcessing` | `MEDIA_PROCESSING`         | none                                                                                                                                                                      |
| `MEDIA_PROCESSING`         | `startAnalysis`        | `ANALYZING`                | exclusive: case version compare-and-set                                                                                                                                   |
| `ANALYZING`                | `applyAnalysisResult`  | `PRELIMINARY_RESULT_READY` | outcome `RESULT_READY`; G-1 to G-4 hold                                                                                                                                   |
| `ANALYZING`                | `applyAnalysisResult`  | `DRAFT`                    | outcome `MORE_EVIDENCE_REQUIRED`; G-5 allows a return                                                                                                                     |
| `ANALYZING`                | `applyAnalysisResult`  | `REVIEW_REQUIRED`          | fallback: outcomes `HUMAN_REVIEW_REQUIRED`, `SAFETY_ESCALATION`, `UNSUPPORTED`; or `RESULT_READY` with a failed guard; or `MORE_EVIDENCE_REQUIRED` with no return allowed |
| `ANALYZING`                | `applyAnalysisFailure` | `REVIEW_REQUIRED`          | timeout, provider error, malformed or unstructured output; no analysis is recorded                                                                                        |
| `REVIEW_REQUIRED`          | `startHumanReview`     | `REVIEWING`                | exclusive; open review is `REQUESTED`; reviewer named                                                                                                                     |
| `REVIEWING`                | `completeHumanReview`  | `PRELIMINARY_RESULT_READY` | exclusive; review outcome `RESULT_READY`; G-3 (G-4 does not apply: the human review is the fail-closed destination)                                                       |
| `REVIEWING`                | `completeHumanReview`  | `DRAFT`                    | exclusive; review outcome `MORE_EVIDENCE_REQUIRED`; G-5 allows a return                                                                                                   |
| `PRELIMINARY_RESULT_READY` | `presentResult`        | `CUSTOMER_DECISION`        | none                                                                                                                                                                      |
| `CUSTOMER_DECISION`        | `closeCase`            | `CLOSED`                   | none                                                                                                                                                                      |
| `DRAFT`                    | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                      |
| `SUBMITTED`                | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                      |
| `MEDIA_PROCESSING`         | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                      |
| `ANALYZING`                | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                      |
| `REVIEW_REQUIRED`          | `cancelCase`           | `CANCELLED`                | none; an open review stays open (D-8)                                                                                                                                     |
| `REVIEWING`                | `cancelCase`           | `CANCELLED`                | none; an open review stays open (D-8)                                                                                                                                     |
| `PRELIMINARY_RESULT_READY` | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                      |
| `CUSTOMER_DECISION`        | `cancelCase`           | `CANCELLED`                | none                                                                                                                                                                      |

`completeHumanReview` with any other review outcome, or with `MORE_EVIDENCE_REQUIRED` when G-5 allows no return, is refused `DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE` (D-5); with `RESULT_READY` on an escalated case, `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE` (D-4). Both write nothing.

Review (`HumanReview`): `REQUESTED` to `IN_PROGRESS` by `startHumanReview`, `IN_PROGRESS` to `COMPLETED` by `completeHumanReview`; `COMPLETED` is terminal (D-10). The command layer creates the `REQUESTED` review (repository `createReview`) when the case enters `REVIEW_REQUIRED`; the transition record says so (`reviewRequested`).

Estimate version: no transition; `NON_FINAL` is its only finality (D-9).

The table lives once in code (`CASE_TRANSITIONS`); a test reads this section and compares the (from, operation, to) triples (AC-7).

## 3. Guards

- G-0 `submitCase`: no completeness rule (intake, media count and limits are OD-W2-02 and FIX-DIAG-002's validators).
- G-1 the analysis belongs to the case and its outcome is a closed outcome; otherwise `DIAGNOSIS_RECORD_MISMATCH` (the same code covers a review of another case).
- G-2 a `RESULT_READY` analysis carrying a safety finding falls back to `REVIEW_REQUIRED` (a finding with a result is contradictory; fail closed).
- G-3 a safety escalation recorded on the case (any earlier analysis with outcome `SAFETY_ESCALATION`, or the one being applied) is sticky: no analysis result and no review result moves the case to `PRELIMINARY_RESULT_READY`. Who may clear one is OD-W2-04 (D-4).
- G-4 the safety policy input: `RESULT_READY` needs `safetyPolicy` (name and version, from FIX-DIAG-002's policy evaluation). `null` means no active safety policy: fallback to `REVIEW_REQUIRED` (specification: with no active safety policy the outcome is human review). No decision vocabulary is invented.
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

## 5. Files

| Area        | Files                                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operations  | `src/domain/state-machines/{transitions,case-operations,review-operations,analysis-input,estimate-guard,settings,metrics,operation-support}.ts` and tests beside them |
| Errors      | `src/domain/errors/diagnosis-errors.ts` (added codes)                                                                                                                 |
| Application | `src/application/commands/transition-service.ts` and its integration test                                                                                                      |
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
- A refusal rolls back the caller's transaction, so the operation id is not kept and a corrected retry may reuse it.
- Not done by design: progress report edit, manifest change, migration, API routes, events.
