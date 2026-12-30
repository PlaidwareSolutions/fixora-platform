import { type ApiFailure, classifyFailure, isOutcomeUnknown } from '@fixora/api-client';
import type { EarlierUnknown } from '@fixora/staff-shell';

import { MULTI_FACTOR_CODE, SESSION_TOO_OLD_CODE } from '../access';

/**
 * What the server's refusal of a reviewer call means on screen (FIX-OPSW-005 D13). The stable `code`
 * is read, never the `message`. Every refusal has a closed id, its own plain text and an effect on
 * the screen: `keep` (stay, the text is kept), `refetch` (the case changed or the server's read says
 * otherwise: read the lists again), `second_factor` (the gate's own screen state) or `retry`. An
 * unmapped code is `refused` with the support reference (deny by default): it is never shown as a
 * success and never retried with a new key.
 */

export type RefusalId =
  | 'second_factor'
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
  | 'case_held'
  | 'escalation_active'
  | 'not_held_for_person'
  | 'not_safety_case'
  | 'not_named_reviewer'
  | 'review_not_yours'
  | 'safety_close_not_yours'
  | 'take_over_not_needed'
  | 'guidance_not_approved'
  | 'code_not_approved'
  | 'scope_not_approved'
  | 'trade_unknown'
  | 'trades_unavailable'
  | 'figure_refused'
  | 'diy_refused'
  | 'evidence_no_usable_media'
  | 'evidence_upload_in_progress'
  | 'evidence_insufficient'
  | 'return_unroutable'
  | 'review_completed'
  | 'state_changed'
  | 'storage_unavailable'
  | 'not_under_review'
  | 'not_found'
  | 'not_held'
  | 'invalid'
  | 'unconfirmed'
  | 'refused';

export type RefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'retry';

export interface Refusal {
  readonly id: RefusalId;
  readonly effect: RefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
  /**
   * The server refused with exactly its permission code. `forbidden` alone is wider: it is also what
   * a 403 with an unknown code becomes. On a company's routes the server answers this for a company
   * that does not exist too, so it is no proof that the record exists.
   */
  readonly permissionMissing?: true;
  /** An earlier press had no clear answer: "nothing was changed" is not said alone (`withEarlier`). */
  readonly earlierUnknown?: EarlierUnknown;
}

const PERMISSION_MISSING_CODE = 'AUTH_FORBIDDEN';

const BY_CODE: Readonly<Record<string, { id: RefusalId; effect: RefusalEffect }>> = Object.freeze({
  [MULTI_FACTOR_CODE]: { id: 'second_factor', effect: 'second_factor' },
  AUTH_RECENT_SIGN_IN_REQUIRED: { id: 'session_ended', effect: 'keep' },
  // FIX-SEC-004 D16: the app signs out on this code (session-limit.ts); nothing typed is kept
  [SESSION_TOO_OLD_CODE]: { id: 'session_limit', effect: 'keep' },
  VERSION_CONFLICT: { id: 'conflict', effect: 'refetch' },
  IDEMPOTENCY_KEY_REUSED: { id: 'key_reused', effect: 'keep' },
  DIAGNOSIS_CASE_HELD: { id: 'case_held', effect: 'refetch' },
  DIAGNOSIS_SAFETY_ESCALATION_ACTIVE: { id: 'escalation_active', effect: 'refetch' },
  DIAGNOSIS_NOT_HELD_FOR_PERSON: { id: 'not_held_for_person', effect: 'refetch' },
  DIAGNOSIS_NOT_SAFETY_CASE: { id: 'not_safety_case', effect: 'refetch' },
  DIAGNOSIS_ACTOR_NOT_PERMITTED: { id: 'not_named_reviewer', effect: 'refetch' },
  DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED: { id: 'guidance_not_approved', effect: 'keep' },
  DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED: { id: 'code_not_approved', effect: 'keep' },
  DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED: { id: 'scope_not_approved', effect: 'keep' },
  DIAGNOSIS_TRADE_UNKNOWN: { id: 'trade_unknown', effect: 'keep' },
  DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE: { id: 'trades_unavailable', effect: 'retry' },
  DIAGNOSIS_ESTIMATE_FIGURE_REFUSED: { id: 'figure_refused', effect: 'keep' },
  DIAGNOSIS_DIY_OUTCOME_REFUSED: { id: 'diy_refused', effect: 'keep' },
  DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT: { id: 'evidence_insufficient', effect: 'refetch' },
  DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE: { id: 'return_unroutable', effect: 'refetch' },
  DIAGNOSIS_REVIEW_COMPLETED: { id: 'review_completed', effect: 'refetch' },
  DIAGNOSIS_INVALID_STATE_TRANSITION: { id: 'state_changed', effect: 'refetch' },
  DIAGNOSIS_ANALYSIS_STALE: { id: 'state_changed', effect: 'refetch' },
  DIAGNOSIS_STORAGE_UNAVAILABLE: { id: 'storage_unavailable', effect: 'retry' },
  DIAGNOSIS_CASE_NOT_UNDER_REVIEW: { id: 'not_under_review', effect: 'refetch' },
  DIAGNOSIS_CASE_NOT_FOUND: { id: 'not_found', effect: 'refetch' },
  DIAGNOSIS_REVIEW_NOT_FOUND: { id: 'not_found', effect: 'refetch' },
  DIAGNOSIS_CASE_NOT_HELD: { id: 'not_held', effect: 'refetch' },
  DIAGNOSIS_REQUEST_INVALID: { id: 'invalid', effect: 'keep' },
});

