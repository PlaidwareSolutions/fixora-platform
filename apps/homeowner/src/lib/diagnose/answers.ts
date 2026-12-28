import type { IntakeQuestionSetResponse } from '@fixora/api-client';

/**
 * Answer handling of the intake screen (FIX-HO-004 D6, D7). Values live in component memory only.
 * A text question holds a string, a yes/no question holds `'yes'`, `'no'` or `''` (not chosen). The
 * wire value is a string or a boolean; nothing here reads an answer to decide anything about
 * safety, only whether a required question was left empty or a statement was not confirmed.
 */
export type Question = IntakeQuestionSetResponse['questions'][number];
export type Section = Question['section'];
export type Values = Readonly<Record<string, string>>;
export type SavedAnswers = readonly { readonly question_key: string; readonly answer: unknown }[];

/** The form text of a saved wire answer; an answer of an unexpected type is shown as not answered. */
export function fromWire(question: Question, answer: unknown): string {
  if (question.answer_type === 'yes_no') {
    if (answer === true) return 'yes';
    if (answer === false) return 'no';
    return '';
  }
  return typeof answer === 'string' ? answer : '';
}

/** The wire value of a form value, or `undefined` when there is nothing to send. */
export function toWire(question: Question, value: string): string | boolean | undefined {
  if (question.answer_type === 'yes_no') {
    if (value === 'yes') return true;
    if (value === 'no') return false;
    return undefined;
  }
  return value.trim() === '' ? undefined : value;
}

export function savedValues(questions: readonly Question[], saved: SavedAnswers): Values {
  const out: Record<string, string> = {};
  for (const question of questions) {
    const found = saved.find((answer) => answer.question_key === question.question_key);
    out[question.question_key] = found === undefined ? '' : fromWire(question, found.answer);
  }
  return out;
}

/** The value in view: what the person typed, else what the server holds. */
export function currentValue(question: Question, draft: Values, saved: Values): string {
  return draft[question.question_key] ?? saved[question.question_key] ?? '';
}

/** The answers of a section that differ from what the server holds and can be sent. */
export interface Change {
  readonly question: Question;
  readonly wire: string | boolean;
}
export function changesOf(
  questions: readonly Question[],
  section: Section,
  draft: Values,
  saved: Values,
): readonly Change[] {
  const out: Change[] = [];
  for (const question of questions) {
    if (question.section !== section) continue;
    const value = currentValue(question, draft, saved);
    if (value === (saved[question.question_key] ?? '')) continue;
    const wire = toWire(question, value);
    if (wire !== undefined) {
      out.push({ question, wire });
    } else if (question.answer_type === 'text' && (saved[question.question_key] ?? '') !== '') {
      // clearing a saved text answer is sent as an empty answer: the API keeps one current answer
      // per question and accepts the empty string (it cannot be deleted, only emptied)
      out.push({ question, wire: '' });
    }
  }
  return out;
}

/**
 * A statement to read and confirm, by the server's key (`..._understood_...`). A No there says that
 * it was not understood, so the page asks to read it again. A No to any other question is an answer.
 */
export const isStatement = (question: Question): boolean =>
  question.answer_type === 'yes_no' && /(?:^|_)understood_/.test(question.question_key);

/**
 * Required questions of a section left empty, or statements answered No: the UX check; the server
 * decides what it accepts.
 */
export function missingRequired(
  questions: readonly Question[],
  section: Section,
  draft: Values,
  saved: Values,
): readonly string[] {
  return questions
    .filter(
      (question) =>
        question.section === section &&
        question.required &&
        (toWire(question, currentValue(question, draft, saved)) === undefined ||
          (isStatement(question) && currentValue(question, draft, saved) === 'no')),
    )
    .map((question) => question.question_key);
}

export const SECTION_ORDER: readonly Section[] = ['intake', 'safety'];
