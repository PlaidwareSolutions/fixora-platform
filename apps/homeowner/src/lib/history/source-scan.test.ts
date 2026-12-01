import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { shownText, sources } from '../records/wording-scan.test-support';

/**
 * FIX-HO-015 source scans over the history roots (plan D-11, D-15; AC-3): each module is parsed with
 * the TypeScript compiler (the FIX-HO-016 scanner) and its shown text (string literals, template
 * parts, JSX text, shown attributes) and its identifiers are read. No price, estimate or payment
 * word or name appears (W7-C10; OD-W2-06), nor a photo or evidence word (OD-W7-09 placeholder); the
 * history is read only in `load.ts`; nothing is stored on the device (OD-W7-20 placeholder B).
 */
const SRC = resolve(import.meta.dirname, '../..');
const HISTORY_ROOTS = [
  resolve(SRC, 'lib/history'),
  resolve(SRC, 'components/history'),
  resolve(SRC, 'app/history'),
];
const files = HISTORY_ROOTS.flatMap(sources);
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

/** AC-3: money words, as shown text and as names (a key's separators read as spaces). */
const MONEY: readonly RegExp[] = [
  /pric/i,
  /estimat/i,
  /\bpay/i,
  /payment/i,
  /\bpaid\b/i,
  /\bcosts?\b/i,
  /\bfees?\b/i,
  /invoice/i,
  /\bamounts?\b/i,
  /currenc/i,
  /\bcharge/i,
  /\bbill/i,
  /refund/i,
  /\$|USD|€|£/,
];
/** OD-W7-09 placeholder: no evidence is shown. */
const EVIDENCE: readonly RegExp[] = [/photo/i, /evidence/i, /\bimages?\b/i, /video/i];
const NAME_TOKENS = /price|estimate|payment|invoice|amount|currency|photo|evidence/i;

describe('FIX-HO-015 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const name of [
      'lib/history/words.ts',
      'lib/history/read.ts',
      'lib/history/load.ts',
      'components/history/history-view.tsx',
      'components/history/history-screen.tsx',
      'app/history/page.tsx',
    ]) {
      expect(
        files.some((f) => f.endsWith(name)),
        name,
      ).toBe(true);
    }
  });

  it('AC-3: no price, estimate or payment text, and no photo or evidence text, in any shown string', () => {
    const found: string[] = [];
    for (const file of files) {
      const { shown, hidden } = shownText(file);
      for (const text of [...shown.map((s) => s.text), ...hidden]) {
        const words = text.replace(/[_-]/g, ' ');
        if ([...MONEY, ...EVIDENCE].some((pattern) => pattern.test(words))) {
          found.push(`${file}: ${text}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('AC-3: no price, estimate, payment or evidence name (identifier) in the history modules', () => {
    const found: string[] = [];
    for (const file of files) {
      for (const name of shownText(file).identifiers) {
        if (NAME_TOKENS.test(name)) found.push(`${file}: ${name}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('D-11: reads the history only in load.ts', () => {
    for (const f of files) {
      if (!f.endsWith('lib/history/load.ts')) {
        expect(code(f), f).not.toMatch(/'listServiceHistory'/);
      }
    }
    expect(code(files.find((f) => f.endsWith('lib/history/load.ts')) ?? '')).toMatch(
      /'listServiceHistory'/,
    );
  });

  it('D-11: stores nothing on the device and caches nothing (OD-W7-20 placeholder B)', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /localStorage|sessionStorage|indexedDB|caches\.|document\.cookie|serviceWorker/,
      );
    }
  });

  it('D-12: the screen sends nothing: no write operation and no idempotency key', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(/method:\s*'POST'|useCommandBook|submitCommand|sendOnce/);
    }
  });
});
