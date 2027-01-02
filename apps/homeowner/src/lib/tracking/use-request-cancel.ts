'use client';

import {
  type ApiFailure,
  type CommandOutcome,
  isOutcomeUnknown,
  mayBeCarriedOut,
} from '@fixora/api-client';
import { useCallback, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { isDefinitiveRefusal, settleIntent } from '../booking/refusal';
import { submitCommand } from '../commands';
import { createGuard } from '../diagnose/guard';
import { createIntentBook } from '../onboarding-property/intent-book';
import type { ActionState } from './use-appointment-action';

/** Why the server did not cancel the request: by stable code, never by message. */
export type CancelRefusal = 'under_way' | 'work_started' | 'changed' | 'unclear';

/**
 * `under_way`: the technician has set out, so only a person at Fixora can end the visit (G-FUL-002-1).
 * `work_started`: work on the request was started, or is done, by whichever technician.
 * `unclear`: no answer says whether it was done. Anything else is a refusal, and nothing was changed.
 */
export function cancelRefusalOf(failure: ApiFailure): CancelRefusal {
  if (isOutcomeUnknown(failure) || !isDefinitiveRefusal(failure)) return 'unclear';
  if (failure.kind !== 'api' || failure.code !== 'FULFILLMENT_PRECONDITION_NOT_MET')
    return 'changed';
  switch (failure.details.precondition) {
    case 'VISIT_UNDER_WAY':
      return 'under_way';
    case 'WORK_STARTED':
    case 'WORK_COMPLETED':
      return 'work_started';
    default:
      return 'changed';
  }
}

/**
 * The same of a whole attempt. Permission is asked before a known key is looked up, so a refusal that
 * is not Fulfillment's own says nothing of an earlier try that got no answer.
 */
export function cancelRefusalAfter(
  outcome: Extract<CommandOutcome<unknown>, { readonly ok: false }>,
): CancelRefusal {
  const { failure } = outcome;
  const itsOwn = failure.kind === 'api' && failure.code.startsWith('FULFILLMENT_');
  return !itsOwn && mayBeCarriedOut(outcome) ? 'unclear' : cancelRefusalOf(failure);
}

/**
 * Cancels a whole request (G-FUL-002-1 step 1b), as `useAppointmentAction` cancels a visit: one
 * `Idempotency-Key` for each choice, kept while no clear answer came; one call at a time. The answer is
 * not what the screen speaks from: the request is read again.
 */
export function useRequestCancel(requestId: string) {
  const { api, session, reporter } = useServices();
  const book = useRef(createIntentBook());
  // the last try: what was unclear then stays so when the very same one is sent again
  const last = useRef<CommandOutcome<unknown> | undefined>(undefined);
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
          earlier: last.current,
          send: (intent) =>
            api.call('cancelServiceRequest', {
              params: { requestId },
              body: { reason_code: reasonCode },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
        });
        last.current = outcome;
        // the same send still running is no refusal: its key stays with it
        if (!outcome.ok && cancelRefusalAfter(outcome) === 'unclear')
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
        return cancelRefusalAfter(outcome);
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
