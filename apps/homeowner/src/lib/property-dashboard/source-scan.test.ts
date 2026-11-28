import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  PROPERTY_ROOTS,
  identifierViolations,
  violations,
} from '../records/wording-scan.test-support';

/**
 * AC-10 (no warranty or document claim) and AC-05 (no zone literal) as source scans. FIX-HO-016
 * plan D-3 replaced the raw-text AC-10 scan by the scan against the approved wording list
 * (`wording-scan.test-support.ts`), never removed: these roots still show no coverage, claim,
 * insurance, document, manual or photo wording, and "warranty" only through the approved list.
 */
const ZONE =
  /\b(?:America|Europe|Asia|Africa|Australia|Pacific|Atlantic|Indian|Antarctica|Arctic|Etc|US)\/[A-Z][A-Za-z_+-]+/;
const roots = [
  resolve(import.meta.dirname),
  resolve(import.meta.dirname, '../../components/property'),
  resolve(import.meta.dirname, '../../app/property'),
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test(?:-support)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}

/**
 * AC-05 is proved here as a SOURCE scan of the modules under test (and by `formatInstant`'s unit test
 * with two fixture zones); the built-bundle check is `scripts/check-homeowner-geography.mjs` (K1).
 */
describe('source scans', () => {
  const files = roots.flatMap(sources);
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('scans the FIX-HO-003 roots, every one of them', () => {
    expect(roots).toEqual(PROPERTY_ROOTS);
  });

  it('shows no coverage, document, manual or photo wording, and warranty only through the approved list (AC-10, FIX-HO-016 D-3)', () => {
    expect(violations(files, false)).toEqual([]);
  });

  it('names no coverage or expiry state in an identifier (review M-2, the raw-token scan)', () => {
    expect(identifierViolations(files)).toEqual([]);
  });

  it('holds no time zone literal (AC-05)', () => {
    for (const file of files) expect(ZONE.test(readFileSync(file, 'utf8')), file).toBe(false);
  });
});
