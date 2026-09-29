/**
 * The closed vocabulary of the Fixora error taxonomy (FIX-PLAT-003): the twelve stable error
 * categories and the HTTP statuses an error response may carry, both taken from the API & Contract
 * Specification (sections 6 and 7). The categories also appear in the Initial Deployment
 * Specification section 50 and the Client & Experience Architecture Standard section 8.
 *
 * A category is an explicit property of every error definition and is never derived from the text
 * of a code (FIX-PLAT-003 approved decision S-3): the authoritative examples name codes with and
 * without a category-like prefix (`PAYMENT_AUTHORIZATION_FAILED`, `SCOPE_VERSION_CONFLICT`,
 * `CONSENT_REQUIRED`), so a code is a stable identifier and nothing more.
 */
export const ERROR_CATEGORIES = Object.freeze([
  'AUTH',
  'VALIDATION',
  'POLICY',
  'CONFLICT',
  'NOT_FOUND',
  'PAYMENT',
  'PROVIDER',
  'AI',
  'MEDIA',
  'QUEUE',
  'INTEGRATION',
  'INTERNAL',
] as const);

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export function isErrorCategory(value: unknown): value is ErrorCategory {
  return ERROR_CATEGORIES.some((category) => category === value);
}

/**
 * The statuses an error response may carry (API & Contract Specification section 7). Success
 * statuses are not errors. The body's code, not the status, is authoritative for client behaviour.
 */
export const ERROR_STATUSES = Object.freeze([
  400, 401, 403, 404, 409, 422, 429, 500, 502, 503,
] as const);

export type ErrorStatus = (typeof ERROR_STATUSES)[number];

export function isErrorStatus(value: unknown): value is ErrorStatus {
  return ERROR_STATUSES.some((status) => status === value);
}

/**
 * The syntax of a stable error code: uppercase letters and digits in underscore-separated
 * segments, starting with a letter; no leading, trailing or doubled underscore. Deliberately
 * conservative and deliberately silent about the category (S-3).
 */
const ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export function isErrorCode(value: unknown): value is string {
  return typeof value === 'string' && ERROR_CODE.test(value);
}
