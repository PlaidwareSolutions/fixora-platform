import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { checkOwner, loadOwner, ownerAllows, runBound } from './owner';

/** The device keeps the send throughout. */
const kept = {
  still: () => true,
  gone: () => {
    throw new Error('the send is still kept');
  },
};

const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';

/** An API whose memberships read answers `answers` in turn; every call is counted. */
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: string[] = [];
  return {
    seen,
    api: {
      call: (operation: string) => {
        seen.push(operation);
        return Promise.resolve(answers.shift() ?? answers[0]);
      },
    } as never,
  };
}
const named = (userId: unknown): ApiResult<unknown> => ({
  ok: true,
  status: 200,
  replayed: false,
  correlationId: 'c',
  data: { user_id: userId, memberships: [] },
});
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
const session = {
  withRenewal: <T>(call: () => Promise<T>) => call(),
  // a binding that never goes stale (G-CMD-RETRY-PERSON-1: the gate takes a bound session)
  current: () => true,
};

describe('FIX-TECH-OWNER-BIND review MINOR-2: loadOwner is the server word or a failure, never a guess', () => {
  it('names the person the self read names, through getOrganizationMemberships only', async () => {
    const { api, seen } = scripted(named(A));
    const answer = await loadOwner(api, 'corr');
    expect(answer.ok && answer.data).toBe(A);
    expect(seen).toEqual(['getOrganizationMemberships']);
  });

  it('an empty user_id is not an owner: a malformed failure with the correlation id', async () => {
    for (const empty of ['', undefined, 7]) {
      const answer = await loadOwner(scripted(named(empty)).api, 'corr');
      expect(answer, String(empty)).toEqual({
        ok: false,
        failure: { kind: 'malformed', status: 200, correlationId: 'corr' },
      });
    }
  });

  it('a failed read is returned as that failure (the screen shows its error, nothing stored)', async () => {
    const answer = await loadOwner(scripted(outage).api, 'corr');
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.failure).toMatchObject({ status: 500, correlationId: 'ref-500' });
  });
});

describe('FIX-TECH-OWNER-BIND review MINOR-1: checkOwner right before a stored key is sent', () => {
  it('the same person: the send may go out', async () => {
    expect(await checkOwner(scripted(named(A)).api, session, A, 'c')).toEqual({ kind: 'same' });
  });

  it('the server now names someone else: other, with who it is (nothing is to be sent)', async () => {
    expect(await checkOwner(scripted(named(B)).api, session, A, 'c')).toEqual({
      kind: 'other',
      ownerId: B,
    });
  });

  it('no answer or no person: failed (fail closed), never same', async () => {
    expect((await checkOwner(scripted(outage).api, session, A, 'c')).kind).toBe('failed');
    expect((await checkOwner(scripted(named('')).api, session, A, 'c')).kind).toBe('failed');
  });
});

/** Whether the gate let the send through (a gate) or refused it (undefined). */
const allowsOf = async (...args: Parameters<typeof ownerAllows>): Promise<boolean> =>
  (await ownerAllows(...args)) !== undefined;

describe('ownerAllows: the gate every send of a stored key goes through', () => {
  const refusals = () => {
    const calls: string[] = [];
    return {
      calls,
      refuse: {
        other: (id: string) => calls.push(`other:${id}`),
        failed: (f: { correlationId: string }) => calls.push(`failed:${f.correlationId}`),
      },
    };
  };
  it('true only for the same person; nothing refused', async () => {
    const r = refusals();
    expect(await allowsOf(scripted(named(A)).api, session, A, 'c', r.refuse, kept)).toBe(true);
    expect(r.calls).toEqual([]);
  });
  it('another person: false, and only the other refusal runs', async () => {
    const r = refusals();
    expect(await allowsOf(scripted(named(B)).api, session, A, 'c', r.refuse, kept)).toBe(false);
    expect(r.calls).toEqual([`other:${B}`]);
  });
  it('no answer: false, and only the failed refusal runs', async () => {
    const r = refusals();
    expect(await allowsOf(scripted(outage).api, session, A, 'c', r.refuse, kept)).toBe(false);
    expect(r.calls).toEqual(['failed:ref-500']);
  });
});

