import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type ActionIntent, createActionIntentStore } from './action-intents';
import {
  PROFILE_ACTION_OPERATIONS,
  awaitsSubmit,
  beginStep as beginOrSay,
  dropFinishedSteps,
  resolvesStep,
  sendStep,
  settleStep,
  subjectOf,
} from './profile-onboarding';
import { testDevice } from './device.test-support';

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
const ok = <T>(data: T): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
const technician = (status: string, version: number) => ({
  id: 't1',
  contractor_id: 'c1',
  status,
  status_changed_at: '2026-11-23T00:00:00Z',
  version,
  service_profile_approved: false,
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
const stored = (
  action: ActionIntent['action'],
  payload: Record<string, unknown>,
): ActionIntent => ({
  subjectId: subjectOf('profile_start', 't1'),
  action,
  ownerId: 'user-a',
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  correlationId: '22222222-2222-4222-8222-222222222222',
  payload,
  createdAt: 1,
});

/** The step a readable device gives. */
const beginStep = (...args: Parameters<typeof beginOrSay>) => {
  const begun = beginOrSay(...args);
  if (begun === 'unreadable') throw new Error('the device can be read here');
  return begun;
};

/** A storage double: what the device store would hold. */
const memoryStorage = testDevice;

describe('the profile steps (FIX-VS-003 section 7.5)', () => {
  it('names exactly the two writes', () => {
    expect([...PROFILE_ACTION_OPERATIONS]).toEqual([
      'createTechnicianProfile',
      'submitTechnicianProfile',
    ]);
  });

  it('only a started record waits for the submit; every later status shows its own screen', () => {
    expect(awaitsSubmit({ status: 'PROFILE_STARTED' })).toBe(true);
    for (const status of ['INVITED', 'IDENTITY_PENDING', 'REVIEW', 'ACTIVE', 'REJECTED'] as const) {
      expect(awaitsSubmit({ status }), status).toBe(false);
    }
  });

  it('the start goes to createTechnicianProfile on the slot, the submit to submitTechnicianProfile, each with the stored key and version on every retry', async () => {
    const start = scripted(down('timeout'), ok(technician('PROFILE_STARTED', 2)));
    const started = await sendStep(
      start.api,
      session,
      't1',
      stored('profile_start', { expected_version: 1 }),
      instant,
    );
    expect(settleStep(started)).toEqual({
      kind: 'done',
      technician: technician('PROFILE_STARTED', 2),
    });
    expect(start.seen.map((s) => s.operation)).toEqual([
      'createTechnicianProfile',
      'createTechnicianProfile',
    ]);
    for (const s of start.seen) {
      expect(s.input.idempotencyKey).toBe('11111111-1111-4111-8111-111111111111');
      expect(s.input.body).toEqual({ expected_version: 1 });
      expect(s.input.params).toEqual({ technicianId: 't1' });
    }
    const submit = scripted(ok(technician('IDENTITY_PENDING', 3)));
    await sendStep(
      submit.api,
      session,
      't1',
      stored('profile_submit', { expected_version: 2 }),
      instant,
    );
    expect(submit.seen.map((s) => [s.operation, s.input.body])).toEqual([
      ['submitTechnicianProfile', { expected_version: 2 }],
    ]);
  });

  it('a damaged stored version is never sent', async () => {
    const { api, seen } = scripted();
    const outcome = await sendStep(
      api,
      session,
      't1',
      stored('profile_start', { expected_version: '1' }),
      instant,
    );
    expect(seen).toHaveLength(0);
    expect(outcome.ok).toBe(false);
  });

  it('settles by state and code: a conflict or 422 is refused (re-read), the rest as the server said', async () => {
    const settle = async (answer: ApiResult<unknown>) =>
      settleStep(
        await sendStep(
          scripted(answer).api,
          session,
          't1',
          stored('profile_start', { expected_version: 1 }),
          { ...instant, attempts: 1 },
        ),
      );
    expect(await settle(failure(409, 'SUPPLY_PROFILE_NOT_CLAIMABLE'))).toEqual({
      kind: 'refused',
    });
    expect(await settle(failure(409, 'VERSION_CONFLICT'))).toEqual({ kind: 'refused' });
    expect(await settle(failure(409, 'SUPPLY_INVALID_STATE_TRANSITION'))).toEqual({
      kind: 'refused',
    });
    expect(await settle(failure(422, 'SOMETHING_UNPROCESSABLE'))).toEqual({ kind: 'refused' });
    expect(await settle(failure(403, 'SUPPLY_ACTOR_NOT_PERMITTED'))).toEqual({ kind: 'forbidden' });
    expect(await settle(down('network'))).toEqual({ kind: 'unconfirmed' });
    expect(await settle(down('timeout'))).toEqual({ kind: 'unconfirmed' });
    expect(await settle(failure(401, 'AUTH_CREDENTIAL_EXPIRED'))).toEqual({ kind: 'expired' });
    expect(await settle(failure(404, 'SUPPLY_TECHNICIAN_NOT_FOUND'))).toEqual({
      kind: 'failed',
      state: 'not_found',
      reference: 'ref-1',
    });
  });

  it('only a definitive answer resolves the stored intent', () => {
    expect(resolvesStep({ kind: 'unconfirmed' })).toBe(false);
    // a refused session keeps the key: the press after signing in again reuses it
    expect(resolvesStep({ kind: 'expired' })).toBe(false);
    expect(resolvesStep({ kind: 'refused' })).toBe(true);
    expect(resolvesStep({ kind: 'forbidden' })).toBe(true);
  });
});

const A = 'user-a';
const B = 'user-b';

describe('the stored intent of a step', () => {
  it('the same step at the same version takes up the same key (a retry after a reload replays)', () => {
    const storage = memoryStorage();
    const first = beginStep(createActionIntentStore(storage), A, 'profile_start', 't1', 1);
    const again = beginStep(createActionIntentStore(storage), A, 'profile_start', 't1', 1);
    expect(first?.idempotencyKey).toBeDefined();
    expect(again?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(again?.subjectId).toBe('profile_start:t1');
  });

  it('a stored step for another version is moot and replaced by a fresh key', () => {
    const storage = memoryStorage();
    const old = beginStep(createActionIntentStore(storage), A, 'profile_submit', 't1', 2);
    const fresh = beginStep(createActionIntentStore(storage), A, 'profile_submit', 't1', 3);
    expect(fresh?.idempotencyKey).not.toBe(old?.idempotencyKey);
    expect(fresh?.payload).toEqual({ expected_version: 3 });
  });

  it('the start and the submit of one record never share a subject', () => {
    const store = createActionIntentStore(memoryStorage());
    const start = beginStep(store, A, 'profile_start', 't1', 1);
    const submit = beginStep(store, A, 'profile_submit', 't1', 2);
    expect(start?.idempotencyKey).not.toBe(submit?.idempotencyKey);
    expect(store.get(subjectOf('profile_start', 't1'), A)?.action).toBe('profile_start');
    expect(store.get(subjectOf('profile_submit', 't1'), A)?.action).toBe('profile_submit');
  });

  it("FIX-TECH-OWNER-BIND: another person's stored step is never taken up (a NEW key) and nothing is begun without an owner", () => {
    const storage = memoryStorage();
    const mine = beginStep(createActionIntentStore(storage), A, 'profile_start', 't1', 1);
    // B's home screen is loaded before B can tap: A's step goes then
    createActionIntentStore(storage).claim(B);
    const theirs = beginStep(createActionIntentStore(storage), B, 'profile_start', 't1', 1);
    expect(theirs?.idempotencyKey).toBeDefined();
    expect(theirs?.idempotencyKey).not.toBe(mine?.idempotencyKey);
    expect(theirs?.ownerId).toBe(B);
    expect(storage.text()).not.toContain(mine?.idempotencyKey ?? 'x');
    expect(beginStep(createActionIntentStore(storage), undefined, 'profile_start', 't1', 1)).toBe(
      undefined,
    );
  });
});

describe('a stored step the fresh record shows to be over', () => {
  const kept = (status: string, action: 'profile_start' | 'profile_submit', id = 't1') => {
    const store = createActionIntentStore(memoryStorage(), { now: () => 1 });
    beginStep(store, 'user-a', action, id, 1);
    dropFinishedSteps(store, 'user-a', [technician(status, 3)] as never);
    return store.list('user-a').length === 1;
  };

  it('a submit is dropped once the record no longer waits for it, and kept while it does', () => {
    expect(kept('IDENTITY_PENDING', 'profile_submit')).toBe(false);
    expect(kept('ACTIVE', 'profile_submit')).toBe(false);
    expect(kept('PROFILE_STARTED', 'profile_submit')).toBe(true);
    expect(kept('INVITED', 'profile_submit')).toBe(true);
  });

  it('a start is dropped once the record is started, and kept before', () => {
    expect(kept('PROFILE_STARTED', 'profile_start')).toBe(false);
    expect(kept('IDENTITY_PENDING', 'profile_start')).toBe(false);
    expect(kept('INVITED', 'profile_start')).toBe(true);
  });

  it('nothing is dropped for another record, another person, or no owner', () => {
    expect(kept('IDENTITY_PENDING', 'profile_submit', 't2')).toBe(true);
    const store = createActionIntentStore(memoryStorage(), { now: () => 1 });
    beginStep(store, 'user-a', 'profile_submit', 't1', 1);
    dropFinishedSteps(store, 'user-b', [technician('ACTIVE', 3)] as never);
    dropFinishedSteps(store, undefined, [technician('ACTIVE', 3)] as never);
    expect(store.list('user-a')).toHaveLength(1);
  });
});
