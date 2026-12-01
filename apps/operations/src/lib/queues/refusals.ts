import type { ApiFailure } from '@fixora/api-client';

import { REFUSAL_COPY, type RefusalCopy, type RefusalId, refusalOf } from '../review/refusals';

/**
 * What the server's refusal of a queue call means on screen (FIX-OPSW-002 D-5). The stable `code` is
 * read, never the `message`. The Operations codes the three routes answer have their own closed id and
 * text; everything else (the staff rules, the client states, `VERSION_CONFLICT`) is the review
 * screens' mapping, which denies by default (`refused`, with the reference).
 *
 * Effects: `keep` (stay, the text is kept), `refetch` (the case is not as shown: read again; never
 * resend), `second_factor` (the gate's own screen) or `retry`.
 */

export type QueueRefusalId =
  'already_assigned' | 'case_not_found' | 'queue_not_found' | 'move_not_allowed' | 'write_rejected';

export type QueueRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'retry';

export interface QueueRefusal {
  readonly id: QueueRefusalId | RefusalId;
  readonly effect: QueueRefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
}

const BY_CODE: Readonly<Record<string, { id: QueueRefusalId; effect: QueueRefusalEffect }>> =
  Object.freeze({
    OPERATIONS_CASE_ALREADY_ASSIGNED: { id: 'already_assigned', effect: 'refetch' },
    OPERATIONS_CASE_NOT_FOUND: { id: 'case_not_found', effect: 'refetch' },
    OPERATIONS_QUEUE_NOT_FOUND: { id: 'queue_not_found', effect: 'keep' },
    OPERATIONS_CASE_MOVE_NOT_ALLOWED: { id: 'move_not_allowed', effect: 'refetch' },
    OPERATIONS_WRITE_CONFLICT: { id: 'move_not_allowed', effect: 'refetch' },
    OPERATIONS_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
    OPERATIONS_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  });

export function queueRefusalOf(failure: ApiFailure): QueueRefusal {
  if (failure.kind === 'api') {
    const mapped = BY_CODE[failure.code];
    if (mapped !== undefined) return { ...mapped, reference: failure.correlationId };
  }
  return refusalOf(failure);
}

/** Plain functional text. No threshold, target or reason wording is written here. */
const QUEUE_COPY: Readonly<Record<QueueRefusalId, RefusalCopy>> = Object.freeze({
  already_assigned: {
    title: 'The case is already assigned',
    body: 'Nothing changed and the queue was read again. Usually it is already yours; if someone took it at the same moment, it is theirs.',
  },
  case_not_found: {
    title: 'That case was not found',
    body: 'It may have been closed. The queue was read again.',
  },
  queue_not_found: {
    title: 'That queue was not found',
    body: 'Check the link, or go back to the Operations home.',
  },
  move_not_allowed: {
    title: 'The case is no longer in a state that can be taken',
    body: 'Someone else changed it first. The queue was read again; check what you see before you act.',
  },
  write_rejected: {
    title: 'The server did not accept what was sent',
    body: 'Nothing was changed. Read the queue again and retry, or ask your lead.',
  },
});

export function queueCopy(id: QueueRefusal['id']): RefusalCopy {
  return (QUEUE_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? REFUSAL_COPY[id as RefusalId];
}
