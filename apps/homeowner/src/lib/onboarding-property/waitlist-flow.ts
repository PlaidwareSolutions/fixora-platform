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
