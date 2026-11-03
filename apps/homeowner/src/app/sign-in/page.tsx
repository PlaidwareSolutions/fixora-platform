'use client';

import type { SignInOutcome, SignInRequest } from '@fixora/auth-client';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, useEffect, useState } from 'react';

import { StateView, type ViewState } from '../../components/state-view';
import { useServices, useSessionStatus } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';

const REASON_STATE: Readonly<Record<string, ViewState>> = {
  invalid: 'validation',
  expired: 'session_expired',
  rate_limited: 'rate_limited',
  unavailable: 'provider_unavailable',
  cancelled: 'aborted',
  not_supported: 'sign_in_unavailable',
};

/**
 * `/sign-in` (FIX-HO-001 D9): the methods the composed provider offers. The intended destination is
 * kept and taken after sign-in (AC-04). Form input stays on the page through any failure.
 */
export default function SignInPage() {
  const { provider, session, destinations, reporter } = useServices();
  const status = useSessionStatus();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ViewState | undefined>(undefined);

  useEffect(() => {
    if (status === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
  }, [status, router, destinations]);

  async function run(request: SignInRequest): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: ROUTES.signIn });
    const outcome = await session.signIn(request);
    setBusy(false);
    if (outcome.kind === 'failed') setFailure(REASON_STATE[outcome.reason] ?? 'unexpected');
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

  if (provider.methods.length === 0) return <StateView state="sign_in_unavailable" />;
  const offers = new Set(provider.methods);
  return (
    <>
      <h1>Sign in</h1>
      {failure === undefined ? null : <StateView state={failure} />}
      {offers.has('fixture') ? (
        <form onSubmit={submit(() => ({ method: 'fixture', token }))}>
          <label htmlFor="fixture-token">Test sign-in token (development only)</label>
          <input
            id="fixture-token"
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
            <label htmlFor="code">The code we emailed you</label>
            <input
              id="code"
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
          </form>
        ) : (
          <form onSubmit={submit(() => ({ method: 'email_code', step: 'send', email }))}>
            <label htmlFor="email">Email</label>
            <input
              id="email"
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
      {offers.has('password') ? (
        <form onSubmit={submit(() => ({ method: 'password', email, password }))}>
          <label htmlFor="password-email">Email</label>
          <input
            id="password-email"
            name="username"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
            required
          />
          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            required
          />
          <button type="submit" disabled={busy}>
            Sign in with password
          </button>
        </form>
      ) : null}
      {provider.oauthProviders.map((name) => (
        <p key={name}>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void run({
                method: 'oauth',
                step: 'start',
                provider: name,
                callbackUrl: `${window.location.origin}${ROUTES.authCallback}`,
              });
            }}
          >
            {name === 'google' ? 'Continue with Google' : 'Continue with Apple'}
          </button>
        </p>
      ))}
      {offers.has('passkey') ? (
        <p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void run({ method: 'passkey' });
            }}
          >
            Sign in with a passkey
          </button>
        </p>
      ) : null}
    </>
  );
}
