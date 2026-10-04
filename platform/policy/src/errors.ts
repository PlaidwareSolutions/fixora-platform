import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-PLAT-006';

/**
 * The four stable policy errors (FIX-PLAT-006 D-7). A denial, a review routing and an unresolved
 * policy are "policy denied" (API & Contract Specification section 7: 403) and final; a source
 * that cannot give a usable version is an in-process dependency failure, following
 * `DATABASE_UNAVAILABLE` and `AUTH_AUTHORIZER_UNAVAILABLE`. None carries `details`: the context,
 * the version values and the decision reference never reach a client through them.
 */

/** The active policy denies the action (the Day-4 Target Architecture section 15.4 example name). */
export const POLICY_BLOCKED = defineError({
  code: 'POLICY_BLOCKED',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'This action is not permitted by policy.',
  owner: OWNER,
});

/** The active policy routes the action to human review (Trust & Risk specification section 17). */
export const POLICY_REVIEW_REQUIRED = defineError({
  code: 'POLICY_REVIEW_REQUIRED',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'This action requires review before it can proceed.',
  owner: OWNER,
});

/**
 * No active version exists, or a parameter is a governed placeholder awaiting a founder, legal or
 * commercial decision. Fails closed; never a default value (Constitution section 13.6).
 */
export const POLICY_UNRESOLVED = defineError({
  code: 'POLICY_UNRESOLVED',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'This action cannot proceed until the applicable policy is decided.',
  owner: OWNER,
});

/** The source threw something that is not an application error, or returned an invalid version. */
export const POLICY_SOURCE_UNAVAILABLE = defineError({
  code: 'POLICY_SOURCE_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'Policy could not be evaluated.',
  owner: OWNER,
});

/** Every error definition FIX-PLAT-006 owns, for a bootstrap's catalog composition. */
export const POLICY_ERRORS = Object.freeze([
  POLICY_BLOCKED,
  POLICY_REVIEW_REQUIRED,
  POLICY_UNRESOLVED,
  POLICY_SOURCE_UNAVAILABLE,
] as const);
