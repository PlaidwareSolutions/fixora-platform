'use client';

import { type ApiFailure, isOutcomeUnknown } from '@fixora/api-client';
import { useCallback, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { isDefinitiveRefusal, settleIntent } from '../booking/refusal';
import { submitCommand } from '../commands';
import { createGuard } from '../diagnose/guard';
import { createIntentBook } from '../onboarding-property/intent-book';
import type { ActionState } from './use-appointment-action';

/** Why the server did not cancel the request: by stable code, never by message. */
export type CancelRefusal = 'under_way' | 'changed' | 'unclear';

/**
 * `under_way`: the technician has set out, so only a person at Fixora can end the visit (G-FUL-002-1).
 * `unclear`: no answer says whether it was done. Anything else is a refusal, and nothing was changed.
 */
export function cancelRefusalOf(failure: ApiFailure): CancelRefusal {
  if (isOutcomeUnknown(failure) || !isDefinitiveRefusal(failure)) return 'unclear';
  return failure.kind === 'api' &&
    failure.code === 'FULFILLMENT_PRECONDITION_NOT_MET' &&
    failure.details.precondition === 'VISIT_UNDER_WAY'
    ? 'under_way'
    : 'changed';
}

/**
 * Cancels a whole request (G-FUL-002-1 step 1b), as `useAppointmentAction` cancels a visit: one
 * `Idempotency-Key` for each choice, kept while no clear answer came; one call at a time. The answer is
 * not what the screen speaks from: the request is read again.
 */
export function useRequestCancel(requestId: string) {
  const { api, session, reporter } = useServices();
  const book = useRef(createIntentBook());
  const guard = useRef(createGuard());
  // the command goes out for the person this screen was mounted for (G-CMD-RETRY-PERSON-1)
  const [owner] = useState(() => session.bind());
  const [state, setState] = useState<ActionState>({ phase: 'idle' });
  const cancel = useCallback(
    async (reasonCode: string): Promise<'answered' | CancelRefusal | undefined> =>
      guard.current.run(async () => {
        setState({ phase: 'sending' });
        const signature = `${requestId}|${reasonCode}`;
        const known = book.current.intentFor('cancel-request', signature);
        const outcome = await submitCommand({
          session: owner,
          ...(known === undefined ? {} : { intent: known }),
          send: (intent) =>
            api.call('cancelServiceRequest', {
              params: { requestId },
              body: { reason_code: reasonCode },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
        });
        // the same send still running is no refusal: its key stays with it
        if (!outcome.ok && cancelRefusalOf(outcome.failure) === 'unclear')
          book.current.record('cancel-request', signature, outcome);
        else settleIntent(book.current, 'cancel-request', signature, outcome);
        if (outcome.ok) {
          setState({ phase: 'idle' });
          reporter.report({
            kind: 'funnel',
            name: 'request_cancelled',
            route: window.location.pathname,
            correlationId: outcome.intent.correlationId,
          });
          return 'answered';
        }
        setState({ phase: 'failed', outcome });
        return cancelRefusalOf(outcome.failure);
      }),
    [api, owner, reporter, requestId],
  );
  return {
    state,
    cancel,
    /** Back to the same choice; its key stays while no clear answer came. */
    reset: () => {
      setState({ phase: 'idle' });
    },
  };
}
