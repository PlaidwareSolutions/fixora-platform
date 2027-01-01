import type { ApiResult, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { render, testServices } from './test-services';
import { useCommand } from './use-server';

/**
 * `useCommand`, held by one mounted screen: the server render hands out its `submit`, whose memory of
 * the last submission lives in refs, so the presses below are those of one screen.
 */
const failure = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: '',
    retryable: false,
    details: {},
    correlationId: '22222222-2222-4222-8222-222222222222',
  },
});

async function mounted() {
  const { services, session } = testServices();
  await session.restore();
  const keys: string[] = [];
  let command: ReturnType<typeof useCommand<string>> | undefined;
  function Screen() {
    command = useCommand<string>();
    return null;
  }
  render(services, <Screen />);
  const { submit } = command ?? {};
  if (submit === undefined) throw new Error('not rendered');
  const press = (what: object, answer: ApiResult<string>) =>
    submit(what, (intent: Intent) => {
      keys.push(intent.idempotencyKey);
      return Promise.resolve(answer);
    });
  return { keys, press };
}

const LOST = failure(500, 'INTERNAL_UNEXPECTED');
const DONE: ApiResult<string> = {
  ok: true,
  data: 'done',
  status: 200,
  correlationId: '22222222-2222-4222-8222-222222222222',
  replayed: false,
};

describe('useCommand: one key for one and the same request', () => {
  it('keeps the key when the same thing is sent again, and what was unclear stays so', async () => {
    const { keys, press } = await mounted();
    await press({ body: { version: 'a' } }, LOST);
    const refused = await press({ body: { version: 'a' } }, failure(403, 'AUTH_FORBIDDEN'));
    expect(keys[1]).toBe(keys[0]);
    expect(refused).toMatchObject({ ok: false, state: 'forbidden', unclear: true });
  });

  it('sends anything else with a new key, of which nothing earlier is unclear', async () => {
    const { keys, press } = await mounted();
    await press({ body: { version: 'a' } }, LOST);
    const refused = await press({ body: { version: 'b' } }, failure(403, 'AUTH_FORBIDDEN'));
    expect(keys[1]).not.toBe(keys[0]);
    expect(refused).not.toHaveProperty('unclear');
  });

  it('drops the key once it succeeded: the same thing asked for again is a new request', async () => {
    const { keys, press } = await mounted();
    await press({}, DONE);
    await press({}, DONE);
    expect(keys[1]).not.toBe(keys[0]);
  });
});
