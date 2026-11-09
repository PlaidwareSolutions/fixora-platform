import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  ELIGIBILITY_BLOCK_AGGREGATE,
  ELIGIBILITY_BLOCK_CLEARED,
  ELIGIBILITY_BLOCK_CREATED,
  type EligibilityBlockClearedPayloadV1,
  type EligibilityBlockCreatedPayloadV1,
  TRUST_RISK_PRODUCER,
} from '../../contracts/events.js';
import type { EligibilityBlockAggregate } from '../../domain/aggregates/eligibility-block.js';

/**
 * The outbox inputs of `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED` (FIX-RISK-010
 * decision D-7), built from the block as the repository stored it. Pure: no clock, no I/O. The outbox
 * mints `event_id` and `recorded_at`, takes the correlation and the causation from the unit of work
 * (a consumer's causation is the event it is applying) and validates the whole envelope against the
 * registered schema before any statement. The payloads carry identifiers, instants and members of
 * closed sets only (classification `INTERNAL`, D-12): never a credential code, a licence datum, free
 * text, an operation id, an actor or the source event's payload.
 */

export function eligibilityBlockCreatedEvent(block: EligibilityBlockAggregate): OutboxEventInput {
  const payload: EligibilityBlockCreatedPayloadV1 = {
    eligibility_block_id: block.id,
    subject_type: block.subject.type,
    subject_id: block.subject.id,
    reason_code: block.reasonCode,
    status: 'ACTIVE',
    cause_id: block.causeId,
    source_event_id: block.sourceEvent?.id ?? null,
  };
  return {
    event_type: ELIGIBILITY_BLOCK_CREATED.eventType,
    event_version: ELIGIBILITY_BLOCK_CREATED.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: ELIGIBILITY_BLOCK_AGGREGATE,
    aggregate_id: block.id,
    occurred_at: block.createdAt,
    actor_type: block.createdBy.type,
    actor_id: block.createdBy.id,
    market_id: null,
    causation_id: null,
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}

/** The event of a cleared block; the block must carry its clear (`CLEARED`), else a `TypeError`. */
export function eligibilityBlockClearedEvent(block: EligibilityBlockAggregate): OutboxEventInput {
  const { clear } = block;
  if (block.status !== 'CLEARED' || clear === null) {
    throw new TypeError('eligibilityBlockClearedEvent: the block is not CLEARED');
  }
  const payload: EligibilityBlockClearedPayloadV1 = {
    eligibility_block_id: block.id,
    subject_type: block.subject.type,
    subject_id: block.subject.id,
    reason_code: block.reasonCode,
    clear_reason_code: clear.reasonCode,
    status: 'CLEARED',
    cleared_at: clear.at.toISOString(),
  };
  return {
    event_type: ELIGIBILITY_BLOCK_CLEARED.eventType,
    event_version: ELIGIBILITY_BLOCK_CLEARED.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: ELIGIBILITY_BLOCK_AGGREGATE,
    aggregate_id: block.id,
    occurred_at: clear.at,
    actor_type: clear.by.type,
    actor_id: clear.by.id,
    market_id: null,
    causation_id: null,
    payload: { ...payload },
  };
}
