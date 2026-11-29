import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { APPROVED_LIST, RECORD_ROOTS, sources, violations } from './wording-scan.test-support';

/**
 * FIX-HO-016 source scans over the record roots: the approved-wording scan (D-3, AC-1); the lists
 * are read only in `load.ts` and written only in `send.ts` (D-6, D-12); nothing is stored on the
 * device (D-15); no entered date is parsed (D-5); the screen sends only through `sendOnce` over one
 * guard (D-11).
 */
const files = RECORD_ROOTS.flatMap(sources);
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
const named = (suffix: string) => files.filter((f) => f.endsWith(suffix));

describe('FIX-HO-016 source scans', () => {
  it('finds the modules it is meant to scan, the approved list among them', () => {
    expect(files.length).toBeGreaterThanOrEqual(12);
    expect(files).toContain(APPROVED_LIST);
  });

  it('AC-1: no coverage, claim, insurance, expiry, due or reminder wording; warranty only in the approved list; never "you entered"', () => {
    expect(violations(files, true)).toEqual([]);
  });

  it('reads the lists only in load.ts and writes only in send.ts', () => {
    for (const f of files) {
      const t = code(f);
      if (!f.endsWith('lib/records/load.ts')) {
        expect(t, f).not.toMatch(/'listWarranties'|'listMaintenanceRecords'/);
      }
      if (!f.endsWith('lib/records/send.ts')) {
        expect(t, f).not.toMatch(
          /'recordWarranty'|'correctWarranty'|'recordMaintenanceCompletion'|'correctMaintenanceRecord'/,
        );
      }
    }
    expect(named('lib/records/load.ts')).toHaveLength(1);
    expect(named('lib/records/send.ts')).toHaveLength(1);
  });

  it('stores nothing on the device and caches nothing', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /localStorage|sessionStorage|indexedDB|caches\.|document\.cookie|serviceWorker/,
      );
    }
  });

  it('parses no entered date: the dates are shown as returned', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /new Date\(|Date\.parse\((?!recordedAt)|toLocaleDateString|Intl\.DateTimeFormat/,
      );
    }
  });

  it('the screen sends only through sendOnce over ONE guard kept per section', () => {
    const screen = code(named('components/records/records-screen.tsx')[0] ?? '');
    expect(screen.match(/useRef\(createInFlight\(\)\)/g)).toHaveLength(1);
    expect(screen).toMatch(/sendOnce\(\s*guard\.current,/);
    expect(screen.match(/sendAction\(/g)).toHaveLength(1);
  });
});
