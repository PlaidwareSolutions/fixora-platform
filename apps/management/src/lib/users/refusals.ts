import type { ApiFailure } from '@fixora/api-client';

import {
  BASE_REFUSAL_COPY,
  type BaseRefusalId,
  type Mapped,
  type Refusal,
  type RefusalCopy,
  refusalWith,
} from '../commands/refusals';

/**
 * The Customer & Identity codes the access routes this screen calls answer (FIX-MGMT-012 D-7; the
 * routes' `x-fixora-error-codes`, held to this table by `refusals.test.ts`). Everything else is the
 * base mapping, which denies by default. Only closed `details` values are read: the fields a
 * request refusal names, and the account status a transition or restriction refusal names; no
 * server prose and no identifier reaches the screen.
 */

export type UserRefusalId =
  | 'request_invalid'
  | 'reason_required'
  | 'transition_not_allowed'
  | 'subject_restricted'
  | 'household_owner_required'
  | 'state_invalid'
  | 'erased'
  | 'user_not_found'
  | 'write_rejected'
  | 'role_not_found'
  | 'scope_not_allowed'
  | 'second_person'
  | 'already_proposed'
  | 'request_not_found'
  | 'proposer_ineligible'
  | 'last_decider';

/** The request fields a refusal can name (the bodies and queries of these routes). */
export const USER_FIELDS = [
  'reason',
  'role_key',
  'scope',
  'expected_version',
  'kind',
  'user_id',
  'role_assignment_id',
  'email',
  'status',
  'after',
  'limit',
  'body',
] as const;
export type UserField = (typeof USER_FIELDS)[number];

