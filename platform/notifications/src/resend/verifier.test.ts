import { createHmac } from 'node:crypto';

import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { createResendWebhookVerifier } from './verifier.js';

const CONTEXT = Object.freeze({ correlationId: 'c-1', cancellation: NEVER_CANCELLED });

/**
 * FIX-ENG-006 plan D-8: the Svix scheme Resend signs with (evidence table criterion 3). The bodies
 * are the documented event shapes (`type`, `created_at`, `data.email_id`), built here and signed with
 * a test secret: fixtures, not captures.
 */
const KEY = Buffer.from('fixora-test-webhook-key-0123456789');
const SECRET = `whsec_${KEY.toString('base64')}`;
const NOW = new Date('2026-11-28T12:00:00.000Z');
const NOW_S = String(NOW.getTime() / 1000);

export function sign(id: string, timestamp: string, body: string, key = KEY): string {
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

const body = (type: string, data: Record<string, unknown> = { email_id: 'em_49a3' }) =>
  JSON.stringify({
    type,
    created_at: '2026-11-28T11:59:58.000Z',
    data: { ...data, to: ['NEEDLE-person@example.com'], subject: 'NEEDLE-subject' },
  });

const verifier = (tolerance = 300) =>
  createResendWebhookVerifier({
    secret: new SecretValue(SECRET),
    toleranceSeconds: tolerance,
    clock: () => NOW,
  });

function delivery(raw: string, headers: Record<string, string>) {
  return { rawBody: Buffer.from(raw), header: (name: string) => headers[name] };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return isAppError(error) ? error.code : String(error);
  }
  return 'ACCEPTED';
}

