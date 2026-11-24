/** What the screen can do once the server has answered a change (all injected, so the rules are testable). */
export interface AfterActionDeps {
  readonly setMode: (mode: 'view') => void;
  readonly setConfirmed: (done: 'rescheduled' | 'cancelled') => void;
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
 * A reschedule answered (FIX-HO-009 m3, m6; FIX-FUL-007 D-9). The request is read again (it names the
 * replacement) and the appointment in place, so the panel never disappears and nothing moves the
 * address.
 */
export function afterReschedule(replacement: string | undefined, deps: AfterActionDeps): void {
  if (replacement === undefined) return;
  deps.setMode('view');
  deps.setConfirmed('rescheduled');
  deps.retryRequest();
  deps.retryAppointment();
}

/** A cancel answered: both reads are repeated (m3). */
export function afterCancel(done: string | undefined, deps: AfterActionDeps): void {
  if (done === undefined) return;
  deps.setMode('view');
  deps.setConfirmed('cancelled');
  deps.retryRequest();
  deps.retryAppointment();
}
