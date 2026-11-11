import type {
  ConsentWithdrawnPayloadV1,
  EventEnvelope,
  TrustRiskDeletionClearedPayloadV1,
  TrustRiskDeletionDecisionPayloadV1,
  UserDeletionDuePayloadV1,
} from '@fixora/event-types';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  ACCOUNT_DELETED_CONSUMER,
  CONSENT_WITHDRAWN_CONSUMER,
  DELETION_CLEARED_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  DELETION_VETOED_CONSUMER,
  HOME_SOURCE_DOMAIN,
} from '../../domain/value-objects/waitlist-deletion.js';
import {
  type WaitlistDeletionDeps,
  applyClearance,
  applyVeto,
  recordAccountDeletionIntent,
  recordConsentWithdrawalIntent,
  reopenIntent,
} from './waitlist-deletion-operations.js';

/**
 * The Home Intelligence consumers of the waitlist deletion protocol (FIX-HOME-007; ADR-0017), each
 * under `consumeOnce` named `<domain>.<handler>` and running in one transaction of the runner. The
 * runner validated the envelope against the registered schema first (ADR-0011 E1); payload types
 * come from `@fixora/event-types`, never from the publisher's package. A payload that reached a
 * handler malformed throws before any write (fail closed), so the runner retries and records the
 * failure.
 *
 * - `home-intelligence.account-deleted`: phase 1 for an account deletion. `USER_DELETION_DUE` is
 *   published by nothing while OD-0011-2 is open, so no real environment runs it before counsel
 *   answers.
 * - `home-intelligence.consent-withdrawn`: phase 1 for the waitlist consent; any other type is skipped.
 * - `home-intelligence.deletion-cleared`, `.deletion-vetoed`: store Trust & Risk's decisions; a
 *   decision for another generation than the intent's is stale and skipped.
 * - `home-intelligence.deletion-reopened`: a released hold re-opens the intent with a fresh window.
 *
 * Decisions of other domains' intents are skipped: Trust & Risk answers every deleting domain, and
 * `source_domain` names the one the decision is for.
 */
export const USER_DELETION_DUE_EVENT_TYPE = 'fixora.customer_identity.user_deletion_due';
export const CONSENT_WITHDRAWN_EVENT_TYPE = 'fixora.customer_identity.consent_withdrawn';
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
    mine: typed.source_domain === HOME_SOURCE_DOMAIN,
    decidedAt: asDate(typed.decided_at, consumer),
  };
}

export function createWaitlistDeletionConsumers(
  deps: WaitlistDeletionDeps,
  registry: SystemActorRegistry = deps.registry ?? SYSTEM_ACTORS,
): readonly EventConsumer[] {
  const clock = deps.clock ?? (() => new Date());
  const actor = (key: string) => ({ type: 'system' as const, id: systemActorId(key, registry) });
  const d = { ...deps, registry };
  return Object.freeze([
    defineEventConsumer({
      name: ACCOUNT_DELETED_CONSUMER,
      eventType: USER_DELETION_DUE_EVENT_TYPE,
      versions: [1],
      async handle(tx, event: EventEnvelope) {
        const payload = payloadOf(event, ACCOUNT_DELETED_CONSUMER, ['user_id', 'effective_at']);
        if (!isUuid(payload.user_id)) {
          throw new TypeError(`${ACCOUNT_DELETED_CONSUMER}: invalid user id`);
        }
        const typed = payload as unknown as UserDeletionDuePayloadV1;
        return recordAccountDeletionIntent(d, tx, {
          actor: actor(ACCOUNT_DELETED_CONSUMER),
          userId: typed.user_id,
          requestedAt: clock(),
          // the account deletion's instant: no entry can be created after it
          entriesCutoffAt: asDate(typed.effective_at, ACCOUNT_DELETED_CONSUMER),
        });
      },
    }),
    defineEventConsumer({
      name: CONSENT_WITHDRAWN_CONSUMER,
      eventType: CONSENT_WITHDRAWN_EVENT_TYPE,
      versions: [1],
      async handle(tx, event: EventEnvelope) {
        const payload = payloadOf(event, CONSENT_WITHDRAWN_CONSUMER, [
          'user_id',
          'consent_type',
          'effective_at',
        ]);
        if (!isUuid(payload.user_id) || typeof payload.consent_type !== 'string') {
          throw new TypeError(`${CONSENT_WITHDRAWN_CONSUMER}: invalid payload`);
        }
        const typed = payload as unknown as ConsentWithdrawnPayloadV1;
        return recordConsentWithdrawalIntent(d, tx, {
          actor: actor(CONSENT_WITHDRAWN_CONSUMER),
          userId: typed.user_id,
          consentType: typed.consent_type,
          requestedAt: clock(),
          // the erasure cutoff is the withdrawal's own instant, not the consumer's (queue lag)
          entriesCutoffAt: asDate(typed.effective_at, CONSENT_WITHDRAWN_CONSUMER),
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
        return applyClearance(d, tx, {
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
        return applyVeto(d, tx, { intentId: decision.intentId, generation: decision.generation });
      },
    }),
    defineEventConsumer({
      name: DELETION_REOPENED_CONSUMER,
      eventType: DELETION_REOPENED_EVENT_TYPE,
      versions: [1],
      async handle(tx, event: EventEnvelope) {
        const decision = decisionOf(event, DELETION_REOPENED_CONSUMER);
        if (!decision.mine) return 'skipped';
        return reopenIntent(d, tx, {
          actor: actor(DELETION_REOPENED_CONSUMER),
          intentId: decision.intentId,
          generation: decision.generation,
          requestedAt: clock(),
        });
      },
    }),
  ]);
}
