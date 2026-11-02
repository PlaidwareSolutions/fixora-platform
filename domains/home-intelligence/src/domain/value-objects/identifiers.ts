/**
 * The identifier shape the `home` schema stores (FIX-HOME-001 decision D11; Data Architecture
 * section 5): server-generated uuids that a caller may supply. The repository checks every id
 * before any statement, so a malformed id is the caller's `TypeError`, never a database failure.
 */

/** A lowercase canonical uuid, the form PostgreSQL returns, so ids compare as strings. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** A C0 or C1 control character, refused in every stored text (the `0008` checks use the same set). */
export const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Well-formed UTF-16: no lone surrogate. The driver sends text as UTF-8, which turns a lone
 * surrogate into U+FFFD without an error, and `jsonb` input refuses its `\ud800` escape, so either
 * way the value would not load unchanged (AC-02); it is refused as the caller's `TypeError`.
 */
export function isWellFormedText(value: string): boolean {
  return value.isWellFormed();
}

/** Text of 1 to `max` characters that is not blank, well-formed, and holds no control character. */
export function isPlainText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= max &&
    /\S/.test(value) &&
    isWellFormedText(value) &&
    !CONTROL_CHARACTER.test(value)
  );
}
