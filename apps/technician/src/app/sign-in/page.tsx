'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { SessionNotice } from '../../components/session-notice';
import { SignInMethods } from '../../components/sign-in-methods';
import { useServices, useSessionStatus } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';

/** `/sign-in`: the provider's methods; the intended destination is taken after sign-in. */
export default function SignInPage() {
  const { destinations } = useServices();
  const status = useSessionStatus();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
  }, [status, router, destinations]);
  return (
    <>
      <div className="welcome-head">
        <span className="logo" aria-hidden="true" />
        <h1>Sign in</h1>
        <p className="lead">Use the email address your company invited.</p>
      </div>
      <SessionNotice />
      <div className="card">
        <SignInMethods />
      </div>
    </>
  );
}
