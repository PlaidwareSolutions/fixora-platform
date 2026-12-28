import { describe, expect, it, vi } from 'vitest';

import { P, WO2, historyPage, wireEntry } from '../history/fixtures.test-support';
import { parseHistoryPage } from '../history/read';
import { property } from '../property-dashboard/fixtures.test-support';
import { CACHE_PREFIX } from '../pwa/sw-script';
import {
  type CacheLike,
  type CacheStorageLike,
  KEEP_AT_MOST_MS,
  KEPT_CACHE,
  KEPT_KINDS,
  type KeptPage,
  MAX_RECORD_BYTES,
  createKeptReads,
  keptPath,
  keptPropertySummary,
  keptServiceHistory,
  ownerTag,
  parseKept,
} from './kept-reads';

/**
 * FIX-HO-019 plan D-2 to D-5, D-9 (T-KR-*): what is kept, how it is checked, and how it goes.
 */

const ORIGIN = 'https://home.example.test';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

/**
 * A pessimistic fake: a write on a cache that a clear deleted brings the cache back (a browser
 * orphans it instead), so only the store's own guard keeps a raced write from surviving.
 */
class FakeCache implements CacheLike {
  constructor(
    private readonly owner: Map<string, FakeCache>,
    private readonly name: string,
  ) {}
  readonly entries = new Map<string, string>();
  /** Runs between the start and the end of a `put`, to interleave a clear (T-KR-9). */
  duringPut: (() => Promise<void>) | undefined;
  match(request: string) {
    const body = this.entries.get(request);
    return Promise.resolve(body === undefined ? undefined : new Response(body));
  }
  async put(request: string, response: Response) {
    const body = await response.text();
    await this.duringPut?.();
    this.owner.set(this.name, this);
    this.entries.set(request, body);
  }
  delete(request: string) {
    return Promise.resolve(this.entries.delete(request));
  }
  keys() {
    return Promise.resolve([...this.entries.keys()].map((url) => ({ url })));
  }
}

function fakeStorage() {
  const stores = new Map<string, FakeCache>();
  const hooks: { beforeOpen: (() => Promise<void>) | undefined } = { beforeOpen: undefined };
  const storage: CacheStorageLike = {
    open: async (name) => {
      const hook = hooks.beforeOpen;
      hooks.beforeOpen = undefined;
      await hook?.();
      const cache = stores.get(name) ?? new FakeCache(stores, name);
      stores.set(name, cache);
      return cache;
    },
    delete: (name) => {
      const cache = stores.get(name);
      cache?.entries.clear();
      return Promise.resolve(stores.delete(name));
    },
    has: (name) => Promise.resolve(stores.has(name)),
  };
  const all = (): string[] => [...stores.values()].flatMap((cache) => [...cache.entries.keys()]);
  return { storage, stores, all, hooks };
}

function historyView(entries: unknown[] = [wireEntry()], more = false) {
  const parsed = parseHistoryPage(historyPage(entries, more ? WO2 : null), P);
  if (parsed.kind !== 'page') throw new Error('fixture unreadable');
  return { zone: 'America/Chicago', entries: parsed.page.entries, more };
}

function store(now = NOW) {
  const fake = fakeStorage();
  const rejected: string[] = [];
  const kept = createKeptReads({
    enabled: true,
    caches: fake.storage,
    origin: ORIGIN,
    now: () => now,
    onReject: (reason) => rejected.push(reason),
  });
  return { ...fake, kept, rejected };
}

const yes = (): boolean => true;
const OWNER = 'a'.repeat(64);
const OTHER_OWNER = 'b'.repeat(64);

