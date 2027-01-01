'use client';

import { useEffect, useRef, useState } from 'react';

import { readOf } from '../lib/property-dashboard/read-started';

type Phase = 'idle' | 'reading' | 'same';

const SAID: Readonly<Record<Phase, string>> = {
  idle: '',
  reading: 'Reading the newest details.',
  same: 'Nothing new yet. Try again in a moment.',
};

/**
 * The one "Try again" of a page that could not be read, or may be out of date. A press is always
 * answered: it says that the page is being read, and, when the read ends and this button is still
 * here, that nothing newer came. Otherwise a second failed read would look like a dead button.
 */
export function TryAgain({
  onRetry,
  label = 'Try again',
  testId,
  about,
  inRegion = false,
}: {
  /** Starts the read. A `ReadStarted` it returns is followed; anything else is only called. */
  readonly onRetry: () => unknown;
  readonly label?: string;
  readonly testId?: string;
  /** The id of the words it belongs to: a page can hold more than one "Try again". */
  readonly about?: string;
  /** The part around it is read out when it changes: no second live region inside. */
  readonly inRegion?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (
    <>
      <button
        className="secondary"
        type="button"
        data-testid={testId}
        aria-describedby={about}
        aria-disabled={phase === 'reading' ? true : undefined}
        onClick={() => {
          // a press while a read runs would only start it over
          if (phase === 'reading') return;
          const read = readOf(onRetry());
          if (read === undefined) return;
          setPhase('reading');
          void read.answered.then(() => {
            if (here.current) setPhase('same');
          });
        }}
      >
        {label}
      </button>{' '}
      <span
        className="help"
        aria-live={inRegion ? undefined : 'polite'}
        data-testid="try-again-said"
      >
        {SAID[phase]}
      </span>
    </>
  );
}
