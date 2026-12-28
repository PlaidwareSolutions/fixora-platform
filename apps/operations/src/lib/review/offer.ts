import type { HumanReviewQueueEntry } from '@fixora/api-client';

/**
 * What a reviewer is offered for one review (FIX-OPSW-005 D3, D4). A pure function of the queue
 * entry the server returned and the signed-in user's id; it holds no rule of its own beyond reading
 * the server's closed fields, and it offers nothing it does not recognise (deny by default). The
 * server still decides every command, and an action offered here may still be refused (a send-back at
 * the governed limit, for one); the screens handle the refusal.
 *
 * The founder decisions it follows (2026-11-03 to 2026-11-06):
 * - a real `deny`, an absent check and a recorded escalation end only in a safety close; no result,
 *   no send-back, and nothing refused goes to AI;
 * - a case held for a person may be concluded with a written result or sent back for more evidence;
 * - a written result needs at least one usable upload and no upload in progress (A-27); with nothing
 *   usable "the reviewer asks for more evidence or closes the case" (A-27; founder round 5 decision 4;
 *   A-20: a no-policy review "may still be ended by the safety close"; runbook step 5), so the safety
 *   close is also offered then, and not while a result is allowed;
 * - only the user the review names closes or concludes (A-12, A-20). `complete` is not checked for the
 *   named reviewer by the server today (plan M-10, H-13e), so another reviewer is shown read only here
 *   as presentation, not as a guarantee: the server is the authority for what is refused.
 *
 * An action not offered here is simply absent; the API integration test sends several of them and
 * records what the server does with each, whatever that is.
 */

export type ResultNotOffered = 'upload_in_progress' | 'no_usable_media';

export type ReviewOffer =
  /** The entry is not one this screen knows how to act on. */
  | { readonly kind: 'none' }
  /** Not started: the reviewer may start it, which names them. */
  | { readonly kind: 'start' }
  /**
   * Started by someone else, or the signed-in user is not known: read only. Beside `another_reviewer`
   * the screen offers the take-over (A-57), which the server allows only when that reviewer may not
   * review the case; the queue entry does not say so.
   */
  | { readonly kind: 'read_only'; readonly why: 'another_reviewer' | 'user_unknown' }
  /** Escalated or refused: the safety close and nothing else. */
  | { readonly kind: 'safety_close_only'; readonly why: 'escalation_recorded' | 'check_refused' }
  | {
      readonly kind: 'held_for_person';
      /** `offered: false` carries the reason the written result is not offered. */
      readonly result:
        { readonly offered: true } | { readonly offered: false; readonly why: ResultNotOffered };
      readonly sendBack: true;
      /** The safety close is offered too: nothing usable to stand a result on (A-27). */
      readonly safetyClose?: true;
    }
  | { readonly kind: 'ordinary'; readonly complete: true; readonly sendBack: true };

const HELD_FOR_PERSON = ['NO_ACTIVE_SAFETY_POLICY', 'SAFETY_POLICY_REVIEW_REQUIRED'] as const;
/** The closed hold reasons this screen understands; `MEDIA_FAILED` alone does not change what is offered. */
const KNOWN_REASONS: ReadonlySet<string> = new Set([
  'SAFETY_CHECK_REFUSED',
  ...HELD_FOR_PERSON,
  'MEDIA_FAILED',
]);

export function reviewOffer(entry: HumanReviewQueueEntry, userId: string | undefined): ReviewOffer {
  if (entry.status === 'REQUESTED') return { kind: 'start' };
  if (entry.status !== 'IN_PROGRESS') return { kind: 'none' };
  if (userId === undefined) return { kind: 'read_only', why: 'user_unknown' };
  if (entry.reviewer_user_id !== userId) return { kind: 'read_only', why: 'another_reviewer' };
  if (entry.safety_escalation_recorded) {
    return { kind: 'safety_close_only', why: 'escalation_recorded' };
  }
  // an unknown reason is a hold this screen was not told about: deny by default
  if (entry.hold_reasons.some((reason) => !KNOWN_REASONS.has(reason))) return { kind: 'none' };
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
    // The safety close of a case held for a person is available (A-20, A-27, runbook step 5), but what
    // the household then reads and what is recorded for a close with no safety concern is NOT settled:
    // today the household sees the safety-stop notice and the review records a safety escalation
    // (plan M-8, OD-OPSW-005-03, H-13f). The screen says so before it asks for confirmation.
    if (entry.usable_media_count < 1) {
      return {
        kind: 'held_for_person',
        result: { offered: false, why: 'no_usable_media' },
        sendBack: true,
        safetyClose: true,
      };
    }
    return { kind: 'held_for_person', result: { offered: true }, sendBack: true };
  }
  return { kind: 'ordinary', complete: true, sendBack: true };
}
