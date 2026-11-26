/**
 * Text bounds counted the way the server counts them (FIX-TECH-008 review m2). Service Execution's
 * `isText` (`domains/service-execution/src/domain/value-objects/checks.ts`) admits 1 to `max` CODE
 * POINTS (PostgreSQL's `char_length`) with at least one non-whitespace character; a browser's
 * `maxLength` and a string's `.length` count UTF-16 code units, so an emoji counts twice there. The
 * reads accept every text that rule accepts (a server-held record is never refused for its format
 * characters), and the forms check the same count before a send.
 */

/** The number of code points, as the server counts a text's length. */
export const codePoints = (text: string): number => Array.from(text).length;

/** Control and format characters (bidirectional overrides, zero-width marks), except a line break or a tab. */
const UNSAFE_CHARS = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

/**
 * A server-held text for display: accepted whenever the server's own rule could have accepted it (a
 * string with a non-whitespace character and at most `max` code points), then shown with every
 * control or format character other than a line break or a tab removed (they are never rendered;
 * a text of format characters alone is shown empty, never refused). Undefined for anything the
 * server could not have stored.
 */
export function serverHeldText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || !/\S/u.test(value)) return undefined;
  const length = codePoints(value);
  if (length < 1 || length > max) return undefined;
  return value.replace(UNSAFE_CHARS, '');
}

/** What a form's text would be refused for before any send, by the server's own count. */
export type TextProblem = 'empty' | 'too_long';

export function textProblem(text: string, max: number): TextProblem | undefined {
  if (text.trim() === '') return 'empty';
  return codePoints(text) > max ? 'too_long' : undefined;
}
