import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { hmacSha256, signaturesEqual } from './crypto.js';
import { WEBHOOK_PAYLOAD_INVALID, WEBHOOK_SIGNATURE_INVALID } from './errors.js';
import type { VerifiedWebhook, WebhookDelivery, WebhookVerifier } from './verifier.js';

/**
 * Test-only (lint forbids this entry outside test files). A verifier with a made-up scheme standing in
 * for a provider adapter: the hex HMAC-SHA256 of the raw body under `secret` in the
 * `x-test-signature` header, and a JSON body `{ id, type, data }`. It is not a provider's scheme and
 * must never be composed by a deployable.
 */
export const TEST_SIGNATURE_HEADER = 'x-test-signature';

export interface TestWebhookVerifierOptions {
  readonly secret: string;
}

/** Signs a body as the test verifier expects; returns the header value. */
export function signTestWebhook(secret: string, body: string | Uint8Array): string {
  return hmacSha256(secret, body).toString('hex');
}

export interface TestWebhookVerifier extends WebhookVerifier {
  /** How many deliveries reached `verify`. */
  readonly calls: () => number;
}

export function createTestWebhookVerifier(
  options: TestWebhookVerifierOptions,
): TestWebhookVerifier {
  if (!isRecord(options) || typeof options.secret !== 'string' || options.secret === '') {
    throw new TypeError('createTestWebhookVerifier: options.secret must be a non-empty string');
  }
  const { secret } = options;
  let calls = 0;
  return Object.freeze({
    calls: () => calls,
    verify(delivery: WebhookDelivery): Promise<VerifiedWebhook> {
      calls += 1;
      const presented = delivery.header(TEST_SIGNATURE_HEADER);
      if (presented === undefined || !/^[0-9a-f]{64}$/.test(presented)) {
        return Promise.reject(new AppError(WEBHOOK_SIGNATURE_INVALID));
      }
      const expected = signTestWebhook(secret, delivery.rawBody);
      if (!signaturesEqual(expected, presented)) {
        return Promise.reject(new AppError(WEBHOOK_SIGNATURE_INVALID));
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(delivery.rawBody).toString('utf8')) as unknown;
      } catch {
        return Promise.reject(new AppError(WEBHOOK_PAYLOAD_INVALID));
      }
      if (!isRecord(parsed)) return Promise.reject(new AppError(WEBHOOK_PAYLOAD_INVALID));
      return Promise.resolve({
        eventId: parsed.id as string,
        eventType: parsed.type as string,
        payload: (parsed.data ?? null) as VerifiedWebhook['payload'],
      });
    },
  });
}
