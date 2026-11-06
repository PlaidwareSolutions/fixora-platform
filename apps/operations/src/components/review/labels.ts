import type { HumanReviewQueueEntry } from '@fixora/api-client';

/** Plain labels for the server's closed values. Functional text; the values are the server's. */
export const HOLD_LABEL: Readonly<Record<HumanReviewQueueEntry['hold_reasons'][number], string>> = {
  SAFETY_CHECK_REFUSED: 'Safety check refused',
  NO_ACTIVE_SAFETY_POLICY: 'No active safety policy (held for a person)',
  SAFETY_POLICY_REVIEW_REQUIRED: 'The safety policy asked for a person (held for a person)',
  MEDIA_FAILED: 'An upload failed',
};

export const holdLabels = (reasons: HumanReviewQueueEntry['hold_reasons']): string =>
  reasons.length === 0 ? 'None' : reasons.map((reason) => HOLD_LABEL[reason]).join('; ');

/** A short reference for display: the first block of the identifier. Not a secret; ids are in the address. */
export const shortRef = (id: string): string => id.slice(0, 8);

/** UTC, minute resolution, so a table reads the same in every browser. */
export function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? 'Unknown'
    : `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function startedBy(
  reviewer: string | null,
  userId: string | undefined,
): 'Not started' | 'You' | 'Another reviewer' {
  if (reviewer === null) return 'Not started';
  return reviewer === userId ? 'You' : 'Another reviewer';
}
