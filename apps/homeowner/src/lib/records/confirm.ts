import type { SubjectChoice } from './form';
import { type RecordEntry, isCurrent } from './read';
import type { RecordAction, RecordResult } from './send';

/**
 * The in-place confirm state (FIX-HO-016 plan D-10; the FIX-HO-012 D-12 precedent): it names the
 * action and its values and holds only while the server's latest read still shows what it names. A
 * correction's target must still be a current entry (not corrected meanwhile by another member); a
 * system or equipment subject must still be listed for the home. Nothing here decides what the
 * server allows: it only refuses to send what the page no longer shows.
 */
export function confirmHolds(
  action: RecordAction,
  entries: readonly RecordEntry[] | undefined,
  subjects: readonly SubjectChoice[],
): boolean {
  if (entries === undefined) return false;
  if (action.correcting !== undefined && !isCurrent(entries, action.correcting)) return false;
  const subject = action.draft.subject;
  if (subject.type === 'property') return true;
  return subjects.some((known) => known.type === subject.type && known.id === subject.id);
}

/** Whether an open correction form still names an entry that can be corrected; a new entry always does. */
export const formHolds = (
  correcting: string | undefined,
  entries: readonly RecordEntry[] | undefined,
): boolean => correcting === undefined || entries === undefined || isCurrent(entries, correcting);

/**
 * The forms with a send that may have arrived, after this answer. Another text sent from the same form
 * and refused says nothing of the first one, so a form leaves only when an entry of it is recorded.
 */
export function withAnswer(
  forms: ReadonlySet<string>,
  form: string,
  result: RecordResult,
): ReadonlySet<string> {
  const next = new Set(forms);
  if (result.kind === 'failed' && result.unclear === true) next.add(form);
  if (result.kind === 'recorded') next.delete(form);
  return next;
}

/** The form an action belongs to: one new-entry form per list, one correction form per entry. */
export const formKey = (action: Pick<RecordAction, 'draft' | 'correcting'>): string =>
  action.correcting === undefined
    ? newFormKey(action.draft.kind)
    : correctFormKey(action.draft.kind, action.correcting);

export const newFormKey = (kind: RecordAction['draft']['kind']): string => `${kind}-new`;
export const correctFormKey = (kind: RecordAction['draft']['kind'], id: string): string =>
  `${kind}-correct-${id}`;
