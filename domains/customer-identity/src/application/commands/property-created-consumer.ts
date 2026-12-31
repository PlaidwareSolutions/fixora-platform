import type { EventEnvelope, PropertyCreatedPayloadV1 } from '@fixora/event-types';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';

import type { CommandRuntime } from './command-support.js';
import { grantPropertyAccessAsSystem } from './property-access.js';

/**
 * `customer-identity.property-created` (FIX-ID-004 decision D9; ADR-0011 "Property creation",
 * sub-decision P-a; T3): when Home Intelligence publishes `PROPERTY_CREATED`, the household named in
 * the payload is granted access to the new property, in one Customer & Identity transaction under
 * `consumeOnce`, by `GrantPropertyAccess` as this consumer's registered system actor, which appends
 * `PROPERTY_ACCESS_GRANTED`. The payload is read through the registered schema, which the runner
 * validated before this handler runs (ADR-0011 E1); its type comes from `@fixora/event-types`,
 * never from a Home Intelligence package. A well-formed event is never refused: a household whose
 * members have all left gets a grant no member can use (P-a, "inert"). A system grant respects an
 * earlier decision on the same home: where one is recorded, it is `skipped` with no new event. An unknown household is
 * `IDENTITY_HOUSEHOLD_NOT_FOUND`: retried, then recorded as a failure.
 */

export const PROPERTY_CREATED_CONSUMER = 'customer-identity.property-created';

/** The consumed event (FIX-HOME-004): its machine type and the payload versions read. */
export const PROPERTY_CREATED_EVENT_TYPE = 'fixora.home_intelligence.property_created';

export function createPropertyCreatedConsumer(runtime: CommandRuntime): EventConsumer {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  return defineEventConsumer({
    name: PROPERTY_CREATED_CONSUMER,
    eventType: PROPERTY_CREATED_EVENT_TYPE,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const payload = event.payload as unknown as PropertyCreatedPayloadV1;
      const result = await grantPropertyAccessAsSystem(runtime, tx, {
        actor: { type: 'system', id: systemActorId(PROPERTY_CREATED_CONSUMER, registry) },
        // the schema accepts an upper-case uuid; the commands and the database hold lower case
        propertyId: payload.property_id.toLowerCase(),
        grantee: { type: 'household', householdId: payload.household_id.toLowerCase() },
      });
      return result.outcome === 'unchanged' ? 'skipped' : 'applied';
    },
  });
}
