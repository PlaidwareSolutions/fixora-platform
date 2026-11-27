import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-011 source scans over the lane's own roots: no money (OD-W5-04), no evidence or sign-off
 * call (D-6), no storage, no spread of a server response, no state word read outside the one copy
 * table (D-3). FIX-HO-012 extends the same roots: the decision is sent only from `decision.ts`.
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/service-work'),
  resolve(SRC, 'components/service-work'),
  resolve(SRC, 'app/service'),
];
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test(?:-support)?\.tsx?$/.test(e.name) ? [full] : [];
  });
}
const files = [...roots.flatMap(sources), resolve(SRC, 'lib/text-bound.ts')];
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

describe('FIX-HO-011 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(11);
  });

  it('writes no price, amount, estimate or payment word and no currency sign, and formats no money', () => {
    const words =
      /\b(price|prices|pricing|priced|amount|amounts|estimate|estimates|estimated|cost|costs|fee|fees|pay|pays|paying|paid|payment|payments|deposit|deposits|charge|charges|charged|invoice|invoices|quote|quotes|dollar|dollars|free|billed|billing|refund|refunds|total)\b|[$€£]/i;
    let scanned = 0;
    for (const f of files) {
      const t = code(f);
      for (const m of t.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1|>([^<>{}]+)</g)) {
        const text = (m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '');
        scanned += 1;
        expect(words.test(text), `${f}: ${text}`).toBe(false);
      }
      expect(/NumberFormat\([^)]*currency|currency:|toFixed|@fixora\/money/i.test(t), f).toBe(
        false,
      );
    }
    expect(scanned).toBeGreaterThan(40);
  });

  it('reads no money field of a scope version or an approval status', () => {
    for (const f of files)
      expect(/\bprice\b|base_price|proposed_price|price_change|amount_minor/.test(code(f)), f).toBe(
        false,
      );
  });

  it('calls no evidence, outcome or sign-off operation (D-6, OD-W5-10); FIX-HO-012: the decision only from its one module, the approval status only from the loader', () => {
    const all = [...files, resolve(SRC, 'components/tracking/tracking-screens.tsx')];
    for (const f of all) {
      const t = code(f);
      expect(
        /getCompletionEvidence|getServiceOutcome|customer-signoff|recordCustomerSignoff/.test(t),
        f,
      ).toBe(false);
      if (!f.endsWith('lib/service-work/decision.ts'))
        expect(/approveScopeChange|rejectScopeChange/.test(t), f).toBe(false);
      if (!f.endsWith('lib/service-work/load.ts'))
        expect(t.includes('getCustomerApprovalStatus'), f).toBe(false);
    }
    const decision = code(resolve(SRC, 'lib/service-work/decision.ts'));
    expect(decision).toContain("'approveScopeChange'");
    expect(decision).toContain("'rejectScopeChange'");
  });

  it('FIX-HO-012 D-2: the answer controls are offered only from the server statement, never from a state word', () => {
    const view = code(resolve(SRC, 'components/service-work/scope-change-view.tsx'));
    expect(view).toMatch(/props\.canApprove \? \(/);
    expect(view).toMatch(/props\.canReject \? \(/);
    expect(view).not.toMatch(/change_waiting|outcome ===/);
    const read = code(resolve(SRC, 'lib/service-work/read.ts'));
    expect(read).toContain("'can_approve_scope_change'");
    expect(read).toContain("'can_reject_scope_change'");
    expect(read).not.toMatch(/'last_decision'/);
  });

  it('reads the work-order state only through the one copy table (D-3)', () => {
    for (const f of files) {
      const t = code(f);
      if (f.endsWith('work-status.ts')) continue;
      // no server state word is restated anywhere else
      expect(
        /'(CREATED|ACCEPTED|TECH_REVIEW|SCOPE_CONFIRMED|EN_ROUTE|ARRIVED|IN_PROGRESS|SCOPE_CHANGE_PENDING|CUSTOMER_APPROVED|CUSTOMER_REJECTED|COMPLETED|CUSTOMER_REVIEW|CLOSED|CANCELLED|PENDING|APPROVED|REJECTED)'/.test(
          t,
        ),
        f,
      ).toBe(false);
      // and no change status word is read
      expect(/'status'|\.status\b/.test(t), f).toBe(false);
    }
    expect(readFileSync(resolve(SRC, 'lib/service-work/work-status.ts'), 'utf8')).toContain(
      'Object.hasOwn',
    );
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
        /\.\.\.(raw|result|answer\.data|data|answer|current|history|value|item)\b|dangerouslySetInnerHTML|innerHTML/.test(
          code(f),
        ),
        f,
      ).toBe(false);
  });

  it('reports nothing (no id or word of the scope leaves the device)', () => {
    for (const f of files) expect(code(f).includes('reporter.report'), f).toBe(false);
  });
});
