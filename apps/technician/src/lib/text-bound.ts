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

/**
 * Control and format characters (bidirectional overrides and isolates, zero-width spaces, other
 * invisible marks), except a line break, a tab and the two joiners: U+200C (zero-width non-joiner)
 * and U+200D (zero-width joiner) shape Persian and Indic scripts and hold emoji sequences together,
 * so they are kept (FIX-HO-011 review m1).
 */
const UNSAFE_CHARS = /(?![\n\t\u200C\u200D])[\p{Cc}\p{Cf}]/gu;

/** A character a reader can see: anything but whitespace and the two joiners. */
const VISIBLE = /[^\s\u200C\u200D]/u;

/**
 * A server-held text for display: accepted whenever the server's own rule could have accepted it (a
 * string with a non-whitespace character and at most `max` code points), then shown with every
 * control or format character other than a line break, a tab or a joiner removed; a text with nothing
 * visible left (format characters or joiners alone) is shown empty, never refused. Undefined for anything the
 * server could not have stored.
 */
export function serverHeldText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || !/\S/u.test(value)) return undefined;
  const length = codePoints(value);
  if (length < 1 || length > max) return undefined;
  const shown = value.replace(UNSAFE_CHARS, '');
  // a text with nothing visible left (format characters or joiners alone) is shown empty, never refused
  return VISIBLE.test(shown) ? shown : '';
}

/** What a form's text would be refused for before any send, by the server's own count. */
export type TextProblem = 'empty' | 'too_long';

export function textProblem(text: string, max: number): TextProblem | undefined {
  if (text.trim() === '') return 'empty';
  return codePoints(text) > max ? 'too_long' : undefined;
}
