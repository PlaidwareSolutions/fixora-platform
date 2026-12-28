import { isRecord, isText, isToken } from './checks.js';
import { draft } from './placeholder-mark.js';

/**
 * The governed intake question set (FIX-HO-004 decisions D1 to D3; specification amendment A-17).
 * The questions, the safety questions and the wording shown for each outcome of the submit-time
 * safety check are the founder's and counsel's content (OD-W2-03, OD-W2-04, OD-W2-07). The set below
 * is a draft (owner decision 2026-12-26): it reads as the finished product, ends each card with
 * "(Placeholder)", is NOT FOR RELEASE and is refused by `assertReleaseIntakeQuestions`. The set
 * arrives as governed data (like the media limits), so real content needs no client release.
 *
 * The two safety prompts are sentences to read, not hazard questions: no answer stops a case, and
 * which ones will is the owner's and counsel's decision (OD-W2-04, gap G-HO-004-1). A yes to a hazard
 * question, and any answer that cannot be read, already brings the case to a person before the others
 * (`safety-answers.ts`), but the safety policy sees only how many answers there are, and nobody is
 * paged. So a prompt such as "Do you smell gas?" waits for that decision, and the first question asks
 * only what the person sees and says before anything is typed that nobody is alerted.
 *
 * A key belongs to one statement: an answer is stored under it, so a changed statement gets a new
 * key, never the old one, and a changed text gets the next version of the set. A key with
 * `understood_` is a statement to confirm: the app asks a person who answers No to read it again. A
 * hazard question never gets such a key, because a No there is an answer: the `meaning` of a question
 * and its key have to agree, and `assertIntakeQuestionSet` refuses a set in which they do not.
 */
export type IntakeSection = 'intake' | 'safety';
export type IntakeAnswerType = 'text' | 'yes_no';
/**
 * What a yes or no question is, said by whoever writes the set (G-HO-004-1). `YES_IS_DANGER`: a yes
 * brings the case to a person. `STATEMENT`: something to confirm. `NOT_SAFETY`: about the problem.
 * There is no value for a question whose NO is the danger: word it so that the yes is. A question
 * without a value is read as `YES_IS_DANGER`, and no release takes it. Never sent to a client.
 */
export type IntakeMeaning = 'YES_IS_DANGER' | 'STATEMENT' | 'NOT_SAFETY';
export type IntakeOutcome = 'allow' | 'review' | 'deny';
export type IntakeReleaseStatus = 'NOT_FOR_RELEASE' | 'GOVERNED';

export interface IntakeQuestion {
  readonly question_key: string;
  readonly section: IntakeSection;
  readonly prompt: string;
  readonly answer_type: IntakeAnswerType;
  readonly required: boolean;
  /** Every yes or no question says it; a text question has none. */
  readonly meaning?: IntakeMeaning;
}

/** The wording the server states for one outcome of the safety check; the client shows it verbatim. */
export interface IntakeOutcomeNotice {
  readonly outcome: IntakeOutcome;
  readonly text: string;
}

export interface IntakeQuestionSet {
  readonly question_set_id: string;
  readonly version: number;
  readonly release_status: IntakeReleaseStatus;
  readonly questions: readonly IntakeQuestion[];
  readonly outcome_notices: readonly IntakeOutcomeNotice[];
}

const OUTCOMES: readonly IntakeOutcome[] = ['allow', 'review', 'deny'];
const SECTIONS: readonly IntakeSection[] = ['intake', 'safety'];
const ANSWER_TYPES: readonly IntakeAnswerType[] = ['text', 'yes_no'];

const PLACEHOLDER_SET_ID = 'intake-placeholder-not-for-release';

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderIntakeQuestionSet(): IntakeQuestionSet {
  const q = (
    question_key: string,
    section: IntakeSection,
    prompt: string,
    answer_type: IntakeAnswerType,
    required: boolean,
    meaning?: IntakeMeaning,
  ): IntakeQuestion =>
    Object.freeze({
      question_key,
      section,
      prompt,
      answer_type,
      required,
      ...(meaning === undefined ? {} : { meaning }),
    });
  return Object.freeze({
    question_set_id: PLACEHOLDER_SET_ID,
    version: 2,
    release_status: 'NOT_FOR_RELEASE' as const,
    questions: Object.freeze([
      q(
        'placeholder_issue_description',
        'intake',
        'If there is danger right now, leave the home first, then call 911 or the gas company. Nobody is alerted by what you write here. What is the problem? Tell us what you see and when it started.',
        'text',
        true,
      ),
      q(
        'placeholder_happened_before',
        'intake',
        'Has this happened before?',
        'yes_no',
        false,
        'NOT_SAFETY',
      ),
      q(
        'placeholder_anything_else',
        'intake',
        draft('Is there anything else we should know, such as the make or age of the equipment?'),
        'text',
        false,
      ),
      q(
        'placeholder_understood_emergency',
        'safety',
        'If there is danger right now, leave the home first, then call 911 or the gas company. Fixora is not an emergency service. Have you read and understood this?',
        'yes_no',
        true,
        'STATEMENT',
      ),
      q(
        'placeholder_understood_not_watched',
        'safety',
        draft(
          'Your answers here are saved with your case. Nobody is alerted by them, and they do not tell you that your home is safe. Have you read and understood this?',
        ),
        'yes_no',
        true,
        'STATEMENT',
      ),
    ]),
    outcome_notices: Object.freeze([
      Object.freeze({
        outcome: 'allow' as const,
        text: draft(
          'This case was not stopped. That does not mean that your home is safe. If something feels unsafe, leave the home and call 911 or the gas company. Fixora is not an emergency service.',
        ),
      }),
      Object.freeze({
        outcome: 'review' as const,
        text: draft(
          'No result is shown for this case until a person has reviewed it. This message does not send anybody to your home. If something feels unsafe, leave the home and call 911 or the gas company. Fixora is not an emergency service.',
        ),
      }),
      Object.freeze({
        outcome: 'deny' as const,
        text: draft(
          'We cannot continue an online assessment for this problem. If there is danger, leave the home and call 911 or the gas company. Fixora has not called anyone for you.',
        ),
      }),
    ]),
  });
}

