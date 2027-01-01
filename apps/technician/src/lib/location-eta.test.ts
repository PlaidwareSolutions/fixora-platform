import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { ActionIntent } from './action-intents';
import { sendProgress } from './appointment-actions';
import { LOCATION_ETA, PROGRESS_BODY } from './location-eta';
import { carriesLocation } from './location-eta.test-support';

/**
 * FIX-TECH-018: with OD-W4-05 and OD-W4-06 open (option A of each, fail closed), the technician app
 * requests no location permission, reads no position, sends no coordinates, offers no arrival
 * estimate and promises no location in its words. The scans run over every non-test source file of
 * the app (pages and the proxy included), comments stripped.
 */
const SRC = resolve(import.meta.dirname, '..');
const GUARD = 'lib/location-eta.ts';
const HEADER = 'lib/security-headers.ts';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test(?:-support)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}
const names = sources(SRC).map((f) => relative(SRC, f).split(sep).join('/'));
const code = (name: string): string =>
  readFileSync(join(SRC, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
/** The screen files: everything a person can read. */
const screens = names.filter((n) => n.startsWith('components/') || n.startsWith('app/'));

/**
 * Every identifier-like token of `text` split into its lower-case words (camelCase, PascalCase and
 * snake_case and kebab-case alike): `minutesToArrival` is `minutes to arrival`, `eta_minutes` is
 * `eta minutes`, `arrival-estimate` is `arrival estimate`.
 */
function identifiers(text: string): { readonly token: string; readonly words: string[] }[] {
  return [...text.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*(?:-[A-Za-z0-9_$]+)*/g)].map((m) => ({
    token: m[0],
    words: m[0]
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[\s_$-]+/)
      .filter((w) => w !== '')
      .map((w) => w.toLowerCase()),
  }));
}

/** The form controls of a screen file, as `tag type id name` (attribute text as written). */
function controlsOf(text: string): string[] {
  const found: string[] = [];
  for (const open of text.matchAll(/<(input|select|textarea)\b/g)) {
    let depth = 0;
    let end = open.index + open[0].length;
    for (; end < text.length; end += 1) {
      const ch = text[end];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      else if (ch === '>' && depth === 0) break;
    }
    const tag = text.slice(open.index, end);
    const attr = (key: string): string => {
      const at = new RegExp(`\\s${key}=`).exec(tag);
      if (at === null) return '-';
      const from = at.index + at[0].length;
      if (tag[from] === '"') return tag.slice(from, tag.indexOf('"', from + 1) + 1);
      let level = 0;
      for (let k = from; k < tag.length; k += 1) {
        if (tag[k] === '{') level += 1;
        else if (tag[k] === '}' && (level -= 1) === 0) return tag.slice(from, k + 1);
      }
      return tag.slice(from);
    };
    found.push(`${open[1] ?? ''} type=${attr('type')} id=${attr('id')} name=${attr('name')}`);
  }
  return found;
}

describe('FIX-TECH-018 the guard', () => {
  it('states option A of both decisions and cannot be changed at run time', () => {
    expect(LOCATION_ETA).toEqual({
      requestsLocationPermission: false,
      sendsCoordinates: false,
      offersArrivalEstimate: false,
    });
    expect(Object.isFrozen(LOCATION_ETA)).toBe(true);
    expect(PROGRESS_BODY).toEqual({});
    expect(Object.isFrozen(PROGRESS_BODY)).toBe(true);
  });

  it('carriesLocation finds a position or estimate key at any depth and reads no value', () => {
    for (const body of [
      { latitude: 1 },
      { lng: 1 },
      { coords: { a: 1 } },
      { nested: { deeper: [{ position: null }] } },
      [{ LOCATION: 'x' }],
      { eta: 5 },
      { arrival_eta: 5 },
      { eta_minutes: 5 },
      { estimated_arrival_at: 'x' },
      { arrival_estimate: 'x' },
      { accuracy: 3, heading: 0, speed: 0, altitude: 0 },
    ]) {
      expect(carriesLocation(body), JSON.stringify(body)).toBe(true);
    }
    for (const body of [
      {},
      null,
      'latitude',
      42,
      { starts_at: 'x', ends_at: 'y' },
      { reason_code: 'OTHER' },
      { address: '1 Main St, 29.7 -95.4' },
      { expected_version: 2, description: 'latitude 29.7', observed_at: 'x' },
      { beta: 1, theta: 2, metadata: {} },
    ]) {
      expect(carriesLocation(body), JSON.stringify(body)).toBe(false);
    }
    // deeper than the bound counts as carrying one (fail closed)
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 12; i += 1) deep = { a: deep };
    expect(carriesLocation(deep)).toBe(true);
  });
});

