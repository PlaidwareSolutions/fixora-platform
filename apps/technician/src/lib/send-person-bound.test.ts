import type { ApiResult, CommandOutcome, RunCommandOptions } from '@fixora/api-client';
import {
  type BoundSession,
  type SessionController,
  type SessionState,
  type SignInProvider,
  createSessionController,
} from '@fixora/auth-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ACTION_INTENTS_STORAGE_KEY,
  clearActionIntentsOnSignOut,
  createActionIntentStore,
} from './action-intents';
import { sendCancel, sendProgress, sendReschedule } from './appointment-actions';
import { sendAvailability } from './availability';
import { sendCompletion } from './completion';
import { attachPhoto, requestSlot } from './evidence';
import {
  FINDING_INTENTS_STORAGE_KEY,
  clearFindingIntentsOnSignOut,
  createFindingIntentStore,
} from './finding-intents';
import { sendAccept as sendWorkAccept, sendFinding } from './findings';
import { sendAccept as sendOfferAccept, sendDecline } from './offer-actions';
import {
  OFFLINE_QUEUE_STORAGE_KEY,
  clearOfflineQueueOnSignOut,
  createOfflineQueue,
} from './offline-queue';
import { createReplayer } from './offline-replay';
import { boundOf, ownerAllows, runBound } from './owner';
import { sendPart } from './parts';
import {
  INTENTS_STORAGE_KEY,
  clearOfferIntentsOnSignOut,
  createIntentStore,
} from './pending-intents';
import { sendStep } from './profile-onboarding';
import { protectedView } from './protected-view';
import { sendScopeIntent } from './scope';
import { sendScopeChangeIntent } from './scope-change';
import { isExpiredAnswer } from './use-load';
import { sendSchedule } from './visit-time';

/** The device keeps the send throughout. */
const kept = {
  still: () => true,
  gone: () => {
    throw new Error('the send is still kept');
  },
};

/**
 * G-CMD-RETRY-PERSON-1, technician half (FIX-TECH-CMD-RETRY-PERSON plan sections 0 and 3), on the
 * REAL session controller: a send whose first attempt answers 503 is never retried under another
 * person, whoever changed it during the wait (a sign-out, a sign-out and someone signing in, or
 * another call's renewal that names another provider person). A run already bound sends nothing
 * once stale. The replayer's round is bound too, and A's queued finding is gone after the sign-out.
 */

const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const UUID = '66666666-6666-4666-8666-666666666666';
const KEY = '11111111-1111-4111-8111-111111111111';
const CORRELATION = '22222222-2222-4222-8222-222222222222';

const unavailable: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
    message: 'x',
    retryable: true,
    details: {},
    correlationId: 'ref-503',
  },
};
const expired: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 401,
    code: 'AUTH_SESSION_EXPIRED',
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'exp',
  },
};

const ok: ApiResult<unknown> = {
  ok: true,
  status: 200,
  replayed: false,
  correlationId: 'c',
  data: {},
};

/** A provider whose person the test sets; the subject is the person (as the deployed adapters). */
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

/** Every command request with the credential it went out under; the first one answers 503. */
function server(session: Pick<SessionController, 'credential'>) {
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
        return sends.length === 1
          ? unavailable
          : ({ ok: false, failure: { kind: 'network', correlationId: 'n' } } as ApiResult<never>);
      },
    } as never,
  };
}

type Change = 'sign_out' | 'sign_out_then_b' | 'renewal_to_b' | 'none' | 'renewal_same';

/** Makes the person change the test names (inside the runner's wait). */
async function change(
  kind: Change,
  session: SessionController,
  idp: ReturnType<typeof provider>,
): Promise<void> {
  if (kind === 'none') return;
  if (kind === 'sign_out') {
    await session.signOut();
    return;
  }
  if (kind === 'sign_out_then_b') {
    await session.signOut();
    idp.as(B);
    await session.signIn({ method: 'email_code', step: 'confirm' } as never);
    return;
  }
  // another call's renewal: its answer is "expired" and the provider's restore names B (or A)
  if (kind === 'renewal_to_b') idp.as(B);
  // the other call answers "expired" once, then (resent after a same-person renewal) succeeds
  let calls = 0;
  await session.withRenewal(() => {
    calls += 1;
    return Promise.resolve(calls === 1 ? expired : ok);
  }, isExpiredAnswer);
}

