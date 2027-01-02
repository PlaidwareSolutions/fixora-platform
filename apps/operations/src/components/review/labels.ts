import type { HumanReviewQueueEntry } from '@fixora/api-client';
import { whenText } from '@fixora/staff-shell';

import { readableStatus } from '../../lib/words';

type Held = Pick<HumanReviewQueueEntry, 'hold_reasons' | 'safety_answer_attention'>;

/** Plain labels for the server's closed values. Functional text; the values are the server's. */
export const HOLD_LABEL: Readonly<Record<HumanReviewQueueEntry['hold_reasons'][number], string>> = {
  SAFETY_CHECK_REFUSED: 'Safety check refused',
  NO_ACTIVE_SAFETY_POLICY: 'No active safety policy (held for a person)',
  SAFETY_POLICY_REVIEW_REQUIRED: 'The safety policy asked for a person (held for a person)',
  MEDIA_FAILED: 'An upload failed',
};

/**
 * What the answers to the safety questions ask for (G-HO-004-1), or `undefined`. An API from before
 * the field says nothing about it, so nothing is said here either.
 */
export function safetyAnswerLabel(item: Pick<Held, 'safety_answer_attention'>): string | undefined {
  if (item.safety_answer_attention === 'YES') return 'A safety question was answered yes';
  if (item.safety_answer_attention === 'UNCLEAR') return 'A safety question has no clear answer';
  return undefined;
}

export function holdLabels(item: Held): string {
  const answer = safetyAnswerLabel(item);
  const reasons = item.hold_reasons.map((reason) =>
    // the answers alone may be why: the page does not say that the policy asked
    answer !== undefined && reason === 'SAFETY_POLICY_REVIEW_REQUIRED'
      ? 'Held for a person'
      : HOLD_LABEL[reason],
  );
  const all = answer === undefined ? reasons : [answer, ...reasons];
  return all.length === 0 ? 'None' : all.join('; ');
}

/** What a case's status after a step means for it, as a sentence; nothing for a closed case, which the message says. */
export function afterStep(status: string): string {
  if (status === 'CLOSED') return '';
  if (status === 'CUSTOMER_DECISION') return ' The case now waits for the household to decide.';
  return ` The case status is now: ${readableStatus(status)}.`;
}

/** A short reference for display: the first block of the identifier. Not a secret; ids are in the address. */
export const shortRef = (id: string): string => id.slice(0, 8);

/** A time inside a sentence, as every staff screen writes it. */
export const when = (iso: string): string => whenText(iso);

export function startedBy(
  reviewer: string | null,
  userId: string | undefined,
): 'Not started' | 'You' | 'Another reviewer' {
  if (reviewer === null) return 'Not started';
  return reviewer === userId ? 'You' : 'Another reviewer';
}
