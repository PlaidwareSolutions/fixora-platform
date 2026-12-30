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
import { type ActedOn, isUnclearOutcome } from './after-action';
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
 * success resolves it; one call at a time. Nothing of the answer itself is used: it may be the stored
 * one of an earlier send. `acted` keeps what was asked, and the visit read afterwards says what came of it.
 */
export function useAppointmentAction(appointmentId: string) {
  const { api, session, reporter } = useServices();
  const book = useRef(createIntentBook());
  // the last try of each step: what was unclear then stays so when the very same one is sent again
  const last = useRef(new Map<string, CommandOutcome<unknown>>());
  // G-CMD-RETRY-PERSON-1: the commands of this mounted screen go out for the person it was mounted
  // for (a person change remounts it under `Protected`); a multi-step action or a kept intent never
  // goes out for someone else, and after a sign-out this mount sends nothing more
  const [owner] = useState(() => session.bind());
  const guard = useRef(createGuard());
  const [state, setState] = useState<ActionState>({ phase: 'idle' });
  const [acted, setActed] = useState<ActedOn | undefined>(undefined);

  const run = useCallback(
    async (
      step: 'reschedule' | 'cancel',
      signature: string,
      asked: (answered: boolean) => ActedOn,
      send: (intent: Intent) => Promise<ApiResult<AppointmentCommandResponse>>,
    ): Promise<'answered' | 'unclear' | undefined> =>
      guard.current.run(async () => {
        setState({ phase: 'sending' });
        setActed(undefined);
        const known = book.current.intentFor(step, signature);
        const outcome = await submitCommand({
          session: owner,
          ...(known === undefined ? {} : { intent: known }),
          earlier: last.current.get(step),
          send,
        });
        last.current.set(step, outcome);
        const unclear = !outcome.ok && isUnclearOutcome(outcome);
        // the same send still running is no refusal: its key stays with it
        if (unclear) book.current.record(step, signature, outcome);
        else settleIntent(book.current, step, signature, outcome);
        if (outcome.ok || unclear) setActed(asked(outcome.ok));
        if (outcome.ok) {
          setState({ phase: 'idle' });
          reporter.report({
            kind: 'funnel',
            name: step === 'reschedule' ? 'appointment_rescheduled' : 'appointment_cancelled',
            route: window.location.pathname,
            correlationId: outcome.intent.correlationId,
          });
          return 'answered';
        }
        setState({ phase: 'failed', outcome });
        return unclear ? 'unclear' : undefined;
      }),
    [owner, reporter],
  );

  const reschedule = useCallback(
    (w: ArrivalWindow) =>
      run(
        'reschedule',
        rescheduleSignature(appointmentId, w),
        (answered) => ({ step: 'reschedule', appointmentId, window: w, answered }),
        (intent) =>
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
      run(
        'cancel',
        cancelSignature(appointmentId, reasonCode),
        (answered) => ({ step: 'cancel', appointmentId, answered }),
        (intent) =>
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
    acted,
    reschedule,
    cancel,
    /** Back to the same choice: what was asked is kept, and so is its key. */
    reset: () => {
      setState({ phase: 'idle' });
    },
    /** The person goes on to something else: nothing is said of the earlier change any more. */
    forget: () => {
      setState({ phase: 'idle' });
      setActed(undefined);
    },
  };
}