async function signedInAsA() {
  const idp = provider();
  const session = createSessionController({ provider: idp.provider });
  idp.as(A);
  await session.restore();
  expect(session.getState().status).toBe('signed_in');
  const backend = server(session);
  return { idp, session, backend };
}

type Send = (
  api: never,
  session: SessionController | BoundSession,
  options: RunCommandOptions,
) => Promise<CommandOutcome<unknown>>;

const action = (name: string, payload: Record<string, unknown>) =>
  ({
    subjectId: UUID,
    ownerId: A,
    action: name,
    idempotencyKey: KEY,
    correlationId: CORRELATION,
    payload,
    createdAt: 0,
  }) as never;
const job = (name: string, body: Record<string, unknown>) =>
  ({
    subjectId: UUID,
    ownerId: A,
    workOrderId: UUID,
    action: name,
    idempotencyKey: KEY,
    correlationId: CORRELATION,
    body,
    createdAt: 0,
  }) as never;
const WINDOW = { starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T17:00:00Z' };
const FINDING = {
  expected_version: 1,
  description: 'words',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};
const PART = {
  expected_version: 1,
  description: 'valve',
  quantity: 1,
  installed_at: '2030-01-05T15:00:00.000Z',
  manufacturer: null,
  model_number: null,
  serial_number: null,
  supersedes_installed_part_id: null,
  equipment_id: null,
};
const PRICE = { currency: 'USD', total: '10.00', lines: [] };

/** The 16 send helpers that take the runner's options (the wait is injected). */
const WITH_OPTIONS: Record<string, Send> = {
  sendReschedule: (api, s, o) => sendReschedule(api, s, UUID, action('reschedule', WINDOW), o),
  sendCancel: (api, s, o) =>
    sendCancel(api, s, UUID, action('cancel', { reason_code: 'OTHER' }), o),
  'sendProgress en route': (api, s, o) => sendProgress(api, s, UUID, action('en_route', {}), o),
  'sendProgress arrived': (api, s, o) => sendProgress(api, s, UUID, action('arrived', {}), o),
  sendAvailability: (api, s, o) =>
    sendAvailability(
      api,
      s,
      UUID,
      action('availability', { expected_version: 1, windows: [WINDOW] }),
      o,
    ),
  sendFinding: (api, s, o) => sendFinding(api, s, job('record', FINDING), o),
  'findings sendAccept': (api, s, o) =>
    sendWorkAccept(api, s, job('accept', { expected_version: 1 }), o),
  'offer sendAccept': (api, s, o) =>
    sendOfferAccept(api, s, UUID, { idempotencyKey: KEY, correlationId: CORRELATION }, o),
  sendDecline: (api, s, o) =>
    sendDecline(api, s, UUID, { idempotencyKey: KEY, correlationId: CORRELATION }, o),
  sendPart: (api, s, o) => sendPart(api, s, job('record', PART), o),
  'sendStep start': (api, s, o) =>
    sendStep(api, s, UUID, action('profile_start', { expected_version: 1 }), o),
  'sendStep submit': (api, s, o) =>
    sendStep(api, s, UUID, action('profile_submit', { expected_version: 1 }), o),
  'sendScopeChangeIntent request': (api, s, o) =>
    sendScopeChangeIntent(
      api,
      s,
      job('request', { expected_version: 1, work_description: 'w', price: PRICE }),
      o,
    ),
  'sendScopeChangeIntent path': (api, s, o) =>
    sendScopeChangeIntent(api, s, job('path', { expected_version: 1, choice: 'CONTINUE' }), o),
  'sendScopeIntent confirm': (api, s, o) =>
    sendScopeIntent(
      api,
      s,
      job('confirm', { expected_version: 1, work_description: 'w', price: PRICE }),
      o,
    ),
  'sendScopeIntent start': (api, s, o) =>
    sendScopeIntent(api, s, job('start', { expected_version: 1 }), o),
  sendSchedule: (api, s, o) => sendSchedule(api, s, UUID, action('schedule', WINDOW), o),
};

/** The three helpers without an options argument: the runner's own 500 ms wait, on fake timers. */
const WITHOUT_OPTIONS: Record<
  string,
  (api: never, s: SessionController | BoundSession) => Promise<CommandOutcome<unknown>>
> = {
  sendCompletion: (api, s) =>
    sendCompletion(api, s, {
      workOrderId: UUID,
      expectedVersion: 1,
      intent: { idempotencyKey: KEY, correlationId: CORRELATION },
    }),
  requestSlot: (api, s) =>
    requestSlot(api, s, UUID, {
      kind: 'BEFORE',
      contentType: 'image/jpeg',
      sizeBytes: 10,
    }),
  attachPhoto: (api, s) => attachPhoto(api, s, UUID, UUID),
};

const STALE: readonly Change[] = ['sign_out', 'sign_out_then_b', 'renewal_to_b'];

afterEach(() => {
  vi.useRealTimers();
});

describe('G-CMD-RETRY-PERSON-1: a send helper is never retried under another person', () => {
  for (const [name, send] of Object.entries(WITH_OPTIONS)) {
    for (const kind of STALE) {
      it(`${name}: a 503, then ${kind} during the wait: ONE request, aborted, nothing under B`, async () => {
        const w = await signedInAsA();
        const outcome = await send(w.backend.api, w.session, {
          sleep: () => change(kind, w.session, w.idp),
        });
        expect(w.backend.sends).toHaveLength(1);
        expect(w.backend.sends[0]?.credential).toBe(`token-${A}`);
        expect(outcome.ok).toBe(false);
        expect(!outcome.ok && outcome.state).toBe('aborted');
        expect(!outcome.ok && outcome.failure.kind).toBe('aborted');
      });
    }
    for (const kind of ['none', 'renewal_same'] as const) {
      it(`${name}: a 503, then ${kind}: retried as before (three requests, one key, all as A)`, async () => {
        const w = await signedInAsA();
        const outcome = await send(w.backend.api, w.session, {
          sleep: () => change(kind, w.session, w.idp),
        });
        expect(w.backend.sends).toHaveLength(3);
        expect(new Set(w.backend.sends.map((s) => s.credential))).toEqual(new Set([`token-${A}`]));
        expect(!outcome.ok && outcome.state).toBe('offline');
      });
    }
  }

  for (const [name, send] of Object.entries(WITHOUT_OPTIONS)) {
    for (const kind of STALE) {
      it(`${name}: a 503, then ${kind} during the runner's own wait: ONE request, aborted`, async () => {
        const w = await signedInAsA();
        vi.useFakeTimers();
        const running = send(w.backend.api, w.session);
        await vi.waitFor(() => {
          expect(w.backend.sends).toHaveLength(1);
        });
        await change(kind, w.session, w.idp);
        await vi.advanceTimersByTimeAsync(5_000);
        const outcome = await running;
        expect(w.backend.sends).toHaveLength(1);
        expect(!outcome.ok && outcome.state).toBe('aborted');
      });
    }
    it(`${name}: no change: retried as before`, async () => {
      const w = await signedInAsA();
      vi.useFakeTimers();
      const running = send(w.backend.api, w.session);
      await vi.advanceTimersByTimeAsync(5_000);
      await running;
      expect(w.backend.sends).toHaveLength(3);
    });
  }
});

describe('G-CMD-RETRY-PERSON-1: one binding per mounted screen, tap or round', () => {
  it('boundOf keeps a binding as it is, and binds the controller afresh', async () => {
    const w = await signedInAsA();
    const bound = w.session.bind();
    expect(boundOf(bound)).toBe(bound);
    expect(boundOf(w.session)).not.toBe(bound);
  });

  for (const kind of STALE) {
    it(`a helper given a binding that went stale (${kind}) BEFORE its first attempt sends nothing and answers aborted (no throw)`, async () => {
      const w = await signedInAsA();
      const bound = w.session.bind();
      await change(kind, w.session, w.idp);
      for (const send of Object.values(WITH_OPTIONS)) {
        const outcome = await send(w.backend.api, bound, {});
        expect(!outcome.ok && outcome.state).toBe('aborted');
      }
      for (const send of Object.values(WITHOUT_OPTIONS)) {
        const outcome = await send(w.backend.api, bound);
        expect(!outcome.ok && outcome.state).toBe('aborted');
      }
      expect(w.backend.sends).toEqual([]);
    });
  }

  it('runBound reuses the kept intent when the binding is stale (its key is not changed)', async () => {
    const w = await signedInAsA();
    const bound = w.session.bind();
    await w.session.signOut();
    const outcome = await runBound(bound, () => Promise.resolve(unavailable), {
      intent: { idempotencyKey: KEY, correlationId: CORRELATION },
    });
    expect(outcome.intent).toEqual({ idempotencyKey: KEY, correlationId: CORRELATION });
    expect(!outcome.ok && outcome.failure.correlationId).toBe(CORRELATION);
  });

  it('the owner gate on a stale mount binding reads nothing, refuses nothing, gives no gate', async () => {
    const w = await signedInAsA();
    const bound = w.session.bind();
    await change('sign_out_then_b', w.session, w.idp);
    const refused: string[] = [];
    const gate = await ownerAllows(
      w.backend.api,
      bound,
      A,
      'c',
      {
        other: (id) => refused.push(`other:${id}`),
        failed: () => refused.push('failed'),
      },
      kept,
    );
    expect(gate).toBeUndefined();
    expect(refused).toEqual([]);
  });

  for (const kind of STALE) {
    it(`the owner gate: a 503, then ${kind} during the wait of a send on gate.session: ONE request, aborted, stopped() with no refusal`, async () => {
      const w = await signedInAsA();
      const bound = w.session.bind();
      const refused: string[] = [];
      const gate = await ownerAllows(
        w.backend.api,
        bound,
        A,
        'c',
        {
          other: (id) => refused.push(`other:${id}`),
          failed: () => refused.push('failed'),
        },
        kept,
      );
      if (gate === undefined) throw new Error('the gate refused A');
      const outcome = await sendFinding(w.backend.api, gate.session, job('record', FINDING), {
        sleep: () => change(kind, w.session, w.idp),
      });
      expect(w.backend.sends).toHaveLength(1);
      expect(!outcome.ok && outcome.state).toBe('aborted');
      expect(gate.current()).toBe(false);
      expect(gate.stopped()).toBe(true);
      expect(refused).toEqual([]);
    });

    it(`the owner gate: ${kind} between the owner read and the send: NO request, stopped()`, async () => {
      const w = await signedInAsA();
      const gate = await ownerAllows(
        w.backend.api,
        w.session.bind(),
        A,
        'c',
        {
          other: () => undefined,
          failed: () => undefined,
        },
        kept,
      );
      if (gate === undefined) throw new Error('the gate refused A');
      await change(kind, w.session, w.idp);
      const outcome = await sendFinding(w.backend.api, gate.session, job('record', FINDING), {});
      expect(w.backend.sends).toEqual([]);
      expect(!outcome.ok && outcome.state).toBe('aborted');
      expect(gate.stopped()).toBe(true);
    });
  }

  it('the owner gate on the same person through a renewal during the wait: retried, not stopped', async () => {
    const w = await signedInAsA();
    const gate = await ownerAllows(
      w.backend.api,
      w.session.bind(),
      A,
      'c',
      {
        other: () => undefined,
        failed: () => undefined,
      },
      kept,
    );
    if (gate === undefined) throw new Error('the gate refused A');
    await sendFinding(w.backend.api, gate.session, job('record', FINDING), {
      sleep: () => change('renewal_same', w.session, w.idp),
    });
    expect(w.backend.sends).toHaveLength(3);
    expect(gate.stopped()).toBe(false);
  });
});

/** One device's localStorage, all keys (as `owner-bind.test.ts`). */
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
    has: (key: string) => data.has(key),
    text: () => [...data.values()].join('\n'),
  };
}

