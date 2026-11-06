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
 * numeric character (`\p{N}`: full-width, Arabic-Indic and other numerals count) and any currency
 * symbol (`\p{Sc}`) is refused outright; the clear money words (price, cost, fee, dollar, usd,
 * quote, bucks) apply to string values and to a recommendation code, while the ambiguous ones (low,
 * high, min, max, rate, range, total) apply to keys only (review N2: "low water pressure" is trade
 * language); number words match their plurals ("hundreds") and run together in a code
 * ("FIVEHUNDRED", review N5). **This remains a best-effort filter on prose**: a determined
 * writer can phrase an amount it does not know ("a couple of Benjamins", "a few grand", CJK
 * numerals, slang). It is a guard against
 * accident and obvious bypass, not a proof; the reviewer is a named, audited person.
 */

/**
 * Key tokens (split on case, `_`, `-` and digits) that name a money figure. Only keys read the
 * ambiguous ones (low, high, min, max, rate, range, total): in trade language they are ordinary
 * words ("low water pressure", "range hood", "flow rate").
 */
const KEY_MONEY_TOKENS: ReadonlySet<string> = new Set([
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
]);

/**
 * The clear money words, read in string values, in recommendation codes and in keys (FIX-DIAG-007
 * review N2). "grand" is not among them: "Grand Parkway" is a road.
 */
const VALUE_MONEY_TOKENS: ReadonlySet<string> = new Set([
  'price',
  'prices',
  'cost',
  'costs',
  'fee',
  'fees',
  'dollar',
  'dollars',
  'usd',
  'quote',
  'quotes',
  'bucks',
  'buck',
  'cent',
  'cents',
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
const ANY_DIGIT = /\p{N}/u;
const CURRENCY_WORD_AMOUNT =
  /\p{N}\s*(?:usd|dollars?|bucks|cents?)(?![a-z])|(?<![a-z])(?:usd|dollars?)\s*\p{N}/iu;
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

/**
 * A token that is nothing but number words run together ("fivehundred", "twothousand"), as a code
 * is written without separators. A real word is not: "stone" or "tenant" is not made of number words.
 */
function isNumberWordCompound(token: string): boolean {
  const reachable: boolean[] = [true];
  for (let end = 1; end <= token.length; end += 1) {
    reachable[end] = false;
    for (let start = 0; start < end && !reachable[end]; start += 1) {
      reachable[end] = reachable[start] === true && isNumberWord(token.slice(start, end));
    }
  }
  return reachable[token.length] === true;
}

/** The checks every string leaf, key and recommendation code passes (review B1). */
function stringViolation(value: string): FigureViolation | undefined {
  if (CURRENCY_SYMBOL.test(value) || CURRENCY_WORD_AMOUNT.test(value)) return 'currency-text';
  if (ANY_DIGIT.test(value)) return 'digit-text';
  const words = tokens(value);
  if (words.some(isNumberWordCompound)) return 'number-word';
  return words.some((token) => VALUE_MONEY_TOKENS.has(token)) ? 'money-text' : undefined;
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
        if (tokens(key).some((token) => KEY_MONEY_TOKENS.has(token))) return 'money-key';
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

/**
 * The words of amendment A-14 that make a recommendation a do-it-yourself outcome, which Wave 2 does
 * not have: "DIY", "do it yourself" and the self-repair and self-fix forms. Only these are read; no
 * vocabulary is invented.
 */
const DIY_JOINED: ReadonlySet<string> = new Set(['diy', 'selfrepair', 'selffix', 'doityourself']);

/** A recommendation code, read as letters run together: `DIYRESOLVED`, `D_I_Y`, `SELF_REPAIR`. */
function codeIsDiy(code: string): boolean {
  const compact = code.toLowerCase().replace(/[^a-z]/g, '');
  return /diy|yourself|selfrepair|selffix/.test(compact);
}

/** Prose, read as words: a word, or up to three consecutive words run together ("do it yourself", "d i y"). */
function proseIsDiy(text: string): boolean {
  const words = tokens(text);
  for (let i = 0; i < words.length; i += 1) {
    if ((words[i] ?? '').includes('yourself')) return true;
    for (let width = 1; width <= 3 && i + width <= words.length; width += 1) {
      if (DIY_JOINED.has(words.slice(i, i + width).join(''))) return true;
    }
  }
  return false;
}

/** True when any key or string value of `content` says the homeowner should do the repair (A-14). */
export function contentIsDiy(content: unknown): boolean {
  let nodes = 0;
  const walk = (value: unknown, depth: number): boolean => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof value === 'string') return proseIsDiy(value);
    if (Array.isArray(value)) return value.some((item) => walk(item, depth + 1));
    if (isRecord(value)) {
      return Object.entries(value).some(([key, item]) => proseIsDiy(key) || walk(item, depth + 1));
    }
    return false;
  };
  return walk(content, 0);
}

/**
 * What a recommendation code may not be (FIX-DIAG-007 review B1, B2, N1, N5): a figure (the string
 * checks above, on the code as text) or a do-it-yourself outcome (amendment A-14). No vocabulary of
 * codes is defined; this only refuses what the decisions forbid.
 */
export function recommendationCodeViolation(code: string): 'figure' | 'diy' | undefined {
  if (codeIsDiy(code)) return 'diy';
  return stringViolation(code) === undefined ? undefined : 'figure';
}
