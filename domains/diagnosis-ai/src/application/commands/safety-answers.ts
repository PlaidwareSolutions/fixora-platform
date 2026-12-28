import type { Transaction } from '@fixora/platform-database';

import type { IntakeQuestionSet } from '../../domain/value-objects/intake-questions.js';
import { type StoredAnswer, safetyAttention } from '../../domain/value-objects/safety-answers.js';
import type {
  ApplicationRepository,
  NewSafetyCheck,
  SafetyCheck,
} from '../../infrastructure/repositories/application-repository.js';
import { answersOf } from '../../infrastructure/repositories/safety-answer-repository.js';

/**
 * The safety answers win over the safety policy and the model (G-HO-004-1): whatever either says, a
 * case whose answers need a person has the outcome `review`. It never makes a check milder and never
 * makes a `deny`: which answers stop a case is OD-W2-04.
 */

/**
 * Why a check asks for a person although no policy did. It is stored with the check, so it says only
 * that the answers are the reason, never which question or what was answered.
 */
export const SAFETY_ANSWER_NEEDS_PERSON = 'SAFETY_ANSWER_NEEDS_PERSON';
/** The policy could not be read, and the case was not refused because its answers need a person. */
export const SAFETY_POLICY_NOT_READ = 'SAFETY_POLICY_NOT_READ';

/** The most codes a stored check may hold (`recordSafetyCheck`). */
const MAX_REASON_CODES = 16;

export function withSafetyAnswers<C extends Pick<NewSafetyCheck, 'outcome' | 'reasonCodes'>>(
  check: C,
  set: IntakeQuestionSet,
  answers: readonly StoredAnswer[],
): C {
  if (check.outcome !== 'allow' || safetyAttention(set, answers) === null) return check;
  return Object.freeze({
    ...check,
    outcome: 'review' as const,
    reasonCodes: Object.freeze([
      ...check.reasonCodes.slice(0, MAX_REASON_CODES - 1),
      SAFETY_ANSWER_NEEDS_PERSON,
    ]),
  });
}

/**
 * The repository every reader of a safety check goes through. The latest check is read together with
 * the answers of its case, so a check stored as `allow` before the answers counted holds the case now,
 * without a change of any stored row (the checks are append-only).
 */
export function answeringRepository(
  app: ApplicationRepository,
  set: IntakeQuestionSet,
): ApplicationRepository {
  return Object.freeze({
    ...app,
    async findLatestSafetyCheck(tx: Transaction, caseId: string): Promise<SafetyCheck | undefined> {
      const stored = await app.findLatestSafetyCheck(tx, caseId);
      // only an allow can be too mild, so only an allow needs the answers
      if (stored?.outcome !== 'allow') return stored;
      const check = withSafetyAnswers(stored, set, await answersOf(tx, caseId));
      return check === stored ? stored : Object.freeze({ ...check, allowsResult: false });
    },
  });
}
