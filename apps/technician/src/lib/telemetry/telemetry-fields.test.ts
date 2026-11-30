import { describe, expect, it } from 'vitest';

import { carriesLocation } from '../location-eta.test-support';
import { type ClientReport, REPORT_FIELDS, createReporter } from '../reporting';
import { TELEMETRY_EVENTS } from './events';

/**
 * FIX-TECH-019 AC-3: no telemetry field carries customer content or location. Two halves: a scan
 * of the allowed field list (exactly ten fields, none location- or content-shaped), and fuzzing:
 * every field, and fields that are not allowed, filled with customer words, addresses, emails,
 * phone numbers, coordinates and job ids; the sink never receives any of them.
 */

const ALLOWED = [
  'kind',
  'name',
  'route',
  'code',
  'state',
  'correlationId',
  'operation',
  'network',
  'app',
  'build',
];

/** Field names that would carry content a person typed or Fixora stored about a person or a job. */
const CONTENT_NAME =
  /desc|word|text|note|message|detail|body|address|street|city|zip|postal|phone|email|name_|person|customer|homeowner|owner|price|amount|serial|model|maker|stack|cause|path|url|link|query|duration|ms$|session|market/i;

const JOB = '2b8f7a4e-0000-4000-8000-000000000001';
const SAMPLES = [
  'Maria Alvarez',
  'Alvarez',
  'maria.alvarez@example.test',
  '+1 713 555 0100',
  '713-555-0100',
  '7135550100',
  '12 Oak Lane, Richmond TX 77406',
  '77406',
  'Water stain behind the heater',
  'leaking',
  'Replace the P-trap under the sink',
  'SN-4471-AB',
  'SN4471AB',
  '125.50',
  '$125.50',
  '29.7604',
  '-95.3698',
  '29.7604,-95.3698',
  '{"lat":29.7604,"lng":-95.3698}',
  `/jobs/${JOB}/findings?lat=29.76`,
  `/jobs/${JOB}`,
  'https://storage.example.test/upload?sig=abc',
  'Error: Cannot read properties of undefined (reading "description")',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig',
  // review M-1: upper-case snake strings shaped like a server code, each customer content
  'ZIP_77406',
  'LAT_29_7604_LNG_95_3698',
  'MARIA_ALVAREZ',
  'OAK_LANE_RICHMOND',
  'SN_4471_AB',
  'A7135550100_X',
  'PHONE_713_555_0100',
  'ALVAREZ',
];

/** A seeded generator (mulberry32), so a failure is reproducible. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(random: () => number, list: readonly T[]): T => {
  const item = list[Math.floor(random() * list.length)];
  if (item === undefined) throw new Error('empty list');
  return item;
};

/** What a leak looks like: the sample itself, or its digits run (a phone number or coordinate). */
function leaks(report: ClientReport, sample: string): boolean {
  const text = JSON.stringify(report);
  if (text.includes(sample)) return true;
  const digits = sample.replace(/\D/g, '');
  return digits.length >= 5 && text.replace(/\D/g, '').includes(digits);
}

describe('the allowed field list (AC-3, scan)', () => {
  it('is exactly the ten fields of plan D-5 (T-TF-0)', () => {
    expect(Object.keys(REPORT_FIELDS)).toEqual(ALLOWED);
  });

  it('names no location field and no content field (T-TF-1)', () => {
    const asRecord = Object.fromEntries(ALLOWED.map((field) => [field, 'x']));
    expect(carriesLocation(asRecord)).toBe(false);
    for (const field of ALLOWED) expect(CONTENT_NAME.test(field), field).toBe(false);
    // and the guard itself bites on the names it must refuse
    expect(carriesLocation({ lat: 1 })).toBe(true);
    for (const field of ['description', 'address', 'email', 'phone', 'serial_number', 'message']) {
      expect(CONTENT_NAME.test(field), field).toBe(true);
    }
  });

  it('declares, per event, only optional fields from the allowed list (T-TF-2)', () => {
    for (const [name, entry] of Object.entries(TELEMETRY_EVENTS)) {
      for (const field of entry.fields) expect(ALLOWED, `${name}.${field}`).toContain(field);
    }
  });
});

