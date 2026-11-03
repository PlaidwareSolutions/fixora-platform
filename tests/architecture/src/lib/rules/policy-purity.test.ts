import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  LIBRARY_PRESET,
  makeFixture,
  packageJson,
  removeFixture,
  tsconfigJson,
} from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { policyPurityRule } from './policy-purity.js';

/** ARCH_POLICY_PURITY (FIX-RISK-002 D15, AC-14; ADR-0010 PE-23). */
const POLICY = 'domains/alpha/src/policies/sample-limit.ts';

/** The two packages a policy module may import, in fixture form. */
const POLICY_PACKAGES = {
  'platform/policy/package.json': packageJson('@fixora/platform-policy', {
    exports: { '.': './dist/index.js', './testing': './dist/testing.js' },
  }),
  'platform/policy/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
  'platform/policy/src/index.ts': 'export const definePolicy = (input: unknown) => input;\n',
  'platform/policy/src/testing.ts': 'export const fake = 1;\n',
  'packages/shared-types/package.json': packageJson('@fixora/shared-types', {
    exports: { '.': './dist/index.js' },
  }),
  'packages/shared-types/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
  'packages/shared-types/src/index.ts':
    'export const isRecord = (value: unknown) => value !== null;\n',
};

const roots: string[] = [];
const run = (files: Record<string, string>): string[] => {
  const root = makeFixture({ ...POLICY_PACKAGES, ...files });
  roots.push(root);
  return policyPurityRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const REFERENCE = (line: number, found: string, path = POLICY): string =>
  `ARCH_POLICY_PURITY [${path}:${String(line)}]: a policy module references ${found}; a policy is a pure function of its context snapshot and version values and reads no clock, randomness, crypto, timer or process (ADR-0010 PE-23)`;
const IMPORT = (line: number, specifier: string, path = POLICY): string =>
  `ARCH_POLICY_PURITY [${path}:${String(line)}] ${JSON.stringify(specifier)}: a policy module imports only @fixora/platform-policy and @fixora/shared-types (root entries) and sibling modules in its policies/ directory (ADR-0010 PE-23)`;

const PURE = [
  "import { definePolicy } from '@fixora/platform-policy';",
  "import { isRecord } from '@fixora/shared-types';",
  "import { limitOf } from './sample-helper.js';",
  'export const samplePolicy = definePolicy({',
  "  name: 'alpha.sample-limit',",
  '  evaluate: (context: unknown, values: { readonly process: number; readonly date: string }) => {',
  '    const input = { process: values.process, Date: values.date };',
  "    return isRecord(context) && input.process < limitOf(context) ? 'allow' : 'deny';",
  '  },',
  '});',
  '',
].join('\n');

describe('ARCH_POLICY_PURITY', () => {
  test('the clean fixture without a policies/ directory passes (vacuous, as the repository in Wave 1)', () => {
    expect(run({})).toEqual([]);
  });

  test('a pure module importing the two packages and a sibling passes; names used as keys or members pass', () => {
    expect(
      run({
        [POLICY]: PURE,
        'domains/alpha/src/policies/sample-helper.ts':
          'export const limitOf = (context: object): number => Object.keys(context).length;\n',
      }),
    ).toEqual([]);
  });

  test('each forbidden reference is reported on its line', () => {
    expect(
      run({
        [POLICY]: [
          'export const a = new Date();',
          'export const b = Date.now();',
          'export const c = Math.random();',
          'export const d = crypto.randomUUID();',
          'export const e = performance.now();',
          'export const f = process.env;',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      REFERENCE(1, 'Date'),
      REFERENCE(2, 'Date'),
      REFERENCE(3, 'Math.random'),
      REFERENCE(4, 'crypto'),
      REFERENCE(5, 'performance'),
      REFERENCE(6, 'process'),
    ]);
  });

  test('global-object, element-access and destructuring forms are reported', () => {
    expect(
      run({
        [POLICY]: [
          'export const a = globalThis.Date;',
          "export const b = globalThis['process'];",
          "export const c = Math['random']();",
          'export const d = globalThis.Math.random();',
          'const { random } = Math;',
          'export const e = random;',
          'const key = String(1);',
          'export const f = globalThis[key];',
          'export const g = (at: Date) => at;',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      REFERENCE(1, 'globalThis.Date'),
      REFERENCE(2, 'globalThis["process"]'),
      REFERENCE(3, 'Math.random'),
      REFERENCE(4, 'Math.random'),
      REFERENCE(5, 'Math.random'),
      REFERENCE(8, 'globalThis[<computed>] (cannot be checked)'),
      REFERENCE(9, 'Date'),
    ]);
  });

  test('a built-in, another package, a /testing entry and a module outside policies/ are each reported', () => {
    expect(
      run({
        [POLICY]: [
          "import { readFileSync } from 'node:fs';",
          "import { audit } from '@fixora/platform-audit';",
          "import { fake } from '@fixora/platform-policy/testing';",
          "import { thing } from '../domain/entities/thing.js';",
          "import type { Other } from 'zod';",
          'export const all = [readFileSync, audit, fake, thing];',
          'export type X = Other;',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      IMPORT(1, 'node:fs'),
      IMPORT(2, '@fixora/platform-audit'),
      IMPORT(3, '@fixora/platform-policy/testing'),
      IMPORT(4, '../domain/entities/thing.js'),
      IMPORT(5, 'zod'),
    ]);
  });

  test('test files under policies/ and modules outside policies/ are not checked', () => {
    expect(
      run({
        'domains/alpha/src/policies/sample-limit.test.ts':
          "import { readFileSync } from 'node:fs';\nexport const now = [Date.now(), readFileSync];\n",
        'domains/alpha/src/policies/fixtures.test-support.ts': 'export const at = new Date();\n',
        'domains/alpha/src/domain/entities/clock.ts': 'export const at = new Date();\n',
      }),
    ).toEqual([]);
  });
});
