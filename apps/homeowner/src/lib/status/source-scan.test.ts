import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-006 source scans: the client holds no step wording (every sentence is the server's), reads
 * the derived step and nothing under it, opens no stream, stores nothing, and writes no case
 * content to a log.
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/status'),
  resolve(SRC, 'components/status'),
  resolve(SRC, 'app/diagnose/status'),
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

const files = roots.flatMap(sources);
/** Code and strings only: a comment may name a word to say the client does not write it. */
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

describe('FIX-HO-006 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(7);
  });

  it('writes no sentence about what is happening to a case, a person, a result or a time', () => {
    const words =
      /\b(analys|review|diagnos|result|estimate|assess|being looked|working on|within|minutes?|hours?|days?|soon|shortly|safe|danger|stopp?ed)/i;
    // sentences only: quoted text with a space in it, and the text between JSX tags; identifiers,
    // paths and the step keys of the contract (WAITING_FOR_PERSON) are not prose
    const prose = (file: string): string[] => {
      const text = code(file);
      const quoted = [...text.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map(
        (m) => m[2] ?? '',
      );
      const jsx = [...text.matchAll(/>([^<>{}]+)</g)].map((m) => m[1] ?? '');
      return [...quoted.filter((q) => /\s/.test(q)), ...jsx].filter((t) => /[A-Za-z]/.test(t));
    };
    for (const file of files) {
      for (const sentence of prose(file))
        expect(words.test(sentence), `${file}: ${sentence}`).toBe(false);
    }
    // the scan can fail: it does see the chrome sentences of the views
    const seen = files.flatMap(prose).join('|');
    expect(seen).toContain('This may be out of date.');
    expect(seen).toContain('Get help');
  });

  it('decides from the derived step only, never from the raw status or an internal outcome', () => {
    for (const file of files) {
      expect(
        /latest_analysis_outcome|review_status|\.status\b|\bstatus ===/.test(code(file)),
        file,
      ).toBe(false);
    }
  });

  it('opens no stream, makes no call outside the generated client and stores nothing', () => {
    for (const file of files) {
      const text = code(file);
      expect(
        /EventSource|text\/event-stream|WebSocket|\bfetch\(|XMLHttpRequest/.test(text),
        file,
      ).toBe(false);
      expect(
        /localStorage|sessionStorage|indexedDB|document\.cookie|caches\./.test(text),
        file,
      ).toBe(false);
      expect(/console\.|\.sendBeacon/.test(text), file).toBe(false);
    }
  });

  it('puts no case id or wording into a report', () => {
    const hook = readFileSync(join(SRC, 'lib/status/use-status.ts'), 'utf8');
    const reports = [...hook.matchAll(/reporter\.report\(\{([\s\S]*?)\}\)/g)].map(
      (m) => m[1] ?? '',
    );
    expect(reports).toHaveLength(2);
    for (const body of reports) {
      expect(body).toMatch(/kind: 'funnel'/);
      expect(body).toMatch(/state: state\.data\.current\.step/);
      expect(
        /caseId|diagnostic_case_id|notice|safety|window\.location\.(search|href)/.test(body),
      ).toBe(false);
    }
  });
});
