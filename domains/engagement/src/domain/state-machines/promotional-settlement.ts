import type { Notification } from '../aggregates/model.js';
import type { CampaignSendOutcome } from '../value-objects/vocabulary.js';

/**
 * FIX-ENG-007 plan D-6 (I-2): how a promotional send settles, from its notices (one per channel) as
 * saved in the transaction of the move. Pure. `DELIVERED` as soon as any notice is delivered; once
 * every notice has ended `FAILED_FINAL`, `REFUSED` when every final reason is `NOT_ELIGIBLE` (the
 * recheck refused each one), `FAILED` otherwise (a technical failure, which escalates); `undefined`
 * while a notice can still move (nothing settles, so Growth's recipient stays `SEND_REQUESTED`). A
 * send with no notice never settles.
 */
export function settlementOf(notices: readonly Notification[]): CampaignSendOutcome | undefined {
  if (notices.length === 0) return undefined;
  if (notices.some((n) => n.state === 'DELIVERED')) return 'DELIVERED';
  if (!notices.every((n) => n.state === 'FAILED_FINAL')) return undefined;
  return notices.every((n) => n.finalReason === 'NOT_ELIGIBLE') ? 'REFUSED' : 'FAILED';
}
