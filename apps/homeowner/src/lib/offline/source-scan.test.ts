import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-019 plan D-2, D-3 (T-SC-*): only the two approved screens keep a read, and nothing else in
 * the app writes device storage beyond the stores already classified (FIX-HO-018 D7).
 */

const SRC = join(import.meta.dirname, '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.|test-support|test-services/.test(name)
      ? [path]
      : [];
  });
}

function filesMatching(pattern: RegExp): string[] {
  return sources(SRC)
    .filter((file) => pattern.test(readFileSync(file, 'utf8')))
    .map((file) => relative(SRC, file))
    .sort();
}

describe('what may keep data on the device', () => {
  it('T-SC-1 only the property dashboard and the service history keep a read (OD-W7-20 A)', () => {
    expect(filesMatching(/useKeptRead\(|keptPropertySummary|keptServiceHistory/)).toEqual([
      'components/history/history-screen.tsx',
      'components/property/property-screens.tsx',
      'lib/offline/kept-reads.ts',
    ]);
  });

  it('T-SC-2 Cache Storage, localStorage, sessionStorage and IndexedDB are used only by the classified modules', () => {
    expect(filesMatching(/\bcaches\b|localStorage|sessionStorage|indexedDB/)).toEqual([
      'lib/app-context.tsx',
      'lib/offline/kept-reads.ts',
      'lib/pwa/identity.ts',
      'lib/pwa/local-state.ts',
      'lib/pwa/start.ts',
      'lib/pwa/sw-script.ts',
      'lib/pwa/update-controller.ts',
    ]);
    expect(filesMatching(/indexedDB/)).toEqual([]);
  });

  it('T-SC-6 the ops switch of the worker also decides whether a read is kept', () => {
    expect(readFileSync(join(SRC, 'lib/app-context.tsx'), 'utf8')).toMatch(
      /createKeptReads\(\{\s*enabled: SERVICE_WORKER_ENABLED,/,
    );
    expect(filesMatching(/createKeptReads\(/)).toEqual([
      'lib/app-context.tsx',
      'lib/offline/kept-reads.ts',
    ]);
  });

  it('T-SC-3 no screen of the never-cache list or the inbox imports the kept reads', () => {
    const importers = filesMatching(/offline\/kept-reads|offline\/use-kept-read/);
    for (const file of importers) {
      expect(file).not.toMatch(
        /notifications|service-work|booking|capture|privacy|preferences|records|tracking|result/,
      );
    }
  });

  /** The body of a top-level function component, up to the next top-level function. */
  function body(file: string, name: string): string {
    const source = readFileSync(join(SRC, file), 'utf8');
    const start = source.indexOf(`function ${name}(`);
    expect(start, `${file} ${name}`).toBeGreaterThan(-1);
    const next = source.slice(start + 1).search(/\n(export )?function /);
    return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
  }

  it('T-SC-4 both lists of the person homes retain only the listed homes (review M-1)', () => {
    expect(body('components/property/property-screens.tsx', 'PropertyList')).toContain(
      'useRetainKept(state);',
    );
    expect(body('components/history/history-screen.tsx', 'ChooseHome')).toContain(
      'useRetainKept(state);',
    );
  });

  it('T-SC-5 the screen hook decides nothing itself: it calls the tested controller', () => {
    const hook = readFileSync(join(SRC, 'lib/offline/use-kept-read.ts'), 'utf8');
    for (const call of ['loadKept(', 'settleKept(', 'retainListed(']) expect(hook).toContain(call);
    for (const decision of [
      'freshAnswer(',
      'forgetsKept(',
      '.keep(',
      '.forget(',
      '.read(',
      '.retain(',
    ]) {
      expect(hook, decision).not.toContain(decision);
    }
  });
});
