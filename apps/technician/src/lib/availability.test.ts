import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it, vi } from 'vitest';

import type { ActionIntent } from './action-intents';
import {
  AVAILABILITY_OPERATIONS,
  MAX_WINDOWS,
  bodyOf,
  buildSave,
  draftOf,
  inZoneNow,
  instantOf,
  isDirty,
  loadAvailability,
  resolvesSave,
  rowOf,
  sendAvailability,
  settleSave,
} from './availability';

const failure = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const down = (kind: 'network' | 'timeout'): ApiResult<never> => ({
  ok: false,
  failure: { kind, correlationId: 'ref-1' },
});
const ok = <T>(data: T, replayed = false): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed,
  correlationId: 'c',
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(queue.shift() ?? down('network'));
      },
    } as never,
  };
}
const session = {
  withRenewal: <T>(call: () => Promise<T>) => call(),
  // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
  current: () => true,
} as never;
const instant = { sleep: () => Promise.resolve(), backoffMs: 0 };
const held = {
  technicianId: 't1',
  version: 4,
  windows: [{ startsAt: '2030-01-05T15:00:00Z', endsAt: '2030-01-05T19:00:00Z' }],
};
const stored = (payload: Record<string, unknown>): ActionIntent => ({
  subjectId: 't1',
  action: 'availability',
  ownerId: 'user-a',
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  correlationId: '22222222-2222-4222-8222-222222222222',
  payload,
  createdAt: 1,
});

