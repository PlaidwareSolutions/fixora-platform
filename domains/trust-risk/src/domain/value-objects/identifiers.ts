import { isRecord } from '@fixora/shared-types';

/**
 * The identifier and text shapes the `risk` schema stores (migration `0010`, FIX-RISK-001 decisions
 * D2, D4, D8 and D9). The aggregates check them before any statement, so a malformed value is the
 * caller's `TypeError`, never a database failure; the database `CHECK`s stay the final guard. The
 * grammars are those of `@fixora/platform-policy` (`definePolicy`, `unresolved`, the decision
 * record's subject), restated here because that package exports none of its predicates; the
 * migration's `CHECK`s restate them once more.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A uuid in any case; the aggregates store it lower-cased, the form PostgreSQL returns. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** C0 and C1 control characters, the set the migration's `[\x01-\x1f\x7f-\x9f]` refuses (and NUL). */
const CONTROL_CHARACTER = /\p{Cc}/u;

/** The length PostgreSQL's `length()` reports: code points, not UTF-16 units. */
export function characterLength(value: string): number {
  return Array.from(value).length;
}

/** Non-blank text of at most `max` characters with no control character. */
export function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    characterLength(value) <= max &&
    !CONTROL_CHARACTER.test(value)
  );
}

export const MAX_POLICY_NAME_LENGTH = 128;
const POLICY_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

/** The `definePolicy` name: lowercase dotted segments, at least two, at most 128 characters. */
export function isPolicyName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_POLICY_NAME_LENGTH && POLICY_NAME.test(value)
  );
}

export const MAX_OWNER_LENGTH = 64;

/** The `definePolicy` owner label: non-blank text of at most 64 characters. */
export function isOwnerLabel(value: unknown): value is string {
  return isBoundedText(value, MAX_OWNER_LENGTH);
}

export const MAX_PARAMETER_NAME_LENGTH = 64;
const PARAMETER_NAME = /^[a-z][a-zA-Z0-9_]*$/;

/** The `definePolicy` parameter name: camel case, at most 64 characters. */
export function isParameterName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PARAMETER_NAME_LENGTH &&
    PARAMETER_NAME.test(value)
  );
}

export const MAX_REASON_CODE_LENGTH = 64;
const REASON_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** The `definePolicy` reason code: upper snake case, at most 64 characters. */
export function isReasonCode(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_REASON_CODE_LENGTH && REASON_CODE.test(value)
  );
}

/** A decision or hold subject: another domain's aggregate as a plain reference (`PolicySubject`). */
export interface SubjectReference {
  readonly type: string;
  readonly id: string;
}

export const MAX_SUBJECT_TYPE_LENGTH = 64;
export const MAX_SUBJECT_ID_LENGTH = 256;
const SUBJECT_TYPE = /^[a-z][a-z0-9_-]*$/;

/**
 * The `PolicySubject` bounds of `evaluatePolicy`: a lowercase type and a non-blank id with no
 * surrounding whitespace. A subject id has one spelling because holds and decisions match it by
 * exact text: a padded id would otherwise be stored under a spelling the canonical lookup misses.
 */
export function isSubjectReference(value: unknown): value is SubjectReference {
  if (!isRecord(value)) return false;
  const { type, id } = value;
  return (
    typeof type === 'string' &&
    type.length <= MAX_SUBJECT_TYPE_LENGTH &&
    SUBJECT_TYPE.test(type) &&
    isBoundedText(id, MAX_SUBJECT_ID_LENGTH) &&
    id === id.trim()
  );
}

/**
 * A frozen copy holding exactly `type` and the canonical `id`; throws a `TypeError` naming `field`
 * otherwise. A uuid-shaped id is lower-cased (the form PostgreSQL returns a `uuid` in), any other id
 * is kept verbatim. Every place, query, decision and row read goes through here, so a hold placed
 * under `3F2A...` is found by a lookup under `3f2a...` (review finding; ADR-0011 S6 fail-closed).
 */
export function subjectReference(value: unknown, field: string): SubjectReference {
  if (!isSubjectReference(value)) {
    throw new TypeError(
      `${field} must be { type, id }: a lowercase type of at most ${String(MAX_SUBJECT_TYPE_LENGTH)} characters and a non-blank id of at most ${String(MAX_SUBJECT_ID_LENGTH)} with no surrounding whitespace`,
    );
  }
  const id = isUuid(value.id) ? value.id.toLowerCase() : value.id;
  return Object.freeze({ type: value.type, id });
}

/** A valid `Date`; throws a `TypeError` naming `field` otherwise. */
export function validDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`${field} must be a valid Date`);
  }
  return new Date(value.getTime());
}

/** A lower-cased uuid; throws a `TypeError` naming `field` otherwise. */
export function uuid(value: unknown, field: string): string {
  if (!isUuid(value)) throw new TypeError(`${field} must be a uuid`);
  return value.toLowerCase();
}