describe('what is kept (D-2)', () => {
  it('OD-HO-019-01 (provisional): a kept read lives at most 7 days, never longer than a session', () => {
    expect(KEEP_AT_MOST_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('T-KR-1 the property summary: the address line and the area names only, stamped with its confirmed time and bound', () => {
    const page = keptPropertySummary(property, NOW);
    expect(page.kind).toBe('property');
    expect(page.propertyId).toBe(property.property_id);
    expect(page.name).toBe('1 Test Lane, Testville, ZZ 00000');
    expect(page.blocks).toEqual([
      {
        heading: null,
        items: [
          { label: 'Address', text: '1 Test Lane, Testville, ZZ 00000' },
          { label: 'Market', text: 'Test Market' },
          { label: 'Service region', text: 'Test Region' },
          { label: 'Community', text: 'Test Community' },
        ],
      },
    ]);
    expect(page.confirmedAt).toBe('2026-12-01T12:00:00.000Z');
    // in the home's zone, as the screens show instants (FIX-HO-003 D5)
    expect(page.confirmedText).toMatch(/Dec 2, 2026.*GMT\+13/);
    expect(Date.parse(page.keepUntil) - NOW).toBe(KEEP_AT_MOST_MS);
    // no id but the property's, no household, no market id, no status, no version
    const json = JSON.stringify(page);
    for (const id of [property.household_id, property.geography.market_id]) {
      expect(json).not.toContain(id);
    }
  });

  it('T-KR-2 the service history: the current records as text, no work-order or request id and no link', () => {
    const page = keptServiceHistory(P, historyView(), NOW);
    expect(page.kind).toBe('history');
    expect(page.name).toBeNull();
    const json = JSON.stringify(page);
    expect(json).toContain('Corroded valve seat under the kitchen sink');
    expect(json).toContain('Quarter-turn shut-off valve');
    expect(json).toContain('Leak stopped; valve replaced');
    expect(json).toContain('One earlier record of this visit was later corrected.');
    for (const id of [
      '22222222-2222-4222-8222-222222222221',
      '33333333-3333-4333-8333-333333333331',
    ]) {
      expect(json).not.toContain(id);
    }
    expect(json).not.toMatch(/https?:|\/service\//);
    expect(page.blocks[0]?.heading).toMatch(/^Completed Nov 20, 2026/);
  });

  it('T-KR-3 an empty history says so; a longer one says older work is not kept', () => {
    const empty = keptServiceHistory(P, historyView([]), NOW);
    expect(JSON.stringify(empty)).toContain('No completed work is recorded for this home yet.');
    const more = keptServiceHistory(P, historyView([wireEntry()], true), NOW);
    expect(JSON.stringify(more)).toContain('Older work is not kept on this device.');
  });

  it('T-KR-4 the kinds are closed: the property summary and the service history only (OD-W7-20 A)', () => {
    expect(KEPT_KINDS).toEqual(['property', 'history']);
    // the cache is one of this app's, so activation and the worker switch delete it (D-4)
    expect(KEPT_CACHE.startsWith(CACHE_PREFIX)).toBe(true);
  });
});

describe('reading a record, never guessing (D-6)', () => {
  const good = (): Record<string, unknown> => ({ ...keptPropertySummary(property, NOW), v: 1 });
  const expected = { kind: 'property' as const, propertyId: property.property_id };

  it('T-KR-5 a record of this version, kind and home is read', () => {
    const parsed = parseKept(good(), expected, NOW);
    expect(parsed.ok).toBe(true);
  });

  it.each([
    ['another version', { v: 2 }, 'unknown_version'],
    ['no version', { v: undefined }, 'unknown_version'],
    ['another kind', { kind: 'inbox' }, 'malformed'],
    ['a kind not asked for', { kind: 'history' }, 'malformed'],
    ['another home', { propertyId: '99999999-9999-4999-8999-999999999999' }, 'malformed'],
    ['a block that is not a list', { blocks: 'x' }, 'malformed'],
    [
      'an item that is not text',
      { blocks: [{ heading: null, items: [{ label: 'a', text: 1 }] }] },
      'malformed',
    ],
    ['no confirmed time', { confirmedText: undefined }, 'malformed'],
    ['a bad keep-until', { keepUntil: 'soon' }, 'malformed'],
  ])('T-KR-6 %s is rejected', (_name, change, reason) => {
    const parsed = parseKept({ ...good(), ...change }, expected, NOW);
    expect(parsed).toEqual({ ok: false, reason });
  });

  it('T-KR-7 a record past its keep-until instant is expired and never shown (D-4)', () => {
    const record = good();
    expect(parseKept(record, expected, NOW + KEEP_AT_MOST_MS - 1).ok).toBe(true);
    expect(parseKept(record, expected, NOW + KEEP_AT_MOST_MS)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });
});

describe('the store (D-3 to D-5, D-9)', () => {
  it('T-KR-8 keeps and reads back a page under its same-origin key; the cache holds nothing else', async () => {
    const { kept, all } = store();
    const page = keptPropertySummary(property, NOW);
    await kept.keep(page, OWNER, yes);
    expect(all()).toEqual([`${ORIGIN}${keptPath('property', property.property_id)}`]);
    expect(await kept.read('property', property.property_id, OWNER)).toEqual(page);
    expect(await kept.read('history', property.property_id, OWNER)).toBeUndefined();
  });

  it('T-KR-9 a sign-out during the write: nothing is left behind (D-5)', async () => {
    const { kept, all, storage } = store();
    const cache = (await storage.open(KEPT_CACHE)) as FakeCache;
    cache.duringPut = () => kept.clear();
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    expect(all()).toEqual([]);
  });

  it('T-KR-9b a sign-out after the write started but before the cache opened: nothing is written', async () => {
    const { kept, all, hooks } = store();
    hooks.beforeOpen = () => kept.clear();
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    expect(all()).toEqual([]);
  });

  it('T-KR-10 nothing is written for a person who is no longer the one the screen was mounted for', async () => {
    const { kept, all } = store();
    await kept.keep(keptPropertySummary(property, NOW), OWNER, () => false);
    expect(all()).toEqual([]);
    // and a person change during the write removes the entry
    let current = true;
    const { kept: second, all: secondAll, storage } = store();
    const cache = (await storage.open(KEPT_CACHE)) as FakeCache;
    cache.duringPut = () => {
      current = false;
      return Promise.resolve();
    };
    await second.keep(keptPropertySummary(property, NOW), OWNER, () => current);
    expect(secondAll()).toEqual([]);
  });

  it('T-KR-11 clear deletes every kept read (acceptance criterion 3)', async () => {
    const { kept, all, stores } = store();
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    await kept.keep(keptServiceHistory(property.property_id, historyView(), NOW), OWNER, yes);
    expect(all()).toHaveLength(2);
    await kept.clear();
    expect(all()).toEqual([]);
    expect(stores.has(KEPT_CACHE)).toBe(false);
    expect(await kept.read('property', property.property_id, OWNER)).toBeUndefined();
  });

  it('T-KR-12 forget drops both kinds of one home; retain drops every home the server no longer lists', async () => {
    const { kept, all } = store();
    const other = '99999999-9999-4999-8999-999999999999';
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    await kept.keep(keptServiceHistory(property.property_id, historyView(), NOW), OWNER, yes);
    await kept.keep(keptServiceHistory(other, historyView(), NOW), OWNER, yes);
    await kept.forget(property.property_id);
    expect(all()).toEqual([`${ORIGIN}${keptPath('history', other)}`]);
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    await kept.retain([property.property_id]);
    expect(all()).toEqual([`${ORIGIN}${keptPath('property', property.property_id)}`]);
  });

  it('T-KR-13 an unreadable record is deleted and reported; an expired one is deleted silently', async () => {
    const { kept, all, storage, rejected } = store();
    const cache = await storage.open(KEPT_CACHE);
    const key = `${ORIGIN}${keptPath('property', property.property_id)}`;
    await cache.put(key, new Response(JSON.stringify({ v: 9 })));
    expect(await kept.read('property', property.property_id, OWNER)).toBeUndefined();
    expect(all()).toEqual([]);
    expect(rejected).toEqual(['unknown_version']);
    await cache.put(key, new Response('{not json'));
    expect(await kept.read('property', property.property_id, OWNER)).toBeUndefined();
    expect(rejected).toEqual(['unknown_version', 'malformed']);

    const later = createKeptReads({
      enabled: true,
      caches: storage,
      origin: ORIGIN,
      now: () => NOW + KEEP_AT_MOST_MS,
    });
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    expect(await later.read('property', property.property_id, OWNER)).toBeUndefined();
    expect(all()).toEqual([]);
    expect(rejected).toHaveLength(2);
  });

  it('T-KR-14 a record over the size bound is not kept, and the older copy of that home is forgotten', async () => {
    const { kept, all } = store();
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    const huge: KeptPage = {
      ...keptPropertySummary(property, NOW),
      blocks: Array.from({ length: 80 }, () => ({
        heading: null,
        items: [{ label: 'x', text: 'y'.repeat(4000) }],
      })),
    };
    expect(JSON.stringify(huge).length).toBeGreaterThan(MAX_RECORD_BYTES);
    await kept.keep(huge, OWNER, yes);
    expect(all()).toEqual([]);
  });

  it('T-KR-20 switched off (the ops fallback): what an earlier build kept goes on load, nothing is kept or shown again', async () => {
    const { kept: earlier, storage, all, stores } = store();
    await earlier.keep(keptPropertySummary(property, NOW), OWNER, yes);
    await earlier.keep(keptServiceHistory(P, historyView(), NOW), OWNER, yes);
    stores.set('someone-else', new FakeCache(stores, 'someone-else'));
    expect(all()).toHaveLength(2);

    const off = createKeptReads({
      enabled: false,
      caches: storage,
      origin: ORIGIN,
      now: () => NOW,
    });
    await vi.waitFor(() => {
      expect([...stores.keys()]).toEqual(['someone-else']);
    });
    await off.keep(keptPropertySummary(property, NOW), OWNER, yes);
    expect([...stores.keys()]).toEqual(['someone-else']);

    // an old page that is still open keeps one again: it is not shown, and the next load deletes it
    await earlier.keep(keptPropertySummary(property, NOW), OWNER, yes);
    expect(all()).toHaveLength(1);
    expect(await off.read('property', property.property_id, OWNER)).toBeUndefined();
    createKeptReads({ enabled: false, caches: storage, origin: ORIGIN, now: () => NOW });
    await vi.waitFor(() => {
      expect(all()).toEqual([]);
    });
  });

  it('T-KR-21 switched on: a load deletes nothing that is kept', async () => {
    const { kept, storage, all } = store();
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    const next = createKeptReads({
      enabled: true,
      caches: storage,
      origin: ORIGIN,
      now: () => NOW,
    });
    expect(await next.read('property', property.property_id, OWNER)).toBeDefined();
    expect(all()).toHaveLength(1);
  });

  it('T-KR-15 without Cache Storage nothing is kept and nothing fails', async () => {
    const kept = createKeptReads({ enabled: true, caches: undefined, origin: ORIGIN });
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    expect(await kept.read('property', property.property_id, OWNER)).toBeUndefined();
    await kept.forget(property.property_id);
    await kept.retain([]);
    await kept.clear();
  });

  it('T-KR-16 another person copy on the device is never shown: every copy is deleted and reported (review M-1)', async () => {
    const { kept, all, rejected } = store();
    await kept.keep(keptPropertySummary(property, NOW), OTHER_OWNER, yes);
    await kept.keep(keptServiceHistory(property.property_id, historyView(), NOW), OTHER_OWNER, yes);
    expect(await kept.read('property', property.property_id, OWNER)).toBeUndefined();
    expect(all()).toEqual([]);
    expect(rejected).toEqual(['another_person']);
  });

  it('T-KR-17 nothing is kept without a well-formed owner tag', async () => {
    const { kept, all } = store();
    await kept.keep(keptPropertySummary(property, NOW), 'not-a-tag', yes);
    expect(all()).toEqual([]);
  });

  it('T-KR-18 the owner tag is a digest of the subject, never the subject; unknown subject, no tag', async () => {
    const tag = await ownerTag('user-test-123');
    expect(tag).toMatch(/^[0-9a-f]{64}$/);
    expect(tag).not.toContain('user-test-123');
    expect(await ownerTag('user-test-123')).toBe(tag);
    expect(await ownerTag('user-test-456')).not.toBe(tag);
    expect(await ownerTag(undefined)).toBeUndefined();
    expect(await ownerTag('')).toBeUndefined();
  });

  it('T-KR-19 a refused cache delete falls back to deleting each entry; if that fails too it is reported (review m-1)', async () => {
    const fake = fakeStorage();
    const failures: string[] = [];
    const refusing: CacheStorageLike = {
      ...fake.storage,
      delete: () => Promise.reject(new Error('refused')),
    };
    const kept = createKeptReads({
      enabled: true,
      caches: refusing,
      origin: ORIGIN,
      now: () => NOW,
      onClearFailed: () => failures.push('clear'),
    });
    await kept.keep(keptPropertySummary(property, NOW), OWNER, yes);
    await kept.keep(keptServiceHistory(property.property_id, historyView(), NOW), OWNER, yes);
    await kept.clear();
    expect(fake.all()).toEqual([]);
    expect(failures).toEqual([]);

    const broken = createKeptReads({
      enabled: true,
      caches: { ...refusing, open: () => Promise.reject(new Error('refused')) },
      origin: ORIGIN,
      onClearFailed: () => failures.push('clear'),
    });
    await broken.clear();
    expect(failures).toEqual(['clear']);
  });
});
