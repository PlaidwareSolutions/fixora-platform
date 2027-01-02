'use client';

import type { SignInOutcome, SignInRequest } from '@fixora/auth-client';
import Link from 'next/link';
import { type SyntheticEvent, useState } from 'react';

import {
  CODE_WORDS,
  EMAIL_WORDS,
  FieldProblem,
  PASSWORD_WORDS,
  problemProps,
  useFormCheck,
} from './form-check';
import { PasswordField } from './password-field';
import { StateView, type ViewState } from './state-view';
import { usePasskeySupport } from '../lib/account/use-passkey-support';
import { useServices } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { type SignInEntry, stateOfSignInFailure } from '../lib/sign-in-reasons';

/** What the person typed for a request, so that a refusal can name it. */
function entryOf(request: SignInRequest): SignInEntry | undefined {
  if (request.method === 'email_code') return request.step === 'confirm' ? 'code' : undefined;
  return request.method === 'password' ? 'password' : undefined;
}

/**
 * The sign-in methods of the composed provider (FIX-HO-001 D9), shared by `/sign-in` and the in-place
 * re-authentication of an expired session (review finding A), so re-authenticating never unmounts
 * the protected screen. Form input stays through any failure. `idPrefix` keeps field ids unique.
 */
export function SignInMethods({ idPrefix = 'sign-in' }: { readonly idPrefix?: string }) {
  const { provider, session, reporter } = useServices();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  // where the code went: the password form below changes `email`
  const [sentTo, setSentTo] = useState<string | undefined>(undefined);
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ViewState | undefined>(undefined);
  // one check for every method's form: the field ids are unique, and a check starts anew
  const fields = useFormCheck({
    [`${idPrefix}-fixture-token`]: { missing: 'Enter your test sign-in token.' },
    [`${idPrefix}-code`]: CODE_WORDS,
    [`${idPrefix}-email`]: EMAIL_WORDS,
    [`${idPrefix}-password-email`]: EMAIL_WORDS,
    [`${idPrefix}-password`]: PASSWORD_WORDS,
  });
  // a passkey control appears only where the browser can use one (FIX-HO-021 D8)
  const passkeyReady = usePasskeySupport();

  async function run(request: SignInRequest): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: ROUTES.signIn });
    const outcome = await session.signIn(request);
    setBusy(false);
    if (outcome.kind === 'failed') {
      setFailure(stateOfSignInFailure(outcome.reason, entryOf(request)));
      reporter.report({
        kind: 'error',
        name: 'sign_in_failed',
        route: ROUTES.signIn,
        state: stateOfSignInFailure(outcome.reason),
      });
    }
    if (outcome.kind === 'signed_in')
      reporter.report({ kind: 'funnel', name: 'sign_in_completed', route: ROUTES.signIn });
    return outcome;
  }

  const submit = (request: () => SignInRequest) => (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    void run(request()).then((outcome) => {
      if (outcome.kind === 'code_sent') setSentTo(email);
    });
  };

  // a new code to the same address, and a way back to a mistyped one (review 17)
  const resend = (to: string) => {
    fields.clear();
    setCode('');
    void run({ method: 'email_code', step: 'send', email: to }).then((outcome) => {
      if (outcome.kind === 'code_sent') setResent(true);
    });
  };
  const changeEmail = () => {
    fields.clear();
    setSentTo(undefined);
    setResent(false);
    setCode('');
    setFailure(undefined);
  };

  if (provider.methods.length === 0) return <StateView state="sign_in_unavailable" />;
  const offers = new Set(provider.methods);
  return (
    <div className="methods">
      {failure === undefined ? null : <StateView state={failure} />}
      {offers.has('fixture') ? (
        <form {...fields.form} onSubmit={submit(() => ({ method: 'fixture', token }))}>
          <label htmlFor={`${idPrefix}-fixture-token`}>Test sign-in token (development only)</label>
          <input
            id={`${idPrefix}-fixture-token`}
            name="fixture-token"
            autoComplete="off"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
            }}
            {...problemProps(
              fields.problems,
              `${idPrefix}-fixture-token`,
              `${idPrefix}-fixture-help`,
            )}
            required
          />
          <FieldProblem id={`${idPrefix}-fixture-token`} problems={fields.problems} />
          <p className="help" id={`${idPrefix}-fixture-help`}>
            Paste your test sign-in token.
          </p>
          <button type="submit" disabled={busy}>
            Sign in
          </button>
        </form>
      ) : null}
      {offers.has('email_code') ? (
        sentTo !== undefined ? (
          <form
            {...fields.form}
            onSubmit={submit(() => ({ method: 'email_code', step: 'confirm', code }))}
          >
            {resent ? null : <p>We sent a code to {sentTo}.</p>}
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
              {...problemProps(fields.problems, `${idPrefix}-code`)}
              required
            />
            <FieldProblem id={`${idPrefix}-code`} problems={fields.problems} />
            <button type="submit" disabled={busy}>
              Continue
            </button>
            {resent ? <p role="status">We sent a new code to {sentTo}.</p> : null}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  resend(sentTo);
                }}
              >
                Send a new code
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={changeEmail}>
                Use a different email
              </button>
            </div>
          </form>
        ) : (
          <form
            {...fields.form}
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
              {...problemProps(fields.problems, `${idPrefix}-email`)}
              required
            />
            <FieldProblem id={`${idPrefix}-email`} problems={fields.problems} />
            <button type="submit" disabled={busy}>
              Email me a code
            </button>
          </form>
        )
      ) : null}
      {offers.has('password') ? (
        <form {...fields.form} onSubmit={submit(() => ({ method: 'password', email, password }))}>
          <label htmlFor={`${idPrefix}-password-email`}>Email</label>
          <input
            id={`${idPrefix}-password-email`}
            name="username"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
            {...problemProps(fields.problems, `${idPrefix}-password-email`)}
            required
          />
          <FieldProblem id={`${idPrefix}-password-email`} problems={fields.problems} />
          <label htmlFor={`${idPrefix}-password`}>Password</label>
          <PasswordField
            id={`${idPrefix}-password`}
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            {...problemProps(fields.problems, `${idPrefix}-password`)}
            required
          />
          <FieldProblem id={`${idPrefix}-password`} problems={fields.problems} />
          <button type="submit" disabled={busy}>
            Sign in with password
          </button>
          <p>
            <Link href={ROUTES.forgotPassword}>Forgot your password?</Link>
          </p>
        </form>
      ) : null}
      {offers.has('password') ? (
        <p className="front-foot">
          New to Fixora?{' '}
          <Link className="in-text" href={ROUTES.signUp}>
            Create an account with a password
          </Link>
        </p>
      ) : null}
      {provider.oauthProviders.map((name) => (
        <p key={name}>
          <button
            type="button"
            className="secondary"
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
      {offers.has('passkey') && passkeyReady ? (
        <p>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              void run({ method: 'passkey' });
            }}
          >
            Sign in with a passkey
          </button>
        </p>
      ) : null}
    </div>
  );
}
