import type { ApiFailure, ApiResult, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createDraftStore } from './drafts.js';
import { refusedWith, repeatable, withEarlier, withReadAgain } from './repeatable.js';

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
    { scope: 's', about: 'B' },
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
  const refused = { ok: false, failure: REFUSED } as const;
  const lost = { ok: false, failure: LOST } as const;
  const inForce = { ok: false, failure: failure(409, 'IN_FORCE') } as const;
  const marked = { id: 'refused', earlierUnknown: true };
  function presses() {
    const drafts = createDraftStore(() => 1);
    return (answer: ApiResult<string>, about: unknown = 'B') =>
      repeatable<
        string,
        { ok: boolean; refusal?: { id: string; earlierUnknown?: true; earlierSettled?: true } }
      >(
        drafts,
        { scope: 's', about, settled: refusedWith('IN_FORCE') },
        () => Promise.resolve(answer),
        async (send) =>
          (await send({ idempotencyKey: 'k', correlationId: 'c' })).ok
            ? { ok: true }
            : { ok: false, refusal: { id: 'refused' } },
      );
  }
  it('is marked from the next press on, until the command succeeds', async () => {
    const press = presses();
    expect((await press(refused)).refusal).toEqual({ id: 'refused' });
    expect((await press(lost)).refusal).toEqual({ id: 'refused' });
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

  it('is marked no more once a refusal says that it is in force', async () => {
    const press = presses();
    expect((await press(inForce)).refusal).toEqual({ id: 'refused' });
    await press(lost);
    // what is in force may be what the earlier press made
    expect((await press(inForce)).refusal).toEqual({ id: 'refused', earlierSettled: true });
    expect((await press(inForce)).refusal).toEqual({ id: 'refused' });
    expect((await press(refused)).refusal).toEqual({ id: 'refused' });
  });

  it('is marked for the thing that was unclear, not for another', async () => {
    const press = presses();
    await press(lost, 'B');
    expect((await press(refused, 'C')).refusal).toEqual({ id: 'refused' });
    expect((await press(refused, 'B')).refusal).toEqual(marked);
  });

  it('keeps its own text and adds that this answer is about this try only', () => {
    expect(withEarlier('Choose another.', undefined)).toBe('Choose another.');
    expect(withEarlier('Choose another.', true)).toMatch(
      /^Choose another\. This answer is about this try only: an earlier try .* Once the page has been read again/,
    );
  });

  it('does not say that the page is read where it is not', () => {
    expect(withEarlier('Refused.', 'case')).not.toContain('read again');
    expect(withEarlier('Refused.', 'case')).toContain('shows the working case');
  });
});

describe('withReadAgain', () => {
  const said =
    'Someone may have moved it. The claim was read again; check what you see before you act.';

  it('says that the record was read again only once a newer read has answered', () => {
    expect(withReadAgain(said, 'landed')).toBe(said);
    expect(withReadAgain(said, 'running')).toBe(
      'Someone may have moved it. The claim is being read again.',
    );
    expect(withReadAgain(said, 'failed')).toBe(
      'Someone may have moved it. The claim could not be read again just now. Refresh before you act.',
    );
  });

  it('says nothing of a read where none follows', () => {
    expect(withReadAgain(said, 'unsaid')).toBe('Someone may have moved it.');
    expect(withReadAgain('Nothing changed and the case was read again. Wait.', 'unsaid')).toBe(
      'Nothing changed. Wait.',
    );
    expect(withReadAgain('The record was read again.', 'unsaid')).toBe(
      'Choose Refresh to read it again.',
    );
  });

  it('reads every form of the sentence the staff apps use, and nothing else', () => {
    expect(withReadAgain('Nothing changed and the case was read again.', 'failed')).toBe(
      'Nothing changed and the case could not be read again just now.',
    );
    expect(withReadAgain('The versions were read again. Nothing was changed.', 'running')).toBe(
      'The versions are being read again. Nothing was changed.',
    );
    expect(withReadAgain('What is shown was read again.', 'failed')).toBe(
      'What is shown could not be read again just now.',
    );
    for (const read of ['running', 'failed', 'unsaid'] as const)
      expect(withReadAgain('Read the case again and check its state.', read)).toBe(
        'Read the case again and check its state.',
      );
  });
});
