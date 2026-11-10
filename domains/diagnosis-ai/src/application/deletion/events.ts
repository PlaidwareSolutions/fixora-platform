import type { OutboxEventInput } from '@fixora/platform-outbox';

import { DIAGNOSIS_PRODUCER } from '../../contracts/events.js';
import type { DeletionIntent } from '../../infrastructure/repositories/deletion-repository.js';

/**
 * The outbox inputs of the two Diagnosis deletion events (FIX-DIAG-008; ADR-0017). Pure: no clock
 * and no I/O. Payloads carry the intent id, its generation, closed values and instants: never an
 * object key, a link, media or content. The requested event carries the user id because the
 * Trust & Risk hold check is keyed by subject; the completed event carries none.
 */
export const DELETION_INTENT_AGGREGATE = 'DeletionIntent';

export const DIAGNOSIS_MEDIA_DELETION_REQUESTED = Object.freeze({
  constant: 'DIAGNOSIS_MEDIA_DELETION_REQUESTED',
  eventType: 'fixora.diagnosis_ai.diagnosis_media_deletion_requested',
  version: 1,
} as const);
export const DIAGNOSIS_MEDIA_DELETED = Object.freeze({
  constant: 'DIAGNOSIS_MEDIA_DELETED',
  eventType: 'fixora.diagnosis_ai.diagnosis_media_deleted',
  version: 1,
} as const);

export interface DeletionEventActor {
  readonly type: 'system';
  readonly id: string;
}

export function deletionRequestedEvent(
  actor: DeletionEventActor,
  intent: DeletionIntent,
): OutboxEventInput {
  if (intent.userId === null) throw new TypeError('deletionRequestedEvent: the intent has no user');
  return Object.freeze({
    event_type: DIAGNOSIS_MEDIA_DELETION_REQUESTED.eventType,
    event_version: DIAGNOSIS_MEDIA_DELETION_REQUESTED.version,
    producer: DIAGNOSIS_PRODUCER,
    aggregate_type: DELETION_INTENT_AGGREGATE,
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
      scope: intent.scope,
      reason: intent.reason,
      requested_at: intent.requestedAt.toISOString(),
    }),
  });
}

export function deletionCompletedEvent(
  actor: DeletionEventActor,
  intent: DeletionIntent,
  deletedAt: Date,
): OutboxEventInput {
  return Object.freeze({
    event_type: DIAGNOSIS_MEDIA_DELETED.eventType,
    event_version: DIAGNOSIS_MEDIA_DELETED.version,
    producer: DIAGNOSIS_PRODUCER,
    aggregate_type: DELETION_INTENT_AGGREGATE,
    aggregate_id: intent.id,
    occurred_at: deletedAt,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({
      intent_id: intent.id,
      generation: intent.generation,
      scope: intent.scope,
      reason: intent.reason,
      deleted_at: deletedAt.toISOString(),
    }),
  });
}
