import { type ApiFailure, classifyFailure, isOutcomeUnknown } from '@fixora/api-client';

import { MULTI_FACTOR_CODE, RECENT_SIGN_IN_CODE, SESSION_TOO_OLD_CODE } from '../access';

/**
 * What a server refusal means on a Management screen (FIX-MGMT-002 D-6; the Operations form,
 * FIX-OPSW-005 D13 and FIX-OPSW-006 D-7). The stable `code` is read, never the `message`. Every
 * refusal has a closed id, plain text and an effect: `keep` (stay, what was typed is kept),
 * `refetch` (the record is not as shown: read again; nothing is resent), `second_factor` (the gate's
 * own screen), `step_up` (a power action needs a sign-in from the last 15 minutes) or `retry`. A code
 * no table maps is `refused` with the support reference (deny by default): never shown as a success
 * and never retried with a new key. Each screen adds its own domain codes over this base.
 */

export type BaseRefusalId =
  | 'second_factor'
  | 'recent_sign_in'
  | 'session_ended'
  | 'session_limit'
  | 'forbidden'
  | 'not_registered'
  | 'account_restricted'
  | 'unavailable'
  | 'offline'
  | 'timeout'
  | 'rate_limited'
  | 'in_progress'
  | 'conflict'
  | 'key_reused'
  | 'not_found'
  | 'invalid'
  | 'unconfirmed'
  | 'refused';

export type RefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

export interface Refusal<Id extends string = BaseRefusalId> {
  readonly id: Id | BaseRefusalId;
  readonly effect: RefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
  /** An earlier press had no clear answer: "nothing was changed" is not said alone (`withEarlier`). */
  readonly earlierUnknown?: true;
  /** It says what is in force, and an earlier press without a clear answer may have made that. */
  readonly earlierSettled?: true;
  /** Why, in plain words from a closed set of `details`; no server prose. */
  readonly because?: string;
}

export interface Mapped<Id extends string> {
  readonly id: Id | BaseRefusalId;
  readonly effect: RefusalEffect;
}

const BY_CODE: Readonly<Record<string, Mapped<BaseRefusalId>>> = Object.freeze({
  [MULTI_FACTOR_CODE]: { id: 'second_factor', effect: 'second_factor' },
  [RECENT_SIGN_IN_CODE]: { id: 'recent_sign_in', effect: 'step_up' },
  // the app signs out on this code (the shared session-limit guard); nothing typed is kept
  [SESSION_TOO_OLD_CODE]: { id: 'session_limit', effect: 'keep' },
  VERSION_CONFLICT: { id: 'conflict', effect: 'refetch' },
  IDEMPOTENCY_KEY_REUSED: { id: 'key_reused', effect: 'keep' },
  EXPECTED_VERSION_INVALID: { id: 'invalid', effect: 'keep' },
  EXPECTED_VERSION_REQUIRED: { id: 'invalid', effect: 'keep' },
});

const BY_STATE: Readonly<Record<string, Mapped<BaseRefusalId>>> = Object.freeze({
  session_expired: { id: 'session_ended', effect: 'keep' },
  forbidden: { id: 'forbidden', effect: 'keep' },
  not_registered: { id: 'not_registered', effect: 'keep' },
  account_restricted: { id: 'account_restricted', effect: 'keep' },
  unavailable: { id: 'unavailable', effect: 'retry' },
  offline: { id: 'offline', effect: 'retry' },
  timeout: { id: 'timeout', effect: 'retry' },
  rate_limited: { id: 'rate_limited', effect: 'retry' },
  in_progress: { id: 'in_progress', effect: 'retry' },
  validation: { id: 'invalid', effect: 'keep' },
  not_found: { id: 'not_found', effect: 'refetch' },
});

