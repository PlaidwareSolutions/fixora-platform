'use client';

import type { SignInFailureReason, SignInOutcome, SignInRequest } from '@fixora/auth-client';
import { type SyntheticEvent, useEffect, useRef, useState } from 'react';

import { useServices } from './services.js';
import { setOut, stayHere } from './arrival.js';
import { oncePerPress } from './read-buttons.js';
import { takeFocus } from './use-confirm-focus.js';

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

/** The provider answers a used code as a wrong one, so this says both; the way on is the button below. */
const CODE_REFUSED =
  'That did not work. A code works only once. Check it, or ask for a new one with the button below.';

export function SignInForm() {
  const { provider, session, reporter, profile } = useServices();
  const { idPrefix } = profile;
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const codeField = useRef<HTMLInputElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const [notSent, setNotSent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SignInFailureReason | undefined>(undefined);
  /** The code itself was refused: only then is a new one offered. */
  const [refused, setRefused] = useState(false);
  const [sentAgain, setSentAgain] = useState(false);

  /** The button that sent the form: it is off while that runs, and loses the focus. */
  const pressed = useRef<HTMLElement | null>(null);
  /** A new object when a step ended here, or another one of this form came. */
  const [here, setHere] = useState<object | undefined>(undefined);
  // the next field when there is one, else the button; nobody who has moved on is called back
  useEffect(() => {
    if (here === undefined) return;
    const next = pressed.current?.isConnected === true ? pressed.current : undefined;
    takeFocus(next ?? codeField.current ?? emailField.current);
  }, [here]);

  // a button that was off while it was sending has lost the focus, and can take it again only now
  useEffect(() => {
    if (notSent > 0) takeFocus(again.current);
  }, [notSent]);

  async function run(request: SignInRequest): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    setSentAgain(false);
    const outcome = await session.signIn(request);
    setBusy(false);
    if (outcome.kind === 'failed') {
      setFailure(outcome.reason);
      if (request.method === 'email_code' && request.step === 'confirm') {
        setRefused(outcome.reason === 'invalid' || outcome.reason === 'expired');
      }
      reporter.report({
        kind: 'error',
        name: 'sign_in_failed',
        route: '/',
        state: outcome.reason,
      });
    }
    return outcome;
  }

  const submit = (event: SyntheticEvent<HTMLFormElement>, request: SignInRequest): void => {
    event.preventDefault();
    const { submitter } = event.nativeEvent as SubmitEvent;
    pressed.current = submitter;
    // the page or the second step that follows takes the focus; it may be there before the answer is
    setOut();
    void run(request).then((outcome) => {
      if (outcome.kind === 'code_sent') setCodeSent(true);
      if (outcome.kind === 'code_sent' || outcome.kind === 'failed') {
        stayHere();
        setHere({});
      }
    });
  };

  async function sendAgain(): Promise<void> {
    const outcome = await run({ method: 'email_code', step: 'send', email });
    if (outcome.kind !== 'code_sent') {
      setNotSent((n) => n + 1);
      return;
    }
    setCode('');
    setRefused(false);
    setSentAgain(true);
    codeField.current?.focus();
  }

  const offers = new Set(provider.methods);
  if (offers.size === 0) return null;
  return (
    <>
      {failure === undefined ? null : (
        <p role="alert" className="error">
          {codeSent && failure === 'invalid' ? CODE_REFUSED : FAILURE_COPY[failure]}
        </p>
      )}
      {offers.has('fixture') ? (
        <form
          onKeyDown={oncePerPress}
          onSubmit={(event) => {
            submit(event, { method: 'fixture', token });
          }}
        >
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
          // a key each: the two steps are two forms, and nothing of the first is kept for the second
          <form
            key="code"
            onKeyDown={oncePerPress}
            onSubmit={(event) => {
              submit(event, { method: 'email_code', step: 'confirm', code });
            }}
          >
            <label htmlFor={`${idPrefix}-code`}>The code we emailed you</label>
            <input
              ref={codeField}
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
            <p role="status">{sentAgain ? `We emailed a new code to ${email}.` : ''}</p>
            {refused ? (
              <p>
                <button
                  ref={again}
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    void sendAgain();
                  }}
                >
                  Email me a new code
                </button>
              </p>
            ) : null}
            <p>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setCodeSent(false);
                  setCode('');
                  setFailure(undefined);
                  setRefused(false);
                  setSentAgain(false);
                  setHere({});
                }}
              >
                Use a different email
              </button>
            </p>
          </form>
        ) : (
          <form
            key="email"
            onKeyDown={oncePerPress}
            onSubmit={(event) => {
              submit(event, { method: 'email_code', step: 'send', email });
            }}
          >
            <label htmlFor={`${idPrefix}-email`}>Work email</label>
            <input
              ref={emailField}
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
