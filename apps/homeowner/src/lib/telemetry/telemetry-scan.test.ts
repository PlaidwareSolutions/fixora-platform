import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { type EventField, TELEMETRY_EVENTS, eventOf } from './events';

/**
 * FIX-HO-020 D-3 source scans: every name the app reports is in the catalog, every catalog row has
 * an emitter, every literal report carries only its row's optional fields, correlation ids come only
 * from the call the event describes, and the event catalogue document matches the catalog.
 */
const SRC = resolve(import.meta.dirname, '../..');
const REPO = resolve(SRC, '../../..');
const CATALOGUE = resolve(REPO, 'docs/implementation/FIX-HO-020-event-catalogue.md');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test(?:-support)?\.tsx?$/.test(e.name) ? [full] : [];
  });
}
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
const files = sources(SRC).filter((f) => !f.endsWith('test-services.tsx'));
const at = (f: string): string => relative(SRC, f);

/** The names reported in a source text, by the report forms the app uses. */
function reportedNames(text: string): string[] {
  const found: string[] = [];
  const add = (m: RegExpMatchArray, ...groups: number[]): void => {
    for (const g of groups) if (m[g] !== undefined) found.push(m[g]);
  };
  // { kind: 'funnel', name: 'x' } and { kind, name: cond ? 'x' : 'y' }
  for (const m of text.matchAll(
    /kind:\s*'(?:funnel|error)',\s*name:\s*(?:'([a-z_]+)'|[^,\n]*?\?\s*'([a-z_]+)'\s*:\s*'([a-z_]+)')/g,
  ))
    add(m, 1, 2, 3);
  // report('funnel', 'x', code), report('x', ...) (the onboarding and network helpers)
  for (const m of text.matchAll(/\breport\(\s*'(?:funnel|error)',\s*'([a-z_]+)'/g)) add(m, 1);
  for (const m of text.matchAll(/\breport\(\s*'([a-z_]+)'/g))
    if (m[1] !== 'funnel' && m[1] !== 'error') add(m, 1);
  // funnel('x'), funnel(cond ? 'x' : 'y', ...)
  for (const m of text.matchAll(
    /\bfunnel\(\s*(?:'([a-z_]+)'|[^,'()]*\?\s*'([a-z_]+)'\s*:\s*'([a-z_]+)')/g,
  ))
    add(m, 1, 2, 3);
  return found;
}

describe('FIX-HO-020 D-3: the event catalog is the source of truth', () => {
  it('T-TS-0 the scan finds the reporting modules it is meant to scan', () => {
    const reporting = files.filter((f) => reportedNames(code(f)).length > 0);
    expect(reporting.length).toBeGreaterThanOrEqual(25);
  });

  it('T-TS-1 every name the source reports is in the catalog', () => {
    for (const f of files) {
      for (const name of reportedNames(code(f))) {
        expect(eventOf(name), `${at(f)} reports ${name}`).toBeDefined();
      }
    }
  });

  it('T-TS-2 every catalog row has an emitter (its name is written outside the catalog)', () => {
    const outside = files
      .filter(
        (f) => !f.endsWith('telemetry/events.ts') && !f.endsWith('telemetry/service-funnel.ts'),
      )
      .map(code)
      .join('\n');
    for (const name of Object.keys(TELEMETRY_EVENTS)) {
      expect(outside.includes(`'${name}'`), name).toBe(true);
    }
  });

  it("T-TS-3 FIX-HO-013's `payment_ui_opened` is the one payment event: a funnel with no field, reported only by the payment funnel; no payment outcome is an event", () => {
    expect(eventOf('payment_ui_opened')).toEqual({
      kind: 'funnel',
      means: 'the payment page showed the payment of a work order',
      fields: [],
    });
    const payment = Object.keys(TELEMETRY_EVENTS).filter((name) =>
      /pay|charge|refund|card/.test(name),
    );
    expect(payment).toEqual(['payment_ui_opened']);
    const reporters = files
      .filter((f) => !f.endsWith('telemetry/events.ts') && code(f).includes('payment_ui_opened'))
      .map(at);
    expect(reporters).toEqual(['lib/payment/funnel.ts']);
  });

  it('T-TS-4 every literal report object carries only the optional fields of its row', () => {
    let checked = 0;
    for (const f of files) {
      const text = code(f);
      for (const m of text.matchAll(/\.report\(\{([\s\S]*?)\}\);/g)) {
        const body = m[1] ?? '';
        const names = reportedNames(`{${body}}`);
        if (names.length === 0) continue;
        const keys = [...body.matchAll(/\b(state|code|correlationId|operation)\b(?=\s*[:,}\n])/g)]
          .map((k) => k[1] as EventField)
          .filter((k, i, all) => all.indexOf(k) === i);
        for (const name of names) {
          const entry = eventOf(name);
          for (const key of keys) {
            expect(entry?.fields.includes(key), `${at(f)}: ${name} carries ${key}`).toBe(true);
          }
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('T-TS-5 a report carries a correlation id only from the call it describes', () => {
    // the load's own correlation (`correlationId` shorthand), a failure's, or an answered intent's
    const allowed =
      /^(correlationId|answer\.failure\.correlationId|outcome\.intent\.correlationId|result\.correlationId|answer\.correlationId)$/;
    let seen = 0;
    for (const f of files) {
      const text = code(f);
      for (const m of text.matchAll(/\.report\(\{([\s\S]*?)\}\);/g)) {
        for (const c of (m[1] ?? '').matchAll(/\bcorrelationId\b(?:\s*:\s*([\w.]+))?/g)) {
          expect(allowed.test(c[1] ?? 'correlationId'), `${at(f)}: ${c[0]}`).toBe(true);
          seen += 1;
        }
      }
      for (const m of text.matchAll(/\bfunnel\(([^;]*?)\);/g)) {
        const args = (m[1] ?? '').split(',').map((a) => a.trim());
        const id = args.length > 1 ? (args.at(-1) ?? '') : undefined;
        if (id?.endsWith('correlationId') === true) {
          expect(allowed.test(id), `${at(f)}: funnel(${m[1] ?? ''})`).toBe(true);
          seen += 1;
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(6);
  });

  it('T-TS-7 every event of a thing Fixora created carries the correlation id of the command that created it', () => {
    const created: readonly (readonly [file: string, token: string, event: string])[] = [
      [
        'app/onboarding/household/page.tsx',
        "'household_created_viewed'",
        'household_created_viewed',
      ],
      [
        'components/onboarding/onboard-flow.tsx',
        'FIRST_TASK_EVENTS.propertyCreated',
        'property_created_viewed',
      ],
      ['lib/diagnose/flow.ts', "'diagnostic_started'", 'diagnostic_started'],
      ['lib/capture/flow.ts', 'FIRST_TASK_EVENTS.diagnosisSent', 'capture_submitted'],
      [
        'lib/booking/use-booking.ts',
        'FIRST_TASK_EVENTS.serviceRequestSent',
        'booking_request_sent',
      ],
    ];
    for (const [file, token, event] of created) {
      expect(eventOf(event)?.fields, event).toContain('correlationId');
      const text = code(join(SRC, file));
      const start = text.indexOf(token);
      expect(start, `${file} reports ${event}`).toBeGreaterThan(-1);
      // the rest of that one report call
      const call = text.slice(start, text.indexOf(');', start));
      expect(call, `${file}: ${event}`).toContain('outcome.intent.correlationId');
    }
  });

  it('T-TS-6 the event catalogue document lists exactly the catalog, with each kind and its fields', () => {
    const doc = readFileSync(CATALOGUE, 'utf8');
    const rows = [...doc.matchAll(/^\| `([a-z_]+)` \| (funnel|error) \| ([^|]*) \|/gm)].map(
      (m) => [m[1] ?? '', m[2] ?? '', (m[3] ?? '').trim()] as const,
    );
    expect(rows.map(([name]) => name).sort()).toEqual(Object.keys(TELEMETRY_EVENTS).sort());
    for (const [name, kind, fields] of rows) {
      const entry = eventOf(name);
      expect(entry?.kind, name).toBe(kind);
      const listed = fields === '-' ? [] : fields.split(',').map((x) => x.trim().replace(/`/g, ''));
      expect([...listed].sort(), name).toEqual([...(entry?.fields ?? [])].sort());
    }
  });
});
