import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  type ProviderCallContext,
  providerFailure,
} from '@fixora/platform-adapters';
import type { AppEnvironment } from '@fixora/platform-config';
import type { JsonValue } from '@fixora/shared-types';

import { SCRIPTED_PARTNER_ADAPTER_KEY, assertPartnerComposition } from './composition.js';
import { type SecretKeyring, assertDistinctKeyrings, isSecretKeyring } from './keyring.js';
import type { DeliveryOutcome } from './outcomes.js';
import type {
  CatalogPage,
  CatalogPageRequest,
  ConnectionTestAnswer,
  PartnerDeliveryRequest,
  PartnerPort,
} from './ports.js';
import { createSignedWebhookVerifier, signDelivery } from './signing.js';
import type { OutboundTransport } from './transport/transport.js';

/**
 * The scripted fake partner (FIX-ECO-006 plan D-3; OD-W10-03 A): the one `PartnerPort` that exists.
 * Every test runs against it, and Development and Staging may compose it; Production refuses it at
 * composition (`assertPartnerComposition`). It holds no network, environment, randomness or
 * persistence; its clock and its waits are injected.
 *
 * Each method consumes its own script, first to last. The answers are the six the requirement names:
 * `success`, `refusal`, `timeout`, `lostAnswer`, `slow` (an answer after a wait, cut short by
 * cancellation) and, for inbound, `callback`, which signs the same event the same way every time it
 * is asked, so a test can post a duplicate callback. An exhausted script throws a `TypeError`.
 *
 * With a `transport`, `deliver` sends through it instead of its script (the Staging mode: the
 * scripted partner's endpoint is the Fixora-controlled test receiver, plan D-17).
 */
export type ScriptedAnswer<T> =
  | { readonly kind: 'success'; readonly value: T }
  | { readonly kind: 'refusal' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'lost-answer' }
  | { readonly kind: 'slow'; readonly waitMs: number; readonly then: ScriptedAnswer<T> };

export const answer = Object.freeze({
  success: <T>(value: T): ScriptedAnswer<T> => Object.freeze({ kind: 'success', value }),
  refusal: <T>(): ScriptedAnswer<T> => Object.freeze({ kind: 'refusal' }),
  timeout: <T>(): ScriptedAnswer<T> => Object.freeze({ kind: 'timeout' }),
  lostAnswer: <T>(): ScriptedAnswer<T> => Object.freeze({ kind: 'lost-answer' }),
  slow: <T>(waitMs: number, then: ScriptedAnswer<T>): ScriptedAnswer<T> => {
    if (!Number.isSafeInteger(waitMs) || waitMs < 0)
      throw new TypeError('slow: waitMs must be a whole number of milliseconds');
    return Object.freeze({ kind: 'slow', waitMs, then });
  },
});

export interface ScriptedPartnerOptions {
  /** The partner label of `/webhooks/integrations/<partner>` (FIX-ECO-001 `partners.partner_key`). */
  readonly partner: string;
  /** The secrets the partner signs its callbacks with, which Fixora's inbound verifier holds. */
  readonly inboundKeyring: SecretKeyring;
  readonly now: () => Date;
  /** Waits for `slow`; defaults to `setTimeout`. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The Staging mode: deliveries go through the real transport (to the test receiver). */
  readonly transport?: OutboundTransport;
  /**
   * Required with `transport` (review R-3): the secrets Fixora signs the scripted partner's outbound
   * deliveries with. They must differ from `inboundKeyring` (separate secrets each way).
   */
  readonly outboundKeyring?: SecretKeyring;
  /** The environment it is composed in; Production is refused (plan D-14, review R-2). */
  readonly environment: AppEnvironment;
}

export interface InboundCallback {
  readonly eventId: string;
  readonly type: string;
  readonly data: JsonValue;
}

