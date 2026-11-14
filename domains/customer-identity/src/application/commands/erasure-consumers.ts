import type {
  EventEnvelope,
  TrustRiskDeletionClearedPayloadV1,
  TrustRiskDeletionDecisionPayloadV1,
  UserDeletionDuePayloadV1,
} from '@fixora/event-types';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import { USER_DELETION_DUE } from '../../contracts/events.js';
import {
  DELETION_CLEARED_CONSUMER,
  DELETION_DUE_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  DELETION_VETOED_CONSUMER,
  IDENTITY_SOURCE_DOMAIN,
} from '../../domain/value-objects/erasure.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import type { CommandRuntime } from './command-support.js';
import {
  applyClearance,
  applyVeto,
  recordErasureIntent,
  reopenErasureIntent,
} from './erasure-operations.js';

/**
 * The Customer & Identity consumers of the account erasure protocol (FIX-ID-006 Part B; ADR-0017),
 * each under `consumeOnce` named `<domain>.<handler>` and running in one transaction of the runner.
 * The runner validated the envelope against the registered schema first (ADR-0011 E1); payload types
 * come from `@fixora/event-types`. A payload that reached a handler malformed throws before any
 * write (fail closed), so the runner retries and records the failure.
 *
 * - `customer-identity.deletion-due`: phase 1. `USER_DELETION_DUE` is published by nothing while the
 *   delay is the governed placeholder (OD-0011-2), so no real environment runs it.
 * - `customer-identity.deletion-cleared`, `.deletion-vetoed`: store Trust & Risk's decisions; a decision
 *   for another generation than the intent's is stale and skipped.
 * - `customer-identity.deletion-reopened`: a released hold re-opens the intent with a fresh window.
 *
 * Decisions of other domains' intents are skipped: Trust & Risk answers every deleting domain, and
 * `source_domain` names the one the decision is for. The old consumer that asked a hold port and then
 * erased (check-then-act) is retired: ADR-0017 replaced it.
 */
export const USER_DELETION_DUE_EVENT_TYPE = USER_DELETION_DUE.eventType;
export const DELETION_CLEARED_EVENT_TYPE = 'fixora.trust_risk.trust_risk_deletion_cleared';
export const DELETION_VETOED_EVENT_TYPE = 'fixora.trust_risk.trust_risk_deletion_vetoed';
export const DELETION_REOPENED_EVENT_TYPE = 'fixora.trust_risk.trust_risk_deletion_reopened';

function payloadOf(
  event: EventEnvelope,
  consumer: string,
  fields: readonly string[],
): Record<string, unknown> {
  const payload: unknown = event.payload;
  if (!isRecord(payload) || fields.some((field) => payload[field] === undefined)) {
    throw new TypeError(`${consumer}: the payload lacks a required field`);
  }
  return payload;
}

const asDate = (value: unknown, consumer: string): Date => {
  const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (!Number.isFinite(date.getTime())) throw new TypeError(`${consumer}: an instant is invalid`);
  return date;
};

function decisionOf(event: EventEnvelope, consumer: string) {
  const payload = payloadOf(event, consumer, [
    'intent_id',
    'generation',
    'source_domain',
    'decided_at',
  ]);
  if (!isUuid(payload.intent_id) || !Number.isSafeInteger(payload.generation)) {
    throw new TypeError(`${consumer}: the payload has an invalid intent or generation`);
  }
  const typed = payload as unknown as TrustRiskDeletionDecisionPayloadV1;
  return {
    intentId: typed.intent_id.toLowerCase(),
    generation: typed.generation,
    mine: typed.source_domain === IDENTITY_SOURCE_DOMAIN,
    decidedAt: asDate(typed.decided_at, consumer),
  };
}

export function createErasureConsumers(runtime: CommandRuntime): readonly EventConsumer[] {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const actor = (key: string) => ({ type: 'system' as const, id: systemActorId(key, registry) });
  return Object.freeze([
    defineEventConsumer({
      name: DELETION_DUE_CONSUMER,
      eventType: USER_DELETION_DUE_EVENT_TYPE,
      versions: [USER_DELETION_DUE.version],
      async handle(tx, event: EventEnvelope) {
        const payload = payloadOf(event, DELETION_DUE_CONSUMER, ['user_id', 'effective_at']);
        if (typeof payload.user_id !== 'string' || !isUuid(payload.user_id.toLowerCase())) {
          throw new TypeError(`${DELETION_DUE_CONSUMER}: invalid user id`);
        }
        const typed = payload as unknown as UserDeletionDuePayloadV1;
        return recordErasureIntent(runtime, tx, {
          actor: actor(DELETION_DUE_CONSUMER),
          // the schema accepts an upper-case uuid; the commands and the database hold lower case
          userId: typed.user_id.toLowerCase(),
          requestedAt: runtime.clock(),
        });
      },
    }),
    defineEventConsumer({
      name: DELETION_CLEARED_CONSUMER,
      eventType: DELETION_CLEARED_EVENT_TYPE,
      versions: [1],
      async handle(tx, event: EventEnvelope) {
        const decision = decisionOf(event, DELETION_CLEARED_CONSUMER);
        if (!decision.mine) return 'skipped';
        const payload = event.payload as unknown as TrustRiskDeletionClearedPayloadV1;
        return applyClearance(tx, {
          intentId: decision.intentId,
          generation: decision.generation,
          windowEndsAt: asDate(payload.window_ends_at, DELETION_CLEARED_CONSUMER),
          decidedAt: decision.decidedAt,
        });
      },
    }),
    defineEventConsumer({
      name: DELETION_VETOED_CONSUMER,
      eventType: DELETION_VETOED_EVENT_TYPE,
      versions: [1],
      async handle(tx, event: EventEnvelope) {
        const decision = decisionOf(event, DELETION_VETOED_CONSUMER);
        if (!decision.mine) return 'skipped';
        return applyVeto(tx, { intentId: decision.intentId, generation: decision.generation });
      },
    }),
    defineEventConsumer({
      name: DELETION_REOPENED_CONSUMER,
      eventType: DELETION_REOPENED_EVENT_TYPE,
      versions: [1],
      async handle(tx, event: EventEnvelope) {
        const decision = decisionOf(event, DELETION_REOPENED_CONSUMER);
        if (!decision.mine) return 'skipped';
        return reopenErasureIntent(runtime, tx, {
          actor: actor(DELETION_REOPENED_CONSUMER),
          intentId: decision.intentId,
          generation: decision.generation,
          requestedAt: runtime.clock(),
        });
      },
    }),
  ]);
}
