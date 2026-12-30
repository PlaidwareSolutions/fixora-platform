'use client';

import Link from 'next/link';
import { useState } from 'react';

import { ROUTES } from '../../lib/routes';
import {
  type CancelRefusal,
  cancelRefusalAfter,
  useRequestCancel,
} from '../../lib/tracking/use-request-cancel';
import { CANCEL_FREE } from '../../lib/tracking/cancel-words';
import { useStepFocus } from '../booking/booking-views';
import { type ReadSince, useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { CancelForm } from './tracking-views';

/**
 * Cancelling a whole request until the technician is on the way (G-FUL-002-1 step 1b): while it waits,
 * with a technician assigned, and with a visit planned, where it is the wider choice beside "Cancel this
 * appointment". Offered only with the reasons the server lists for this person now; an empty list offers
 * nothing. A refusal stays until the person leaves it, whatever the request read again shows: it may have
 * moved on, which is why it was refused. Nothing here says what happens to a hold on a card.
 */
const REFUSED: Readonly<Record<CancelRefusal, { title: string; text: string }>> = Object.freeze({
  under_way: {
    title: 'This can no longer be cancelled here',
    text: 'Your technician is on the way or has arrived, so only a person at Fixora can stop this visit. Nothing was changed.',
  },
  changed: {
    title: 'We could not cancel this request',
    text: 'It changed in the meantime. Nothing was cancelled.',
  },
  unclear: {
    title: 'We could not confirm the cancellation',
    text: 'We do not know yet whether your request was cancelled. Try again: it is never cancelled twice.',
  },
});

export type Ends = 'request' | 'assignment' | 'visit';
const LATER = 'If you need help later, you can send a new request.';
/** What the wider choice does, beside "Cancel this appointment", before the person opens it. */
const MEANS: Readonly<Record<Ends, string>> = Object.freeze({
  request: 'This ends the whole request. Nobody will come.',
  assignment: 'This ends the whole request. Nobody will come.',
  visit: 'This ends the whole request, not only this visit. Nobody will come.',
});
const TERMS: Readonly<Record<Ends, string>> = Object.freeze({
  request: `This closes the whole request, and no technician will come. ${LATER}`,
  assignment: `This closes the whole request. Your technician is taken off the job, and nobody will come. ${CANCEL_FREE} ${LATER}`,
  visit: `This closes the whole request. The planned visit is cancelled, your technician is taken off the job, and nobody will come. ${CANCEL_FREE} ${LATER}`,
});

export function CancelRequestView({
  ends,
  reasons,
  open,
  sending,
  refusal,
  underWay,
  since = 'landed',
  yields = false,
  asked = 0,
  reference,
  onOpen,
  onSend,
  onBack,
}: {
  /** What ends with it, as the server's last read shows: the person is told before they confirm. */
  readonly ends: Ends;
  readonly reasons: readonly string[];
  readonly open: boolean;
  readonly sending: boolean;
  readonly refusal: CancelRefusal | undefined;
  /** The technician is on the way or there, as read: a request that changed cannot be cancelled here any more. */
  readonly underWay: boolean;
  /** The read that followed the refusal. */
  readonly since?: ReadSince;
  /** The person opened a form of the visit instead: it has the focus. */
  readonly yields?: boolean;
  /** Counts the times the person asked for this form elsewhere on the page: each takes the focus here. */
  readonly asked?: number;
  readonly reference: string | undefined;
  readonly onOpen: (open: boolean) => void;
  readonly onSend: (reasonCode: string) => void;
  /** From a refusal back to the request. */
  readonly onBack: () => void;
}) {
  const heading = useStepFocus(
    `${String(asked)}:${refusal ?? (open ? 'form' : 'closed')}`,
    false,
    yields,
  );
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
          <p>
            {refusal === 'changed'
              ? withNewest(REFUSED.changed.text, since)
              : REFUSED[refusal].text}
          </p>
          {refusal === 'changed' && underWay ? (
            <p>
              Your technician is on the way or has arrived, so only a person at Fixora can stop this
              visit now.
              {reference === undefined ? (
                <>
                  {' '}
                  <Link href={ROUTES.support} className="in-text">
                    Contact support
                  </Link>
                </>
              ) : null}
            </p>
          ) : null}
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
            terms: TERMS[ends],
            keep: 'Keep the request',
            send: 'Cancel the whole request',
          }}
          reasons={reasons}
          sending={sending}
          onSend={onSend}
          onBack={() => {
            onOpen(false);
          }}
        />
      ) : (
        <>
          <p className="actions">
            <button
              className="secondary"
              type="button"
              onClick={() => {
                onOpen(true);
              }}
              data-testid="cancel-request-open"
              aria-describedby="cancel-request-means"
            >
              Cancel this request
            </button>
          </p>
          <p
            id="cancel-request-means"
            className="help cancel-means"
            data-testid="cancel-request-means"
          >
            {MEANS[ends]}
          </p>
        </>
      )}
    </section>
  );
}

