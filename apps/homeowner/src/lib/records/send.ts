import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  mayBeCarriedOut,
} from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import { stateToSay } from '../commands';
import { type Draft, draftBody, maintenanceBody, warrantyBody } from './form';
import { type RecordEntry, readEntry } from './read';

/**
 * One record write (FIX-HO-016 plan D-11, D-12): the only module that calls `recordWarranty`,
 * `correctWarranty`, `recordMaintenanceCompletion` and `correctMaintenanceRecord`. It sends the
 * body the person confirmed and turns the server's answer into what the page says. It decides
 * nothing: whether an entry is accepted (an archived home, a staff account, an entry already
 * corrected) is the server's answer.
 */

/** A confirmed action: a new entry, or a correction of the entry named. */
export interface RecordAction {
  readonly propertyId: string;
  readonly draft: Draft;
  /** The entry corrected; undefined for a new entry. */
  readonly correcting?: string;
}

/**
 * One intent per form (the step) and per body confirmed (the payload) (D-11). A new entry is a step for
 * each body: the server takes a second entry with the same words, so one whose answer was lost keeps its
 * code until it is answered, also when another entry was sent in between.
 */
export function actionStep(action: RecordAction): string {
  return action.correcting === undefined
    ? `${action.draft.kind}:new:${action.propertyId}:${actionPayload(action)}`
    : `${action.draft.kind}:correct:${action.correcting}`;
}

export const actionPayload = (action: RecordAction): string =>
  JSON.stringify(draftBody(action.draft));

export function sendAction(
  api: Pick<ApiClient, 'call'>,
  action: RecordAction,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  const ids = { idempotencyKey: intent.idempotencyKey, correlationId: intent.correlationId };
  const { draft, propertyId, correcting } = action;
  if (draft.kind === 'warranty') {
    const body = warrantyBody(draft);
    return correcting === undefined
      ? api.call('recordWarranty', { params: { propertyId }, body, ...ids })
      : api.call('correctWarranty', {
          params: { propertyId, warrantyId: correcting },
          body,
          ...ids,
        });
  }
  const body = maintenanceBody(draft);
  return correcting === undefined
    ? api.call('recordMaintenanceCompletion', { params: { propertyId }, body, ...ids })
    : api.call('correctMaintenanceRecord', {
        params: { propertyId, maintenanceRecordId: correcting },
        body,
        ...ids,
      });
}

export type RecordResult =
  /** The server's 201 with the entry it recorded. */
  | { readonly kind: 'recorded'; readonly entry: RecordEntry }
  /** A 201 that cannot be read: claim nothing beyond "Fixora answered"; re-read. */
  | { readonly kind: 'unreadable' }
  /** 409 `HOME_RECORD_SUPERSEDED`: nothing recorded from this confirm. */
  | { readonly kind: 'already_corrected' }
  /** 409 `HOME_PROPERTY_ARCHIVED`. */
  | { readonly kind: 'archived' }
  /** 404 `HOME_RECORD_NOT_FOUND` or `HOME_SUBJECT_NOT_FOUND`. */
  | { readonly kind: 'subject_gone' }
  /** 404 `HOME_PROPERTY_NOT_FOUND`: the page drops its data (the not-found flow). */
  | { readonly kind: 'property_gone'; readonly reference?: string }
  /** 403: refused (a staff account, FIX-HOME-009 D-21); no reason is given. */
  | { readonly kind: 'refused' }
  /** 400: the server did not accept the body. */
  | { readonly kind: 'invalid' }
  /** Anything else: the shared state, the form kept for a retry with the same key. */
  | {
      readonly kind: 'failed';
      readonly state: ViewState;
      readonly reference?: string;
      /** The entry may have been recorded: no answer says that it was not. */
      readonly unclear?: true;
    };

export function settleAction(outcome: CommandOutcome<unknown>, action: RecordAction): RecordResult {
  if (outcome.ok) {
    const entry = readEntry(outcome.data, action.draft.kind, action.propertyId);
    return entry === undefined ? { kind: 'unreadable' } : { kind: 'recorded', entry };
  }
  const code = outcome.failure.kind === 'api' ? outcome.failure.code : undefined;
  if (code === 'HOME_PROPERTY_ARCHIVED') return { kind: 'archived' };
  if (code === 'HOME_RECORD_SUPERSEDED') return { kind: 'already_corrected' };
  if (code === 'HOME_RECORD_NOT_FOUND' || code === 'HOME_SUBJECT_NOT_FOUND') {
    return { kind: 'subject_gone' };
  }
  if (code === 'HOME_PROPERTY_NOT_FOUND') {
    return { kind: 'property_gone', reference: outcome.failure.correlationId };
  }
  const state = stateToSay(outcome);
  if (state === 'forbidden') return { kind: 'refused' };
  if (state === 'validation') return { kind: 'invalid' };
  return {
    kind: 'failed',
    state,
    reference: outcome.failure.correlationId,
    ...(mayBeCarriedOut(outcome) ? { unclear: true as const } : {}),
  };
}

/**
 * Whether the page reads the lists again after this result: after every answer, and after a send that
 * may have arrived, so that the entry is seen if it was recorded. Not after one that did not.
 */
export const rereads = (result: RecordResult): boolean =>
  result.kind !== 'failed' || result.unclear === true;

/** Whether the form closes after this result (an entry was recorded, or it can no longer be sent as is). */
export const closesForm = (result: RecordResult): boolean =>
  result.kind === 'recorded' ||
  result.kind === 'unreadable' ||
  result.kind === 'already_corrected' ||
  result.kind === 'property_gone';
