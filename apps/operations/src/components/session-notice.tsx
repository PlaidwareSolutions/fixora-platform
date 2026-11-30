'use client';

import { useNotice, useServices } from '@fixora/staff-shell';

/**
 * Shown after a sign-out the provider could not confirm (offline, or the provider was down): this
 * device is signed out, but the provider's own session may still be live. FIX-SEC-004: also shown
 * after the server ended a staff session for its age (`staff_session_limit`).
 */
export function SessionNotice() {
  const raised = useNotice('provider_session_may_be_live');
  const limit = useNotice('staff_session_limit');
  const { notices } = useServices();
  return (
    <>
      {limit ? (
        <section className="state" role="status" data-state="staff_session_limit">
          <h2>Your staff session reached its 8-hour limit</h2>
          <p>
            You were signed out. Sign in again to start a new session. Anything you had typed was
            cleared.
          </p>
          <button
            type="button"
            onClick={() => {
              notices.dismiss('staff_session_limit');
            }}
          >
            Dismiss
          </button>
        </section>
      ) : null}
      {raised ? (
        <ProviderSessionNotice
          onDismiss={() => {
            notices.dismiss('provider_session_may_be_live');
          }}
        />
      ) : null}
    </>
  );
}

function ProviderSessionNotice({ onDismiss }: { readonly onDismiss: () => void }) {
  return (
    <section className="state" role="alert" data-state="provider_session_may_be_live">
      <h2>You are signed out on this device</h2>
      <p>
        We could not reach the sign-in service to end your session there, so it may still be active.
        On a shared device, sign in and sign out again once you are online.
      </p>
      <button type="button" onClick={onDismiss}>
        Dismiss
      </button>
    </section>
  );
}