const BY_STATE: Readonly<Record<string, { id: RefusalId; effect: RefusalEffect }>> = Object.freeze({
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

export function refusalOf(failure: ApiFailure): Refusal {
  const reference = failure.correlationId;
  if (failure.kind === 'api') {
    const mapped = BY_CODE[failure.code];
    if (mapped !== undefined) {
      // the floor of a written result names which half failed (A-27, closed `details.reason`)
      if (mapped.id === 'evidence_insufficient') {
        const reason = failure.details.reason;
        if (reason === 'NO_USABLE_MEDIA') {
          return { id: 'evidence_no_usable_media', effect: mapped.effect, reference };
        }
        if (reason === 'UPLOAD_IN_PROGRESS') {
          return { id: 'evidence_upload_in_progress', effect: mapped.effect, reference };
        }
      }
      return { ...mapped, reference };
    }
  }
  const byState = BY_STATE[classifyFailure(failure)];
  // an answer that cannot be read, or a server error, is no refusal: the write may have been made
  if (byState === undefined && isOutcomeUnknown(failure)) {
    return { id: 'unconfirmed', effect: 'retry', reference };
  }
  return {
    ...(byState ?? { id: 'refused' as const, effect: 'keep' as const }),
    reference,
    ...(failure.kind === 'api' && failure.code === PERMISSION_MISSING_CODE
      ? { permissionMissing: true as const }
      : {}),
  };
}

/** The reviewer command a refusal answers, where its words depend on it (Diagnosis amendment A-57). */
export type ReviewStep = 'decide' | 'safety_close' | 'take_over';

/**
 * The server's permission code on a reviewer's own command: they may read the queue, so what they may
 * not do is decide this case. The words say who can and what to do next. The state refusal of a
 * take-over is no fault of anyone: the review stays where it is.
 */
export function reviewRefusal(refusal: Refusal, step: ReviewStep): Refusal {
  if (refusal.permissionMissing === true) {
    return {
      ...refusal,
      id: step === 'safety_close' ? 'safety_close_not_yours' : 'review_not_yours',
    };
  }
  if (step === 'take_over' && refusal.id === 'state_changed') {
    return { ...refusal, id: 'take_over_not_needed' };
  }
  return refusal;
}

export interface RefusalCopy {
  readonly title: string;
  readonly body: string;
}

/** Plain functional text. No hazard, threshold, code or household wording is written here. */
export const REFUSAL_COPY: Readonly<Record<RefusalId, RefusalCopy>> = Object.freeze({
  second_factor: {
    title: 'A second sign-in step is required',
    body: 'Your session needs its second sign-in step. Choose "Enter the code" to give the code from your authenticator app; what you typed here is kept.',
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
    body: 'Fixora did not allow this action for your account.',
  },
  not_registered: {
    title: 'Your account is not set up for operations',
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
    title: 'The case changed since you opened it',
    body: 'The list was read again. Check what you see, then send again. What you typed is kept and nothing was overwritten.',
  },
  key_reused: {
    title: 'This request could not be sent safely',
    body: 'Change what you sent, or go back to the list and open the review again. A reload clears what you typed.',
  },
  case_held: {
    title: 'This case was refused by the safety check',
    body: 'A refused case cannot be given a result or sent back for more evidence. It ends only in a safety close.',
  },
  escalation_active: {
    title: 'A safety escalation is recorded for this case',
    body: 'An escalated case cannot be given a result or sent back for more evidence. It ends only in a safety close.',
  },
  not_held_for_person: {
    title: 'This case is not held for a person',
    body: 'A written result is only for a case held for a person. Use the other action offered for this review.',
  },
  not_safety_case: {
    title: 'This is not a safety case',
    body: 'A safety close is only for a case with a recorded safety escalation or a refused safety check.',
  },
  not_named_reviewer: {
    title: 'Only the reviewer who started this review can do this',
    body: 'Another person started this review, and it stays with them.',
  },
  review_not_yours: {
    title: 'Another reviewer has to review this case',
    body: 'Fixora did not allow it for your account. You cannot review a case that you asked for, or a case of your own household. Ask another reviewer to open this review. Nothing was changed.',
  },
  safety_close_not_yours: {
    title: 'The case is still open: ask another reviewer to close it now',
    body: 'Fixora did not allow the safety close for your account. You cannot close a case that you asked for, or a case of your own household. The possible danger is not dealt with yet, so do not wait: contact another reviewer now and give them the review number at the top of this page. They open the review, take it over and close it. If you reach nobody, contact your administrator at once.',
  },
  take_over_not_needed: {
    title: 'This review stays with its reviewer',
    body: 'The reviewer who started it can review this case, or the case has moved on. Nothing was changed, and you do not need to do anything. The list was read again.',
  },
  guidance_not_approved: {
    title: 'That guidance reference is not on the approved list',
    body: 'Check the guidance reference with your engineering lead. The reference you typed is kept. Nothing was closed.',
  },
  code_not_approved: {
    title: 'That recommendation code is not on the approved list',
    body: 'Check the code with your engineering lead. The code you typed is kept. Nothing was written.',
  },
  scope_not_approved: {
    title: 'Free text for the household is not accepted here',
    body: 'Remove the scope note and send again. Only an approved code is accepted for invited users.',
  },
  trade_unknown: {
    title: 'Fixora does not know that trade',
    body: 'Choose another trade, or say that none fits. What you typed is kept. Nothing was written.',
  },
  trades_unavailable: {
    title: 'The trade could not be checked right now',
    body: 'Try again in a moment. What you typed is kept. Nothing was written.',
  },
  figure_refused: {
    title: 'A price, range or estimate figure is not allowed',
    body: 'Remove the figure from the code or the scope note. What you typed is kept. Nothing was written.',
  },
  diy_refused: {
    title: 'A do-it-yourself outcome is not allowed',
    body: 'A result must not tell the household to do the repair themselves. Change the code or the scope note. What you typed is kept. Nothing was written.',
  },
  evidence_no_usable_media: {
    title: 'There is no usable upload to stand a result on',
    body: 'A written result needs at least one verified, processed upload. Ask for more evidence. Nothing was written.',
  },
  evidence_upload_in_progress: {
    title: 'An upload is still arriving',
    body: 'A written result needs no upload in progress. Wait for it, or ask for more evidence. Nothing was written.',
  },
  evidence_insufficient: {
    title: 'There is not enough evidence for a written result',
    body: 'Ask for more evidence. Nothing was written.',
  },
  return_unroutable: {
    title: 'This case cannot go back for more evidence',
    body: 'The limit on returns for more evidence may be reached, or this outcome is not allowed for this case. Nothing was changed.',
  },
  review_completed: {
    title: 'This review is already completed',
    body: 'The list was read again.',
  },
  state_changed: {
    title: 'The case is no longer in the state this action needs',
    body: 'The list was read again. Check what you see before you act.',
  },
  storage_unavailable: {
    title: 'Evidence cannot be read right now',
    body: 'The storage is not available. Try again in a moment.',
  },
  not_under_review: {
    title: 'This case is no longer under review',
    body: 'The case has moved on, so its evidence and answers can no longer be read here. Choose another case in the queue.',
  },
  not_found: {
    title: 'That review or case was not found',
    body: 'It may have been closed. The list was read again.',
  },
  not_held: {
    title: 'That case is not held any more',
    body: 'It was routed or changed. The list was read again.',
  },
  invalid: {
    title: 'Fixora did not accept what was sent',
    body: 'Check the fields. What you typed is kept.',
  },
  unconfirmed: {
    title: 'Fixora did not answer as expected',
    body: 'If you were reading a page, try again. If you were sending something, its result is not known: read the record again first, and send it again only if the record does not show it. What you typed is kept. If it keeps happening, contact your administrator with the reference below.',
  },
  refused: {
    title: 'The server refused this',
    body: 'What you typed is kept. Read the list again before you act. If it keeps happening, contact your administrator with the reference below.',
  },
});

/** The refusals above that name a case or a list, for a screen that shows one record of another kind. */
const RECORD_COPY: Readonly<Partial<Record<RefusalId, RefusalCopy>>> = Object.freeze({
  conflict: {
    title: 'This changed since you opened it',
    body: 'What is shown was read again. Check what you see, then send again. What you typed is kept and nothing was overwritten.',
  },
  state_changed: {
    title: 'This is no longer in the state this action needs',
    body: 'What is shown was read again. Check what you see before you act.',
  },
  not_found: {
    title: 'That record was not found',
    body: 'It may have been closed. What is shown was read again.',
  },
  refused: {
    title: REFUSAL_COPY.refused.title,
    body: 'What you typed is kept. Refresh before you act. If it keeps happening, contact your administrator with the reference below.',
  },
});

/** The shared words of a refusal on a screen other than the review's. */
export const recordCopy = (id: RefusalId): RefusalCopy => RECORD_COPY[id] ?? REFUSAL_COPY[id];

const NOTHING_HERE = 'Nothing can be changed on this page now.';
const NO_CLEAR_ANSWER = 'What you sent has no clear answer, so its result is not known.';
const READ_AGAIN = 'Choose Refresh to try again.';

/** After a send, where the words of `REFUSAL_COPY` speak of a form. */
const SENT_WITHOUT_FORM: Readonly<Partial<Record<RefusalId, string>>> = Object.freeze({
  second_factor: 'Your session needs its second sign-in step.',
  session_ended: 'Sign in again.',
  unavailable: NO_CLEAR_ANSWER,
  timeout: NO_CLEAR_ANSWER,
  offline: `Check your connection. ${NO_CLEAR_ANSWER}`,
  unconfirmed: `${NO_CLEAR_ANSWER} If it keeps happening, contact your administrator with the reference below.`,
  rate_limited: 'Wait a moment before you send the same again.',
  in_progress: 'Wait a moment, then send the same again to see its answer.',
  trades_unavailable: 'Wait a moment before you send the same again.',
  storage_unavailable: 'Wait a moment before you send the same again.',
  conflict: NOTHING_HERE,
  key_reused: NOTHING_HERE,
  not_held_for_person: `A written result is only for a case held for a person. ${NOTHING_HERE}`,
  guidance_not_approved: `Check the guidance reference with your engineering lead. ${NOTHING_HERE}`,
  code_not_approved: `Check the code with your engineering lead. ${NOTHING_HERE}`,
  scope_not_approved: `Only an approved code is accepted for invited users. ${NOTHING_HERE}`,
  trade_unknown: NOTHING_HERE,
  figure_refused: NOTHING_HERE,
  diy_refused: `A result must not tell the household to do the repair themselves. ${NOTHING_HERE}`,
  evidence_no_usable_media: `A written result needs at least one verified, processed upload. ${NOTHING_HERE}`,
  evidence_upload_in_progress: `A written result needs no upload in progress. ${NOTHING_HERE}`,
  evidence_insufficient: NOTHING_HERE,
  review_completed: NOTHING_HERE,
  state_changed: NOTHING_HERE,
  not_found: `It may have been closed. ${NOTHING_HERE}`,
  invalid: NOTHING_HERE,
  refused: 'If it keeps happening, contact your administrator with the reference below.',
});

/** After a read of the page itself. */
const READ_WITHOUT_FORM: Readonly<Partial<Record<RefusalId, string>>> = Object.freeze({
  session_ended: 'Sign in again.',
  unavailable: READ_AGAIN,
  timeout: READ_AGAIN,
  offline: `Check your connection. ${READ_AGAIN}`,
  rate_limited: `Wait a moment. ${READ_AGAIN}`,
  unconfirmed: `${READ_AGAIN} If it keeps happening, contact your administrator with the reference below.`,
  refused: `${READ_AGAIN} If it keeps happening, contact your administrator with the reference below.`,
});

/**
 * The same refusal on a page that has no form (any more): it never advises to check a field or to send
 * from a form, and never says that typed text is kept, because none of that is on the page.
 */
export function copyWithoutForm(id: RefusalId, after: 'send' | 'read'): RefusalCopy {
  const { title, body } = REFUSAL_COPY[id];
  return { title, body: (after === 'send' ? SENT_WITHOUT_FORM : READ_WITHOUT_FORM)[id] ?? body };
}
