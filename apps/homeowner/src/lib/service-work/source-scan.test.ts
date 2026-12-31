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
/**
 * FIX-HO-013 D-1: the payment page is its own lane (`lib/payment`, `components/payment`, scanned by
 * `lib/payment/source-scan.test.ts`); exactly its page directory is skipped here.
 */
const PAYMENT_PAGE = resolve(SRC, 'app/service/[requestId]/payment');
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return full === PAYMENT_PAGE ? [] : sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test(?:-support)?\.tsx?$/.test(e.name) ? [full] : [];
  });
}
const files = [...roots.flatMap(sources), resolve(SRC, 'lib/text-bound.ts')];
/**
 * FIX-HO-022 (owner decision 2026-12-02, gap G-P2a-2): the change page shows the prices of a scope
 * change. This lane still reads, formats and words no money: it hands the approval status body to
 * the money lane's reader and places the money lane's two elements. Exactly these import lines are
 * the hand-off; they are taken out before the scans below, which hold for everything else unchanged.
 */
const MONEY_LANE_HANDOFF: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'lib/service-work/load.ts': [
    "import { type ChangePrices, changePricesOf } from '../payment/change-price';",
  ],
  'components/service-work/scope-change-view.tsx': [
    "import type { ChangePrices } from '../../lib/payment/change-price';",
    "import { SENTENCE_ID, ChangePriceStatement, VersionPrice } from '../payment/change-price';",
  ],
  // FIX-HO-013 plan section 15: one element, handed only the work order's id and outcome
  'components/service-work/scope-change-screen.tsx': [
    "import { NextMoneyStep } from '../payment/payment-ask';",
  ],
});
const raw = (f: string): string => readFileSync(f, 'utf8');
const code = (f: string): string => {
  let text = raw(f);
  for (const line of MONEY_LANE_HANDOFF[f.replace(`${SRC}/`, '')] ?? []) {
    text = text.replace(`${line}\n`, '');
  }
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
};

