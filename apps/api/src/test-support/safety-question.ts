/**
 * Test support of G-HO-004-1: a Diagnosis application that can ask one more safety question, one whose
 * yes is a danger. The set in force holds statements only, and which hazard questions are asked is
 * the owner's and counsel's (OD-W2-04), so no real composition has one. Every other word stays the
 * set's own: the base is read back from the application. Test-only, like the files that use it.
 */
import type {
  DiagnosisApplication,
  DiagnosisApplicationOptions,
} from '@fixora/domain-diagnosis-ai/application';

type QuestionSet = NonNullable<
  NonNullable<DiagnosisApplicationOptions['governance']>['intakeQuestions']
>;

const MEANS = { statement: 'STATEMENT', other: 'NOT_SAFETY' } as const;

export const SAFETY_QUESTION_KEY = 'test_hazard';
export const SAFETY_QUESTION_PROMPT = 'Test question: is the danger there now?';

export interface SafetyQuestionSwitch {
  readonly application: DiagnosisApplication;
  /** Asks the question from now on; the base set is read from the application by any case. */
  ask(caseId: string): Promise<void>;
  /** Back to the set in force. */
  stop(): void;
}

export function withSafetyQuestion(
  compose: (questions?: QuestionSet) => DiagnosisApplication,
): SafetyQuestionSwitch {
  const first = compose();
  let current = first;
  // the routes take `commands` and `queries` once, so the switch is inside each function
  const forward = <K extends 'commands' | 'queries'>(group: K): DiagnosisApplication[K] =>
    Object.fromEntries(
      Object.keys(first[group]).map((name) => [
        name,
        (...args: unknown[]) =>
          (current[group] as unknown as Record<string, (...a: unknown[]) => unknown>)[name]?.(
            ...args,
          ),
      ]),
    ) as unknown as DiagnosisApplication[K];
  return {
    application: { ...first, commands: forward('commands'), queries: forward('queries') },
    ask: async (caseId) => {
      const set = await first.queries.getIntakeQuestions(caseId);
      current = compose({
        ...set,
        question_set_id: 'test-with-hazard',
        questions: [
          // the API leaves out what a question means; the set in force has these two kinds
          ...set.questions.map((q) =>
            q.answer_type === 'text'
              ? q
              : { ...q, meaning: q.section === 'safety' ? MEANS.statement : MEANS.other },
          ),
          {
            question_key: SAFETY_QUESTION_KEY,
            section: 'safety',
            prompt: SAFETY_QUESTION_PROMPT,
            answer_type: 'yes_no',
            required: true,
            meaning: 'YES_IS_DANGER',
          },
        ],
      });
    },
    stop: () => {
      current = first;
    },
  };
}
