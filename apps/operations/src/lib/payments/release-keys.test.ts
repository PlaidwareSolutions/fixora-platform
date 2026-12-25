import { describe, expect, it } from 'vitest';

import { PAYOUT_ID, PERSON_ID, payout, release } from './fixtures';
import { type HeldRelease, RELEASE_KEYS_ITEM, createReleaseKeys, stillOpen } from './release-keys';

/** The request code kept for a payout release with no final answer (FIX-OPSW-008 D-15). */
const KEY = '55555555-5555-4555-8555-555555555555';
const HELD: HeldRelease = { kind: 'release', key: KEY, version: 3, reason: 'Checked' };
const OTHER = '0c1d2e3f-4a5b-4c6d-8e7f-000000800999';

function memory() {
  const items = new Map<string, string>();
  return {
    items,
    storage: {
      getItem: (name: string) => items.get(name) ?? null,
      setItem: (name: string, value: string) => void items.set(name, value),
      removeItem: (name: string) => void items.delete(name),
    },
  };
}

describe('the kept request', () => {
  it('survives a reload for the same person, in one named entry', () => {
    const { items, storage } = memory();
    createReleaseKeys(() => storage).keep(PERSON_ID, PAYOUT_ID, HELD);
    // a new page: another instance over the same tab storage
    expect(createReleaseKeys(() => storage).read(PERSON_ID, PAYOUT_ID)).toEqual(HELD);
    expect([...items.keys()]).toEqual([RELEASE_KEYS_ITEM]);
  });

  it('is never read by another person, and is gone once one looks', () => {
    const { items, storage } = memory();
    const keys = createReleaseKeys(() => storage);
    keys.keep(PERSON_ID, PAYOUT_ID, HELD);
    expect(keys.read(OTHER, PAYOUT_ID)).toBeUndefined();
    expect(items.size).toBe(0);
    expect(keys.read(PERSON_ID, PAYOUT_ID)).toBeUndefined();
  });

  it('removes one payout’s entry and leaves another’s; nothing is left when the last goes', () => {
    const { items, storage } = memory();
    const keys = createReleaseKeys(() => storage);
    keys.keep(PERSON_ID, PAYOUT_ID, HELD);
    keys.keep(PERSON_ID, OTHER, { ...HELD, key: 'k2' });
    keys.remove(PAYOUT_ID);
    expect(keys.read(PERSON_ID, PAYOUT_ID)).toBeUndefined();
    expect(keys.read(PERSON_ID, OTHER)?.key).toBe('k2');
    keys.remove(OTHER);
    expect(items.size).toBe(0);
  });

  it('is dropped when the payout as read no longer needs it, and only then', () => {
    const cases = [
      // no answer arrived: the payout is where it was
      [payout({ state: 'HOLD', version: 3 }), true],
      // asked, and the request is not settled
      [payout({ state: 'RELEASE_PENDING', version: 4, release_requests: [release()] }), true],
      [
        payout({
          state: 'RELEASE_PENDING',
          version: 4,
          release_requests: [release({ resolution: 'RECONCILIATION' })],
        }),
        false,
      ],
      // moved by someone or something else
      [payout({ state: 'HOLD', version: 5 }), false],
      [payout({ state: 'RELEASE_PENDING', version: 6, release_requests: [release()] }), false],
      [payout({ state: 'RELEASED', version: 5 }), false],
      [payout({ state: 'PAID', version: 6 }), false],
      [payout({ state: 'FAILED', version: 5 }), false],
    ] as const;
    for (const [read, open] of cases) {
      const { items, storage } = memory();
      const keys = createReleaseKeys(() => storage);
      keys.keep(PERSON_ID, PAYOUT_ID, HELD);
      expect(stillOpen(HELD, read), `${read.state} ${String(read.version)}`).toBe(open);
      keys.reconcile(PERSON_ID, read);
      expect(items.size).toBe(open ? 1 : 0);
    }
    // a retry was asked from FAILED, not from HOLD
    const retry: HeldRelease = { ...HELD, kind: 'retry' };
    expect(stillOpen(retry, payout({ state: 'FAILED', version: 3 }))).toBe(true);
    expect(stillOpen(retry, payout({ state: 'HOLD', version: 3 }))).toBe(false);
  });

  it('a start of a stuck payout is open until the version moved and its own request ended', () => {
    const start: HeldRelease = { ...HELD, kind: 'start' };
    const stuck = release({ resolution: 'RECONCILIATION' });
    const pending = (version: number, last = stuck) =>
      payout({ state: 'RELEASE_PENDING', version, release_requests: [stuck, last] });
    // no answer arrived: the payout is as it was, with its earlier request ended
    expect(stillOpen(start, pending(3))).toBe(true);
    expect(stillOpen(start, pending(4, release()))).toBe(true);
    // its own request ended too: a new start is a new request
    expect(stillOpen(start, pending(4))).toBe(false);
    expect(stillOpen(start, pending(5, release()))).toBe(false);
    for (const state of ['HOLD', 'FAILED', 'PAID', 'RELEASED'] as const) {
      expect(stillOpen(start, payout({ state, version: 3 })), state).toBe(false);
    }
    // a release at the same version of a pending payout is not a start
    expect(stillOpen(HELD, pending(3))).toBe(false);
    const { storage } = memory();
    createReleaseKeys(() => storage).keep(PERSON_ID, PAYOUT_ID, start);
    expect(createReleaseKeys(() => storage).read(PERSON_ID, PAYOUT_ID)).toEqual(start);
  });

  it('a storage that is missing, refuses or holds something else keeps nothing and never throws', () => {
    const refuses = {
      getItem: () => {
        throw new Error('refused');
      },
      setItem: () => {
        throw new Error('refused');
      },
      removeItem: () => {
        throw new Error('refused');
      },
    };
    for (const storage of [() => undefined, () => refuses]) {
      const keys = createReleaseKeys(storage);
      // this page still knows it, so no second request is offered beside it
      keys.keep(PERSON_ID, PAYOUT_ID, HELD);
      expect(keys.read(PERSON_ID, PAYOUT_ID)).toEqual(HELD);
      expect(keys.read(OTHER, PAYOUT_ID)).toBeUndefined();
      keys.keep(PERSON_ID, PAYOUT_ID, HELD);
      keys.remove(PAYOUT_ID);
      expect(keys.read(PERSON_ID, PAYOUT_ID)).toBeUndefined();
      keys.keep(PERSON_ID, PAYOUT_ID, HELD);
      keys.clear();
      expect(keys.read(PERSON_ID, PAYOUT_ID)).toBeUndefined();
    }
    for (const text of [
      'not json',
      '[]',
      '{"person":7,"requests":{}}',
      JSON.stringify({ person: PERSON_ID, requests: { [PAYOUT_ID]: { ...HELD, key: '' } } }),
      JSON.stringify({ person: PERSON_ID, requests: { [PAYOUT_ID]: { ...HELD, kind: 'refund' } } }),
    ]) {
      const { items, storage } = memory();
      items.set(RELEASE_KEYS_ITEM, text);
      expect(createReleaseKeys(() => storage).read(PERSON_ID, PAYOUT_ID), text).toBeUndefined();
    }
  });
});
