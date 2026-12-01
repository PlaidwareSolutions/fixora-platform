'use client';

import { useCallback, useRef, useState } from 'react';

import type {
  ApiResult,
  AppointmentCommandResponse,
  CommandOutcome,
  Intent,
} from '@fixora/api-client';

import { useServices } from '../app-context';
import { submitCommand } from '../commands';
import { createGuard } from '../diagnose/guard';
import { createIntentBook } from '../onboarding-property/intent-book';
import { settleIntent } from '../booking/refusal';
import type { ArrivalWindow } from './appointment-view';

export type ActionState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'sending' }
  | { readonly phase: 'failed'; readonly outcome: Extract<CommandOutcome<never>, { ok: false }> };

/** The signature of one attempt: the same appointment and the same choice reuse the key. */
export const rescheduleSignature = (appointmentId: string, w: ArrivalWindow): string =>
  `${appointmentId}|${w.startsAt}|${w.endsAt}`;
export const cancelSignature = (appointmentId: string, reason: string): string =>
  `${appointmentId}|${reason}`;

/**
 * Sends one reschedule or one cancel (FIX-HO-009 D5), with the intent semantics of FIX-HO-008: one
 * `Idempotency-Key` per attempt, kept across retries of the same choice; a definitive refusal or a
 * success resolves it; one call at a time; nothing is reported done until the server answers.
 * Only the answer's appointment id is used (to read again); what is shown is always read from the server.
 */
export function useAppointmentAction(appointmentId: string) {
  const { api, session, reporter } = useServices();
  const book = useRef(createIntentBook());
  // G-CMD-RETRY-PERSON-1: the commands of this mounted screen go out for the person it was mounted
  // for (a person change remounts it under `Protected`); a multi-step action or a kept intent never
  // goes out for someone else, and after a sign-out this mount sends nothing more
  const [owner] = useState(() => session.bind());
  const guard = useRef(createGuard());
  const [state, setState] = useState<ActionState>({ phase: 'idle' });

  const run = useCallback(
    async (
      step: 'reschedule' | 'cancel',
      signature: string,
      send: (intent: Intent) => Promise<ApiResult<AppointmentCommandResponse>>,
    ): Promise<string | undefined> =>
      guard.current.run(async () => {
        setState({ phase: 'sending' });
        const known = book.current.intentFor(step, signature);
        const outcome = await submitCommand({
          session: owner,
          ...(known === undefined ? {} : { intent: known }),
          send,
        });
        settleIntent(book.current, step, signature, outcome);
        if (outcome.ok) {
          setState({ phase: 'idle' });
          reporter.report({
            kind: 'funnel',
            name: step === 'reschedule' ? 'appointment_rescheduled' : 'appointment_cancelled',
            route: window.location.pathname,
            correlationId: outcome.intent.correlationId,
          });
          return outcome.data.appointment.id;
        }
        setState({ phase: 'failed', outcome });
        return undefined;
      }),
    [owner, reporter],
  );

  const reschedule = useCallback(
    (w: ArrivalWindow) =>
      run('reschedule', rescheduleSignature(appointmentId, w), (intent) =>
        api.call('rescheduleAppointmentAsHomeowner', {
          params: { appointmentId },
          body: { starts_at: w.startsAt, ends_at: w.endsAt },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      ),
    [api, run, appointmentId],
  );
  const cancel = useCallback(
    (reasonCode: string) =>
      run('cancel', cancelSignature(appointmentId, reasonCode), (intent) =>
        api.call('cancelAppointmentAsHomeowner', {
          params: { appointmentId },
          body: { reason_code: reasonCode },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      ),
    [api, run, appointmentId],
  );
  return {
    state,
    reschedule,
    cancel,
    reset: () => {
      setState({ phase: 'idle' });
    },
  };
}
