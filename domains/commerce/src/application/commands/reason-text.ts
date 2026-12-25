import { AppError } from '@fixora/platform-errors';

import { COMMERCE_REQUEST_INVALID } from '../../domain/errors/commerce-application-errors.js';
import { requestInvalid } from './runtime.js';

/**
 * The reason a staff member gives for a money action, kept in the audit row only (OD-COM-002-02
 * placeholder; the reviews of G-COM-005-2). One rule for every command that takes one:
 *
 * - 1 to 500 characters, no control character, and at least one character a reader can see;
 * - never a payment card number: an audit row must not hold one.
 *
 * The second is a guard against an accident, not a proof, and it looks for card numbers ONLY. Bank
 * account numbers, social security numbers, security codes and keys are not detected; the runbooks
 * tell staff never to type them.
 */
const MAX_REASON_LENGTH = 500;

/** Characters that show nothing: spaces, format characters, fillers, and the blank braille cell. */
const INVISIBLE = /[\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** The same without the spaces, which separate the groups of a card number. */
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const DIGIT = /\p{Nd}/u;
/**
 * Digits, whole or in groups split by one to three characters that are no letter and no digit. Any
 * run of spaces was made one space before.
 */
const DIGIT_RUN = /\d+(?:[^\p{L}\p{N}]{1,3}\d+)*/gu;

/** A digit of any script as its ASCII digit: each script's ten digits are consecutive, from zero. */
function asciiDigit(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  let zero = code;
  while (DIGIT.test(String.fromCodePoint(zero - 1))) zero -= 1;
  return String((code - zero) % 10);
}

/** The check digit every payment card number ends with. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    const digit = Number(digits[digits.length - 1 - index]);
    const doubled = index % 2 === 1 ? digit * 2 : digit;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/** The number ranges of the common card networks, each with its lengths. */
const VISA_MASTERCARD_AMEX_DISCOVER_JCB_DINERS =
  /^(?:4\d{15}|5[1-5]\d{14}|(?:222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)\d{12}|3[47]\d{13}|(?:6011|64[4-9]\d|65\d{2}|35\d{2})\d{12}|3(?:0[0-5]|[689]\d)\d{11})$/u;
/** Rarer: old and long Visa numbers, UnionPay and Maestro. Only looked for as whole groups. */
const RARER = /^(?:4(?:\d{12}|\d{18})|(?:62|5[06-8]|6\d)\d{11,17})$/u;

const isCard = (digits: string): boolean =>
  VISA_MASTERCARD_AMEX_DISCOVER_JCB_DINERS.test(digits) && passesLuhn(digits);
const isWholeCard = (digits: string): boolean =>
  isCard(digits) || (RARER.test(digits) && passesLuhn(digits));

const SHORTEST_CARD = 13;
const LONGEST_CARD = 19;

/** A common card number anywhere inside one unbroken group: a card run together with its expiry. */
function holdsCard(group: string): boolean {
  for (let start = 0; start + 14 <= group.length; start += 1) {
    for (const length of [14, 15, 16]) {
      if (start + length <= group.length && isCard(group.slice(start, start + length))) return true;
    }
  }
  return false;
}

/** A common card number whose first four digits are `start`, in the groups that follow it. */
function cardAfter(start: string, following: readonly string[]): boolean {
  let digits = start;
  if (digits.length < 4) return false;
  for (const group of following) {
    if (group.length < 4) return false;
    digits += group;
    if (digits.length > 16) return false;
    if (isCard(digits)) return true;
  }
  return false;
}

/**
 * Cards are written whole or in groups of four or more digits, the last of three or more (4-4-4-4,
 * 4-6-5, 4-4-4-4-3). The short groups of a hyphenated telephone number (555-123-4567) or date never
 * take part. One typed as a single run of digits can, so it is sometimes refused by chance.
 */
export function looksLikeCardNumber(text: string): boolean {
  const plain = text
    .normalize('NFKC')
    .replace(HIDDEN, '')
    .replace(/\s+/gu, ' ')
    .replace(/\p{Nd}/gu, asciiDigit);
  for (const [run] of plain.matchAll(DIGIT_RUN)) {
    const groups = run.split(/\D+/u);
    for (let first = 0; first < groups.length; first += 1) {
      // other digits typed directly against the first group: `124111 1111 1111 1111`
      if (cardAfter((groups[first] ?? '').slice(-4), groups.slice(first + 1))) return true;
      let digits = '';
      for (const group of groups.slice(first)) {
        // the last group run together with an expiry: `4111 1111 1111 11111227`
        if (
          digits !== '' &&
          group.length >= 7 &&
          (isCard(digits + group.slice(0, 4)) || isCard(digits + group.slice(0, 5)))
        ) {
          return true;
        }
        if (group.length < 3) break;
        digits += group;
        if (digits.length > LONGEST_CARD) break;
        if (digits.length >= SHORTEST_CARD && isWholeCard(digits)) return true;
        if (group.length < 4) break;
      }
      if (holdsCard(groups[first] ?? '')) return true;
    }
  }
  return false;
}

export function reasonText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_REASON_LENGTH ||
    /\p{Cc}/u.test(value) ||
    value.replace(INVISIBLE, '') === ''
  ) {
    throw requestInvalid(['reason']);
  }
  if (looksLikeCardNumber(value)) {
    // says why, and never repeats what was typed
    throw new AppError(COMMERCE_REQUEST_INVALID, {
      details: { fields: ['reason'], problem: 'REASON_LOOKS_LIKE_CARD_NUMBER' },
    });
  }
  return value;
}
