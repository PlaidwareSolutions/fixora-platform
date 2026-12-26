'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { HousePicture } from '../components/house-picture';
import { SessionNotice } from '../components/session-notice';
import { StateView } from '../components/state-view';
import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';

/** `/`: the public entry screen; a signed-in person goes straight home (AC-04). */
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
      <div className="hero">
        <h1>Take care of your home with Fixora</h1>
        <p>Sign in to see your household and add your home.</p>
        <HousePicture />
      </div>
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
          <Link href={ROUTES.signIn} className="button">
            Sign in
          </Link>
        </p>
      )}
    </>
  );
}
