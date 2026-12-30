import { AppError, type ErrorDefinition, defineError, isAppError } from '@fixora/platform-errors';
import type { JsonObject } from '@fixora/shared-types';

/**
 * The four normalised provider failures (FIX-PLAT-008, approved decision D1). They are ordinary
 * definitions in the `PROVIDER` category of the error taxonomy (FIX-PLAT-003), so a worker
 * classifies them with `toAppError(value).retryable` and an HTTP handler renders them with the
 * standard envelope, without any knowledge of this package.
 *
 * The code carries the outcome (Architecture Constitution section 23; Ecosystem specification
 * section 17): `PROVIDER_UNAVAILABLE` and `PROVIDER_REJECTED` mean the provider did not act;
 * `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE` mean it may have acted. An adapter
 * that cannot prove the provider did not act must use one of the latter two. An unknown outcome
 * is never reported as success and is never retried blindly; `retryable` is an eligibility hint
 * for the caller's own idempotency and policy, not an instruction.
 */
export const PROVIDER_UNAVAILABLE: ErrorDefinition = defineError({
  code: 'PROVIDER_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The external provider is temporarily unavailable.',
  owner: 'FIX-PLAT-008',
  description:
    'The provider could not be reached, or refused to serve the call before acting on it (connection refused, rate limited, maintenance). Not applied; the caller may retry under its own idempotency and policy.',
});

export const PROVIDER_REJECTED: ErrorDefinition = defineError({
  code: 'PROVIDER_REJECTED',
  category: 'PROVIDER',
  status: 502,
  retryable: false,
  message: 'The external provider rejected the request.',
  owner: 'FIX-PLAT-008',
  description:
    'The provider gave a definite, terminal refusal (invalid request, declined, not permitted). Not applied; repeating the same call will not help.',
});

export const PROVIDER_OUTCOME_UNKNOWN: ErrorDefinition = defineError({
  code: 'PROVIDER_OUTCOME_UNKNOWN',
  category: 'PROVIDER',
  status: 502,
  retryable: false,
  message: 'The outcome of the external provider call is unknown.',
  owner: 'FIX-PLAT-008',
  description:
    'A timeout, connection loss, in-flight cancellation or other interruption after the call was dispatched: the provider may have acted. Never success; the owning operation reconciles before acting again.',
});

export const PROVIDER_INVALID_RESPONSE: ErrorDefinition = defineError({
  code: 'PROVIDER_INVALID_RESPONSE',
  category: 'PROVIDER',
  status: 502,
  retryable: false,
  message: 'The external provider returned an unusable response.',
  owner: 'FIX-PLAT-008',
  description:
    'The provider answered, but the response could not be normalised safely into the port contract. The provider may have acted; the outcome is unknown.',
});

/** The four, in a fixed order; composes into a catalog with `createErrorCatalog`. */
export const PROVIDER_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  PROVIDER_UNAVAILABLE,
  PROVIDER_REJECTED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_INVALID_RESPONSE,
]);

export type ProviderFailureCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_REJECTED'
  | 'PROVIDER_OUTCOME_UNKNOWN'
  | 'PROVIDER_INVALID_RESPONSE';

/** Whether the provider is known not to have acted, or may have. */
export type ProviderOutcome = 'not-applied' | 'unknown';

export const PROVIDER_FAILURE_OUTCOME: Readonly<Record<ProviderFailureCode, ProviderOutcome>> =
  Object.freeze({
    PROVIDER_UNAVAILABLE: 'not-applied',
    PROVIDER_REJECTED: 'not-applied',
    PROVIDER_OUTCOME_UNKNOWN: 'unknown',
    PROVIDER_INVALID_RESPONSE: 'unknown',
  });

/** The longest provider or operation label; the same bound as an auth provider name. */
export const MAX_PROVIDER_LABEL_LENGTH = 64;

/**
 * The same grammar as `isProviderName` in `@fixora/platform-auth` (FIX-PLAT-004), so one vendor
 * label serves both the authentication port and a provider failure.
 */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A provider or operation label: a static, capability-owned token of letters, digits, `.`, `_`
 * and `-`, starting with a letter or digit, at most 64 characters (`maps`, `Auth0`,
 * `geocode.forward`, `send_sms`). The shape stops a payload, e-mail address, URL, header or
 * credential from becoming a label by accident; the adapter still owns the duty to pass only
 * constants, since syntax cannot prove provenance.
 */
