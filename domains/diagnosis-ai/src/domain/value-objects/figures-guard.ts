import type { JsonValue } from '@fixora/platform-database';

import { isRecord } from './checks.js';

/**
 * The no-figures guard of OD-W2-06 (decided 2026-11-03: the versioned estimate record exists, but no
 * price or range is computed or shown in Wave 2), the guard FIX-DIAG-001 plan section 7a left to
 * this requirement's shape validator. A preliminary scope or an estimate version carries content
 * whose leaves are strings, booleans and null only: a number is refused, a key that names a money
 * term is refused, and a string is refused if it holds a currency amount, any digit, or a number
 * word (zero to ninety, hundred, thousand, million, dozen). Prose that carries no figure still
 * passes; a quantity cannot travel in a string either (it would be a figure by another route), so
 * the content is words, not amounts. It is conservative on purpose and refuses some innocent prose
 * ("one of the parts", "low airflow"); loosening it is a reviewed change once the founder allows
 * figures. Fixed messages: the offending value never appears in an error.
 *
 * FIX-DIAG-007 review B1: the same string checks run on **keys** as on values; a digit is any Unicode
 * decimal digit (`\p{Nd}`: full-width and Arabic-Indic digits count) and any currency symbol
 * (`\p{Sc}`) is refused outright; the money words apply to string values and to a recommendation
 * code, not only to keys; number words also match their plurals ("hundreds"), and informal amounts
 * ("grand", "bucks") are refused. **This remains a best-effort filter on prose**: a determined
 * writer can phrase an amount it does not know ("a couple of Benjamins"). It is a guard against
 * accident and obvious bypass, not a proof; the reviewer is a named, audited person.
 */

/** Key tokens (split on case, `_`, `-` and digits) that name a money figure. */
const MONEY_TOKENS: ReadonlySet<string> = new Set([
  'price',
  'prices',
  'cost',
  'costs',
  'amount',
  'amounts',
  'total',
  'fee',
  'fees',
  'rate',
  'range',
  'low',
  'high',
  'min',
  'max',
  'currency',
  'usd',
  'dollar',
  'dollars',
  'cents',
  'quote',
  'bucks',
  'buck',
  'grand',
  'grands',
]);

/** Number words: a figure spelled out is still a figure ("about five hundred"). */
const NUMBER_WORDS: ReadonlySet<string> = new Set([
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
  'hundred',
  'thousand',
  'million',
  'billion',
  'dozen',
]);

const CURRENCY_SYMBOL = /\p{Sc}/u;
const ANY_DIGIT = /\p{Nd}/u;
const CURRENCY_WORD_AMOUNT =
  /\p{Nd}\s*(?:usd|dollars?|bucks|cents?)(?![a-z])|(?<![a-z])(?:usd|dollars?)\s*\p{Nd}/iu;
const MAX_DEPTH = 8;
const MAX_NODES = 2000;

export type FigureViolation =
  | 'not-object'
  | 'number'
  | 'money-key'
  | 'currency-text'
  | 'digit-text'
  | 'number-word'
  | 'money-text'
  | 'too-large';

function tokens(key: string): string[] {
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/u)
    .filter((token) => token.length > 0);
}

const isNumberWord = (token: string): boolean =>
  NUMBER_WORDS.has(token) || (token.endsWith('s') && NUMBER_WORDS.has(token.slice(0, -1)));

/** The checks every string leaf, key and recommendation code passes (review B1). */
function stringViolation(value: string): FigureViolation | undefined {
  if (CURRENCY_SYMBOL.test(value) || CURRENCY_WORD_AMOUNT.test(value)) return 'currency-text';
  if (ANY_DIGIT.test(value)) return 'digit-text';
  const words = tokens(value);
  if (words.some(isNumberWord)) return 'number-word';
  return words.some((token) => MONEY_TOKENS.has(token)) ? 'money-text' : undefined;
}

/** The first violation found, or `undefined` when the content carries no figure. */
export function findFigure(content: unknown): FigureViolation | undefined {
  if (!isRecord(content) || Array.isArray(content)) return 'not-object';
  let nodes = 0;
  const walk = (value: unknown, depth: number): FigureViolation | undefined => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return 'too-large';
    if (value === null || typeof value === 'boolean') return undefined;
    if (typeof value === 'string') return stringViolation(value);
    if (typeof value === 'number') return 'number';
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = walk(item, depth + 1);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (isRecord(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (tokens(key).some((token) => MONEY_TOKENS.has(token))) return 'money-key';
        // a key is text too: "$500" or a key of digits carries a figure as well as a value does
        const keyFound = stringViolation(key);
        if (keyFound !== undefined) return keyFound;
        const found = walk(item, depth + 1);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    return 'not-object';
  };
  return walk(content, 0);
}

/** True when `content` is a JSON object holding no figure (OD-W2-06). */
export const holdsNoFigures = (content: unknown): content is Readonly<Record<string, JsonValue>> =>
  findFigure(content) === undefined;

/** Words that make a recommendation a do-it-yourself outcome, which Wave 2 does not have (A-14). */
const DIY_TOKENS: ReadonlySet<string> = new Set(['diy', 'yourself', 'selfrepair', 'selffix']);

/**
 * What a recommendation code may not be (FIX-DIAG-007 review B1, B2): a figure (the string checks
 * above, on the code as text) or a do-it-yourself outcome (amendment A-14: no recommendation may
 * tell the homeowner to do the repair). No vocabulary of codes is defined; this only refuses what
 * the decisions forbid. A code written without separators ("DOITYOURSELF") is read too.
 */
export function recommendationCodeViolation(code: string): 'figure' | 'diy' | undefined {
  const compact = code.toLowerCase().replace(/[^a-z]/g, '');
  if (
    tokens(code).some((token) => DIY_TOKENS.has(token)) ||
    /doityourself|yourself/.test(compact)
  ) {
    return 'diy';
  }
  return stringViolation(code) === undefined ? undefined : 'figure';
}