describe('fuzzing the reporter with customer content and coordinates (AC-3, runtime)', () => {
  const base = { kind: 'error', name: 'api_failed', route: '/jobs/[requestId]/findings' } as const;

  it('drops every report whose allowed field holds a customer sample (T-TF-3)', () => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    for (const field of ALLOWED) {
      for (const sample of SAMPLES) {
        reporter.report({ ...base, [field]: sample });
      }
    }
    // a job path in `route` is the one value kept, and then only as its template
    for (const report of seen) {
      for (const sample of SAMPLES)
        expect(leaks(report, sample), `${sample} in ${JSON.stringify(report)}`).toBe(false);
      expect(JSON.stringify(report)).not.toContain(JOB);
    }
  });

  it('workflow_abandoned never delivers a customer sample in any field, nor beside its stage (Part 2, T-TF-3b)', () => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    const abandoned = {
      kind: 'funnel',
      name: 'workflow_abandoned',
      route: '/jobs/[requestId]/findings',
      code: 'entry_unsent',
    } as const;
    for (const field of ALLOWED) {
      for (const sample of SAMPLES) reporter.report({ ...abandoned, [field]: sample });
    }
    for (const extra of ['words', 'description', 'stage', 'draft', 'lat', 'lng', 'durationMs']) {
      reporter.report({ ...abandoned, [extra]: 'ok' });
    }
    // only the job path in `route` passes, and then as its template
    expect(seen.length).toBeGreaterThan(0);
    for (const report of seen) {
      expect(Object.keys(report).sort()).toEqual(['code', 'kind', 'name', 'route']);
      for (const sample of SAMPLES) expect(leaks(report, sample), sample).toBe(false);
      expect(JSON.stringify(report)).not.toContain(JOB);
    }
  });

  it('drops every report that carries a field outside the list, location fields included (T-TF-4)', () => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    const extras = [
      'lat',
      'lng',
      'latitude',
      'longitude',
      'coords',
      'position',
      'location',
      'accuracy',
      'eta',
      'description',
      'words',
      'address',
      'email',
      'phone',
      'message',
      'stack',
      'requestId',
      'workOrderId',
      'userId',
      'path',
      'url',
      'durationMs',
      'sessionId',
      'marketId',
    ];
    for (const extra of extras) {
      reporter.report({ ...base, [extra]: 'ok' });
      reporter.report({ ...base, [extra]: 29.7604 });
      reporter.report({ ...base, [extra]: { lat: 29.7604, lng: -95.3698 } });
    }
    expect(seen).toEqual([]);
  });

  /**
   * T-TF-5: one stream of 5000 seeded reports (seed 19, the same stream as before), checked in five
   * slices of 1000 so each test is short under a loaded machine (it timed out at the 5 s default
   * when run beside other suites, and passed alone in about 3 s). The reporter is stateless, so a
   * slice through its own reporter delivers exactly what the single run delivered. Every report and
   * every sample is still checked; the checks are collected and asserted once per slice.
   */
  const T_TF_5_TOTAL = 5000;
  const T_TF_5_SLICE = 1000;
  let stream: readonly Record<string, unknown>[] | undefined;
  const seededReports = (): readonly Record<string, unknown>[] => {
    if (stream !== undefined) return stream;
    const random = seeded(19);
    const valid: Readonly<Record<string, readonly string[]>> = {
      kind: ['error', 'funnel'],
      name: ['api_failed', 'load_failed', 'findings_viewed', 'offline_operation_queued'],
      route: ['/sync', `/jobs/${JOB}/findings`, '/jobs/[requestId]/evidence'],
      code: ['network', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', 'uncaught_error', 'entry_unsent'],
      state: ['conflict', 'offline', 'upload_failed'],
      correlationId: ['7b7b7b7b-1111-4111-8111-111111111111'],
      operation: ['recordTechnicianFinding', 'getTechnicianFindings'],
    };
    const extraNames = ['lat', 'lng', 'description', 'address', 'notes'];
    const names = Object.keys(TELEMETRY_EVENTS) as (keyof typeof TELEMETRY_EVENTS)[];
    const all: Record<string, unknown>[] = [];
    for (let n = 0; n < T_TF_5_TOTAL; n += 1) {
      // an event of the catalog with mostly its own fields, so that valid reports do pass
      const name = pick(random, names);
      const entry = TELEMETRY_EVENTS[name];
      const fields: Record<string, unknown> = {
        kind: random() < 0.9 ? entry.kind : pick(random, valid.kind ?? []),
        name: random() < 0.9 ? name : pick(random, SAMPLES),
        route: random() < 0.85 ? pick(random, valid.route ?? []) : pick(random, SAMPLES),
      };
      for (const field of ['code', 'state', 'correlationId', 'operation'] as const) {
        const own = (entry.fields as readonly string[]).includes(field);
        if (random() < (own ? 0.7 : 0.05)) {
          fields[field] = random() < 0.8 ? pick(random, valid[field] ?? []) : pick(random, SAMPLES);
        }
      }
      if (random() < 0.1) fields[pick(random, extraNames)] = pick(random, SAMPLES);
      all.push(fields);
    }
    stream = all;
    return all;
  };
  /** The reports one slice delivers through a fresh reporter. */
  const delivered = (from: number): ClientReport[] => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    for (const fields of seededReports().slice(from, from + T_TF_5_SLICE)) reporter.report(fields);
    return seen;
  };
  /** Every problem of a delivered report, in words (empty when none leaks). */
  const problemsOf = (report: ClientReport): string[] => {
    const found: string[] = [];
    for (const sample of SAMPLES) if (leaks(report, sample)) found.push(`leaks ${sample}`);
    if (JSON.stringify(report).includes(JOB)) found.push('carries the job id');
    if (carriesLocation(report)) found.push('carries a location');
    for (const field of Object.keys(report)) {
      if (!ALLOWED.includes(field)) found.push(`field ${field}`);
    }
    return found;
  };

  it('the T-TF-5 stream is the full 5000 seeded reports and the valid mixes do pass (T-TF-5)', () => {
    expect(seededReports()).toHaveLength(T_TF_5_TOTAL);
    let passed = 0;
    for (let from = 0; from < T_TF_5_TOTAL; from += T_TF_5_SLICE) passed += delivered(from).length;
    expect(passed).toBeGreaterThan(100); // the valid mixes do pass, so the test can see a leak
  }, 30_000);

  for (let from = 0; from < T_TF_5_TOTAL; from += T_TF_5_SLICE) {
    it(`never delivers a sample over seeded random reports ${String(from + 1)} to ${String(
      from + T_TF_5_SLICE,
    )} of 5000 mixing valid and customer values (T-TF-5)`, () => {
      const seen = delivered(from);
      const problems = seen.flatMap((report) =>
        problemsOf(report).map((p) => `${JSON.stringify(report)}: ${p}`),
      );
      expect(problems).toEqual([]);
    }, 30_000);
  }
});
