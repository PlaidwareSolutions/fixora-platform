import type { ApiFailure } from '@fixora/api-client';

import { RECENT_SIGN_IN_CODE } from '../access';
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
  | 'write_rejected'
  // the manual actions (FIX-OPSW-011 D-5)
  | 'second_person'
  | 'fresh_sign_in'
  | 'recent_sign_in'
  | 'action_changed'
  | 'action_not_found'
  | 'target_not_allowed'
  | 'kind_unknown'
  | 'case_not_open'
  | 'reason_required'
  | 'money_unnamed'
  // the operational search (FIX-OPSW-003 D-2, D-7)
  | 'search_key_unsupported'
  | 'search_email_not_permitted'
  | 'search_invalid';

export type CaseRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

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
    OPERATIONS_SECOND_PERSON_REQUIRED: { id: 'second_person', effect: 'keep' },
    OPERATIONS_FRESH_SIGN_IN_REQUIRED: { id: 'fresh_sign_in', effect: 'step_up' },
    [RECENT_SIGN_IN_CODE]: { id: 'recent_sign_in', effect: 'step_up' },
    OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED: { id: 'action_changed', effect: 'refetch' },
    OPERATIONS_MANUAL_ACTION_NOT_FOUND: { id: 'action_not_found', effect: 'refetch' },
    OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED: { id: 'target_not_allowed', effect: 'keep' },
    OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN: { id: 'kind_unknown', effect: 'keep' },
    OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN: { id: 'case_not_open', effect: 'refetch' },
    OPERATIONS_MANUAL_ACTION_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
    OPERATIONS_MONEY_AMOUNT_UNNAMED: { id: 'money_unnamed', effect: 'keep' },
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
    title: 'Fixora did not accept what was sent',
    body: 'Nothing was changed and what you typed is kept. Read the case again and retry, or ask your lead.',
  },
  second_person: {
    title: 'A second person must authorize this',
    body: 'The person who proposed an action of this kind cannot authorize it. Ask another staff member.',
  },
  fresh_sign_in: {
    title: 'Sign in again to authorize this',
    body: 'This kind needs a recent sign-in. Sign in again, then authorize it.',
  },
  recent_sign_in: {
    title: 'Sign in again to execute this',
    body: 'Executing a manual action needs a sign-in from the last 15 minutes. Sign in again, then confirm it again.',
  },
  action_changed: {
    title: 'The manual action has moved on',
    body: 'Someone else changed it first. The case was read again; check its state before you act.',
  },
  action_not_found: {
    title: 'That manual action was not found',
    body: 'The case was read again.',
  },
  target_not_allowed: {
    title: 'This kind cannot act on the record the case is about',
    body: 'Nothing was proposed. Choose another kind, or ask your lead.',
  },
  kind_unknown: {
    title: 'This kind of manual action is not available',
    body: 'Nothing was proposed. Fixora does not offer this kind here.',
  },
  case_not_open: {
    title: 'The case is no longer open',
    body: 'A manual action serves an open case only. The case was read again.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Nothing was proposed. Choose a reason from the list.',
  },
  money_unnamed: {
    title: 'No money action can be authorized yet',
    body: 'The amount above which a second person is needed is not named, so Fixora refuses every money action.',
  },
  search_key_unsupported: {
    title: 'Search by this is not allowed',
    body: 'Search takes the full reference of a case, customer, work order or payment, or an exact email address if you hold the email search permission. Names, street addresses, phone numbers and parts of a reference are refused. Nothing was searched.',
  },
  search_email_not_permitted: {
    title: 'You cannot search by email address',
    body: 'Searching by email needs the email search permission, which your role does not hold. Search by the reference of the case, customer, work order or payment instead. Nothing was searched.',
  },
  search_invalid: {
    title: 'The search was not sent as expected',
    body: 'Type the reference of a case, customer, work order or payment, or an email address of at most 254 characters and search again. Nothing was searched.',
  },
});

export function caseCopy(id: CaseRefusal['id']): RefusalCopy {
  return (CASE_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? REFUSAL_COPY[id as RefusalId];
}