/** The app's world: the real controller, the app's cleanup registrations, the stores and the replayer. */
async function app(
  wait: (w: { session: SessionController; idp: ReturnType<typeof provider> }) => Promise<void>,
) {
  const storage = device();
  const idp = provider();
  const session = createSessionController({ provider: idp.provider });
  // registered exactly as `lib/app-context.tsx` does
  clearFindingIntentsOnSignOut(session, storage);
  clearActionIntentsOnSignOut(session, storage);
  clearOfferIntentsOnSignOut(session, storage);
  clearOfflineQueueOnSignOut(session, storage);
  const queue = createOfflineQueue(storage);
  const backend = server(session);
  const world = { session, idp };
  const replayer = createReplayer({
    api: backend.api,
    session,
    queue,
    command: { sleep: () => wait(world) },
  });
  idp.as(A);
  await session.restore();
  return { storage, idp, session, queue, backend, replayer };
}

function queueAFinding(queue: ReturnType<typeof createOfflineQueue>): string {
  const queued = queue.enqueue({
    type: 'service.record_finding',
    subjectId: UUID,
    ownerId: A,
    entityId: UUID,
    payload: { ...FINDING, description: 'Words of person A' },
  });
  if (queued.kind !== 'queued') throw new Error('not queued');
  return queued.operation.operation_id;
}

