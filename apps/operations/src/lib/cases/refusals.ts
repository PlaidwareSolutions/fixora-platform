import type { ApiFailure } from '@fixora/api-client';

import { REFUSAL_COPY, type RefusalCopy, type RefusalId, refusalOf } from '../review/refusals';

/**
 * What the server's refusal of a case call means on screen (FIX-OPSW-010 D-5). The stable `code` is
 * read, never the `message`. The Operations codes the case routes answer have their own closed id and
 * text; everything else (the staff rules, the client states, `VERSION_CONFLICT`) is the review
 * screens' mapping, which denies by default (`refused`, with the reference).
 *
 * Effects: `keep` (stay, the text and any draft are kept), `refetch` (the case is not as shown: read
 * it again; never resend), `second_factor` (the gate's own screen) or `retry`.
 */

export type CaseRefusalId =
  | 'already_assigned'
  | 'case_not_found'
  | 'move_not_allowed'
  | 'not_taken'
  | 'reason_unknown'
  | 'write_rejected';

export type CaseRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'retry';

export interface CaseRefusal {
  readonly id: CaseRefusalId | RefusalId;
  readonly effect: CaseRefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
}

const BY_CODE: Readonly<Record<string, { id: CaseRefusalId; effect: CaseRefusalEffect }>> =
  Object.freeze({
    OPERATIONS_CASE_ALREADY_ASSIGNED: { id: 'already_assigned', effect: 'refetch' },
    OPERATIONS_CASE_NOT_FOUND: { id: 'case_not_found', effect: 'refetch' },
    OPERATIONS_CASE_MOVE_NOT_ALLOWED: { id: 'move_not_allowed', effect: 'refetch' },
    OPERATIONS_WRITE_CONFLICT: { id: 'move_not_allowed', effect: 'refetch' },
    OPERATIONS_CASE_NOT_TAKEN: { id: 'not_taken', effect: 'refetch' },
    OPERATIONS_ESCALATION_REASON_UNKNOWN: { id: 'reason_unknown', effect: 'keep' },
    OPERATIONS_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
    OPERATIONS_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  });

export function caseRefusalOf(failure: ApiFailure): CaseRefusal {
  if (failure.kind === 'api') {
    const mapped = BY_CODE[failure.code];
    if (mapped !== undefined) return { ...mapped, reference: failure.correlationId };
  }
  return refusalOf(failure);
}

/** Plain functional text. Never the server's message, never a note's text. */
const CASE_COPY: Readonly<Record<CaseRefusalId, RefusalCopy>> = Object.freeze({
  already_assigned: {
    title: 'The case already has that assignee',
    body: 'Nothing changed and the case was read again. If someone assigned it at the same moment, the case shows who holds it now.',
  },
  case_not_found: {
    title: 'That case was not found',
    body: 'Check the link, or go back to the queue.',
  },
  move_not_allowed: {
    title: 'The case is no longer in a state that allows this',
    body: 'Someone else changed it first. The case was read again; check what you see before you act.',
  },
  not_taken: {
    title: 'Nobody holds the case',
    body: 'A case is resolved by the person who holds it. The case was read again; take or assign it first.',
  },
  reason_unknown: {
    title: 'That reason is not on the approved list',
    body: 'Nothing was changed. Choose a reason from the list.',
  },
  write_rejected: {
    title: 'The server did not accept what was sent',
    body: 'Nothing was changed and what you typed is kept. Read the case again and retry, or ask your lead.',
  },
});

export function caseCopy(id: CaseRefusal['id']): RefusalCopy {
  return (CASE_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? REFUSAL_COPY[id as RefusalId];
}