/** The app's own reading of a statement: `understood_` at a word boundary of the key. */
const isStatementKey = (key: string): boolean => /(?:^|_)understood_/.test(key);

/** Whether what a question says it is agrees with its key, its section and its answer type. */
function meaningFits(q: Record<string, unknown>): boolean {
  if (q.answer_type !== 'yes_no') return q.section === 'intake' && q.meaning === undefined;
  const statement = isStatementKey(String(q.question_key));
  if (q.meaning === undefined) return !statement;
  if (q.meaning === 'NOT_SAFETY') return q.section === 'intake' && !statement;
  if (q.meaning === 'STATEMENT') return q.section === 'safety' && statement;
  return q.meaning === 'YES_IS_DANGER' && q.section === 'safety' && !statement;
}

/** A malformed set is a `TypeError` (a code defect); the message never names a prompt or notice. */
export function assertIntakeQuestionSet(
  set: unknown,
  operation: string,
): asserts set is IntakeQuestionSet {
  if (!isRecord(set)) throw new TypeError(`${operation}: the question set must be an object`);
  const s: Record<string, unknown> = set;
  if (!isText(s.question_set_id, 100)) throw new TypeError(`${operation}: question_set_id`);
  if (typeof s.version !== 'number' || !Number.isSafeInteger(s.version) || s.version < 0) {
    throw new TypeError(`${operation}: version`);
  }
  if (s.release_status !== 'NOT_FOR_RELEASE' && s.release_status !== 'GOVERNED') {
    throw new TypeError(`${operation}: release_status`);
  }
  const questions: unknown = s.questions;
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new TypeError(`${operation}: questions must be a non-empty list`);
  }
  const keys = new Set<string>();
  for (const item of questions as unknown[]) {
    if (
      !isRecord(item) ||
      !isToken(item.question_key) ||
      keys.has(item.question_key) ||
      !SECTIONS.includes(item.section as IntakeSection) ||
      !isText(item.prompt, 1000) ||
      !ANSWER_TYPES.includes(item.answer_type as IntakeAnswerType) ||
      typeof item.required !== 'boolean' ||
      !meaningFits(item)
    ) {
      throw new TypeError(`${operation}: a question is malformed or repeated`);
    }
    keys.add(item.question_key);
  }
  const notices: unknown = s.outcome_notices;
  if (
    !Array.isArray(notices) ||
    notices.length !== OUTCOMES.length ||
    !OUTCOMES.every((o) => (notices as unknown[]).some((n) => isRecord(n) && n.outcome === o)) ||
    !(notices as unknown[]).every((n) => isRecord(n) && isText(n.text, 2000))
  ) {
    throw new TypeError(`${operation}: outcome_notices must hold one notice for each outcome`);
  }
}

/** Release gate (D2): a missing or not-for-release set is refused. */
export function assertReleaseIntakeQuestions(set: IntakeQuestionSet | undefined): void {
  if (set === undefined) {
    throw new Error(
      'assertReleaseIntakeQuestions: no governed intake question set was supplied and the placeholder is not for release (OD-W2-03, OD-W2-04)',
    );
  }
  assertIntakeQuestionSet(set, 'assertReleaseIntakeQuestions');
  if (set.release_status !== 'GOVERNED') {
    throw new Error(
      'assertReleaseIntakeQuestions: the intake question set is marked not for release (OD-W2-03, OD-W2-04)',
    );
  }
  // what a yes means is said for each question, never guessed from its section or its key
  if (set.questions.some((q) => q.answer_type === 'yes_no' && q.meaning === undefined)) {
    throw new Error(
      'assertReleaseIntakeQuestions: a yes or no question does not say what it means (OD-W2-04)',
    );
  }
}
