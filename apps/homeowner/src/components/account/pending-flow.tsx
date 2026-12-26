'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { StateView } from '../state-view';
import { useServices } from '../../lib/app-context';
import { nextRoute } from '../../lib/onboarding';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { FailureNotice, useStep } from './auth-parts';
import { VerificationCode } from './verification-code';

/**
 * `/account/pending` (FIX-HO-021 AC-02, AC-03): an account whose email is not verified yet
 * (OD-ID-002-02). The server says whether the account is still pending: this screen only reads it
 * (`GET /me`), offers a code to the address the provider session holds, and moves on once the server
 * says the account is active. It never decides that an address is verified. Resend and sign-out are
 * always available; the provider's own limit answers a resend asked too often.
 */
export function PendingFlow() {
  const { api, session, provider, reporter } = useServices();
  const router = useRouter();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'me-pending',
  );
  const route = result.phase === 'success' ? nextRoute(result.data) : undefined;
  const pending = result.phase === 'success' && route === ROUTES.accountPending;
  const [email] = useState(() => session.accountEmail());
  const [asked, setAsked] = useState(false);
  const send = useStep();
  const wasPending = useRef(false);

  useEffect(() => {
    if (pending) wasPending.current = true;
    if (result.phase !== 'success' || pending) return;
    // the server says the account is active: that is the verification (the client never decides it)
    if (wasPending.current) {
      reporter.report({
        kind: 'funnel',
        name: 'email_verification_completed',
        route: ROUTES.accountPending,
      });
    }
    router.replace(route ?? ROUTES.home);
  }, [result.phase, pending, route, router, reporter]);

  const ask = () => {
    if (email === undefined) return;
    void send
      .run(() => provider.signIn({ method: 'email_code', step: 'send', email, attach: true }))
      .then((outcome) => {
        if (outcome.kind === 'code_sent') {
          setAsked(true);
          reporter.report({
            kind: 'funnel',
            name: 'verification_sent',
            route: ROUTES.accountPending,
          });
        }
      });
  };
  const signOut = () => {
    void session.signOut().then(() => {
      router.replace(ROUTES.entry);
    });
  };

  if (result.phase === 'loading' || (result.phase === 'success' && !pending)) {
    return <StateView state="loading" />;
  }
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Your account is almost ready"
      />
    );
  }
  return (
    <section className="narrow card" aria-labelledby="pending-heading" data-state="account_pending">
      <span className="icon-chip" data-icon="message" aria-hidden="true" />
      <h1 id="pending-heading">Your account is almost ready</h1>
      <p>
        We need to confirm your email address before you can create your household.
        {email === undefined ? null : (
          <>
            {' '}
            We will send a code to <span data-testid="pending-email">{email}</span>.
          </>
        )}
      </p>
      {asked && email !== undefined ? (
        <VerificationCode
          idPrefix="pending"
          email={email}
          attach
          onVerified={() => {
            retry();
          }}
        />
      ) : email !== undefined ? (
        <>
          <FailureNotice failure={send.failure} />
          <p>
            <button type="button" disabled={send.busy} onClick={ask}>
              Email me a code
            </button>
          </p>
        </>
      ) : (
        <p>Sign out and sign in again to get a new code.</p>
      )}
      <p className="actions">
        <button type="button" className="secondary" onClick={signOut}>
          Sign out
        </button>{' '}
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </section>
  );
}
