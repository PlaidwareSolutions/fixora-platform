# The answers to the safety questions reach a person - plan and implementation record

**Work item:** gap G-HO-004-1, gate RG-36, checklist line Z-97 (specification amendment A-58); not a catalog row, no `**Status:**` to set. Review tier **HIGH** (safety, a state machine row, a migration).
**Authority:** `docs/execution/wave-2/founder-decisions-needed.md` (G-HO-004-1, OD-W2-04, round 4 decision 3), specification `docs/04-domains/03-diagnosis-ai.md` (A-12, A-13, A-17, A-20, A-22), the owner answer of 2026-12-26 on incidents (staff are alerted on their screens), ADR-0002.
**Decision rule:** the cautious reading. Which answers stop a case, what the household is then told, and the final wording stay with the owner and counsel (OD-W2-04); nothing here decides them, and the gate stays open.

## 1. Understanding

The safety check was told how many answers a case has, never what they say. A "yes" to a safety question went on like any other case, nobody was told, and the reviewer did not see it. Now each yes, and each safety question with no answer or one that cannot be read, brings the case to a person, and the person sees the question and the answer first.

## 2. State machine: rows added

| From | Operation | To | Guard |
| --- | --- | --- | --- |
| `PRELIMINARY_RESULT_READY` | `routeHeldCaseToReview` | `REVIEW_REQUIRED` | the latest safety check, read together with the answers, does not allow a result: a case from before this change whose result nobody has published |

No event is added. The existing `routeHeldCaseToReview` rules (permission, version, review created) hold.

## 3. Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | What needs a person | `YES`: a yes to a safety question, or to a key the set in force does not know. `UNCLEAR`: no answer, or one that is not yes or no | a list of dangerous answers (OD-W2-04) |
| D-2 | What is not a danger | a statement to confirm, whether the answer is yes or no; the questions about the problem; the confirmation about people in the picture, which is stored with the answers | reading every `true` as a danger: each case with a photo would be one |
| D-3 | The answers win | the policy's `allow` becomes `review` (reason `SAFETY_ANSWER_NEEDS_PERSON`) at the check before the camera, at the submit, and whenever a stored check is read. A `deny` stays a `deny` | the answers as policy input: that needs the owner's list |
| D-4 | Cases that exist | the stored check is read together with the answers, so nothing is rewritten and no data is changed by hand | a data migration of append-only checks |
| D-5 | The policy cannot be read | a case with a yes is taken in as `review` (reason `SAFETY_POLICY_NOT_READ`); any other submit is refused as before | losing the yes with the refusal |
| D-6 | A model | no analysis starts, and no result a person did not decide is published | |
| D-7 | Where staff see it | the lists put these cases first, before the limit is applied, in every status between the submit and the review; the staff home shows a notice like that of a safety incident while a case with a yes waits | an e-mail or a page: nobody is paged for an incident either (G-OPS-004-10) |
| D-8 | What the reviewer reads | `GET /api/v1/manage/diagnostics/{id}/safety-answers`: each safety question, its answer, and the set and version it was answered under; for a case under review; audited without a question or an answer | the answers in the queue read |
| D-9 | The household | no change: the check answers `review`, and the screen shows the existing draft notice (leave the home, call 911 or the gas company; nobody is sent) before anything else | a new text or promise |
| D-10 | When a read fails | the staff home keeps the last known notice with its age, or says that the answers were not checked; the review page says that they could not be read and offers another try. Never "none" | |

| D-11 | An answer that changes after the case was sent | the earlier answer stays beside the current one, as one of the words yes, no, unanswered or unreadable, and both count in every check. The reviewer reads both. Kept with the answer, so it holds whatever the stored check said, also for a case from before this change | a mark on the safety check: not every case has one; the earlier text itself (privacy) |
| D-12 | What a question is | each yes or no question of a set says it (`meaning`: `YES_IS_DANGER`, `STATEMENT`, `NOT_SAFETY`). It has to agree with its key, section and answer type, or the set is refused. A question that does not say it is read as a danger question, and the release gate refuses it. It is not sent to a client | a guess from the key or the section |
| D-13 | A question whose no is the danger | there is no value for it: word it so that the yes is the danger | a reversed reading that a later editor can miss |
| D-14 | The notice about a case just sent | it says that the case cannot be opened yet, and gives no order to look at it (`not_ready_count`) | |

## 4. What was added

- Migration `0163_diagnosis-answer-question-set.sql`: three nullable columns on `diagnosis.intake_answers`: the question set and its version an answer was given under, and what the answer was before it was changed in a case already sent (words only). An answer from before the migration has none of them.
- The operation `getSafetyAnswers` (permission `diagnostic.evidence.read`), the field `safety_answer_attention` on an entry of the review queue and of the held list, and `safety_answers` (`waiting_count`, `not_ready_count`, `newest_submitted_at`) on the queue. No event, error code or permission.
- `domains/diagnosis-ai/src/domain/value-objects/safety-answers.ts` holds the one rule. The database orders by the same rule, and a test compares the two.

## 5. Privacy

An answer is returned only to a reviewer of a case under review. The lists, the count, the notice, the audit row, the events and the logs hold no question and no answer (tested).

## 6. What stays open

1. **The owner and counsel (OD-W2-04):** which answers stop a case, what the household is then told, and the final questions and wording. The set in force has two statements to confirm and no question about a danger, so a yes to a danger cannot be given in the app today. Such a question needs the governed set.
2. **The wording "Nobody is alerted"** in two draft prompts. It is still the careful sentence, because no message is sent to anybody; whether it stays is part of the same decision.
3. **Nobody is paged** (G-OPS-004-10). The notice is on the staff home, and only a person who may read the reviews sees it.
4. A draft that was never sent is not shown to staff. The household has read the notice.
5. `UNCLEAR` is marked and ordered in the lists; it is not in the notice on the staff home.
6. **The owner and counsel (OD-W2-04): may a changed answer ever release a case?** Until that is decided it does not; only a person decides such a case.
7. **The owner (OD-W2-04): an answer changed before the case is sent for the first time leaves no trace.** The household read the notice at the check before the camera; whether staff should know of the first answer is open.
8. What an answer was before a change under an earlier release was not kept and cannot be read back.
9. **Order of a release.** A question about a danger enters the set only when every instance of an older release is gone, and going back to an older release needs that question taken out of the set first. The set in force has no such question, so this release itself has no such order.

## 7. Tests

- Domain: `safety-answers.test.ts` (the rule), `safety-answers.integration.test.ts` (PostgreSQL, the real commands).
- API: `diagnosis-safety-answers.integration.test.ts` (HTTP, the real households and the generated client).
- Browser: `tests/e2e/src/specs/ho-004-safety-answer-review.spec.ts` (the household on the homeowner app, then the reviewer on the Operations app, one real API), and `apps/operations/e2e/specs/safety-answers.spec.ts` (the staff screens in each state).
- A test asks one more safety question through test support only (`apps/api/src/test-support/safety-question.ts`); no deployable has it.
