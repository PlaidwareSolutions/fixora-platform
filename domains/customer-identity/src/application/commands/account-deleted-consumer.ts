import type { EventEnvelope, UserDeletionDuePayloadV1 } from '@fixora/event-types';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';

import { USER_DELETION_DUE } from '../../contracts/events.js';
import type { RetentionHoldPort } from '../ports/retention-holds.js';
import type { CommandRuntime } from './command-support.js';
import { eraseUserPersonalData } from './erase-user.js';

/**
 * `customer-identity.account-deleted` (FIX-ID-004 decision D11; ADR-0011 "Account deletion", S6;
 * FD-14 statements 2 and 3): when `USER_DELETION_DUE` arrives, Customer & Identity asks the Trust &
 * Risk hold query through its port and, when the user is not held, erases the user's personal data
 * through `EraseUserPersonalData` as this consumer's registered system actor, in one `identity`
 * transaction. A rejected or unknown hold answer rethrows: nothing is erased and the job retries
 * (S6). A held user is `held`: nothing is written, and the workflow publishes the user again on a
 * later run (Identity's own retry; the cross-domain retry is FD-14 F-6's). The order "ask, then
 * erase" is provisional: OD-RISK-002-04 decides the check-then-act protocol, and until then the
 * production compositions wire the port fail-closed (`UNRESOLVED_RETENTION_HOLDS`).
 */

export const ACCOUNT_DELETED_CONSUMER = 'customer-identity.account-deleted';

export function createAccountDeletedConsumer(
  runtime: CommandRuntime,
  holds: RetentionHoldPort,
): EventConsumer {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  return defineEventConsumer({
    name: ACCOUNT_DELETED_CONSUMER,
    eventType: USER_DELETION_DUE.eventType,
    versions: [USER_DELETION_DUE.version],
    async handle(tx, event: EventEnvelope) {
      const payload = event.payload as unknown as UserDeletionDuePayloadV1;
      // the schema accepts an upper-case uuid; the commands and the database hold lower case
      const userId = payload.user_id.toLowerCase();
      // S6: a rejection (unknown answer, timeout, the unresolved protocol) erases nothing and retries
      // anything but a plain "not held" is held: an unknown answer never deletes (S6)
      const held: unknown = await holds.isHeld({ type: 'user', id: userId });
      if (held !== false) return 'held';
      const result = await eraseUserPersonalData(runtime, tx, {
        actor: { type: 'system', id: systemActorId(ACCOUNT_DELETED_CONSUMER, registry) },
        userId,
      });
      return result.outcome === 'changed' ? 'applied' : 'skipped';
    },
  });
}
