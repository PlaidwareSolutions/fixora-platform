import { describe, expect, it } from 'vitest';

import type { ApiResult } from './client.js';
import { mayBeCarriedOut, runCommand } from './command.js';
import { isOutcomeUnknown } from './failure.js';
import type { Intent } from './ids.js';

const C = '22222222-2222-4222-8222-222222222222';
const noSleep = (): Promise<void> => Promise.resolve();

function failure(
  status: number,
  code: string,
  details: Record<string, unknown> = {},
): ApiResult<never> {
  return {
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: '',
      retryable: false,
      details,
      correlationId: C,
    },
  };
}

describe('runCommand', () => {
  it('sends an operation the contract marks as one attempt once, whatever the caller asks (FIX-DIAG-013)', async () => {
    for (const kind of ['timeout', 'network'] as const) {
      let sent = 0;
      const outcome = await runCommand<never>(
        () => {
          sent += 1;
          return Promise.resolve({
            ok: false,
            failure: { kind, correlationId: C, singleAttempt: true },
          });
        },
        { sleep: noSleep, attempts: 5 },
      );
      expect([outcome.ok, sent]).toEqual([false, 1]);
    }
  });

  it('retries a timeout and an in-progress answer with the same key, and a replay is success (AC-09)', async () => {
    const keys: string[] = [];
    const answers: ApiResult<{ id: string }>[] = [
      { ok: false, failure: { kind: 'timeout', correlationId: C } },
      failure(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'),
      { ok: true, status: 201, data: { id: 'h1' }, replayed: true, correlationId: C },
    ];
    const outcome = await runCommand(
      (intent: Intent) => {
        keys.push(intent.idempotencyKey);
        return Promise.resolve(answers.shift() ?? failure(500, 'INTERNAL_UNEXPECTED'));
      },
      { sleep: noSleep },
    );
    expect(outcome).toMatchObject({ ok: true, data: { id: 'h1' }, replayed: true });
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('keeps the intent of an offline failure so the next attempt reuses the key', async () => {
    const outcome = await runCommand(
      () => Promise.resolve({ ok: false, failure: { kind: 'network', correlationId: C } }),
      {
        sleep: noSleep,
        attempts: 2,
      },
    );
    expect(outcome.ok).toBe(false);
    const keys: string[] = [];
    await runCommand(
      (intent) => {
        keys.push(intent.idempotencyKey);
        return Promise.resolve({
          ok: true,
          status: 201,
          data: null,
          replayed: false,
          correlationId: C,
        });
      },
      { intent: outcome.intent },
    );
    expect(keys).toEqual([outcome.intent.idempotencyKey]);
  });

  it('ends on VERSION_CONFLICT with the current version and does not retry (AC-10)', async () => {
    let calls = 0;
    const outcome = await runCommand(
      () => {
        calls += 1;
        return Promise.resolve(failure(409, 'VERSION_CONFLICT', { current_version: 7 }));
      },
      { sleep: noSleep },
    );
    expect(calls).toBe(1);
    expect(outcome).toMatchObject({ ok: false, state: 'conflict', currentVersion: 7 });
  });

  it('never retries IDEMPOTENCY_KEY_REUSED and honours Retry-After on 429', async () => {
    const reused = await runCommand(() => Promise.resolve(failure(409, 'IDEMPOTENCY_KEY_REUSED')), {
      sleep: noSleep,
    });
    expect(reused).toMatchObject({ ok: false, state: 'key_reused' });
    const waits: number[] = [];
    const limited: ApiResult<never> = {
      ok: false,
      failure: {
        kind: 'api',
        status: 429,
        code: 'RATE_LIMITED',
        message: '',
        retryable: true,
        details: {},
        retryAfterMs: 2000,
        correlationId: C,
      },
    };
    const outcome = await runCommand(() => Promise.resolve(limited), {
      attempts: 2,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(waits).toEqual([2000]);
    expect(outcome).toMatchObject({ ok: false, state: 'rate_limited' });
  });

  it('does not sit through a long Retry-After: it ends at once with the state and the wait (review 14)', async () => {
    const waits: number[] = [];
    let sent = 0;
    const limited: ApiResult<never> = {
      ok: false,
      failure: {
        kind: 'api',
        status: 429,
        code: 'RATE_LIMITED',
        message: '',
        retryable: true,
        details: {},
        retryAfterMs: 60_000,
        correlationId: C,
      },
    };
    const outcome = await runCommand(
      () => {
        sent += 1;
        return Promise.resolve(limited);
      },
      {
        attempts: 3,
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      },
    );
    expect(sent).toBe(1);
    expect(waits).toEqual([]);
    expect(outcome).toMatchObject({ ok: false, state: 'rate_limited', retryAfterMs: 60_000 });
  });

  it('still sleeps through a wait at the cap', async () => {
    const waits: number[] = [];
    const limited: ApiResult<never> = {
      ok: false,
      failure: {
        kind: 'api',
        status: 429,
        code: 'RATE_LIMITED',
        message: '',
        retryable: true,
        details: {},
        retryAfterMs: 10_000,
        correlationId: C,
      },
    };
    await runCommand(() => Promise.resolve(limited), {
      attempts: 2,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(waits).toEqual([10_000]);
  });
});

describe('runCommand and a request that was not sent', () => {
  const notSent: ApiResult<never> = {
    ok: false,
    failure: { kind: 'aborted', correlationId: C, notSent: true },
  };
  const unknownAfter = async (...answers: ApiResult<never>[]): Promise<boolean> => {
    const outcome = await runCommand<never>(() => Promise.resolve(answers.shift() ?? notSent), {
      sleep: noSleep,
    });
    if (outcome.ok) throw new Error('expected a failure');
    expect(outcome.state).toBe('aborted');
    return isOutcomeUnknown(outcome.failure);
  };

  it('was not carried out, unless an earlier attempt of the run may have been', async () => {
    expect(await unknownAfter(notSent)).toBe(false);
    expect(await unknownAfter(failure(429, 'RATE_LIMITED'), notSent)).toBe(false);
    const timeout = { kind: 'timeout', correlationId: C } as const;
    expect(await unknownAfter({ ok: false, failure: timeout }, notSent)).toBe(true);
  });
});

describe('runCommand bound to the person it was started for (G-CMD-RETRY-PERSON-1)', () => {
  const unavailable = (): ApiResult<never> => failure(503, 'SERVICE_UNAVAILABLE');

  it('ends as aborted, nothing more sent, when the person may have changed during the wait', async () => {
    let current = true;
    const keys: string[] = [];
    const asked: number[] = [];
    const outcome = await runCommand(
      (intent: Intent) => {
        keys.push(intent.idempotencyKey);
        return Promise.resolve(unavailable());
      },
      {
        sleep: () => {
          current = false; // another call's renewal found another person while this one waited
          return Promise.resolve();
        },
        stillCurrent: () => {
          asked.push(keys.length);
          return current;
        },
      },
    );
    expect(keys).toHaveLength(1);
    expect(asked).toEqual([1]); // asked after the wait, never before the first attempt
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.state).toBe('aborted');
    expect(outcome.failure).toEqual({
      kind: 'aborted',
      correlationId: outcome.intent.correlationId,
    });
    expect(outcome.intent.idempotencyKey).toBe(keys[0]);
  });

  it('retries as today while the predicate answers true', async () => {
    const keys: string[] = [];
    const answers: ApiResult<{ id: string }>[] = [
      unavailable(),
      { ok: true, status: 201, data: { id: 'h1' }, replayed: false, correlationId: C },
    ];
    const outcome = await runCommand(
      (intent: Intent) => {
        keys.push(intent.idempotencyKey);
        return Promise.resolve(answers.shift() ?? unavailable());
      },
      { sleep: noSleep, stillCurrent: () => true },
    );
    expect(outcome.ok).toBe(true);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('is never asked for a run that needs no retry', async () => {
    let asked = 0;
    const outcome = await runCommand(() => Promise.resolve(unavailable()), {
      attempts: 1,
      sleep: noSleep,
      stillCurrent: () => {
        asked += 1;
        return false;
      },
    });
    expect(asked).toBe(0);
    expect(!outcome.ok && outcome.state).toBe('unavailable');
  });
});

describe('mayBeCarriedOut', () => {
  const lost: ApiResult<never> = { ok: false, failure: { kind: 'network', correlationId: C } };
  const run = (answers: ApiResult<never>[], options: Parameters<typeof runCommand>[1] = {}) =>
    runCommand(() => Promise.resolve(answers.shift() ?? lost), { sleep: noSleep, ...options });

  it.each([
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
    [429, 'RATE_LIMITED', 'rate_limited'],
  ])(
    'a lost answer and then a %i: the refusal is the last answer, the first try stays open',
    async (status, code, state) => {
      const refused = failure(status, code);
      const outcome = await run([lost, refused, refused]);
      expect(outcome).toMatchObject({ ok: false, state, unclear: true });
      expect(mayBeCarriedOut(outcome)).toBe(true);
      // refused from the start, nothing was carried out, and the outcome has no new field
      const only = await run([refused, refused, refused]);
      expect(mayBeCarriedOut(only)).toBe(false);
      expect(only).not.toHaveProperty('unclear');
    },
  );

  it('carries over to the next press with the same key, however often, and to no other key', async () => {
    const refused = failure(403, 'AUTH_FORBIDDEN');
    const first = await run([lost, refused]);
    const second = await run([refused], { intent: first.intent, earlier: first });
    const third = await run([refused], { intent: second.intent, earlier: second });
    expect([second, third].map(mayBeCarriedOut)).toEqual([true, true]);
    expect(third.intent).toBe(first.intent);
    expect(mayBeCarriedOut(await run([refused], { earlier: first }))).toBe(false);
  });

  it('is never said of a success, nor of a run that ended before anything was sent', async () => {
    const ok = await runCommand(() =>
      Promise.resolve({ ok: true, status: 200, data: 1, replayed: false, correlationId: C }),
    );
    expect(mayBeCarriedOut(ok)).toBe(false);
    const notSent: ApiResult<never> = {
      ok: false,
      failure: { kind: 'aborted', notSent: true, correlationId: C },
    };
    expect(mayBeCarriedOut(await run([notSent]))).toBe(false);
  });
});
