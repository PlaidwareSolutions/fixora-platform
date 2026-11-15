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
    // every string literal and every JSX text node, single words included (fix round m6)
    const words =
      /\b(price|prices|pricing|priced|estimate|estimates|estimated|cost|costs|fee|fees|pay|pays|paying|paid|payment|payments|deposit|deposits|charge|charges|charged|invoice|invoices|quote|quotes|dollar|dollars|free|billed|billing|refund|refunds)\b|[$€£]/i;
    let scanned = 0;
    for (const f of files) {
      const t = code(f);
      for (const m of t.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1|>([^<>{}]+)</g)) {
        const text = (m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '');
        scanned += 1;
        expect(words.test(text), `${f}: ${text}`).toBe(false);
      }
      expect(/NumberFormat|currency|toFixed|toLocaleString\(/i.test(t), f).toBe(false);
    }
    expect(scanned).toBeGreaterThan(50);
  });
  it('the price scan catches a single word and a sentence', () => {
    const words = /\b(free|pay|price)\b/i;
    for (const sample of ['<b>Free</b>', '<button>Pay</button>', "const x = 'Pay';"]) {
      const hit = [...sample.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1|>([^<>{}]+)</g)].some((m) =>
        words.test(m[2] ?? m[3] ?? ''),
      );
      expect(hit, sample).toBe(true);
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
    // the outcome report moved to the tracking screen (FIX-HO-009), which has its own scan
    expect(reports).toHaveLength(2);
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