describe('reading and drafting', () => {
  it('names exactly the read and the write', () => {
    expect([...AVAILABILITY_OPERATIONS].sort()).toEqual(['getMyAvailability', 'setMyAvailability']);
  });
  it('reads the server windows and version through an allowlist', async () => {
    const { api } = scripted(
      ok({
        technician_id: 't1',
        version: 4,
        windows: [
          { starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z', note: 'HOSTILE' },
        ],
        phone: '555-0100',
      }),
    );
    const answer = await loadAvailability(api, 't1', 'c');
    expect(answer.ok && answer.data).toEqual(held);
    expect(JSON.stringify(answer)).not.toMatch(/HOSTILE|555/);
  });
  it('the draft is the server list as text in the zone of the device, with the instants it was given', () => {
    expect(draftOf(held)).toEqual([
      {
        start: '2030-01-05T09:00',
        end: '2030-01-05T13:00',
        givenStart: { text: '2030-01-05T09:00', iso: '2030-01-05T15:00:00Z' },
        givenEnd: { text: '2030-01-05T13:00', iso: '2030-01-05T19:00:00Z' },
      },
    ]);
  });
});

describe('the complete replacement list (D10)', () => {
  it('builds the whole list at the read version, skipping fully blank rows', () => {
    const built = buildSave(
      [
        { start: '2030-01-05T09:00', end: '2030-01-05T13:00' },
        { start: '', end: '' },
      ],
      4,
    );
    expect(built).toEqual({
      ok: true,
      payload: {
        expected_version: 4,
        windows: [{ starts_at: '2030-01-05T15:00:00.000Z', ends_at: '2030-01-05T19:00:00.000Z' }],
      },
    });
  });
  it('an empty list is a valid replacement (nothing available)', () => {
    expect(buildSave([], 2)).toEqual({ ok: true, payload: { expected_version: 2, windows: [] } });
  });
  it('refuses a half-filled or reversed row and says which', () => {
    expect(buildSave([{ start: '2030-01-05T15:00', end: '' }], 1)).toEqual({
      ok: false,
      problem: 'incomplete',
      row: 1,
    });
    expect(
      buildSave(
        [
          { start: '2030-01-05T15:00', end: '2030-01-05T19:00' },
          { start: '2030-01-06T19:00', end: '2030-01-06T15:00' },
        ],
        1,
      ),
    ).toEqual({ ok: false, problem: 'order', row: 2 });
  });
  it('holds the contract bound and no policy: a one-minute window in the past is not refused here', () => {
    const many = Array.from({ length: MAX_WINDOWS + 1 }, () => ({
      start: '2030-01-05T15:00',
      end: '2030-01-05T19:00',
    }));
    expect(buildSave(many, 1)).toEqual({ ok: false, problem: 'too_many' });
    expect(buildSave([{ start: '2001-01-01T00:00', end: '2001-01-01T00:01' }], 1).ok).toBe(true);
  });
  it('says apart that a time does not exist because the clocks go forward', () => {
    for (const row of [
      { start: '2030-03-10T02:30', end: '2030-03-10T04:00' },
      { start: '2030-03-10T01:00', end: '2030-03-10T02:00' },
    ]) {
      expect(buildSave([row], 1)).toEqual({ ok: false, problem: 'skipped', row: 1 });
    }
  });
  it('an untouched time goes back as it came: seconds, the second of two equal hours, another zone since', () => {
    const second = rowOf('2030-11-03T07:30:00Z', '2030-11-03T09:00:59.250Z');
    expect(second).toMatchObject({ start: '2030-11-03T01:30', end: '2030-11-03T03:00' });
    const given = [{ starts_at: '2030-11-03T07:30:00Z', ends_at: '2030-11-03T09:00:59.250Z' }];
    const added = { start: '2030-11-04T09:00', end: '2030-11-04T10:00' };
    const built = buildSave([second, added], 1);
    expect(built.ok && built.payload.windows).toEqual([
      ...given,
      { starts_at: '2030-11-04T15:00:00.000Z', ends_at: '2030-11-04T16:00:00.000Z' },
    ]);
    // typed by hand, the same text is the first of the two
    expect(instantOf('2030-11-03T01:30', undefined)).toBe('2030-11-03T06:30:00.000Z');
    // changed and changed back, it is the given time again
    expect(instantOf('2030-11-03T01:30', second.givenStart)).toBe('2030-11-03T07:30:00Z');
    vi.stubEnv('TZ', 'America/Denver');
    const later = buildSave([second], 1);
    vi.unstubAllEnvs();
    expect(later.ok && later.payload.windows).toEqual(given);
  });
  it('follows the device into another zone: an untouched time is written anew, a typed one stays', () => {
    const row = rowOf('2030-01-05T15:00:00Z', '2030-01-05T19:00:00Z');
    const rows = [
      { ...row, end: '2030-01-05T14:00' },
      { start: '', end: '' },
    ];
    vi.stubEnv('TZ', 'America/Denver');
    const now = inZoneNow(rows);
    const built = buildSave(now, 1);
    vi.unstubAllEnvs();
    expect(now.map(({ start, end }) => [start, end])).toEqual([
      ['2030-01-05T08:00', '2030-01-05T14:00'],
      ['', ''],
    ]);
    // what is sent is what the form shows, in the zone it names
    expect(built.ok && built.payload.windows).toEqual([
      { starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T21:00:00.000Z' },
    ]);
  });
  it('is dirty only when the built list differs from what the server holds', () => {
    expect(isDirty(draftOf(held), held)).toBe(false);
    expect(isDirty([...draftOf(held), { start: '', end: '' }], held)).toBe(false);
    expect(
      isDirty([...draftOf(held), { start: '2030-01-06T15:00', end: '2030-01-06T16:00' }], held),
    ).toBe(true);
    expect(isDirty([{ start: 'x', end: '' }], held)).toBe(true);
  });
  it('a held window with seconds is not dirty on load (an untouched row is what the server gave)', () => {
    const withSeconds = {
      ...held,
      windows: [{ startsAt: '2030-01-05T15:00:30.250Z', endsAt: '2030-01-05T19:00:59Z' }],
    };
    expect(isDirty(draftOf(withSeconds), withSeconds)).toBe(false);
    expect(isDirty([{ start: '2030-01-05T15:01', end: '2030-01-05T19:00' }], withSeconds)).toBe(
      true,
    );
  });
});

describe('the write: stored key and stored body, pending until the server answers', () => {
  const payload = {
    expected_version: 4,
    windows: [{ starts_at: '2030-01-05T15:00:00.000Z', ends_at: '2030-01-05T19:00:00.000Z' }],
  };
  it('reads a stored payload back only when it is a body', () => {
    expect(bodyOf(payload)).toEqual(payload);
    expect(bodyOf({})).toBeUndefined();
    expect(bodyOf({ expected_version: '4', windows: [] })).toBeUndefined();
    expect(bodyOf({ expected_version: 4, windows: [null] })).toBeUndefined();
    expect(
      bodyOf({ expected_version: 4, windows: [{ starts_at: 1, ends_at: 2 }] }),
    ).toBeUndefined();
  });
  it('a lost response is retried with the SAME key and body', async () => {
    const { api, seen } = scripted(down('timeout'), ok({ id: 't1', version: 5 }, true));
    const outcome = await sendAvailability(api, session, 't1', stored(payload), instant);
    expect(settleSave(outcome)).toEqual({ kind: 'saved' });
    expect(seen.map((s) => s.operation)).toEqual(['setMyAvailability', 'setMyAvailability']);
    expect(new Set(seen.map((s) => s.input.idempotencyKey))).toEqual(
      new Set(['11111111-1111-4111-8111-111111111111']),
    );
    for (const s of seen) {
      expect(s.input.body).toEqual(payload);
      expect(s.input.params).toEqual({ technicianId: 't1' });
    }
  });
  it('a damaged stored body is never sent', async () => {
    const { api, seen } = scripted();
    const outcome = await sendAvailability(api, session, 't1', stored({ junk: true }), instant);
    expect(seen).toHaveLength(0);
    expect(outcome.ok).toBe(false);
  });
  it('settles by code: conflict, forbidden, validation, no answer, failure', async () => {
    const settle = async (answer: ApiResult<unknown>) =>
      settleSave(
        await sendAvailability(scripted(answer).api, session, 't1', stored(payload), {
          ...instant,
          attempts: 2,
        }),
      );
    expect(await settle(failure(409, 'VERSION_CONFLICT'))).toEqual({ kind: 'conflict' });
    expect(await settle(failure(403, 'AUTH_FORBIDDEN'))).toEqual({ kind: 'forbidden' });
    expect(await settle(failure(400, 'X_INVALID'))).toEqual({ kind: 'invalid' });
    expect(await settle(down('network'))).toEqual({ kind: 'unconfirmed' });
    expect(await settle(failure(404, 'SUPPLY_TECHNICIAN_NOT_FOUND'))).toEqual({
      kind: 'failed',
      state: 'not_found',
      reference: 'ref-1',
    });
    expect(resolvesSave({ kind: 'unconfirmed' })).toBe(false);
    expect(resolvesSave({ kind: 'conflict' })).toBe(true);
  });
  it('only VERSION_CONFLICT claims the list changed; any other 409 is not accepted and keeps the draft', async () => {
    const settle = async (answer: ApiResult<unknown>) =>
      settleSave(
        await sendAvailability(scripted(answer).api, session, 't1', stored(payload), {
          ...instant,
          attempts: 2,
        }),
      );
    expect(await settle(failure(409, 'SUPPLY_WRITE_CONFLICT'))).toEqual({ kind: 'not_accepted' });
    expect(await settle(failure(409, 'SUPPLY_IDEMPOTENCY_MISMATCH'))).toEqual({
      kind: 'not_accepted',
    });
    expect(await settle(failure(409, 'SOMETHING_UNKNOWN'))).toEqual({ kind: 'not_accepted' });
    expect(resolvesSave({ kind: 'not_accepted' })).toBe(true);
  });
  it('an unreadable answer (malformed 2xx, 5xx, abort) is UNKNOWN: unconfirmed, the key is kept', async () => {
    const settle = async (answer: ApiResult<unknown>) =>
      settleSave(
        await sendAvailability(scripted(answer).api, session, 't1', stored(payload), {
          ...instant,
          attempts: 1,
        }),
      );
    const malformed: ApiResult<never> = {
      ok: false,
      failure: { kind: 'malformed', status: 200, correlationId: 'ref-1' },
    };
    const aborted: ApiResult<never> = {
      ok: false,
      failure: { kind: 'aborted', correlationId: 'ref-1' },
    };
    expect(await settle(malformed)).toEqual({ kind: 'unconfirmed' });
    expect(await settle(aborted)).toEqual({ kind: 'unconfirmed' });
    expect(await settle(failure(500, 'INTERNAL_UNEXPECTED'))).toEqual({ kind: 'unconfirmed' });
  });
});
