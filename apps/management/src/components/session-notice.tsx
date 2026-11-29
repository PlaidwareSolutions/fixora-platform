'use client';

import { useNotice, useServices } from '@fixora/staff-shell';

/**
 * Shown after a sign-out the provider could not confirm (offline, or the provider was down): this
 * device is signed out, but the provider's own session may still be live. FIX-SEC-004: also shown
 * after the server ended a staff session for its age (`staff_session_limit`). FIX-MGMT-001 D10: shown
 * when a power action needs a fresh sign-in (`recent_sign_in_required`).
 */
export function SessionNotice() {
  const raised = useNotice('provider_session_may_be_live');
  const limit = useNotice('staff_session_limit');
  const recent = useNotice('recent_sign_in_required');
  const { notices } = useServices();
  return (
    <SessionNoticeView
      raised={raised}
      limit={limit}
      recent={recent}
      onDismiss={(name) => {
        notices.dismiss(name);
      }}
    />
  );
}

/** The notices for known flags (exported for the component tests, which render without a DOM). */
export function SessionNoticeView({
  raised,
  limit,
  recent,
  onDismiss,
}: {
  readonly raised: boolean;
  readonly limit: boolean;
  readonly recent: boolean;
  readonly onDismiss: (name: 'staff_session_limit' | 'provider_session_may_be_live') => void;
}) {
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
              onDismiss('staff_session_limit');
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
            This change needs a sign-in from the last 15 minutes. Sign in again, then choose the
            change once more. What you had typed is kept.
          </p>
        </section>
      ) : null}
      {raised ? (
        <ProviderSessionNotice
          onDismiss={() => {
            onDismiss('provider_session_may_be_live');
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
