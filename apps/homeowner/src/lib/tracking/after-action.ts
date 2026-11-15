import { isUuid } from '@fixora/api-client';

import { trackingHref } from './href';

/** What the screen can do once the server has answered a change (all injected, so the rules are testable). */
export interface AfterActionDeps {
  readonly setMode: (mode: 'view') => void;
  readonly setConfirmed: (done: 'rescheduled' | 'cancelled') => void;
  /** Read the appointment again. */
  readonly retryAppointment: () => void;
  /** Read the request again, so its card never sits beside a contradicting appointment card. */
  readonly retryRequest: () => void;
  readonly replaceTo: (href: string) => void;
}

/**
 * A reschedule answered (FIX-HO-009 m3, m6). The server's answer names the replacement appointment;
 * only a well-formed id that differs from the current one moves the address. Anything else reads the
 * current appointment again in place, so the panel never disappears.
 */
export function afterReschedule(
  replacement: string | undefined,
  context: { readonly requestId: string; readonly appointmentId: string },
  deps: AfterActionDeps,
): void {
  if (replacement === undefined) return;
  deps.setMode('view');
  deps.setConfirmed('rescheduled');
  deps.retryRequest();
  if (replacement !== context.appointmentId && isUuid(replacement)) {
    deps.replaceTo(trackingHref(context.requestId, replacement));
  } else {
    deps.retryAppointment();
  }
}

/** A cancel answered: both reads are repeated (m3). */
export function afterCancel(done: string | undefined, deps: AfterActionDeps): void {
  if (done === undefined) return;
  deps.setMode('view');
  deps.setConfirmed('cancelled');
  deps.retryRequest();
  deps.retryAppointment();
}
