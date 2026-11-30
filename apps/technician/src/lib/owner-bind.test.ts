import type { ApiResult } from '@fixora/api-client';
import { type SignInProvider, createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import {
  ACTION_INTENTS_STORAGE_KEY,
  clearActionIntentsOnSignOut,
  createActionIntentStore,
} from './action-intents';
import {
  FINDING_INTENTS_STORAGE_KEY,
  clearFindingIntentsOnSignOut,
  createFindingIntentStore,
} from './finding-intents';
import {
  OFFLINE_QUEUE_STORAGE_KEY,
  clearOfflineQueueOnSignOut,
  createOfflineQueue,
} from './offline-queue';
import { createReplayer } from './offline-replay';
import { loadOwner } from './owner';
import {
  INTENTS_STORAGE_KEY,
  clearOfferIntentsOnSignOut,
  createIntentStore,
} from './pending-intents';

/**
 * FIX-TECH-OWNER-BIND across every store of a send kept on this device, on the REAL session
 * controller: person A leaves an unresolved send in each store (the appointment and offer stores of
 * this fix, the finding store and the offline queue that were owner-bound already), then either
 * signs out or simply leaves the phone (the session lapses, no sign-out runs), and person B signs in.
 * Nothing of A's is returned to B, nothing is sent under B's session, and A's entries are gone.
 */

const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const KEYS = [
  ACTION_INTENTS_STORAGE_KEY,
  INTENTS_STORAGE_KEY,
  FINDING_INTENTS_STORAGE_KEY,
  OFFLINE_QUEUE_STORAGE_KEY,
];

/** One device's localStorage, all keys. */
function device() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    text: () => [...data.values()].join('\n'),
    keys: () => KEYS.filter((k) => data.has(k)),
  };
}

/** A provider whose signed-in person the test sets. */
function provider() {
  let person: string | undefined;
  const p: SignInProvider = {
    name: 'test',
    methods: ['email_code'],
    oauthProviders: [],
    contentSecurityOrigins: { connect: [], script: [], frame: [] },
    restore: () => Promise.resolve(person === undefined ? 'signed_out' : 'signed_in'),
    signIn: () => Promise.resolve({ kind: 'signed_in' } as never),
    signOut: () => {
      person = undefined;
      return Promise.resolve();
    },
    credential: () => Promise.resolve(person === undefined ? undefined : `token-${person}`),
    subject: () => person,
  };
  return {
    provider: p,
    as: (who: string | undefined) => {
      person = who;
    },
  };
}

/** The API as the server answers: the memberships read names whoever's credential is sent; every send is counted. */
function server(session: { credential(): Promise<string | undefined> }) {
  const sends: { operation: string; credential: string | undefined }[] = [];
  return {
    sends,
    api: {
      call: async (operation: string) => {
        const credential = await session.credential();
        if (operation === 'getOrganizationMemberships') {
          const user = credential === `token-${A}` ? A : credential === `token-${B}` ? B : '';
          return {
            ok: true,
            status: 200,
            replayed: false,
            correlationId: 'c',
            data: { user_id: user, memberships: [] },
          } satisfies ApiResult<unknown>;
        }
        sends.push({ operation, credential });
        return { ok: false, failure: { kind: 'network', correlationId: 'n' } } as ApiResult<never>;
      },
    } as never,
  };
}

/** One page load: a new session controller over the device's storage and provider (a reload reuses both). */
function world(storage = device(), idp = provider()) {
  const session = createSessionController({ provider: idp.provider });
  // registered exactly as `lib/app-context.tsx` does (the source scan pins that registration)
  clearFindingIntentsOnSignOut(session, storage);
  clearActionIntentsOnSignOut(session, storage);
  clearOfferIntentsOnSignOut(session, storage);
  clearOfflineQueueOnSignOut(session, storage);
  const actions = createActionIntentStore(storage);
  const offers = createIntentStore(storage);
  const findings = createFindingIntentStore(storage);
  const queue = createOfflineQueue(storage);
  const backend = server(session);
  const replayer = createReplayer({
    api: backend.api,
    session,
    queue,
    command: { sleep: () => Promise.resolve(), attempts: 1 },
  });
  return { storage, idp, session, actions, offers, findings, queue, replayer, backend };
}

type World = ReturnType<typeof world>;

