import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { PAYMENT_STATES, PAYOUT_STATES } from '../value-objects/vocabulary.js';
import { workOrderStates } from './spec-states.test-support.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Source scans that hold the shape of the rules (FIX-COM-003 plan sections 4 and 6, the FIX-SVC-003
 * pattern): a payment or payout state is never set outside an operation, the rules reach nothing
 * outside the domain, and no rule names a work-order state (invariant 4). Lexical scans, not proof:
 * the real guard is that the repositories are domain-private, so only the rules' outputs reach them.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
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

const MONEY_STATES = [...new Set([...PAYMENT_STATES, ...PAYOUT_STATES])];
const literal = new RegExp(
  `\\bstate\\b['"\\]]*\\s*[:=]\\s*['"\`](${MONEY_STATES.join('|')})['"\`]`,
);

/** Work-order states that are not also Commerce words (`CREATED` and `COMPLETED` are shared). */
const COMMERCE_WORDS = new Set<string>([
  ...MONEY_STATES,
  'COMPLETED',
  'REQUESTED',
  'OPENED',
  'RESOLVED',
]);
const SERVICE_ONLY_STATES = workOrderStates().filter((s) => !COMMERCE_WORDS.has(s));
const serviceState = new RegExp(
  `['"\`](${SERVICE_ONLY_STATES.join('|')})['"\`]|WorkOrderState|workOrder\\.state`,
);

describe('the rules are the only code that picks a payment or payout state', () => {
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
    expect(machineSources.length).toBeGreaterThanOrEqual(4);
    for (const path of machineSources) {
      if (path.endsWith('/transitions.ts')) continue;
      expect(code(path), path).not.toMatch(literal);
    }
  });
});

/** Review M3 (decision D-21): only the operations mint a change; the test helper never ships. */
const MINT = /\bmintChange\b/;
const TEST_MINT = /minted\.test-support|\btestChange\b/;

describe('only the operations mint a change, and the saves take only a minted one (D-21)', () => {
  const production = [...sources('domain'), ...sources('contracts'), ...sources('infrastructure')];

  test('no production source names mintChange except the operations and changes.ts', () => {
    const allowed = /\/state-machines\/(changes|payment-operations|payout-operations)\.ts$/;
    expect(production.filter((p) => allowed.test(p))).toHaveLength(3);
    for (const path of production) {
      if (allowed.test(path)) continue;
      expect(text(path), path).not.toMatch(MINT);
    }
  });

  test('no production source names the test-only minting helper, by any import syntax', () => {
    for (const path of production) expect(code(path), path).not.toMatch(TEST_MINT);
  });

  test('savePayment and savePayout check the minted change and the from-state', () => {
    for (const name of ['payment-repository.ts', 'payout-repository.ts']) {
      const repository = text(`${root}infrastructure/repositories/${name}`);
      expect(repository, name).toMatch(/isMintedChange\(next\)/);
      expect(repository, name).toMatch(/AND version = \$4 AND state = \$5 RETURNING version/);
    }
  });

  test('the scans catch their plants', () => {
    for (const plant of [
      "import { testChange } from '../minted.test-support.js';",
      "const m = await import('./minted.test-support.js');",
      "export * from './minted.test-support.js';",
      'testChange({})',
    ]) {
      expect(plant).toMatch(TEST_MINT);
    }
    expect("import { mintChange } from './changes.js';").toMatch(MINT);
  });
});

describe('the rules stay inside the domain', () => {
  // FIX-COM-006 (plan D-8): and the payments port's root entry, whose minted facts the rules accept
  test('they import only own modules, @fixora/money, @fixora/platform-errors and the pure @fixora/platform-payments/facts entry', () => {
    for (const path of machineSources) {
      for (const match of text(path).matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1] ?? '';
        expect(
          specifier.startsWith('.') ||
            specifier === '@fixora/money' ||
            specifier === '@fixora/platform-errors' ||
            specifier === '@fixora/platform-payments/facts',
          `${path}: ${specifier}`,
        ).toBe(true);
      }
    }
  });

  test('no production source names the payments test-only entry or its fact builder', () => {
    const production = [
      ...sources('domain'),
      ...sources('contracts'),
      ...sources('infrastructure'),
    ];
    for (const path of production) {
      expect(code(path), path).not.toMatch(/platform-payments\/testing|\btestPaymentFact\b/);
    }
  });

  test('invariant 4: no rule names a work-order state, a work-order state type or reads one', () => {
    expect(SERVICE_ONLY_STATES).toContain('IN_PROGRESS');
    expect(SERVICE_ONLY_STATES).toContain('CUSTOMER_REVIEW');
    for (const path of machineSources) expect(code(path), path).not.toMatch(serviceState);
  });

  test('no rule reaches the environment, a global or a clock', () => {
    for (const path of machineSources) {
      expect(code(path), path).not.toMatch(ENVIRONMENT_WORDS);
      expect(code(path), path).not.toMatch(/Date\.now|new Date\(/);
    }
  });

  test('no rule does arithmetic on a minor-unit count itself: amounts go through @fixora/money', () => {
    for (const path of machineSources) {
      expect(code(path), path).not.toMatch(
        /amountMinor\s*[-+*/<>]|[-+*/<>]=?\s*\w+\.amountMinor|\d+n\b/,
      );
    }
  });
});

describe('the scanners themselves (plants a scan must catch)', () => {
  test('state, service, money and environment plants', () => {
    for (const plant of ["x.state = 'CAPTURED'", "{ state: 'PAID' }", "{ state : 'HOLD' }"]) {
      expect(plant).toMatch(literal);
    }
    for (const plant of ["'IN_PROGRESS'", 'WorkOrderState', 'workOrder.state'])
      expect(plant).toMatch(serviceState);
    for (const plant of ['a.amountMinor > 0n', 'x <= p.amountMinor', '100n']) {
      expect(plant).toMatch(/amountMinor\s*[-+*/<>]|[-+*/<>]=?\s*\w+\.amountMinor|\d+n\b/);
    }
    for (const plant of ['process.env.X', 'globalThis.x']) expect(plant).toMatch(ENVIRONMENT_WORDS);
    expect(stripComments("/* note */ const x = { state: 'PAID' };")).toMatch(literal);
  });
});
