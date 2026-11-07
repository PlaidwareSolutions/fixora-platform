import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-007 source scans: the client holds no result wording (every sentence is the server's),
 * has no code path for a price or a range, renders no raw code, number or source type, opens no
 * stream, stores nothing, and writes no case content to a log or a report.
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/result'),
  resolve(SRC, 'components/result'),
  resolve(SRC, 'app/diagnose/result'),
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

describe('FIX-HO-007 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(7);
  });

  it('writes no sentence that states a price, a hazard, a time, an assessment or a promise', () => {
    const words =
      /\b(price|cost|estimate|quote|dollar|fee|free|diy|yourself|safe|safely|danger|hazard|emergency|evacuate|call|within|minutes?|hours?|days?|soon|shortly|checked|assessed|verified|confirmed|guarantee|sure|certain|likely|probably|urgent)\b|[$€£%]|\d/i;
    // sentences only: quoted text with a space in it, and the text between JSX tags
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
    expect(seen).toContain('This does not look right');
    expect(seen).toContain('See progress');
    expect(seen).toContain('Add more evidence');
  });

  it('has no code path for a price, a range, a currency or a number format', () => {
    for (const file of files) {
      expect(
        /\bprice|\bestimate|\bquote\b|\bcost\b|currency|dollar|NumberFormat|toFixed|toLocaleString\(|Math\.round/i.test(
          code(file),
        ),
        file,
      ).toBe(false);
    }
  });

  it('renders no raw code, no source type, no numeric confidence and no scope version', () => {
    for (const file of files.filter((f) => f.endsWith('.tsx'))) {
      expect(
        /recommendation_code|source_type|\.confidence\b|scope_version|\.recommendations\[/.test(
          code(file),
        ),
        file,
      ).toBe(false);
    }
  });

  it('offers no booking, close or do-it-yourself action', () => {
    for (const file of files) {
      expect(
        /closeDiagnosticCase|closeCase|\bbook(ing)?Action|diy|repair/i.test(code(file)),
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
      // one revalidation timer, in the hook only, at the shared engineering setting (M3)
      if (!file.endsWith('use-result.ts')) {
        expect(/setTimeout|setInterval/.test(text), `${file}: no timer outside the hook`).toBe(
          false,
        );
      }
    }
  });

  it('puts no case id, code or wording into a report', () => {
    const reports = files.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/reporter\.report\(\{([\s\S]*?)\}\)/g)].map(
        (m) => m[1] ?? '',
      ),
    );
    expect(reports).toHaveLength(3);
    for (const body of reports) {
      expect(body).toMatch(/kind: 'funnel'/);
      expect(body).toMatch(/state: (kind|choice|kind === 'ready' \? 'standing' : 'stop')/);
      expect(
        /caseId|diagnostic_case_id|notice|presentation|text|code|window\.location\.(search|href)/.test(
          body.replace(/route: window\.location\.pathname/, ''),
        ),
      ).toBe(false);
    }
  });

  it('decides from the derived step and the response only, never from the raw status', () => {
    for (const file of files) {
      expect(
        /latest_analysis_outcome|review_status|\.status\.status\b|\bstatus ===/.test(code(file)),
        file,
      ).toBe(false);
    }
  });
});
