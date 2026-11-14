import type { OutboxEventInput } from '@fixora/platform-outbox';

import { ACCOUNT_ERASURE_REQUESTED, CUSTOMER_IDENTITY_PRODUCER } from '../../contracts/events.js';
import { ERASURE_TRIGGER } from '../../domain/value-objects/erasure.js';
import type { ErasureIntent } from '../../infrastructure/repositories/erasure-intent-repository.js';

/**
 * The outbox input of the account erasure intent (FIX-ID-006 Part B; ADR-0017 phase 1). Pure: no
 * clock and no I/O. The payload carries the intent id, its generation, the user, the reason and the
 * requested-at: identifiers and closed values only. It carries the user id because the Trust & Risk
 * hold check is keyed by subject.
 */
export const ERASURE_INTENT_AGGREGATE = 'ErasureIntent';

export interface ErasureEventActor {
  readonly type: 'system';
  readonly id: string;
}

export function accountErasureRequestedEvent(
  actor: ErasureEventActor,
  intent: ErasureIntent,
): OutboxEventInput {
  return Object.freeze({
    event_type: ACCOUNT_ERASURE_REQUESTED.eventType,
    event_version: ACCOUNT_ERASURE_REQUESTED.version,
    producer: CUSTOMER_IDENTITY_PRODUCER,
    aggregate_type: ERASURE_INTENT_AGGREGATE,
    aggregate_id: intent.id,
    occurred_at: intent.requestedAt,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({
      intent_id: intent.id,
      generation: intent.generation,
      user_id: intent.userId,
      trigger: ERASURE_TRIGGER,
      requested_at: intent.requestedAt.toISOString(),
    }),
  });
}
