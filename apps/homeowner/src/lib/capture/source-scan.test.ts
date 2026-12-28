import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-005 source scans: the only module that opens a connection to storage is the uploader, every
 * server call is a named operation of `@fixora/api-client`, nothing is stored in the browser, and no
 * module logs or reports anything but names and closed reasons (AC-07).
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [resolve(SRC, 'lib/capture'), resolve(SRC, 'components/capture')];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const files = roots.flatMap(sources);
const text = (file: string): string => readFileSync(file, 'utf8');
const code = (file: string): string =>
  text(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('FIX-HO-005 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it('only the uploader opens a connection to storage, and no module uses fetch, beacons or sockets', () => {
    const openers = files.filter((file) => code(file).includes('XMLHttpRequest'));
    expect(openers.map((file) => file.slice(SRC.length))).toEqual(['/lib/capture/uploader.ts']);
    for (const file of files) {
      expect(/\bfetch\(|axios|sendBeacon|WebSocket|EventSource/.test(code(file)), file).toBe(false);
    }
  });

  it('every server call is one of the named operations', () => {
    const calls = files.flatMap((file) =>
      [...text(file).matchAll(/\.call\(\s*'([A-Za-z]+)'/g)].map((m) => m[1]),
    );
    expect(new Set(calls)).toEqual(
      new Set([
        'grantConsent',
        'withdrawConsent',
        'recordIntakeAnswer',
        'abandonMediaUpload',
        'submitDiagnosticCase',
        'getDiagnosticCase',
        'requestMediaUpload',
        'confirmMediaUpload',
        'getCaptureRequirements',
        'getIntakeQuestions',
        'getEffectiveConsent',
      ]),
    );
  });

  it('nothing is logged, stored in the browser, or kept in a cookie', () => {
    for (const file of files) {
      expect(
        /console\.|localStorage|sessionStorage|indexedDB|document\.cookie|caches\b/.test(
          code(file),
        ),
        file,
      ).toBe(false);
    }
  });

  it('only the preview module makes an address of a file in memory, and it drops every one', () => {
    const makers = files.filter((file) => code(file).includes('createObjectURL'));
    expect(makers.map((file) => file.slice(SRC.length))).toEqual(['/lib/capture/preview.ts']);
    const preview = code(makers[0] ?? '');
    expect(preview.match(/createObjectURL/g)).toHaveLength(1);
    expect(preview.match(/revokeObjectURL/g)).toHaveLength(1);
  });

  it('no module puts a link, a key or a file name into a report', () => {
    for (const file of files) {
      const reports = [...code(file).matchAll(/report\(\{[\s\S]*?\}\)/g)].map((m) => m[0]);
      for (const report of reports) {
        expect(
          /url|link|key|name:\s*(item|file|blob)|\.name\b/i.test(
            report.replace(/\bname:\s*'[a-z_]+'/, ''),
          ),
          file,
        ).toBe(false);
      }
    }
  });
});
