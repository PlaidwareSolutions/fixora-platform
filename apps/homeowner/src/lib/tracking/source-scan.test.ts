import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Written out here, not imported: a changed sentence must fail this scan (G-HO-009-1). */
const CANCEL_FREE =
  'You can cancel until your technician is on the way, and you are not charged for it.';

/** FIX-HO-009 source scans: no price or payment code or wording, no ETA or position, no storage, no spread of a response. */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [resolve(SRC, 'lib/tracking'), resolve(SRC, 'components/tracking')];
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test(?:-support)?\.tsx?$/.test(e.name) ? [full] : [];
  });
}
const files = roots.flatMap(sources);
/** The same screen's other sources (FIX-HO-010): ETA copy must not creep in beside the tracking roots. */
const etaFiles = [
  ...roots,
  resolve(SRC, 'components/booking'),
  resolve(SRC, 'app/diagnose'),
].flatMap(sources);
// FIX-HO-013 D-1: an import specifier is a module path, not copy (the request page imports the
// payment lane's link, whose words that lane's own scan reads)
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/^import [^;]*? from '[^']*';$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

describe('FIX-HO-009 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(7);
  });
  it('writes no price, estimate or payment word and no currency sign, but for the one sentence that says a cancellation is not charged', () => {
    const words =
      /\b(price|prices|pricing|priced|estimate|estimates|estimated|cost|costs|fee|fees|pay|pays|paying|paid|payment|payments|deposit|deposits|charge|charges|charged|invoice|invoices|quote|quotes|dollar|dollars|free|billed|billing|refund|refunds)\b|[$€£]/i;
    let scanned = 0;
    let free = 0;
    for (const f of files) {
      const t = code(f);
      for (const m of t.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1|>([^<>{}]+)</g)) {
        const text = (m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '');
        scanned += 1;
        // G-HO-009-1: the owner's answer of 2026-12-26, word for word and written once
        if (text === CANCEL_FREE) {
          free += 1;
          continue;
        }
        expect(words.test(text), `${f}: ${text}`).toBe(false);
      }
      expect(/NumberFormat|currency|toFixed|toLocaleString\(/i.test(t), f).toBe(false);
    }
    expect(scanned).toBeGreaterThan(40);
    expect(free).toBe(1);
  });
  it('gives the page the trade the server names, and the focus back to a refused visit once only', () => {
    const screens = code(resolve(SRC, 'components/tracking/tracking-screens.tsx'));
    expect(screens).toMatch(/tradeCode=\{state\.data\.tradeCode\}/);
    expect(screens).toMatch(/onFocusTaken=\{\(\) => \{\s*setBackTo\(undefined\);\s*\}\}/);
  });
  it('has no ETA, no live location and no stream (FIX-HO-010)', () => {
    for (const f of files) {
      const t = code(f);
      expect(
        /\beta\b|latitude|longitude|geolocation|\bposition\b|EventSource|WebSocket/i.test(t),
        f,
      ).toBe(false);
    }
  });
  it('writes no ETA, estimate, countdown or promise of a time in any copy (FIX-HO-010, OD-W4-06)', () => {
    const words =
      /\beta\b|estimated|arrival estimate|arrives? (in|by|at)|will arrive|\bminutes?\b|\bmins?\b|\bsoon\b|\bshortly\b|\bcountdown\b|\bnearby\b|\bmiles?\b|\bmap\b/i;
    for (const f of etaFiles) {
      const t = code(f);
      for (const m of t.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1|>([^<>{}]+)</g))
        expect(words.test((m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '')), `${f}: ${m[0]}`).toBe(
          false,
        );
    }
  });
  it('never calls the ETA read and reads no eta or position field (FIX-HO-010)', () => {
    for (const f of etaFiles) {
      const t = code(f);
      expect(/getTechnicianEta|raw\.eta|\.eta\b|\.position\b|\.technician\b/.test(t), f).toBe(
        false,
      );
    }
  });
  it('stores nothing and makes no call outside the generated client', () => {
    for (const f of files) {
      const t = code(f);
      expect(/localStorage|sessionStorage|indexedDB|document\.cookie|caches\./.test(t), f).toBe(
        false,
      );
      expect(/\bfetch\(|XMLHttpRequest|console\./.test(t), f).toBe(false);
    }
  });
  it('never spreads a server response into the view model or the DOM', () => {
    for (const f of files)
      expect(
        /\.\.\.(raw|result|answer\.data|data|answer)\b|dangerouslySetInnerHTML|innerHTML/.test(
          code(f),
        ),
        f,
      ).toBe(false);
  });
  it('cancels a whole request in one place only (G-FUL-002-1 step 1b)', () => {
    expect(files.filter((f) => code(f).includes('cancelServiceRequest'))).toEqual([
      resolve(SRC, 'lib/tracking/use-request-cancel.ts'),
    ]);
  });
  it('reads every copy table with Object.hasOwn', () => {
    for (const f of [
      'lib/tracking/appointment-view.ts',
      'lib/tracking/action-refusal.ts',
      'lib/tracking/technician.ts',
    ])
      expect(readFileSync(resolve(SRC, f), 'utf8')).toContain('Object.hasOwn');
    expect(readFileSync(resolve(SRC, 'components/tracking/tracking-views.tsx'), 'utf8')).toContain(
      'Object.hasOwn',
    );
  });
  it('sends only the command bodies the contract names, with the attempt key', () => {
    const hook = readFileSync(resolve(SRC, 'lib/tracking/use-appointment-action.ts'), 'utf8');
    expect(hook).toContain("'rescheduleAppointmentAsHomeowner'");
    expect(hook).toContain("'cancelAppointmentAsHomeowner'");
    expect(hook.match(/idempotencyKey: intent\.idempotencyKey/g)).toHaveLength(2);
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
        /appointmentId|requestId|windows|reason|text|window\.location\.(search|href)/.test(
          body.replace(/route: window\.location\.pathname/, ''),
        ),
      ).toBe(false);
    }
  });
});
