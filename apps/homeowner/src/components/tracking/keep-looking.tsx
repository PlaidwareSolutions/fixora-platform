'use client';

import { useState } from 'react';

import { type ReadSince, useReadSince } from '../../lib/property-dashboard/read-since';
import { type Answered, useKeepLooking } from '../../lib/tracking/use-keep-looking';
import { useStepFocus } from '../booking/booking-views';
import { Placeholder } from '../placeholder';

/**
 * The question staff can put to the person whose request nobody could take yet (G-ID-009-4): should we go
 * on looking? The words are fixed here and wait for the owner's approval, so each text ends with
 * "(Placeholder)"; the server lets nobody ask in Production until then. A "no" is the cancelling that is on
 * this page already. Nothing is said about money, and no time is promised.
 */
export type KeepLookingStep =
  /** The question, not answered here. */
  | 'ask'
  /** The question again: the answer did not get through, or it is not known if it did. */
  | 'ask_not_sent'
  | 'ask_unclear'
  /** Answered, and the page has not read the request since. */
  | 'checking'
  | 'unread'
  | 'thanks'
  | 'over';

/** What to show, from the question the server sends now, the last answer given here and the read after it. */
export function keepLookingStep(now: {
  readonly questionId: string | undefined;
  readonly told: { readonly questionId: string; readonly as: Answered } | undefined;
  readonly since: ReadSince;
  /** The request still waits for a person, as last read. */
  readonly waits: boolean;
}): KeepLookingStep | undefined {
  const { questionId, told, since, waits } = now;
  // a question asked after the answer is a new one
  if (told === undefined || (questionId !== undefined && questionId !== told.questionId))
    return questionId === undefined ? undefined : 'ask';
  if (told.as === 'not_sent' || told.as === 'unclear') {
    // the server does not ask any more: the answer arrived after all, or it is not needed
    if (questionId === undefined) return since === 'landed' ? 'over' : 'unread';
    return told.as === 'not_sent' ? 'ask_not_sent' : 'ask_unclear';
  }
  if (since === 'running') return 'checking';
  if (since === 'failed') return 'unread';
  // "we keep your request open" is said only of a request that is: an accepted answer can be an old one
  if (told.as === 'accepted') return waits ? 'thanks' : 'over';
  return questionId === undefined ? 'over' : 'ask_unclear';
}

const QUESTION = 'Do you still want us to keep looking?';
const SAID: Readonly<
  Record<
    Exclude<KeepLookingStep, 'ask' | 'ask_not_sent' | 'ask_unclear'>,
    { title: string; text: string }
  >
> = Object.freeze({
  checking: { title: 'We received your answer', text: 'Reading your request again.' },
  unread: {
    title: 'We could not read your request again',
    text: 'Try again in a moment to see how it stands.',
  },
  thanks: { title: 'Thank you', text: 'We keep your request open and go on looking.' },
  over: {
    title: 'You do not need to answer any more',
    text: 'This page shows how your request stands now.',
  },
});
const AGAIN: Readonly<Partial<Record<KeepLookingStep, string>>> = Object.freeze({
  ask_not_sent: 'Your answer was not sent. Check your connection, then press the button again.',
  ask_unclear:
    'We could not confirm your answer. Press the button again: it is never counted twice.',
});

export function KeepLookingView({
  step,
  moves = 0,
  sending,
  mayCancel,
  onYes,
  onNo,
  onReadAgain,
}: {
  readonly step: KeepLookingStep | undefined;
  /** Counts what the person did here that changed this section: only that moves the focus to it. */
  readonly moves?: number;
  readonly sending: boolean;
  readonly mayCancel: boolean;
  readonly onYes: () => void;
  readonly onNo: () => void;
  readonly onReadAgain: () => void;
}) {
  const asks = step === 'ask' || step === 'ask_not_sent' || step === 'ask_unclear';
  // a question that arrives, or an answer overtaken later, never takes the focus: it is read out
  const heading = useStepFocus(String(moves));
  const said = step === undefined || asks ? undefined : SAID[step];
  const aloud =
    step === 'ask'
      ? `A question about your request: ${QUESTION}`
      : said === undefined
        ? ''
        : `${said.title}. ${said.text}`;
  const again = step === undefined ? undefined : AGAIN[step];
  return (
    <>
      {/* always there, so that a question that arrives while the page is open is read out */}
      <p role="status" aria-live="polite" className="unseen" data-testid="keep-looking-status">
        {sending ? 'Sending your answer. Please wait.' : aloud}
      </p>
      {step === undefined ? null : (
        <section
          className="card"
          data-testid="keep-looking"
          data-step={step}
          aria-labelledby="keep-looking-heading"
        >
          <h2 id="keep-looking-heading" ref={heading} tabIndex={-1}>
            {said?.title ?? QUESTION}
          </h2>
          {said === undefined ? (
            <>
              {again === undefined ? null : (
                <p className="notice" role="alert" data-testid="keep-looking-again">
                  {again} <Placeholder status="not-for-release" />
                </p>
              )}
              <p>
                No technician is booked for your request right now. You do not have to answer now.
                Your request stays open. <Placeholder status="not-for-release" />
              </p>
              <p className="actions">
                <button
                  type="button"
                  onClick={onYes}
                  disabled={sending}
                  data-testid="keep-looking-yes"
                >
                  Yes, keep looking
                </button>
                {mayCancel ? (
                  <button
                    type="button"
                    className="secondary"
                    onClick={onNo}
                    disabled={sending}
                    data-testid="keep-looking-no"
                  >
                    No, cancel my request
                  </button>
                ) : null}
              </p>
            </>
          ) : (
            <p data-testid="keep-looking-said">
              {said.text} <Placeholder status="not-for-release" />
            </p>
          )}
          {step === 'unread' ? (
            <p>
              <button type="button" className="secondary" onClick={onReadAgain}>
                Try again
              </button>
            </p>
          ) : null}
        </section>
      )}
    </>
  );
}

export function KeepLooking({
  requestId,
  questionId,
  waits,
  mayCancel,
  reads,
  onNo,
  onReadAgain,
}: {
  readonly requestId: string;
  readonly questionId: string | undefined;
  readonly waits: boolean;
  readonly mayCancel: boolean;
  readonly reads: { readonly failed: boolean; readonly running: boolean };
  /** Opens the one form that cancels the request. */
  readonly onNo: () => void;
  readonly onReadAgain: () => void;
}) {
  const { sending, told, keepLooking } = useKeepLooking(requestId);
  const since = useReadSince(told, reads);
  const [moves, setMoves] = useState(0);
  const readAgain = () => {
    setMoves((n) => n + 1);
    onReadAgain();
  };
  return (
    <KeepLookingView
      step={keepLookingStep({ questionId, told, since, waits })}
      moves={moves}
      sending={sending}
      mayCancel={mayCancel}
      onYes={() => {
        if (questionId === undefined) return;
        // whatever came of it: the request, read again together with showing it, says how it stands
        void keepLooking(questionId, readAgain);
      }}
      onNo={onNo}
      onReadAgain={readAgain}
    />
  );
}
