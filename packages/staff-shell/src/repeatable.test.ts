import type { ApiFailure, ApiResult, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createDraftStore } from './drafts.js';
import { repeatable } from './repeatable.js';

const failure = (status: number, code: string): ApiFailure => ({
  kind: 'api',
  code,
  message: '',
  retryable: false,
  details: {},
  status,
  requestId: 'r',
  correlationId: 'c',
});
const LOST: ApiFailure = { kind: 'network', correlationId: 'c' };

/** One press that sends once for each scripted answer; answers with the key held after it. */
async function press(answers: readonly ApiFailure[]) {
  const drafts = createDraftStore(() => 1);
  let made = 0;
  const intent = (): Intent => ({ idempotencyKey: `k${String(++made)}`, correlationId: 'c' });
  const key = () => drafts.intentFor('s', 'body', intent).idempotencyKey;
  const left = [...answers];
  const held = key();
  await repeatable(
    drafts,
    's',
    (): Promise<ApiResult<never>> =>
      Promise.resolve({ ok: false, failure: left.shift() ?? LOST } as ApiResult<never>),
    async (send) => {
      while (left.length > 0) await send({ idempotencyKey: held, correlationId: 'c' });
      return { ok: false };
    },
  );
  return { held, next: key() };
}

describe('the key of a command the server refuses while what it made is in force', () => {
  it.each([
    ['no answer', [LOST]],
    ['a server error', [failure(500, 'INTERNAL')]],
    ['a refused sign-in after a lost answer', [LOST, failure(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')]],
  ])('%s: the next press has its own', async (_name, answers) => {
    const { held, next } = await press(answers);
    expect(next).not.toBe(held);
  });

  it.each([
    ['a refused sign-in', [failure(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')]],
    ['a refusal', [failure(409, 'ELIGIBILITY_BLOCK_ALREADY_ACTIVE')]],
  ])('%s: nothing was lost, so it is the same request', async (_name, answers) => {
    const { held, next } = await press(answers);
    expect(next).toBe(held);
  });
});

describe('a refusal while an earlier press has no clear answer', () => {
  const REFUSED = failure(409, 'NOT_ELIGIBLE');
  it('is marked from the next press on, until the command succeeds', async () => {
    const drafts = createDraftStore(() => 1);
    const press = (answer: ApiResult<string>) =>
      repeatable<string, { ok: boolean; refusal?: { id: string; earlierUnknown?: true } }>(
        drafts,
        's',
        () => Promise.resolve(answer),
        async (send) =>
          (await send({ idempotencyKey: 'k', correlationId: 'c' })).ok
            ? { ok: true }
            : { ok: false, refusal: { id: 'refused' } },
      );
    const refused = { ok: false, failure: REFUSED } as const;
    expect((await press(refused)).refusal).toEqual({ id: 'refused' });
    expect((await press({ ok: false, failure: LOST })).refusal).toEqual({ id: 'refused' });
    const marked = { id: 'refused', earlierUnknown: true };
    expect((await press(refused)).refusal).toEqual(marked);
    expect((await press(refused)).refusal).toEqual(marked);
    const done: ApiResult<string> = {
      ok: true,
      status: 200,
      replayed: false,
      correlationId: 'c',
      data: '',
    };
    expect(await press(done)).toEqual({ ok: true });
    expect((await press(refused)).refusal).toEqual({ id: 'refused' });
  });
});