/** The refusal of a failure: the screen's own codes first, then the base codes, then the client state. */
export function refusalWith<Id extends string>(
  own: Readonly<Record<string, Mapped<Id>>>,
  failure: ApiFailure,
): Refusal<Id> {
  const reference = failure.correlationId;
  if (failure.kind === 'api') {
    const mapped = own[failure.code] ?? BY_CODE[failure.code];
    if (mapped !== undefined) return { id: mapped.id, effect: mapped.effect, reference };
  }
  const byState = BY_STATE[classifyFailure(failure)];
  // an answer that cannot be read, or a server error, is no refusal: the write may have been made
  if (byState === undefined && isOutcomeUnknown(failure)) {
    return { id: 'unconfirmed', effect: 'retry', reference };
  }
  return { ...(byState ?? { id: 'refused' as const, effect: 'keep' as const }), reference };
}

export interface RefusalCopy {
  readonly title: string;
  readonly body: string;
}

/** The refusals that leave open whether a command was carried out; a read has no such question. */
const OPEN_FOR_A_COMMAND: ReadonlySet<string> = new Set(['unavailable', 'timeout', 'unconfirmed']);

/** What a refusal says when nothing was being changed: the page, a lookup or a preview was read. */
export function readRefusalCopy(id: string, copy: RefusalCopy): RefusalCopy {
  if (!OPEN_FOR_A_COMMAND.has(id) || copy.body !== BASE_REFUSAL_COPY[id as BaseRefusalId].body) {
    return copy;
  }
  return {
    ...copy,
    body: 'This could not be shown. Try again in a moment. If it keeps happening, contact your administrator with the reference below.',
  };
}

/** Plain functional text for the base refusals. */
export const BASE_REFUSAL_COPY: Readonly<Record<BaseRefusalId, RefusalCopy>> = Object.freeze({
  second_factor: {
    title: 'A second sign-in step is required',
    body: 'Your session needs its second sign-in step. What you typed here is kept.',
  },
  recent_sign_in: {
    title: 'Sign in again to confirm it is you',
    body: 'This action needs a sign-in from the last 15 minutes. Sign in again; what you typed is kept and nothing was changed.',
  },
  session_limit: {
    title: 'Your staff session reached its 8-hour limit',
    body: 'You are being signed out. Sign in again to start a new session; what you typed is not kept.',
  },
  session_ended: {
    title: 'Your session needs a new sign-in',
    body: 'Sign in again. What you typed is kept.',
  },
  forbidden: {
    title: 'You may not do this',
    body: 'The server did not allow this action for your account.',
  },
  not_registered: {
    title: 'Your account is not set up for management',
    body: 'Contact your administrator.',
  },
  account_restricted: {
    title: 'Your account is restricted',
    body: 'Contact your administrator.',
  },
  unavailable: {
    title: 'Fixora is temporarily unavailable',
    body: 'If you were reading a page, try again. If you were sending something, its result is not known: read the record again first, and send it again only if the record does not show it. What you typed is kept.',
  },
  offline: {
    title: 'You are offline',
    body: 'Check your connection and try again. What you typed is kept.',
  },
  timeout: {
    title: 'This is taking too long',
    body: 'If you were reading a page, try again. If you were sending something, its result is not known: read the record again first, and send it again only if the record does not show it. What you typed is kept.',
  },
  rate_limited: {
    title: 'Too many attempts',
    body: 'Wait a moment and try again. What you typed is kept.',
  },
  in_progress: {
    title: 'The same request is still being processed',
    body: 'Wait a moment and try again.',
  },
  conflict: {
    title: 'This changed since you opened it',
    body: 'The page was read again. Check what you see, then send again. What you typed is kept and nothing was overwritten.',
  },
  key_reused: {
    title: 'This request could not be sent safely',
    body: 'Change what you sent, or read the page again. A reload clears what you typed.',
  },
  not_found: {
    title: 'That record was not found',
    body: 'It may have been removed. The page was read again.',
  },
  invalid: {
    title: 'The server did not accept what was sent',
    body: 'Check the fields. What you typed is kept.',
  },
  unconfirmed: {
    title: 'Fixora did not answer as expected',
    body: 'If you were reading a page, try again. If you were sending something, its result is not known: read the record again first, and send it again only if the record does not show it. What you typed is kept. If it keeps happening, contact your administrator with the reference below.',
  },
  refused: {
    title: 'The server refused this',
    body: 'What you typed is kept. Read the page again before you act. If it keeps happening, contact your administrator with the reference below.',
  },
});
