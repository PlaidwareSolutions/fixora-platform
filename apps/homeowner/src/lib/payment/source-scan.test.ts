import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-013 source scans over the payment lane: no card field and no card data anywhere (AC-5);
 * nothing stored, logged or fetched outside the generated client; the commands sent from one
 * module; money read and formatted in one module and never computed; the provider return never
 * read; the one telemetry event reported from one module with no value.
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/payment'),
  resolve(SRC, 'components/payment'),
  resolve(SRC, 'app/service/[requestId]/payment'),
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
const named = (name: string): string => code(resolve(SRC, name));
const short = (f: string): string => f.replace(`${SRC}/`, '');

describe('FIX-HO-013 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.map(short).sort()).toEqual(
      [
        'app/service/[requestId]/payment/page.tsx',
        // FIX-HO-022: the prices of a scope change, shown on the change page by this lane's elements
        'components/payment/change-price.tsx',
        'components/payment/payment-ask.tsx',
        'components/payment/payment-entry.tsx',
        'components/payment/payment-link.tsx',
        'components/payment/payment-screen.tsx',
        'components/payment/payment-view.tsx',
        'lib/payment/change-price.ts',
        'lib/payment/commands.ts',
        'lib/payment/document.ts',
        'lib/payment/entry.ts',
        'lib/payment/funnel.ts',
        'lib/payment/load.ts',
        'lib/payment/money.ts',
        'lib/payment/provider-return.ts',
        'lib/payment/read.ts',
        'lib/payment/status.ts',
      ].sort(),
    );
  });

  it('AC-5: no card field of any kind: no input, form, textarea, card or security-code name, autocomplete or pattern', () => {
    for (const f of files) {
      const t = code(f);
      expect(/<input|<form|<textarea|<select|contentEditable|onChange|onInput/.test(t), f).toBe(
        false,
      );
      expect(
        /cc-number|cc-csc|cc-exp|cardNumber|card_number|\bcvc\b|\bcvv\b|security.?code|\bpan\b|expiry|exp_month|exp_year/i.test(
          t,
        ),
        f,
      ).toBe(false);
    }
  });

  it('AC-5: stores nothing, logs nothing and calls nothing outside the generated client', () => {
    for (const f of files) {
      const t = code(f);
      expect(/localStorage|sessionStorage|indexedDB|document\.cookie|caches\./.test(t), f).toBe(
        false,
      );
      expect(/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|console\./.test(t), f).toBe(
        false,
      );
      expect(/dangerouslySetInnerHTML|innerHTML|postMessage|window\.open/.test(t), f).toBe(false);
    }
  });

  it('D-8, Part 2 P2-2: the three commands and the card-entry request are sent only from commands.ts, through the command book; nothing else is sent', () => {
    for (const f of files) {
      const t = code(f);
      if (!f.endsWith('lib/payment/commands.ts'))
        expect(
          /createPayment|authorizePayment|preparePaymentEntry|adjustAuthorization|idempotencyKey/.test(
            t,
          ),
          f,
        ).toBe(false);
      if (!f.endsWith('lib/payment/commands.ts') && !f.endsWith('lib/payment/load.ts'))
        expect(t.includes('api.call'), f).toBe(false);
    }
    const commands = named('lib/payment/commands.ts');
    expect(commands).toContain("'createPayment'");
    expect(commands).toContain("'authorizePaymentV2'");
    expect(commands).toContain("'preparePaymentEntry'");
    // the card-entry request carries no key (the contract: every entry is new)
    const entrySend = commands.slice(
      commands.indexOf('export function sendEntry('),
      commands.indexOf('export type EntryRequestResult'),
    );
    expect(entrySend).toContain("api.call('preparePaymentEntry'");
    expect(entrySend).not.toContain('idempotencyKey');
    // H-5: the raise is sent once in the module, with the derived key and no amount
    expect(commands.split("'adjustAuthorizationV2'")).toHaveLength(2);
    expect(commands).toContain('? { expected_version: target.version, scope_version_id: seen }');
    expect(commands).toContain(
      'idempotencyKey: reference === undefined ? raiseKey(target, seen) : intent.idempotencyKey,',
    );
    expect(commands).not.toMatch(/capturePayment|refundPayment/);
    expect(commands).toMatch(/if \(!deps\.online\(\)\) return \{ kind: 'offline' \}/);
    const screen = named('components/payment/payment-screen.tsx');
    expect(screen).toContain('useCommandBook(reread)');
    // the reads only from the loader
    const load = named('lib/payment/load.ts');
    for (const op of ["'getPaymentStatus'", "'getPayment'", "'getCurrentScope'"])
      expect(load).toContain(op);
  });

  it('D-17: money is read and formatted only in money.ts; nothing computes an amount', () => {
    for (const f of files) {
      const t = code(f);
      if (!f.endsWith('lib/payment/money.ts')) {
        expect(
          /NumberFormat|toFixed|toLocaleString\(\s*['"]en-US['"],\s*\{\s*style|fromWire|toDecimalString|amount_minor/.test(
            t,
          ),
          f,
        ).toBe(false);
        expect(/^import \{[^}]*\} from '@fixora\/money'/m.test(t), f).toBe(false);
      }
      // no arithmetic on an amount: no sum, difference or scaling of money anywhere in the lane
      expect(
        /amountMinor\s*[-+*/]|[-+*/]\s*\w*\.amountMinor|\bsubtract\(|\badd\(|\bmultiply\(/.test(t),
        f,
      ).toBe(false);
    }
  });

  it('D-7, rule 1: the provider return is never read: no query value, status or secret is parsed anywhere', () => {
    for (const f of files) {
      const t = code(f);
      expect(
        /URLSearchParams|searchParams|useSearchParams|redirect_status|client_secret|payment_intent|setup_intent|\.get\(['"]/.test(
          t,
        ),
        f,
      ).toBe(false);
    }
    const ret = named('lib/payment/provider-return.ts');
    expect(ret).not.toMatch(/split|match|exec|decodeURI|JSON\.parse/);
  });

  it('rule 1: the status words come only from the server state (the copy table), never from an answer or the browser', () => {
    const view = named('components/payment/payment-view.tsx');
    expect(view).toContain('STATUS_COPY[copyKey(payment)]');
    const screen = named('components/payment/payment-screen.tsx');
    // the only notice after the authorization's answer is "sent"; no answer sets a status
    expect(screen).not.toMatch(/STATUS_COPY|kind: 'authorized'|AUTHORIZED/);
  });

  it('D-13: payment_ui_opened is reported only from funnel.ts, with the route only; no other report in the lane', () => {
    for (const f of files) {
      const t = code(f);
      if (f.endsWith('lib/payment/funnel.ts')) continue;
      expect(/reporter|useReporter|\breport\(|payment_ui_opened/.test(t), f).toBe(false);
    }
    const funnel = named('lib/payment/funnel.ts');
    expect(funnel).toContain(
      "reporter.report({ kind: 'funnel', name: 'payment_ui_opened', route: currentRoute() });",
    );
    expect(funnel).toMatch(/useCallback\(\(\) =>/);
  });

  it('review round 2026-12-01 MAJOR-1, MINOR-3: an unsettled send re-reads Fixora, polls while unchanged and resends the same reference', () => {
    const screen = named('components/payment/payment-screen.tsx');
    const start = screen.indexOf("else if (result.kind === 'unsettled') {");
    const branch = start < 0 ? '' : screen.slice(start, screen.indexOf('retry();', start) + 8);
    expect(branch).toContain('keepOpen(sent, result.reference);');
    expect(screen).toMatch(/function keepOpen\([^)]+\): void \{\s+setUnsettled\(sent\);/);
    expect(branch).toContain('retry();');
    expect(screen).toContain('refreshDelay(state.data, live !== undefined)');
    expect(screen).toContain('void send(live.target, live.reference);');
    // "nothing was sent" is the offline pre-check's alone
    const commands = named('lib/payment/commands.ts');
    // (Part 2: the card-entry request has the same pre-check, and moves no money; H-5: so has the raise)
    expect(
      commands.match(
        /if \(!deps\.online\(\)\)\s+return (?:besideOpen\(\{ kind: 'offline' \}, deps\.tries\.of\(about\)\)|\{ kind: 'offline' \})/g,
      ),
    ).toHaveLength(4);
    // and only while no earlier try without an answer is open
    expect(commands.match(/return \{ kind: 'offline' \}/g)).toHaveLength(1);
    // every send is noted, and one register lives as long as the page
    expect(commands.match(/noted\(deps\.tries, about, intent, send/g)).toHaveLength(3);
    // "nothing was charged" stands only without an open try, and until the read shows more
    expect(screen.match(/setNotice\(\{ kind: '(not_available|entry_unavailable)'/g)).toBeNull();
    expect(screen).toContain("live === undefined ? said : { kind: 'unsettled', step: live.step }");
    expect(screen).toContain('hasMoved(state.data, notice.pressed);');
    // a refused raise says what the request did, not what was ever charged for the work
    expect(screen).toContain("raise: sent.step === 'raise',");
    expect(screen).toContain("const raise = purpose === 'new_hold';");
    expect(screen.match(/'entry_unavailable', raise, pressed: target/g)).toHaveLength(2);
    expect(screen).toContain('{ ...result, raise, pressed: target }');
    expect(screen).toContain("say({ kind: 'not_available', raise: true, pressed: target });");
    expect(screen).toMatch(/answered \|\|\s+outdated \|\|/);
    expect(commands.match(/return besideOpen\(settleCommand\(outcome\)/g)).toHaveLength(3);
    expect(screen).toContain('const [tries] = useState(createOpenTries);');
    expect(screen).toContain("priceChanged={live?.step === 'authorize' && seen !== live.seen}");
    expect(screen).toContain(
      "otherCardOffered={live?.step !== 'raise' || readSinceRaise === 'landed'}",
    );
    expect(screen).toContain("(live !== undefined && status !== 'session_expired')");
    // no answer, then a sign-in: the page says that the try is open and reads on
    expect(screen.match(/if \(result\.open !== undefined\) keepOpen\(sent, /g)).toHaveLength(2);
  });

  it('review round 2026-12-01 MINOR-4: where there is no card entry, nothing is offered or sent', () => {
    const screen = named('components/payment/payment-screen.tsx');
    expect(screen).toMatch(
      /if \(sending\.current \|\| data\.kind !== 'payment' \|\| entryOffer === 'unavailable'\) return;/,
    );
    expect(screen).toContain(
      "waiting === undefined && entryStepUp === undefined && entryOffer !== 'unavailable'",
    );
    expect(screen).toContain("if (sending.current || entryOffer === 'unavailable') return;");
  });

  it("Part 2, P2-2, P2-3: an entry is opened only with the server's answer; the fixture only where the server has no provider, in development", () => {
    const screen = named('components/payment/payment-screen.tsx');
    // the only two places an entry opens
    expect(screen.match(/setEntering\(\{/g)).toHaveLength(2);
    expect(screen).toContain(
      "if (answer.kind === 'provider') setEntering({ target, entry: answer, purpose });",
    );
    const fallback = screen.slice(
      screen.indexOf("if (result.kind === 'not_configured') {"),
      screen.indexOf("if (result.kind === 'try_again') {"),
    );
    expect(fallback).toContain("if (fallbackKindFor(settings.appEnv) === 'fixture') {");
    expect(fallback).toContain("setEntering({ target, entry: { kind: 'fixture' }, purpose });");
    const entry = named('lib/payment/entry.ts');
    expect(entry).toContain("return appEnv === 'production' ? 'unavailable' : 'ask';");
    expect(entry).toContain("return appEnv === 'development' ? 'fixture' : 'unavailable';");
    expect(entry).toContain("if (!clientKey.startsWith('pk_')) return UNUSABLE;");
  });

  it("Part 2, P2-3, P2-5: the vendor and its library are named in entry.ts only; the provider's words and the entry's values go nowhere", () => {
    for (const f of files) {
      const t = code(f);
      if (!f.endsWith('lib/payment/entry.ts')) {
        expect(/stripe/i.test(t), f).toBe(false);
        expect(/createElement\(|\.handle\b|clientKey|clientSecret/.test(t), f).toBe(false);
      }
      // the provider's error text is never read: only whether there was one
      expect(/error\.message|\.message\b|error\.code|decline_code/.test(t), f).toBe(false);
    }
    const entry = named('lib/payment/entry.ts');
    // one script element, from the one constant address; nothing else is created or fetched
    expect(entry.match(/createElement\(/g)).toHaveLength(1);
    expect(entry).toContain("host.document.createElement('script')");
    expect(entry).toContain('script.src = PROVIDER_LIBRARY;');
    expect(entry).toContain("export const PROVIDER_LIBRARY = 'https://js.stripe.com/v3/';");
  });

  it('Part 2 review MAJOR-1: the payment page is always a loaded document: the link is plain, and a page reached by a route change loads itself', () => {
    const link = named('components/payment/payment-link.tsx');
    expect(link).not.toMatch(/next\/link|<Link\b|useRouter/);
    expect(link).toContain('<a href={ROUTES.servicePayment(requestId)}');
    const screen = named('components/payment/payment-screen.tsx');
    expect(screen).toContain(
      "if (loadedAsPaymentPage(window.performance.getEntriesByType('navigation'))) return;",
    );
    expect(screen).toContain('window.location.replace(window.location.pathname);');
  });

  it('Part 2 review MINOR-2, MINOR-3, MINOR-5: cancel is never blocked by a confirmation, a late answer is dropped, and an offline send keeps the reference', () => {
    const entry = named('components/payment/payment-entry.tsx');
    expect(entry).toContain('if (!shown.current) return;');
    expect(entry).not.toContain(
      'disabled={busy || working}\n        onClick={() => {\n          shown',
    );
    const screen = named('components/payment/payment-screen.tsx');
    expect(screen).toContain(
      "setStepUp({ target, reference, seen: seenFirst, reason: 'offline' });",
    );
  });

  it('D-12: the page writes no kept read for offline viewing', () => {
    for (const f of files) expect(/kept\b|useKeptRead|KEPT_/.test(code(f)), f).toBe(false);
  });
});
