import type { CommandOutcome, Intent } from '@fixora/api-client';

/**
 * One `Idempotency-Key` per submission (FIX-HO-002 D6, D12): a step that failed keeps its intent so
 * a retry with an unchanged payload reuses the key; a changed payload gets a new key (so an edited
 * value never meets a 409 `IDEMPOTENCY_KEY_REUSED`); a success drops it. Several steps of one
 * action (grant then join, leave then withdraw) are separate steps with separate keys. A run that
 * ended `aborted` (G-CMD-RETRY-PERSON-1: the person may have changed, nothing more was sent) drops
 * its intent too, so no later run, for whoever is signed in then, sends that key and body again.
 */
export interface IntentBook {
  /** The intent to reuse for this step and payload, if an earlier attempt of it failed. */
  intentFor(step: string, payload: string): Intent | undefined;
  record(
    step: string,
    payload: string,
    outcome: Pick<CommandOutcome<unknown>, 'ok' | 'intent'> & { readonly state?: string },
  ): void;
  /**
   * Drops the kept intent of one step. A kept key answers with what an EARLIER try did: once the
   * state may have moved since (given, withdrawn, given again), a new press needs a new key.
   */
  forget(step: string): void;
  clear(): void;
}

export function createIntentBook(): IntentBook {
  const failed = new Map<string, { readonly payload: string; readonly intent: Intent }>();
  return {
    intentFor(step, payload) {
      const known = failed.get(step);
      return known?.payload === payload ? known.intent : undefined;
    },
    record(step, payload, outcome) {
      if (outcome.ok || outcome.state === 'aborted') failed.delete(step);
      else failed.set(step, { payload, intent: outcome.intent });
    },
    forget(step) {
      failed.delete(step);
    },
    clear() {
      failed.clear();
    },
  };
}
