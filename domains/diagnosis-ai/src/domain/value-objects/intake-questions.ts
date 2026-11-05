import { isRecord, isText, isToken } from './checks.js';

/**
 * The governed intake question set (FIX-HO-004 decisions D1 to D3; specification amendment A-17).
 * The questions, the safety questions and the wording shown for each outcome of the submit-time
 * safety check are the founder's and counsel's content (OD-W2-03, OD-W2-04, OD-W2-07). None of it
 * is invented here: the placeholder set below is NOT FOR RELEASE, says so in every prompt, and is
 * refused by `assertReleaseIntakeQuestions`. The set arrives as governed data (like the media
 * limits), so real content needs no client release.
 */
export type IntakeSection = 'intake' | 'safety';
export type IntakeAnswerType = 'text' | 'yes_no';
export type IntakeOutcome = 'allow' | 'review' | 'deny';
export type IntakeReleaseStatus = 'NOT_FOR_RELEASE' | 'GOVERNED';

export interface IntakeQuestion {
  readonly question_key: string;
  readonly section: IntakeSection;
  readonly prompt: string;
  readonly answer_type: IntakeAnswerType;
  readonly required: boolean;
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

const mark = (what: string, decision: string): string =>
  `PLACEHOLDER (not for release): ${what}. The real wording is supplied by ${decision}.`;

/** A function, so that no other source file names the placeholder (the release-gate test). */
export function placeholderIntakeQuestionSet(): IntakeQuestionSet {
  const q = (
    question_key: string,
    section: IntakeSection,
    prompt: string,
    answer_type: IntakeAnswerType,
    required: boolean,
  ): IntakeQuestion => Object.freeze({ question_key, section, prompt, answer_type, required });
  return Object.freeze({
    question_set_id: PLACEHOLDER_SET_ID,
    version: 0,
    release_status: 'NOT_FOR_RELEASE' as const,
    questions: Object.freeze([
      q(
        'placeholder_issue_description',
        'intake',
        mark('placeholder question 1, describe the issue', 'OD-W2-03'),
        'text',
        true,
      ),
      q(
        'placeholder_intake_2',
        'intake',
        mark('placeholder question 2, a yes or no question', 'OD-W2-03'),
        'yes_no',
        false,
      ),
      q(
        'placeholder_intake_3',
        'intake',
        mark('placeholder question 3, an optional note', 'OD-W2-03'),
        'text',
        false,
      ),
      q(
        'placeholder_safety_1',
        'safety',
        mark('placeholder safety question 1', 'OD-W2-04'),
        'yes_no',
        true,
      ),
      q(
        'placeholder_safety_2',
        'safety',
        mark('placeholder safety question 2', 'OD-W2-04'),
        'yes_no',
        true,
      ),
    ]),
    outcome_notices: Object.freeze([
      Object.freeze({
        outcome: 'allow' as const,
        text: mark('the safety check allowed this case to continue', 'OD-W2-04 and counsel'),
      }),
      Object.freeze({
        outcome: 'review' as const,
        text: mark(
          'the safety check asked for a person to review this case',
          'OD-W2-04 and counsel',
        ),
      }),
      Object.freeze({
        outcome: 'deny' as const,
        text: mark('the safety check did not allow this case to continue', 'OD-W2-04 and counsel'),
      }),
    ]),
  });
}

/** A malformed set is a `TypeError` (a code defect); the message never names a prompt or notice. */
export function assertIntakeQuestionSet(
  set: unknown,
  operation: string,
): asserts set is IntakeQuestionSet {
  if (!isRecord(set)) throw new TypeError(`${operation}: the question set must be an object`);
  const s = set as Record<string, unknown>;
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
      typeof item.required !== 'boolean'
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
}
