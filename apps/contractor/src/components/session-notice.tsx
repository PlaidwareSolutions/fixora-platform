'use client';

import { useNotice, useServices } from '../lib/app-context';

/**
 * Shown after a sign-out the provider could not confirm (offline, or the provider was down): this
 * device is signed out, but the provider's own session may still be live (FIX-HO-001 review 19).
 */
export function SessionNotice() {
  const raised = useNotice('provider_session_may_be_live');
  const { notices } = useServices();
  if (!raised) return null;
  return (
    <section className="state" role="alert" data-state="provider_session_may_be_live">
      <span className="icon-chip" data-icon="lock" aria-hidden="true" />
      <h2>You are signed out on this device</h2>
      <p>
        We could not reach the sign-in service to end your session there, so it may still be active.
        On a shared device, sign in and sign out again once you are online.
      </p>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          notices.dismiss('provider_session_may_be_live');
        }}
      >
        Dismiss
      </button>
    </section>
  );
}
