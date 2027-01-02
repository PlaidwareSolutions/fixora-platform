'use client';

import type { SignInOutcome, SignInRequest } from '@fixora/auth-client';
import { type SyntheticEvent, useState } from 'react';

import { StateView, type ViewState } from './state-view';
import { useServices } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { stateOfSignInFailure } from '../lib/sign-in-reasons';

/**
 * The sign-in methods of the composed provider (FIX-CON-001 D-6), shared by `/sign-in` and the
 * in-place re-authentication of an expired session so re-authenticating never unmounts the protected
 * screen. Form input stays through any failure. `idPrefix` keeps field ids unique. Only the email code
 * (and the development-only fixture) has a screen here.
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
  const [wrongCode, setWrongCode] = useState(false);

  async function run(request: SignInRequest): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    setWrongCode(false);
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: ROUTES.signIn });
    const outcome = await session.signIn(request);
    setBusy(false);
    if (outcome.kind === 'failed') {
      const state = stateOfSignInFailure(outcome.reason);
      const typedCode = request.method === 'email_code' && request.step === 'confirm';
      if (typedCode && outcome.reason === 'invalid') setWrongCode(true);
      else setFailure(state);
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

  // a new code to the same address, and a way back to a mistyped one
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
    setWrongCode(false);
    setFailure(undefined);
  };

  if (provider.methods.length === 0) return <StateView state="sign_in_unavailable" />;
  const offers = new Set(provider.methods);
  return (
    <>
      {failure === undefined ? null : <StateView state={failure} />}
      {offers.has('fixture') ? (
        <form onSubmit={submit(() => ({ method: 'fixture', token }))}>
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
          <p className="actions">
            <button type="submit" disabled={busy}>
              Sign in
            </button>
          </p>
        </form>
      ) : null}
      {offers.has('email_code') ? (
        codeSent ? (
          <form onSubmit={submit(() => ({ method: 'email_code', step: 'confirm', code }))}>
            {resent ? null : <p>We sent a code to {email}.</p>}
            {wrongCode ? (
              <p role="alert">
                That code is not right. Type the code from our newest email to you, or ask for a new
                one.
              </p>
            ) : null}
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
            <p className="actions">
              <button type="submit" disabled={busy}>
                Continue
              </button>
            </p>
            {resent ? <p role="status">We sent a new code to {email}.</p> : null}
            <p className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={resend}>
                Send a new code
              </button>{' '}
              <button type="button" className="secondary" disabled={busy} onClick={changeEmail}>
                Use a different email
              </button>
            </p>
          </form>
        ) : (
          <form onSubmit={submit(() => ({ method: 'email_code', step: 'send', email }))}>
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
            <p className="actions">
              <button type="submit" disabled={busy}>
                Email me a code
              </button>
            </p>
          </form>
        )
      ) : null}
    </>
  );
}
