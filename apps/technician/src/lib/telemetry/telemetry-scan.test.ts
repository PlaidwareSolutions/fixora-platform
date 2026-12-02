import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { TELEMETRY_EVENTS } from './events';
import { REPORT_CODES, REPORT_STATES } from './vocabulary';

/**
 * FIX-TECH-019 D-3: every event name the source reports is in the catalog, and every catalog name
 * is reported somewhere (a row no code emits is a lie in the documentation); the closed codes the
 * FIX-TECH-015 modules report are in the vocabulary; the plan's section 3 table names exactly the
 * catalog.
 */

const SRC = join(__dirname, '../..');
const PLAN = join(__dirname, '../../../../../docs/implementation/FIX-TECH-019-plan.md');

function sources(directory: string = SRC): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (/\.tsx?$/.test(entry.name) && !/\.test(-support)?\.tsx?$/.test(entry.name))
      found.push(path);
  }
  return found;
}

const SNAKE = /^[a-z][a-z0-9_]+$/;

/** Every literal event name reported in `text`, in object form or in the (kind, name) call form. */
function reportedNames(text: string): string[] {
  const names: string[] = [];
  for (const object of text.matchAll(/(?:\.report|\breport|\bsend)\(\{([\s\S]*?)\}\)/g)) {
    for (const name of (object[1] ?? '').matchAll(/\bname:\s*([^\n,]+)/g)) {
      // a ternary names its two results; the literals of its condition are not names
      const expression = name[1] ?? '';
      const results = expression.includes('?')
        ? expression.slice(expression.indexOf('?'))
        : expression;
      for (const literal of results.matchAll(/'([^']+)'/g)) {
        if (SNAKE.test(literal[1] ?? '')) names.push(literal[1] ?? '');
      }
    }
  }
  for (const call of text.matchAll(
    /\b(?:pwaReport|report)\(\s*'(?:error|funnel)',\s*'([a-z_]+)'/g,
  )) {
    names.push(call[1] ?? '');
  }
  for (const call of text.matchAll(/\breport\(\s*'(offline_replay_suspended)'/g))
    names.push(call[1] ?? '');
  return names;
}

/** Every literal `code` and `state` of a report object in `text`. */
function reportedValues(text: string, field: 'code' | 'state'): string[] {
  const values: string[] = [];
  for (const object of text.matchAll(/(?:\.report|\breport|\bsend)\(\{([\s\S]*?)\}\)/g)) {
    const pattern = new RegExp(`\\b${field}:\\s*'([^']+)'`, 'g');
    for (const value of (object[1] ?? '').matchAll(pattern)) values.push(value[1] ?? '');
    // a ternary of two literals
    const ternary = new RegExp(`\\b${field}:\\s*[^\\n,]*\\?\\s*'([^']+)'\\s*:\\s*'([^']+)'`, 'g');
    for (const value of (object[1] ?? '').matchAll(ternary))
      values.push(value[1] ?? '', value[2] ?? '');
  }
  return values;
}

describe('the event catalog against the source (D-3)', () => {
  const files = sources();
  const scanned = new Set(files.flatMap((file) => reportedNames(readFileSync(file, 'utf8'))));

  it('the scan sees the reports it must see (a scan that finds nothing proves nothing) (T-TS-0)', () => {
    expect(scanned.size).toBeGreaterThan(50);
    for (const name of [
      'load_failed',
      'offline_operation_conflict',
      'pwa_update_failed',
      'api_failed',
      'runtime_error',
    ]) {
      expect(scanned, name).toContain(name);
    }
  });

  it('every reported name is in the catalog, and every catalog name is reported (T-TS-1)', () => {
    const catalog = Object.keys(TELEMETRY_EVENTS).sort();
    expect([...scanned].filter((name) => !catalog.includes(name)).sort()).toEqual([]);
    expect(catalog.filter((name) => !scanned.has(name))).toEqual([]);
  });

  it('every literal code and state of a report is in the closed vocabularies (T-TS-2)', () => {
    const codes = files.flatMap((file) => reportedValues(readFileSync(file, 'utf8'), 'code'));
    const states = files.flatMap((file) => reportedValues(readFileSync(file, 'utf8'), 'state'));
    expect(codes).toContain('service_worker_on');
    expect(codes.filter((code) => !REPORT_CODES.has(code))).toEqual([]);
    expect(states.filter((state) => !REPORT_STATES.has(state))).toEqual([]);
  });

  it('every code the FIX-TECH-015 modules report is in the vocabulary (T-TS-3)', () => {
    const pwa = files.filter((file) => file.includes(join('lib', 'pwa')));
    const codes = pwa.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return [
        ...[
          ...text.matchAll(/\breport\(\s*'(?:error|funnel)',\s*'[a-z_]+',\s*'([a-z_]+)'\s*\)/g),
        ].map((m) => m[1] ?? ''),
        ...[...text.matchAll(/\breport\(\s*'offline_replay_suspended',\s*'([a-z_]+)'\s*\)/g)].map(
          (m) => m[1] ?? '',
        ),
        ...[...text.matchAll(/\btell\(\s*'([a-z_]+)'\s*\)/g)].map((m) => m[1] ?? ''),
      ];
    });
    expect(codes.length).toBeGreaterThan(8);
    expect(codes.filter((code) => !REPORT_CODES.has(code))).toEqual([]);
  });

  it("the plan's section 3 table names exactly the catalog (T-TS-4)", () => {
    const plan = readFileSync(PLAN, 'utf8');
    const section = plan.split('## 3.')[1]?.split('\n## ')[0] ?? '';
    const rows = section.split('\n').filter((line) => line.startsWith('| `'));
    const documented = rows.flatMap((row) =>
      [...(row.split('|')[1] ?? '').matchAll(/`([a-z_]+)`/g)].map((m) => m[1] ?? ''),
    );
    expect(documented.sort()).toEqual(Object.keys(TELEMETRY_EVENTS).sort());
    // and each row's kind is the catalog's
    for (const row of rows) {
      const cells = row.split('|');
      const kind = (cells[2] ?? '').trim();
      for (const m of (cells[1] ?? '').matchAll(/`([a-z_]+)`/g)) {
        expect(TELEMETRY_EVENTS[m[1] as keyof typeof TELEMETRY_EVENTS].kind, m[1]).toBe(kind);
      }
    }
  });

  /** Every literal report object: its body with a closing brace, the file it is in. */
  const objects = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return [...text.matchAll(/(?:\.report|\breport|\bsend)\(\{([\s\S]*?)\}\)/g)].map((m) => ({
      file,
      text,
      body: `${m[1] ?? ''}}`,
    }));
  });

  it('every literal report carries only the optional fields of its catalog row (review minor 3, T-TS-5)', () => {
    let checked = 0;
    for (const { file, body } of objects) {
      const names = reportedNames(`.report({${body})`).filter((n) => n in TELEMETRY_EVENTS);
      if (names.length === 0) continue;
      const fields = ['code', 'state', 'correlationId', 'operation'].filter((field) =>
        new RegExp(`\\b${field}\\s*[:,}\\n]`).test(body),
      );
      for (const name of names) {
        const row = TELEMETRY_EVENTS[name as keyof typeof TELEMETRY_EVENTS]
          .fields as readonly string[];
        for (const field of fields) expect(row, `${name}.${field} in ${file}`).toContain(field);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('every correlation id a report carries comes from the call it describes (review minor 4, T-TS-6)', () => {
    // allowed sources: a `createCorrelation()` id of the same file (the shorthand), an API failure's
    // own id, a stored intent's id, a queued envelope's id, and the failed profile step's reference
    // (`lib/profile-onboarding.ts` sets it from `failure.correlationId`)
    const allowed = [
      /^(?:\w+\.)?failure\.correlationId$/,
      /^intent\.correlationId$/,
      /^(?:\w+\.)?operation\.correlation_id$/,
      /^settled\.reference$/,
    ];
    let seen = 0;
    for (const { file, text, body } of objects) {
      const match = /\bcorrelationId(?:\s*:\s*([^,\n}]+?))?\s*[,}\n]/.exec(body);
      if (match === null) continue;
      seen += 1;
      const source = match[1]?.trim();
      if (source === undefined) {
        expect(text, `${file}: shorthand correlationId without createCorrelation`).toMatch(
          /\{ correlationId \} = createCorrelation\(|createCorrelation\(\)/,
        );
      } else {
        expect(
          allowed.some((pattern) => pattern.test(source)),
          `${file}: ${source}`,
        ).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  /** The files that report: every file with a `report(` call. */
  const reporting = files.filter((file) => /\breport\(/.test(readFileSync(file, 'utf8')));
  const where = (file: string): string => file.slice(SRC.length + 1);

  it('every report call passes an object literal, or is a named passthrough (second review, minor 1c; T-TS-7)', () => {
    // file and argument text of each call that is not an object literal, with the reason it is safe
    const allowed: Readonly<Record<string, string>> = {
      'lib/reporting.ts|fields': 'the reporter itself (its signature)',
      'lib/app-context.tsx|fields':
        "the observed API's and the field telemetry's reports, literals in field-telemetry.ts",
      'lib/pwa/update-controller.ts|kind, name, code':
        "the update controller's own (kind, name, code) helper, scanned in T-TS-5",
      'lib/pwa/local-state.ts|reason':
        "a closed LocalStateRejection, reported by app-context's pwaReport",
      'lib/uploader.ts|event.loaded, event.total': 'upload progress, not the telemetry reporter',
    };
    const found: string[] = [];
    for (const file of reporting) {
      for (const m of readFileSync(file, 'utf8').matchAll(
        /\b(?:\.?report)\(\s*([^{\s)][^)]*)\)/g,
      )) {
        const argument = (m[1] ?? '').replace(/:\s*Readonly<.*$/, '').trim();
        // the positional (kind, name, code) and (name, code) forms of the FIX-TECH-015 helpers
        if (/^'[a-z_]+'(,\s*'[a-z_]+'){0,2}$/.test(argument)) continue;
        if (allowed[`${where(file)}|${argument}`] === undefined)
          found.push(`${where(file)}|${argument}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('every correlation id bound or passed in a reporting file comes from an allowed source (second review, minor 1a and 1b; T-TS-8)', () => {
    const allowedValue = [
      /^(?:\w+\.)?failure\.correlationId$/,
      /^(?:intent|next)\.correlationId$/,
      /^(?:\w+\.)?operation\.correlation_id$/,
      /^settled\.reference$/,
      /^input\.correlationId \?\? ''$/,
    ];
    const typeAnnotation = /^(?:string|ApiResult|\(|readonly|Promise)/;
    const bindings: Readonly<Record<string, string>> = {
      // the Sync Center's read takes the id its caller made with createCorrelation()
      'components/sync-center.tsx|deps':
        'openSync({ ..., correlationId }) with createCorrelation() at the call',
    };
    const found: string[] = [];
    let seen = 0;
    for (const file of reporting) {
      const text = readFileSync(file, 'utf8');
      // (a) every property `correlationId: <value>` (an object built before it is reported included)
      for (const m of text.matchAll(/\bcorrelationId\s*:\s*([^,\n}]+)/g)) {
        const value = (m[1] ?? '').trim().replace(/;$/, '');
        seen += 1;
        if (typeAnnotation.test(value)) continue;
        if (!allowedValue.some((pattern) => pattern.test(value)))
          found.push(`${where(file)}: ${value}`);
      }
      // (b) every declaration that binds a name `correlationId`
      for (const m of text.matchAll(
        /\b(?:const|let|var)\s+(\{[^}]*\bcorrelationId\b[^}]*\}|correlationId)\s*=\s*([^;\n]+)/g,
      )) {
        const value = (m[2] ?? '').trim();
        seen += 1;
        if (value.startsWith('createCorrelation(')) continue;
        if (bindings[`${where(file)}|${value}`] === undefined)
          found.push(`${where(file)}: = ${value}`);
      }
    }
    expect(seen).toBeGreaterThan(20);
    expect(found).toEqual([]);
  });

  it('the positional reports of the FIX-TECH-015 helpers carry only the fields of their row (second review, minor 4; T-TS-9)', () => {
    let checked = 0;
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(
        /\b(?:pwaReport|report)\(\s*'(error|funnel)',\s*'([a-z_]+)'(?:,\s*'([a-z_]+)')?\s*\)/g,
      )) {
        const row = TELEMETRY_EVENTS[(m[2] ?? '') as keyof typeof TELEMETRY_EVENTS];
        expect(row, m[2]).toBeDefined();
        expect(row.kind, m[2]).toBe(m[1]);
        if (m[3] !== undefined) expect(row.fields, m[2]).toContain('code');
        checked += 1;
      }
      for (const m of text.matchAll(
        /\breport\(\s*'(offline_replay_suspended)',\s*'[a-z_]+'\s*\)/g,
      )) {
        expect(TELEMETRY_EVENTS[m[1] as 'offline_replay_suspended'].fields).toContain('code');
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(8);
  });

  it('every form screen sets the one holdsUnsent signal with its own route template, and every Forget it releases it (Part 2 R7, T-TS-10)', () => {
    const screens: Readonly<Record<string, string>> = {
      'components/findings.tsx': '/jobs/[requestId]/findings',
      'components/scope.tsx': '/jobs/[requestId]/scope',
      'components/scope-change.tsx': '/jobs/[requestId]/scope-change',
      'components/evidence.tsx': '/jobs/[requestId]/evidence',
      'components/parts.tsx': '/jobs/[requestId]/parts',
      'components/tasks.tsx': '/jobs/[requestId]/tasks',
      'components/completion.tsx': '/jobs/[requestId]/complete',
      'components/visit-time.tsx': '/jobs/[requestId]/visit-time',
      'components/availability.tsx': '/availability',
      'components/job-offer-detail.tsx': '/offers/[offerId]',
      'components/appointment-detail.tsx': '/schedule/[appointmentId]',
    };
    const callers = files.filter((file) => /\buseHoldsUnsent\(/.test(readFileSync(file, 'utf8')));
    expect(callers.map(where).sort()).toEqual(
      [...Object.keys(screens), 'lib/telemetry/use-holds-unsent.ts'].sort(),
    );
    for (const [file, template] of Object.entries(screens)) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const calls = [...text.matchAll(/\buseHoldsUnsent\(\s*([^,]+),/g)].map((m) => m[1]?.trim());
      expect(calls, file).toHaveLength(1);
      const argument = calls[0] ?? '';
      const route =
        argument === 'route'
          ? /\bconst route = '([^']+)'/.exec(text)?.[1]
          : /^'([^']+)'$/.exec(argument)?.[1];
      expect(route, file).toBe(template);
    }
    // the four screens whose Forget it puts the sent words back (plan F4) release the signal there
    for (const file of [
      'components/findings.tsx',
      'components/scope.tsx',
      'components/scope-change.tsx',
      'components/parts.tsx',
    ]) {
      const text = readFileSync(join(SRC, file), 'utf8');
      // review fix round minor 1: the release binds to the draft, so the call passes it as revision
      const call = /\buseHoldsUnsent\(([\s\S]*?)\);/.exec(text)?.[1] ?? '';
      const parts = call
        .split(/,(?![^(]*\))/)
        .map((part) => part.trim())
        .filter(Boolean);
      expect(parts, file).toHaveLength(3);
      expect(parts[2], file).toBe('draft');
      const handler = /\n {4}forget: \(\) => \{\n([\s\S]*?)\n {4}\},/.exec(text)?.[1] ?? '';
      expect(handler, file).toMatch(/^\s*(?:\/\/.*\n\s*)*unsent\.release\(\);/);
    }
    // and only the tracker reports the event
    const reporters = files.filter((file) =>
      /name:\s*'workflow_abandoned'/.test(readFileSync(file, 'utf8')),
    );
    expect(reporters.map(where)).toEqual(['lib/telemetry/abandonment.ts']);
  });
});
