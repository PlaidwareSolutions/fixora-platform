'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { Front } from '../../components/front';
import { SessionNotice } from '../../components/session-notice';
import { SignInMethods } from '../../components/sign-in-methods';
import { useServices, useSessionStatus } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';

/** `/sign-in` (FIX-CON-001 D-9): the provider's methods; the intended destination is taken after sign-in . */
export default function SignInPage() {
  const { destinations } = useServices();
  const status = useSessionStatus();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signed_in') router.replace(destinations.take() ?? ROUTES.dashboard);
  }, [status, router, destinations]);
  return (
    <Front>
      <h1>Sign in</h1>
      <p className="lead">Manage your company&apos;s work with Fixora.</p>
      <SessionNotice />
      <SignInMethods />
    </Front>
  );
}
