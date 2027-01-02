'use client';

import type { SignInFailureReason, SignInOutcome } from '@fixora/auth-client';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

import { StateView, type ViewState } from '../state-view';
import { type SignInEntry, stateOfSignInFailure } from '../../lib/sign-in-reasons';
import { ROUTES } from '../../lib/routes';

/**
 * Shared parts of the account screens (FIX-HO-021): a failure as the person sees it, and the one
 * place a failed step becomes a state. No password, address, code or token is ever put in a state.
 */
export interface StepFailure {
  readonly state: ViewState;
  readonly reason: SignInFailureReason;
  /** The provider's own words for a weak password (OD-HO-021-03: Fixora sets no rule). */
  readonly detail?: string;
}

export function failureOf(outcome: SignInOutcome, entry?: SignInEntry): StepFailure | undefined {
  if (outcome.kind !== 'failed') return undefined;
  return {
    state: stateOfSignInFailure(outcome.reason, entry),
    reason: outcome.reason,
    ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
  };
}

/** A weak-password refusal sits beside the field; every other failure is the shared state view. */
export function FailureNotice({
  failure,
  onRetry,
  extra,
}: {
  readonly failure: StepFailure | undefined;
  readonly onRetry?: () => void;
  readonly extra?: ReactNode;
}) {
  if (failure === undefined || failure.reason === 'weak_password') return null;
  return (
    <>
      <StateView state={failure.state} {...(onRetry === undefined ? {} : { onRetry })} />
      {failure.reason === 'unavailable' ? (
        <p>
          <Link href={ROUTES.support}>Contact support</Link>
        </p>
      ) : null}
      {extra}
    </>
  );
}

export function PasswordProblem({
  id,
  failure,
}: {
  readonly id: string;
  readonly failure: StepFailure | undefined;
}) {
  if (failure?.reason !== 'weak_password') return null;
  return (
    <p id={id} role="alert">
      {failure.detail ?? 'That password was not accepted. Choose a different one.'}
    </p>
  );
}

/** One in-flight step with its failure; `run` never throws. `entry`: what the step asks for. */
export function useStep(entry?: SignInEntry) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<StepFailure | undefined>(undefined);
  async function run(step: () => Promise<SignInOutcome>): Promise<SignInOutcome> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await step();
    setBusy(false);
    setFailure(failureOf(outcome, entry));
    return outcome;
  }
  return {
    busy,
    failure,
    run,
    clear: () => {
      setFailure(undefined);
    },
    /** The words of a refused password go, so that the field has one message; any other failure stays. */
    clearRefusedPassword: () => {
      setFailure((now) => (now?.reason === 'weak_password' ? undefined : now));
    },
  };
}
