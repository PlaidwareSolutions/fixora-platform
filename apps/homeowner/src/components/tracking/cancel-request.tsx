'use client';

import Link from 'next/link';
import { useState } from 'react';

import { ROUTES } from '../../lib/routes';
import {
  type CancelRefusal,
  cancelRefusalOf,
  useRequestCancel,
} from '../../lib/tracking/use-request-cancel';
import { useStepFocus } from '../booking/booking-views';
import { CancelForm } from './tracking-views';

/**
 * Cancelling a whole request while no technician is assigned (G-FUL-002-1 step 1b): also after a person
 * at Fixora ended a visit, so that nobody waits for a job they no longer want. Offered only with the
 * reasons the server lists for this person now; an empty list shows nothing.
 */
const REFUSED: Readonly<Record<CancelRefusal, { title: string; text: string }>> = Object.freeze({
  under_way: {
    title: 'This can no longer be cancelled here',
    text: 'Your technician is on the way or has arrived, so only a person at Fixora can stop this visit. Nothing was changed.',
  },
  changed: {
    title: 'We could not cancel this request',
    text: 'It changed in the meantime. Nothing was cancelled. What is shown here is what Fixora holds now.',
  },
  unclear: {
    title: 'We could not confirm the cancellation',
    text: 'We do not know yet whether your request was cancelled. Try again: it is never cancelled twice.',
  },
});

export function CancelRequestView({
  reasons,
  open,
  sending,
  refusal,
  reference,
  onOpen,
  onSend,
  onBack,
}: {
  readonly reasons: readonly string[];
  readonly open: boolean;
  readonly sending: boolean;
  readonly refusal: CancelRefusal | undefined;
  readonly reference: string | undefined;
  readonly onOpen: (open: boolean) => void;
  readonly onSend: (reasonCode: string) => void;
  /** From a refusal back to the request. */
  readonly onBack: () => void;
}) {
  const heading = useStepFocus(refusal ?? (open ? 'form' : 'closed'));
  if (reasons.length === 0 && refusal === undefined) return null;
  return (
    <section data-testid="cancel-request" aria-labelledby="cancel-request-heading">
      <h2 id="cancel-request-heading" ref={heading} tabIndex={-1}>
        {refusal === undefined ? 'No longer need this?' : REFUSED[refusal].title}
      </h2>
      <p role="status" aria-live="polite" data-testid="cancel-request-status">
        {sending ? 'Sending your cancellation. Please wait.' : ''}
      </p>
      {refusal !== undefined ? (
        <div role="alert" data-testid="cancel-request-refused" data-kind={refusal}>
          <p>{REFUSED[refusal].text}</p>
          {reference === undefined ? null : (
            <p>
              Support reference: <code data-testid="support-reference">{reference}</code>.{' '}
              <Link href={ROUTES.support} className="in-text">
                Contact support
              </Link>
            </p>
          )}
          <p>
            <button className="secondary" type="button" onClick={onBack}>
              {refusal === 'unclear' ? 'Try again' : 'Back to your request'}
            </button>
          </p>
        </div>
      ) : open ? (
        <CancelForm
          words={{
            legend: 'Why are you cancelling this request?',
            terms:
              'This closes the whole request, and no technician will come. If you need help later, you can send a new request.',
            keep: 'Keep the request',
          }}
          reasons={reasons}
          sending={sending}
          onSend={onSend}
          onBack={() => {
            onOpen(false);
          }}
        />
      ) : (
        <p className="actions">
          <button
            className="secondary"
            type="button"
            onClick={() => {
              onOpen(true);
            }}
            data-testid="cancel-request-open"
          >
            Cancel this request
          </button>
        </p>
      )}
    </section>
  );
}

export function CancelRequest({
  requestId,
  reasons,
  onAnswered,
  onReadAgain,
}: {
  readonly requestId: string;
  readonly reasons: readonly string[];
  /** The server answered: the request, read again, says what came of it. */
  readonly onAnswered: () => void;
  readonly onReadAgain: () => void;
}) {
  const { state, cancel, reset } = useRequestCancel(requestId);
  const [open, setOpen] = useState(false);
  const failure = state.phase === 'failed' ? state.outcome.failure : undefined;
  return (
    <CancelRequestView
      reasons={reasons}
      open={open}
      sending={state.phase === 'sending'}
      refusal={failure === undefined ? undefined : cancelRefusalOf(failure)}
      reference={failure?.correlationId}
      onOpen={setOpen}
      onSend={(code) => {
        void cancel(code).then((result) => {
          if (result === undefined) return;
          if (result === 'answered') {
            setOpen(false);
            onAnswered();
          }
          onReadAgain();
        });
      }}
      onBack={() => {
        // after a refusal the choice is over; without a clear answer the same choice can be sent again
        if (failure !== undefined && cancelRefusalOf(failure) !== 'unclear') setOpen(false);
        reset();
        onReadAgain();
      }}
    />
  );
}
