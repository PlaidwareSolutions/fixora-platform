import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-SEC-002';

/**
 * The caller has used up its allowance for this window (FIX-SEC-002, decision D14). The time to wait
 * travels in the `Retry-After` header, never in `details`. The `POLICY` category is provisional: the
 * API & Contract Specification has no rate-limit category, and whether to add one is raised with the
 * owner (OD-08); the category does not reach the wire, so a change stays internal.
 */
export const RATE_LIMITED = defineError({
  code: 'RATE_LIMITED',
  category: 'POLICY',
  status: 429,
  retryable: true,
  message: 'Too many requests. Retry after the time the Retry-After header gives.',
  owner: OWNER,
  description:
    'A rate-limited route refused the request before reading its body or running its handler; the Retry-After header carries the whole seconds until the window ends. Category POLICY is provisional (OD-08).',
});

/**
 * The rate limiter could not count the request (FIX-SEC-002, decision D13): the store failed or did
 * not answer in time. The request is refused, never let through: a limit that cannot be checked is
 * not met. The store's failure stays on `cause` and is never serialised.
 */
export const RATE_LIMIT_UNAVAILABLE = defineError({
  code: 'RATE_LIMIT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The request could not be checked against its rate limit. Retry later.',
  owner: OWNER,
  description:
    'The rate-limit store failed or timed out; the request was refused before its handler ran (fail closed, no fail-open switch).',
});

/** Every error definition of the security package. */
export const SECURITY_ERRORS = Object.freeze([RATE_LIMITED, RATE_LIMIT_UNAVAILABLE] as const);