export function CancelRequest({
  requestId,
  ends,
  reasons,
  underWay,
  reads,
  yields,
  asked = 0,
  onForm,
  onSent,
  onLeft,
  onReadAgain,
}: {
  readonly requestId: string;
  readonly ends: Ends;
  readonly reasons: readonly string[];
  readonly underWay: boolean;
  readonly reads: { readonly failed: boolean; readonly running: boolean };
  /** A form of the visit was opened: this one closes. */
  readonly yields: boolean;
  /** Counts the times the person asked for this form elsewhere on the page: each opens it. */
  readonly asked?: number;
  /** Whether this form is open: if the request ends meanwhile, the page takes the focus. */
  readonly onForm: (open: boolean) => void;
  /** The send is over, whatever came of it: the request, read again, says what holds now. */
  readonly onSent: () => void;
  /** The person left a refusal and nothing is offered any more: this section goes, the page takes the focus. */
  readonly onLeft: () => void;
  readonly onReadAgain: () => void;
}) {
  const { state, cancel, reset } = useRequestCancel(requestId);
  const [open, setOpenHere] = useState(false);
  /** The person just left a refusal: the focus stays in this section, whatever else is open. */
  const [back, setBack] = useState(false);
  const setOpen = (next: boolean): void => {
    setOpenHere(next);
    setBack(false);
    onForm(next);
  };
  if (yields && open && state.phase === 'idle') setOpenHere(false);
  const [askedSeen, setAskedSeen] = useState(asked);
  if (asked !== askedSeen) {
    setAskedSeen(asked);
    setOpenHere(true);
    setBack(false);
  }
  const failed = state.phase === 'failed' ? state.outcome : undefined;
  const failure = failed?.failure;
  // the choice went away while the person was making it: said, not taken from under them
  const gone = open && state.phase === 'idle' && reasons.length === 0;
  const refusal =
    failed === undefined ? (gone ? 'changed' : undefined) : cancelRefusalAfter(failed);
  const since = useReadSince(failure, reads);
  return (
    <CancelRequestView
      ends={ends}
      reasons={reasons}
      open={open}
      sending={state.phase === 'sending'}
      refusal={refusal}
      underWay={underWay}
      since={since}
      yields={yields && !back}
      asked={asked}
      reference={failure?.correlationId}
      onOpen={setOpen}
      onSend={(code) => {
        void cancel(code).then((result) => {
          if (result === undefined) return;
          if (result === 'answered') setOpen(false);
          onSent();
          onReadAgain();
        });
      }}
      onBack={() => {
        // after a refusal the choice is over; without a clear answer the same choice can be sent again
        if (refusal === 'unclear') {
          // its form opens again, so one of the visit closes
          setOpen(true);
        } else {
          setOpen(false);
          setBack(true);
          if (reasons.length === 0) onLeft();
        }
        reset();
        onReadAgain();
      }}
    />
  );
}
