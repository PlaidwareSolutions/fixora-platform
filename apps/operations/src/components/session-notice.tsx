'use client';

import { useNotice, useServices } from '@fixora/staff-shell';

/**
 * Shown after a sign-out the provider could not confirm (offline, or the provider was down): this
 * device is signed out, but the provider's own session may still be live. FIX-SEC-004: also shown
 * after the server ended a staff session for its age (`staff_session_limit`). FIX-OPSW-007 D-10 (the
 * FIX-MGMT-001 D10 precedent): shown when a power action needs a fresh sign-in
 * (`recent_sign_in_required`); it is dismissed by the next sign-in or sign-out (`app-context.tsx`).
 */
export function SessionNotice() {
  const raised = useNotice('provider_session_may_be_live');
  const limit = useNotice('staff_session_limit');
  const recent = useNotice('recent_sign_in_required');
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
            className="secondary"
            onClick={() => {
              notices.dismiss('staff_session_limit');
            }}
          >
            Dismiss
          </button>
        </section>
      ) : null}
      {recent && !limit ? (
        <section className="state" role="status" data-state="recent_sign_in_required">
          <h2>Sign in again to confirm it is you</h2>
          <p>
            This change needs a sign-in from the last 15 minutes. Sign in again, then confirm the
            change once more. What you had typed is kept.
          </p>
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
      <button type="button" className="secondary" onClick={onDismiss}>
        Dismiss
      </button>
    </section>
  );
}
