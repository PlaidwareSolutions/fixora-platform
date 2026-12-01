import { describe, expect, it } from 'vitest';

import { type ClientReport, REPORT_FIELDS, appStamp, createReporter } from '../reporting';
import { TELEMETRY_EVENTS } from './events';
import { REPORT_CODES, REPORT_STATES } from './vocabulary';

/**
 * FIX-HO-020 AC-3 ("No analytics field carries personal data or free text (tested)"), OD-W7-21
 * option A: the allow-list schema is exactly the fields below, no field name is personal or content
 * shaped, and no personal or free-text value reaches the sink through any field, any event, or an
 * extra field, whatever a call site passes (seeded fuzzing; fails closed).
 */

const ALLOWED = [
  'kind',
  'name',
  'route',
  'code',
  'state',
  'correlationId',
  'operation',
  'app',
  'version',
  'sessionId',
];

/** Personal data and free text a homeowner screen holds, and identifiers a page path holds. */
const PERSONAL = [
  '12 Elm Street, Springfield',
  '12 Elm Street',
  '77406',
  'ZIP_77406',
  'TX 77406',
  '29.7604,-95.3698',
  'LAT_29_7604_LNG_95_3698',
  'maria.alvarez@example.test',
  'MARIA_ALVAREZ',
  'Maria Alvarez',
  '+1 713 555 0100',
  '7135550100',
  'A7135550100_X',
  'The water heater leaks under the tank',
  'leaking',
  'It still drips.',
  'The work was completed as described.',
  'SN-4471-AB',
  'SN_4471_AB',
  'P-trap, 1.5 inch',
  'Placeholder market',
  'acd061c7-60c3-4619-b6e2-c138cbb34abe', // a market or request id is still a UUID: see the UUID rule below
  '/service/acd061c7-60c3-4619-b6e2-c138cbb34abe/scope',
  '/households/acd061c7-60c3-4619-b6e2-c138cbb34abe',
  '/property?property=acd061c7-60c3-4619-b6e2-c138cbb34abe',
  'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x',
  'stytch-session-token-abc',
  'https://storage.example.test/upload?sig=abc',
  'YES',
  'TOO_EARLY_TO_TELL',
  '1250.00',
  'USD 125.50',
  '2026-12-01T10:00:00Z',
  'Error: boom at line 3',
];

/** A small deterministic generator (mulberry32), so a failure reproduces. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = Object.keys(TELEMETRY_EVENTS) as (keyof typeof TELEMETRY_EVENTS)[];
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('FIX-HO-020 AC-3: no analytics field carries personal data or free text', () => {
  it('T-TF-0 the allow-list schema is exactly the ten OD-W7-21 A fields; no name is personal or content shaped', () => {
    expect(Object.keys(REPORT_FIELDS).sort()).toEqual([...ALLOWED].sort());
    const personal = new Set(
      'address street zip postal city lat lng latitude longitude location geo email phone person user subject token key secret password text answer statement note message stack price amount market household property request order review equipment'.split(
        ' ',
      ),
    );
    for (const field of Object.keys(REPORT_FIELDS)) {
      // each word of the camel-case name (`correlationId` is `correlation`, `id`)
      for (const word of field.split(/(?=[A-Z])/).map((w) => w.toLowerCase())) {
        expect(personal.has(word), `${field}: ${word}`).toBe(false);
      }
    }
  });

  it('T-TF-1 every closed value is a short machine token: no space, no digit run, no @, no path', () => {
    for (const value of [...REPORT_STATES, ...REPORT_CODES]) {
      expect(value, value).toMatch(/^[A-Za-z_]{1,40}$/);
    }
    for (const sample of PERSONAL) {
      expect(REPORT_STATES.has(sample), sample).toBe(false);
      expect(REPORT_CODES.has(sample), sample).toBe(false);
    }
  });

  it('T-TF-2 every event, every optional field of its row: a personal value drops the whole report (a page path is delivered as its template only)', () => {
    for (const name of NAMES) {
      const entry = TELEMETRY_EVENTS[name];
      for (const field of ['route', ...entry.fields]) {
        for (const sample of PERSONAL) {
          // a UUID is accepted as a correlation id by shape only; D-6 and the scan (T-TS-3) bound
          // which variables may be passed there, so it is not a sample for that field
          if (field === 'correlationId' && UUID_SHAPE.test(sample)) continue;
          const seen: ClientReport[] = [];
          createReporter((report) => seen.push(report)).report({
            kind: entry.kind,
            name,
            route: '/home',
            [field]: sample,
          });
          // only a page path in `route` may pass, and then as its template, never the value
          if (field === 'route' && /^\/[^?# ]*$/.test(sample)) {
            expect(seen.map((r) => r.route)).not.toContain(sample);
            expect(JSON.stringify(seen)).not.toContain('acd061c7');
          } else {
            expect(seen, `${name}.${field} = ${sample}`).toEqual([]);
          }
        }
      }
    }
  });

  it('T-TF-3 seeded fuzzing: random events, fields and extra fields carrying personal values never reach the sink', () => {
    const random = seeded(20261201);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
    const extras = ['address', 'zip', 'text', 'answer', 'statement', 'email', 'marketId', 'id'];
    const delivered: string[] = [];
    const reporter = createReporter(
      (report) => delivered.push(JSON.stringify(report)),
      appStamp('e2e', () => '33333333-3333-4333-8333-333333333333'),
    );
    for (let n = 0; n < 5000; n += 1) {
      const name = pick(NAMES);
      const entry = TELEMETRY_EVENTS[name];
      const fields: Record<string, string> = { kind: entry.kind, name, route: '/home' };
      const where = pick([...Object.keys(REPORT_FIELDS), ...extras]);
      const sample = pick(PERSONAL);
      if (where === 'correlationId' && UUID_SHAPE.test(sample)) continue;
      fields[where] = sample;
      reporter.report(fields);
    }
    for (const line of delivered) {
      for (const sample of PERSONAL) {
        expect(line.includes(sample), `${sample} in ${line}`).toBe(false);
      }
    }
    // the fuzz is not vacuous: a legitimate report in the same run is delivered with its stamp
    reporter.report({ kind: 'funnel', name: 'review_submitted', route: '/home' });
    expect(delivered.at(-1)).toContain('"sessionId":"33333333-3333-4333-8333-333333333333"');
  });

  it('T-TF-4 a page path holding an id is delivered as its template, never with the id', () => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    const id = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
    for (const route of [
      `/service/${id}/scope`,
      `/households/${id}`,
      `/property/equipment/${id}`,
    ]) {
      reporter.report({ kind: 'funnel', name: 'sign_in_started', route });
    }
    expect(JSON.stringify(seen)).not.toContain(id);
    expect(seen).toHaveLength(3);
  });
});
