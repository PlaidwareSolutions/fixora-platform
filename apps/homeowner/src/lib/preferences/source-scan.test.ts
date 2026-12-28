import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-017 Part 2 source scans over the lane's own roots: the choices are read only through
 * `load.ts` and changed only through `change.ts` (D-19, D-21); no channel or topic list is held to
 * decide what is shown (D-14, D-19: names only, in `words.ts`); nothing is stored on the device
 * (D-24); nothing claims a topic cannot be switched off (D-17); the screen sends only through the
 * guarded action over ONE guard kept for the screen.
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/preferences'),
  resolve(SRC, 'components/preferences'),
  resolve(SRC, 'app/account/preferences'),
];
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test(?:-support)?\.tsx?$/.test(e.name) ? [full] : [];
  });
}
const files = roots.flatMap(sources);
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const named = (suffix: string) => files.filter((f) => f.endsWith(suffix));

describe('FIX-HO-017 Part 2 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
  });

  it('reads the choices only in load.ts and changes them only in change.ts', () => {
    for (const f of files) {
      const t = code(f);
      if (!f.endsWith('lib/preferences/load.ts')) {
        expect(t, f).not.toMatch(/'getCommunicationPreferences'/);
      }
      if (!f.endsWith('lib/preferences/change.ts')) {
        expect(t, f).not.toMatch(/'updateCommunicationPreference'/);
      }
    }
    expect(named('lib/preferences/load.ts')).toHaveLength(1);
    expect(named('lib/preferences/change.ts')).toHaveLength(1);
  });

  it('holds no channel or topic list that decides what is shown: the tokens appear only as names in words.ts', () => {
    for (const f of files) {
      if (f.endsWith('lib/preferences/words.ts')) continue;
      expect(code(f), f).not.toMatch(
        /'in_app'|'email'|'sms'|'push'|'marketing'|'service_updates'|'account_notices'/,
      );
    }
    // the stored rows are never read: they hold channels that are not switched on
    for (const f of files) expect(code(f), f).not.toMatch(/'preferences'|\.preferences\b/);
  });

  it('stores nothing on the device and caches nothing', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /localStorage|sessionStorage|indexedDB|caches\.|document\.cookie|serviceWorker/,
      );
    }
  });

  it('D-17: never claims a topic cannot be switched off', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /cannot be (turned|switched) off|can't be (turned|switched) off|always on|required notice|essential/i,
      );
    }
  });

  it('review NIT-1 (D-23): no consequence sentence of the kind counsel decides', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /send them later|not deliver(ed)? (these|them) later|while it is off/i,
      );
    }
  });

  it('the screen sends only through changeOnce over ONE guard kept for the screen', () => {
    const screen = code(named('components/preferences/preferences-screen.tsx')[0] ?? '');
    expect(screen.match(/useRef\(createInFlight\(\)\)/g)).toHaveLength(1);
    expect(screen).toMatch(/changeOnce\(\s*guard\.current,/);
    expect(screen.match(/sendChange\(/g)).toHaveLength(1);
    // whether a press is sent once more is decided in one place (change.ts)
    expect(screen).toMatch(/pressChange\(/);
    expect(screen).not.toMatch(/replayed/);
    expect(screen).not.toMatch(/createInFlight\(\)(?!\))/);
  });
});
