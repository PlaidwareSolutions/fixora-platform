import type { HumanReviewQueueEntry } from '@fixora/api-client';

/**
 * What a reviewer is offered for one review (FIX-OPSW-005 D3, D4). A pure function of the queue
 * entry the server returned and the signed-in user's id; it holds no rule of its own beyond reading
 * the server's closed fields, and it offers nothing it does not recognise (deny by default). The
 * server still decides every command: an action hidden here is refused there (the API integration
 * test sends the hidden actions), and an action offered here may still be refused (the screens handle
 * the refusal).
 *
 * The founder decisions it follows (2026-11-03 to 2026-11-06):
 * - a real `deny`, an absent check and a recorded escalation end only in a safety close; no result,
 *   no send-back, and nothing refused goes to AI;
 * - a case held for a person may be concluded with a written result or sent back for more evidence;
 * - a written result needs at least one usable upload and no upload in progress (A-27);
 * - only the user the review names closes or concludes (A-12, A-20).
 */

export type ResultNotOffered = 'upload_in_progress' | 'no_usable_media';

export type ReviewOffer =
  /** The entry is not one this screen knows how to act on. */
  | { readonly kind: 'none' }
  /** Not started: the reviewer may start it, which names them. */
  | { readonly kind: 'start' }
  /** Started by someone else, or the signed-in user is not known: read only. */
  | { readonly kind: 'read_only'; readonly why: 'another_reviewer' | 'user_unknown' }
  /** Escalated or refused: the safety close and nothing else. */
  | { readonly kind: 'safety_close_only'; readonly why: 'escalation_recorded' | 'check_refused' }
  | {
      readonly kind: 'held_for_person';
      /** `offered: false` carries the reason the written result is not offered. */
      readonly result:
        { readonly offered: true } | { readonly offered: false; readonly why: ResultNotOffered };
      readonly sendBack: true;
    }
  | { readonly kind: 'ordinary'; readonly complete: true; readonly sendBack: true };

const HELD_FOR_PERSON = ['NO_ACTIVE_SAFETY_POLICY', 'SAFETY_POLICY_REVIEW_REQUIRED'] as const;

export function reviewOffer(entry: HumanReviewQueueEntry, userId: string | undefined): ReviewOffer {
  if (entry.status === 'REQUESTED') return { kind: 'start' };
  if (entry.status !== 'IN_PROGRESS') return { kind: 'none' };
  if (userId === undefined) return { kind: 'read_only', why: 'user_unknown' };
  if (entry.reviewer_user_id !== userId) return { kind: 'read_only', why: 'another_reviewer' };
  if (entry.safety_escalation_recorded) {
    return { kind: 'safety_close_only', why: 'escalation_recorded' };
  }
  if (entry.hold_reasons.includes('SAFETY_CHECK_REFUSED')) {
    return { kind: 'safety_close_only', why: 'check_refused' };
  }
  if (HELD_FOR_PERSON.some((reason) => entry.hold_reasons.includes(reason))) {
    if (entry.uploads_in_progress_count > 0) {
      return {
        kind: 'held_for_person',
        result: { offered: false, why: 'upload_in_progress' },
        sendBack: true,
      };
    }
    if (entry.usable_media_count < 1) {
      return {
        kind: 'held_for_person',
        result: { offered: false, why: 'no_usable_media' },
        sendBack: true,
      };
    }
    return { kind: 'held_for_person', result: { offered: true }, sendBack: true };
  }
  return { kind: 'ordinary', complete: true, sendBack: true };
}
