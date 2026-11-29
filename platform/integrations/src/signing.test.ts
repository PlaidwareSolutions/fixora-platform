import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import { createKeyring } from './keyring.js';
import {
  INBOUND_TIMESTAMP_TOLERANCE_SECONDS,
  INTEGRATION_SECRET_ROTATION_OVERLAP_MS,
} from './settings.js';
import {
  DELIVERY_ID_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  createSignedWebhookVerifier,
  signDelivery,
  verifySignature,
} from './signing.js';

/** FIX-ECO-006 plan D-9, D-11: the `fixora-v1` scheme both ways, and the rotation overlap. */
const OLD = new SecretValue('eco006-old-secret-0123456789abcdef0123');
const NEW = new SecretValue('eco006-new-secret-fedcba9876543210fedc');
const T0 = new Date('2026-11-01T00:00:00Z');
const ROTATED = new Date('2026-11-20T00:00:00Z');
const NOW = new Date('2026-11-21T00:00:00Z');
const only = (secret: SecretValue, from = T0) => createKeyring([{ secret, activeFrom: from }]);
const rotating = createKeyring([
  { secret: OLD, activeFrom: T0 },
  { secret: NEW, activeFrom: ROTATED },
]);
const body = new TextEncoder().encode('{"type":"integration.test","data":{"n":1}}');
const ID = 'delivery-1';

const headerOf = (headers: Readonly<Record<string, string>>) => (name: string) => headers[name];

