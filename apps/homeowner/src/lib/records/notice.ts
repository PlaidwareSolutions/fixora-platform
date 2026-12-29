import type { ViewState } from '../../components/state-view';
import type { RecordResult } from './send';
import { RECORD_WORDS, RECORD_WORDS_NOT_READ } from './words';

/**
 * What a list section says after an answer (FIX-HO-016 plan D-10, D-12): one notice at a time, in
 * the section's polite live region, from the server's answer only. `failed` keeps the form and
 * shows the shared state view beside it.
 */
export type RecordNotice =
  | { readonly kind: 'result'; readonly result: RecordResult; readonly correction: boolean }
  | { readonly kind: 'confirm_closed' }
  | undefined;

/** `current`: the entries below are what the last read answered. */
export function noticeWords(notice: RecordNotice, current = true): string {
  if (notice === undefined) return '';
  if (notice.kind === 'confirm_closed') return RECORD_WORDS.confirmClosed;
  const { result } = notice;
  const words = current ? RECORD_WORDS : RECORD_WORDS_NOT_READ;
  switch (result.kind) {
    case 'recorded':
      return notice.correction ? RECORD_WORDS.recordedCorrection : RECORD_WORDS.recorded;
    case 'unreadable':
      return words.unreadableAnswer;
    case 'already_corrected':
      return words.alreadyCorrected;
    case 'archived':
      return RECORD_WORDS.archived;
    case 'subject_gone':
      return words.subjectGone;
    case 'refused':
      return RECORD_WORDS.refused;
    case 'invalid':
      return RECORD_WORDS.invalid;
    case 'property_gone':
      return RECORD_WORDS.gone;
    case 'failed':
      return RECORD_WORDS.notConfirmed;
  }
}

/** The shared state shown beside the notice for a failed send, if any. */
export function noticeState(
  notice: RecordNotice,
): { readonly state: ViewState; readonly reference?: string } | undefined {
  if (notice?.kind !== 'result' || notice.result.kind !== 'failed') return undefined;
  const { state, reference } = notice.result;
  return reference === undefined ? { state } : { state, reference };
}
