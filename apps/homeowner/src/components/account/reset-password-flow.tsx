'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, useEffect, useRef, useState } from 'react';

import { StateView } from '../state-view';
import { useServices } from '../../lib/app-context';
import { takeResetToken } from '../../lib/account/token-page';
import { ROUTES } from '../../lib/routes';
import { FieldProblem, PASSWORD_WORDS, problemProps, useFormCheck } from '../form-check';
import { Front } from '../front';
import { PasswordField } from '../password-field';
import { FailureNotice, PasswordProblem, useStep } from './auth-parts';

/**
 * `/reset-password` (FIX-HO-021 AC-05): the page the reset message links to. The token is read once
 * and the address replaced at once; the token lives in this component's memory only and is dropped
 * the moment the provider answers that it is spent or expired. The page is served `no-store` and
 * with `Referrer-Policy: no-referrer` (the proxy), and links nowhere outside the app.
 */
export function ResetPasswordFlow() {
  const { session, reporter, destinations } = useServices();
  const router = useRouter();
  const [token, setToken] = useState<string | undefined | null>(null); // null: not read yet
  const [password, setPassword] = useState('');
  const step = useStep();
  const fields = useFormCheck({ 'reset-password': PASSWORD_WORDS });
  const read = useRef(false);

  useEffect(() => {
    if (read.current) return;
    read.current = true;
    setToken(takeResetToken(window.location, window.history));
  }, []);

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (typeof token !== 'string') return;
    if (!fields.check(event.currentTarget)) {
      step.clearRefusedPassword(); // one message for the field: what is missing now
      return;
    }
    void step
      .run(() => session.signIn({ method: 'password', step: 'reset_complete', token, password }))
      .then((outcome) => {
        setPassword('');
        if (outcome.kind === 'signed_in') {
          setToken(undefined);
          reporter.report({ kind: 'funnel', name: 'reset_completed', route: ROUTES.resetPassword });
          router.replace(destinations.take() ?? ROUTES.home);
        } else if (outcome.kind === 'failed' && outcome.reason === 'expired') {
          setToken(undefined); // spent or expired: the token is gone from memory too
        }
      });
  };

  if (token === null) return <StateView state="loading" />;
  if (token === undefined) {
    return (
      <Front words="Welcome back.">
        <section data-state="reset_link_expired" aria-labelledby="reset-heading">
          <h1 id="reset-heading">This link no longer works</h1>
          <StateView state="code_expired" />
          <p>
            <Link href={ROUTES.forgotPassword}>Ask for a new link</Link>
          </p>
        </section>
      </Front>
    );
  }
  return (
    <Front words="Welcome back.">
      <h1>Choose a new password</h1>
      <FailureNotice failure={step.failure} onRetry={step.clear} />
      <form {...fields.form} onSubmit={submit}>
        <label htmlFor="reset-password">New password</label>
        <PasswordField
          id="reset-password"
          name="password"
          autoComplete="new-password"
          value={password}
          aria-invalid={step.failure?.reason === 'weak_password' ? true : undefined}
          {...problemProps(
            fields.problems,
            'reset-password',
            step.failure?.reason === 'weak_password' ? 'reset-password-error' : undefined,
          )}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          required
        />
        <FieldProblem id="reset-password" problems={fields.problems} />
        <PasswordProblem id="reset-password-error" failure={step.failure} />
        <button type="submit" disabled={step.busy}>
          Set password
        </button>
      </form>
    </Front>
  );
}
