import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createRecentCreationStore } from '../property/recent-creation';
import { PROPERTY_NOT_FOUND_CODE } from '../property/grant-wait';
import { gatedRead } from './gated-read';

const ok = {
  ok: true,
  data: 'twin',
  status: 200,
  replayed: false,
  correlationId: 'c',
} as unknown as ApiResult<string>;
const notYet = {
  ok: false,
  failure: {
    kind: 'api',
    status: 404,
    code: PROPERTY_NOT_FOUND_CODE,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'c',
  },
} as unknown as ApiResult<string>;

function setup(answers: ApiResult<string>[]) {
  const store = createRecentCreationStore();
  store.add('p1');
  const waits: number[] = [];
  let retrying = 0;
  const queue = [...answers];
  return {
    store,
    waits,
    retried: () => retrying,
    run: () =>
      gatedRead({
        propertyId: 'p1',
        store,
        read: () => Promise.resolve(queue.shift() ?? notYet),
        signal: new AbortController().signal,
        onRetrying: () => {
          retrying += 1;
        },
        schedule: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
  };
}

describe('gatedRead (AC-07, AC-12)', () => {
  it('waits for a just-created property, says it is retrying, then returns the data and forgets the id', async () => {
    const t = setup([notYet, notYet, ok]);
    expect(await t.run()).toEqual({ ok: true, data: 'twin' });
    expect(t.waits).toHaveLength(2);
    expect(t.retried()).toBe(2);
    expect(t.store.has('p1')).toBe(false);
  });

  it('does not say it is retrying when the first read succeeds', async () => {
    const t = setup([ok]);
    await t.run();
    expect(t.retried()).toBe(0);
  });

  it('after a successful read a later 404 (revoked access) is final at once: no wait, no pending', async () => {
    const t = setup([ok, notYet]);
    await t.run();
    const after = await t.run();
    expect(after).not.toBe('pending');
    expect(after).toMatchObject({ ok: false, failure: { status: 404 } });
    expect(t.waits).toHaveLength(0);
    expect(t.retried()).toBe(0);
  });

  it('keeps waiting while the id has never been read, and ends at pending when the bound is spent', async () => {
    const t = setup([]);
    expect(await t.run()).toBe('pending');
    expect(t.store.has('p1')).toBe(true);
  });
});
