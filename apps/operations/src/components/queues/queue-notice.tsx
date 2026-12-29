'use client';

import { type ScreenReads, useReadSince, withReadAgain } from '@fixora/staff-shell';
import { useLayoutEffect, useRef } from 'react';

import { type QueueRefusal, queueCopy } from '../../lib/queues/refusals';
import { useReads, useShell } from '../../lib/shell-context';

/**
 * The staff home could not read how many AI reviews are open: it says so, and offers to read again.
 * Only the sentences are the alert: the button and the reference change while the number is read
 * again, and a screen reader would then say the whole notice once more.
 */
export function ReviewCountNotice({
  refusal,
  earlier,
  busy,
  asked,
  onFocusLost,
  onRetry,
}: {
  readonly refusal: QueueRefusal;
  /** A number of an earlier read is still on the page. */
  readonly earlier: boolean;
  readonly busy: boolean;
  /** The read in flight is the one the person asked for here. */
  readonly asked: boolean;
  /** The notice goes while the focus is in it; called just before. */
  readonly onFocusLost: () => void;
  readonly onRetry: () => void;
}) {
  const { retryAccess } = useShell();
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    return () => {
      if (element?.contains(document.activeElement)) onFocusLost();
    };
  }, [onFocusLost]);
  return (
    <section
      className="notice-box"
      ref={box}
      data-refusal={refusal.id}
      data-testid="review-count-notice"
    >
      <div role="alert">
        <p className="notice-title">
          {earlier
            ? 'The number of open AI reviews may be out of date'
            : 'The number of open AI reviews is not known'}
        </p>
        <p>
          {earlier
            ? 'Fixora could not read it again. The number shown is from the last time it could.'
            : 'Fixora could not read it. There may be reviews waiting; the queue shows them if it opens.'}{' '}
          Reason: {queueCopy(refusal.id).title}.
        </p>
      </div>
      <p className="actions">
        {/* never `disabled`: that would drop the focus while the number is read */}
        <button className="secondary" type="button" aria-disabled={busy} onClick={onRetry}>
          {busy && asked ? 'Reading the number' : 'Read the number again'}
        </button>
        {refusal.effect === 'second_factor' && retryAccess !== undefined ? (
          <button type="button" onClick={retryAccess}>
            Enter the code
          </button>
        ) : null}
      </p>
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-002 D-5). */
export function QueueNotice({
  refusal,
  reads,
}: {
  readonly refusal: QueueRefusal;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = queueCopy(refusal.id);
  const { retryAccess } = useShell();
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, read)}</p>
      {refusal.effect === 'second_factor' && retryAccess !== undefined ? (
        <button type="button" onClick={retryAccess}>
          Enter the code
        </button>
      ) : null}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}
