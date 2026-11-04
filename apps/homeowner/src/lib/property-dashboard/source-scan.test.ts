import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** AC-10 (no warranty or document claim) and AC-05 (no zone literal) as source scans. */
const TOKENS = ['warranty', 'coverage', 'document', 'manual', 'photo'] as const;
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

  it('shows no warranty, coverage, document, manual or photo wording (AC-10)', () => {
    for (const file of files) {
      // the contract's enumerated source type DOCUMENT_EXTRACTED is a key, not wording shown to the person
      const text = readFileSync(file, 'utf8')
        .replaceAll('DOCUMENT_EXTRACTED', '')
        // the browser global (`document.addEventListener`) is code, not wording
        .replace(/\bdocument\.(?=[a-z])/g, '')
        .toLowerCase();
      for (const token of TOKENS) expect(text.includes(token), `${file}: ${token}`).toBe(false);
    }
  });

  it('holds no time zone literal (AC-05)', () => {
    for (const file of files) expect(ZONE.test(readFileSync(file, 'utf8')), file).toBe(false);
  });
});
