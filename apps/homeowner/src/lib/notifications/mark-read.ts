import type { ApiClient, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import { type InboxItem, type ReadAnswer, parseReadAnswer } from './read';

/**
 * Marking a notice read (FIX-HO-017 D-6): the one module that calls `markNotificationRead`. It sends
 * the item's own version and turns the server's answer into what the inbox shows. It decides
 * nothing: whether the notice is the caller's, delivered and at that version is the server's.
 */

/** One intent per notice (the step) and per version read (the payload). */
export const markReadStep = (item: InboxItem): string => `notification-read:${item.id}`;
export const markReadPayload = (item: InboxItem): string => String(item.version);

export function markReadBody(item: InboxItem): { readonly expected_version: number } {
  return Object.freeze({ expected_version: item.version });
}

export function sendMarkRead(
  api: Pick<ApiClient, 'call'>,
  item: InboxItem,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  return api.call('markNotificationRead', {
    params: { notificationId: item.id },
    body: markReadBody(item),
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  });
}

export type MarkReadResult =
  /** The server's answer for this notice (its 200). */
  | { readonly kind: 'read'; readonly answer: ReadAnswer }
  /** A 409: the notice changed since it was read; nothing was recorded from this tap. */
  | { readonly kind: 'conflict' }
  /** A 200 that does not name this notice or cannot be read: re-read, claim nothing. */
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'failed'; readonly state: ViewState; readonly reference?: string };

export function settleMarkRead(outcome: CommandOutcome<unknown>, item: InboxItem): MarkReadResult {
  if (outcome.ok) {
    const answer = parseReadAnswer(outcome.data, item.id);
    return answer === undefined ? { kind: 'unreadable' } : { kind: 'read', answer };
  }
  if (outcome.state === 'conflict') return { kind: 'conflict' };
  return { kind: 'failed', state: outcome.state, reference: outcome.failure.correlationId };
}

export const MARK_READ_COPY = Object.freeze({
  read: 'Fixora recorded this notice as read.',
  rereading: 'A notice changed in the meantime. Reading your list again.',
  conflict:
    'This notice changed before your tap reached Fixora, so nothing was recorded. This page now shows what Fixora has on record.',
  /** The same, while the list could not be read again: the page then shows nothing newer. */
  conflictNotRead:
    'This notice changed before your tap reached Fixora, so nothing was recorded. The newest details could not be read just now. Wait a moment, then mark it as read again.',
  unreadable:
    'Fixora answered in a way this app could not read. This page now shows what Fixora has on record.',
  unreadableNotRead:
    'Fixora answered in a way this app could not read, and the newest details could not be read just now. Wait a moment, then mark it as read again.',
});
