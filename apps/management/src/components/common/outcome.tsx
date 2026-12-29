'use client';

import { withEarlier, withReadAgain } from '@fixora/staff-shell';
import { useEffect, useRef } from 'react';

import type { Refusal, RefusalCopy } from '../../lib/commands/refusals';
import type { Outcome } from './command';
import { RefusalNotice } from './refusal-notice';

function saidOf<R extends Refusal<string>>(
  refusal: R,
  copyOf: (refusal: R) => RefusalCopy,
  readFailed: boolean,
) {
  const copy = copyOf(refusal);
  return {
    ...copy,
    body: withReadAgain(withEarlier(copy.body, refusal.earlierUnknown), readFailed),
  };
}

/**
 * The answer of the last command, or its refusal, at the top of its screen. The form it belongs to
 * may be far below, so the answer is brought into view when it arrives; the focus stays where the
 * panel puts it.
 */
export function OutcomeNotice<R extends Refusal<string>>({
  outcome,
  readFailed,
  copyOf,
}: {
  readonly outcome: Outcome<R>;
  /** The last read of the screen did not answer, so nothing on it was read again. */
  readonly readFailed: boolean;
  readonly copyOf: (refusal: R) => RefusalCopy;
}) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // after the panel has given the focus back to its button, which scrolls to it
    const frame = requestAnimationFrame(() => {
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      place.current?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [outcome]);
  return (
    <div className="outcome" ref={place}>
      {outcome.kind === 'refused' ? (
        <RefusalNotice
          id={outcome.refusal.id}
          copy={saidOf(outcome.refusal, copyOf, readFailed)}
          reference={outcome.refusal.reference}
        />
      ) : (
        <section className="notice-box" role="status" data-tone="good" data-testid="outcome">
          <h2>{outcome.title}</h2>
          {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
        </section>
      )}
    </div>
  );
}
