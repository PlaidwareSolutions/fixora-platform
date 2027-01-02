import type { ViewState } from '../../components/state-view';
import { type ReadSince, withNewest } from '../property-dashboard/read-since';
import type { RecordResult } from './send';
import { RECORD_WORDS } from './words';

/**
 * What a list section says after an answer (FIX-HO-016 plan D-10, D-12): one notice at a time, in
 * the section's polite live region, from the server's answer only. `failed` keeps the form and
 * shows the shared state view beside it.
 */
export type RecordNotice =
  | { readonly kind: 'result'; readonly result: RecordResult; readonly correction: boolean }
  /** `unclear`: it was sent before and not answered, so "nothing was sent" is not true. */
  | { readonly kind: 'confirm_closed'; readonly unclear: boolean; readonly correction: boolean }
  | undefined;

export function noticeWords(notice: RecordNotice, since: ReadSince = 'landed'): string {
  if (notice === undefined) return '';
  if (notice.kind === 'confirm_closed') {
    if (notice.unclear) return RECORD_WORDS.confirmClosedUnclear;
    return notice.correction ? RECORD_WORDS.correctionClosed : RECORD_WORDS.confirmClosed;
  }
  const { result } = notice;
  switch (result.kind) {
    case 'recorded':
      return notice.correction ? RECORD_WORDS.recordedCorrection : RECORD_WORDS.recorded;
    case 'unreadable':
      return withNewest(RECORD_WORDS.unreadableAnswer, since);
    case 'already_corrected':
      return withNewest(RECORD_WORDS.alreadyCorrected, since);
    case 'archived':
      return RECORD_WORDS.archived;
    case 'subject_gone':
      return withNewest(RECORD_WORDS.subjectGone, since);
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
