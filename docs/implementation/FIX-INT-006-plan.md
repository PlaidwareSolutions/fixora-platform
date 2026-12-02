# FIX-INT-006 - Implementation Record (Intelligence Platform: model evaluation agreement read)

**Requirement:** `docs/requirements/wave-9/FIX-INT-006.md` (READY; completed by this pull request). Wave 9, unnumbered row before 14, P1, owner `intelligence`. Review tier **HIGH** (privacy of derived, person-linked data).
**Branch:** `claude/project-thread-34vzjk-int005`, stacked on the pull request that adds the row (#666).
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W9-14 A (consenting homeowners only; a withdrawal deletes), OD-W9-15 (no minimum group size named: every count withheld), OD-W9-06 shape (only `platform_admin` holds an analytics key), FIX-INT-002 D-6 to D-9, FIX-INT-004 D-10, the decision record `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`.

## 1. Check before building (facts read on the branch)

| Source | Finding |
| --- | --- |
| Record | `intelligence.model_evaluations` holds, per prediction, the model, prompt and rule version ids (nullable), the prediction outcome and, when recorded, the review outcome, the technician stage and the final outcome |
| Vocabularies | The prediction outcome and the review outcome are both one of Diagnosis & AI's five closed outcomes (FIX-INT-004 D-10), so they compare directly. The technician stage is only `TECHNICIAN_CONFIRMED` (no coded finding, G-INT-004-5). The final outcome is Service Execution's list and compares with nothing |
| Existing reads | Six staff routes; `getModelEvaluation` reads one record by id and is audited. `DisplayedValue` and `displayedValue` (FIX-INT-002) withhold a count under the composed minimum; `null` on main |
| Indexes | By case, by person, by `predicted_at`. None by version set |

No ADR, no migration, no event, no new permission. One additive staff read.

## 2. Decisions (all lead-adopted)

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The question asked | One exact version set: `model_version_id`, `prompt_version_id` and `rule_version_id`, all three required. Groups of two reads never overlap, so one answer cannot be subtracted from another | Optional filters (a model's total minus a model-and-prompt group reveals the rest); a listing of sets (reveals that a set has at least one evaluation) |
| D-2 | The figures | Three counts of what is stored now: `evaluations`; `review_agreement` (prediction outcome equals review outcome, over those reviewed); `technician_confirmed` (a count). One aggregate SQL statement that always returns one row, so a set with no evaluation answers zeros and the same shape | Agreement with the technician or the final outcome (no coded content to compare); returning rows |
| D-3 | Small groups | Each figure is a `DisplayedValue` under the composed minimum. The agreement is also withheld when the disagreeing remainder (reviewed minus agreed) is below the minimum: it is as much a group of households as the agreeing part. With `null` everything is `MINIMUM_GROUP_SIZE_UNDECIDED` | Showing 9 of 10 agreed (it says one household's case disagreed) |
| D-4 | Permission | `analytics.read`, the key of the other aggregate reads; its description now names this read. Not `analytics-evaluation.read`: that key is for a person-linked record | A fifth key (a migration and a seed for no separation of duty: one role holds all four) |
| D-5 | Audit | None, as the other aggregate reads: the answer holds no person, case, evaluation or event identifier | An audit row per aggregate read |
| D-6 | Path | `GET /api/v1/manage/analytics/model-evaluation-agreement`, its own segment, so it is never matched as `/model-evaluations/{evaluationId}` | A child of `/model-evaluations` |
| D-7 | Erasure and withdrawal | Nothing to build: the read counts stored rows, and FIX-INT-004 deletes a person's rows. Proved by a test | A cached or materialized figure (it would outlive a deletion) |
| D-8 | Index | None. The table is small while only consenting households are evaluated; a sequential scan is the cost. An index by version set is an engineering change when volume asks for it | An index now |

## 3. What is built

- `EvaluationRepository.countAgreement` (`domains/intelligence/src/infrastructure/repositories/evaluation-repository.ts`).
- `getModelEvaluationAgreement` (`domains/intelligence/src/application/queries/queries.ts`), exposed as `application.queries.getModelEvaluationAgreement`; `ModelEvaluationAgreementView`.
- The route `getModelEvaluationAgreement` (`apps/api/src/routes/intelligence.ts`); the published contract (`contracts/api/openapi.yaml`, `ModelEvaluationAgreementResponse`), the generated client, and the route pins.

## 4. Acceptance criteria and their evidence

| Criterion | Evidence |
| --- | --- |
| With the minimum undecided, every figure is withheld for any set, with or without evaluations | `intelligence-routes.integration.test.ts`: a set with three evaluations and a set with none answer the same shape, all `MINIMUM_GROUP_SIZE_UNDECIDED`; the matrix read scan finds no count and no evaluation id in the answer |
| With a size composed in a test, figures at or above it are shown and correct, below it withheld | The N = 5 test of the same file: shown at 12, 6 of 11 and 5; withheld for a remainder of 4, an agreeing part of 4, a set of 4 and an empty set |
| Agreement counts only reviewed evaluations; the technician figure is a count | `evaluation-repository.integration.test.ts` (5 evaluations, 3 reviewed, 2 agreed, 2 confirmed) and the N = 5 test |
| No person, case, evaluation or event identifier | The contract schema (`additionalProperties: false`, three ids the caller sent); the matrix read scan |
| Only the permitted role | The matrix: 7 routes by 10 actor kinds, 12 allowed and 58 refused; the refusal suite of the routes file |
| Only the exact set; a withdrawn person is not counted | The N = 5 test (another prompt or rule is another group); the repository test (a deletion lowers the counts; one differing id is another set) |

Breaks tried, each caught by the N = 5 test: the remainder check removed; the prompt and rule conditions removed; agreement counted as reviewed; a minimum of 1 used when none is composed (caught by the undecided test).

## 5. Gaps and limits

- **G-INT-006-1 (for OD-W9-15).** The three figures of one answer are related: `evaluations` minus the denominator of `review_agreement` is the number not yet reviewed, which may be a small group although each figure shown is not. Whether related figures of one answer need a joint rule is part of the differencing question OD-W9-15 already carries for the metric reads. Nothing is shown until that answer names a size.
- An evaluation whose event carried no version id (a null column) belongs to no set and is never counted.

## 6. Hand-offs

- **H-1, FIX-MGMT-007 Part 2:** call `getModelEvaluationAgreement` with the three ids of a version set from the rollout record; render a withheld value as withheld, with its reason.
