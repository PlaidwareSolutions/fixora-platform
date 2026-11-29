'use client';

import type { ReactNode } from 'react';

import { useServices, useSessionState } from '../lib/app-context';
import { type GateOutcome, gate } from '../lib/gate';
import { useAccess } from '../lib/use-access';
import { SecondFactor } from './second-factor';
import { SessionNotice } from './session-notice';
import { ShellFrame } from './shell-frame';
import { SignInForm } from './sign-in-form';
import { SignOutButton } from './sign-out-button';
import { StateView } from './state-view';

/**
 * The access gate (FIX-OPSW-001 D1; FIX-MGMT-001 D5): wraps every page in the root layout, so nothing of the
 * application renders until the server has said yes. It only decides what to show; it grants
 * nothing, and every later Management call is authorised by the server again.
 */
export function AccessGate({ children }: { readonly children: ReactNode }) {
  const { settings, session } = useServices();
  const state = useSessionState();
  const { access, retry } = useAccess();
  const outcome = gate({ configured: settings.configured, session: state, access });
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
        <span className="brand">Fixora management</span>
      </header>
      <main id="main">
        <StateView
          state={outcome.state}
          reference={outcome.reference}
          onRetry={outcome.retry === undefined ? undefined : onRetry}
        />
        {outcome.state === 'second_factor_required' ? (
          // FIX-SEC-004 Part 3: enrol or enter the code; then the server is asked again
          <SecondFactor onVerified={onRetry} />
        ) : null}
        {outcome.signIn ? (
          <>
            <SessionNotice />
            <SignInForm />
          </>
        ) : null}
        {outcome.signOut === true ? <SignOutButton /> : null}
      </main>
    </>
  );
}
