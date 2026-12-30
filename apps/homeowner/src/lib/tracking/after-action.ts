import {
  type ApiFailure,
  type CommandOutcome,
  isOutcomeUnknown,
  mayBeCarriedOut,
} from '@fixora/api-client';

import { isDefinitiveRefusal } from '../booking/refusal';
import { actionRefusalOf } from './action-refusal';
import {
  type AppointmentOutcome,
  type AppointmentView,
  type ArrivalWindow,
  canChange,
  isUnderway,
} from './appointment-view';

/**
 * One change the person sent, and whether an answer came. An answer may be the stored one of an
 * earlier send (the server replays a known key without running the command again), so it proves
 * neither that this window is still the visit's nor that the visit is still cancelled.
 */
export type ActedOn = {
  /** The appointment the change was sent for; a reschedule makes a new one and closes this one. */
  readonly appointmentId: string;
  readonly answered: boolean;
} & ({ readonly step: 'reschedule'; readonly window: ArrivalWindow } | { readonly step: 'cancel' });

/**
 * What the screen may say of a change. `reading`: answered, and the visit has not been read again
 * yet. `replaced`: no answer came, and the visit that took this one's place is
 * not read yet. `unclear`: no answer came, and the visit shown can no longer take the change.
 */
export type Statement =
  | 'rescheduled'
  | 'cancelled'
  | 'time_changed'
  | 'visit_changed'
  | 'reading'
  | 'replaced'
  | 'unclear';

/** The failure does not say whether the change was made (no answer, or the same send still running). */
export const isUnclear = (failure: ApiFailure): boolean =>
  actionRefusalOf(failure) === undefined &&
  (isOutcomeUnknown(failure) || (failure.kind === 'api' && !isDefinitiveRefusal(failure)));

/** The same of a whole attempt: also refused now, after an earlier try of it got no answer. */
export const isUnclearOutcome = (
  outcome: Extract<CommandOutcome<unknown>, { readonly ok: false }>,
): boolean =>
  isUnclear(outcome.failure) ||
  (actionRefusalOf(outcome.failure) === undefined && mayBeCarriedOut(outcome));

const sameWindow = (a: ArrivalWindow, b: ArrivalWindow): boolean =>
  Date.parse(a.startsAt) === Date.parse(b.startsAt) &&
  Date.parse(a.endsAt) === Date.parse(b.endsAt);

const stands = (outcome: AppointmentOutcome): boolean => canChange(outcome) || isUnderway(outcome);

/** The change was sent for the appointment on screen, and it can still be sent for it. */
export const isStillOpen = (acted: ActedOn, shown: AppointmentView): boolean =>
  !acted.answered && shown.id === acted.appointmentId && canChange(shown.outcome);

/**
 * What the visit, as the server holds it now, proves of a change. Only the read speaks: the answer
 * itself is never the ground for "confirmed".
 */
export function statementOf(
  acted: ActedOn | undefined,
  shown: AppointmentView,
): Statement | undefined {
  if (acted === undefined || isStillOpen(acted, shown)) return undefined;
  if (shown.id === acted.appointmentId) {
    if (acted.step === 'cancel' && shown.outcome === 'cancelled') return 'cancelled';
    if (acted.answered) return 'reading';
    // the request, read beside it, names the visit that took its place: nothing is known until then
    return shown.outcome === 'replaced' ? 'replaced' : 'unclear';
  }
  if (acted.step === 'cancel' || !stands(shown.outcome) || shown.window === undefined)
    return 'visit_changed';
  return sameWindow(acted.window, shown.window) ? 'rescheduled' : 'time_changed';
}

/** What the screen can do once a change was sent (all injected, so the rules are testable). */
export interface AfterActionDeps {
  readonly setMode: (mode: 'view') => void;
  /** Read the appointment again. */
  readonly retryAppointment: () => void;
  /**
   * Read the request again: it names its CURRENT appointment (FIX-FUL-007 D-6), so after a reschedule
   * the card follows the replacement without the address changing, and the request's card never sits
   * beside a contradicting appointment card.
   */
  readonly retryRequest: () => void;
}

/**
 * A change was answered, or no clear answer came (FIX-HO-009 m3, m6; FIX-FUL-007 D-9): both reads are
 * repeated in place and the visit they show decides what is said. Nothing is sent again here; after an
 * unclear answer the form stays, so the person can send the same choice with the same key.
 */
export function afterAction(
  result: 'answered' | 'unclear' | undefined,
  deps: AfterActionDeps,
): void {
  if (result === undefined) return;
  if (result === 'answered') deps.setMode('view');
  deps.retryRequest();
  deps.retryAppointment();
}
