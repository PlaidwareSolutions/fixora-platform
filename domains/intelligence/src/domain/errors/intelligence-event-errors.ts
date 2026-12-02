import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-INT-004';

/**
 * The stable errors of the Intelligence consumers and jobs (FIX-INT-004 plan D-11, D-13). No route raises
 * them, so they are not in the API contract; the consumer runner records the code of a delivery that
 * keeps failing in `platform.job_failures`.
 */

/** An erasure intent named by id does not exist (a programming error the pass reports by code). */
export const INTELLIGENCE_ERASURE_INTENT_NOT_FOUND = defineError({
  code: 'INTELLIGENCE_ERASURE_INTENT_NOT_FOUND',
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
export const INTELLIGENCE_ERASURE_OUT_OF_ORDER = defineError({
  code: 'INTELLIGENCE_ERASURE_OUT_OF_ORDER',
  category: 'CONFLICT',
  status: 409,
  retryable: true,
  message: 'The erasure decision arrived before the erasure request it answers.',
  owner: OWNER,
});

export const INTELLIGENCE_EVENT_ERRORS = Object.freeze([
  INTELLIGENCE_ERASURE_INTENT_NOT_FOUND,
  INTELLIGENCE_ERASURE_OUT_OF_ORDER,
]);
