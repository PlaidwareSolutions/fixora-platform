'use client';

import { type SyntheticEvent, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { CODE_WORDS, FieldProblem, problemProps, useFormCheck } from '../form-check';
import { FailureNotice, useStep } from './auth-parts';

/**
 * The code step of verification (FIX-HO-021 D1): the person types the code the provider emailed.
 * Used after sign-up (the code also signs them in) and on the pending screen (`attach`: the code
 * verifies the address of the session they already have). The same words are shown whether the
 * address was new or known, so the screen never says which.
 */
export function VerificationCode({
  idPrefix,
  email,
  attach,
  onVerified,
  children,
}: {
  readonly idPrefix: string;
  readonly email: string;
  /** Resend to the address of the live session instead of by email sign-in. */
  readonly attach: boolean;
  readonly onVerified: () => void;
  readonly children?: React.ReactNode;
}) {
  const { session, provider, reporter } = useServices();
  // with a live session (`attach`) the provider is called directly: running it through the session
  // controller would show `signing_in` and unmount the protected screen this form sits on
  const signIn = (request: Parameters<typeof session.signIn>[0]) =>
    attach ? provider.signIn(request) : session.signIn(request);
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const confirm = useStep('code');
  const resend = useStep();
  const fieldId = `${idPrefix}-code`;
  const fields = useFormCheck({ [fieldId]: CODE_WORDS });

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    void confirm
      .run(() => signIn({ method: 'email_code', step: 'confirm', code }))
      .then((outcome) => {
        if (outcome.kind === 'signed_in') {
          reporter.report({ kind: 'funnel', name: 'sign_in_completed', route: ROUTES.signIn });
          onVerified();
        }
      });
  };
  const again = () => {
    setCode('');
    fields.clear();
    setResent(false);
    void resend
      .run(() =>
        signIn({
          method: 'email_code',
          step: 'send',
          email,
          ...(attach ? { attach: true } : {}),
        }),
      )
      .then((outcome) => {
        if (outcome.kind === 'code_sent') {
          setResent(true);
          reporter.report({ kind: 'funnel', name: 'verification_sent', route: ROUTES.signUp });
        }
      });
  };
  const busy = confirm.busy || resend.busy;
  return (
    <form {...fields.form} onSubmit={submit} aria-labelledby={`${idPrefix}-heading`}>
      <FailureNotice failure={confirm.failure ?? resend.failure} />
      <label htmlFor={fieldId}>The code we emailed you</label>
      <input
        id={fieldId}
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
        }}
        {...problemProps(fields.problems, fieldId)}
        required
      />
      <FieldProblem id={fieldId} problems={fields.problems} />
      <button type="submit" disabled={busy}>
        Continue
      </button>
      {resent ? <p role="status">We sent a new code.</p> : null}
      <p>
        <button type="button" className="secondary" disabled={busy} onClick={again}>
          Send a new code
        </button>
      </p>
      {children}
    </form>
  );
}
