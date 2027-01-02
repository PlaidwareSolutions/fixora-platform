'use client';

import Link from 'next/link';
import { useState } from 'react';

import { ROUTES } from '../../lib/routes';
import {
  type CancelRefusal,
  cancelRefusalAfter,
  useRequestCancel,
} from '../../lib/tracking/use-request-cancel';
import { CANCEL_FREE, VISIT_MEANS } from '../../lib/tracking/cancel-words';
import { useStepFocus } from '../booking/booking-views';
import { type ReadSince, useReadSince, withNewest } from '../../lib/property-dashboard/read-since';
import { CancelForm } from './tracking-views';

/**
 * Cancelling a whole request until the technician is on the way (G-FUL-002-1 step 1b): while it waits,
 * with a technician assigned, and with a visit planned. Where the visit alone can be cancelled too, this is
 * the page's one "Cancel": it asks which of the two, and the visit's own card shows its form. Offered only with the reasons the server lists for this person now; an empty list offers
 * nothing. A refusal stays until the person leaves it, whatever the request read again shows: it may have
 * moved on, which is why it was refused. Nothing here says what happens to a hold on a card.
 */
const REFUSED: Readonly<Record<CancelRefusal, { title: string; text: string }>> = Object.freeze({
  under_way: {
    title: 'This can no longer be cancelled here',
    text: 'Your technician is on the way or has arrived, so only a person at Fixora can stop this visit. Nothing was changed.',
  },
  // also where the work is done already
  work_started: {
    title: 'This can no longer be cancelled here',
    text: 'Work on this request was started, so you cannot cancel it here. A person at Fixora can help. Nothing was changed.',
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
/** What cancelling the whole request does, before the person opens its form. */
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

/** `ask`: which of the two; `form`: the reason and the confirmation for the whole request. */
export type CancelStep = 'closed' | 'ask' | 'form';

/** Why nothing can be cancelled on this page, as far as the server's answers show. */
export type CancelNone =
  | 'under_way'
  | 'work_started'
  | 'work_began'
  | 'work_began_visit'
  | 'start_not_known'
  | 'start_not_known_visit'
  | 'not_here';
/** Work on the request was started: on the visit that goes on now, or that cannot be said. */
export type Began = 'live' | 'before';
const START_NOT_KNOWN =
  'Either we cannot see whether work on it has started, or somebody else asked for the visit. A person at Fixora can help.';
const NONE: Readonly<Record<CancelNone, string>> = Object.freeze({
  under_way:
    'Your technician is on the way or has arrived, so only a person at Fixora can stop this visit now.',
  // only beside a visit that goes on: there is nothing to stop after it
  work_started: 'The work has started, so only a person at Fixora can stop it now.',
  work_began:
    'Work on this request was started, so you cannot cancel it here. A person at Fixora can help.',
  // a later visit that has not begun can still be cancelled, in its own card
  work_began_visit:
    'You can cancel the planned visit above. Work on this request was started, so you cannot cancel the whole request here. A person at Fixora can help.',
  // a member who did not make the request reads this too
  start_not_known: `You cannot cancel this here. ${START_NOT_KNOWN}`,
  start_not_known_visit: `You can cancel the planned visit above, but not the whole request here. ${START_NOT_KNOWN}`,
  // only the person who made the request can cancel it; others of the household read this page too
  not_here: 'You cannot cancel this here. Ask the person who asked for the visit, or Fixora.',
});

/** The request waits for a person, and work on it began before. */
export function WorkBegan() {
  return (
    <p className="notice" data-testid="work-began">
      Work on this request began on an earlier visit. A person at Fixora is looking at it.
    </p>
  );
}

export function CancelRequestView({
  ends,
  reasons,
  visitToo = false,
  visitBusy = false,
  ready = true,
  none,
  step,
  sending,
  refusal,
  underWay,
  began,
  since = 'landed',
  yields = false,
  asked = 0,
  reference,
  onStep,
  onVisit,
  onSend,
  onBack,
}: {
  /** What ends with it, as the server's last read shows: the person is told before they confirm. */
  readonly ends: Ends;
  readonly reasons: readonly string[];
  /** The visit alone can be cancelled too: the person is asked which. */
  readonly visitToo?: boolean;
  /** A change of the visit is being sent: cancelling the visit waits for it. */
  readonly visitBusy?: boolean;
  /** False until it is known whether the visit can be cancelled: a button must not change under a finger. */
  readonly ready?: boolean;
  /** Set when neither can be cancelled here: what to do instead. */
  readonly none?: CancelNone | undefined;
  readonly step: CancelStep;
  readonly sending: boolean;
  readonly refusal: CancelRefusal | undefined;
  /** The technician is on the way or there, as read: a request that changed cannot be cancelled here any more. */
  readonly underWay: boolean;
  readonly began?: Began | undefined;
  /** The read that followed the refusal. */
  readonly since?: ReadSince;
  /** The person opened a form of the visit instead: it has the focus. */
  readonly yields?: boolean;
  /** Counts the times the person asked for this form elsewhere on the page: each takes the focus here. */
  readonly asked?: number;
  readonly reference: string | undefined;
  readonly onStep: (step: CancelStep) => void;
  /** Only the visit was chosen: its own card goes on. */
  readonly onVisit: () => void;
  readonly onSend: (reasonCode: string) => void;
  /** From a refusal back to the request. */
  readonly onBack: () => void;
}) {
  const heading = useStepFocus(
    // a question that lost a choice is a new one: the button that had the focus may be gone
    `${String(asked)}:${refusal ?? (step === 'ask' && !visitToo ? 'ask-request' : step)}`,
    false,
    yields,
  );
  if (reasons.length === 0 && refusal === undefined) {
    return none === undefined ? null : (
      <section data-testid="cancel-none" data-kind={none} aria-labelledby="cancel-none-heading">
        <h2 id="cancel-none-heading">Need to cancel?</h2>
        <p>
          {NONE[none]}{' '}
          <Link href={ROUTES.support} className="in-text">
            Contact support
          </Link>
        </p>
      </section>
    );
  }
  if (!ready && step === 'closed' && refusal === undefined) return null;
  return (
    <section data-testid="cancel-request" aria-labelledby="cancel-request-heading">
      <h2 id="cancel-request-heading" ref={heading} tabIndex={-1}>
        {refusal !== undefined
          ? REFUSED[refusal].title
          : step === 'ask'
            ? 'What do you want to cancel?'
            : visitToo && step === 'closed'
              ? 'Need to cancel?'
              : 'No longer need this?'}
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
          {refusal === 'changed' && (underWay || began !== undefined) ? (
            <p>
              {began === undefined
                ? NONE.under_way
                : began === 'live'
                  ? NONE.work_started
                  : NONE.work_began}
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
      ) : step === 'form' ? (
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
            onStep('closed');
          }}
        />
      ) : step === 'ask' ? (
        <div data-testid="cancel-question">
          {visitToo ? (
            <>
              <p className="actions">
                <button
                  className="secondary"
                  type="button"
                  onClick={onVisit}
                  disabled={visitBusy}
                  data-testid="cancel-open"
                  aria-describedby="cancel-means"
                >
                  Only this visit
                </button>
              </p>
              <p id="cancel-means" className="help cancel-means" data-testid="cancel-means">
                {VISIT_MEANS}
              </p>
            </>
          ) : null}
          <p className="actions">
            <button
              className="secondary"
              type="button"
              onClick={() => {
                onStep('form');
              }}
              data-testid="cancel-request-open"
              aria-describedby="cancel-request-means"
            >
              The whole request
            </button>
          </p>
          <p
            id="cancel-request-means"
            className="help cancel-means"
            data-testid="cancel-request-means"
          >
            {MEANS[ends]}
          </p>
          <p className="actions">
            <button
              className="secondary"
              type="button"
              onClick={() => {
                onStep('closed');
              }}
              data-testid="cancel-question-back"
            >
              Do not cancel
            </button>
          </p>
        </div>
      ) : (
        <>
          <p className="actions">
            <button
              className="secondary"
              type="button"
              onClick={() => {
                onStep(visitToo ? 'ask' : 'form');
              }}
              data-testid={visitToo ? 'cancel-ask' : 'cancel-request-open'}
              aria-describedby={visitToo ? undefined : 'cancel-request-means'}
            >
              {visitToo ? 'Cancel' : 'Cancel this request'}
            </button>
          </p>
          {visitToo ? null : (
            <p
              id="cancel-request-means"
              className="help cancel-means"
              data-testid="cancel-request-means"
            >
              {MEANS[ends]}
            </p>
          )}
        </>
      )}
    </section>
  );
}

export function CancelRequest({
  requestId,
  ends,
  reasons,
  visitToo,
  visitBusy,
  ready,
  none,
  underWay,
  began,
  reads,
  yields,
  asked = 0,
  onVisit,
  onForm,
  onSent,
  onLeft,
  onReadAgain,
}: {
  readonly requestId: string;
  readonly ends: Ends;
  readonly reasons: readonly string[];
  readonly visitToo: boolean;
  readonly visitBusy: boolean;
  readonly ready: boolean;
  readonly none: CancelNone | undefined;
  readonly underWay: boolean;
  readonly began: Began | undefined;
  readonly reads: { readonly failed: boolean; readonly running: boolean };
  /** A form of the visit was opened: this one closes. */
  readonly yields: boolean;
  /** Counts the times the person asked for this form elsewhere on the page: each opens it. */
  readonly asked?: number;
  readonly onVisit: () => void;
  /** Whether the question or the form is open: if the request ends meanwhile, the page takes the focus. */
  readonly onForm: (open: boolean) => void;
  /** The send is over, whatever came of it: the request, read again, says what holds now. */
  readonly onSent: () => void;
  /** The person left a refusal and nothing is offered any more: this section goes, the page takes the focus. */
  readonly onLeft: () => void;
  readonly onReadAgain: () => void;
}) {
  const { state, cancel, reset } = useRequestCancel(requestId);
  const [step, setStepHere] = useState<CancelStep>('closed');
  /** The person just left a refusal: the focus stays in this section, whatever else is open. */
  const [back, setBack] = useState(false);
  const setStep = (next: CancelStep): void => {
    setStepHere(next);
    setBack(false);
    onForm(next !== 'closed');
  };
  if (yields && step !== 'closed' && state.phase === 'idle') setStepHere('closed');
  const [askedSeen, setAskedSeen] = useState(asked);
  if (asked !== askedSeen) {
    setAskedSeen(asked);
    // the person said there that the whole request ends: nothing is left to choose
    setStepHere('form');
    setBack(false);
  }
  const failed = state.phase === 'failed' ? state.outcome : undefined;
  const failure = failed?.failure;
  // the choice went away while the person was making it: said, not taken from under them
  const gone = step !== 'closed' && state.phase === 'idle' && reasons.length === 0;
  const refusal =
    failed === undefined ? (gone ? 'changed' : undefined) : cancelRefusalAfter(failed);
  const since = useReadSince(failure, reads);
  return (
    <CancelRequestView
      ends={ends}
      reasons={reasons}
      visitToo={visitToo}
      visitBusy={visitBusy}
      ready={ready}
      none={none}
      step={step}
      sending={state.phase === 'sending'}
      refusal={refusal}
      underWay={underWay}
      began={began}
      since={since}
      yields={yields && !back}
      asked={asked}
      reference={failure?.correlationId}
      onStep={setStep}
      onVisit={onVisit}
      onSend={(code) => {
        void cancel(code).then((result) => {
          if (result === undefined) return;
          if (result === 'answered') setStep('closed');
          onSent();
          onReadAgain();
        });
      }}
      onBack={() => {
        // after a refusal the choice is over; without a clear answer the same choice can be sent again
        if (refusal === 'unclear') {
          // its form opens again, so one of the visit closes
          setStep('form');
        } else {
          setStep('closed');
          setBack(true);
          if (reasons.length === 0) onLeft();
        }
        reset();
        onReadAgain();
      }}
    />
  );
}