/** Person A signs in and leaves one unresolved send in every store. */
async function aLeavesSends(w: World): Promise<readonly string[]> {
  w.idp.as(A);
  await w.session.restore();
  const owner = await loadOwner(w.backend.api, 'c');
  expect(owner.ok && owner.data).toBe(A);
  const a = w.actions.begin('appointment-1', A, 'en_route', {});
  const o = w.offers.begin('offer-1', A, 'accept');
  const f = w.findings.begin(REQUEST, A, WORK_ORDER, 'accept', { expected_version: 1 });
  const q = w.queue.enqueue({
    type: 'service.record_finding',
    subjectId: REQUEST,
    ownerId: A,
    entityId: WORK_ORDER,
    payload: {
      expected_version: 1,
      description: 'Words of person A',
      observed_at: '2030-01-05T15:00:00.000Z',
      supersedes_finding_id: null,
    },
  });
  const keys = [
    a.kind === 'intent' ? a.intent.idempotencyKey : '',
    o?.idempotencyKey ?? '',
    f.kind === 'intent' ? f.intent.idempotencyKey : '',
    q.kind === 'queued' ? q.operation.operation_id : '',
  ];
  for (const key of keys) expect(key).toMatch(/^[0-9a-f-]{36}$/);
  expect(w.storage.keys().sort()).toEqual([...KEYS].sort());
  return keys;
}

/** What person B is shown and what B's session sends. */
async function bSeesNothing(w: World, keys: readonly string[]): Promise<void> {
  const owner = await loadOwner(w.backend.api, 'c');
  expect(owner.ok && owner.data).toBe(B);
  expect(w.actions.get('appointment-1', B)).toBeUndefined();
  expect(w.offers.get('offer-1', B)).toBeUndefined();
  expect(w.findings.get(REQUEST, B)).toBeUndefined();
  expect(w.queue.list(B)).toEqual([]);
  expect(await w.replayer.replay()).toEqual([]);
  // B's own taps are new keys, never A's
  const own = w.actions.begin('appointment-1', B, 'en_route', {});
  expect(own.kind === 'intent' && keys.includes(own.intent.idempotencyKey)).toBe(false);
  expect(keys.includes(w.offers.begin('offer-1', B, 'accept')?.idempotencyKey ?? '')).toBe(false);
  // nothing at all went out under B's session (the replay included)
  expect(w.backend.sends).toEqual([]);
}

describe('FIX-TECH-OWNER-BIND: a handed-over phone shows and sends nothing of the first person', () => {
  it('A signs out: every store of a kept send is emptied by the session cleanups; B then sees and sends nothing', async () => {
    const w = world();
    const keys = await aLeavesSends(w);
    await w.session.signOut();
    expect(w.storage.keys()).toEqual([]);
    for (const key of keys) expect(w.storage.text()).not.toContain(key);
    w.idp.as(B);
    await w.session.restore();
    await bSeesNothing(w, keys);
  });

  it('A never signs out (the session lapses, the tab reloads and B signs in): nothing of A is returned or sent, and the action and offer stores delete it', async () => {
    const first = world();
    const keys = await aLeavesSends(first);
    // the provider session is gone and the tab reloads: a NEW controller, so no cleanup has run
    first.idp.as(undefined);
    const reload = world(first.storage, first.idp);
    await reload.session.restore();
    expect(reload.session.getState().status).toBe('signed_out');
    expect(reload.storage.keys().length).toBe(4);
    reload.idp.as(B);
    await reload.session.restore();
    // a page load compares with nobody (the first arrival): no epoch, no cleanup
    expect(reload.session.getState()).toEqual({ status: 'signed_in' });
    await bSeesNothing(reload, keys);
    // the stores of this fix and the finding store deleted A's entries on B's read; the queue keeps
    // them unread for the sign-out clear (FIX-TECH-016 review MINOR-4) and never sends them
    for (const key of keys.slice(0, 3)) expect(reload.storage.text()).not.toContain(key);
    expect(reload.queue.list(A)).toHaveLength(1);
  });

  it('A never signs out and B arrives on the SAME controller (FIX-AUTH-CLIENT-RENEWAL-SUBJECT): the controller runs the sign-out cleanups, queue included', async () => {
    const w = world();
    const keys = await aLeavesSends(w);
    w.idp.as(undefined);
    await w.session.restore();
    expect(w.session.getState().status).toBe('signed_out');
    expect(w.storage.keys().length).toBe(4);
    w.idp.as(B);
    await w.session.restore();
    expect(w.session.getState()).toMatchObject({ status: 'signed_in', epoch: 1 });
    expect(w.storage.keys()).toEqual([]);
    await bSeesNothing(w, keys);
    expect(w.queue.list(A)).toHaveLength(0);
  });

  it('a different person signing in over an expired session runs the same cleanups', async () => {
    const w = world();
    const keys = await aLeavesSends(w);
    w.session.markExpired();
    w.idp.as(B);
    await w.session.signIn({ method: 'email_code' } as never);
    expect(w.session.getState()).toMatchObject({ status: 'signed_in', epoch: 1 });
    expect(w.storage.keys()).toEqual([]);
    await bSeesNothing(w, keys);
  });
});
