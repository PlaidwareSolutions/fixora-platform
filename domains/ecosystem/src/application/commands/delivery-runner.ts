import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import {
  type DeliveryOutcome,
  type PartnerPort,
  type SecretKeyring,
  createKeyring,
  resolveIntegrationSecret,
} from '@fixora/platform-integrations';
import { getContext } from '@fixora/platform-observability';

import type {
  CredentialReference,
  WebhookDelivery,
  WebhookEndpoint,
} from '../../domain/aggregates/model.js';
import { deliveryAnswerStep } from '../../domain/state-machines/answers.js';
import type { PreSendReason, TransitionRecord } from '../../domain/state-machines/common.js';
import {
  type DeliveryMove,
  abandonDelivery,
  acknowledgeDelivery,
  assertAttemptPermitted,
  dispatchDelivery,
  failDelivery,
  refuseDeliveryBeforeSend,
  resendDelivery,
  scheduleDeliveryRetry,
} from '../../domain/state-machines/delivery-operations.js';
import {
  type DeliveryFacts,
  deliveryRefusal,
} from '../../domain/state-machines/invariant-rules.js';
import { partnerWebhookBytes } from './partner-webhook.js';
import { type EcosystemRuntime, type SystemActor, handOver } from './runtime.js';

/**
 * One attempt of one delivery: `DeliverWebhook` (a `PENDING` delivery) and `WebhookDeliveryRetry`
 * (a `RETRYING` one whose retry is due), in the FIX-ECO-003 D-4 order (FIX-ECO-004 plan section 6,
 * D-9 to D-12):
 *
 * 1. **Before the call, in its own transaction**: the delivery must still be due; the facts are read
 *    and `assertAttemptPermitted` is the gate. A refusal ends the delivery there, before anything is
 *    sent (`refuseDeliveryBeforeSend` or `abandonDelivery`, `NOT_DELIVERABLE` with the refusing
 *    facts); so does a retired endpoint (`DESTINATION_REFUSED`, D-11) and an endpoint whose signing
 *    secret does not resolve (`SECRET_UNAVAILABLE`). An integration whose adapter is not composed in
 *    this deployable is left as it is and counted deferred (D-11): nothing is written.
 * 2. **The call**, outside any transaction, under the FIX-ECO-006 deadline, with the delivery's own
 *    id and the body rebuilt from its typed columns (D-7). A throw, a missed deadline or an answer
 *    of no known kind is `AMBIGUOUS` (D-12): never success.
 * 3. **After the call, in one transaction**: the delivery must still be at the version step 1 read
 *    (another runner moved it: nothing is recorded); a pre-send refusal of the transport ends it
 *    without `SENT`; any other outcome is recorded (`dispatchDelivery` or `resendDelivery`, never
 *    gated by deliverability), counted (`attempts_made`, D-9), and answered by `deliveryAnswerStep`
 *    (`ACKNOWLEDGED`, `RETRYING` with the next attempt at `backoffMs[attempts - 1]`, or
 *    `FAILED_FINAL`). The records go to the outbox writer, which publishes `WEBHOOK_DELIVERY_FAILED`
 *    and raises the attention item for every `FAILED_FINAL` (OD-W10-14 A).
 */

export interface DeliveryAttemptSettings {
  /** Attempts of one delivery, the first included (FIX-ECO-006 `maxAttempts`). */
  readonly maxAttempts: number;
  /** The wait before attempt n + 1 is `backoffMs[n - 1]`. */
  readonly backoffMs: readonly number[];
}

export type DeliveryAttemptResult =
  | 'ACKNOWLEDGED'
  | 'RETRYING'
  | 'FAILED_FINAL'
  | 'REFUSED_BEFORE_SEND'
  | 'DEFERRED'
  | 'NOT_DUE'
  | 'MOVED';