describe('G-CMD-RETRY-PERSON-1 hole 1: the offline replayer binds per round', () => {
  for (const kind of STALE) {
    it(`a 503 on A's queued finding, then ${kind} during the wait: NOT retried, and NOT present (the sign-out cleanup removed it)`, async () => {
      const w = await app((world) => change(kind, world.session, world.idp));
      const key = queueAFinding(w.queue);
      const heard: unknown[] = [];
      w.replayer.onResult((r) => heard.push(r));
      const results = await w.replayer.replay();
      // not retried: one request, under A
      expect(w.backend.sends).toEqual([
        { operation: 'recordTechnicianFinding', credential: `token-${A}` },
      ]);
      expect(results).toEqual([]);
      expect(heard).toEqual([]);
      expect(w.replayer.answers()).toEqual([]);
      // not present: A's entry is gone from the device
      expect(w.storage.has(OFFLINE_QUEUE_STORAGE_KEY)).toBe(false);
      expect(w.storage.text()).not.toContain(key);
      expect(w.queue.list(A)).toEqual([]);
      // a later round (as B, or as nobody) sends nothing of A's
      if (kind !== 'sign_out') {
        await w.replayer.replay();
      }
      expect(w.backend.sends).toHaveLength(1);
    });
  }

  it('a 503, then the same person renewed during the wait: the round goes on (retried as A)', async () => {
    const w = await app((world) => change('renewal_same', world.session, world.idp));
    queueAFinding(w.queue);
    await w.replayer.replay();
    expect(w.backend.sends).toHaveLength(3);
    expect(new Set(w.backend.sends.map((s) => s.credential))).toEqual(new Set([`token-${A}`]));
  });
});

