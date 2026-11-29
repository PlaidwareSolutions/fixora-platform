import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { identifierViolations, violations } from './wording-scan.test-support';

/** The scanner itself (review M-2): each reviewer example must be found; real keys must not. */
const dir = mkdtempSync(join(tmpdir(), 'ho016-scan-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const file = (name: string, body: string): string => {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
};

describe('FIX-HO-016 review M-2: no lowercase word escapes the scan in JSX', () => {
  it('JSX text, a shown attribute and a literal inside a JSX expression are read', () => {
    const cases = [
      'export const A = () => <dl><dt>coverage</dt></dl>;',
      'export const B = () => <dd>expired</dd>;',
      "export const C = (x: boolean) => <p title={x ? 'overdue' : 'ok'}>a</p>;",
      "export const D = (x: boolean) => <p>{x ? 'claim' : 'ok'}</p>;",
      'export const E = () => <img alt="insured" />;',
    ];
    cases.forEach((body, n) => {
      expect(violations([file(`case-${String(n)}.tsx`, body)], true), body).not.toEqual([]);
    });
  });

  it('a hidden attribute is held to rule (a) too', () => {
    expect(
      violations([file('hidden.tsx', 'export const H = () => <p data-x="due">a</p>;')], true),
    ).not.toEqual([]);
  });

  it('only the named keys are allowed, only as plain literals outside JSX', () => {
    expect(violations([file('key.ts', "export const S = 'session_expired';")], true)).toEqual([]);
    expect(violations([file('other.ts', "export const S = 'coverage_state';")], true)).not.toEqual(
      [],
    );
    expect(
      violations([file('key-jsx.tsx', "export const K = () => <p>{'session_expired'}</p>;")], true),
    ).not.toEqual([]);
  });

  it('the record kind as a plain key is not wording; "warranty" shown in JSX is', () => {
    expect(violations([file('kind.ts', "export const K = 'warranty';")], true)).toEqual([]);
    expect(
      violations([file('kind-jsx.tsx', 'export const K = () => <p>warranty</p>;')], true),
    ).not.toEqual([]);
  });

  it('the raw-token scan finds coverage and expiry identifiers', () => {
    expect(
      identifierViolations([
        file('ids.ts', 'export const coverageState = 1; export const warrantyExpiry = 2;'),
      ]).map((v) => v.text),
    ).toEqual(['coverageState', 'warrantyExpiry']);
    expect(identifierViolations([file('ok.ts', 'export const expiredLoad = 1;')])).toEqual([]);
  });
});
