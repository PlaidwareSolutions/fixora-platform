import type { ModelEvaluationAgreementResponse } from '@fixora/api-client';

import { valueText } from '../analytics/rules';
import type { VersionSet } from './versions';

/**
 * The words of the evaluation evidence on the AI versions screen (FIX-MGMT-007 Part 2, D-16 to
 * D-19). Nothing here decides what may be shown and nothing is worked out: a figure is the server's
 * answer (FIX-INT-006), printed as the counts sent or as the words of why it is withheld, never as
 * zero and never as a percentage. An answer that is not of the set asked for reads as not read
 * (fail closed).
 */

/** One evidence read: what the server answered, or the support reference of the read that failed. */
export type Evidence<T> =
  | { readonly state: 'read'; readonly data: T }
  | {
      readonly state: 'unread';
      /** The refusal's closed id, or `malformed` for an answer that was not as asked or not well formed. */
      readonly why: string;
      readonly reference: string | undefined;
    };

/** The closed state an unread evidence read is reported with: which read, and why. */
export const unreadStates = (evidence: {
  readonly active: Evidence<unknown> | undefined;
  readonly pending: Evidence<unknown> | undefined;
  readonly cost: Evidence<unknown>;
}): readonly { readonly state: string; readonly reference: string | undefined }[] =>
  (
    [
      ['agreement', evidence.active],
      ['agreement', evidence.pending],
      ['cost', evidence.cost],
    ] as const
  ).flatMap(([what, read]) =>
    read?.state === 'unread' ? [{ state: `${what}:${read.why}`, reference: read.reference }] : [],
  );

/** Whether an answer is of exactly the version set that was asked for. */
export const ofSet = (answer: VersionSet, asked: VersionSet): boolean =>
  answer.model_version_id === asked.model_version_id &&
  answer.prompt_version_id === asked.prompt_version_id &&
  answer.rule_version_id === asked.rule_version_id;

export interface AgreementRow {
  readonly key: 'evaluations' | 'review_agreement' | 'technician_confirmed';
  readonly label: string;
  readonly text: string;
}

const ROWS: readonly {
  readonly key: AgreementRow['key'];
  readonly label: string;
  readonly kind: 'COUNT' | 'RATIO';
}[] = [
  { key: 'evaluations', label: 'Evaluations recorded', kind: 'COUNT' },
  {
    key: 'review_agreement',
    label: 'Agreed with the human review, of those a person reviewed',
    kind: 'RATIO',
  },
  {
    key: 'technician_confirmed',
    label: 'Reached the technician stage (a count, not agreement)',
    kind: 'COUNT',
  },
];

/** The three figures of one version set, each as the server answered it. */
export function agreementRows(answer: ModelEvaluationAgreementResponse): readonly AgreementRow[] {
  return ROWS.map(({ key, label, kind }) => {
    const value = Object.hasOwn(answer, key) ? answer[key] : undefined;
    return {
      key,
      label,
      // a figure the answer does not hold reads as withheld, never as a number
      text: valueText(value ?? { status: 'WITHHELD' }, kind),
    };
  });
}

const isMinimum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** What the composed minimum means for these figures (OD-W9-15: the server composes 10 at region or market level). */
export const agreementMinimumText = (answer: ModelEvaluationAgreementResponse): string => {
  if (!isMinimum(answer.minimum_group_size)) {
    return 'Every figure is withheld: the server gave no smallest group that may be shown.';
  }
  const size = String(answer.minimum_group_size);
  const rounding = isMinimum(answer.rounded_to)
    ? `, and a figure that is shown is rounded down to a multiple of ${String(answer.rounded_to)}`
    : '';
  return `A figure is shown only when it is made of at least ${size} distinct homes${rounding}; for agreement that includes the number that did not agree. A smaller one is withheld. This page adds no arithmetic of its own.`;
};

export const EVIDENCE_STANDING_TEXT =
  'Evaluation figures are shown beside each version set as the server answers them: counts from consenting households only, each shown or withheld by the server, and nothing is worked out from them here. They are of the exact set of three versions named, so a set that has not run yet has no figures of its own: before it runs, the evidence is what the evidence reference names. The figures inform the person deciding and decide nothing.';

export const UNREAD_TEXT =
  'The evaluation figures of this set could not be read. Nothing else on this page depends on them.';
