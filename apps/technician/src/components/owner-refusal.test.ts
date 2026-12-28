import { type ApiResult, classifyFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { ownerAllows } from '../lib/owner';
import { type Editor, saveRefusal } from './availability';
import { type Flow, stepRefusal } from './profile-onboarding';

/** The device keeps the send throughout. */
const kept = {
  still: () => true,
  gone: () => {
    throw new Error('the send is still kept');
  },
};

/**
 * FIX-TECH-OWNER-BIND second review MINOR-1: the availability editor and profile onboarding take
 * their owner from the context read, so a different person at a send must make them read the
 * context again (`onOwnerChanged`), and no answer must show their ordinary error. Driven through the
 * same gate the screens call, with the refusal each screen builds.
 */
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const session = {
  withRenewal: <T>(call: () => Promise<T>) => call(),
  // a binding that never goes stale (G-CMD-RETRY-PERSON-1: the gate takes a bound session)
  current: () => true,
};
const api = (answer: ApiResult<unknown>) => ({ call: () => Promise.resolve(answer) }) as never;
const naming = (userId: string): ApiResult<unknown> => ({
  ok: true,
  status: 200,
  replayed: false,
  correlationId: 'c',
  data: { user_id: userId, memberships: [] },
});
const OUTAGE_FAILURE = {
  kind: 'api',
  status: 500,
  code: 'INTERNAL_UNEXPECTED',
  message: 'x',
  retryable: true,
  details: {},
  correlationId: 'ref-500',
} as const;
const outage: ApiResult<unknown> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 500,
    code: 'INTERNAL_UNEXPECTED',
    message: 'x',
    retryable: true,
    details: {},
    correlationId: 'ref-500',
  },
};

const OUTAGE_STATE = classifyFailure(OUTAGE_FAILURE);

/** Whether the gate let the send through (a gate) or refused it (undefined). */
const allowsOf = async (...args: Parameters<typeof ownerAllows>): Promise<boolean> =>
  (await ownerAllows(...args)) !== undefined;

describe('the availability editor at a send', () => {
  it('another person: nothing allowed, the context is read again, the editor shows loading', async () => {
    const shown: Editor[] = [];
    let changed = 0;
    const allowed = await allowsOf(
      api(naming(B)),
      session,
      A,
      'c',
      saveRefusal(
        (next) => shown.push(next),
        () => {
          changed += 1;
        },
      ),
      kept,
    );
    expect(allowed).toBe(false);
    expect(changed).toBe(1);
    expect(shown).toEqual([{ phase: 'loading' }]);
  });

  it('no answer: nothing allowed, the ordinary error with its reference, the context is not re-read', async () => {
    const shown: Editor[] = [];
    let changed = 0;
    const allowed = await allowsOf(
      api(outage),
      session,
      A,
      'c',
      saveRefusal(
        (next) => shown.push(next),
        () => {
          changed += 1;
        },
      ),
      kept,
    );
    expect(allowed).toBe(false);
    expect(changed).toBe(0);
    expect(shown).toEqual([{ phase: 'error', state: OUTAGE_STATE, reference: 'ref-500' }]);
  });

  it('the same person: allowed, nothing shown, nothing re-read', async () => {
    const shown: Editor[] = [];
    let changed = 0;
    const allowed = await allowsOf(
      api(naming(A)),
      session,
      A,
      'c',
      saveRefusal(
        (next) => shown.push(next),
        () => {
          changed += 1;
        },
      ),
      kept,
    );
    expect([allowed, changed, shown]).toEqual([true, 0, []]);
  });
});

describe('profile onboarding at a send', () => {
  const base = { kind: 'start', slot: { id: 'slot-1', version: 1 } } as const;

  it('another person: nothing allowed and the context is read again', async () => {
    const shown: Flow[] = [];
    let changed = 0;
    const allowed = await allowsOf(
      api(naming(B)),
      session,
      A,
      'c',
      stepRefusal(
        base,
        (next) => shown.push(next),
        () => {
          changed += 1;
        },
      ),
      kept,
    );
    expect(allowed).toBe(false);
    expect(changed).toBe(1);
    expect(shown).toEqual([]);
  });

  it('no answer: nothing allowed, the failed notice with its reference', async () => {
    const shown: Flow[] = [];
    const allowed = await allowsOf(
      api(outage),
      session,
      A,
      'c',
      stepRefusal(base, (next) => shown.push(next), undefined),
      kept,
    );
    expect(allowed).toBe(false);
    expect(shown).toEqual([
      {
        base,
        sending: false,
        notice: { kind: 'failed', state: OUTAGE_STATE, reference: 'ref-500' },
      },
    ]);
  });
});
