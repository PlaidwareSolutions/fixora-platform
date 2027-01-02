'use client';

import type { ReactNode } from 'react';

import { TestVersionNote } from './about-app.js';
import { useArriveOnPage } from './arrival.js';
import { useNotice, useServices, useSessionState } from './services.js';
import { type GateOutcome, gate } from './gate.js';
import { useAccess } from './use-access.js';
import { SecondFactor } from './second-factor.js';
import { SignInForm } from './sign-in-form.js';
import { SignOutButton } from './sign-out-button.js';
import { StateView } from './state-view.js';

/**
 * The access gate (FIX-OPSW-001 D1; FIX-MGMT-001 D5): wraps every page in the root layout, so nothing of the
 * application renders until the server has said yes. It only decides what to show; it grants
 * nothing, and every later call is authorised by the server again. Shared by both staff apps
 * (FIX-SEC-005 Part 2b): the brand, the shell and the sign-in notice come from the app's profile.
 */
export function AccessGate({ children }: { readonly children: ReactNode }) {
  const { settings, session } = useServices();
  const state = useSessionState();
  const { access, retry } = useAccess();
  // a change asked for a recent sign-in: the person is still signed in, and the notice says the rest
  const confirmOnly = useNotice('recent_sign_in_required');
  const outcome = gate({ configured: settings.configured, session: state, access, confirmOnly });
  return (
    <GateView
      outcome={outcome}
      onRetry={
        outcome.kind === 'screen' && outcome.retry === 'restore'
          ? () => {
              void session.restore();
            }
          : retry
      }
    >
      {children}
    </GateView>
  );
}

const CONFIRM_ONLY = Object.freeze({
  title: 'Confirm it is you',
  body: 'You are still signed in.',
});

/** The rendering of one gate outcome; the shell (and `children`) only for the shell outcome. */
export function GateView({
  outcome,
  onRetry,
  children,
}: {
  readonly outcome: GateOutcome;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}) {
  const { profile } = useServices();
  const { ShellFrame, SessionNotice } = profile;
  useArriveOnPage(outcome.kind === 'shell');
  if (outcome.kind === 'shell') {
    return (
      <ShellFrame
        permissions={outcome.permissions}
        userId={outcome.userId}
        degraded={outcome.degraded}
        onRetry={onRetry}
      >
        {children}
      </ShellFrame>
    );
  }
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <span className="brand">{profile.brand}</span>
      </header>
      <main id="main">
        <div className="entry">
          <StateView
            state={outcome.state}
            reference={outcome.reference}
            onRetry={outcome.retry === undefined ? undefined : onRetry}
            override={outcome.confirmOnly === true ? CONFIRM_ONLY : profile.copy?.[outcome.state]}
          />
          {outcome.state === 'second_factor_required' ? (
            // FIX-SEC-004 Part 3: enrol or enter the code; then the server is asked again
            <SecondFactor onVerified={onRetry} />
          ) : null}
          {outcome.signIn ? (
            <>
              <SessionNotice />
              <SignInForm />
              <TestVersionNote />
            </>
          ) : null}
          {outcome.signOut === true ? <SignOutButton className="secondary" /> : null}
        </div>
      </main>
    </>
  );
}
