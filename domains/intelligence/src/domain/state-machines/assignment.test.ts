import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { type Variant, isVariantList, variantFor } from './assignment.js';

/**
 * Invariant 4 (FIX-INT-003 decision D-9; AC-3): the assignment is a deterministic function of the
 * experiment key and version, the subject and the variant list. Proven in this process, in a fresh
 * Node process loading the same source file, against pinned vectors (so a change of algorithm
 * cannot pass silently), and for order independence. The weights are test inputs, not a decided
 * split (G-INT-001-2).
 */

const SOURCE = new URL('./assignment.ts', import.meta.url);
const TWO: readonly Variant[] = [
  { code: 'CONTROL', weight: 1 },
  { code: 'TREATMENT', weight: 1 },
];
const THREE: readonly Variant[] = [
  { code: 'A', weight: 2 },
  { code: 'B', weight: 3 },
  { code: 'C', weight: 5 },
];
const subject = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const SUBJECTS = Array.from({ length: 200 }, (_, n) => subject(n + 1));

/** The variants of every subject, computed in a separate Node process from the same source. */
function inAnotherProcess(key: string, version: number, variants: readonly Variant[]): string[] {
  const script = `
    const { variantFor } = await import(${JSON.stringify(SOURCE.href)});
    const [key, version, subjects, variants] = JSON.parse(process.argv[1]);
    process.stdout.write(JSON.stringify(subjects.map((s) => variantFor(key, version, s, variants))));
  `;
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script, JSON.stringify([key, version, SUBJECTS, variants])],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return JSON.parse(out) as string[];
}

describe('invariant 4: deterministic assignment', () => {
  test('the same subject and version give the same variant, call after call', () => {
    for (const s of SUBJECTS) {
      const first = variantFor('BOOKING_FLOW', 2, s, TWO);
      for (let i = 0; i < 3; i += 1) expect(variantFor('BOOKING_FLOW', 2, s, TWO)).toBe(first);
    }
  });

  test('AC-3: the same subject and version give the same variant across processes', () => {
    expect(fileURLToPath(SOURCE)).toMatch(/assignment\.ts$/);
    for (const [key, version, variants] of [
      ['BOOKING_FLOW', 2, TWO],
      ['CHECKOUT_COPY', 7, THREE],
    ] as const) {
      const here = SUBJECTS.map((s) => variantFor(key, version, s, variants));
      expect(inAnotherProcess(key, version, variants)).toEqual(here);
    }
  });

  test('pinned vectors: the algorithm (SHA-256 of [key, version, subject] modulo the weights) does not drift', () => {
    expect(SUBJECTS.slice(0, 12).map((s) => variantFor('BOOKING_FLOW', 2, s, TWO))).toEqual(
      PINNED_TWO,
    );
    expect(SUBJECTS.slice(0, 12).map((s) => variantFor('CHECKOUT_COPY', 7, s, THREE))).toEqual(
      PINNED_THREE,
    );
  });

  test('the order the variants are listed in does not change any assignment', () => {
    const reversed = [...THREE].reverse();
    const shuffled = [THREE[1], THREE[2], THREE[0]] as Variant[];
    for (const s of SUBJECTS) {
      const expected = variantFor('CHECKOUT_COPY', 7, s, THREE);
      expect(variantFor('CHECKOUT_COPY', 7, s, reversed)).toBe(expected);
      expect(variantFor('CHECKOUT_COPY', 7, s, shuffled)).toBe(expected);
    }
  });

  test('the experiment version is an input: another version reassigns independently', () => {
    const v2 = SUBJECTS.map((s) => variantFor('BOOKING_FLOW', 2, s, TWO));
    const v3 = SUBJECTS.map((s) => variantFor('BOOKING_FLOW', 3, s, TWO));
    expect(v3).not.toEqual(v2);
    const otherKey = SUBJECTS.map((s) => variantFor('BOOKING_FLOW_X', 2, s, TWO));
    expect(otherKey).not.toEqual(v2);
  });

  test('every listed variant is reachable and a sole variant takes everyone', () => {
    const seen = new Set(SUBJECTS.map((s) => variantFor('CHECKOUT_COPY', 7, s, THREE)));
    expect([...seen].sort()).toEqual(['A', 'B', 'C']);
    for (const s of SUBJECTS) {
      expect(variantFor('X', 1, s, [{ code: 'ONLY', weight: 4 }])).toBe('ONLY');
    }
  });

  test('the function takes no clock, randomness or environment (source scan)', () => {
    const text = readFileSync(SOURCE, 'utf8');
    expect(text).not.toMatch(
      /Math\.random|randomUUID|randomBytes|Date\.now|new Date|process\.|globalThis/,
    );
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual(['node:crypto']);
  });

  test('malformed inputs are the caller TypeError; the list check is total', () => {
    expect(() => variantFor('booking', 2, SUBJECTS[0] ?? '', TWO)).toThrow(TypeError);
    expect(() => variantFor('BOOKING_FLOW', 0, SUBJECTS[0] ?? '', TWO)).toThrow(TypeError);
    expect(() => variantFor('BOOKING_FLOW', 2, 'someone', TWO)).toThrow(TypeError);
    expect(() => variantFor('BOOKING_FLOW', 2, SUBJECTS[0] ?? '', [])).toThrow(TypeError);
    expect(isVariantList(TWO)).toBe(true);
    for (const bad of [undefined, null, {}, [], [null], [[]], [{ code: 'A', weight: 1.5 }]]) {
      expect(isVariantList(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

/** Computed once by this rule and checked independently (Python `hashlib`) when the plan was written. */
const PINNED_TWO: readonly string[] = [
  'CONTROL',
  'TREATMENT',
  'TREATMENT',
  'CONTROL',
  'TREATMENT',
  'TREATMENT',
  'CONTROL',
  'TREATMENT',
  'CONTROL',
  'CONTROL',
  'CONTROL',
  'CONTROL',
];
const PINNED_THREE: readonly string[] = [
  'A',
  'C',
  'C',
  'B',
  'B',
  'A',
  'B',
  'C',
  'B',
  'C',
  'C',
  'C',
];
