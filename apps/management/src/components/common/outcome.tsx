'use client';

import {
  type ReadSince,
  type ScreenReads,
  personInField,
  useAnnounced,
  useReadSince,
  withEarlier,
  withReadAgain,
} from '@fixora/staff-shell';
import { useEffect, useRef } from 'react';

import type { Refusal, RefusalCopy } from '../../lib/commands/refusals';
import type { Outcome } from './command';
import { RefusalNotice } from './refusal-notice';

function saidOf<R extends Refusal<string>>(
  refusal: R,
  copyOf: (refusal: R) => RefusalCopy,
  read: ReadSince,
) {
  const copy = copyOf(refusal);
  return {
    ...copy,
    body: withReadAgain(withEarlier(copy.body, refusal.earlierUnknown), read),
  };
}

function Good({ outcome }: { readonly outcome: Extract<Outcome<never>, { kind: 'done' }> }) {
  const words = useAnnounced(outcome);
  return (
    <div style={words}>
      <h2>{outcome.title}</h2>
      {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
    </div>
  );
}

/**
 * The answer of the last command, or its refusal, at the top of its screen. The form it belongs to
 * may be far below, so the answer is brought into view when it arrives, unless the person is in a field
 * by then; the focus stays where the panel puts it.
 */
export function OutcomeNotice<R extends Refusal<string>>({
  outcome,
  reads,
  copyOf,
}: {
  readonly outcome: Outcome<R>;
  /** The reads of the screen: whether one newer than this answer is there. */
  readonly reads: ScreenReads;
  readonly copyOf: (refusal: R) => RefusalCopy;
}) {
  const read = useReadSince(outcome, reads);
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // after the panel has given the focus back to its button, which scrolls to it
    const frame = requestAnimationFrame(() => {
      // at once, for everyone: a scroll that still runs would pull the page from under a person who goes
      // into a field, or scrolls on, just after the answer came
      if (!personInField()) place.current?.scrollIntoView({ block: 'nearest' });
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
          copy={saidOf(outcome.refusal, copyOf, read)}
          reference={outcome.refusal.reference}
          sent
        />
      ) : (
        <section className="notice-box" role="status" data-tone="good" data-testid="outcome">
          <Good outcome={outcome} />
        </section>
      )}
    </div>
  );
}
