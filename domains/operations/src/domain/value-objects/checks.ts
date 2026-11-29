import { isRecord } from '@fixora/shared-types';

/**
 * Input checks shared by the repositories (the FIX-ENG-001 D-21 pattern; FIX-OPS-001 decision D-21).
 * A malformed value is the caller's `TypeError` before any statement; the message names the
 * operation and the field, never the value, so an identifier or a note's text cannot reach an error
 * or a log. The same bounds are named CHECKs of the `operations-foundation` migration.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const RUNBOOK_PATH = /^docs\/runbooks\/[a-z0-9]+(-[a-z0-9]+)*\.md$/;
// control characters other than tab, line feed and carriage return
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * The longest internal note, in code points: a storage bound, not a product rule, equal to the
 * largest free-text bound already in the repository (FIX-ENG-001 D-21, the Diagnosis human-review
 * `notes`, `maxLength: 4000`).
 */
export const MAX_NOTE_LENGTH = 4000;
/** The longest runbook path: FIX-SVC-001 D-22's short-identifier bound. */
export const MAX_RUNBOOK_PATH_LENGTH = 200;

const codePoints = (value: string): number => Array.from(value).length;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
/** An opaque upper-case code (kind, type, key, reason, outcome). */
export const isCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE.test(value);
export const isVersionNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
/** A valid, finite Date (PostgreSQL's `isfinite` CHECKs refuse infinity). */
export const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

/**
 * Note text of 1 to `MAX_NOTE_LENGTH` code points with at least one non-whitespace character and no
 * control character but tab, line feed and carriage return (the `~ '\S'` rule of the operations-foundation migration).
 */
export function isNoteText(value: unknown): value is string {
  if (typeof value !== 'string' || FORBIDDEN_CONTROL.test(value) || !/\S/u.test(value))
    return false;
  const length = codePoints(value);
  return length >= 1 && length <= MAX_NOTE_LENGTH;
}

/** A runbook in the repository: `docs/runbooks/<kebab-name>.md`, at most 200 characters. */
export const isRunbookPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_RUNBOOK_PATH_LENGTH && RUNBOOK_PATH.test(value);

export { isRecord };

export function assertThat(
  condition: boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  if (!condition) throw new TypeError(`${operation}: ${field} must be ${rule}`);
}