describe('the outbound signature', () => {
  test('verifies with the same secret, and changing the timestamp, the delivery id or the body fails', () => {
    const keyring = only(NEW);
    const headers = signDelivery({ deliveryId: ID, body, keyring, now: NOW });
    expect(verifySignature({ header: headerOf(headers), body, keyring, now: NOW })).toBe(ID);
    const changed = (patch: Record<string, string>) => ({ ...headers, ...patch });
    expect(
      verifySignature({
        header: headerOf(
          changed({ [TIMESTAMP_HEADER]: String(Number(headers[TIMESTAMP_HEADER]) + 1) }),
        ),
        body,
        keyring,
        now: NOW,
      }),
    ).toBeUndefined();
    expect(
      verifySignature({
        header: headerOf(changed({ [DELIVERY_ID_HEADER]: 'delivery-2' })),
        body,
        keyring,
        now: NOW,
      }),
    ).toBeUndefined();
    expect(
      verifySignature({
        header: headerOf(headers),
        body: new TextEncoder().encode('{"type":"integration.test","data":{"n":2}}'),
        keyring,
        now: NOW,
      }),
    ).toBeUndefined();
  });

  test('a stale or future timestamp outside the tolerance fails; inside it passes', () => {
    const keyring = only(NEW);
    const headers = signDelivery({ deliveryId: ID, body, keyring, now: NOW });
    const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
    expect(
      verifySignature({
        header: headerOf(headers),
        body,
        keyring,
        now: at(INBOUND_TIMESTAMP_TOLERANCE_SECONDS),
      }),
    ).toBe(ID);
    expect(
      verifySignature({
        header: headerOf(headers),
        body,
        keyring,
        now: at(INBOUND_TIMESTAMP_TOLERANCE_SECONDS + 1),
      }),
    ).toBeUndefined();
    expect(
      verifySignature({
        header: headerOf(headers),
        body,
        keyring,
        now: at(-INBOUND_TIMESTAMP_TOLERANCE_SECONDS - 1),
      }),
    ).toBeUndefined();
  });

  test('no signature, a malformed one, another secret, or more than two signatures fails', () => {
    const keyring = only(NEW);
    const headers = signDelivery({ deliveryId: ID, body, keyring, now: NOW });
    const without = Object.fromEntries(
      Object.entries(headers).filter(([name]) => name !== SIGNATURE_HEADER),
    );
    expect(verifySignature({ header: headerOf(without), body, keyring, now: NOW })).toBeUndefined();
    for (const bad of [
      '',
      'v1=',
      `v0=${'a'.repeat(64)}`,
      `v1=${'A'.repeat(64)}`,
      'v1=abc',
      `${headers[SIGNATURE_HEADER] ?? ''} ${headers[SIGNATURE_HEADER] ?? ''} ${headers[SIGNATURE_HEADER] ?? ''}`,
    ]) {
      expect(
        verifySignature({
          header: headerOf({ ...headers, [SIGNATURE_HEADER]: bad }),
          body,
          keyring,
          now: NOW,
        }),
        bad,
      ).toBeUndefined();
    }
    expect(
      verifySignature({ header: headerOf(headers), body, keyring: only(OLD), now: NOW }),
    ).toBeUndefined();
  });

  test('a delivery id with the separator cannot be signed', () => {
    expect(() => signDelivery({ deliveryId: 'a.b', body, keyring: only(NEW), now: NOW })).toThrow(
      TypeError,
    );
  });

  test('signatures are compared with signaturesEqual, never ===', () => {
    const source = readFileSync(new URL('./signing.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/signaturesEqual\(expected, /);
    expect(source).not.toMatch(/expected\s*===|===\s*expected|signature\s*===/);
  });
});

describe('rotation (two secrets valid at once, on both sides)', () => {
  test('during the overlap Fixora sends one signature per secret, so a receiver holding either verifies', () => {
    const headers = signDelivery({ deliveryId: ID, body, keyring: rotating, now: NOW });
    expect(headers[SIGNATURE_HEADER]?.split(' ')).toHaveLength(2);
    expect(verifySignature({ header: headerOf(headers), body, keyring: only(OLD), now: NOW })).toBe(
      ID,
    );
    expect(
      verifySignature({ header: headerOf(headers), body, keyring: only(NEW, ROTATED), now: NOW }),
    ).toBe(ID);
  });

  test('during the overlap Fixora accepts a partner signing with either secret', () => {
    for (const secret of [OLD, NEW]) {
      const headers = signDelivery({ deliveryId: ID, body, keyring: only(secret), now: NOW });
      expect(
        verifySignature({ header: headerOf(headers), body, keyring: rotating, now: NOW }),
      ).toBe(ID);
    }
  });

  test('after the overlap only the newer secret signs and verifies', () => {
    const after = new Date(ROTATED.getTime() + INTEGRATION_SECRET_ROTATION_OVERLAP_MS);
    const headers = signDelivery({ deliveryId: ID, body, keyring: rotating, now: after });
    expect(headers[SIGNATURE_HEADER]?.split(' ')).toHaveLength(1);
    expect(
      verifySignature({ header: headerOf(headers), body, keyring: only(OLD), now: after }),
    ).toBeUndefined();
    const oldSigned = signDelivery({ deliveryId: ID, body, keyring: only(OLD), now: after });
    expect(
      verifySignature({ header: headerOf(oldSigned), body, keyring: rotating, now: after }),
    ).toBeUndefined();
  });
});

describe('createSignedWebhookVerifier', () => {
  const now = () => NOW;
  const delivery = (headers: Readonly<Record<string, string>>, raw = body) => ({
    rawBody: raw,
    header: headerOf(headers),
  });
  const context = { correlationId: 'c', cancellation: NEVER_CANCELLED };

  test('answers the delivery id as event id and the body type and data', async () => {
    const verifier = createSignedWebhookVerifier({ keyring: only(NEW), now });
    const headers = signDelivery({ deliveryId: 'evt_1', body, keyring: only(NEW), now: NOW });
    expect(await verifier.verify(delivery(headers), context)).toEqual({
      eventId: 'evt_1',
      eventType: 'integration.test',
      payload: { n: 1 },
    });
  });

  test('an unsigned or wrongly signed delivery is WEBHOOK_SIGNATURE_INVALID; a signed non-event is WEBHOOK_PAYLOAD_INVALID', async () => {
    const verifier = createSignedWebhookVerifier({ keyring: only(NEW), now });
    const code = (p: Promise<unknown>) =>
      p.then(
        () => 'resolved',
        (e: unknown) => (e instanceof AppError ? e.code : 'other'),
      );
    expect(await code(verifier.verify(delivery({}), context))).toBe('WEBHOOK_SIGNATURE_INVALID');
    expect(
      await code(
        verifier.verify(
          delivery(signDelivery({ deliveryId: 'e', body, keyring: only(OLD), now: NOW })),
          context,
        ),
      ),
    ).toBe('WEBHOOK_SIGNATURE_INVALID');
    const notJson = new TextEncoder().encode('nope');
    expect(
      await code(
        verifier.verify(
          delivery(
            signDelivery({ deliveryId: 'e', body: notJson, keyring: only(NEW), now: NOW }),
            notJson,
          ),
          context,
        ),
      ),
    ).toBe('WEBHOOK_PAYLOAD_INVALID');
    const noType = new TextEncoder().encode('{"data":1}');
    expect(
      await code(
        verifier.verify(
          delivery(
            signDelivery({ deliveryId: 'e', body: noType, keyring: only(NEW), now: NOW }),
            noType,
          ),
          context,
        ),
      ),
    ).toBe('WEBHOOK_PAYLOAD_INVALID');
  });
});
