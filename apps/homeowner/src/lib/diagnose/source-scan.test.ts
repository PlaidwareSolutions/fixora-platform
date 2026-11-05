import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-004 source scans: AC-04 (no danger, stop or emergency wording or logic lives in the client),
 * AC-06 (no call bypasses `@fixora/api-client`) and AC-08 (no answer in a log).
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/diagnose'),
  resolve(SRC, 'components/diagnose'),
  resolve(SRC, 'app/diagnose'),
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

function allApp(dir: string): string[] {
  return sources(dir);
}

describe('FIX-HO-004 source scans', () => {
  const files = roots.flatMap(sources);
  const text = (file: string): string => readFileSync(file, 'utf8');
  /** Code and strings only: a comment may name danger to say the client does not decide it. */
  const code = (file: string): string =>
    text(file)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');

  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it('AC-04: no emergency, danger or stop wording is written anywhere in the homeowner app', () => {
    const words =
      /\b(emergenc|911|evacuat|gas leak|carbon monoxide|call the fire|danger|hazard|leave the (house|home|building)|turn off the (gas|power|water))/i;
    for (const file of allApp(SRC)) {
      expect(words.test(code(file)), file).toBe(false);
    }
  });

  it('AC-04: the only place a stop view is produced is the outcome module, on the server outcome deny', () => {
    const makers = files.filter((file) => /kind:\s*'stop'/.test(text(file)));
    expect(makers.map((file) => file.slice(SRC.length))).toEqual(['/lib/diagnose/outcome.ts']);
    expect(text(makers[0] ?? '')).toMatch(/outcome === 'deny'/);
  });

  it('AC-06: no module reaches the network except through api.call of @fixora/api-client', () => {
    for (const file of files) {
      const source = text(file);
      expect(
        /\bfetch\(|XMLHttpRequest|axios|sendBeacon|WebSocket|EventSource/.test(source),
        file,
      ).toBe(false);
    }
    const calls = files.flatMap((file) =>
      [...text(file).matchAll(/\.call\(\s*'([A-Za-z]+)'/g)].map((m) => m[1]),
    );
    expect(new Set(calls)).toEqual(
      new Set([
        'createDiagnosticCase',
        'recordIntakeAnswer',
        'submitDiagnosticCase',
        'getDiagnosticCase',
        'getIntakeQuestions',
        'listProperties',
      ]),
    );
  });

  it('AC-08: no module logs, stores or puts an answer in a URL', () => {
    for (const file of files) {
      const source = text(file);
      expect(
        /console\.|localStorage|sessionStorage|indexedDB|document\.cookie/.test(source),
        file,
      ).toBe(false);
    }
  });
});
