import { requestInvalid } from './runtime.js';

/**
 * The reason a staff member gives for a money action, kept in the audit row only (OD-COM-002-02
 * placeholder; the third review of G-COM-005-2). One rule for every command that takes one:
 *
 * - 1 to 500 characters, no control character, and at least one character a reader can see;
 * - never something shaped like a card number: an audit row must not hold one. This is a guard against
 *   an accident, not a proof: digits spelled out or split up on purpose pass.
 */
const MAX_REASON_LENGTH = 500;

/** Characters that show nothing: spaces, format characters, fillers, and the blank braille cell. */
const INVISIBLE = /[\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** The same without the spaces, which separate the groups of a card number. */
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** Digits, whole or in groups split by one or two of the separators people type. */
const DIGIT_RUN = /\d+(?:[\s.\-\u2010-\u2015\u2212_/]{1,2}\d+)*/gu;

const SHORTEST_CARD = 13;
const LONGEST_CARD = 19;

/**
 * 13 to 19 digits in consecutive groups, every group but the last of three or more. So `4111 1111
 * 1111 1111` and one with its expiry after it are caught, and two dates side by side are not.
 */
export function looksLikeCardNumber(text: string): boolean {
  for (const [run] of text.normalize('NFKC').replace(HIDDEN, '').matchAll(DIGIT_RUN)) {
    const groups = run.split(/\D+/u).map((group) => group.length);
    for (let first = 0; first < groups.length; first += 1) {
      let digits = 0;
      for (const length of groups.slice(first)) {
        digits += length;
        if (digits >= SHORTEST_CARD && digits <= LONGEST_CARD) return true;
        if (length < 3 || digits > LONGEST_CARD) break;
      }
    }
  }
  return false;
}

export function reasonText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_REASON_LENGTH ||
    /\p{Cc}/u.test(value) ||
    value.replace(INVISIBLE, '') === '' ||
    looksLikeCardNumber(value)
  ) {
    throw requestInvalid(['reason']);
  }
  return value;
}
