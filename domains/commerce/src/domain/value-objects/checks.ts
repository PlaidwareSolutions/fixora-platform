import { type Money, type Rate, isMoney } from '@fixora/money';
import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-SUP-001, FIX-FUL-001 and FIX-SVC-001 pattern;
 * FIX-COM-001 decisions D-8, D-13, D-28). A malformed value is the caller's `TypeError` before any
 * statement; the message names the operation and the field, never the value, so an identifier, an
 * amount or a provider reference cannot reach an error or a log. The same shapes are named CHECKs
 * of migration `0055`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMAND = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** The provider port's opaque key: never a vendor name in code (OD-W6-17). */
const PROVIDER = /^[a-z][a-z0-9-]{0,31}$/;
/** An opaque provider identifier: printable ASCII without spaces, 1 to 255 characters. */
const PROVIDER_REFERENCE = /^[\x21-\x7e]{1,255}$/;
/** The policy name shape of `@fixora/platform-policy` and `risk.policy_definitions`. */
const POLICY_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const MAX_POLICY_NAME_LENGTH = 128;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (provider event kind, reconciliation kind). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isCommandName = (value: unknown): value is string =>
  typeof value === 'string' && COMMAND.test(value);
export const isProvider = (value: unknown): value is string =>
  typeof value === 'string' && PROVIDER.test(value);
export const isProviderReference = (value: unknown): value is string =>
  typeof value === 'string' && PROVIDER_REFERENCE.test(value);
export const isPolicyName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_POLICY_NAME_LENGTH && POLICY_NAME.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
/** An `EventOrder`: a number of the counter, or a negative one made from a time (G-COM-005-39). */
export const isOrder = (value: unknown): value is number => Number.isSafeInteger(value);
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

/** A `Money` built by `@fixora/money` (an object literal of the same shape is not one). */
export const isAmount = (value: unknown): value is Money => isMoney(value);
/** A positive magnitude (ADR-0018 M-6: an authorization, capture, refund, dispute or payout). */
export const isPositiveAmount = (value: unknown): value is Money =>
  isMoney(value) && value.amountMinor > 0n;
/** A signed, non-zero amount (M-6: a payout adjustment). */
export const isNonZeroAmount = (value: unknown): value is Money =>
  isMoney(value) && value.amountMinor !== 0n;
/** A basis-point rate of `@fixora/money` (M-10). */
export const isRate = (value: unknown): value is Rate =>
  isRecord(value) &&
  typeof value.bps === 'bigint' &&
  value.bps >= 0n &&
  value.bps <= 10_000n &&
  Object.keys(value).length === 1;

export { isRecord };

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}

/** An optional value: absent, null, or satisfying `check`. */
export const optional =
  <T>(check: (value: unknown) => value is T) =>
  (value: unknown): value is T | null | undefined =>
    value === undefined || value === null || check(value);
