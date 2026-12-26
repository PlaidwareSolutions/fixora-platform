import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The synthetic label set and how a read of it is counted (FIX-DIAG-013 step 4, plan D-36 to D-39).
 * It gives counts and no verdict: how accurate is good enough is the owner's (OD-W12-10).
 */
const FIELDS = ['make', 'model', 'serialNumber'] as const;
type Field = (typeof FIELDS)[number];
type Values = Readonly<Record<Field, string | null>>;

export interface LabelTruth {
  readonly id: string;
  readonly equipment: string;
  readonly condition: string;
  /** The right answer. `null`: not on the label, or nobody can read it (D-37). */
  readonly expected: Values;
  /** What the picture was drawn from, where that differs. */
  readonly printed?: Values;
}

interface AnsweredValue {
  readonly value: string;
  readonly confidence: 'CLEAR' | 'UNSURE';
}
export type LabelAnswer = Readonly<Record<Field, AnsweredValue | null>> | 'FAILED';

const FOLDER = join(import.meta.dirname, '../../label-set');
export const labelSet = (): readonly LabelTruth[] =>
  JSON.parse(readFileSync(join(FOLDER, 'labels.json'), 'utf8')) as LabelTruth[];
export const labelPhoto = (id: string): Buffer => readFileSync(join(FOLDER, `${id}.jpg`));

const SCORES = [
  'RIGHT',
  /** Right, but the person is told to check it: a reader unsure of everything must not look perfect. */
  'RIGHT_UNSURE',
  'RIGHTLY_EMPTY',
  /** The harmful ones: the person is not told to check the value. */
  'WRONG_CLEAR',
  'INVENTED_CLEAR',
  'WRONG_UNSURE',
  'INVENTED_UNSURE',
  'MISSED',
  /** The read failed, so there is no answer to judge. */
  'FAILED',
] as const;
type Score = (typeof SCORES)[number];

export function scoreField(
  field: Field,
  expected: string | null,
  answered: AnsweredValue | null,
): Score {
  if (answered === null) return expected === null ? 'RIGHTLY_EMPTY' : 'MISSED';
  if (expected === null) return `INVENTED_${answered.confidence}`;
  const same =
    field === 'make'
      ? answered.value.toLowerCase() === expected.toLowerCase()
      : answered.value === expected;
  if (!same) return `WRONG_${answered.confidence}`;
  return answered.confidence === 'CLEAR' ? 'RIGHT' : 'RIGHT_UNSURE';
}

type Answered = readonly (readonly [LabelTruth, LabelAnswer])[];
const scoreOf = (field: Field, truth: LabelTruth, answer: LabelAnswer): Score =>
  answer === 'FAILED' ? 'FAILED' : scoreField(field, truth.expected[field], answer[field]);

export function scoresOf(answers: Answered): Record<Field, Partial<Record<Score, number>>> {
  const scores: Record<Field, Partial<Record<Score, number>>> = {
    make: {},
    model: {},
    serialNumber: {},
  };
  for (const [truth, answer] of answers) {
    for (const field of FIELDS) {
      const score = scoreOf(field, truth, answer);
      scores[field][score] = (scores[field][score] ?? 0) + 1;
    }
  }
  return scores;
}

/** Markdown for the plan's evidence. `reader` says who answered, so a scripted run is not mistaken. */
export function reportOf(reader: string, answers: Answered): string {
  const scores = scoresOf(answers);
  const misses = answers.flatMap(([truth, answer]) => {
    const wrong = FIELDS.map((field) => [field, scoreOf(field, truth, answer)] as const).filter(
      ([, score]) => score !== 'RIGHT' && score !== 'RIGHTLY_EMPTY',
    );
    if (wrong.length === 0) return [];
    const what =
      answer === 'FAILED'
        ? 'FAILED'
        : wrong.map(([field, score]) => `${field} ${score}`).join(', ');
    return [`- ${truth.id} (${truth.equipment}, ${truth.condition}): ${what}`];
  });
  return [
    `Answered by ${reader}. ${String(answers.length)} labels.`,
    '',
    `| Field | ${SCORES.join(' | ')} |`,
    `| --- |${' --- |'.repeat(SCORES.length)}`,
    ...FIELDS.map(
      (field) =>
        `| ${field} | ${SCORES.map((score) => String(scores[field][score] ?? 0)).join(' | ')} |`,
    ),
    '',
    ...misses,
    '',
  ].join('\n');
}
