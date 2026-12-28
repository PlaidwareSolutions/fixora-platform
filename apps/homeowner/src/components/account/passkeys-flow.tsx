'use client';

import type { PasskeyEntry } from '@fixora/auth-client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { StateView, type ViewState } from '../state-view';
import { useServices, useSessionStatus } from '../../lib/app-context';
import { useLoad } from '../../lib/use-server';
import { changePasskey } from '../../lib/account/passkeys';
import { usePasskeySupport } from '../../lib/account/use-passkey-support';
import { ROUTES } from '../../lib/routes';

/**
 * `/account/passkeys` (FIX-HO-021 AC-06): the signed-in person's passkeys, with add and remove. Both
 * changes pass the server's recent sign-in check first (`lib/account/passkeys.ts`); a stale sign-in
 * shows the "sign in again" step and the change is asked for again afterwards. A browser without
 * passkey support shows no add control and nothing else changes.
 */
type Listing =
  | { readonly phase: 'loading' }
  | { readonly phase: 'listed'; readonly passkeys: readonly PasskeyEntry[] }
  | { readonly phase: 'error'; readonly state: ViewState };

function PasskeysManager() {
  const { api, session, reporter } = useServices();
  const status = useSessionStatus();
  const supported = usePasskeySupport();
  const [listing, setListing] = useState<Listing>({ phase: 'loading' });
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<ViewState | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);

  const [reload, setReload] = useState(0);
  const load = useCallback(() => {
    setReload((value) => value + 1);
  }, []);
  useEffect(() => {
    if (status !== 'signed_in') return;
    let live = true;
    void session.listPasskeys().then((outcome) => {
      if (!live) return;
      setListing(
        outcome.kind === 'listed'
          ? { phase: 'listed', passkeys: outcome.passkeys }
          : // a sign-in without passkeys holds none: the page says so, not that something failed
            outcome.reason === 'not_supported'
            ? { phase: 'listed', passkeys: [] }
            : { phase: 'error', state: 'provider_unavailable' },
      );
    });
    return () => {
      live = false;
    };
  }, [status, session, reload]);
  // the sign-in step is shown while the session is flagged for it; signing in again clears the flag
  const showStepUp = stepUp && status === 'session_expired';

  async function change(
    run: () => ReturnType<typeof session.registerPasskey>,
    done: string,
    event: 'passkey_registered' | 'passkey_removed',
  ) {
    setBusy(true);
    setNotice(undefined);
    setFailure(undefined);
    setStepUp(false);
    const result = await changePasskey({ api, session, change: run });
    setBusy(false);
    if (result.kind === 'step_up') {
      setStepUp(true);
    } else if (result.kind === 'done') {
      setNotice(done);
      reporter.report({ kind: 'funnel', name: event, route: ROUTES.accountPasskeys });
      load();
    } else if (result.kind === 'cancelled') {
      setNotice('Nothing was changed.');
    } else {
      setFailure(result.state);
    }
  }

  return (
    <>
      <h1>Your passkeys</h1>
      <p className="lead">
        A passkey lets you sign in with your device instead of a password or a code.
      </p>
      {showStepUp ? (
        <section data-state="step_up" role="alert" aria-labelledby="step-up-heading">
          <h2 id="step-up-heading">Sign in again to continue</h2>
          <p>
            For your security, changing a passkey needs a sign-in from the last 15 minutes. Sign in
            again, then choose the change once more.
          </p>
        </section>
      ) : null}
      {failure === undefined ? null : <StateView state={failure} />}
      {notice === undefined ? null : <p role="status">{notice}</p>}
      {listing.phase === 'loading' ? <StateView state="loading" /> : null}
      {listing.phase === 'error' ? (
        <StateView
          state={listing.state}
          onRetry={() => {
            load();
          }}
        />
      ) : null}
      {listing.phase === 'listed' ? (
        listing.passkeys.length === 0 ? (
          <section className="empty" data-state="empty" role="status" aria-live="polite">
            <span aria-hidden="true" className="icon-chip" data-icon="key" />
            <p data-testid="no-passkeys">You have no passkeys yet.</p>
          </section>
        ) : (
          <ul aria-label="Your passkeys" className="rows">
            {listing.passkeys.map((entry) => (
              <li key={entry.id}>
                <span className="row-text">
                  <span className="row-title">{entry.label}</span>
                </span>
                {confirming === entry.id ? (
                  <>
                    <button
                      className="secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setConfirming(undefined);
                        void change(
                          () => session.removePasskey(entry.id),
                          'The passkey was removed.',
                          'passkey_removed',
                        );
                      }}
                    >
                      Confirm remove {entry.label}
                    </button>{' '}
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => {
                        setConfirming(undefined);
                      }}
                    >
                      Keep it
                    </button>
                  </>
                ) : (
                  <button
                    className="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirming(entry.id);
                    }}
                  >
                    Remove {entry.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )
      ) : null}
      {supported ? (
        <p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void change(
                () => session.registerPasskey(),
                'The passkey was added.',
                'passkey_registered',
              );
            }}
          >
            Add a passkey
          </button>
        </p>
      ) : null}
    </>
  );
}

/**
 * The gate (FIX-HO-021 B1): passkeys are managed only on an `ACTIVE` account, read from the server.
 * A passkey added before the address is proven would outlive the verification and let the one who
 * added it in; the server refuses the recent sign-in check for such an account too.
 */
export function PasskeysFlow() {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'me-passkeys',
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Your passkeys"
      />
    );
  }
  if (!result.data.registered || result.data.account_status !== 'ACTIVE') {
    return (
      <section
        className="card narrow"
        data-state="passkeys_need_active_account"
        aria-labelledby="passkeys-gate-heading"
      >
        <span aria-hidden="true" className="icon-chip" data-icon="key" />
        <h1 id="passkeys-gate-heading">Passkeys come after your email is confirmed</h1>
        <p>Confirm your email address first, then you can add a passkey.</p>
        <p>
          <Link href={ROUTES.accountPending} className="button">
            Confirm your email
          </Link>
        </p>
      </section>
    );
  }
  return <PasskeysManager />;
}
