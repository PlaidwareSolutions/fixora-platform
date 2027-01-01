/**
 * What the visit screen says about cancelling (G-HO-009-1; the owner's answer 5 of 2026-12-26). Each
 * sentence states what the server does: it refuses a cancellation once the technician is on the way,
 * no part of Fixora charges for one, and cancelling a visit leaves the request open.
 * It does not say that the technician can set another time: a suspended one cannot (FIX-FUL-008).
 * What a cancellation costs later is not decided (OD-W4-10, OD-W6-06), so nothing hints at it.
 */
export const CANCEL_FREE =
  'You can cancel until your technician is on the way, and you are not charged for it.';
export const CANCEL_VISIT_ONLY = 'This cancels the visit only: your request stays open.';
export const CANCEL_CLOSED = 'This visit can no longer be cancelled here.';
/** What cancelling the visit alone does, beside the button that opens its form. */
export const VISIT_MEANS =
  'Cancelling the appointment ends this visit only. Your request stays open.';
