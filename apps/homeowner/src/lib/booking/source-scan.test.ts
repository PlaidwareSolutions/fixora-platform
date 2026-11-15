import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** FIX-HO-008 source scans: no price or payment code or wording, no cancel, no storage, no raw spread of a response. */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/booking'),
  resolve(SRC, 'components/booking'),
  resolve(SRC, 'app/diagnose/book'),
  resolve(SRC, 'app/diagnose/request'),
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

describe('FIX-HO-008 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
  });
  it('writes no price, estimate or payment word and no currency sign', () => {
    const words =
      /\b(price|prices|cost|costs|estimate|quote|dollar|dollars|pay|payment|fee|fees|charge|deposit|free|billed|invoice|refund)\b|[$€£]/i;
    for (const f of files) {
      for (const m of code(f).matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1|>([^<>{}]+)</g)) {
        const text = (m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '');
        if (!/[A-Za-z]\s+[A-Za-z]/.test(text) && !/^[A-Za-z]+$/.test(text)) continue;
        // identifiers and codes are not sentences; sentences have a space
        if (/\s/.test(text.trim())) expect(words.test(text), `${f}: ${text}`).toBe(false);
      }
      expect(
        /\bprice|\bestimate|NumberFormat|currency|toFixed|toLocaleString\(/i.test(code(f)),
        f,
      ).toBe(false);
    }
  });
  it('has no cancel control and no call to cancel', () => {
    for (const f of files)
      expect(/cancelServiceRequest|onCancel|Cancel (this|your) request/i.test(code(f)), f).toBe(
        false,
      );
  });
  it('stores nothing, opens no stream and makes no call outside the generated client', () => {
    for (const f of files) {
      const t = code(f);
      expect(/localStorage|sessionStorage|indexedDB|document\.cookie|caches\./.test(t), f).toBe(
        false,
      );
      expect(/EventSource|WebSocket|\bfetch\(|XMLHttpRequest|console\./.test(t), f).toBe(false);
    }
  });
  it('never spreads a server response into the view model or the DOM', () => {
    for (const f of files) {
      expect(
        /\.\.\.(raw|result|answer\.data|data)\b|dangerouslySetInnerHTML|innerHTML/.test(code(f)),
        f,
      ).toBe(false);
    }
  });
  it('puts no id, window, code or wording into a report', () => {
    const reports = files.flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/reporter\.report\(\{([\s\S]*?)\}\)/g)].map(
        (m) => m[1] ?? '',
      ),
    );
    expect(reports).toHaveLength(3);
    for (const body of reports) {
      expect(body).toMatch(/kind: 'funnel'/);
      expect(
        /caseId|requestId|windows|notice|tradeCode|text|window\.location\.(search|href)/.test(
          body.replace(/route: window\.location\.pathname/, ''),
        ),
      ).toBe(false);
    }
  });
  it('sends the trade and urgency the server offered, unchanged', () => {
    const hook = readFileSync(resolve(SRC, 'lib/booking/use-booking.ts'), 'utf8');
    expect(hook).toContain('trade_code: offer.tradeCode');
    expect(hook).toContain('urgency: offer.urgency');
    expect(/urgency: ['"]/.test(hook)).toBe(false);
  });
});
