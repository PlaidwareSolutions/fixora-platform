/**
 * The identifier and key shapes the `identity` schema stores (migration `0006`). The repositories
 * check them before any statement, so a malformed value is the caller's `TypeError`, never a
 * database failure; the database `CHECK`s stay the final guard.
 */

/** A lowercase canonical uuid, the form PostgreSQL returns, so ids compare as strings. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The longest snake_case key the schema stores (role, household role, consent type, channel, topic). */
export const MAX_KEY_LENGTH = 64;

/** Lowercase snake case: `homeowner`, `platform_admin`, `ai_training_evaluation`. */
const SNAKE_KEY = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function isSnakeKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_KEY_LENGTH && SNAKE_KEY.test(value);
}

const CONTROL_CHARACTER = /\p{Cc}/u;

/** The longest version identifier stored (`terms_version`, `policy_or_terms_version`). */
export const MAX_VERSION_IDENTIFIER_LENGTH = 64;

/** A terms or policy version identifier: never text (OD-ID-001-01), at most 64 characters, not blank. */
export function isVersionIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_VERSION_IDENTIFIER_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}
