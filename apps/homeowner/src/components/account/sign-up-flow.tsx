'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, useEffect, useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { FailureNotice, PasswordProblem, useStep } from './auth-parts';
import { VerificationCode } from './verification-code';

/**
 * `/sign-up` (FIX-HO-021 AC-01): an email address and a password. The answer is always "check your
 * email", whether or not the address already had an account, and the person is never signed in
 * until the code is confirmed. No password rule of Fixora's (OD-HO-021-03): the field carries no
 * length or pattern, and the provider's own reason is shown.
 */
export function SignUpFlow() {
  const { session, reporter, destinations } = useServices();
  const status = useSessionStatus();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState(false);
  const step = useStep();

  useEffect(() => {
    if (status === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
  }, [status, router, destinations]);

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    reporter.report({ kind: 'funnel', name: 'sign_up_started', route: ROUTES.signUp });
    void step
      .run(() => session.signIn({ method: 'password', step: 'sign_up', email, password }))
      .then((outcome) => {
        if (outcome.kind === 'code_sent') {
          setPassword(''); // the password is not needed again, and is not kept
          setSent(true);
          reporter.report({ kind: 'funnel', name: 'verification_sent', route: ROUTES.signUp });
        }
      });
  };

  if (sent) {
    return (
      <section aria-labelledby="sign-up-heading" data-state="check_email">
        <h1 id="sign-up-heading">Check your email</h1>
        <p>
          We sent a code to <span data-testid="sent-to">{email}</span>. Enter it to finish. Until
          then your account is not ready to use.
        </p>
        <VerificationCode
          idPrefix="sign-up"
          email={email}
          attach={false}
          onVerified={() => undefined}
        >
          <p>
            <button
              type="button"
              onClick={() => {
                setSent(false);
              }}
            >
              Use a different email
            </button>
          </p>
        </VerificationCode>
        <p>
          Already have an account? <Link href={ROUTES.signIn}>Sign in</Link> or{' '}
          <Link href={ROUTES.forgotPassword}>reset your password</Link>.
        </p>
      </section>
    );
  }
  return (
    <>
      <h1>Create an account</h1>
      <FailureNotice failure={step.failure} onRetry={step.clear} />
      <form onSubmit={submit}>
        <label htmlFor="sign-up-email">Email</label>
        <input
          id="sign-up-email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          required
        />
        <label htmlFor="sign-up-password">Password</label>
        <input
          id="sign-up-password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          aria-invalid={step.failure?.reason === 'weak_password' ? true : undefined}
          aria-describedby={
            step.failure?.reason === 'weak_password' ? 'sign-up-password-error' : undefined
          }
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          required
        />
        <PasswordProblem id="sign-up-password-error" failure={step.failure} />
        <button type="submit" disabled={step.busy}>
          Create account
        </button>
      </form>
      <p>
        Already have an account? <Link href={ROUTES.signIn}>Sign in</Link>
      </p>
    </>
  );
}