describe('FIX-TECH-018 the taps send no coordinates', () => {
  const ok: ApiResult<unknown> = {
    ok: true,
    status: 200,
    data: {
      appointment: {
        id: 'a1',
        service_request_id: 'r1',
        state: 'EN_ROUTE',
        window_starts_at: '2030-01-06T15:00:00Z',
        window_ends_at: '2030-01-06T17:00:00Z',
        version: 4,
      },
    },
    replayed: false,
    correlationId: 'c',
  };
  const session = {
    withRenewal: <T>(call: () => Promise<T>) => call(),
    // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
    current: () => true,
  } as never;
  const intent = (
    action: 'en_route' | 'arrived',
    payload: Record<string, unknown>,
  ): ActionIntent => ({
    subjectId: 'a1',
    // owner-bind (merged with FIX-TECH-018 on the final tip): every action intent names its owner
    ownerId: '44444444-4444-4444-8444-444444444444',
    action,
    idempotencyKey: '11111111-1111-4111-8111-111111111111',
    correlationId: '22222222-2222-4222-8222-222222222222',
    payload,
    createdAt: 1,
  });

  it('the progress taps send exactly the frozen empty body, whatever the intent holds', async () => {
    for (const action of ['en_route', 'arrived'] as const) {
      const seen: { operation: string; input: { body?: unknown } }[] = [];
      const api = {
        call: (operation: string, input: { body?: unknown }) => {
          seen.push({ operation, input });
          return Promise.resolve(ok);
        },
      } as never;
      await sendProgress(
        api,
        session,
        'a1',
        intent(action, { latitude: 29.7, longitude: -95.4, eta_minutes: 12 }),
      );
      expect(seen, action).toHaveLength(1);
      expect(seen[0]?.operation).toBe(
        action === 'arrived' ? 'markTechnicianArrived' : 'markTechnicianEnRoute',
      );
      expect(seen[0]?.input.body).toBe(PROGRESS_BODY);
      expect(JSON.stringify(seen[0]?.input.body)).toBe('{}');
      expect(carriesLocation(seen[0]?.input)).toBe(false);
    }
  });

  it('sendProgress builds its body from the guard alone', () => {
    const text = code('lib/appointment-actions.ts');
    const start = text.indexOf('export function sendProgress(');
    const end = text.indexOf('\n}\n', start);
    const fn = text.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(fn.match(/\bbody:/g)).toEqual(['body:']);
    expect(fn).toMatch(/\bbody: PROGRESS_BODY,/);
  });
});

