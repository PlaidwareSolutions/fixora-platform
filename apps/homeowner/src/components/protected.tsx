'use client';

import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useServices, useSessionState } from '../lib/app-context';
import { ROUTES, rememberedAddress } from '../lib/routes';
import { SignInMethods } from './sign-in-methods';
import { SignInAsked, StateView } from './state-view';

/**
 * The client guard of a protected screen (FIX-HO-001 D9): it only redirects or waits; it never
 * stands in for a server decision, and the screen it wraps always reads the server.
 *
 * - Signed out: the path is remembered and the visitor is sent to sign-in (AC-04); no protected
 *   call is made (AC-07). After the person's own sign-out nothing is remembered, so the next person
 *   on the tab lands on the home screen (review finding C).
 * - Session expired: the screen **stays mounted** with its unsent input, and the person signs in
 *   again in place (review finding A, AC-08); the path is remembered too, in case they reload.
 *   Where only a step asked for a recent sign-in (`confirmOnly`), the panel says that the person is
 *   still signed in and confirms that it is them.
 * - A page whose query must not be kept (`keepsQuery`: the card provider's return to the payment
 *   page) is remembered by its path alone (FIX-HO-013 review round 2026-12-01, MAJOR-2).
 */
export function Protected({ children }: { readonly children: ReactNode }) {
  const state = useSessionState();
  const status = state.status;
  const { destinations, session } = useServices();
  const router = useRouter();
  const path = usePathname();
  const [mountBase] = useState(() => Math.random().toString(36).slice(2));
  // a different person signing in over an expired session starts the screen afresh (review 16)
  const epoch = state.epoch ?? 0;
  const mountId = `${mountBase}-${String(epoch)}`;
  const expired = useRef(false);
  useEffect(() => {
    if (status === 'signed_out') {
      if (state.signedOutByUser === true) {
        // after the person's own sign-out (or Back to a protected page) nothing is remembered
        router.replace(ROUTES.entry);
        return;
      }
      destinations.remember(rememberedAddress(path, window.location.search));
      router.replace(ROUTES.signIn);
    } else if (status === 'session_expired') {
      expired.current = true;
      destinations.remember(rememberedAddress(path, window.location.search));
    } else if (status === 'signed_in' && expired.current) {
      expired.current = false;
      destinations.clear(); // re-authenticated in place: the screen is still here
    }
  }, [status, state.signedOutByUser, path, router, destinations]);
  if (status === 'signed_in' || status === 'session_expired') {
    return (
      <div key={mountId} data-mount-id={mountId}>
        {status === 'session_expired' ? (
          <section aria-labelledby="reauth-heading" className="state" data-state="session_expired">
            <h2 id="reauth-heading">
              {state.confirmOnly === true ? 'Confirm it is you' : 'Your session has ended'}
            </h2>
            <p>
              {state.confirmOnly === true
                ? 'You are still signed in. For your security, this step needs a sign-in from the last 15 minutes. Sign in once more here. What you entered on this page is kept.'
                : 'Sign in again to continue. What you entered on this page is kept.'}
            </p>
            <SignInMethods idPrefix="reauth" />
          </section>
        ) : null}
        <SignInAsked value={status === 'session_expired'}>{children}</SignInAsked>
      </div>
    );
  }
  if (status === 'unavailable') {
    return (
      <StateView
        state="provider_unavailable"
        pageHeading="Sign in"
        onRetry={() => {
          void session.restore();
        }}
      />
    );
  }
  return <StateView state="loading" />;
}
