import type { Answer } from './decision';
import type { ChangeView, PendingChangeView } from './read';

/**
 * Review note-7 (lead-adopted 2026-11-27): an answer is confirmed before it is sent. The confirm
 * state names the answer AND the change it is for (id, version, proposed version); it holds only
 * while the page still renders that same change and the server still offers that answer. Nothing
 * here decides what the server allows: it only refuses to send for a change other than the one named.
 */
export interface Confirming {
  readonly answer: Answer;
  readonly change: PendingChangeView;
}

export const sameChange = (a: PendingChangeView, b: PendingChangeView): boolean =>
  a.id === b.id && a.version === b.version && a.proposedId === b.proposedId;

/** Whether the confirm state still names what the page shows and the server offers. */
export function confirmHolds(confirming: Confirming, view: ChangeView | undefined): boolean {
  if (view?.pending === null || view?.pending === undefined) return false;
  if (!sameChange(confirming.change, view.pending)) return false;
  return confirming.answer === 'approve' ? view.canApprove : view.canReject;
}
