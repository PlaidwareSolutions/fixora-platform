'use client';

import { type CommandOutcome, mayBeCarriedOut } from '@fixora/api-client';
import { useEffect, useRef } from 'react';

import { StateView } from './state-view';

type Failed = Extract<CommandOutcome<unknown>, { readonly ok: false }>;

/**
 * A failed submission, unless it is about what was typed (the form says that itself). It takes the
 * focus each time an attempt fails: the button that was pressed can be a screen further down.
 */
export function CommandFailure({ failed }: { readonly failed: Failed | undefined }) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failed !== undefined) place.current?.focus();
  }, [failed]);
  if (failed === undefined || failed.state === 'validation') return null;
  // refused now, but an earlier try got no answer: nobody can say here that nothing was changed
  const state =
    failed.state === 'forbidden' && mayBeCarriedOut(failed) ? 'key_reused' : failed.state;
  return (
    <div ref={place} tabIndex={-1} data-testid="command-failure">
      <StateView
        state={state}
        reference={failed.failure.correlationId}
        retryAfterMs={failed.retryAfterMs}
        change
      />
    </div>
  );
}
