import type { ViewState } from '../../components/state-view';
import type { RecordResult } from './send';
import { RECORD_WORDS } from './words';

/**
 * What a list section says after an answer (FIX-HO-016 plan D-10, D-12): one notice at a time, in
 * the section's polite live region, from the server's answer only. `failed` keeps the form and
 * shows the shared state view beside it.
 */
export type RecordNotice =
  | { readonly kind: 'result'; readonly result: RecordResult; readonly correction: boolean }
  | { readonly kind: 'confirm_closed' }
  | undefined;

export function noticeWords(notice: RecordNotice): string {
  if (notice === undefined) return '';
  if (notice.kind === 'confirm_closed') return RECORD_WORDS.confirmClosed;
  const { result } = notice;
  switch (result.kind) {
    case 'recorded':
      return notice.correction ? RECORD_WORDS.recordedCorrection : RECORD_WORDS.recorded;
    case 'unreadable':
      return RECORD_WORDS.unreadableAnswer;
    case 'already_corrected':
      return RECORD_WORDS.alreadyCorrected;
    case 'archived':
      return RECORD_WORDS.archived;
    case 'subject_gone':
      return RECORD_WORDS.subjectGone;
    case 'refused':
      return RECORD_WORDS.refused;
    case 'invalid':
      return RECORD_WORDS.invalid;
    case 'property_gone':
    case 'failed':
      return RECORD_WORDS.failedPrefix;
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
