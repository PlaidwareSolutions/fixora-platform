import type { ClientState } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { scriptedProvider } from '../test-services';

import type { DataState } from '../property-dashboard/revalidating-load';
import { property } from '../property-dashboard/fixtures.test-support';
import { type KeptDeps, keptDeps, loadKept, retainListed, settleKept } from './kept-controller';
import { type KeptPage, keptPropertySummary, ownerTag } from './kept-reads';

/**
 * FIX-HO-019 review M-1 (T-KC-*): the decisions the screen hook makes, each tested: a read that
 * resolves after a person change is not shown; nothing is written from a stale success; a 403 or 404
 * forgets the home; the server's list of homes retains only those homes.
 */

const HOME = property.property_id;
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const OWNER = 'a'.repeat(64);
const page = keptPropertySummary(property, NOW);
const build = (data: typeof property, at: number): KeptPage => keptPropertySummary(data, at);
const failure = { kind: 'network', correlationId: 'c' } as const;

function fake(
  options: { current?: () => boolean; owner?: string | undefined; onRead?: () => void } = {},
) {
  const calls: string[] = [];
  const deps: KeptDeps = {
    current: options.current ?? (() => true),
    owner: () => Promise.resolve('owner' in options ? options.owner : OWNER),
    kept: {
      read: (kind, id, owner) => {
        calls.push(`read ${kind} ${id} ${owner}`);
        options.onRead?.();
        return Promise.resolve(page);
      },
      keep: (kept, owner) => {
        calls.push(`keep ${kept.kind} ${kept.propertyId} ${owner}`);
        return Promise.resolve();
      },
      forget: (id) => {
        calls.push(`forget ${id}`);
        return Promise.resolve();
      },
      retain: (ids) => {
        calls.push(`retain ${ids.join(',')}`);
        return Promise.resolve();
      },
    },
  };
  return { deps, calls };
}

describe('reading the kept copy', () => {
  it('T-KC-1 the person signed in now reads their copy, by their owner tag', async () => {
    const { deps, calls } = fake();
    expect(await loadKept(deps, 'property', HOME)).toBe(page);
    expect(calls).toEqual([`read property ${HOME} ${OWNER}`]);
  });

  it('T-KC-2 a read that resolves after a person change (or a sign-out) is not shown', async () => {
    let current = true;
    const { deps } = fake({
      current: () => current,
      onRead: () => {
        current = false;
      },
    });
    expect(await loadKept(deps, 'property', HOME)).toBeUndefined();
  });

  it('T-KC-3 nothing is read when the person is not current or has no owner tag', async () => {
    const gone = fake({ current: () => false });
    expect(await loadKept(gone.deps, 'property', HOME)).toBeUndefined();
    expect(gone.calls).toEqual([]);
    const unknown = fake({ owner: undefined });
    expect(await loadKept(unknown.deps, 'property', HOME)).toBeUndefined();
    expect(unknown.calls).toEqual([]);
  });
});

describe('what a load state does to the kept copy', () => {
  it('T-KC-4 a fresh answer is written, for this home, with the owner tag, and held', async () => {
    const { deps, calls } = fake();
    const settled = await settleKept(
      deps,
      { phase: 'success', data: property, stale: false },
      HOME,
      build,
      NOW,
    );
    expect(calls).toEqual([`keep property ${HOME} ${OWNER}`]);
    expect(settled).toEqual({ kind: 'answered', page });
  });

  it('T-KC-5 nothing is written from a stale success (data already marked out of date)', async () => {
    const { deps, calls } = fake();
    const settled = await settleKept(
      deps,
      { phase: 'success', data: property, stale: true, state: 'offline' },
      HOME,
      build,
      NOW,
    );
    expect(calls).toEqual([]);
    expect(settled).toEqual({ kind: 'none' });
  });

  it('T-KC-6 nothing is written for another home, a person no longer current or an unknown owner', async () => {
    const fresh: DataState<typeof property> = { phase: 'success', data: property, stale: false };
    const other = fake();
    await settleKept(other.deps, fresh, '99999999-9999-4999-8999-999999999999', build, NOW);
    expect(other.calls).toEqual([]);
    const gone = fake({ current: () => false });
    expect(await settleKept(gone.deps, fresh, HOME, build, NOW)).toEqual({
      kind: 'answered',
      page: undefined,
    });
    expect(gone.calls).toEqual([]);
    const unknown = fake({ owner: undefined });
    await settleKept(unknown.deps, fresh, HOME, build, NOW);
    expect(unknown.calls).toEqual([]);
  });

  it.each(['forbidden', 'not_found'] as const)(
    'T-KC-7 a %s answer forgets the home',
    async (state) => {
      const { deps, calls } = fake();
      const settled = await settleKept(deps, { phase: 'error', state, failure }, HOME, build, NOW);
      expect(calls).toEqual([`forget ${HOME}`]);
      expect(settled).toEqual({ kind: 'forgotten' });
    },
  );

  it.each(['offline', 'timeout', 'unavailable', 'session_expired'] as const)(
    'T-KC-8 a %s answer neither writes nor forgets',
    async (state: ClientState) => {
      const { deps, calls } = fake();
      expect(await settleKept(deps, { phase: 'error', state, failure }, HOME, build, NOW)).toEqual({
        kind: 'none',
      });
      expect(calls).toEqual([]);
    },
  );
});

describe("the server's list of the person's homes", () => {
  it('T-KC-9 a fresh list retains exactly the listed homes; any other state retains nothing', async () => {
    const { deps, calls } = fake();
    const two = { properties: [{ property_id: HOME }, { property_id: 'b' }] };
    expect(await retainListed(deps, { phase: 'success', data: two, stale: false })).toBe(true);
    expect(
      await retainListed(deps, { phase: 'success', data: { properties: [] }, stale: false }),
    ).toBe(true);
    expect(
      await retainListed(deps, { phase: 'success', data: two, stale: true, state: 'offline' }),
    ).toBe(false);
    expect(await retainListed(deps, { phase: 'loading' })).toBe(false);
    expect(calls).toEqual([`retain ${HOME},b`, 'retain ']);
  });
});

describe('the dependencies of a mounted screen (review m-c)', () => {
  const store = fake().deps.kept;

  it('T-KC-10 current only while the mounted person holds the tab and the session is signed in', async () => {
    const session = createSessionController({ provider: scriptedProvider() });
    await session.restore();
    const deps = keptDeps(store, session, scriptedProvider());
    expect(deps.current()).toBe(true);
    session.markExpired();
    expect(session.getState().status).toBe('session_expired');
    expect(deps.current()).toBe(false);
  });

  it('T-KC-11 not current after a sign-out', async () => {
    const session = createSessionController({ provider: scriptedProvider() });
    await session.restore();
    const deps = keptDeps(store, session, scriptedProvider());
    await session.signOut();
    expect(deps.current()).toBe(false);
  });

  it('T-KC-12 the owner is the tag of the provider subject; an unknown or failing subject has none', async () => {
    const session = createSessionController({ provider: scriptedProvider() });
    await session.restore();
    expect(await keptDeps(store, session, { subject: () => 'test-subject' }).owner()).toBe(
      await ownerTag('test-subject'),
    );
    expect(await keptDeps(store, session, { subject: () => undefined }).owner()).toBeUndefined();
    expect(await keptDeps(store, session, {}).owner()).toBeUndefined();
    const throwing = {
      subject: (): string => {
        throw new Error('no sdk');
      },
    };
    expect(await keptDeps(store, session, throwing).owner()).toBeUndefined();
  });
});