export interface SignedCallback {
  readonly rawBody: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ScriptedPartner extends PartnerPort {
  readonly partner: string;
  script(method: 'deliver', ...answers: ScriptedAnswer<number>[]): void;
  script(method: 'testConnection', ...answers: ScriptedAnswer<ConnectionTestAnswer>[]): void;
  script(method: 'fetchCatalogPage', ...answers: ScriptedAnswer<CatalogPage>[]): void;
  /** Calls made to each method so far. */
  readonly calls: Readonly<{ deliver: number; testConnection: number; fetchCatalogPage: number }>;
  /** A signed inbound callback; the same event and clock give the same bytes and headers. */
  callback(event: InboundCallback): SignedCallback;
}

const LABELS = { provider: 'integrations' } as const;

export function createScriptedPartner(options: ScriptedPartnerOptions): ScriptedPartner {
  const raw: unknown = options;
  if (
    typeof raw !== 'object' ||
    raw === null ||
    typeof options.partner !== 'string' ||
    !isSecretKeyring(options.inboundKeyring) ||
    typeof options.now !== 'function'
  ) {
    throw new TypeError(
      'createScriptedPartner: options need { partner, inboundKeyring, now, environment }',
    );
  }
  // review R-2: refused at composition in Production, whatever composes it
  assertPartnerComposition(options.environment, [SCRIPTED_PARTNER_ADAPTER_KEY, options.partner]);
  const { partner, inboundKeyring, now, transport, outboundKeyring } = options;
  if (transport !== undefined) {
    // review R-3: the transport mode signs with its own secrets, never the inbound ones
    if (outboundKeyring === undefined || !isSecretKeyring(outboundKeyring)) {
      throw new TypeError('createScriptedPartner: a transport needs an outboundKeyring');
    }
    assertDistinctKeyrings(inboundKeyring, outboundKeyring);
  }
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const queues = {
    deliver: [] as ScriptedAnswer<number>[],
    testConnection: [] as ScriptedAnswer<ConnectionTestAnswer>[],
    fetchCatalogPage: [] as ScriptedAnswer<CatalogPage>[],
  };
  const calls = { deliver: 0, testConnection: 0, fetchCatalogPage: 0 };

  function next<K extends keyof typeof queues>(method: K): (typeof queues)[K][number] {
    const item = queues[method].shift();
    if (item === undefined)
      throw new TypeError(`scripted partner: no scripted answer left for ${method}`);
    return item;
  }

  async function settle<T>(
    item: ScriptedAnswer<T>,
    context: ProviderCallContext,
    operation: string,
  ): Promise<T> {
    if (item.kind === 'slow') {
      await sleep(item.waitMs);
      if (context.cancellation.aborted) {
        throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, { ...LABELS, operation });
      }
      return settle(item.then, context, operation);
    }
    if (item.kind === 'success') return item.value;
    if (item.kind === 'refusal') throw providerFailure(PROVIDER_REJECTED, { ...LABELS, operation });
    throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, { ...LABELS, operation });
  }

  async function deliverScripted(
    item: ScriptedAnswer<number>,
    context: ProviderCallContext,
  ): Promise<DeliveryOutcome> {
    switch (item.kind) {
      case 'success':
        return Object.freeze({ kind: 'ACKNOWLEDGED', status: item.value });
      case 'refusal':
        return Object.freeze({ kind: 'REJECTED', reason: 'STATUS', status: 400 });
      case 'timeout':
        return Object.freeze({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' });
      case 'lost-answer':
        return Object.freeze({ kind: 'AMBIGUOUS', reason: 'LOST_ANSWER' });
      case 'slow':
        await sleep(item.waitMs);
        if (context.cancellation.aborted)
          return Object.freeze({ kind: 'AMBIGUOUS', reason: 'LOST_ANSWER' });
        return deliverScripted(item.then, context);
    }
  }

  const port: ScriptedPartner = {
    adapterKey: SCRIPTED_PARTNER_ADAPTER_KEY,
    partner,
    inboundVerifier: createSignedWebhookVerifier({ keyring: inboundKeyring, now }),
    calls,
    script(method: keyof typeof queues, ...answers: ScriptedAnswer<never>[]) {
      if (!(method in queues)) throw new TypeError('scripted partner: unknown method');
      (queues[method] as ScriptedAnswer<unknown>[]).push(...answers);
    },
    testConnection(context) {
      calls.testConnection += 1;
      return settle(next('testConnection'), context, 'testConnection');
    },
    deliver(request: PartnerDeliveryRequest, context) {
      calls.deliver += 1;
      if (transport !== undefined) {
        const keyring = request.keyring ?? outboundKeyring;
        // a caller's keyring is held to the same rule as the composed one
        if (keyring !== undefined) assertDistinctKeyrings(inboundKeyring, keyring);
        return transport.send({ ...request, keyring, context });
      }
      return deliverScripted(next('deliver'), context);
    },
    fetchCatalogPage(_request: CatalogPageRequest, context) {
      calls.fetchCatalogPage += 1;
      return settle(next('fetchCatalogPage'), context, 'fetchCatalogPage');
    },
    callback(event: InboundCallback): SignedCallback {
      const rawBody = new TextEncoder().encode(
        JSON.stringify({ type: event.type, data: event.data }),
      );
      const headers = signDelivery({
        deliveryId: event.eventId,
        body: rawBody,
        keyring: inboundKeyring,
        now: now(),
      });
      return Object.freeze({ rawBody, headers });
    },
  };
  return Object.freeze(port);
}
