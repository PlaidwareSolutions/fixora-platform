'use client';

import type { SignInOutcome, SignInRequest } from '@fixora/auth-client';
import { type SyntheticEvent, useState } from 'react';

import { StateView, type ViewState } from './state-view';
import { useServices } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { stateOfSignInFailure } from '../lib/sign-in-reasons';

/**
 * The sign-in methods of the composed provider (FIX-HO-001 D9, reused by FIX-TECH-001 M6: the email code, and the fixture in development), shared by `/sign-in` and the in-place
 * re-authentication of an expired session (review finding A), so re-authenticating never unmounts
 * the protected screen. Form input stays through any failure. `idPrefix` keeps field ids unique.
 */
export function SignInMethods({ idPrefix = 'sign-in' }: { readonly idPrefix?: string }) {
  const { provider, session, reporter } = useServices();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ViewState | undefined>(undefined);

  async function run(request: SignInRequest): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: ROUTES.signIn });
    const outcome = await session.signIn(request);
    setBusy(false);
    if (outcome.kind === 'failed') {
      const state = stateOfSignInFailure(outcome.reason);
      setFailure(state);
      reporter.report({ kind: 'error', name: 'sign_in_failed', route: ROUTES.signIn, state });
    }
    if (outcome.kind === 'signed_in')
      reporter.report({ kind: 'funnel', name: 'sign_in_completed', route: ROUTES.signIn });
    return outcome;
  }

  const submit = (request: () => SignInRequest) => (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    void run(request()).then((outcome) => {
      if (outcome.kind === 'code_sent') setCodeSent(true);
    });
  };

  // a new code to the same address, and a way back to a mistyped one (review 17)
  const resend = () => {
    setCode('');
    void run({ method: 'email_code', step: 'send', email }).then((outcome) => {
      if (outcome.kind === 'code_sent') setResent(true);
    });
  };
  const changeEmail = () => {
    setCodeSent(false);
    setResent(false);
    setCode('');
    setFailure(undefined);
  };

  if (provider.methods.length === 0) return <StateView state="sign_in_unavailable" />;
  const offers = new Set(provider.methods);
  return (
    <>
      {failure === undefined ? null : <StateView state={failure} />}
      {offers.has('fixture') ? (
        <form className="sign-in" onSubmit={submit(() => ({ method: 'fixture', token }))}>
          <label htmlFor={`${idPrefix}-fixture-token`}>Test sign-in token (development only)</label>
          <input
            id={`${idPrefix}-fixture-token`}
            name="fixture-token"
            autoComplete="off"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
            }}
            required
          />
          <button type="submit" disabled={busy}>
            Sign in
          </button>
        </form>
      ) : null}
      {offers.has('email_code') ? (
        codeSent ? (
          <form
            className="sign-in"
            onSubmit={submit(() => ({ method: 'email_code', step: 'confirm', code }))}
          >
            <label htmlFor={`${idPrefix}-code`}>The code we emailed you</label>
            <input
              id={`${idPrefix}-code`}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
              }}
              required
            />
            <button type="submit" disabled={busy}>
              Continue
            </button>
            {resent ? <p role="status">We sent a new code to {email}.</p> : null}
            <p className="actions">
              <button type="button" className="quiet" disabled={busy} onClick={resend}>
                Send a new code
              </button>{' '}
              <button type="button" className="quiet" disabled={busy} onClick={changeEmail}>
                Use a different email
              </button>
            </p>
          </form>
        ) : (
          <form
            className="sign-in"
            onSubmit={submit(() => ({ method: 'email_code', step: 'send', email }))}
          >
            <label htmlFor={`${idPrefix}-email`}>Email</label>
            <input
              id={`${idPrefix}-email`}
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              required
            />
            <button type="submit" disabled={busy}>
              Email me a code
            </button>
          </form>
        )
      ) : null}
    </>
  );
}
