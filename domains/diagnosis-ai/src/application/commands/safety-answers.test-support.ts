import type { Transaction } from '@fixora/platform-database';

import {
  type IntakeQuestionSet,
  placeholderIntakeQuestionSet,
} from '../../domain/value-objects/intake-questions.js';

/** The two statements of the set in force, confirmed: what an ordinary household has answered. */
export const STATEMENT_KEYS = placeholderIntakeQuestionSet()
  .questions.filter((q) => q.section === 'safety')
  .map((q) => q.question_key);

/**
 * `createDiagnosticCase(...).then(confirmed(tx))`: the case has its safety statements answered, as every
 * case of the homeowner app does. Without them a case needs a person whatever the policy says
 * (G-HO-004-1). Written past the command, so the case keeps its version and no event is added.
 */
export const confirmed =
  (tx: Transaction) =>
  async <R extends { readonly data: { readonly diagnostic_case_id: string } }>(
    created: R,
  ): Promise<R> => {
    for (const key of STATEMENT_KEYS) {
      await storeAnswer(tx, created.data.diagnostic_case_id, key, true);
    }
    return created;
  };

/** An answer as a release before migration 0163 stored it: without the question set. */
export async function storeAnswer(
  tx: Transaction,
  caseId: string,
  key: string,
  answer: unknown,
): Promise<void> {
  await tx.query(
    `INSERT INTO diagnosis.intake_answers (diagnostic_case_id, question_key, answer, answered_at)
     VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (diagnostic_case_id, question_key) DO UPDATE SET answer = EXCLUDED.answer`,
    [caseId, key, JSON.stringify(answer)],
  );
}

/** A set with questions whose yes is a danger, beside the two statements. Test wording only. */
export function questionSetWithHazards(): IntakeQuestionSet {
  const base = placeholderIntakeQuestionSet();
  const hazard = (question_key: string, prompt: string) => ({
    question_key,
    section: 'safety' as const,
    prompt,
    answer_type: 'yes_no' as const,
    required: true,
    meaning: 'YES_IS_DANGER' as const,
  });
  return Object.freeze({
    ...base,
    question_set_id: 'intake-test-hazards',
    version: 7,
    questions: Object.freeze([
      ...base.questions,
      hazard('test_hazard_one', 'Test question one?'),
      hazard('test_hazard_two', 'Test question two?'),
    ]),
  });
}
