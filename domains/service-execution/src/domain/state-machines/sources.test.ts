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

/** OD-W5-04: no amount, price or payment exists in Wave 5. */
const MONEY_WORDS = /price|amount|\bfee|\bcost|payment|estimate|currency|\bcents?\b/i;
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

  test('no rule names a price, an amount or a payment (OD-W5-04)', () => {
    for (const path of machineSources) expect(code(path), path).not.toMatch(MONEY_WORDS);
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
    for (const plant of ['priceCents', 'amount', 'fee', 'paymentId', 'estimate']) {
      expect(plant).toMatch(MONEY_WORDS);
    }
    for (const plant of ['process.env.X', 'globalThis.x']) expect(plant).toMatch(ENVIRONMENT_WORDS);
    expect(stripComments("/* note */ const x = { state: 'CLOSED' };")).toMatch(literal);
  });
});