const NOT_ANSWERED = Symbol('not answered');
const AMBIGUOUS: DeliveryOutcome = Object.freeze({ kind: 'AMBIGUOUS', reason: 'LOST_ANSWER' });
const TIMED_OUT: DeliveryOutcome = Object.freeze({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' });
const KNOWN_KINDS = new Set([
  'ACKNOWLEDGED',
  'REFUSED_BEFORE_SEND',
  'NOT_DELIVERED',
  'REJECTED',
  'AMBIGUOUS',
]);

interface Prepared {
  readonly version: number;
  readonly adapter: PartnerPort;
  readonly endpointUrl: string;
  readonly keyring: SecretKeyring;
  readonly body: Uint8Array;
}

type Step1 =
  | { readonly kind: 'ATTEMPT'; readonly prepared: Prepared }
  | { readonly kind: 'DONE'; readonly result: DeliveryAttemptResult };

const isDue = (delivery: WebhookDelivery, now: Date): boolean =>
  delivery.state === 'PENDING' ||
  (delivery.state === 'RETRYING' &&
    delivery.nextAttemptAt !== null &&
    delivery.nextAttemptAt.getTime() <= now.getTime());

/** The endpoint's current signing secrets, newest two, or `undefined` when one does not resolve. */
export function signingKeyring(
  runtime: Pick<EcosystemRuntime, 'secrets'>,
  references: readonly CredentialReference[],
  endpoint: WebhookEndpoint,
): SecretKeyring | undefined {
  const current = references
    .filter(
      (reference) =>
        reference.purpose === 'OUTBOUND_SIGNING' &&
        reference.webhookEndpointId === endpoint.id &&
        reference.retiredAt === null,
    )
    .sort((a, b) => b.registeredAt.getTime() - a.registeredAt.getTime())
    .slice(0, 2);
  if (current.length === 0) return undefined;
  try {
    const entries = current.map((reference) => {
      const secret = resolveIntegrationSecret(runtime.secrets, reference.variableName);
      if (secret === undefined) throw new Error('unresolved');
      return { secret, activeFrom: reference.registeredAt };
    });
    return createKeyring(entries);
  } catch {
    // never the resolver's message: it names the variable
    return undefined;
  }
}

/** Ends a delivery before anything is sent, in the caller's transaction. */
async function endBeforeSend(
  runtime: EcosystemRuntime,
  tx: Transaction,
  delivery: WebhookDelivery,
  reason: PreSendReason,
  facts: DeliveryFacts | undefined,
  actor: SystemActor,
  operation: string,
): Promise<void> {
  const end = delivery.state === 'RETRYING' ? abandonDelivery : refuseDeliveryBeforeSend;
  const moved = end(delivery, reason, facts);
  await runtime.deliveries.saveDeliveryState(tx, moved.change);
  await handOver(runtime, tx, operation, [moved.transition], actor);
}

async function prepare(
  runtime: EcosystemRuntime,
  tx: Transaction,
  deliveryId: string,
  actor: SystemActor,
  operation: string,
): Promise<Step1> {
  const delivery = await runtime.deliveries.loadDelivery(tx, deliveryId);
  if (delivery === undefined || !isDue(delivery, runtime.clock())) {
    return { kind: 'DONE', result: 'NOT_DUE' };
  }
  const integration = await runtime.integrations.loadIntegration(tx, delivery.integrationId);
  if (integration === undefined) throw new TypeError('the delivery names no integration');
  const facts: DeliveryFacts = {
    integration,
    entitlement: await runtime.entitlements.loadEntitlement(tx, delivery.partnerEntitlementId),
  };
  // the gate: before the call only (FIX-ECO-003 D-4, review m1)
  if (deliveryRefusal(delivery, facts, operation) !== undefined) {
    await endBeforeSend(runtime, tx, delivery, 'NOT_DELIVERABLE', facts, actor, operation);
    return { kind: 'DONE', result: 'REFUSED_BEFORE_SEND' };
  }
  assertAttemptPermitted(delivery, facts);
  const endpoints = await runtime.integrations.listWebhookEndpoints(tx, integration.id);
  const endpoint = endpoints.find((candidate) => candidate.id === delivery.webhookEndpointId);
  if (endpoint === undefined) throw new TypeError('the delivery names no endpoint');
  if (endpoint.retiredAt !== null) {
    await endBeforeSend(runtime, tx, delivery, 'DESTINATION_REFUSED', undefined, actor, operation);
    return { kind: 'DONE', result: 'REFUSED_BEFORE_SEND' };
  }
  const adapter = runtime.adapter(integration.adapterKey);
  if (adapter?.adapterKey !== integration.adapterKey) return { kind: 'DONE', result: 'DEFERRED' };
  const references = await runtime.integrations.listCredentialReferences(tx, integration.id);
  const keyring = signingKeyring(runtime, references, endpoint);
  if (keyring === undefined) {
    await endBeforeSend(runtime, tx, delivery, 'SECRET_UNAVAILABLE', undefined, actor, operation);
    return { kind: 'DONE', result: 'REFUSED_BEFORE_SEND' };
  }
  return {
    kind: 'ATTEMPT',
    prepared: {
      version: delivery.version,
      adapter,
      endpointUrl: endpoint.url,
      keyring,
      body: partnerWebhookBytes(delivery),
    },
  };
}

/** The call, under the deadline; anything but a known outcome is `AMBIGUOUS` (D-12). */
async function call(
  runtime: EcosystemRuntime,
  deliveryId: string,
  prepared: Prepared,
): Promise<DeliveryOutcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof NOT_ANSWERED>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(NOT_ANSWERED);
    }, runtime.partnerCallTimeoutMs);
  });
  try {
    const outcome: unknown = await Promise.race([
      prepared.adapter.deliver(
        {
          endpointUrl: prepared.endpointUrl,
          deliveryId,
          body: prepared.body,
          keyring: prepared.keyring,
          deliverable: true,
        },
        Object.freeze({
          correlationId: getContext()?.correlation_id ?? randomUUID(),
          cancellation: controller.signal,
        }),
      ),
      deadline,
    ]);
    if (outcome === NOT_ANSWERED) return TIMED_OUT;
    if (
      typeof outcome !== 'object' ||
      outcome === null ||
      !KNOWN_KINDS.has((outcome as { kind?: unknown }).kind as string)
    ) {
      return AMBIGUOUS;
    }
    return outcome as DeliveryOutcome;
  } catch {
    return AMBIGUOUS;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function record(
  runtime: EcosystemRuntime,
  tx: Transaction,
  deliveryId: string,
  prepared: Prepared,
  outcome: DeliveryOutcome,
  settings: DeliveryAttemptSettings,
  actor: SystemActor,
  operation: string,
): Promise<DeliveryAttemptResult> {
  const delivery = await runtime.deliveries.loadDelivery(tx, deliveryId);
  // another runner moved it since step 1: this attempt is not recorded twice
  if (delivery?.version !== prepared.version) return 'MOVED';
  if (outcome.kind === 'REFUSED_BEFORE_SEND') {
    let facts: DeliveryFacts | undefined;
    if (outcome.reason === 'NOT_DELIVERABLE') {
      const integration = await runtime.integrations.loadIntegration(tx, delivery.integrationId);
      if (integration === undefined) throw new TypeError('the delivery names no integration');
      facts = {
        integration,
        entitlement: await runtime.entitlements.loadEntitlement(tx, delivery.partnerEntitlementId),
      };
    }
    await endBeforeSend(runtime, tx, delivery, outcome.reason, facts, actor, operation);
    return 'REFUSED_BEFORE_SEND';
  }
  // the attempt WAS made: recorded whatever happened since the gate (Constitution section 23)
  const sent =
    delivery.state === 'RETRYING' ? resendDelivery(delivery) : dispatchDelivery(delivery);
  const saved = await runtime.deliveries.saveDeliveryState(tx, sent.change);
  const now = runtime.clock();
  const counted = await runtime.deliveries.recordDeliveryAttempt(tx, saved.id, saved.version, now);
  const retry = { maxAttempts: settings.maxAttempts };
  const step = deliveryAnswerStep(outcome, counted.attemptsMade, retry);
  let answered: DeliveryMove;
  let schedule: { readonly nextAttemptAt: Date } | undefined;
  switch (step.operation) {
    case 'acknowledgeDelivery':
      answered = acknowledgeDelivery(counted, outcome);
      break;
    case 'scheduleDeliveryRetry': {
      const wait = settings.backoffMs[counted.attemptsMade - 1];
      if (wait === undefined) throw new TypeError('no backoff is set for this attempt');
      answered = scheduleDeliveryRetry(counted, outcome, counted.attemptsMade, retry);
      schedule = { nextAttemptAt: new Date(now.getTime() + wait) };
      break;
    }
    case 'failDelivery':
      answered = failDelivery(counted, outcome, counted.attemptsMade, retry);
      break;
  }
  const final = await runtime.deliveries.saveDeliveryState(tx, answered.change, schedule);
  const records: TransitionRecord[] = [sent.transition, answered.transition];
  await handOver(runtime, tx, operation, records, actor);
  return final.state === 'ACKNOWLEDGED'
    ? 'ACKNOWLEDGED'
    : final.state === 'RETRYING'
      ? 'RETRYING'
      : 'FAILED_FINAL';
}

/** One attempt of one delivery, in the D-4 order. */
export async function attemptDelivery(
  runtime: EcosystemRuntime,
  database: Pick<Database, 'transaction'>,
  deliveryId: string,
  options: {
    readonly actor: SystemActor;
    readonly operation: string;
    readonly settings: DeliveryAttemptSettings;
  },
): Promise<DeliveryAttemptResult> {
  const { actor, operation, settings } = options;
  const step1 = await database.transaction((tx) =>
    prepare(runtime, tx, deliveryId, actor, operation),
  );
  if (step1.kind === 'DONE') return step1.result;
  const outcome = await call(runtime, deliveryId, step1.prepared);
  return database.transaction((tx) =>
    record(runtime, tx, deliveryId, step1.prepared, outcome, settings, actor, operation),
  );
}
