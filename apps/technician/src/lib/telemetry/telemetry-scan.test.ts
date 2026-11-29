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
});
