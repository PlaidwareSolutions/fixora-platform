import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-GROW-004';

/**
 * The stable errors of the Growth consumers and jobs (FIX-GROW-004 plan D-6, D-7). No route raises
 * them, so they are not in the API contract; the consumer runner records the code of a delivery that
 * keeps failing in `platform.job_failures`.
 */

/** An erasure intent named by id does not exist (a programming error the pass reports by code). */
export const GROWTH_ERASURE_INTENT_NOT_FOUND = defineError({
  code: 'GROWTH_ERASURE_INTENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The erasure intent does not exist.',
  owner: OWNER,
});

/**
 * A Trust & Risk decision arrived for an account intent or a generation this domain has not seen
 * yet (the events of one protocol are delivered independently). Retryable: the delivery is retried
 * until the account's erasure request has arrived; nothing was written.
 */
export const GROWTH_ERASURE_OUT_OF_ORDER = defineError({
  code: 'GROWTH_ERASURE_OUT_OF_ORDER',
  category: 'CONFLICT',
  status: 409,
  retryable: true,
  message: 'The erasure decision arrived before the erasure request it answers.',
  owner: OWNER,
});

export const GROWTH_EVENT_ERRORS = Object.freeze([
  GROWTH_ERASURE_INTENT_NOT_FOUND,
  GROWTH_ERASURE_OUT_OF_ORDER,
]);
