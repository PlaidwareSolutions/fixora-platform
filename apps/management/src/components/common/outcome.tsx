'use client';

import { EARLIER_UNKNOWN } from '@fixora/staff-shell';
import { useEffect, useRef } from 'react';

import type { Refusal, RefusalCopy } from '../../lib/commands/refusals';
import type { Outcome } from './command';
import { RefusalNotice } from './refusal-notice';

/** The reason stays; what the usual text says of the outcome does not, while an earlier try is unclear. */
function saidOf(refusal: Refusal<string>, copy: RefusalCopy): RefusalCopy {
  if (refusal.earlierUnknown !== true) return copy;
  const because = refusal.because === undefined ? '' : `${refusal.because} `;
  return { ...copy, body: `${because}${EARLIER_UNKNOWN}` };
}

/**
 * The answer of the last command, or its refusal, at the top of its screen. The form it belongs to
 * may be far below, so the answer is brought into view when it arrives; the focus stays where the
 * panel puts it.
 */
export function OutcomeNotice<R extends Refusal<string>>({
  outcome,
  copyOf,
}: {
  readonly outcome: Outcome<R>;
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
          copy={saidOf(outcome.refusal, copyOf(outcome.refusal))}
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
