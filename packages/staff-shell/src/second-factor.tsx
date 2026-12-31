'use client';

import type {
  SecondFactorEnrolment,
  SecondFactorOutcome,
  SignInFailureReason,
} from '@fixora/auth-client';
import {
  type RefCallback,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import { isOnTheWay, setOut, useArriveAt } from './arrival.js';
import { oncePerPress } from './read-buttons.js';
import { useServices } from './services.js';

/**
 * The second-factor screens of the staff console (FIX-SEC-004 Part 3; FIX-OPSW-001 hand-off H-5c; reused by FIX-MGMT-001 D6;
 * shared since FIX-SEC-005 Part 2b, the route reported is the app's home path):
 * shown inside the gate when the server answered `AUTH_MULTI_FACTOR_REQUIRED`. A person with no
 * authenticator enrols (the provider's secret, QR image and recovery codes, then a first code); a
 * person with one enters its code. Only the server decides whether the factor is enough: on success
 * the gate asks the server again (`onVerified`), it never lets anyone through itself.
 *
 * The secret, the recovery codes and every code live in this component's state only: never in
 * storage, a URL, the reporter, a log or an error, and they are dropped when the step ends or the
 * component unmounts. States (Client Standard sections 8, 25, 26): loading (`checking`,
 * `starting`, `verifying`), empty (`not_available`: no second factor in this deployment), error and
 * retry (`unknown`, the inline failures), conflict (`already_enrolled`), access denied and session
 * expired (the gate's own screens), offline (inline, before any call).
 */

type Failure = SignInFailureReason | 'offline';

type Step =
  | { readonly kind: 'checking' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not_available' }
  /** `led`: the person was led on to it and hears it by that; otherwise it says itself. */
  | { readonly kind: 'not_supported'; readonly led: boolean }
  | { readonly kind: 'enrol_intro'; readonly failure?: Failure }
  | { readonly kind: 'starting' }
  | { readonly kind: 'enrol_code'; readonly enrolment: SecondFactorEnrolment }
  | { readonly kind: 'challenge'; readonly conflict?: boolean }
  | { readonly kind: 'verifying' }
  | { readonly kind: 'verified' };

const FAILURE_COPY: Readonly<Record<Failure, string>> = {
  invalid: 'That code was not accepted. Check your authenticator app and enter the current code.',
  expired: 'This step has expired. Start again.',
  rate_limited: 'Too many attempts. Wait a moment before you try again.',
  unavailable: 'The sign-in service could not answer. Try again in a moment.',
  cancelled: 'The step was cancelled. Try again.',
  not_supported: 'Setting up a second factor is not available yet. Contact your administrator.',
  weak_password: 'That code was not accepted.',
  offline: 'You are offline. Check your connection and try again.',
};

const online = (): boolean => typeof navigator === 'undefined' || navigator.onLine;

export function SecondFactor({ onVerified }: { readonly onVerified: () => void }) {
  const { session, reporter, profile } = useServices();
  const { homePath } = profile;
  const [step, setStep] = useState<Step>(() =>
    session.offersSecondFactor ? { kind: 'checking' } : { kind: 'not_available' },
  );
  const [codeFailure, setCodeFailure] = useState<Failure | undefined>(undefined);
  /** The field takes the focus again and says the refusal with it, so no alert says it too. */
  const [saidByField, setSaidByField] = useState(false);
  /** Bumped on every refused code, so the code field starts empty again (nothing typed is kept). */
  const [attempt, setAttempt] = useState(0);
  const live = useRef(true);
  const alive = (): boolean => live.current;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const report = useCallback(
    (kind: 'funnel' | 'error', name: string, state?: string) => {
      reporter.report({
        kind,
        name,
        route: homePath,
        ...(state === undefined ? {} : { state }),
      });
    },
    [reporter, homePath],
  );

  const stepOf = (status: Awaited<ReturnType<typeof session.secondFactorStatus>>): Step =>
    status === 'enrolled'
      ? { kind: 'challenge' }
      : status === 'not_enrolled'
        ? { kind: 'enrol_intro' }
        : { kind: 'unknown' };

  useEffect(() => {
    if (!session.offersSecondFactor) return;
    let current = true;
    void session.secondFactorStatus().then((status) => {
      if (current) setStep(stepOf(status));
    });
    return () => {
      current = false;
    };
    // stepOf is pure; the status is read once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const check = async (): Promise<void> => {
    setStep({ kind: 'checking' });
    const status = await session.secondFactorStatus();
    if (alive()) setStep(stepOf(status));
  };

  const start = async (): Promise<void> => {
    if (!online()) {
      setStep({ kind: 'enrol_intro', failure: 'offline' });
      return;
    }
    setStep({ kind: 'starting' });
    const outcome = await session.startSecondFactorEnrolment();
    if (!alive()) return;
    if (outcome.kind === 'started') {
      setCodeFailure(undefined);
      setStep({ kind: 'enrol_code', enrolment: outcome.enrolment });
      return;
    }
    report('error', 'second_factor_failed', outcome.reason);
    if (outcome.reason === 'not_supported') {
      // another tab or device may have enrolled meanwhile: that is a conflict, not a missing setting
      const status = await session.secondFactorStatus();
      if (!alive()) return;
      setStep(
        status === 'enrolled'
          ? { kind: 'challenge', conflict: true }
          : { kind: 'not_supported', led: isOnTheWay() },
      );
      return;
    }
    setStep({ kind: 'enrol_intro', failure: outcome.reason });
  };

  const verify = async (from: 'enrol' | 'challenge', code: string): Promise<void> => {
    if (!online()) {
      setSaidByField(true);
      setCodeFailure('offline');
      setAttempt((value) => value + 1);
      return;
    }
    const previous = step;
    setStep({ kind: 'verifying' });
    const outcome: SecondFactorOutcome =
      from === 'enrol'
        ? await session.confirmSecondFactorEnrolment(code)
        : await session.challengeSecondFactor(code);
    if (!alive()) return;
    if (outcome.kind === 'verified') {
      setCodeFailure(undefined);
      setStep({ kind: 'verified' });
      report('funnel', from === 'enrol' ? 'second_factor_enrolled' : 'second_factor_verified');
      onVerified();
      return;
    }
    report('error', 'second_factor_failed', outcome.reason);
    if (outcome.reason === 'expired' && from === 'enrol') {
      // the unconfirmed enrolment lapsed: its secret is dropped and the person starts again
      setStep({ kind: 'enrol_intro', failure: 'expired' });
      return;
    }
    setSaidByField(isOnTheWay());
    setCodeFailure(outcome.reason);
    setAttempt((value) => value + 1);
    setStep(previous);
  };

  const next = useRef<HTMLElement>(null);
  const place = useCallback((element: HTMLElement | null) => {
    next.current = element;
  }, []);
  const going = ['checking', 'starting', 'verifying', 'verified'].includes(step.kind);
  useArriveAt(next, going ? '' : `${step.kind}:${String(attempt)}`);

  return (
    <section
      className="second-factor"
      aria-labelledby="second-factor-heading"
      data-step={step.kind}
      onKeyDown={oncePerPress}
    >
      <StepView
        step={step}
        codeFailure={codeFailure}
        saidByField={saidByField}
        attempt={attempt}
        place={place}
        onRetry={() => {
          setOut();
          void check();
        }}
        onStart={() => {
          setOut();
          void start();
        }}
        onCancel={() => {
          setOut();
          setCodeFailure(undefined);
          setStep({ kind: 'enrol_intro' });
        }}
        onCode={(from, code) => {
          setOut();
          void verify(from, code);
        }}
      />
      <p className="help" data-testid="second-factor-support">
        Lost your authenticator app? Your administrator can reset it after checking who you are
        (support path). Who to contact: the Fixora administrator of your team. (Placeholder)
      </p>
    </section>
  );
}

function StepView({
  step,
  codeFailure,
  saidByField,
  attempt,
  place,
  onRetry,
  onStart,
  onCancel,
  onCode,
}: {
  readonly step: Step;
  readonly codeFailure: Failure | undefined;
  readonly saidByField: boolean;
  readonly attempt: number;
  /** What a person who comes from the step before goes on at: a heading, or the field of a code. */
  readonly place: RefCallback<HTMLElement>;
  readonly onRetry: () => void;
  readonly onStart: () => void;
  readonly onCancel: () => void;
  readonly onCode: (from: 'enrol' | 'challenge', code: string) => void;
}) {
  switch (step.kind) {
    case 'checking':
    case 'starting':
    case 'verifying':
    case 'verified':
      return (
        <div role="status" aria-live="polite">
          <h2 id="second-factor-heading">Second sign-in step</h2>
          <p>
            {step.kind === 'checking'
              ? 'Checking your second factor.'
              : step.kind === 'starting'
                ? 'Preparing your authenticator setup.'
                : step.kind === 'verifying'
                  ? 'Checking the code.'
                  : 'Code accepted. Checking your access.'}
          </p>
        </div>
      );
    case 'unknown':
      return (
        <div role="alert">
          <h2 id="second-factor-heading">Your second factor could not be checked</h2>
          <p>The sign-in service did not answer. Try again in a moment.</p>
          <button type="button" ref={place} onClick={onRetry}>
            Try again
          </button>
        </div>
      );
    case 'not_available':
      return (
        <div>
          <h2 id="second-factor-heading" ref={place}>
            Setting up a second factor is not available here
          </h2>
          <p>
            This deployment of the application cannot set up a second factor. Contact your
            administrator.
          </p>
        </div>
      );
    case 'not_supported':
      return (
        <div
          role={step.led ? 'group' : 'alert'}
          aria-labelledby="second-factor-heading second-factor-not-supported"
          data-testid="second-factor-not-supported"
          ref={place}
        >
          <h2 id="second-factor-heading">Setting up a second factor is not available yet</h2>
          <p id="second-factor-not-supported">
            The sign-in service does not offer authenticator apps for this environment yet. Nothing
            was set up. Contact your administrator.
          </p>
        </div>
      );
    case 'enrol_intro':
      return (
        <div>
          <h2 id="second-factor-heading" ref={place}>
            Set up an authenticator app
          </h2>
          <p>
            Staff accounts need a second sign-in step: a six-digit code from an authenticator app on
            your phone or computer. Setting it up takes a minute.
          </p>
          {step.failure === undefined ? null : (
            <p role="alert" className="error" data-testid="second-factor-error">
              {FAILURE_COPY[step.failure]}
            </p>
          )}
          <button type="button" onClick={onStart}>
            Set up an authenticator app
          </button>
        </div>
      );
    case 'enrol_code':
      return (
        <div>
          <h2 id="second-factor-heading" ref={codeFailure === undefined ? place : undefined}>
            Add Fixora to your authenticator app
          </h2>
          <ol>
            <li>
              In your authenticator app, add an account by scanning this code or by typing the key.
            </li>
            <li>Keep the recovery codes below somewhere safe.</li>
            <li>Enter the six-digit code the app now shows.</li>
          </ol>
          {step.enrolment.qrImage === undefined ? null : (
            // a data URL the provider returned; img-src allows data: (security-headers.ts)
            // eslint-disable-next-line @next/next/no-img-element -- an inline data image, never fetched
            <img
              className="qr"
              src={step.enrolment.qrImage}
              alt="QR code to scan with your authenticator app"
              width={180}
              height={180}
            />
          )}
          <p>
            Key to type instead:{' '}
            <code data-testid="second-factor-secret">{step.enrolment.secret}</code>
          </p>
          {step.enrolment.recoveryCodes.length === 0 ? null : (
            <section className="recovery" aria-labelledby="recovery-heading">
              <h3 id="recovery-heading">Recovery codes</h3>
              <p>
                Each code works once if you lose your authenticator app. They are shown only now.
              </p>
              <ul data-testid="second-factor-recovery">
                {step.enrolment.recoveryCodes.map((code) => (
                  <li key={code}>
                    <code>{code}</code>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <CodeForm
            key={attempt}
            label="Six-digit code from your authenticator app"
            submit="Confirm and continue"
            failure={codeFailure}
            saidByField={saidByField}
            field={codeFailure === undefined ? undefined : place}
            onCode={(code) => {
              onCode('enrol', code);
            }}
          />
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel setup
          </button>
        </div>
      );
    case 'challenge':
      return (
        <div>
          <h2 id="second-factor-heading">Enter the code from your authenticator app</h2>
          {step.conflict === true ? (
            <p role="status" data-testid="second-factor-conflict">
              An authenticator app is already set up for your account, perhaps in another window.
              Enter its code.
            </p>
          ) : null}
          <CodeForm
            key={attempt}
            label="Six-digit code from your authenticator app"
            submit="Continue"
            failure={codeFailure}
            saidByField={saidByField}
            field={place}
            onCode={(code) => {
              onCode('challenge', code);
            }}
          />
        </div>
      );
  }
}

function CodeForm({
  label,
  submit,
  failure,
  saidByField,
  field,
  onCode,
}: {
  readonly label: string;
  readonly submit: string;
  readonly failure: Failure | undefined;
  readonly saidByField: boolean;
  readonly field: RefCallback<HTMLElement> | undefined;
  readonly onCode: (code: string) => void;
}) {
  const id = useId();
  // remounted (keyed) after every refusal, so a refused code is never kept
  const [code, setCode] = useState('');
  const errorId = `${id}-error`;
  const send = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onCode(code.trim());
  };
  return (
    <form onSubmit={send} noValidate>
      <label htmlFor={`${id}-code`}>{label}</label>
      <input
        ref={field}
        id={`${id}-code`}
        name="one-time-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={code}
        aria-invalid={failure === undefined ? undefined : true}
        aria-describedby={failure === undefined ? undefined : errorId}
        onChange={(event) => {
          setCode(event.target.value);
        }}
      />
      {failure === undefined ? null : (
        <p
          id={errorId}
          role={saidByField ? undefined : 'alert'}
          className="error"
          data-testid="second-factor-error"
        >
          {FAILURE_COPY[failure]}
        </p>
      )}
      <button type="submit">{submit}</button>
    </form>
  );
}
