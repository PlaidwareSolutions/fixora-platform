import { SecretValue } from '@fixora/platform-config';

import { MIN_SECRET_BYTES } from './settings.js';

/**
 * Integration secrets by variable name (FIX-ECO-006 plan D-10; OD-W10-06 A). The database holds only
 * the name of the Railway variable (FIX-ECO-001's `integration_credential_refs.variable_name`); the
 * owner sets the variable at the lead's cue. The fixed prefix means a stored name can never make
 * Fixora read a platform secret such as `DATABASE_URL`.
 */
export const INTEGRATION_SECRET_VARIABLE_PATTERN = /^INTEGRATION_SECRET_[A-Z0-9]+(?:_[A-Z0-9]+)*$/;
export const MAX_INTEGRATION_SECRET_VARIABLE_LENGTH = 128;

export function isIntegrationSecretVariable(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_INTEGRATION_SECRET_VARIABLE_LENGTH &&
    INTEGRATION_SECRET_VARIABLE_PATTERN.test(value)
  );
}

/** The process environment, or a test's own record: only string values are read. */
export type SecretEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * Reads one integration secret. A name outside the pattern is a `TypeError` (a programming or data
 * error, never a lookup); an unset or empty variable is `undefined`, which the caller turns into a
 * `SECRET_UNAVAILABLE` refusal before any send; a value shorter than the minimum is a `TypeError`
 * that names the rule and the variable, never the value.
 */
export function resolveIntegrationSecret(
  environment: SecretEnvironment,
  variableName: string,
): SecretValue | undefined {
  if (!isIntegrationSecretVariable(variableName)) {
    throw new TypeError(
      'an integration secret variable name is INTEGRATION_SECRET_ followed by upper-case letters, digits and single underscores (at most 128 characters)',
    );
  }
  const raw: unknown = environment;
  if (typeof raw !== 'object' || raw === null) {
    throw new TypeError('resolveIntegrationSecret: environment must be a record of strings');
  }
  const value = Object.prototype.hasOwnProperty.call(environment, variableName)
    ? environment[variableName]
    : undefined;
  if (typeof value !== 'string' || value === '') return undefined;
  if (Buffer.byteLength(value, 'utf8') < MIN_SECRET_BYTES) {
    throw new TypeError(
      `${variableName} must hold at least ${String(MIN_SECRET_BYTES)} bytes; the value is not shown`,
    );
  }
  return new SecretValue(value);
}
