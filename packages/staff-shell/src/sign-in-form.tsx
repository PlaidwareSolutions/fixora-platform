'use client';

import type { SignInFailureReason, SignInOutcome, SignInRequest } from '@fixora/auth-client';
import { type SyntheticEvent, useState } from 'react';

import { useServices } from './services.js';

/**
 * The sign-in form of the composed provider, shown inside the gate (FIX-OPSW-001 D2). Offers the
 * email code and, in development only, the test token. Nothing is stored here; the form input is
 * component memory.
 */

const FAILURE_COPY: Readonly<Record<SignInFailureReason, string>> = {
  invalid: 'That did not work. Check what you entered and try again.',
  expired: 'That code has expired. Ask for a new one.',
  rate_limited: 'Too many attempts. Please wait a moment and try again.',
  unavailable: 'Sign-in is temporarily unavailable. Try again in a moment.',
  cancelled: 'Cancelled.',
  not_supported: 'Sign-in is not available yet.',
  weak_password: 'That did not work. Check what you entered and try again.',
};

export function SignInForm() {
  const { provider, session, reporter, profile } = useServices();
  const { idPrefix } = profile;
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SignInFailureReason | undefined>(undefined);

  async function run(request: SignInRequest): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await session.signIn(request);
    setBusy(false);
    if (outcome.kind === 'failed') {
      setFailure(outcome.reason);
      reporter.report({
        kind: 'error',
        name: 'sign_in_failed',
        route: '/',
        state: outcome.reason,
      });
    }
    return outcome;
  }

  const submit = (request: () => SignInRequest) => (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    void run(request()).then((outcome) => {
      if (outcome.kind === 'code_sent') setCodeSent(true);
    });
  };

  const offers = new Set(provider.methods);
  if (offers.size === 0) return null;
  return (
    <>
      {failure === undefined ? null : (
        <p role="alert" className="error">
          {FAILURE_COPY[failure]}
        </p>
      )}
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
          <button type="submit" disabled={busy}>
            Sign in
          </button>
        </form>
      ) : null}
      {offers.has('email_code') ? (
        codeSent ? (
          <form onSubmit={submit(() => ({ method: 'email_code', step: 'confirm', code }))}>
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
            <p>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setCodeSent(false);
                  setCode('');
                  setFailure(undefined);
                }}
              >
                Use a different email
              </button>
            </p>
          </form>
        ) : (
          <form onSubmit={submit(() => ({ method: 'email_code', step: 'send', email }))}>
            <label htmlFor={`${idPrefix}-email`}>Work email</label>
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
