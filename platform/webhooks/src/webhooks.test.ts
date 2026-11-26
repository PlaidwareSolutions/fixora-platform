import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import {
  WEBHOOK_ERRORS,
  bodyFingerprint,
  hmacSha256,
  isVerifiedWebhook,
  readVerifiedWebhook,
  signaturesEqual,
  verifyDelivery,
  webhookPath,
  webhookSource,
} from './index.js';
import { TEST_SIGNATURE_HEADER, createTestWebhookVerifier, signTestWebhook } from './testing.js';

const CONTEXT = {
  correlationId: '00000000-0000-4000-8000-000000000001',
  cancellation: NEVER_CANCELLED,
};

const codeOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    return isAppError(error) ? error.code : 'other';
  }
  return 'accepted';
};

describe('the entry point and the errors', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual(
      [
        'MAX_WEBHOOK_PROVIDER_LENGTH',
        'WEBHOOK_DELIVERY_IN_PROGRESS',
        'WEBHOOK_ERRORS',
        'WEBHOOK_EVENT_ID_PATTERN',
        'WEBHOOK_EVENT_TYPE_PATTERN',
        'WEBHOOK_NAMESPACES',
        'WEBHOOK_PAYLOAD_INVALID',
        'WEBHOOK_PROVIDER_PATTERN',
        'WEBHOOK_SIGNATURE_INVALID',
        'bodyFingerprint',
        'hmacSha256',
        'isWebhookNamespace',
        'isVerifiedWebhook',
        'isWebhookProvider',
        'isWebhookVerifier',
        'readVerifiedWebhook',
        'signaturesEqual',
        'verifyDelivery',
        'webhookPath',
        'webhookSource',
      ].sort(),
    );
    expect(entry.WEBHOOK_NAMESPACES).toEqual(['payments', 'identity', 'messaging', 'integrations']);
  });

  test('three definitions owned by FIX-API-005; only the in-progress answer is retryable', () => {
    expect(WEBHOOK_ERRORS.map((d) => [d.code, d.category, d.status, d.retryable, d.owner])).toEqual(
      [
        ['WEBHOOK_SIGNATURE_INVALID', 'AUTH', 401, false, 'FIX-API-005'],
        ['WEBHOOK_PAYLOAD_INVALID', 'VALIDATION', 400, false, 'FIX-API-005'],
        ['WEBHOOK_DELIVERY_IN_PROGRESS', 'CONFLICT', 409, true, 'FIX-API-005'],
      ],
    );
  });
});

describe('paths and sources (D2)', () => {
  test('a namespace and a provider label make the path and the marker source', () => {
    expect(webhookPath('payments', 'acme-pay')).toBe('/webhooks/payments/acme-pay');
    expect(webhookSource('messaging', 'sms1')).toBe('messaging.sms1');
  });

  test('an unknown namespace or a label outside the path grammar is refused', () => {
    expect(() => webhookPath('billing' as never, 'acme')).toThrow(TypeError);
    for (const bad of ['', 'Acme', 'acme_pay', '-acme', 'a/b', 'x'.repeat(65)])
      expect(() => webhookSource('payments', bad), bad).toThrow(TypeError);
  });
});

