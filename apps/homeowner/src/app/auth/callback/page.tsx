'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { StateView } from '../../../components/state-view';
import { useServices } from '../../../lib/app-context';
import { ROUTES } from '../../../lib/routes';

/**
 * `/auth/callback`: completes an OAuth return. The query string is read once, removed from the
 * address bar and history at once (never shown, logged or kept), then handed to the provider.
 */
export default function AuthCallbackPage() {
  const { session, destinations } = useServices();
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const search = window.location.search;
    window.history.replaceState(null, '', ROUTES.authCallback);
    void session.signIn({ method: 'oauth', step: 'complete', search }).then((outcome) => {
      if (outcome.kind === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
      else setFailed(true);
    });
  }, [session, destinations, router]);
  return failed ? <StateView state="validation" /> : <StateView state="loading" />;
}
