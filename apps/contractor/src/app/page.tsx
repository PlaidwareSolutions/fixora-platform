'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { Front } from '../components/front';
import { SessionNotice } from '../components/session-notice';
import { StateView } from '../components/state-view';
import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';

/** `/`: the public entry screen; a signed-in person goes straight home (FIX-CON-001 D-9). */
export default function EntryPage() {
  const status = useSessionStatus();
  const { provider, session } = useServices();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signed_in') router.replace(ROUTES.dashboard);
  }, [status, router]);
  if (status === 'restoring' || status === 'signed_in' || status === 'signing_in') {
    return <StateView state="loading" />;
  }
  return (
    <Front>
      <h1>Fixora for service companies</h1>
      <p className="lead">Sign in to manage your company's work with Fixora.</p>
      <SessionNotice />
      {status === 'unavailable' ? (
        <StateView
          state="provider_unavailable"
          onRetry={() => {
            void session.restore();
          }}
        />
      ) : null}
      {provider.methods.length === 0 ? (
        <StateView state="sign_in_unavailable" />
      ) : (
        <p className="actions">
          <Link href={ROUTES.signIn} className="button">
            Sign in
          </Link>
        </p>
      )}
      <p>
        New here? You join your company with an invitation link. Open the link you got first. If you
        have none, ask your company administrator for one, or{' '}
        <Link className="in-text" href={ROUTES.support}>
          contact Fixora support
        </Link>
        .
      </p>
    </Front>
  );
}
