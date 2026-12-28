# Safety Wording, Interim Version `INTERIM-2026-11`

> **INTERIM — pending counsel review. Test environments and internal alpha only. No real contractor or homeowner may see or accept this wording.**

| Record | |
| --- | --- |
| Register item | OD-W2-04 remainder (interim adopted, founder round 16, 2026-11-14) |
| Status | Draft by engineering; owner review required before activation |
| Supersession | Retired when counsel and the founder approve the real lists and templates |
| Scope | Development, Staging and internal alpha. A release (production) composition still refuses interim lists and templates. |

## Constraints that shaped this document

- Safety answers reach the safety check as closed values: question key and chosen answer, never free text (founder round 4, decision 3).
- Recommendation codes must match `^[A-Z][A-Z0-9_]{0,63}$` (`isCode`). A code must hold no digit, currency symbol, money word or number word, and no DIY word (`recommendationCodeViolation`, `figures-guard.ts`, OD-W2-06 and A-14). There is no do-it-yourself outcome in Wave 2.
- `scope_content` must hold no figure: no digit and no number word (`holdsNoFigures`).
- No estimate, price, range or time figure appears anywhere.

## (a) Interim stop-answer mapping

Consumer: the safety-check policy `diagnosis.safety-check` (`domains/diagnosis-ai/src/policies/safety-check.ts`), evaluated by `evaluateSafety` and `checkCaseSafety` in `application/commands/case-commands.ts`. A stop is the `deny` outcome, which ends in a safety close (`CloseWithSafetyGuidance`, amendment A-12). See the Mechanics appendix: the policy cannot read answers today.

All questions in the intake are `answer_type: yes_no`. The wire answer is `true` or `false`; no safety question is free text anywhere in the code.

**A1. The questions that exist in code today**

| question_key | section | answer type | `true` | `false` |
| --- | --- | --- | --- | --- |
| `placeholder_understood_emergency` | safety | yes_no | proceed (no meaning; NOT FOR RELEASE) | proceed |
| `placeholder_understood_not_watched` | safety | yes_no | proceed (no meaning; NOT FOR RELEASE) | proceed |

The two placeholder keys carry no hazard meaning, so no stop is assigned to them. Flag: **FIX-HO-004 built no real safety questions.** Since 2026-12-26 their prompts are two sentences to read and understand, under new keys (until then `placeholder_safety_1` and `placeholder_safety_2`; an answer to an earlier text does not count for the new one), still with no effect (gap G-HO-004-1, `docs/execution/wave-2/founder-decisions-needed.md`, OD-W2-04). Since 2026-12-28 a yes to a safety question that is not such a statement brings the case to a person (amendment A-58); no answer stops a case until the table below is approved. When the approved questions enter the set, each states its `meaning`, and each danger question is worded so that yes is the danger: the set is refused otherwise.

**A2. PROPOSED new keys (not in the repo; the owner must approve before they enter the governed question set)**

These would be the safety section of a new governed `IntakeQuestionSet` (`release_status` `GOVERNED` for release; the interim set stays marked as interim in the prompts). Keys are lower snake case like the existing keys. All are `yes_no`, required.

| PROPOSED question_key | Prompt (plain language, to be reviewed) | `true` | `false` |
| --- | --- | --- | --- |
| `safety_gas_smell` | Do you smell gas, or hear gas escaping? | **STOP** | proceed |
| `safety_burning_or_sparking` | Do you smell burning, or see smoke, sparks or scorching at an outlet, panel or appliance? | **STOP** | proceed |
| `safety_co_alarm` | Is a carbon monoxide alarm sounding, or has one sounded today? | **STOP** | proceed |
| `safety_flooding_near_electrical` | Is water flooding or spreading toward outlets, a panel or other electrical equipment? | **STOP** | proceed |
| `safety_anyone_hurt_or_unwell` | Is anyone hurt, dizzy, faint or unwell because of this problem? | **STOP** | proceed |

Rule: any single `true` on a STOP row is a stop (`deny`, safety close). Only `true` answers stop; a `false` never overrides another stop. An unanswered required safety question is not a stop and not a pass: the case cannot move on (the screen already requires every required question; the server decides what it accepts).

The server does not today check that a recorded answer's `question_key` belongs to the set (A-5, A-17). Tightening that waits for the real set, which is a precondition for trusting this mapping.

Standing instruction for a stop (shown through the `deny` outcome notice of the question set, A-17):

> Your safety comes first. Please leave the area if you can, and call your local emergency number or your utility's emergency line now. We cannot continue an online assessment for this problem.

This wording holds no digit by design; it is for the question set's `outcome_notices`, not for `scope_content`.

## (b) Interim recommendation-code list

Consumer: `ConcludeHeldCaseWithResult` (`application/commands/reviewer-result-commands.ts`) through `approvedRecommendationCodes` in the governed settings (`domain/state-machines/settings.ts`; gate at `reviewer-result-commands.ts`, A-29). The code is stored as `recommendation_code` on the recommendation record (source `HUMAN_REVIEWED`). Codes run through the real `isCode` and `recommendationCodeViolation`; all passed.

| Code | Meaning | Maps to the owner's required areas |
| --- | --- | --- |
| `NO_ACTION_NEEDED` | The reviewer found nothing that needs work. | no action needed |
| `MONITOR_AND_REINSPECT` | Nothing urgent; watch it and have it checked again. | monitor / re-inspect |
| `PROFESSIONAL_REPAIR_RECOMMENDED` | A licensed professional should repair it. | professional repair recommended |
| `REPLACEMENT_RECOMMENDED` | A licensed professional should replace the item. | replacement recommended |
| `ONSITE_INSPECTION_REQUIRED` | The evidence cannot settle it; a professional must inspect on site. | further on-site inspection required |
| `SAFETY_REMEDIATION_REQUIRED` | A hazard needs a professional to make it safe. | safety remediation required |

