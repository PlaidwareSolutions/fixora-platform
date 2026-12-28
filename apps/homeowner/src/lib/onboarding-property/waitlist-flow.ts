import type { ApiFailure } from '@fixora/api-client';

import type { Failure } from './out-state';
import { type PressOutcome, confirmPress } from './press';

/**
 * The pure rules of the waitlist actions (FIX-HO-002 D6, D7). No I/O: the screens pass the calls in.
 */

export type JoinStep = 'blocked' | 'grant' | 'join';

/** Join is two separate calls in order; without consent nothing is sent (AC-03). */
export function nextJoinStep(state: {
  readonly consentChecked: boolean;
  readonly consentGranted: boolean;
}): JoinStep {
  if (!state.consentChecked && !state.consentGranted) return 'blocked';
  return state.consentGranted ? 'join' : 'grant';
}

export type JoinRecovery = 'recheck_zone' | 'ask_consent' | 'retry' | 'fail';

/** What a failed join does, by the stable code (never the message). */
export function joinRecovery(code: string | undefined): JoinRecovery {
  switch (code) {
    case 'HOME_WAITLIST_AREA_SERVED':
      return 'recheck_zone';
    case 'HOME_WAITLIST_CONSENT_REQUIRED':
      return 'ask_consent';
    case 'HOME_WAITLIST_CONSENT_UNAVAILABLE':
      return 'retry';
    default:
      return 'fail';
  }
}

export type JoinResult =
  /** The server's list, read after the press, holds an entry for this ZIP code. */
  | { readonly kind: 'joined' }
  /**
   * An answer said so and the server's state does not (or could not be read); for the consent also
   * when no answer came and the state says that it is not held.
   */
  | { readonly kind: 'unconfirmed'; readonly step: 'grant' | 'join' }
  | {
      readonly kind: 'failed';
      readonly step: 'grant' | 'join';
      readonly recovery: JoinRecovery;
      readonly failure: Failure;
    };

const failed = (
  step: 'grant' | 'join',
  outcome: Extract<PressOutcome<unknown>, { readonly ok: false }>,
): JoinResult => {
  const failure: ApiFailure = outcome.failure;
  return {
    kind: 'failed',
    step,
    recovery:
      step === 'grant' ? 'fail' : joinRecovery(failure.kind === 'api' ? failure.code : undefined),
    failure: { state: outcome.state, failure, retryAfterMs: outcome.retryAfterMs },
  };
};

/**
 * One press of "Join": the consent (unless it is on record), then the entry. The consent may be
 * withdrawn and the entry left on another device between two tries, so neither is taken from a
 * repeated answer: the server's state decides. A consent that was withdrawn meanwhile is asked for
 * again, never given again by itself.
 */
export async function joinPress(steps: {
  /** `undefined` when the consent is already on record. */
  readonly grant: (() => Promise<PressOutcome<unknown>>) | undefined;
  readonly consentHeld: () => Promise<boolean | undefined>;
  /** The consent is on record: said before the entry is asked for. */
  readonly granted: () => void;
  readonly join: () => Promise<PressOutcome<unknown>>;
  readonly entryHeld: () => Promise<boolean | undefined>;
  /** Whether the screen is still this person's: nothing more is sent once it is not. */
  readonly alive: () => boolean;
}): Promise<JoinResult | undefined> {
  if (steps.grant !== undefined) {
    const outcome = await steps.grant();
    if (!steps.alive()) return undefined;
    // a first answer needs no read: the join itself is refused without the consent
    if (!outcome.ok || outcome.replayed) {
      const { settled, held } = await confirmPress(outcome, steps.consentHeld);
      if (!steps.alive()) return undefined;
      if (settled !== 'done')
        // read and not held: the box is cleared, whether a repeated answer or none at all led here
        return outcome.ok || held === false
          ? { kind: 'unconfirmed', step: 'grant' }
          : failed('grant', outcome);
    }
    steps.granted();
  }
  const outcome = await steps.join();
  if (!steps.alive()) return undefined;
  const { settled } = await confirmPress(outcome, steps.entryHeld);
  if (!steps.alive()) return undefined;
  if (settled === 'done') return { kind: 'joined' };
  return outcome.ok ? { kind: 'unconfirmed', step: 'join' } : failed('join', outcome);
}

export interface WithdrawProgress {
  readonly done: boolean;
  /** The step that failed; the sequence stopped there and a retry resumes at it. */
  readonly failed?: { readonly step: 'leave' | 'withdraw'; readonly entryId?: string };
}

/**
 * Withdraw runs `leave` for each entry, then `withdraw`, and stops on the first failure (D7): no row
 * of personal data stays without consent.
 */
export async function withdrawSequence(
  entryIds: readonly string[],
  steps: {
    readonly leave: (entryId: string) => Promise<boolean>;
    readonly withdraw: () => Promise<boolean>;
  },
): Promise<WithdrawProgress> {
  for (const entryId of entryIds) {
    if (!(await steps.leave(entryId))) return { done: false, failed: { step: 'leave', entryId } };
  }
  if (!(await steps.withdraw())) return { done: false, failed: { step: 'withdraw' } };
  return { done: true };
}
