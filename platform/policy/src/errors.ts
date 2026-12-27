import { AppError, defineError, isAppError } from '@fixora/platform-errors';

const OWNER = 'FIX-PLAT-006';

/**
 * The four stable policy errors (FIX-PLAT-006 D-7). A denial, a review routing and an unresolved
 * policy are "policy denied" (API & Contract Specification section 7: 403) and final; a source
 * that cannot give a usable version is an in-process dependency failure, following
 * `DATABASE_UNAVAILABLE` and `AUTH_AUTHORIZER_UNAVAILABLE`. None carries `details` except one closed
 * basis on "no active version" (FIX-DIAG-007 review M1): the context, the version values and the
 * decision reference never reach a client through them.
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

/**
 * The closed basis that tells "no version of the policy is active" from the other causes of
 * `POLICY_UNRESOLVED` (a governed placeholder among the values; a resolution fault: an ambiguity or a
 * moved ancestor). Only the first is the absence of a policy; the others are faults and must not be
 * read as permission by a caller (FIX-DIAG-007 review M1). A placeholder version is a fault, the safe
 * reading.
 */
export const POLICY_BASIS_NO_ACTIVE_VERSION = 'NO_ACTIVE_VERSION';

/** `POLICY_UNRESOLVED` for a policy with no active version, carrying the closed basis. */
export function noActiveVersionError(cause?: unknown): AppError {
  return new AppError(POLICY_UNRESOLVED, {
    details: { basis: POLICY_BASIS_NO_ACTIVE_VERSION },
    ...(cause === undefined ? {} : { cause }),
  });
}

/** True only for `POLICY_UNRESOLVED` that says no version is active. */
export function isNoActiveVersion(error: unknown): boolean {
  return (
    isAppError(error) &&
    error.code === POLICY_UNRESOLVED.code &&
    error.details?.basis === POLICY_BASIS_NO_ACTIVE_VERSION
  );
}

/** The version label of each error `undecidedVersionError` made; held here, so no response can carry it. */
const undecidedVersions = new WeakMap<object, string>();

/** `POLICY_UNRESOLVED` for the applicable version `version`, a value of which awaits a decision. */
export function undecidedVersionError(version: string, cause?: unknown): AppError {
  const error = new AppError(POLICY_UNRESOLVED, cause === undefined ? {} : { cause });
  undecidedVersions.set(error, version);
  return error;
}

/**
 * The label of the version that awaits a decision, when that is the cause of a `POLICY_UNRESOLVED`;
 * `undefined` for every other cause (no active version, a resolution fault). It stays a fault unless a
 * caller has a decision that says otherwise, as the minimum job price has (G-SVC-006-1).
 */
export function undecidedVersionOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? undecidedVersions.get(error) : undefined;
}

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