describe('FIX-HO-011 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(11);
  });

  it('FIX-HO-013 D-1: skips exactly the payment page, and still scans every other service page', () => {
    expect(files.some((f) => f.startsWith(PAYMENT_PAGE))).toBe(false);
    const pages = files.filter((f) => f.endsWith('page.tsx')).map((f) => f.replace(SRC, ''));
    expect(pages.sort()).toEqual([
      '/app/service/[requestId]/complete/page.tsx',
      '/app/service/[requestId]/scope-change/page.tsx',
      '/app/service/[requestId]/scope/page.tsx',
    ]);
  });

  it('FIX-HO-022: the hand-off to the money lane is exactly its named import lines, each once; this lane passes the body and the three values on and reads none of them', () => {
    for (const [name, lines] of Object.entries(MONEY_LANE_HANDOFF)) {
      const text = raw(resolve(SRC, name));
      for (const line of lines) expect(text.split(line), `${name}: ${line}`).toHaveLength(2);
    }
    // no other module of the lane reaches the money lane (after the hand-off lines are taken out)
    for (const f of files) expect(/from '[^']*payment[^']*'/.test(code(f)), f).toBe(false);
    const load = code(resolve(SRC, 'lib/service-work/load.ts'));
    expect(load.match(/changePricesOf\(/g)).toHaveLength(1);
    expect(load).toContain('changePricesOf(status.data, parsed.view.pending?.id ?? null)');
    const view = code(resolve(SRC, 'components/service-work/scope-change-view.tsx'));
    // the three values go whole to the money lane's elements; nothing else is read of them
    expect(view.match(/changePrices\.\w+/g)?.sort()).toEqual([
      'changePrices.base',
      'changePrices.change',
      'changePrices.change',
      'changePrices.proposed',
    ]);
    expect(view.match(/<VersionPrice /g)).toHaveLength(2);
    expect(view.match(/<ChangePriceStatement /g)).toHaveLength(2);
    // review finding 1: no other way to the values: no optional chain, computed key, alias or
    // destructure of the prices, and no amount field of the money type anywhere in the lane
    for (const f of files) {
      const t = code(f);
      expect(/changePrices\s*(\?\.|\[)|=\s*changePrices\b|amountMinor/.test(t), f).toBe(false);
    }
    const screen = code(resolve(SRC, 'components/service-work/scope-change-screen.tsx'));
    expect(screen.match(/changePrices/g)).toHaveLength(2);
    expect(screen).toContain('changePrices={data.changePrices}');
    for (const f of files) {
      if (f.endsWith('scope-change-view.tsx')) continue;
      expect(/changePrices\.\w|VersionPrice|ChangePriceStatement/.test(code(f)), f).toBe(false);
    }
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

  it('FIX-HO-014 D-6 (W7-C10; FIX-TECH-021 H-5): no file reads any price field a Service Execution read returns, nor the money wire, nor a payment read', () => {
    // the scope version's `price` ({ total, lines }), the approval status's three money fields, the
    // money wire ({ amount_minor, currency }) and every payment operation
    const fields =
      /\bprice\b|base_price|proposed_price|price_change|amount_minor|\bcurrency\b|'total'|'lines'|'amount'|\.total\b|\.lines\b|\.amount\b|getPaymentStatus|payment-status|Payment/;
    for (const f of files) expect(fields.test(code(f)), f).toBe(false);
  });

  it('FIX-HO-014 review NIT-1: no price field is reached by destructuring, a computed key or optional chaining', () => {
    const key =
      '(price|base_price|proposed_price|price_change|amount_minor|currency|total|lines|amount)';
    const destructured = new RegExp(`\\{[^{}]*\\b${key}\\b[^{}]*\\}\\s*=`);
    const computed = new RegExp(`\\[\\s*['"\`]${key}['"\`]\\s*\\]`);
    const chained = new RegExp(`\\?\\.\\s*${key}\\b`);
    const parameter = new RegExp(`\\(\\s*\\{[^{}]*\\b${key}\\b[^{}]*\\}\\s*[:)]`);
    for (const f of files) {
      const t = code(f);
      expect(destructured.test(t), `${f}: destructured`).toBe(false);
      expect(parameter.test(t), `${f}: destructured parameter`).toBe(false);
      expect(computed.test(t), `${f}: computed key`).toBe(false);
      expect(chained.test(t), `${f}: optional chain`).toBe(false);
    }
  });

  it('FIX-HO-014 D-4: the completion page reads no scope, approval or evidence route; the completed-work reads only from the loader; the record only through the completion allowlist', () => {
    const all = [...files, resolve(SRC, 'components/tracking/tracking-screens.tsx')];
    for (const f of all) {
      const t = code(f);
      if (!f.endsWith('lib/service-work/load.ts'))
        expect(
          /getTechnicianFindingsAsHomeowner|getInstalledPartsAsHomeowner|getServiceOutcome/.test(t),
          f,
        ).toBe(false);
    }
    const page = [
      'components/service-work/completion-screen.tsx',
      'components/service-work/completion-view.tsx',
      'lib/service-work/completion.ts',
    ].map((name) => code(resolve(SRC, name)));
    for (const t of page)
      expect(
        /getCurrentScope|getScopeHistory|getCustomerApprovalStatus|getCompletionEvidence|outcome_code|submitCommand/.test(
          t,
        ),
      ).toBe(false);
    const completion = code(resolve(SRC, 'lib/service-work/completion.ts'));
    for (const field of ["'description'", "'quantity'", "'summary'", "'source_type'"])
      expect(completion).toContain(field);
  });

  it('FIX-HO-014 H-6, H-8: the completion page sends only from its one command module, through the command book; the view and the allowlist send nothing', () => {
    for (const name of [
      'components/service-work/completion-screen.tsx',
      'components/service-work/completion-view.tsx',
      'components/service-work/completion-controls.tsx',
      'lib/service-work/completion.ts',
      'app/service/[requestId]/complete/page.tsx',
    ]) {
      const t = code(resolve(SRC, name));
      expect(
        /method:\s*'POST'|idempotencyKey|recordCustomerSignoff|recordCustomerConcern|\/signoff|\/concerns|api\.call/i.test(
          t,
        ),
        name,
      ).toBe(false);
    }
    const actions = code(resolve(SRC, 'lib/service-work/completion-actions.ts'));
    expect(actions).toContain("'recordCustomerSignoffAsHomeowner'");
    expect(actions).toContain("'recordCustomerConcern'");
    expect(actions).toContain('expected_version: action.version');
    expect(actions).toMatch(/if \(!deps\.online\(\)\) return \{ kind: 'offline' \}/);
    const screen = code(resolve(SRC, 'components/service-work/completion-screen.tsx'));
    expect(screen).toContain('useCommandBook(retry)');
    expect(screen).toContain('attemptAction(');
    // H-6, H-8: each control is offered from the server statements only, never from a state word
    expect(screen).toContain(
      'view?.actions.canSignOff === true && signoffWordingShown(settings.appEnv)',
    );
    expect(screen).toContain('view?.actions.canReport === true');
    expect(screen).not.toMatch(/outcome [!=]==|data-outcome/);
    const completion = code(resolve(SRC, 'lib/service-work/completion.ts'));
    for (const field of ["'work_order_version'", "'can_sign_off'", "'can_report_problem'"])
      expect(completion).toContain(field);
  });

  it('FIX-HO-014 H-8: the text of a statement is never logged, reported or stored (no reporter, no console, no storage in the command module or the controls)', () => {
    for (const name of [
      'lib/service-work/completion-actions.ts',
      'components/service-work/completion-controls.tsx',
      'components/service-work/completion-screen.tsx',
    ]) {
      const t = code(resolve(SRC, name));
      expect(
        /reporter|useReporter|report\(|console\.|analytics|localStorage|sessionStorage/.test(t),
        name,
      ).toBe(false);
    }
  });

  it('calls no evidence or sign-off operation (D-6, OD-W5-10; the outcome since FIX-HO-014 only from the loader); FIX-HO-012: the decision only from its one module, the approval status only from the loader', () => {
    const all = [...files, resolve(SRC, 'components/tracking/tracking-screens.tsx')];
    for (const f of all) {
      const t = code(f);
      expect(/getCompletionEvidence|customer-signoff/.test(t), f).toBe(false);
      // FIX-HO-014 H-6, H-8: the homeowner's sign-off and statement only from their one module
      if (!f.endsWith('lib/service-work/completion-actions.ts'))
        expect(/recordCustomerSignoff|recordCustomerConcern/.test(t), f).toBe(false);
      if (!f.endsWith('lib/service-work/decision.ts'))
        expect(/approveScopeChange|rejectScopeChange/.test(t), f).toBe(false);
      if (!f.endsWith('lib/service-work/load.ts'))
        expect(t.includes('getCustomerApprovalStatus'), f).toBe(false);
    }
    const decision = code(resolve(SRC, 'lib/service-work/decision.ts'));
    expect(decision).toContain("'approveScopeChange'");
    expect(decision).toContain("'rejectScopeChange'");
  });

  it('FIX-HO-014 Part 4 (P4-9): the feedback is read and sent only from its one module, through the command book, never offline; no answer is logged, reported or stored', () => {
    for (const f of files) {
      if (!f.endsWith('lib/service-work/feedback.ts'))
        expect(/getWorkOrderReview|submitReview/.test(code(f)), f).toBe(false);
    }
    const feedback = code(resolve(SRC, 'lib/service-work/feedback.ts'));
    expect(feedback).toContain("'getWorkOrderReview'");
    expect(feedback).toContain("'submitReview'");
    expect(feedback).toContain('expected_version: request.version');
    expect(feedback).toMatch(/if \(!deps\.online\(\)\) return \{ kind: 'offline' \}/);
    const section = code(resolve(SRC, 'components/service-work/feedback-section.tsx'));
    expect(section).toContain('useCommandBook(reread)');
    expect(section).toContain('sendFeedback(');
    expect(section).not.toMatch(/<textarea|type="text"|defaultChecked/);
    for (const t of [feedback, section]) {
      expect(
        /reporter|useReporter|report\(|console\.|analytics|localStorage|sessionStorage/.test(t),
      ).toBe(false);
    }
  });

  it('FIX-HO-012 D-2: the answer controls are offered only from the server statement, never from a state word', () => {
    const view = code(resolve(SRC, 'components/service-work/scope-change-view.tsx'));
    expect(view).toMatch(/\{canApprove \? \(/);
    expect(view).toMatch(/\{canReject \? \(/);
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

  it('FIX-HO-020 D-6: the only telemetry here is the service funnel: a literal event name and, on every server-confirmed event, the answered command correlation id', () => {
    const allowed = new Set([
      'scope_change_viewed',
      'scope_change_approved',
      'scope_change_rejected',
      'service_signed_off',
      'review_submitted',
    ]);
    const users: string[] = [];
    let calls = 0;
    for (const f of files) {
      const t = code(f);
      expect(/useReporter|reporter\b|\breport\(/.test(t), f).toBe(false);
      if (t.includes('useServiceFunnel()')) users.push(f.replace(/^.*\/src\//, ''));
      for (const m of t.matchAll(/\bfunnel\(([\s\S]*?)\);/g)) {
        calls += 1;
        // the answer compared to choose the name (`chosen === 'approve' ? ...`) is not reported
        const args = (m[1] ?? '')
          .replace(/\b\w+\s*===\s*'[a-z]+'/g, 'CHOICE')
          .trim()
          .replace(/,$/, '');
        // every string in the call is one of the five names; no other value is quoted or built
        for (const s of args.matchAll(/'([^']*)'/g)) {
          expect(allowed.has(s[1] ?? ''), `${f}: ${s[1] ?? ''}`).toBe(true);
        }
        expect(/`|\+|\.\.\./.test(args), `${f}: ${args}`).toBe(false);
        // the second argument, when present, is the correlation id of the command the server answered
        const second = args
          .replace(/^[^,]*\?[^,]*:[^,]*/, 'NAME')
          .split(',')
          .slice(1)
          .join(',')
          .trim();
        // a server-confirmed event always carries it (AC-2); only the view has none
        const viewOnly = args.includes("'scope_change_viewed'");
        expect(second === '', `${f}: funnel(${args}) correlation id`).toBe(viewOnly);
        if (second !== '') {
          expect(
            /^(outcome\.intent\.correlationId|result\.correlationId|answer\.correlationId)$/.test(
              second,
            ),
            `${f}: ${second}`,
          ).toBe(true);
        }
      }
    }
    expect(users.sort()).toEqual([
      'components/service-work/completion-screen.tsx',
      'components/service-work/feedback-section.tsx',
      'components/service-work/scope-change-screen.tsx',
    ]);
    expect(calls).toBe(4);
  });
});
