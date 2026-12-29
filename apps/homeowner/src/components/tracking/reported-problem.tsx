'use client';

import { useEffect, useRef } from 'react';

import type { DataState } from '../../lib/property-dashboard/revalidating-load';
import type { Part } from '../../lib/tracking/reported';

export interface ReportedPart {
  readonly state: DataState<Part>;
  readonly retry: () => void;
}

/** Names only what is missing; what was read is shown all the same. */
export function missingWords(home: boolean, words: boolean): string | undefined {
  if (home && words) return 'We could not show what was reported and for which home.';
  if (words) return 'We could not show what was reported.';
  return home ? 'We could not show which home this request is for.' : undefined;
}

/** "What was reported": the household's own words, as text. Not there until read, or when there are none. */
export function ReportedProblem({
  home,
  words,
}: {
  readonly home: ReportedPart;
  readonly words: ReportedPart;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef(false);
  const failed = [home, words].filter(({ state }) => state.phase === 'error');
  const missing = missingWords(home.state.phase === 'error', words.state.phase === 'error');
  // the pressed button goes away once everything was read: the focus goes to what it brought
  useEffect(() => {
    if (missing !== undefined || !asked.current) return;
    asked.current = false;
    if (document.activeElement !== document.body) return;
    (heading.current ?? document.getElementById('request-heading'))?.focus();
  }, [missing]);
  const text = words.state.phase === 'success' ? words.state.data : undefined;
  return (
    <>
      {text === undefined ? null : (
        <section data-testid="reported" aria-labelledby="reported-heading">
          <h2 id="reported-heading" ref={heading} tabIndex={-1}>
            What was reported
          </h2>
          <p className="scope-words" data-testid="reported-words">
            {text}
          </p>
        </section>
      )}
      {missing === undefined ? null : (
        <p className="notice" role="status" data-testid="reported-failed">
          {missing}{' '}
          <button
            className="secondary"
            type="button"
            onClick={() => {
              asked.current = true;
              for (const { retry } of failed) retry();
            }}
          >
            Try again
          </button>
        </p>
      )}
    </>
  );
}