describe('ownerAllows: a send another tab answered, forgot or replaced', () => {
  const refuse = { other: () => undefined, failed: () => undefined };
  const answered: ApiResult<unknown> = {
    ok: true,
    status: 200,
    replayed: false,
    correlationId: 'c',
    data: {},
  };
  const unavailable: ApiResult<unknown> = {
    ok: false,
    failure: {
      kind: 'api',
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'x',
      retryable: true,
      details: {},
      correlationId: 'c',
    },
  };
  /** A send the device keeps until `held.now` is false. */
  const device = () => {
    const held: { now: boolean; gone: number; tried?: boolean } = { now: true, gone: 0 };
    return {
      held,
      send: {
        still: () => held.now,
        gone: (tried: boolean) => {
          held.gone += 1;
          held.tried = tried;
        },
      },
    };
  };

  it('gone while the person was read: no gate, and the screen is told once', async () => {
    const { held, send } = device();
    held.now = false;
    expect(await allowsOf(scripted(named(A)).api, session, A, 'c', refuse, send)).toBe(false);
    expect([held.gone, held.tried]).toEqual([1, false]);
  });

  it('gone between the person’s read and the first request: no request, and none is claimed', async () => {
    const { held, send } = device();
    const gate = await ownerAllows(scripted(named(A)).api, session, A, 'c', refuse, send);
    if (gate === undefined) throw new Error('refused');
    held.now = false;
    let sent = 0;
    await runBound(gate.session, () => {
      sent += 1;
      return Promise.resolve(answered);
    });
    expect(gate.stopped()).toBe(true);
    expect([sent, held.gone, held.tried]).toEqual([0, 1, false]);
  });

  it('someone else signed in: their refusal runs, not this one', async () => {
    const { held, send } = device();
    held.now = false;
    expect(await allowsOf(scripted(named(B)).api, session, A, 'c', refuse, send)).toBe(false);
    expect(held.gone).toBe(0);
  });

  it('gone while a retry waited: no second request, the answer is not used', async () => {
    const { held, send } = device();
    const gate = await ownerAllows(scripted(named(A)).api, session, A, 'c', refuse, send);
    if (gate === undefined) throw new Error('refused');
    let sent = 0;
    await runBound(
      gate.session,
      () => {
        sent += 1;
        return Promise.resolve(sent === 1 ? unavailable : answered);
      },
      {
        sleep: () => {
          held.now = false;
          return Promise.resolve();
        },
      },
    );
    expect(sent).toBe(1);
    expect(gate.stopped()).toBe(true);
    expect(held.gone).toBe(1);
  });

  it('gone while the session was renewed: the call is not made again', async () => {
    const { held, send } = device();
    const renewing = {
      current: () => true,
      withRenewal: async <T>(call: () => Promise<T>): Promise<T> => {
        await call();
        held.now = false;
        return call();
      },
    };
    // the reads of the person before the send are not renewed here
    let owner = true;
    const run = {
      current: () => true,
      withRenewal: <T>(call: () => Promise<T>): Promise<T> =>
        owner ? call() : renewing.withRenewal(call),
    };
    const api = scripted(named(A), named(A), named(A), named(A)).api;
    const gate = await ownerAllows(api, run, A, 'c', refuse, send);
    if (gate === undefined) throw new Error('refused');
    owner = false;
    let sent = 0;
    await gate.session.withRenewal(
      () => {
        sent += 1;
        owner = true;
        return Promise.resolve(answered);
      },
      () => false,
    );
    expect(sent).toBe(1);
    expect(gate.stopped()).toBe(true);
    expect(held.gone).toBe(1);
  });

  it('kept throughout: every retry goes out and nothing is told', async () => {
    const { held, send } = device();
    const gate = await ownerAllows(scripted(named(A)).api, session, A, 'c', refuse, send);
    if (gate === undefined) throw new Error('refused');
    let sent = 0;
    const outcome = await runBound(
      gate.session,
      () => {
        sent += 1;
        return Promise.resolve(sent === 1 ? unavailable : answered);
      },
      { sleep: () => Promise.resolve() },
    );
    expect([sent, outcome.ok, gate.stopped(), held.gone]).toEqual([2, true, false, 0]);
  });
});
