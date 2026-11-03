'use client';

import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';

import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { StateView } from './state-view';

/**
 * The client guard of a protected screen (FIX-HO-001 D9): it only redirects or waits; it never
 * stands in for a server decision, and the screen it wraps always reads the server. A signed-out
 * visitor is sent to sign-in with the path remembered (AC-04), and no protected call is made (AC-07).
 */
export function Protected({ children }: { readonly children: ReactNode }) {
  const status = useSessionStatus();
  const { destinations, session } = useServices();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (status === 'signed_out') {
      destinations.remember(`${path}${window.location.search}`);
      router.replace(ROUTES.signIn);
    }
  }, [status, path, router, destinations]);
  if (status === 'signed_in' || status === 'session_expired') {
    return (
      <>
        {status === 'session_expired' ? <StateView state="session_expired" /> : null}
        {children}
      </>
    );
  }
  if (status === 'unavailable') {
    return (
      <StateView
        state="provider_unavailable"
        onRetry={() => {
          void session.restore();
        }}
      />
    );
  }
  return <StateView state="loading" />;
}
