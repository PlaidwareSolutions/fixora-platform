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
      <div className="welcome-head">
        <span className="logo" aria-hidden="true" />
        <h1>Fixora for technicians</h1>
        <p className="lead">Sign in to see your profile and your onboarding status.</p>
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
        <div className="stacked">
          <Link className="button" href={ROUTES.signIn}>
            Sign in
          </Link>
        </div>
      )}
      <ul className="plain promises" aria-label="In this app">
        <li data-icon="inbox">
          <strong>Job offers</strong> See what is open and accept or decline it.
        </li>
        <li data-icon="calendar">
          <strong>Your visits</strong> Set a visit time, follow it and copy it to your calendar.
        </li>
        <li data-icon="tools">
          <strong>The work itself</strong> Findings, scope, photos, parts and tasks in one place.
        </li>
      </ul>
      <p>
        <Link className="pill" href={ROUTES.welcome}>
          See how it works
        </Link>
      </p>
      <p className="footnote">
        New here? Your company invites you. Open the link in the email it sent you.
      </p>
    </>
  );
}
