'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { HousePicture } from '../components/house-picture';
import { SessionNotice } from '../components/session-notice';
import { StateView } from '../components/state-view';
import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { Placeholder } from '../components/placeholder';

/** What the app does today, in the order a person meets it. */
const STEPS = [
  { icon: 'spark', title: 'Show what needs fixing', note: 'Photos and a few questions.' },
  { icon: 'file', title: 'See the first result', note: 'It is preliminary, before any visit.' },
  { icon: 'calendar', title: 'Ask for a visit', note: 'Say when you are available.' },
  { icon: 'history', title: 'Keep the record', note: 'Your home and its finished work.' },
] as const;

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
  const ready = provider.methods.length > 0;
  return (
    <>
      {/* what stands in the way of signing in comes before the button */}
      <SessionNotice />
      {status === 'unavailable' ? (
        <StateView
          state="provider_unavailable"
          onRetry={() => {
            void session.restore();
          }}
        />
      ) : null}
      <div className="hero entry-hero">
        <h1>Take care of your home with Fixora</h1>
        <p>Sign in to see your household and add your home.</p>
        {ready ? (
          <div className="actions">
            <Link href={ROUTES.signIn} className="button">
              Sign in
            </Link>
            {provider.methods.includes('password') ? (
              <Link href={ROUTES.signUp} className="button secondary">
                Create an account
              </Link>
            ) : null}
          </div>
        ) : null}
        <HousePicture />
      </div>
      {ready ? null : <StateView state="sign_in_unavailable" />}
      <section aria-labelledby="how" className="plain">
        <h2 id="how">How it works</h2>
        <ul className="grid small steps">
          {STEPS.map(({ icon, title, note }) => (
            <li key={title} className="card">
              <span className="icon-chip" data-icon={icon} aria-hidden="true" />
              <h3>{title}</h3>
              <p className="help">{note}</p>
            </li>
          ))}
        </ul>
        <p className="help">
          This is what Fixora does today. <Placeholder status="not-for-release" />
        </p>
      </section>
    </>
  );
}
