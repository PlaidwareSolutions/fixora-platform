import { afterAll, beforeAll, expect, test } from 'vitest';

import {
  type PaymentProviderServer,
  createPaymentProviderServer,
} from './payment-provider-server.js';

/** The payment drills count what moved at this stand-in, so it must keep its keys as the provider does. */
let provider: PaymentProviderServer;
beforeAll(async () => {
  provider = await createPaymentProviderServer();
});
afterAll(() => provider.close());

const pay = async (path: string, key: string, form: Record<string, string>) => {
  const response = await provider.fetch(`https://provider.example${path}`, {
    method: 'POST',
    headers: { 'idempotency-key': key, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

test('the same request under the same key, after its answer was lost: the same refund, moved once', async () => {
  provider.mode = 'cuts-after-taking';
  await expect(pay('/v1/refunds', 'key-1', { amount: '500' })).rejects.toThrow();
  expect(provider.moved).toEqual([{ kind: 'REFUND', amount: 500, key: 'key-1' }]);
  provider.mode = 'answers';
  const again = await pay('/v1/refunds', 'key-1', { amount: '500' });
  expect(again).toMatchObject({ status: 200, body: { object: 'refund', amount: 500 } });
  expect(await pay('/v1/refunds', 'key-1', { amount: '500' })).toEqual(again);
  expect(provider.moved).toHaveLength(1);
  expect(provider.asked).toEqual(['key-1', 'key-1', 'key-1']);
  // another key is another refund
  expect((await pay('/v1/refunds', 'key-2', { amount: '500' })).body.id).not.toBe(again.body.id);
  expect(provider.moved).toHaveLength(2);
});

test('a key that was used for other details is refused, and moves nothing', async () => {
  const before = provider.moved.length;
  await pay('/v1/payouts', 'key-3', { amount: '700' });
  for (const [path, amount] of [
    ['/v1/payouts', '701'],
    ['/v1/refunds', '700'],
  ] as const) {
    expect(await pay(path, 'key-3', { amount })).toMatchObject({
      status: 400,
      body: { error: { type: 'idempotency_error' } },
    });
  }
  expect(provider.moved.slice(before)).toEqual([{ kind: 'PAYOUT', amount: 700, key: 'key-3' }]);
  expect(provider.mistakes).toEqual([]);
});
