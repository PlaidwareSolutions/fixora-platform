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

/**
 * What came of a "yes, keep looking" (G-ID-009-4), by stable code and never by message.
 * `accepted`: Fixora has it, or had it already. That says nothing of the request now, which may be
 * cancelled since: only the request read again does. `not_needed`: nobody needs it any more, and nothing
 * was written. `not_sent`: it never left the device. `unclear`: no answer says whether it arrived.
 */
export type Answered = 'accepted' | 'not_needed' | 'not_sent' | 'unclear';

const definitive = (failure: ApiFailure): boolean =>
  !isOutcomeUnknown(failure) && isDefinitiveRefusal(failure);

export function answeredAs(outcome: CommandOutcome<unknown>): Answered {
  if (outcome.ok) return 'accepted';
  if (definitive(outcome.failure)) {
    const own = outcome.failure.kind === 'api' && outcome.failure.code.startsWith('FULFILLMENT_');
    // a refusal that is not Fulfillment's own says nothing of an earlier try that got no answer
    return own || !mayBeCarriedOut(outcome) ? 'not_needed' : 'unclear';
  }
  return outcome.failure.kind === 'aborted' && !mayBeCarriedOut(outcome) ? 'not_sent' : 'unclear';
}

/** One question, one answer: the key is kept while no clear answer came, and nothing resends it by itself. */
export function useKeepLooking(requestId: string) {
  const { api, session } = useServices();
  const book = useRef(createIntentBook());
  const last = useRef<{ readonly about: string; readonly outcome: CommandOutcome<unknown> }>(
    undefined,
  );
  const guard = useRef(createGuard());
  // the command goes out for the person this screen was mounted for (G-CMD-RETRY-PERSON-1)
  const [owner] = useState(() => session.bind());
  const [sending, setSending] = useState(false);
  /** The last answer; a new object each time, so that a read after it can be told from one before. */
  const [told, setTold] = useState<
    { readonly questionId: string; readonly as: Answered } | undefined
  >(undefined);
  const keepLooking = useCallback(
    (questionId: string, onTold: () => void) =>
      guard.current.run(async () => {
        setSending(true);
        const signature = `${requestId}|${questionId}`;
        const known = book.current.intentFor('keep-looking', signature);
        const outcome = await submitCommand({
          session: owner,
          ...(known === undefined ? {} : { intent: known }),
          earlier: last.current?.about === signature ? last.current.outcome : undefined,
          // without a connection it is not sent at all, so the person can be told so
          send: async (intent) =>
            !navigator.onLine
              ? {
                  ok: false,
                  failure: { kind: 'aborted', correlationId: intent.correlationId, notSent: true },
                }
              : api.call('answerHomeownerQuestion', {
                  params: { requestId },
                  body: { question_id: questionId, answer: 'KEEP_LOOKING' },
                  idempotencyKey: intent.idempotencyKey,
                  correlationId: intent.correlationId,
                }),
        });
        last.current = { about: signature, outcome };
        const as = answeredAs(outcome);
        if (!outcome.ok && as === 'unclear')
          book.current.record('keep-looking', signature, outcome);
        else settleIntent(book.current, 'keep-looking', signature, outcome);
        setSending(false);
        setTold({ questionId, as });
        onTold();
      }),
    [api, owner, requestId],
  );
  return { sending, told, keepLooking };
}