describe('the comparison helpers (D5)', () => {
  test('signaturesEqual matches only identical non-empty values, of any length', () => {
    expect(signaturesEqual('abc', 'abc')).toBe(true);
    expect(signaturesEqual(Buffer.from('abc'), 'abc')).toBe(true);
    expect(signaturesEqual('abc', 'abd')).toBe(false);
    expect(signaturesEqual('abc', 'abcd')).toBe(false);
    expect(signaturesEqual('abc', '')).toBe(false);
    expect(signaturesEqual('', '')).toBe(false);
  });

  test('hmacSha256 is the standard HMAC and refuses an empty secret; the fingerprint is SHA-256 hex', () => {
    // RFC 4231 test case 2
    expect(hmacSha256('Jefe', 'what do ya want for nothing?').toString('hex')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
    expect(() => hmacSha256('', 'x')).toThrow(TypeError);
    expect(bodyFingerprint(Buffer.from('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('readVerifiedWebhook', () => {
  test('accepts an id, a type and a payload, and freezes them', () => {
    const event = readVerifiedWebhook({
      eventId: 'evt_1',
      eventType: 'payment.captured',
      payload: { a: 1 },
    });
    expect(event).toEqual({ eventId: 'evt_1', eventType: 'payment.captured', payload: { a: 1 } });
    expect(Object.isFrozen(event)).toBe(true);
  });

  test('anything the framework cannot key on is WEBHOOK_PAYLOAD_INVALID', async () => {
    const bad = [
      null,
      {},
      { eventId: '', eventType: 't', payload: null },
      { eventId: 'has space', eventType: 't', payload: null },
      { eventId: 'x'.repeat(256), eventType: 't', payload: null },
      { eventId: 'é', eventType: 't', payload: null },
      { eventId: 'e', eventType: '', payload: null },
      { eventId: 'e', eventType: 't' },
      { eventId: 'e', eventType: 't', payload: { at: new Date() } },
      { eventId: 'e', eventType: 't', payload: { n: 10n } },
      { eventId: 'e', eventType: 't', payload: [Number.NaN] },
      { eventId: 'e', eventType: 't', payload: new Map() },
    ];
    for (const [index, value] of bad.entries())
      expect(
        await codeOf(Promise.resolve().then(() => readVerifiedWebhook(value))),
        `case ${String(index)}`,
      ).toBe('WEBHOOK_PAYLOAD_INVALID');
  });
});

describe('the test verifier', () => {
  const verifier = createTestWebhookVerifier({ secret: 'shh' });
  const body = JSON.stringify({ id: 'evt_9', type: 'thing.happened', data: { n: 1 } });
  const delivery = (raw: string, signature: string | undefined) => ({
    rawBody: Buffer.from(raw),
    header: (name: string) => (name === TEST_SIGNATURE_HEADER ? signature : undefined),
  });

  test('a correctly signed body verifies and normalises', async () => {
    expect(await verifier.verify(delivery(body, signTestWebhook('shh', body)), CONTEXT)).toEqual({
      eventId: 'evt_9',
      eventType: 'thing.happened',
      payload: { n: 1 },
    });
  });

  test('a missing, malformed, wrong or other-secret signature, and a tampered body, are refused', async () => {
    const good = signTestWebhook('shh', body);
    for (const [raw, signature] of [
      [body, undefined],
      [body, 'zz'],
      [body, signTestWebhook('other', body)],
      [`${body} `, good],
    ] as const)
      expect(await codeOf(verifier.verify(delivery(raw, signature), CONTEXT))).toBe(
        'WEBHOOK_SIGNATURE_INVALID',
      );
    expect(
      await codeOf(
        verifier.verify(delivery('not json', signTestWebhook('shh', 'not json')), CONTEXT),
      ),
    ).toBe('WEBHOOK_PAYLOAD_INVALID');
    expect(() => createTestWebhookVerifier({ secret: '' })).toThrow(TypeError);
  });
});

describe('verifyDelivery registers what the verifier produced (FIX-COM-006 review C2)', () => {
  test('a verified event is registered; a copy, a hand-built event and readVerifiedWebhook alone are not', async () => {
    const secret = 'verify-delivery-secret';
    const body = JSON.stringify({
      id: 'evt_1',
      type: 'payment.fact',
      data: { a: 1, nested: { leaf: [{ b: 2 }] } },
    });
    const signature = signTestWebhook(secret, body);
    const event = await verifyDelivery(
      createTestWebhookVerifier({ secret }),
      {
        rawBody: new TextEncoder().encode(body),
        header: (name: string) => (name === TEST_SIGNATURE_HEADER ? signature : undefined),
      },
      { correlationId: 'c', cancellation: { aborted: false } },
    );
    expect(isVerifiedWebhook(event)).toBe(true);
    // review m6: the payload is frozen to its leaves
    expect(Object.isFrozen(event.payload)).toBe(true);
    const nested = (event.payload as { nested: { leaf: { b: number }[] } }).nested;
    expect(Object.isFrozen(nested.leaf[0])).toBe(true);
    expect(isVerifiedWebhook({ ...event })).toBe(false);
    expect(
      isVerifiedWebhook(readVerifiedWebhook({ eventId: 'e', eventType: 't', payload: null })),
    ).toBe(false);
    await expect(
      verifyDelivery(
        {} as never,
        { rawBody: new Uint8Array(), header: () => undefined },
        {
          correlationId: 'c',
          cancellation: { aborted: false },
        },
      ),
    ).rejects.toThrow(TypeError);
  });
});

describe('verifyDelivery deep-freezes into already-frozen objects (FIX-COM-006 third review minor 3)', () => {
  test('a frozen payload with a mutable child is frozen to its leaves', async () => {
    const child = { leaf: { b: 2 } };
    const verifier = {
      verify: () =>
        Promise.resolve({ eventId: 'evt_f', eventType: 't', payload: Object.freeze({ child }) }),
    };
    const event = await verifyDelivery(
      verifier,
      { rawBody: new Uint8Array(), header: () => undefined },
      { correlationId: 'c', cancellation: { aborted: false } },
    );
    expect(Object.isFrozen(event.payload)).toBe(true);
    expect(Object.isFrozen(child.leaf)).toBe(true);
  });
});
