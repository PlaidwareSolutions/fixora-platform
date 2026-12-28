'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Front } from '../../../components/front';
import { StateView, type ViewState } from '../../../components/state-view';
import { useServices } from '../../../lib/app-context';
import { ROUTES } from '../../../lib/routes';
import { stateOfSignInFailure } from '../../../lib/sign-in-reasons';

/**
 * `/auth/callback`: completes an OAuth return. The query string is read once, removed from the
 * address bar and history at once (never shown, logged or kept), then handed to the provider.
 */
export default function AuthCallbackPage() {
  const { session, destinations } = useServices();
  const router = useRouter();
  const [failed, setFailed] = useState<ViewState | undefined>(undefined);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const search = window.location.search;
    window.history.replaceState(null, '', ROUTES.authCallback);
    void session.signIn({ method: 'oauth', step: 'complete', search }).then((outcome) => {
      if (outcome.kind === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
      else
        setFailed(outcome.kind === 'failed' ? stateOfSignInFailure(outcome.reason) : 'validation');
    });
  }, [session, destinations, router]);
  if (failed === undefined) return <StateView state="loading" />;
  return (
    <Front words="Welcome back.">
      <StateView state={failed} pageHeading="Sign in" />
      <p className="front-foot">
        <Link href={ROUTES.signIn}>Back to sign in</Link>
      </p>
    </Front>
  );
}
