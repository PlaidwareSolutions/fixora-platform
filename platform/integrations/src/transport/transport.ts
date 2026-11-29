import type { ProviderCallContext } from '@fixora/platform-adapters';
import { isRecord } from '@fixora/shared-types';

import { type SecretKeyring, isSecretKeyring } from '../keyring.js';
import { type DeliveryOutcome, outcomeOfStatus } from '../outcomes.js';
import {
  OUTBOUND_DELIVERY_SETTINGS,
  type OutboundDeliverySettings,
  assertDeliverySettings,
} from '../settings.js';
import { isDeliveryId, signDelivery } from '../signing.js';
import { type DestinationRefusal, type DestinationResolver, checkDestination } from './guard.js';
import {
  type PinnedRequester,
  type RequesterAnswer,
  createHttpsRequester,
  isRequesterFailure,
} from './requester.js';
import { systemResolver } from './resolver.js';

/**
 * The signed outbound delivery transport (FIX-ECO-006 plan D-4 to D-9, D-15). One `send` is one
 * attempt: refuse what may not be sent before any lookup or byte (`REFUSED_BEFORE_SEND`, no attempt
 * counted), check and pin the destination, sign, POST once to the pinned address, classify the
 * answer. It retries nothing itself: FIX-ECO-004's `WebhookDeliveryRetry` repeats the attempt with
 * the same delivery id under `OUTBOUND_DELIVERY_SETTINGS` (the departure from ADR-0019's
 * never-repeat-blind rule, plan D-16: the receiver deduplicates by the id).
 */
export interface OutboundTransportOptions {
  readonly resolver: DestinationResolver;
  readonly requester: PinnedRequester;
  readonly settings?: OutboundDeliverySettings;
  readonly now?: () => Date;
}

export interface SendInput {
  /** The endpoint as staff registered it (FIX-ECO-001 `webhook_endpoints.url`). */
  readonly endpointUrl: string;
  /** The stable delivery id (FIX-ECO-001 `webhook_deliveries.id`), the same on every attempt. */
  readonly deliveryId: string;
  /** The versioned partner payload (FIX-ECO-004's contract), as the bytes to sign and send. */
  readonly body: Uint8Array;
  /** The endpoint's outbound signing secrets; `undefined` when a variable is not set. */
  readonly keyring: SecretKeyring | undefined;
  /** The caller's statement that the integration is active and the endpoint deliverable now. */
  readonly deliverable: boolean;
  readonly context: ProviderCallContext;
}

export interface OutboundTransport {
  send(input: SendInput): Promise<DeliveryOutcome>;
  /** The registration check (D-4): the same guard `send` runs. */
  checkEndpoint(
    url: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly refusal: DestinationRefusal }>;
}

const OPTION_KEYS = new Set(['resolver', 'requester', 'settings', 'now']);

const refusedBeforeSend = (
  reason: 'DESTINATION_REFUSED' | 'NOT_DELIVERABLE' | 'SECRET_UNAVAILABLE',
  refusal?: DestinationRefusal,
): DeliveryOutcome =>
  Object.freeze({
    kind: 'REFUSED_BEFORE_SEND',
    reason,
    ...(refusal === undefined ? {} : { refusal }),
  });

const TIMEOUT = Symbol('timeout');

/**
 * Builds the transport over an injected resolver and requester. Under a test runner both are
 * required (the AI worker's precedent, `anthropic.ts:163-166`). Any other option, such as a TLS,
 * proxy or agent setting, is refused: none exists.
 */