describe('G-CMD-RETRY-PERSON-1: kept intents after an abort are never picked up by another person', () => {
  for (const kind of STALE) {
    it(`${kind} during a stored send's wait: every device store is empty, and B's tap is a new key`, async () => {
      const w = await app(() => Promise.resolve());
      const actions = createActionIntentStore(w.storage);
      const offers = createIntentStore(w.storage);
      const findings = createFindingIntentStore(w.storage);
      const begun = actions.begin(UUID, A, 'en_route', {});
      if (begun.kind !== 'intent') throw new Error('not begun');
      offers.begin(UUID, A, 'accept');
      findings.begin(UUID, A, UUID, 'record', FINDING);
      queueAFinding(w.queue);
      const outcome = await sendProgress(w.backend.api, w.session, UUID, begun.intent, {
        sleep: () => change(kind, w.session, w.idp),
      });
      expect(!outcome.ok && outcome.state).toBe('aborted');
      for (const key of [
        ACTION_INTENTS_STORAGE_KEY,
        INTENTS_STORAGE_KEY,
        FINDING_INTENTS_STORAGE_KEY,
        OFFLINE_QUEUE_STORAGE_KEY,
      ]) {
        expect(w.storage.has(key), key).toBe(false);
      }
      expect(w.storage.text()).not.toContain(begun.intent.idempotencyKey);
      if (kind !== 'sign_out') {
        const own = actions.begin(UUID, B, 'en_route', {});
        expect(own.kind === 'intent' && own.intent.idempotencyKey).not.toBe(
          begun.intent.idempotencyKey,
        );
        expect(actions.get(UUID, A)).toBeUndefined();
      }
    });
  }
});

