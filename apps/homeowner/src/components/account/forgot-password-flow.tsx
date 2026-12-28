'use client';

import Link from 'next/link';
import { type SyntheticEvent, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { EMAIL_WORDS, FieldProblem, problemProps, useFormCheck } from '../form-check';
import { Front } from '../front';
import { FailureNotice, useStep } from './auth-parts';

/**
 * `/forgot-password` (FIX-HO-021 AC-05): asks for a reset message. The confirmation is the same for
 * every address, so the screen never says whether an account exists.
 */
export function ForgotPasswordFlow() {
  const { session, reporter } = useServices();
  const [email, setEmail] = useState('');
  const [asked, setAsked] = useState(false);
  const step = useStep();
  const fields = useFormCheck({ 'forgot-email': EMAIL_WORDS });
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    void step
      .run(() => session.signIn({ method: 'password', step: 'reset_start', email }))
      .then((outcome) => {
        if (outcome.kind === 'reset_sent') {
          setAsked(true);
          reporter.report({
            kind: 'funnel',
            name: 'reset_requested',
            route: ROUTES.forgotPassword,
          });
        }
      });
  };
  if (asked) {
    return (
      <Front words="Welcome back.">
        <section data-state="reset_asked" aria-labelledby="forgot-heading">
          <h1 id="forgot-heading">Check your email</h1>
          <p role="status">
            If that address has an account, we sent a message with a link to choose a new password.
          </p>
          <p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setAsked(false);
              }}
            >
              Use a different email
            </button>
          </p>
          <p className="front-foot">
            <Link href={ROUTES.signIn}>Back to sign in</Link>
          </p>
        </section>
      </Front>
    );
  }
  return (
    <Front words="Welcome back.">
      <h1>Reset your password</h1>
      <p className="lead">Tell us your email address and we will send you a link.</p>
      <FailureNotice failure={step.failure} onRetry={step.clear} />
      <form {...fields.form} onSubmit={submit}>
        <label htmlFor="forgot-email">Email</label>
        <input
          id="forgot-email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          {...problemProps(fields.problems, 'forgot-email')}
          required
        />
        <FieldProblem id="forgot-email" problems={fields.problems} />
        <button type="submit" disabled={step.busy}>
          Email me a reset link
        </button>
      </form>
      <p className="front-foot">
        <Link href={ROUTES.signIn}>Back to sign in</Link>
      </p>
    </Front>
  );
}
