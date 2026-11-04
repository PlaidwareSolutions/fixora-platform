import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { ACCESS_GRANT_WAIT, waitForPropertyAccess } from './grant-wait';

const ok = (data: string): ApiResult<string> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
const fail = (status: number, code?: string): ApiResult<string> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code: code ?? (status === 404 ? 'HOME_PROPERTY_NOT_FOUND' : `E_${String(status)}`),
    message: 'm',
    retryable: false,
    details: {},
    correlationId: 'c',
  },
});

function script(answers: ApiResult<string>[]) {
  let index = 0;
  const waits: number[] = [];
  return {
    waits,
    reads: () => index,
    read: () => {
      const answer = answers[Math.min(index, answers.length - 1)] ?? fail(500);
      index += 1;
      return Promise.resolve(answer);
    },
    schedule: (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
}

describe('waitForPropertyAccess (AC-14)', () => {
  it('returns at once on success', async () => {
    const s = script([ok('p')]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: true, schedule: s.schedule });
    expect(out).toEqual({ kind: 'ready', data: 'p' });
    expect(s.waits).toEqual([]);
  });

  it('waits through 404 and stops when the grant arrives', async () => {
    const s = script([fail(404), fail(404), ok('p')]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: true, schedule: s.schedule });
    expect(out.kind).toBe('ready');
    expect(s.waits).toEqual([500, 1_000]);
  });

  it('backs off to the ceiling and ends in the pending state at the bound', async () => {
    const s = script([fail(404)]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: true, schedule: s.schedule });
    expect(out).toEqual({ kind: 'pending' });
    expect(s.waits.slice(0, 4)).toEqual([500, 1_000, 2_000, 4_000]);
    expect(Math.max(...s.waits)).toBe(ACCESS_GRANT_WAIT.maxDelayMs);
    expect(s.waits.reduce((a, b) => a + b, 0)).toBe(ACCESS_GRANT_WAIT.totalMs);
  });

  it('makes a 404 final at once when no grant is expected', async () => {
    const s = script([fail(404)]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: false, schedule: s.schedule });
    expect(out.kind).toBe('not_found');
    expect(s.reads()).toBe(1);
    expect(s.waits).toEqual([]);
  });

  it.each([400, 401, 403, 500, 503])('never retries %i', async (status) => {
    const s = script([fail(status), ok('p')]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: true, schedule: s.schedule });
    expect(out.kind).toBe('failed');
    expect(s.reads()).toBe(1);
  });

  it('treats a 404 with any other code as final, not as the access window', async () => {
    const s = script([fail(404, 'API_ROUTE_NOT_FOUND'), ok('p')]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: true, schedule: s.schedule });
    expect(out.kind).toBe('not_found');
    expect(s.reads()).toBe(1);
    expect(s.waits).toEqual([]);
  });

  it('never retries a network failure', async () => {
    const s = script([{ ok: false, failure: { kind: 'network', correlationId: 'c' } }]);
    const out = await waitForPropertyAccess(s.read, { expectGrant: true, schedule: s.schedule });
    expect(out.kind).toBe('failed');
  });

  it('stops on abort without another read', async () => {
    const controller = new AbortController();
    const s = script([fail(404)]);
    const schedule = (ms: number) => {
      s.waits.push(ms);
      controller.abort();
      return Promise.resolve();
    };
    const out = await waitForPropertyAccess(s.read, {
      expectGrant: true,
      signal: controller.signal,
      schedule,
    });
    expect(out).toEqual({ kind: 'aborted' });
    expect(s.reads()).toBe(1);
  });

  it('does not read when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const s = script([ok('p')]);
    const out = await waitForPropertyAccess(s.read, {
      expectGrant: true,
      signal: controller.signal,
    });
    expect(out.kind).toBe('aborted');
    expect(s.reads()).toBe(0);
  });
});
