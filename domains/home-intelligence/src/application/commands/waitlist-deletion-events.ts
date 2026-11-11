import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  HOME_INTELLIGENCE_PRODUCER,
  HOME_WAITLIST_DELETION_REQUESTED,
} from '../../contracts/events.js';
import type { WaitlistDeletionIntent } from '../../infrastructure/repositories/waitlist-deletion-repository.js';

/**
 * The outbox input of the waitlist deletion intent (FIX-HOME-007; ADR-0017 phase 1). Pure: no clock
 * and no I/O. The payload carries the intent id, its generation, the user, the reason and the
 * requested-at: never a ZIP code or another entry value. It carries the user id because the Trust &
 * Risk hold check is keyed by subject.
 */
export const WAITLIST_DELETION_INTENT_AGGREGATE = 'WaitlistDeletionIntent';

export interface WaitlistDeletionEventActor {
  readonly type: 'system';
  readonly id: string;
}

export function waitlistDeletionRequestedEvent(
  actor: WaitlistDeletionEventActor,
  intent: WaitlistDeletionIntent,
): OutboxEventInput {
  if (intent.userId === null) {
    throw new TypeError('waitlistDeletionRequestedEvent: the intent has no user');
  }
  return Object.freeze({
    event_type: HOME_WAITLIST_DELETION_REQUESTED.eventType,
    event_version: HOME_WAITLIST_DELETION_REQUESTED.version,
    producer: HOME_INTELLIGENCE_PRODUCER,
    aggregate_type: WAITLIST_DELETION_INTENT_AGGREGATE,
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
      reason: intent.reason,
      requested_at: intent.requestedAt.toISOString(),
    }),
  });
}
