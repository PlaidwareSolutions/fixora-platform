import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  EVIDENCE_PROCESSING_STATUSES,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
} from '../value-objects/vocabulary.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Source scans that hold the shape of the rules (FIX-SVC-003 plan sections 4 and 6, the FIX-FUL-003
 * pattern): a state is never set outside an operation, the rules reach nothing outside the domain,
 * and no rule names a price or a payment (OD-W5-04). Lexical scans, not proof: the real guard is that
 * the repositories are domain-private, so only the rules' outputs reach them.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));

/**
 * OD-W5-04, amended by OD-W6-04 option A (FIX-SVC-006): no amount, fee, payment, currency or
 * estimate exists in the rules. The technician-confirmed price is the one money word a rule may
 * name, and only as the opaque `ScopePrice` of `value-objects/price.ts` (PRICE_WORDS, below): no
 * rule reads an amount or does money arithmetic.
 */
const MONEY_WORDS = /amount|\bfee|\bcost|payment|estimate|currency|\bcents?\b/i;
const PRICE_WORDS = /price/i;
/** The rule files that may name the price (FIX-SVC-006 D-4): the scope version rule and its code. */
const PRICED_RULES = ['child-writes.ts', 'common.ts'];
const ENVIRONMENT_WORDS = /\bprocess\b|\bglobalThis\b|\bglobal\b|\beval\b|new Function/;

function sources(directory: string): string[] {
  return readdirSync(`${root}${directory}`, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => `${e.parentPath}/${e.name}`)
    .filter((p) => !/\.test(-support)?\.ts$/.test(p));
}

const machineSources = sources('domain/state-machines');
const text = (path: string): string => readFileSync(path, 'utf8');
const code = (path: string): string => stripComments(text(path));

const allStates = [
  ...new Set([...WORK_ORDER_STATES, ...SCOPE_CHANGE_STATUSES, ...EVIDENCE_PROCESSING_STATUSES]),
];
const literal = new RegExp(
  `\\b(state|status|processingStatus)\\b['"\\]]*\\s*[:=]\\s*['"\`](${allStates.join('|')})['"\`]`,
);

describe('the rules are the only code that picks a state', () => {
  test('no source outside the state machines writes a state literal (the repositories included)', () => {
    const outside = [
      ...sources('domain'),
      ...sources('contracts'),
      ...sources('infrastructure'),
    ].filter((p) => !p.includes('/state-machines/'));
    expect(outside.length).toBeGreaterThan(0);
    for (const path of outside) expect(code(path), path).not.toMatch(literal);
  });

  test('inside the state machines only the tables name a target state', () => {
    for (const path of machineSources) {
      if (path.endsWith('/transitions.ts')) continue;
      expect(code(path), path).not.toMatch(literal);
    }
  });
});

describe('the rules stay inside the domain', () => {
  test('they import only own modules and @fixora/platform-errors', () => {
    for (const path of machineSources) {
      for (const match of text(path).matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1] ?? '';
        expect(
          specifier.startsWith('.') || specifier === '@fixora/platform-errors',
          `${path}: ${specifier}`,
        ).toBe(true);
      }
    }
  });

  test('no rule names an amount, a fee, a payment, a currency or an estimate (OD-W5-04, OD-W2-06)', () => {
    for (const path of machineSources) expect(code(path), path).not.toMatch(MONEY_WORDS);
  });

  test('FIX-SVC-006: only the scope version rule names the price, as the opaque ScopePrice of value-objects/price.ts', () => {
    const naming = machineSources
      .filter((path) => PRICE_WORDS.test(code(path)))
      .map((path) => path.slice(path.lastIndexOf('/') + 1))
      .sort();
    expect(naming).toEqual(PRICED_RULES);
    const rule = machineSources.find((path) => path.endsWith('/child-writes.ts')) ?? '';
    expect(code(rule)).toMatch(/from '\.\.\/value-objects\/price\.js'/);
    expect(code(rule)).not.toMatch(/@fixora\/money|amountMinor|\btotal\b/);
  });

  test('FIX-SVC-006 D-12 (OD-W2-06): no price source reads Diagnosis & AI or names an estimate', () => {
    const priced = [
      'domain/value-objects/price.ts',
      'application/commands/context.ts',
      'application/commands/technician-commands.ts',
      'infrastructure/repositories/work-order-repository.ts',
      'infrastructure/repositories/work-order-rows.ts',
    ];
    for (const path of priced) {
      const source = code(`${root}${path}`);
      expect(source, path).not.toMatch(/estimate|diagnos|preliminary|@fixora\/domain-/i);
    }
  });

  test('no rule reaches the environment, a global or a clock', () => {
    for (const path of machineSources) {
      expect(code(path), path).not.toMatch(ENVIRONMENT_WORDS);
      expect(code(path), path).not.toMatch(/Date\.now|new Date\(/);
    }
  });
});

describe('the scanners themselves (plants a scan must catch)', () => {
  test('state, money and environment plants', () => {
    for (const plant of [
      "x.state = 'CLOSED'",
      "{ state: 'CANCELLED' }",
      "{ status : 'APPROVED' }",
      "{ processingStatus: 'UPLOADED' }",
    ]) {
      expect(plant).toMatch(literal);
    }
    for (const plant of ['amountMinor', 'amount', 'fee', 'paymentId', 'estimate', 'currency']) {
      expect(plant).toMatch(MONEY_WORDS);
    }
    for (const plant of ['priceCents', 'ScopePrice']) expect(plant).toMatch(PRICE_WORDS);
    for (const plant of ['process.env.X', 'globalThis.x']) expect(plant).toMatch(ENVIRONMENT_WORDS);
    expect(stripComments("/* note */ const x = { state: 'CLOSED' };")).toMatch(literal);
  });
});
