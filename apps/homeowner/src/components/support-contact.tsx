'use client';

import type { SupportContactResponse } from '@fixora/api-client';

import { useServices } from '../lib/app-context';
import { type SupportContactView, supportContactView } from '../lib/support-contact';
import { type LoadState, useLoad } from '../lib/use-server';
import { Placeholder } from './placeholder';

function Way({ way }: { readonly way: SupportContactView['phone'] }) {
  return way.href === undefined ? way.text : <a href={way.href}>{way.text}</a>;
}

/**
 * How to reach Fixora, as staff activated it (FIX-MGMT-008 Part 2). Until a contact is in use the card
 * says that the support line is not open; when the read fails it says so. It never shows a number it
 * did not just read.
 */
export function SupportContactCard({
  result,
  retry,
}: {
  readonly result: LoadState<SupportContactResponse>;
  readonly retry: () => void;
}) {
  const contact = result.phase === 'success' ? supportContactView(result.data) : undefined;
  return (
    <section className="card" aria-labelledby="contact" data-contact={result.phase}>
      <span className="icon-chip" data-icon="message" aria-hidden="true" />
      <h2 id="contact">Contact us</h2>
      {contact !== undefined ? (
        <>
          <dl>
            <dt>Phone</dt>
            <dd>
              <Way way={contact.phone} />
            </dd>
            <dt>Email</dt>
            <dd>
              <Way way={contact.email} />
            </dd>
            <dt>Hours</dt>
            <dd>{contact.hours}</dd>
          </dl>
          {contact.example ? (
            <p className="help">
              These are examples. The support line is not open yet.{' '}
              <Placeholder status="not-for-release" />
            </p>
          ) : null}
        </>
      ) : result.phase === 'loading' ? (
        <p role="status">Getting our contact details.</p>
      ) : result.phase === 'error' ? (
        <div role="alert">
          <p>We could not get our contact details just now, so none are shown.</p>
          <button type="button" className="secondary" onClick={retry}>
            Try again
          </button>
        </div>
      ) : (
        <p>The support line is not open yet. When it opens, the way to reach us is shown here.</p>
      )}
    </section>
  );
}

export function SupportContact() {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getSupportContact', { correlationId }),
    'support-contact',
  );
  return <SupportContactCard result={result} retry={retry} />;
}
