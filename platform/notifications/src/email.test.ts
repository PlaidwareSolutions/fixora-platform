import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { isAppError } from '@fixora/platform-errors';
import { verifyDelivery } from '@fixora/platform-webhooks';
import { describe, expect, test } from 'vitest';

import { readEmailDeliveryFact, readEmailSendReceipt } from './email.js';
import { createTestEmailProvider } from './testing.js';

const CONTEXT = Object.freeze({ correlationId: 'c-1', cancellation: NEVER_CANCELLED });

const verified = (payload: unknown) =>
  verifyDelivery(
    {
      verify: () =>
        Promise.resolve({
          eventId: 'msg_1',
          eventType: 'email.delivered',
          payload: payload as never,
        }),
    },
    { rawBody: new Uint8Array(), header: () => undefined },
    CONTEXT,
  );

describe('FIX-ENG-006: the email port', () => {
  test('a receipt without a usable message id is an unknown outcome, never a send', () => {
    expect(readEmailSendReceipt({ providerMessageId: 'abc' }, 'x')).toEqual({
      providerMessageId: 'abc',
    });
    for (const bad of [null, {}, { providerMessageId: '' }, { providerMessageId: 'a b' }]) {
      let caught: unknown;
      try {
        readEmailSendReceipt(bad, 'x');
      } catch (error) {
        caught = error;
      }
      expect(isProviderFailure(caught) && caught.code).toBe('PROVIDER_INVALID_RESPONSE');
    }
  });

  test('a delivery fact only from a verified event, with a normalised payload', async () => {
    const event = await verified({
      provider_message_id: 'em_1',
      kind: 'DELIVERED',
      occurred_at: '2026-11-28T12:00:00.000Z',
    });
    expect(readEmailDeliveryFact(event)).toEqual({
      eventId: 'msg_1',
      providerMessageId: 'em_1',
      kind: 'DELIVERED',
      occurredAt: '2026-11-28T12:00:00.000Z',
    });
    // a hand-built object of the same shape is refused
    expect(() => readEmailDeliveryFact({ ...event })).toThrow(TypeError);
    for (const payload of [
      { provider_message_id: 'em_1', kind: 'OPENED', occurred_at: null },
      { provider_message_id: null, kind: 'BOUNCED', occurred_at: null },
      { provider_message_id: 'em_1', kind: 'DELIVERED', occurred_at: 'yesterday' },
      null,
    ]) {
      let caught: unknown;
      try {
        readEmailDeliveryFact(await verified(payload));
      } catch (error) {
        caught = error;
      }
      expect(isAppError(caught) && caught.code).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
    const other = await verified({ provider_message_id: null, kind: 'OTHER', occurred_at: null });
    expect(readEmailDeliveryFact(other).kind).toBe('OTHER');
  });

  test('the test double keeps what it was given and delivers nothing', async () => {
    const provider = createTestEmailProvider();
    const receipt = await provider.send(
      { to: 'a@example.test', subject: 's', text: 't', idempotencyKey: 'k' },
      CONTEXT,
    );
    expect(receipt).toEqual({ providerMessageId: 'test-message-1' });
    expect(provider.calls).toHaveLength(1);
    const failing = createTestEmailProvider({ answer: () => Promise.reject(new Error('no')) });
    await expect(
      failing.send({ to: 'a', subject: 's', text: 't', idempotencyKey: 'k' }, CONTEXT),
    ).rejects.toThrow('no');
  });
});
