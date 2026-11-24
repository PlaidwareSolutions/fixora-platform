import { AppError } from '@fixora/platform-errors';
import { describe, expect, it } from 'vitest';

import type { AvailabilityWindowRecord, ServiceRequest } from '../../domain/aggregates/model.js';
import { CONTEXT_INVALID } from '../commands/application.test-support.js';
import type { FulfillmentRuntime } from '../commands/runtime.js';
import { arrivalMinutesByRequest, timeZonesByRegion } from './technician-schedule-facts.js';

const window = {
  id: 'w1',
  serviceRequestId: 'a',
  startsAt: new Date('2026-11-12T09:00:00Z'),
  endsAt: new Date('2026-11-12T17:00:00Z'),
} as unknown as AvailabilityWindowRecord;
const request = (id: string, scope: Record<string, unknown> | null): ServiceRequest =>
  ({
    id,
    geographyScope: scope,
    requestedAt: new Date('2026-11-10T09:00:00Z'),
  }) as unknown as ServiceRequest;

const VALUES = {
  bookableTradeCodes: ['PLUMBING'],
  arrivalWindowMinutes: 120,
  leadDays: 1,
  horizonDays: 14,
  maxReschedulesPerSide: 2,
};

function runtime(values: Record<string, unknown> = VALUES) {
  const previews: unknown[] = [];
  let reads = 0;
  const rt = {
    policy: {
      preview: (ask: unknown) => {
        previews.push(ask);
        return Promise.resolve({
          policyName: 'fulfillment.scheduling',
          policyVersion: 'v1',
          outcome: 'deny',
          reasonCodes: ['TOO_SOON'],
        });
      },
      valuesOf: () => {
        reads += 1;
        return Promise.resolve(values);
      },
      evaluate: () => Promise.reject(new Error('a read never evaluates')),
    },
  } as unknown as FulfillmentRuntime;
  return { rt, previews, reads: () => reads };
}

describe('the arrival length of a page (FIX-TECH-020)', () => {
  it('one preview per distinct scope (key order ignored), one values read per version; the length when the version allows the request', async () => {
    const { rt, previews, reads } = runtime();
    const got = await arrivalMinutesByRequest(rt, [
      { request: request('a', { geography: { market: 'm', country: 'US' } }), windows: [window] },
      { request: request('b', { geography: { country: 'US', market: 'm' } }), windows: [window] },
      { request: request('c', { geography: { market: 'n' } }), windows: [window] },
    ]);
    expect([...got.entries()]).toEqual([
      ['a', 120],
      ['b', 120],
      ['c', 120],
    ]);
    expect(previews).toHaveLength(2);
    expect(reads()).toBe(1);
  });

  it('no stored scope is null with no preview; a request whose windows cannot be asked lets the next of its scope ask', async () => {
    const { rt, previews } = runtime();
    const got = await arrivalMinutesByRequest(rt, [
      { request: request('none', null), windows: [window] },
      { request: request('empty', { geography: {} }), windows: [] },
      { request: request('ok', { geography: {} }), windows: [window] },
    ]);
    expect(got.get('none')).toBeNull();
    expect(got.get('empty')).toBeNull(); // the command could not evaluate it either (review M1)
    expect(got.get('ok')).toBe(120);
    expect(previews).toHaveLength(1);
  });

  it('a value that is not a number, a failed values read, no port: null (never a default)', async () => {
    const entries = [{ request: request('a', { geography: {} }), windows: [window] }];
    expect(
      (await arrivalMinutesByRequest(runtime({ arrivalWindowMinutes: '120' }).rt, entries)).get(
        'a',
      ),
    ).toBeNull();
    const failing = runtime();
    (failing.rt.policy as unknown as { valuesOf: () => Promise<never> }).valuesOf = () =>
      Promise.reject(new Error('x'));
    expect((await arrivalMinutesByRequest(failing.rt, entries)).get('a')).toBeNull();
    expect(
      (await arrivalMinutesByRequest({ policy: undefined } as never, entries)).get('a'),
    ).toBeNull();
  });
});

describe('review M1: a version that denies the request states no length', () => {
  it('too soon, too far and too short are null, by the policy own evaluation, with no extra call', async () => {
    const entries = [{ request: request('a', { geography: {} }), windows: [window] }];
    // the window starts 48 hours after the request: a three-day lead is too soon
    for (const values of [
      { ...VALUES, leadDays: 3 },
      { ...VALUES, horizonDays: 1, leadDays: 0 },
      { ...VALUES, arrivalWindowMinutes: 600 },
    ]) {
      const { rt, previews, reads } = runtime(values);
      expect((await arrivalMinutesByRequest(rt, entries)).get('a')).toBeNull();
      expect([previews.length, reads()]).toEqual([1, 1]);
    }
  });

  it('per request within one scope: one allowed, one denied', async () => {
    const late = {
      ...window,
      startsAt: new Date('2026-11-30T09:00:00Z'),
      endsAt: new Date('2026-11-30T17:00:00Z'),
    } as unknown as AvailabilityWindowRecord;
    const { rt, previews } = runtime();
    const got = await arrivalMinutesByRequest(rt, [
      { request: request('ok', { geography: {} }), windows: [window] },
      { request: request('far', { geography: {} }), windows: [late] },
    ]);
    expect([got.get('ok'), got.get('far')]).toEqual([120, null]);
    expect(previews).toHaveLength(1);
  });
});

describe('review note: a context the schema refuses lets the next request of the scope ask', () => {
  it('CONTEXT_INVALID for the first request is not "no version": the second asks and both get the length', async () => {
    const { rt, previews } = runtime();
    const base = (rt.policy as unknown as { preview: (ask: unknown) => Promise<unknown> }).preview;
    let first = true;
    (rt.policy as unknown as { preview: (ask: unknown) => Promise<unknown> }).preview = (ask) => {
      if (first) {
        first = false;
        previews.push(ask);
        return Promise.reject(new AppError(CONTEXT_INVALID));
      }
      return base(ask);
    };
    const got = await arrivalMinutesByRequest(rt, [
      { request: request('a', { geography: {} }), windows: [window] },
      { request: request('b', { geography: {} }), windows: [window] },
    ]);
    expect([got.get('a'), got.get('b')]).toEqual([120, 120]);
    expect(previews).toHaveLength(2);
  });
});

describe('the zones of a page', () => {
  it('one call for the distinct regions; none without a region or a port; a failure is unknown', async () => {
    const calls: string[][] = [];
    const port = {
      timeZonesOf: (ids: readonly string[]) => {
        calls.push([...ids]);
        return Promise.resolve(new Map([['r1', 'America/Chicago']]));
      },
    };
    const zones = await timeZonesByRegion(port, ['r1', null, 'r1', 'r2']);
    expect(calls).toEqual([['r1', 'r2']]);
    expect(zones.get('r1')).toBe('America/Chicago');
    expect(zones.get('r2')).toBeUndefined();
    expect((await timeZonesByRegion(port, [null])).size).toBe(0);
    expect(calls).toHaveLength(1);
    expect((await timeZonesByRegion(undefined, ['r1'])).size).toBe(0);
    const failing = { timeZonesOf: () => Promise.reject(new Error('down')) };
    expect((await timeZonesByRegion(failing, ['r1'])).size).toBe(0);
  });
});