describe('G-CMD-RETRY-PERSON-1 plan section 0.2: every generation move unmounts or remounts every mount binding', () => {
  /** Runs `step` on the real controller and reports whether a binding taken before went stale and whether `Protected` dropped its screen. */
  async function observe(
    setUp: (w: Awaited<ReturnType<typeof signedInAsA>>) => Promise<void>,
    step: (w: Awaited<ReturnType<typeof signedInAsA>>) => Promise<void>,
  ) {
    const w = await signedInAsA();
    await setUp(w);
    const before = protectedView(w.session.getState(), 'm');
    if (!before.screen) throw new Error('no screen mounted before the step');
    const bound = w.session.bind();
    const seen: SessionState[] = [];
    const stop = w.session.subscribe((state) => seen.push(state));
    await step(w);
    stop();
    const dropped = seen.some((state) => {
      const view = protectedView(state, 'm');
      return !view.screen || view.key !== before.key;
    });
    return { stale: !bound.current(), dropped };
  }

  const nothing = () => Promise.resolve();
  const signInAs = async (w: Awaited<ReturnType<typeof signedInAsA>>, who: string | undefined) => {
    w.idp.as(who);
    await w.session.signIn({ method: 'email_code', step: 'confirm' } as never);
  };

  const MOVES: Record<string, Parameters<typeof observe>> = {
    'a sign-out': [nothing, (w) => w.session.signOut()],
    'a sign-out, and the same person signs in again': [
      nothing,
      async (w) => {
        await w.session.signOut();
        await signInAs(w, A);
      },
    ],
    'a sign-out, and another person signs in': [
      nothing,
      async (w) => {
        await w.session.signOut();
        await signInAs(w, B);
      },
    ],
    'another person signs in over the held session': [nothing, (w) => signInAs(w, B)],
    'an unnamed person signs in over the held session': [nothing, (w) => signInAs(w, undefined)],
    'another person signs in over an expired session': [
      (w) => {
        w.session.markExpired();
        return Promise.resolve();
      },
      (w) => signInAs(w, B),
    ],
    'a restore names another person': [
      nothing,
      async (w) => {
        w.idp.as(B);
        await w.session.restore();
      },
    ],
    "another call's renewal names another person": [
      nothing,
      (w) => change('renewal_to_b', w.session, w.idp),
    ],
    "another call's renewal names nobody the controller can compare": [
      nothing,
      async (w) => {
        w.idp.as(undefined);
        w.idp.provider.restore = () => Promise.resolve('signed_in');
        await w.session.withRenewal(() => Promise.resolve(expired), isExpiredAnswer);
      },
    ],
  };
  for (const [name, [setUp, step]] of Object.entries(MOVES)) {
    it(`${name}: the binding is stale AND Protected drops the screen (unmount or a new key)`, async () => {
      expect(await observe(setUp, step)).toEqual({ stale: true, dropped: true });
    });
  }

  const SAME: Record<string, Parameters<typeof observe>> = {
    'a same-person renewal': [nothing, (w) => change('renewal_same', w.session, w.idp)],
    'an expiry, and the same person signs in again in place': [
      (w) => {
        w.session.markExpired();
        return Promise.resolve();
      },
      (w) => signInAs(w, A),
    ],
    'a restore of the same person': [nothing, (w) => w.session.restore().then(() => undefined)],
  };
  for (const [name, [setUp, step]] of Object.entries(SAME)) {
    it(`${name}: the binding stays current AND the screen stays mounted`, async () => {
      expect(await observe(setUp, step)).toEqual({ stale: false, dropped: false });
    });
  }
});
