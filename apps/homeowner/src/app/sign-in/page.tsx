'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { Front } from '../../components/front';
import { SessionNotice } from '../../components/session-notice';
import { SignInMethods } from '../../components/sign-in-methods';
import { useServices, useSessionStatus } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';

/** `/sign-in` (FIX-HO-001 D9): the provider's methods; the intended destination is taken after sign-in (AC-04). */
export default function SignInPage() {
  const { destinations } = useServices();
  const status = useSessionStatus();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
  }, [status, router, destinations]);
  return (
    <Front words="Welcome back.">
      <h1>Sign in</h1>
      <SessionNotice />
      <SignInMethods />
    </Front>
  );
}
