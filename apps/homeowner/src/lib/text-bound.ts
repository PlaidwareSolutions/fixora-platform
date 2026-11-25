/**
 * Server-held text read the way the server counts it (FIX-HO-011 D-9; the READ half of the
 * technician app's `lib/text-bound.ts`, FIX-TECH-008 review m2, duplicated on purpose: the shared
 * `@fixora/validation` package has no owner yet, hand-off H-3). Service Execution's `isText` admits
 * 1 to `max` CODE POINTS (PostgreSQL's `char_length`) with at least one non-whitespace character; a
 * string's `.length` counts UTF-16 code units, so an emoji counts twice there. A read accepts every
 * text that rule accepts and only strips control and format characters for display.
 */

/** The number of code points, as the server counts a text's length. */
export const codePoints = (text: string): number => Array.from(text).length;

/** Control and format characters (bidirectional overrides, zero-width marks), except a line break or a tab. */
const UNSAFE_CHARS = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

/**
 * A server-held text for display: accepted whenever the server's own rule could have accepted it (a
 * string with a non-whitespace character and at most `max` code points), then shown with every
 * control or format character other than a line break or a tab removed (a text of format characters
 * alone is shown empty, never refused). Undefined for anything the server could not have stored.
 */
export function serverHeldText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || !/\S/u.test(value)) return undefined;
  const length = codePoints(value);
  if (length < 1 || length > max) return undefined;
  return value.replace(UNSAFE_CHARS, '');
}
