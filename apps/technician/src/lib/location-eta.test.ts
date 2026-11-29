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
  const session = { withRenewal: <T>(call: () => Promise<T>) => call() } as never;
  const intent = (
    action: 'en_route' | 'arrived',
    payload: Record<string, unknown>,
  ): ActionIntent => ({
    subjectId: 'a1',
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

  it('offers no arrival estimate: the travel screen holds only the reschedule and cancel controls', () => {
    const detail = code('components/appointment-detail.tsx');
    const controls = [...detail.matchAll(/<(input|select|textarea)\b[^>]*>/g)].map((m) => {
      const id = /\bid="([^"]*)"/.exec(m[0])?.[1];
      const name = /\bname="([^"]*)"/.exec(m[0])?.[1];
      return `${m[1] ?? ''}:${id ?? name ?? ''}`;
    });
    expect(controls).toEqual(['input:new-start', 'input:new-end', 'input:reason']);
    expect(detail).not.toMatch(/<(select|textarea)\b/);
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
