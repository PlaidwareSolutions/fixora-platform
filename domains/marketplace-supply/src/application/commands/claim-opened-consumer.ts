import type { EventEnvelope } from '@fixora/event-types';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';

import { CLAIM_OPENED_EVENT_TYPE } from '../../contracts/events.js';

/**
 * Supply's `CLAIM_OPENED` consumer, `supply.claim-opened` (FIX-RISK-009 decision D-13; correction
 * W6-C6, approved with OD-W6-01 option A on 2026-11-23; Marketplace Supply specification section
 * 10; ADR-0011 T3, E1, S4). It runs inside `consumeOnce`, in the runner's transaction, so a delivery
 * leaves the runner's marker and a redelivery is refused before the handler.
 *
 * **It does nothing else, by design.** Supply's specification names no consequence of a claim:
 * eligibility is computed from authoritative inputs on every read (invariants 1 and 3) and reads no
 * claim, so a recalculation request would change nothing; a suspension, an eligibility block or any
 * other effect on a technician or a contractor would be a consequence no decision names (FD-09
 * suspension thresholds, OD-W6-16 and OD-RISK-009-02 are open). It reads **no payload field** (the
 * registered schema is the runner's gate, E1), writes no row, publishes no event and calls no other
 * domain, and reports `skipped` (nothing to do). A later decision adds its behaviour here.
 */

export const CLAIM_OPENED_CONSUMER = 'supply.claim-opened';

export function createClaimOpenedConsumer(): EventConsumer {
  return defineEventConsumer({
    name: CLAIM_OPENED_CONSUMER,
    eventType: CLAIM_OPENED_EVENT_TYPE,
    versions: [1],
    // the envelope and its payload are deliberately not read (D-13)
    handle(_tx, _event: EventEnvelope) {
      return Promise.resolve('skipped');
    },
  });
}
