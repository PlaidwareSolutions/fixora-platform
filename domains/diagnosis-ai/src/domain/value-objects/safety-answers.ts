import type { IntakeQuestion, IntakeQuestionSet } from './intake-questions.js';

/**
 * What the answers to the safety questions of a case ask for (gate RG-36, gap G-HO-004-1). It decides
 * only that a PERSON has to look: which answers stop a case, and the wording, stay the owner's and
 * counsel's (OD-W2-04), so nothing here is a stop, a severity or a hazard. The reading is the cautious
 * one, and it is the one definition: the database orders by the same rule and a test compares them.
 *
 * - `YES`: a safety question answered yes. A key the set in force does not know counts as a question,
 *   so an answer given under an earlier set is never read as harmless.
 * - `UNCLEAR`: a safety question or statement with no answer, or with one that is not yes or no.
 * - A statement is something the person confirms: yes and no are both ordinary answers, never a
 *   danger. A question that is not about safety asks for nothing here. What a question is, is said by
 *   its `meaning`; one that does not say it is read as a danger question, in any section.
 * - A change after the case was sent takes nothing back: the earlier answer counts beside the
 *   current one. Whether a changed answer may ever release a case is the owner's (OD-W2-04).
 */
export type SafetyAttention = 'YES' | 'UNCLEAR';
export type SafetyAnswerKind = 'question' | 'statement' | 'unknown';
export type SafetyAnswerValue = 'yes' | 'no' | 'unanswered' | 'unreadable';

export interface StoredAnswer {
  readonly questionKey: string;
  readonly answer: unknown;
  /** What the answer was before it was changed in a case already sent. */
  readonly earlier?: readonly SafetyAnswerValue[];
}

export interface SafetyAnswer {
  readonly questionKey: string;
  /** The question as the set in force words it; `null` for a key it does not know. */
  readonly prompt: string | null;
  readonly kind: SafetyAnswerKind;
  readonly answer: SafetyAnswerValue;
  readonly earlier: readonly SafetyAnswerValue[];
  readonly attention: SafetyAttention | null;
}

/** What the reading needs: the set in force and the keys asked outside it. */
export interface SafetyQuestions extends Pick<IntakeQuestionSet, 'questions'> {
  /** Confirmations stored with the answers but asked elsewhere: the people in the picture. */
  readonly confirmationKeys: readonly string[];
}

/**
 * Keys of earlier releases that were never a safety question: the earlier confirmation of the people
 * in the picture, and two questions about the problem. A yes to one of them is not a danger.
 */
const EARLIER_CALM_KEYS: readonly string[] = [
  'people_in_frame_confirmed',
  'placeholder_intake_2',
  'placeholder_intake_3',
];
const calmOutsideTheSet = (questions: SafetyQuestions): readonly string[] => {
  const asked = new Set(questions.questions.map((q) => q.question_key));
  return [...EARLIER_CALM_KEYS, ...questions.confirmationKeys].filter((key) => !asked.has(key));
};

/** The keys of a question set by what an answer to them means, for the database's ordering. */
export interface SafetyAnswerRule {
  /** The key of every danger question and statement: each needs a yes or a no. */
  readonly safetyKeys: readonly string[];
  /** The keys whose yes is harmless: the statements and the questions not about safety. */
  readonly calmKeys: readonly string[];
}

/** What a question is; a yes or no question that does not say it is a danger question. */
function kindOf(q: IntakeQuestion): 'question' | 'statement' | 'other' {
  if (q.meaning === 'STATEMENT') return 'statement';
  const other = q.meaning === 'NOT_SAFETY' || (q.answer_type === 'text' && q.section === 'intake');
  return other ? 'other' : 'question';
}

export function safetyAnswerRule(set: SafetyQuestions): SafetyAnswerRule {
  const keys = (wanted: (kind: ReturnType<typeof kindOf>) => boolean) =>
    set.questions.filter((q) => wanted(kindOf(q))).map((q) => q.question_key);
  return Object.freeze({
    safetyKeys: Object.freeze(keys((kind) => kind !== 'other')),
    calmKeys: Object.freeze([...keys((kind) => kind !== 'question'), ...calmOutsideTheSet(set)]),
  });
}

function valueOf(stored: StoredAnswer | undefined): SafetyAnswerValue {
  if (stored === undefined) return 'unanswered';
  if (stored.answer === true) return 'yes';
  return stored.answer === false ? 'no' : 'unreadable';
}

function attentionOf(kind: SafetyAnswerKind, answer: SafetyAnswerValue): SafetyAttention | null {
  if (answer === 'yes') return kind === 'statement' ? null : 'YES';
  return answer === 'no' ? null : 'UNCLEAR';
}

const RANK = { YES: 0, UNCLEAR: 1, NONE: 2 } as const;
/** The order in which cases, and the answers of one case, are shown to a person. */
export const safetyRank = (attention: SafetyAttention | null): number => RANK[attention ?? 'NONE'];

/**
 * Every safety question of the set with its answer, and every answer whose key the set does not know:
 * what needs a person first, then in the order of the set.
 */
export function readSafetyAnswers(
  set: SafetyQuestions,
  answers: readonly StoredAnswer[],
): readonly SafetyAnswer[] {
  const known = new Set([...set.questions.map((q) => q.question_key), ...calmOutsideTheSet(set)]);
  const entry = (
    questionKey: string,
    prompt: string | null,
    kind: SafetyAnswerKind,
  ): SafetyAnswer => {
    const stored = answers.find((a) => a.questionKey === questionKey);
    const answer = valueOf(stored);
    const earlier = Object.freeze([...(stored?.earlier ?? [])]);
    const [attention = null] = [answer, ...earlier]
      .map((value) => attentionOf(kind, value))
      .sort((a, b) => safetyRank(a) - safetyRank(b));
    return Object.freeze({
      questionKey,
      prompt,
      kind,
      answer,
      earlier,
      attention,
    });
  };
  const entries = [
    ...set.questions.flatMap((q) => {
      const kind = kindOf(q);
      return kind === 'other' ? [] : [entry(q.question_key, q.prompt, kind)];
    }),
    ...answers
      .filter((a) => !known.has(a.questionKey))
      .map((a) => entry(a.questionKey, null, 'unknown')),
  ];
  return Object.freeze(entries.sort((a, b) => safetyRank(a.attention) - safetyRank(b.attention)));
}

/** What the answers of a case ask for, the strongest first; `null` when they ask for nothing. */
export const safetyAttention = (
  set: SafetyQuestions,
  answers: readonly StoredAnswer[],
): SafetyAttention | null => readSafetyAnswers(set, answers)[0]?.attention ?? null;
