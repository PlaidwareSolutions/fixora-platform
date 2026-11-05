import type { EventEnvelope, SafetyEscalatedPayloadV1 } from '@fixora/event-types';
import { systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import { DIAGNOSTIC_CASE_SUBJECT } from '../../domain/aggregates/risk-finding.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { SAFETY_ESCALATED_ACTOR_KEY, type TrustRiskOperation } from './command-support.js';
import type { RecordRiskFindingInput, RecordRiskFindingResult } from './record-risk-finding.js';

/**
 * `trust-risk.safety-escalated` (FIX-RISK-006 decision D-7; Trust & Risk specification section 10;
 * ADR-0011 T3, E1 and S4): when Diagnosis publishes `SAFETY_ESCALATED`, one risk finding about the
 * case is recorded through `RecordRiskFinding` as this consumer's registered system actor, in one
 * Trust & Risk transaction under `consumeOnce`, which also writes the audit row and appends
 * `RISK_FINDING_CREATED`.
 *
 * The runner validated the envelope against the registered schema before this handler runs (E1);
 * the payload type comes from `@fixora/event-types`, never from a Diagnosis package, and the
 * handler reads nothing from Diagnosis and declares no port (S4): the finding holds the case id,
 * the analysis id as its cause and the event id as its source, and nothing of the case. The
 * handler re-checks the two ids it uses, so a payload that reached it malformed throws before any
 * write (fail closed) and the runner retries and then records the failure. The operation id is the
 * event id: one finding per event, whatever the delivery count; a second event for the same case
 * and analysis is `skipped` (the cause is already recorded). Severity is `unclassified`: the event
 * carries none and no governed scale exists before OD-W2-04. Nothing here acts on the finding: it
 * never triggers adverse action (invariant 6).
 */

export const SAFETY_ESCALATED_CONSUMER = 'trust-risk.safety-escalated';

/** The consumed event (FIX-DIAG-004 Part A): its machine type; version 1 is the only one read. */
export const SAFETY_ESCALATED_EVENT_TYPE = 'fixora.diagnosis_ai.safety_escalated';

export function createSafetyEscalatedConsumer(
  record: Pick<TrustRiskOperation<RecordRiskFindingInput, RecordRiskFindingResult>, 'handle'>,
  registry?: Parameters<typeof systemActorId>[1],
): EventConsumer {
  const actorId = systemActorId(SAFETY_ESCALATED_ACTOR_KEY, registry);
  return defineEventConsumer({
    name: SAFETY_ESCALATED_CONSUMER,
    eventType: SAFETY_ESCALATED_EVENT_TYPE,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const payload: unknown = event.payload;
      if (
        !isRecord(payload) ||
        !isUuid(payload.diagnostic_case_id) ||
        !isUuid(payload.analysis_id)
      ) {
        // the registered schema requires both; a payload without them is a contract violation
        throw new TypeError(
          `${SAFETY_ESCALATED_CONSUMER}: the payload lacks a case id or an analysis id`,
        );
      }
      const typed = payload as unknown as SafetyEscalatedPayloadV1;
      const result = await record.handle(tx, {
        // the schema accepts an upper-case uuid; the rows hold lower case
        subject: { type: DIAGNOSTIC_CASE_SUBJECT, id: typed.diagnostic_case_id.toLowerCase() },
        kind: 'SAFETY_ESCALATION',
        sourceEvent: { id: event.event_id.toLowerCase(), type: event.event_type },
        causeId: typed.analysis_id.toLowerCase(),
        operationId: event.event_id.toLowerCase(),
        actor: { type: 'system', id: actorId },
      });
      return result.replayed ? 'skipped' : 'applied';
    },
  });
}
