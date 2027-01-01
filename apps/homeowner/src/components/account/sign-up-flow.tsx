'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, useEffect, useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import {
  EMAIL_WORDS,
  FieldProblem,
  PASSWORD_WORDS,
  problemProps,
  useFormCheck,
} from '../form-check';
import { Front } from '../front';
import { PasswordField } from '../password-field';
import { StepsBar } from '../steps-bar';
import { FailureNotice, PasswordProblem, useStep } from './auth-parts';
import { VerificationCode } from './verification-code';

/**
 * `/sign-up` (FIX-HO-021 AC-01), email first: the address, then the code we emailed, then the
 * password. No account holds a password before its address is proven, so the password is chosen
 * only after the code was accepted, inside the provider's fresh email-factor window. The screens are
 * the same whether or not the address already had an account. No password rule of Fixora's
 * (OD-HO-021-03): the field carries no length or pattern, and the provider's own reason is shown.
 */
type Stage = 'email' | 'code' | 'password';

function Step({ now }: { readonly now: 1 | 2 | 3 }) {
  return (
    <>
      <p className="step-words">Step {now} of 3</p>
      <StepsBar now={now} of={3} />
    </>
  );
}

export function SignUpFlow() {
  const { session, reporter, destinations } = useServices();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [stage, setStage] = useState<Stage>('email');
  const ask = useStep();
  const fields = useFormCheck({
    'sign-up-email': EMAIL_WORDS,
    'sign-up-password': PASSWORD_WORDS,
  });
  const status = useSessionStatus();

  // A signed-in person has no sign-up to do. Without this, the address typed here would be confirmed
  // against their live session and the password would be set on THEIR account. Only the first stage
  // sends them away: the code and password stages are signed in by design.
  useEffect(() => {
    if (stage === 'email' && status === 'signed_in')
      router.replace(destinations.take() ?? ROUTES.home);
  }, [stage, status, router, destinations]);
  const choose = useStep();

  const submitEmail = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    reporter.report({ kind: 'funnel', name: 'sign_up_started', route: ROUTES.signUp });
    void ask
      .run(() => session.signIn({ method: 'password', step: 'sign_up', email }))
      .then((outcome) => {
        if (outcome.kind === 'code_sent') {
          setStage('code');
          reporter.report({ kind: 'funnel', name: 'verification_sent', route: ROUTES.signUp });
        }
      });
  };
  const submitPassword = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) {
      choose.clearRefusedPassword(); // one message for the field: what is missing now
      return;
    }
    void choose
      .run(() => session.signIn({ method: 'password', step: 'set_password', password }))
      .then((outcome) => {
        setPassword(''); // not needed again, and not kept
        if (outcome.kind === 'signed_in') router.replace(destinations.take() ?? ROUTES.home);
      });
  };

  if (stage === 'code') {
    return (
      <Front words="Welcome to Fixora.">
        <section aria-labelledby="sign-up-heading" data-state="check_email">
          <Step now={2} />
          <h1 id="sign-up-heading">Check your email</h1>
          <p>
            We sent a code to <span data-testid="sent-to">{email}</span>. Enter it to continue; you
            will choose your password next.
          </p>
          <VerificationCode
            idPrefix="sign-up"
            email={email}
            attach={false}
            onVerified={() => {
              setStage('password');
            }}
          >
            <p>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setStage('email');
                }}
              >
                Use a different email
              </button>
            </p>
          </VerificationCode>
          <p className="front-foot">
            Already have an account? <Link href={ROUTES.signIn}>Sign in</Link> or{' '}
            <Link href={ROUTES.forgotPassword}>reset your password</Link>.
          </p>
        </section>
      </Front>
    );
  }
  if (stage === 'password') {
    return (
      <Front words="Welcome to Fixora.">
        <section aria-labelledby="choose-heading" data-state="choose_password">
          <Step now={3} />
          <h1 id="choose-heading">Choose a password</h1>
          <p>Your email address is confirmed. Choose a password for your account.</p>
          <FailureNotice
            failure={choose.failure}
            onRetry={choose.clear}
            extra={
              choose.failure?.reason === 'expired' ? (
                <p>
                  <button
                    className="secondary"
                    type="button"
                    onClick={() => {
                      setStage('email');
                      choose.clear();
                    }}
                  >
                    Start again
                  </button>
                </p>
              ) : null
            }
          />
          <form {...fields.form} onSubmit={submitPassword}>
            <label htmlFor="sign-up-password">Password</label>
            <PasswordField
              id="sign-up-password"
              name="password"
              autoComplete="new-password"
              value={password}
              aria-invalid={choose.failure?.reason === 'weak_password' ? true : undefined}
              {...problemProps(
                fields.problems,
                'sign-up-password',
                choose.failure?.reason === 'weak_password' ? 'sign-up-password-error' : undefined,
              )}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              required
            />
            <FieldProblem id="sign-up-password" problems={fields.problems} />
            <PasswordProblem id="sign-up-password-error" failure={choose.failure} />
            <button type="submit" disabled={choose.busy}>
              Create account
            </button>
          </form>
        </section>
      </Front>
    );
  }
  return (
    <Front words="Welcome to Fixora.">
      <Step now={1} />
      <h1>Create an account</h1>
      <FailureNotice failure={ask.failure} onRetry={ask.clear} />
      <form {...fields.form} onSubmit={submitEmail}>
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
          {...problemProps(fields.problems, 'sign-up-email')}
          required
        />
        <FieldProblem id="sign-up-email" problems={fields.problems} />
        <button type="submit" disabled={ask.busy}>
          Email me a code
        </button>
      </form>
      <p className="front-foot">
        Already have an account?{' '}
        <Link className="in-text" href={ROUTES.signIn}>
          Sign in
        </Link>
      </p>
    </Front>
  );
}
