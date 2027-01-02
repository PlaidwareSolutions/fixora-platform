'use client';

import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useServices, useSessionState } from '../lib/app-context';
import { protectedView } from '../lib/protected-view';
import { ROUTES } from '../lib/routes';
import { SignInMethods } from './sign-in-methods';
import { StateView } from './state-view';

/**
 * The client guard of a protected screen (FIX-HO-001 D9, reused by FIX-TECH-001): it only redirects or waits; it never
 * stands in for a server decision, and the screen it wraps always reads the server.
 *
 * - Signed out: the path is remembered and the visitor is sent to sign-in (AC-04); no protected
 *   call is made (AC-07). After the person's own sign-out nothing is remembered, so the next person
 *   on the tab lands on the home screen (review finding C).
 * - Session expired: the screen **stays mounted** with its unsent input, and the person signs in
 *   again in place (review finding A, AC-08); the path is remembered too, in case they reload.
 */
export function Protected({ children }: { readonly children: ReactNode }) {
  const state = useSessionState();
  const status = state.status;
  const { destinations, session } = useServices();
  const router = useRouter();
  const path = usePathname();
  const [mountBase] = useState(() => Math.random().toString(36).slice(2));
  // a different person signing in over an expired session starts the screen afresh (review 16);
  // G-CMD-RETRY-PERSON-1: every generation move unmounts or remounts the screen (lib/protected-view.ts)
  const view = protectedView(state, mountBase);
  const expired = useRef(false);
  useEffect(() => {
    if (status === 'signed_out') {
      if (state.signedOutByUser === true) {
        // after the person's own sign-out (or Back to a protected page) nothing is remembered
        router.replace(ROUTES.entry);
        return;
      }
      destinations.remember(`${path}${window.location.search}`);
      router.replace(ROUTES.signIn);
    } else if (status === 'session_expired') {
      expired.current = true;
      destinations.remember(`${path}${window.location.search}`);
    } else if (status === 'signed_in' && expired.current) {
      expired.current = false;
      destinations.clear(); // re-authenticated in place: the screen is still here
    }
  }, [status, state.signedOutByUser, path, router, destinations]);
  if (view.screen) {
    return (
      <div key={view.key} data-mount-id={view.key}>
        {view.expired ? (
          <section
            aria-labelledby="reauth-heading"
            className="state"
            data-state="session_expired"
            data-icon="key"
          >
            <h2 id="reauth-heading">Your session has ended</h2>
            <p>Sign in again to continue. What you entered on this page is kept.</p>
            <SignInMethods idPrefix="reauth" />
          </section>
        ) : null}
        {children}
      </div>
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
