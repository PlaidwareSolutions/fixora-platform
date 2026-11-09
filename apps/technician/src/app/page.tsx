'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { SessionNotice } from '../components/session-notice';
import { StateView } from '../components/state-view';
import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';

/** `/`: the public entry screen; a signed-in person goes straight to their profile. */
export default function EntryPage() {
  const status = useSessionStatus();
  const { provider, session } = useServices();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signed_in') router.replace(ROUTES.home);
  }, [status, router]);
  if (status === 'restoring' || status === 'signed_in' || status === 'signing_in') {
    return <StateView state="loading" />;
  }
  return (
    <>
      <h1>Fixora for technicians</h1>
      <p>Sign in to see your profile and your onboarding status.</p>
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
        <p>
          <Link href={ROUTES.signIn}>Sign in</Link>
        </p>
      )}
    </>
  );
}
