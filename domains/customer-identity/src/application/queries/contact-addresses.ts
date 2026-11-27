import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId } from './query-support.js';
import type { ContactAddressState } from '../../domain/aggregates/contact-address.js';
import { contactAddressRepository } from '../../infrastructure/repositories/contact-address-repository.js';

/**
 * The contact-address queries (FIX-ID-008 plan decisions D-5 and D-6):
 *
 * - `GetContactAddresses`: the acting user's own addresses, by channel, with their state. The only
 *   route answer that carries an address; a read is never stored as an idempotency record.
 * - `GetDeliveryAddress`: what Engagement's delivery actors read at delivery time (Engagement
 *   invariant 1: read through a port, no copy kept). An address is answered **only** when the
 *   channel's row is `VERIFIED` and the account is `ACTIVE` and not erased; a missing, unverified or
 *   replaced address, an unknown user, a `PENDING_VERIFICATION`, `SUSPENDED`, `CLOSED` or erased
 *   account and an unknown channel are all `address: null`, one answer (fail closed: nothing is
 *   sent). Callable only by the two registered Engagement delivery actors; any other caller is a
 *   programming error refused before any statement. Read from current rows in one transaction,
 *   nothing cached, nothing logged.
 */

export const CONTACT_ADDRESS_READ = declareIdentityPermission({
  key: 'contact-address.read',
  description: "Read one's own contact addresses (GetContactAddresses).",
});

export interface ContactAddressesDto {
  readonly contact_addresses: readonly {
    readonly channel: string;
    readonly address: string;
    readonly state: ContactAddressState;
    readonly verified_at: string | null;
    readonly version: number;
    readonly updated_at: string;
  }[];
}

export async function getContactAddresses(
  database: Database,
  userId: string,
): Promise<ContactAddressesDto> {
  const id = assertUserId(userId, 'GetContactAddresses');
  const rows = await database.transaction((tx) => contactAddressRepository.listForUser(tx, id));
  return Object.freeze({
    contact_addresses: Object.freeze(
      rows.map((row) =>
        Object.freeze({
          channel: row.channel,
          address: row.address,
          state: row.state,
          verified_at: row.verifiedAt === null ? null : row.verifiedAt.toISOString(),
          version: row.version,
          updated_at: row.updatedAt.toISOString(),
        }),
      ),
    ),
  });
}

/**
 * D-5: the registry keys of the system actors that may read a delivery address: Engagement's
 * `SendNotification` and `RetryDelivery` jobs (FIX-ENG-006 flow 2), both already registered.
 */
export const DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  'engagement.send-notification',
  'engagement.retry-delivery',
]);

export interface DeliveryAddressDto {
  /** The verified address, or `null`: "no address", whatever the reason. */
  readonly address: string | null;
}

/** The caller of `GetDeliveryAddress`: a registered system actor by its registry `actor_id`. */
export interface DeliveryAddressActor {
  readonly type: 'system';
  readonly id: string;
}

export function assertDeliveryAddressActor(
  value: unknown,
  registry: SystemActorRegistry = SYSTEM_ACTORS,
): DeliveryAddressActor {
  const candidate = isRecord(value) ? value : {};
  const id = candidate.id;
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    !DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS.some(
      (key) =>
        registry.entries.some((entry) => entry.key === key) &&
        systemActorId(key, registry).toLowerCase() === id.toLowerCase(),
    )
  ) {
    throw new TypeError(
      'GetDeliveryAddress: actor must be a registered Engagement delivery actor (FIX-ID-008 D-5)',
    );
  }
  return Object.freeze({ type: 'system' as const, id: id.toLowerCase() });
}

export async function getDeliveryAddress(
  database: Database,
  actor: unknown,
  userId: string,
  request: { readonly channel: string },
): Promise<DeliveryAddressDto> {
  assertDeliveryAddressActor(actor);
  const id = assertUserId(userId, 'GetDeliveryAddress');
  if (!isRecord(request) || typeof request.channel !== 'string') {
    throw new TypeError('GetDeliveryAddress: channel must be a string');
  }
  const address = await database.transaction((tx) =>
    contactAddressRepository.readDeliveryAddress(tx, id, request.channel),
  );
  return Object.freeze({ address });
}
