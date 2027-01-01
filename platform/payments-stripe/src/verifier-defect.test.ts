import { hmacSha256 } from '@fixora/platform-webhooks';
import { SecretValue } from '@fixora/platform-config';
import { expect, test, vi } from 'vitest';

import { STRIPE_WEBHOOK_API_VERSION } from './transport.js';
import { createStripeWebhookVerifier } from './verifier.js';

vi.mock('./amounts.js', () => ({
  fromStripeAmount: () => {
    throw new TypeError('a defect of our own');
  },
}));

/** G-COM-006-3: taken as unreadable, the event would be answered 2xx and lost; refused, it comes again. */
test('a defect of our own code is thrown on, never taken as an event that cannot be read', async () => {
  const secret = 'whsec_fake_not_a_secret';
  const at = 1_764_590_400;
  const verifier = createStripeWebhookVerifier({
    secret: new SecretValue(secret),
    clock: () => new Date(at * 1000),
  });
  const verify = (object: Record<string, unknown>) => {
    const body = JSON.stringify({
      id: 'evt_Fx0000000001',
      object: 'event',
      api_version: STRIPE_WEBHOOK_API_VERSION,
      account: 'acct_Fx0000000001',
      created: at,
      livemode: false,
      type: 'refund.updated',
      data: { object },
      request: null,
    });
    const signature = hmacSha256(secret, `${String(at)}.${body}`).toString('hex');
    return verifier.verify(
      {
        rawBody: Buffer.from(body),
        header: (name) =>
          name === 'stripe-signature' ? `t=${String(at)},v1=${signature}` : undefined,
      },
      { correlationId: 'test', cancellation: new AbortController().signal },
    );
  };
  await expect(verify({ id: 're_Fx0000000001', status: 'succeeded' })).rejects.toThrow(
    'a defect of our own',
  );
  // an event that really cannot be read is still taken
  await expect(verify({ id: 're_Fx0000000001', status: 'mystery' })).resolves.toMatchObject({
    eventId: 'evt_Fx0000000001#unreadable',
  });
});