export function createOutboundTransport(options: OutboundTransportOptions): OutboundTransport {
  if (!isRecord(options)) throw new TypeError('createOutboundTransport: options are required');
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.has(key)) {
      throw new TypeError(
        `createOutboundTransport: unknown option "${key}"; the transport has no such setting`,
      );
    }
  }
  if (typeof options.resolver !== 'function' || typeof options.requester !== 'function') {
    throw new TypeError(
      'createOutboundTransport: options.resolver and options.requester are required (under a test runner the network is never an option)',
    );
  }
  const settings = options.settings ?? OUTBOUND_DELIVERY_SETTINGS;
  assertDeliverySettings(settings);
  const now = options.now ?? (() => new Date());
  const { resolver, requester } = options;

  async function send(input: SendInput): Promise<DeliveryOutcome> {
    if (!isRecord(input) || typeof input.deliverable !== 'boolean') {
      throw new TypeError(
        'send: input needs { endpointUrl, deliveryId, body, keyring, deliverable, context }',
      );
    }
    if (!isDeliveryId(input.deliveryId)) {
      throw new TypeError('send: a delivery id is 1 to 128 letters, digits, "_" or "-"');
    }
    if (!(input.body instanceof Uint8Array) || input.body.byteLength > settings.maxRequestBytes) {
      throw new TypeError(
        `send: the body must be bytes of at most ${String(settings.maxRequestBytes)}`,
      );
    }
    if (
      !isRecord(input.context) ||
      typeof (input.context.cancellation as { aborted?: unknown } | undefined)?.aborted !==
        'boolean'
    ) {
      throw new TypeError('send: context must be a ProviderCallContext');
    }
    // refused before any lookup or byte; not an attempt (amendment A-2)
    if (!input.deliverable) return refusedBeforeSend('NOT_DELIVERABLE');
    if (input.keyring === undefined) return refusedBeforeSend('SECRET_UNAVAILABLE');
    if (!isSecretKeyring(input.keyring)) throw new TypeError('send: keyring must be a keyring');
    if (input.context.cancellation.aborted) {
      // the caller's own cancellation before dispatch, not a provider failure
      throw new Error('outbound delivery cancelled before dispatch');
    }
    // the guard at send (D-4): resolved once, every answer checked, one address pinned (D-6)
    const guard = await checkDestination(input.endpointUrl, resolver);
    if (!guard.ok) {
      // review R-1: a lookup that failed or answered nothing may be transient (EAI_AGAIN); nothing was
      // sent, the attempt counts, and it is retried. Every other refusal is final.
      if (guard.refusal === 'RESOLUTION') {
        return Object.freeze({ kind: 'NOT_DELIVERED', reason: 'CONNECT_FAILED' });
      }
      return refusedBeforeSend('DESTINATION_REFUSED', guard.refusal);
    }
    const headers = {
      'content-type': 'application/json',
      'user-agent': 'fixora-webhooks/1',
      ...signDelivery({
        deliveryId: input.deliveryId,
        body: input.body,
        keyring: input.keyring,
        now: now(),
      }),
    };
    const signal =
      input.context.cancellation instanceof AbortSignal ? input.context.cancellation : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => {
        resolve(TIMEOUT);
      }, settings.timeoutMs);
    });
    let answer: RequesterAnswer | typeof TIMEOUT;
    try {
      answer = await Promise.race([
        requester({
          target: guard.destination,
          headers,
          body: input.body,
          timeoutMs: settings.timeoutMs,
          maxResponseBytes: settings.maxResponseBytes,
          ...(signal === undefined ? {} : { signal }),
        }),
        deadline,
      ]);
    } catch (error) {
      if (isRequesterFailure(error)) {
        if (error.phase === 'connect') {
          return Object.freeze({ kind: 'NOT_DELIVERED', reason: 'CONNECT_FAILED' });
        }
        return Object.freeze({
          kind: 'AMBIGUOUS',
          reason: error.phase === 'timeout' ? 'TIMEOUT' : 'LOST_ANSWER',
        });
      }
      // a failure that cannot prove nothing was sent is ambiguous, never delivered
      return Object.freeze({ kind: 'AMBIGUOUS', reason: 'LOST_ANSWER' });
    } finally {
      clearTimeout(timer);
    }
    if (answer === TIMEOUT) return Object.freeze({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' });
    if (
      !isRecord(answer) ||
      typeof answer.status !== 'number' ||
      !Number.isInteger(answer.status) ||
      typeof answer.bodyExceeded !== 'boolean'
    ) {
      return Object.freeze({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' });
    }
    return outcomeOfStatus(answer.status, answer.bodyExceeded);
  }

  return Object.freeze({
    send,
    async checkEndpoint(url: string) {
      const result = await checkDestination(url, resolver);
      return result.ok
        ? Object.freeze({ ok: true as const })
        : Object.freeze({ ok: false as const, refusal: result.refusal });
    },
  });
}

/**
 * The transport a deployable composes (D-15): the system resolver and the `node:https` requester.
 * Refused under a test runner, where only injected seams may be used.
 */
export function createSystemTransport(
  options: { readonly settings?: OutboundDeliverySettings; readonly now?: () => Date } = {},
): OutboundTransport {
  if (process.env.VITEST !== undefined) {
    throw new TypeError(
      'createSystemTransport: refused under a test runner; compose createOutboundTransport with injected seams',
    );
  }
  return createOutboundTransport({
    ...options,
    resolver: systemResolver,
    requester: createHttpsRequester(),
  });
}