Conventions followed: upper snake case, name states the outcome, no digit, no figure, no DIY word, and no word that implies the homeowner does the work. Placeholder code `RECOMMENDATION_CODE_PLACEHOLDER_NOT_FOR_RELEASE` stays reserved; `assertReleaseSettings` refuses it.

A release composition does not accept this list: `assertReleaseSettings` and the A-29 gate need counsel's approved list. An empty list approves nothing.

Note: a safety-closed case does not use these codes; it closes with an approved safety guidance reference (id and version, `approvedSafetyGuidance`; no text served, A-46). `SAFETY_REMEDIATION_REQUIRED` is for a reviewed result, not for the stop path.

## (c) Interim result templates

Consumer: the reviewer's written result (`scope_content` of `ConcludeHeldCaseWithResult`) and, for the household's wording per code, `ResultWording.recommendation_texts` (`domain/value-objects/result-wording.ts`, shown by `GetPreliminaryResult`).

Shape (PROPOSED; no template mechanism exists in code, see Mechanics): an object `{ template_id, template_version, fields }`, where `fields` holds only strings. Placeholders are the named fields below, written in braces. Every template holds no digit, currency symbol or number word, so it passes `holdsNoFigures`.

Placeholders: `{finding}` (what the reviewer found, in words), `{recommendation}` (the plain-language meaning of the chosen code), `{next_step}`.

**T1. `RESULT_STANDARD_PRELIMINARY` (professional repair or replacement)**

> This is a preliminary result. It is not a confirmed scope of work, and a licensed technician will confirm anything that matters.
>
> What we found: {finding}
>
> What we suggest: {recommendation}
>
> Next step: {next_step}
>
> A person on our team reviewed your photos and video. We have not seen your home in person.

**T2. `RESULT_MONITOR_PRELIMINARY` (no action needed, or monitor and re-inspect)**

> This is a preliminary result based on what you sent us. It is not a confirmed scope of work.
>
> What we found: {finding}
>
> What we suggest: {recommendation}
>
> Next step: {next_step}
>
> If anything changes, or if you notice a new smell, noise, leak or sign of heat, send us new photos or video, and stop using the item if you are concerned.

**T3. `RESULT_INSPECTION_REQUIRED` (on-site inspection or safety remediation)**

> This is a preliminary result. We could not settle everything from photos and video.
>
> What we found: {finding}
>
> What we suggest: {recommendation}
>
> Because of this, we recommend a professional visit your home before anything else is done. Next step: {next_step}
>
> Until then, please keep clear of anything that looks unsafe, and contact your local emergency service if you feel unsafe.

Pairing: T1 with `PROFESSIONAL_REPAIR_RECOMMENDED` and `REPLACEMENT_RECOMMENDED`; T2 with `NO_ACTION_NEEDED` and `MONITOR_AND_REINSPECT`; T3 with `ONSITE_INSPECTION_REQUIRED` and `SAFETY_REMEDIATION_REQUIRED`. The reviewer chooses a code and a template. The reviewer's `{finding}` text is still checked for figures and DIY words by the guards in test environments, so a finding cannot name a count, a time or a price.

## Appendix: Mechanics (what each list feeds, and what stays refused)

| List | Feeds | Today's state | Activation needs |
| --- | --- | --- | --- |
| (a) Stop-answer mapping | A new Trust & Risk policy version of `diagnosis.safety-check` plus a new governed `IntakeQuestionSet` (`GetIntakeQuestions`, A-17) | The policy's only parameter is `requireHumanReview`; its context carries counts only (PE-25), never answers; it cannot return `deny`. No real safety questions exist. | A reviewed change to the policy definition (hash-frozen by the policy-definition snapshot) and its context schema so closed answers (key and chosen answer) are input; a spec amendment; a governed question set; policy activation by an approver other than the creator on Staging (OD-0010-1, ADR-0010 PE-19). Development may be self-approved by the sole holder with a recorded reason. |
| (b) Code list | `approvedRecommendationCodes` in the Diagnosis governed settings; read by `ConcludeHeldCaseWithResult` | In Development, Staging and tests (`release` false) any code of the right shape is accepted, so the list gates nothing there. | A composition that supplies the list. It binds only where `release` is true (production). The wording per code (`recommendation_texts`) is a separate governed `ResultWording` set. |
| (c) Templates | `scope_content` today (free object); a future approved-template pick by id and version (A-30) | No template store or pick exists. | A later additive change to the command (the A-30 hand-off). Until then templates can only be pasted as `scope_content` by a named reviewer in test environments. |

Stays refused for invited users regardless (production composition, `release` true; amendments A-24, A-29, A-30, A-31, A-46):

- Any recommendation code not on the counsel-approved list; an empty list approves nothing, and the placeholder code is refused by `assertReleaseSettings`.
- All `scope_content`, whether free prose or an interim template (`DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED`); a read returns the scope's `content` as `null`.
- The placeholder or interim intake question set, result wording, status wording and capture wording (`assertReleaseIntakeQuestions`, `assertReleaseResultWording` and the others); `release_status` must be `GOVERNED`.
- Any estimate figure, price or range, and any do-it-yourself outcome (OD-W2-06, A-14).
- A safety-sticky case concluded without a named human reviewer and an approved guidance reference (A-12); a reviewer may not clear a refusal or send the case to AI analysis.
- A recorded stop served as a result (A-46); a stopped household reads the status, not a result.
- No customer media flows to the AI provider before counsel confirms the terms.
