import type { JsonValue } from '@fixora/platform-database';

import { isRecord } from './checks.js';

/**
 * The no-figures guard of OD-W2-06 (decided 2026-11-03: the versioned estimate record exists, but no
 * price or range is computed or shown in Wave 2), the guard FIX-DIAG-001 plan section 7a left to
 * this requirement's shape validator. A preliminary scope or an estimate version carries content
 * whose leaves are strings, booleans and null only: a number is refused, a key that names a money
 * term is refused, and a string holding a currency amount is refused. It is conservative on purpose
 * (a legitimate quantity travels as a string); loosening it is a reviewed change once the founder
 * allows figures. Fixed messages: the offending value never appears in an error.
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
]);

const CURRENCY_SYMBOL_AMOUNT = /[$€£¥]\s*\d|\d\s*[$€£¥]/u;
const CURRENCY_WORD_AMOUNT = /\d\s*(?:usd|dollars?|bucks|cents?)\b|\b(?:usd|dollars?)\s*\d/iu;
const MAX_DEPTH = 8;
const MAX_NODES = 2000;

export type FigureViolation = 'not-object' | 'number' | 'money-key' | 'currency-text' | 'too-large';

function tokens(key: string): string[] {
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/u)
    .filter((token) => token.length > 0);
}

/** The first violation found, or `undefined` when the content carries no figure. */
export function findFigure(content: unknown): FigureViolation | undefined {
  if (!isRecord(content) || Array.isArray(content)) return 'not-object';
  let nodes = 0;
  const walk = (value: unknown, depth: number): FigureViolation | undefined => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return 'too-large';
    if (value === null || typeof value === 'boolean') return undefined;
    if (typeof value === 'string') {
      return CURRENCY_SYMBOL_AMOUNT.test(value) || CURRENCY_WORD_AMOUNT.test(value)
        ? 'currency-text'
        : undefined;
    }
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