export function isProviderLabel(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_PROVIDER_LABEL_LENGTH && LABEL.test(value)
  );
}

export interface ProviderFailureInput {
  /** The provider's label, a static constant of the owning capability. */
  readonly provider: string;
  /** The operation's label, a static constant of the owning capability. */
  readonly operation: string;
  /**
   * The internal reason, typically the raw vendor error: kept on `Error.cause` for the server-side
   * log and never serialised. Nothing of it enters `details`.
   */
  readonly cause?: unknown;
}

function isProviderDefinition(value: unknown): value is ErrorDefinition {
  return PROVIDER_ERRORS.includes(value as ErrorDefinition);
}

/**
 * Builds the `AppError` an adapter throws (or rejects with) for one provider failure. The
 * definition must be one of the four by identity, so a hand-built lookalike or another package's
 * definition is refused; the labels must be valid. Both refusals are programming errors and throw a
 * `TypeError` that never repeats the offending value. The returned error carries frozen `details`
 * with exactly `provider`, `operation` and `outcome`, and `cause` only when one was given.
 */
export function providerFailure(
  definition: ErrorDefinition,
  input: ProviderFailureInput,
): AppError {
  if (!isProviderDefinition(definition)) {
    throw new TypeError(
      'providerFailure: definition must be one of PROVIDER_UNAVAILABLE, PROVIDER_REJECTED, PROVIDER_OUTCOME_UNKNOWN or PROVIDER_INVALID_RESPONSE',
    );
  }
  // Read each label once: the checked value is the value that reaches the client-visible details.
  const { provider, operation } = input;
  if (!isProviderLabel(provider)) {
    throw new TypeError(
      'providerFailure: provider must be a static label of letters, digits, ".", "_" or "-", at most 64 characters',
    );
  }
  if (!isProviderLabel(operation)) {
    throw new TypeError(
      'providerFailure: operation must be a static label of letters, digits, ".", "_" or "-", at most 64 characters',
    );
  }
  const details: JsonObject = {
    provider,
    operation,
    outcome: PROVIDER_FAILURE_OUTCOME[definition.code as ProviderFailureCode],
  };
  return 'cause' in input
    ? new AppError(definition, { details, cause: input.cause })
    : new AppError(definition, { details });
}

/**
 * True for an `AppError` whose definition is one of the four provider failures. Inspecting a
 * hostile value counts as "not a provider failure" rather than throwing.
 */
export function isProviderFailure(value: unknown): value is AppError {
  try {
    return isAppError(value) && isProviderDefinition(value.definition);
  } catch {
    return false;
  }
}

class AccessRefused extends Error {
  constructor() {
    super('the provider refused the key or the account');
    this.name = 'AccessRefused';
  }
}

/**
 * An unclear failure (`PROVIDER_OUTCOME_UNKNOWN`) of a call that the provider's own words refuse, because of
 * Fixora's key or the account it asked about, while nothing proves that the answer came from the provider itself
 * (G-COM-002-5). The code stays the careful one, so no caller decides anything about money by this. The mark, a
 * constant that holds nothing of the answer, only tells whoever watches that waiting will not help.
 */
export function accessRefusedFailure(input: Omit<ProviderFailureInput, 'cause'>): AppError {
  const { provider, operation } = input;
  return providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
    provider,
    operation,
    cause: new AccessRefused(),
  });
}

/** Whether a failure was built by `accessRefusedFailure`. Safe on any caught value. */
export function isAccessRefused(value: unknown): boolean {
  return isProviderFailure(value) && value.cause instanceof AccessRefused;
}

/**
 * The outcome a provider failure carries, or `undefined` for anything else: another `AppError`, a
 * plain error, a primitive or `null`. Safe on any caught value, so a worker's classification step
 * never throws.
 */
export function providerOutcome(value: unknown): ProviderOutcome | undefined {
  return isProviderFailure(value)
    ? PROVIDER_FAILURE_OUTCOME[value.code as ProviderFailureCode]
    : undefined;
}