describe('FIX-TECH-018 source scans', () => {
  it('scans the whole app, pages and proxy included', () => {
    expect(names).toContain('proxy.ts');
    expect(names).toContain('components/appointment-detail.tsx');
    expect(names.some((n) => n.startsWith('app/'))).toBe(true);
    expect(names.length).toBeGreaterThanOrEqual(80);
  });

  it('no geolocation or Permissions API: nothing can raise a location prompt', () => {
    for (const name of names) {
      const text = code(name);
      expect(text, name).not.toMatch(
        /navigator\s*(\.|\[\s*['"`])\s*(geolocation|permissions)\b|getCurrentPosition|watchPosition|clearWatch|GeolocationPosition|PositionOptions|permissions\s*\.\s*(query|request|revoke)\b/,
      );
      // the bare word catches bracket access and destructuring; the header that DENIES it is the
      // one exception, and there it is only ever `geolocation=()`
      const words = text.match(/geolocation\S*/gi) ?? [];
      if (name === HEADER) expect(words, name).toEqual(["geolocation=()',"]);
      else if (name !== GUARD) expect(words, name).toEqual([]);
    }
  });

  it('no coordinate or estimate field or identifier in any source but the guard', () => {
    for (const name of names.filter((n) => n !== GUARD)) {
      // the guard's own module path is the one allowed mention
      const text = code(name).replace(/from '\.\/location-eta';/g, '');
      expect(text, name).not.toMatch(
        /\b(lat|lng|latitude|longitude|coords|coordinates|altitude|geo)\b/i,
      );
      expect(text, name).not.toMatch(
        /\b(eta|etas)\b|eta_|_eta\b|estimated_?arrival|arrival_?estimate|recalculate_?eta|\bestimat/i,
      );
      // a style's `position: 'absolute'` is layout, not a reading
      expect(text, name).not.toMatch(
        /\bposition\s*:(?!\s*['"](absolute|relative|fixed|static|sticky)['"])/,
      );
    }
  });

  it('review m1: no identifier, key or test id names a position, an arrival estimate or an ETA, in any case style', () => {
    // a compound name holding one of these words is refused (`minutesToArrival`, `etaMinutes`,
    // `arrival_estimate`, `user-lat`, `positionWatch`); the single words are the scan above
    const BANNED =
      /^(arrival|arrivals|arrive|arrives|arriving|eta|etas|lat|lng|lon|latitude|longitude|coord|coords|coordinate|coordinates|geo|position|positions|estimate|estimates|estimated|estimation)$/;
    // the named exceptions, each the BOOKED arrival window (FIX-TECH-020), whose length the server
    // states (`arrival_window_minutes`): a window the technician chooses, not an estimate of arrival
    const ALLOWED: Readonly<Record<string, readonly string[]>> = {
      // the job read: parses the server's window length into `arrivalMinutes`
      'lib/jobs.ts': ['arrival_window_minutes', 'arrivalMinutes', 'arrivalOf'],
      // the visit-time rules: windows of exactly the server-stated length
      'lib/visit-time.ts': ['arrivalMinutes'],
      // the visit-time screen: the "no window length stated" state and its heading id
      'components/visit-time.tsx': [
        'arrivalMinutes',
        'no_arrival',
        'visit_no_arrival',
        'visit-no-arrival',
      ],
      // the guard itself states that nothing is sent or offered
      [GUARD]: ['LOCATION_ETA', 'sendsCoordinates', 'offersArrivalEstimate'],
    };
    for (const name of names) {
      const text = code(name).replace(/from '\.\/location-eta';/g, '');
      const found = [
        ...new Set(
          identifiers(text)
            .filter((t) => t.words.length > 1 && t.words.some((w) => BANNED.test(w)))
            .map((t) => t.token),
        ),
      ].sort();
      expect(found, name).toEqual([...(ALLOWED[name] ?? [])].sort());
    }
  });

  it('no operation that carries a location or an estimate is ever called', () => {
    for (const name of names) {
      const text = code(name);
      expect(text, name).not.toMatch(/updateOperationalLocation|UpdateOperationalLocation/);
      expect(text, name).not.toMatch(/\/technician\/location|RecalculateETA|recalculateEta/i);
      for (const call of text.matchAll(/\.call\(\s*'([A-Za-z0-9]+)'/g)) {
        expect(call[1], name).not.toMatch(/location|eta(?![a-z])|position|estimate/i);
      }
    }
  });

  it('review m2: offers no arrival estimate: every form control of every screen is on a named list', () => {
    // every screen file (components and pages); a file not listed holds NO form control, and a
    // listed file holds exactly the controls named (tag, type, id, name as written)
    const ALLOWED: Readonly<Record<string, readonly string[]>> = {
      // FIX-TECH-004: rescheduling (a new window, typed in the zone of this device) and the cancel reason
      'components/appointment-detail.tsx': [
        'input type="datetime-local" id="new-start" name=-',
        'input type="datetime-local" id="new-end" name=-',
        'input type="radio" id=- name="reason"',
      ],
      // FIX-TECH-004: the technician's own availability windows
      'components/availability.tsx': [
        'input type="datetime-local" id={`start-${String(index)}`} name=-',
        'input type="datetime-local" id={`end-${String(index)}`} name=-',
      ],
      // FIX-TECH-010: the evidence kind and the photo (camera or file)
      'components/evidence.tsx': [
        'input type="radio" id={`evidence-kind-${k}`} name="evidence-kind"',
        'input type="file" id="evidence-camera" name=-',
        'input type="file" id="evidence-file" name=-',
      ],
      // FIX-TECH-007: the finding text
      'components/findings.tsx': ['textarea type=- id="finding-input" name=-'],
      // FIX-TECH-011: a part's words (the shared field: text area or one-line text)
      // FIX-SVC-008 Part B: "Fitted to" (none, then one radio per offered equipment item)
      'components/parts.tsx': [
        'textarea type=- id=- name=-',
        'input type="text" id=- name=-',
        'input type="radio" id="part-equipment-none" name="part-equipment"',
        'input type="radio" id={id} name="part-equipment"',
      ],
      // FIX-TECH-023: a photo of a label (one drawn control: the camera, and the library)
      'components/label-photo/label-photo.tsx': ['input type="file" id=- name=-'],
      // FIX-TECH-022: the task's words
      'components/tasks.tsx': ['textarea type=- id={id} name=-'],
      // FIX-TECH-021: the technician's price entry
      'components/price-fields.tsx': ['input type="text" id={id} name=-'],
      // FIX-TECH-009: the scope after the change and the path after a rejection
      'components/scope-change.tsx': [
        'textarea type=- id="change-input" name=-',
        'input type="radio" id="path-resume" name="path-choice"',
        'input type="radio" id="path-cancel" name="path-choice"',
      ],
      // FIX-TECH-008: the scope text
      'components/scope.tsx': ['textarea type=- id="scope-input" name=-'],
      // FIX-TECH-001: sign-in (test token in development, emailed code, email address)
      'components/sign-in-methods.tsx': [
        'input type=- id={`${idPrefix}-fixture-token`} name="fixture-token"',
        'input type=- id={`${idPrefix}-code`} name="code"',
        'input type="email" id={`${idPrefix}-email`} name="email"',
      ],
      // FIX-TECH-020: the day and the start of the BOOKED arrival window (server-stated length)
      'components/visit-time.tsx': [
        'select type=- id="visit-date" name=-',
        'select type=- id="visit-start" name=-',
      ],
    };
    for (const listed of Object.keys(ALLOWED)) expect(screens, listed).toContain(listed);
    for (const name of screens) {
      expect(controlsOf(code(name)), name).toEqual(ALLOWED[name] ?? []);
    }
  });

  it('no words that promise location or tracking; the one sentence about it denies it', () => {
    for (const name of screens) {
      const text = code(name).replace(/\s+/g, ' ');
      expect(text, name).not.toMatch(/\btrack(s|ed|ing|er)\b/i);
      expect(text, name).not.toMatch(
        /live location|real[- ]time location|background location|location sharing|share[sd]? (your )?location|location (is )?(shared|sent|on|used)|see where you are|where you are\b|follow your|on the map/i,
      );
      for (const sentence of text.match(
        /[^.>{}"]*\b(your|my|the technician's) location\b[^.<{}"]*/gi,
      ) ?? []) {
        expect(sentence, name).toMatch(/\bdoes not (read or send|use|read|send)\b/);
      }
    }
    // the denial is said where the maps hand-off is offered (FIX-TECH-005 D4)
    expect(code('components/appointment-detail.tsx').replace(/\s+/g, ' ')).toContain(
      'Fixora does not read or send your location.',
    );
  });

  it('the response header denies location to the page whatever the browser would allow', () => {
    expect(code(HEADER)).toMatch(/'permissions-policy': '[^']*\bgeolocation=\(\)/);
  });
});
