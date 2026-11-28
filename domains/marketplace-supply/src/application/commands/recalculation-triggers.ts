import type { EventEnvelope } from '@fixora/event-types';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';

import {
  ELIGIBILITY_BLOCK_CLEARED_EVENT_TYPE,
  ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE,
  POLICY_VERSION_ACTIVATED_EVENT_TYPE,
} from '../../contracts/events.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type {
  JobRepository,
  RecalculationReason,
} from '../../infrastructure/repositories/job-repository.js';

/**
 * The three Supply consumers (FIX-SUP-004 D-8; specification section 10; ADR-0011 T3, E1, S4):
 * `supply.policy-version-activated`, `supply.eligibility-block-created` and
 * `supply.eligibility-block-cleared`. Each runs inside `consumeOnce`, in the runner's transaction,
 * and does exactly one thing: records one `supply.eligibility_recalculation_requests` row keyed by the
 * event id, which the `EligibilityRecalculation` job answers. A redelivery is `skipped` twice over:
 * the runner's marker refuses it before the handler, and the unique event id refuses it again.
 *
 * A consumer decides nothing and reads nothing from another domain. It reads **no payload field**:
 * the registered schema is the runner's gate (E1), and `ELIGIBILITY_BLOCK_*` have no registered
 * contract until FIX-RISK-010 publishes one, so reading none keeps Supply valid under any version-1
 * schema (decision D-8). Eligibility is computed from authoritative inputs on every read (invariants
 * 1 and 3); a request is only a prompt to record a fresh decision. `CLAIM_OPENED` is consumed by
 * `claim-opened-consumer.ts` (FIX-RISK-009 D-13), which leaves no request: eligibility reads no claim.
 */

export const POLICY_VERSION_ACTIVATED_CONSUMER = 'supply.policy-version-activated';
export const ELIGIBILITY_BLOCK_CREATED_CONSUMER = 'supply.eligibility-block-created';
export const ELIGIBILITY_BLOCK_CLEARED_CONSUMER = 'supply.eligibility-block-cleared';

function trigger(
  name: string,
  eventType: string,
  reason: RecalculationReason,
  repository: JobRepository,
): EventConsumer {
  return defineEventConsumer({
    name,
    eventType,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const triggerEventId = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : '';
      if (!isUuid(triggerEventId)) {
        // the runner validated the envelope; an id that is not a uuid is a contract violation
        throw new TypeError(`${name}: the event id is not a uuid`);
      }
      const { recorded } = await repository.recordRecalculationRequest(tx, {
        reason,
        triggerEventId,
      });
      return recorded ? 'applied' : 'skipped';
    },
  });
}

export function createRecalculationTriggerConsumers(
  repository: JobRepository,
): readonly EventConsumer[] {
  return Object.freeze([
    trigger(
      POLICY_VERSION_ACTIVATED_CONSUMER,
      POLICY_VERSION_ACTIVATED_EVENT_TYPE,
      'POLICY_VERSION_ACTIVATED',
      repository,
    ),
    trigger(
      ELIGIBILITY_BLOCK_CREATED_CONSUMER,
      ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE,
      'ELIGIBILITY_BLOCK_CREATED',
      repository,
    ),
    trigger(
      ELIGIBILITY_BLOCK_CLEARED_CONSUMER,
      ELIGIBILITY_BLOCK_CLEARED_EVENT_TYPE,
      'ELIGIBILITY_BLOCK_CLEARED',
      repository,
    ),
  ]);
}