const ACCOUNT_STATUSES = ['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'CLOSED'] as const;
type AccountStatusName = (typeof ACCOUNT_STATUSES)[number];

/** An account status in plain words. */
export const STATUS_TEXT: Readonly<Record<AccountStatusName, string>> = Object.freeze({
  PENDING_VERIFICATION: 'waiting for verification',
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  CLOSED: 'closed',
});

export interface UserRefusal extends Refusal<UserRefusalId> {
  /** The fields a `request_invalid` names, from the closed set; empty when none is known. */
  readonly fields?: readonly UserField[];
}

export const USER_CODES: Readonly<Record<string, Mapped<UserRefusalId>>> = Object.freeze({
  IDENTITY_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  IDENTITY_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
  // the account or the request moved on since it was read: read it again before anything else
  IDENTITY_TRANSITION_NOT_ALLOWED: { id: 'transition_not_allowed', effect: 'refetch' },
  IDENTITY_ACCOUNT_RESTRICTED: { id: 'subject_restricted', effect: 'refetch' },
  IDENTITY_HOUSEHOLD_OWNER_REQUIRED: { id: 'household_owner_required', effect: 'keep' },
  IDENTITY_STATE_INVALID: { id: 'state_invalid', effect: 'keep' },
  IDENTITY_USER_ERASED: { id: 'erased', effect: 'refetch' },
  IDENTITY_USER_NOT_FOUND: { id: 'user_not_found', effect: 'refetch' },
  IDENTITY_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  // the catalog is data: a role gone since the screen read it is read again
  IDENTITY_ROLE_NOT_FOUND: { id: 'role_not_found', effect: 'refetch' },
  IDENTITY_ROLE_SCOPE_NOT_ALLOWED: { id: 'scope_not_allowed', effect: 'keep' },
  IDENTITY_SECOND_PERSON_REQUIRED: { id: 'second_person', effect: 'keep' },
  IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED: { id: 'already_proposed', effect: 'refetch' },
  IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND: { id: 'request_not_found', effect: 'refetch' },
  IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE: { id: 'proposer_ineligible', effect: 'keep' },
  IDENTITY_LAST_ROLE_CHANGE_DECIDER: { id: 'last_decider', effect: 'keep' },
});

const has = (record: Readonly<Record<string, unknown>>, key: string): boolean =>
  Object.hasOwn(record, key);

function statusOf(value: unknown): AccountStatusName | undefined {
  return typeof value === 'string' && (ACCOUNT_STATUSES as readonly string[]).includes(value)
    ? (value as AccountStatusName)
    : undefined;
}

function fieldsOf(details: Readonly<Record<string, unknown>>): readonly UserField[] {
  const raw = has(details, 'fields') ? details.fields : undefined;
  if (!Array.isArray(raw)) return [];
  return USER_FIELDS.filter((field) => raw.includes(field));
}

/** The role is held: a press again after a lost answer, or someone else gave it meanwhile. */
export const roleIsHeld = (failure: ApiFailure): boolean =>
  failure.kind === 'api' &&
  failure.code === 'IDENTITY_TRANSITION_NOT_ALLOWED' &&
  failure.details.machine === 'role_assignment' &&
  failure.details.current_state === 'active';

/** The refusal of a failure on an access route. */
export function userRefusalOf(failure: ApiFailure): UserRefusal {
  const refusal = refusalWith(USER_CODES, failure);
  if (failure.kind !== 'api') return refusal;
  const { details } = failure;
  if (refusal.id === 'request_invalid') return { ...refusal, fields: fieldsOf(details) };
  if (refusal.id === 'transition_not_allowed') {
    if (roleIsHeld(failure)) return { ...refusal, because: 'The account has this role already.' };
    const state = statusOf(has(details, 'current_state') ? details.current_state : undefined);
    return state === undefined
      ? refusal
      : { ...refusal, because: `The account is ${STATUS_TEXT[state]} now.` };
  }
  if (refusal.id === 'subject_restricted') {
    const state = statusOf(has(details, 'account_status') ? details.account_status : undefined);
    return state === undefined
      ? refusal
      : { ...refusal, because: `The account is ${STATUS_TEXT[state]}.` };
  }
  return refusal;
}

const OWN_COPY: Readonly<Record<UserRefusalId, RefusalCopy>> = Object.freeze({
  request_invalid: {
    title: 'The server did not accept what was sent',
    body: 'Check the fields. What you typed is kept.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Give a reason of one line, at most 500 characters. What you typed is kept.',
  },
  transition_not_allowed: {
    title: 'This change is not possible from the account’s current state',
    body: 'The page was read again. Nothing was changed.',
  },
  subject_restricted: {
    title: 'This account cannot receive this change in its current state',
    body: 'The page was read again. Nothing was changed.',
  },
  household_owner_required: {
    title: 'A household must keep an owner',
    body: 'This account owns a household with other members and no one could take over. Nothing was changed.',
  },
  state_invalid: {
    title: 'The server found a record it does not recognise',
    body: 'Nothing was changed. Contact your administrator with the reference below.',
  },
  erased: {
    title: 'This person’s data was erased',
    body: 'Nothing can be attached to an erased account. The page was read again.',
  },
  user_not_found: {
    title: 'That account was not found',
    body: 'The page was read again.',
  },
  write_rejected: {
    title: 'The change was refused by a data rule',
    body: 'Nothing was changed. Read the page again before you act.',
  },
  role_not_found: {
    title: 'That role is not in the catalog any more',
    body: 'The roles were read again. Choose from the roles shown now.',
  },
  scope_not_allowed: {
    title: 'That role cannot be given at this scope',
    body: 'A platform role takes no market; a market role needs one; an organization role is given in the organization. Nothing was changed.',
  },
  second_person: {
    title: 'A second person is required',
    body: 'A staff role is changed only when one person proposes it and another approves it, and a person may not approve a role given to themselves. Nothing was changed.',
  },
  already_proposed: {
    title: 'This change is already proposed',
    body: 'It is waiting for a decision. The page was read again.',
  },
  request_not_found: {
    title: 'That role change request was not found',
    body: 'The requests were read again.',
  },
  proposer_ineligible: {
    title: 'The person who proposed this can no longer propose role changes',
    body: 'It cannot be approved. Decline it, and propose it again if it is still needed.',
  },
  last_decider: {
    title: 'No one would be left to approve staff role changes',
    body: 'This revocation would remove the last active person who can approve them. Nothing was changed.',
  },
});

export function userCopy(id: UserRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}

export function userRefusalCopy(refusal: UserRefusal): RefusalCopy {
  const copy = userCopy(refusal.id);
  return refusal.because === undefined
    ? copy
    : { ...copy, body: `${refusal.because} ${copy.body}` };
}
