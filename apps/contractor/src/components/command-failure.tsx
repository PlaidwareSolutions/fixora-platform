'use client';

import { type CommandOutcome, mayBeCarriedOut } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useRef } from 'react';

import { ROUTES } from '../lib/routes';
import { StateView } from './state-view';

type Failed = Extract<CommandOutcome<unknown>, { readonly ok: false }>;

/**
 * A failed submission, unless it is about what was typed (the form says that itself). It takes the
 * focus each time an attempt fails: the button that was pressed can be a screen further down.
 */
export function CommandFailure({
  failed,
  adds = false,
}: {
  readonly failed: Failed | undefined;
  /** It would add a record to the list above, which is read again after an answer that is not clear. */
  readonly adds?: boolean;
}) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failed !== undefined) place.current?.focus();
  }, [failed]);
  if (failed === undefined || failed.state === 'validation') return null;
  if (adds && failed.state !== 'session_expired' && mayBeCarriedOut(failed)) {
    return (
      <div ref={place} tabIndex={-1} data-testid="command-failure">
        <section className="state" data-state="unclear" role="alert">
          <span className="icon-chip" data-icon="alert" aria-hidden="true" />
          <h2>We could not confirm whether this was added</h2>
          <p>Check the list above before you send it again.</p>
          <p className="help">
            Support reference:{' '}
            <code data-testid="support-reference">{failed.failure.correlationId}</code>. Quote it
            when you <Link href={ROUTES.support}>contact Fixora support</Link>.
          </p>
        </section>
      </div>
    );
  }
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
