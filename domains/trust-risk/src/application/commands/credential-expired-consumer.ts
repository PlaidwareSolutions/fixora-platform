import type { CredentialExpiredPayloadV1, EventEnvelope } from '@fixora/event-types';
import { systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import type { EligibilityBlockReasonCode } from '../../domain/aggregates/eligibility-block.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { CREDENTIAL_EXPIRED_ACTOR_KEY, type TrustRiskOperation } from './command-support.js';
import type {
  CreateEligibilityBlockInput,
  CreateEligibilityBlockResult,
} from './create-eligibility-block.js';

/**
 * `trust-risk.credential-expired` (FIX-RISK-010 decision D-8; Trust & Risk specification section 10;
 * ADR-0011 T3, E1 and S4): when Marketplace Supply publishes `CREDENTIAL_EXPIRED`, one eligibility
 * block on the credential's holder is created through `CreateEligibilityBlock` as this consumer's
 * registered system actor, in one Trust & Risk transaction under `consumeOnce`, which also writes the
 * audit row and appends `ELIGIBILITY_BLOCK_CREATED`.
 *
 * A block needs a subject, so the handler cannot be payload-free; it reads exactly four fields the
 * registered schema guarantees and the runner has already validated (E1): `technician_id`,
 * `contractor_id`, `credential_id` and `kind`. It reads no credential code, version or expiry
 * instant, and it calls no other domain and declares no port (S4); the payload type comes from
 * `@fixora/event-types`, never from a Supply package. The holder is the technician when the event
 * names one, else the contractor (company insurance); the reason code follows the kind
 * (`INSURANCE_EXPIRED` for insurance, else `CREDENTIAL_EXPIRED`). The handler re-checks the ids it
 * uses, so a payload that reached it malformed throws before any write (fail closed) and the runner
 * retries and then records the failure. The operation id is the event id: one block per event,
 * whatever the delivery count; a second event for a credential whose block is still `ACTIVE` is
 * `skipped` (the cause is already recorded). Nothing here clears or expires a block: a person does.
 */

export const CREDENTIAL_EXPIRED_CONSUMER = 'trust-risk.credential-expired';

/** The consumed event (FIX-SUP-004): its machine type; version 1 is the only one read. */
export const CREDENTIAL_EXPIRED_EVENT_TYPE = 'fixora.marketplace_supply.credential_expired';

export function createCredentialExpiredConsumer(
  create: Pick<
    TrustRiskOperation<CreateEligibilityBlockInput, CreateEligibilityBlockResult>,
    'handle'
  >,
  registry?: Parameters<typeof systemActorId>[1],
): EventConsumer {
  const actorId = systemActorId(CREDENTIAL_EXPIRED_ACTOR_KEY, registry);
  return defineEventConsumer({
    name: CREDENTIAL_EXPIRED_CONSUMER,
    eventType: CREDENTIAL_EXPIRED_EVENT_TYPE,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const payload: unknown = event.payload;
      if (
        !isRecord(payload) ||
        !isUuid(payload.credential_id) ||
        !isUuid(payload.contractor_id) ||
        !(payload.technician_id === null || isUuid(payload.technician_id)) ||
        (payload.kind !== 'LICENSE' && payload.kind !== 'INSURANCE' && payload.kind !== 'OTHER')
      ) {
        // the registered schema requires all four; a payload without them is a contract violation
        throw new TypeError(
          `${CREDENTIAL_EXPIRED_CONSUMER}: the payload lacks a credential, holder or kind`,
        );
      }
      // the four fields the handler may read, and no others: the type has no credential code to reach for
      const typed = payload as unknown as Pick<
        CredentialExpiredPayloadV1,
        'credential_id' | 'contractor_id' | 'technician_id' | 'kind'
      >;
      const reasonCode: EligibilityBlockReasonCode =
        typed.kind === 'INSURANCE' ? 'INSURANCE_EXPIRED' : 'CREDENTIAL_EXPIRED';
      const result = await create.handle(tx, {
        // the schema accepts an upper-case uuid; the rows hold lower case
        subject:
          typed.technician_id === null
            ? { type: 'contractor', id: typed.contractor_id.toLowerCase() }
            : { type: 'technician', id: typed.technician_id.toLowerCase() },
        reasonCode,
        sourceEvent: { id: event.event_id.toLowerCase(), type: event.event_type },
        causeId: typed.credential_id.toLowerCase(),
        operationId: event.event_id.toLowerCase(),
        actor: { type: 'system', id: actorId },
      });
      return result.replayed ? 'skipped' : 'applied';
    },
  });
}