describe('FIX-ENG-006: the Resend webhook verifier', () => {
  test('a signed delivery yields svix-id and the normalised payload, nothing of the recipient', async () => {
    const raw = body('email.delivered');
    const event = await verifier().verify(
      delivery(raw, {
        'svix-id': 'msg_2Lk',
        'svix-timestamp': NOW_S,
        'svix-signature': `v1,bm90LXRoaXM= ${sign('msg_2Lk', NOW_S, raw)}`,
      }),
      CONTEXT,
    );
    expect(event).toEqual({
      eventId: 'msg_2Lk',
      eventType: 'email.delivered',
      payload: {
        provider_message_id: 'em_49a3',
        kind: 'DELIVERED',
        occurred_at: '2026-11-28T11:59:58.000Z',
      },
    });
    expect(JSON.stringify(event)).not.toContain('NEEDLE');
  });

  test.each([
    ['email.bounced', 'BOUNCED'],
    ['email.complained', 'COMPLAINED'],
    ['email.failed', 'FAILED'],
    // review m-3: every other email event type changes nothing (vendor facts to confirm, plan section 9)
    ['email.sent', 'OTHER'],
    ['email.scheduled', 'OTHER'],
    ['email.delivery_delayed', 'OTHER'],
    ['email.opened', 'OTHER'],
    ['email.clicked', 'OTHER'],
    ['email.received', 'OTHER'],
    ['email.suppressed', 'OTHER'],
  ])('%s is %s', async (type, kind) => {
    const raw = body(type);
    const event = await verifier().verify(
      delivery(raw, {
        'svix-id': 'msg_1',
        'svix-timestamp': NOW_S,
        'svix-signature': sign('msg_1', NOW_S, raw),
      }),
      CONTEXT,
    );
    expect((event.payload as { kind: string }).kind).toBe(kind);
  });

  test('unsigned, wrongly signed, altered, replayed late or early: one refusal', async () => {
    const raw = body('email.delivered');
    const good = sign('msg_1', NOW_S, raw);
    const cases: Record<string, string>[] = [
      {},
      { 'svix-id': 'msg_1', 'svix-timestamp': NOW_S },
      { 'svix-id': 'msg_1', 'svix-timestamp': NOW_S, 'svix-signature': '' },
      { 'svix-id': 'msg_1', 'svix-timestamp': NOW_S, 'svix-signature': good.replace('v1', 'v2') },
      {
        'svix-id': 'msg_1',
        'svix-timestamp': NOW_S,
        'svix-signature': sign('msg_1', NOW_S, raw, Buffer.from('other')),
      },
      // the id or the timestamp is part of what is signed
      { 'svix-id': 'msg_2', 'svix-timestamp': NOW_S, 'svix-signature': good },
      { 'svix-id': 'msg_1', 'svix-timestamp': String(Number(NOW_S) + 1), 'svix-signature': good },
      // outside the tolerance, though correctly signed
      {
        'svix-id': 'msg_1',
        'svix-timestamp': String(Number(NOW_S) - 301),
        'svix-signature': sign('msg_1', String(Number(NOW_S) - 301), raw),
      },
      {
        'svix-id': 'msg_1',
        'svix-timestamp': String(Number(NOW_S) + 301),
        'svix-signature': sign('msg_1', String(Number(NOW_S) + 301), raw),
      },
      { 'svix-id': 'msg 1', 'svix-timestamp': NOW_S, 'svix-signature': sign('msg 1', NOW_S, raw) },
      { 'svix-id': 'msg_1', 'svix-timestamp': '1.5e9', 'svix-signature': good },
    ];
    for (const headers of cases) {
      expect(await codeOf(verifier().verify(delivery(raw, headers), CONTEXT))).toBe(
        'WEBHOOK_SIGNATURE_INVALID',
      );
    }
    // the body is signed: one changed byte is refused
    expect(
      await codeOf(
        verifier().verify(
          delivery(raw.replace('em_49a3', 'em_49a4'), {
            'svix-id': 'msg_1',
            'svix-timestamp': NOW_S,
            'svix-signature': good,
          }),
          CONTEXT,
        ),
      ),
    ).toBe('WEBHOOK_SIGNATURE_INVALID');
    // at the tolerance edge it is accepted
    const edge = String(Number(NOW_S) - 300);
    expect(
      await codeOf(
        verifier().verify(
          delivery(raw, {
            'svix-id': 'msg_1',
            'svix-timestamp': edge,
            'svix-signature': sign('msg_1', edge, raw),
          }),
          CONTEXT,
        ),
      ),
    ).toBe('ACCEPTED');
  });

  test('a signed body that is no email event is a payload refusal', async () => {
    for (const raw of ['not json', JSON.stringify({ type: 'email.delivered', data: {} }), '[]']) {
      expect(
        await codeOf(
          verifier().verify(
            delivery(raw, {
              'svix-id': 'msg_1',
              'svix-timestamp': NOW_S,
              'svix-signature': sign('msg_1', NOW_S, raw),
            }),
            CONTEXT,
          ),
        ),
      ).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
    const raw = JSON.stringify({ type: 'domain.updated', created_at: 'x', data: {} });
    const event = await verifier().verify(
      delivery(raw, {
        'svix-id': 'msg_1',
        'svix-timestamp': NOW_S,
        'svix-signature': sign('msg_1', NOW_S, raw),
      }),
      CONTEXT,
    );
    expect(event.payload).toEqual({ provider_message_id: null, kind: 'OTHER', occurred_at: null });
  });

  test('one good signature among several is accepted wherever it is listed (review NIT)', async () => {
    const raw = body('email.delivered');
    const good = sign('msg_1', NOW_S, raw);
    const bad = sign('msg_1', NOW_S, raw, Buffer.from('other'));
    for (const list of [`${bad} v1,bm90 ${good}`, `${good} ${bad} v1,bm90`]) {
      expect(
        await codeOf(
          verifier().verify(
            delivery(raw, { 'svix-id': 'msg_1', 'svix-timestamp': NOW_S, 'svix-signature': list }),
            CONTEXT,
          ),
        ),
      ).toBe('ACCEPTED');
    }
  });

  test('a secret without the whsec_ prefix is refused at creation (review NIT)', () => {
    expect(() =>
      createResendWebhookVerifier({
        secret: new SecretValue(KEY.toString('base64')),
        toleranceSeconds: 300,
      }),
    ).toThrow('must start with whsec_');
  });

  test('a secret that decodes to nothing or a missing tolerance is refused at creation', () => {
    expect(() =>
      createResendWebhookVerifier({ secret: new SecretValue('whsec_'), toleranceSeconds: 300 }),
    ).toThrow(TypeError);
    expect(() =>
      createResendWebhookVerifier({ secret: new SecretValue(SECRET), toleranceSeconds: 0 }),
    ).toThrow(TypeError);
  });
});
