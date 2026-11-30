import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * FIX-TECH-015 source scans: the worker and the cache are touched in exactly one browser module,
 * the PWA code names no storage API (device storage only through the stores' own `deviceStorage`),
 * and the app shows no install prompt of its own (OD-TECH-015-01 placeholder).
 */
const SRC = join(__dirname, '../..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}
const files = sources(SRC).map((file) => relative(SRC, file));
const code = (file: string): string =>
  readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

describe('the PWA source scan', () => {
  it('only the browser glue registers the worker or opens the cache storage (T-SC-1)', () => {
    for (const file of files) {
      if (file === join('lib', 'pwa', 'start.ts')) continue;
      expect(code(file), file).not.toMatch(/navigator\.serviceWorker|window\.caches/);
    }
  });

  it('the PWA modules name no storage API and keep nothing of their own on the device (T-SC-2)', () => {
    const pwa = files.filter((file) => /^(lib|components)[/\\]pwa[/\\]/.test(file));
    expect(pwa.length).toBeGreaterThan(5);
    for (const file of pwa) {
      expect(code(file), file).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie/,
      );
    }
  });

  it('shows no install prompt of its own and asks for no notification permission (T-SC-3, OD-TECH-015-01)', () => {
    for (const file of files) {
      expect(code(file), file).not.toMatch(
        /beforeinstallprompt|Notification\.requestPermission|pushManager/,
      );
    }
  });
});
