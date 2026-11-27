import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type ContactAddress,
  isContactAddressState,
  isContactChannel,
  isEmailAddress,
} from '../../domain/aggregates/contact-address.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import type { AuditSummary, Refused } from '../../domain/state-machines/transition.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { assertTransaction, assertUuid, onlyRow, write } from './sql.js';
import {
  actorRefusal,
  assertActor,
  assertNotErased,
  involvedUsers,
  lockUsersForChange,
  subjectRefusal,
} from './transition-support.js';

/**
 * The contact-address repository and runners (FIX-ID-008 plan decisions D-1, D-4, D-5, D-12, D-13)
 * over `identity.contact_addresses`. Every write takes the user-row lock `FOR NO KEY UPDATE` first
 * (as the preference runner does), so it serialises with another write for the same user and waits
 * for a racing erasure (`FOR UPDATE`), whose committed `erased_at` then refuses it. Statements bind
 * every value and log nothing; the address is a bound parameter only, never part of an error.
 */

interface ContactAddressRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly channel: string;
  readonly address: string;
  readonly state: string;
  readonly verified_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const COLUMNS =
  'id, user_id, channel, address, state, verified_at, version, created_at, updated_at';

export const SELECT_CONTACT_ADDRESSES_SQL = `SELECT ${COLUMNS} FROM identity.contact_addresses WHERE user_id = $1 ORDER BY channel`;
export const SELECT_CONTACT_ADDRESS_FOR_UPDATE_SQL = `SELECT ${COLUMNS} FROM identity.contact_addresses WHERE user_id = $1 AND channel = $2 FOR UPDATE`;
export const INSERT_CONTACT_ADDRESS_SQL = `INSERT INTO identity.contact_addresses (user_id, channel, address) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`;
export const REPLACE_CONTACT_ADDRESS_SQL = `UPDATE identity.contact_addresses SET address = $2, state = 'UNVERIFIED', verified_at = NULL, version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`;
export const VERIFY_CONTACT_ADDRESS_SQL = `UPDATE identity.contact_addresses SET state = 'VERIFIED', verified_at = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state = 'UNVERIFIED' RETURNING ${COLUMNS}`;
/**
 * D-5: the one statement of `GetDeliveryAddress`. A row answers only when it is `VERIFIED` and its
 * user is `ACTIVE` and not erased; every other case returns no row, so "no address" is one answer.
 */
export const SELECT_DELIVERY_ADDRESS_SQL =
  "SELECT c.address FROM identity.contact_addresses c JOIN identity.users u ON u.id = c.user_id WHERE c.user_id = $1 AND c.channel = $2 AND c.state = 'VERIFIED' AND c.verified_at IS NOT NULL AND u.status = 'ACTIVE' AND u.erased_at IS NULL";

function toContactAddress(row: ContactAddressRow): ContactAddress {
  return Object.freeze({
    id: row.id,
    userId: row.user_id,
    channel: row.channel,
    address: row.address,
    state: isContactAddressState(row.state) ? row.state : stateInvalid(),
    verifiedAt: row.verified_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** Ids, channel, state and version only: never the address (plan D-11). */
const summary = (address: ContactAddress | undefined): AuditSummary =>
  address === undefined
    ? Object.freeze({ channel: null, state: null, version: null })
    : Object.freeze({
        channel: address.channel,
        state: address.state,
        version: String(address.version),
      });

export type ContactAddressOutcome = 'created' | 'changed' | 'unchanged';

export type ContactAddressResult =
  | {
      readonly outcome: ContactAddressOutcome;
      readonly state: ContactAddress;
      readonly audit: { readonly before: AuditSummary; readonly after: AuditSummary };
    }
  | Refused;

export type VerifyContactAddressResult =
  | ContactAddressResult
  | { readonly outcome: 'not-current'; readonly state: ContactAddress | undefined };

export const contactAddressRepository = Object.freeze({
  /** The user's own rows, by channel. */
  async listForUser(tx: Transaction, userId: string): Promise<readonly ContactAddress[]> {
    assertTransaction(tx, 'ContactAddressRepository.listForUser');
    assertUuid(userId, 'ContactAddressRepository.listForUser', 'userId');
    const result = await tx.query<ContactAddressRow>(SELECT_CONTACT_ADDRESSES_SQL, [userId]);
    return Object.freeze(result.rows.map(toContactAddress));
  },

  /** D-5: the verified address of an `ACTIVE`, not erased user on the channel, or `null`. */
  async readDeliveryAddress(
    tx: Transaction,
    userId: string,
    channel: string,
  ): Promise<string | null> {
    assertTransaction(tx, 'ContactAddressRepository.readDeliveryAddress');
    assertUuid(userId, 'ContactAddressRepository.readDeliveryAddress', 'userId');
    if (!isContactChannel(channel)) return null;
    const result = await tx.query<QueryRow & { address: string }>(SELECT_DELIVERY_ADDRESS_SQL, [
      userId,
      channel,
    ]);
    return result.rows[0]?.address ?? null;
  },
});

async function lockAddress(
  tx: Transaction,
  userId: string,
  channel: string,
): Promise<ContactAddress | undefined> {
  const row = (
    await tx.query<ContactAddressRow>(SELECT_CONTACT_ADDRESS_FOR_UPDATE_SQL, [userId, channel])
  ).rows[0];
  return row === undefined ? undefined : toContactAddress(row);
}

function readInput(
  input: unknown,
  operation: string,
): {
  readonly actor: IdentityActor;
  readonly userId: string;
  readonly channel: string;
  readonly address: string;
} {
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const userId = assertUuid(input.userId, operation, 'input.userId');
  if (!isContactChannel(input.channel)) {
    throw new TypeError(`${operation}: input.channel must be a contact channel`);
  }
  // never the value: the address is personal data
  if (!isEmailAddress(input.address)) {
    throw new TypeError(`${operation}: input.address must be an email address`);
  }
  return { actor, userId, channel: input.channel, address: input.address };
}

/**
 * `SetContactAddress` (D-4, D-12, D-13): stores the address as `UNVERIFIED`, or replaces a different
 * one (which loses its verification); the same address again is `unchanged` and writes nothing. The
 * actor rule refuses an acting account that is not `ACTIVE` on its own account.
 */
export async function runSetContactAddress(
  tx: Transaction,
  input: {
    readonly actor: IdentityActor;
    readonly userId: string;
    readonly channel: string;
    readonly address: string;
  },
): Promise<ContactAddressResult> {
  const operation = 'SetContactAddress';
  assertTransaction(tx, operation);
  const { actor, userId, channel, address } = readInput(input, operation);
  const locked = await lockUsersForChange(tx, involvedUsers(actor, userId));
  assertNotErased(locked, userId);
  const refused = actorRefusal(locked, actor, operation, userId);
  if (refused !== undefined) return refused;
  const current = await lockAddress(tx, userId, channel);
  if (current === undefined) {
    const created = toContactAddress(
      onlyRow(
        await write<ContactAddressRow>(tx, INSERT_CONTACT_ADDRESS_SQL, [userId, channel, address]),
        operation,
      ),
    );
    return Object.freeze({
      outcome: 'created' as const,
      state: created,
      audit: Object.freeze({ before: summary(undefined), after: summary(created) }),
    });
  }
  if (current.address === address) {
    return Object.freeze({
      outcome: 'unchanged' as const,
      state: current,
      audit: Object.freeze({ before: summary(current), after: summary(current) }),
    });
  }
  const replaced = toContactAddress(
    onlyRow(
      await write<ContactAddressRow>(tx, REPLACE_CONTACT_ADDRESS_SQL, [current.id, address]),
      operation,
    ),
  );
  return Object.freeze({
    outcome: 'changed' as const,
    state: replaced,
    audit: Object.freeze({ before: summary(current), after: summary(replaced) }),
  });
}

/**
 * `VerifyContactAddress` (D-4): `UNVERIFIED -> VERIFIED` at `verifiedAt`, only when the stored
 * address is exactly the one the verifier proved; otherwise `not-current` and nothing is written (an
 * address changed after the proof stays unverified). Already verified: `unchanged`. The subject rule
 * refuses a `CLOSED` account.
 */
export async function runVerifyContactAddress(
  tx: Transaction,
  input: {
    readonly actor: IdentityActor;
    readonly userId: string;
    readonly channel: string;
    readonly address: string;
    readonly verifiedAt: Date;
  },
): Promise<VerifyContactAddressResult> {
  const operation = 'VerifyContactAddress';
  assertTransaction(tx, operation);
  const { actor, userId, channel, address } = readInput(input, operation);
  if (!(input.verifiedAt instanceof Date) || !Number.isFinite(input.verifiedAt.getTime())) {
    throw new TypeError(`${operation}: input.verifiedAt must be a valid Date`);
  }
  const locked = await lockUsersForChange(tx, involvedUsers(actor, userId));
  assertNotErased(locked, userId);
  const refused = subjectRefusal(locked, userId, operation);
  if (refused !== undefined) return refused;
  const current = await lockAddress(tx, userId, channel);
  if (current?.address !== address) {
    return Object.freeze({ outcome: 'not-current' as const, state: current });
  }
  if (current.state === 'VERIFIED') {
    return Object.freeze({
      outcome: 'unchanged' as const,
      state: current,
      audit: Object.freeze({ before: summary(current), after: summary(current) }),
    });
  }
  const verified = toContactAddress(
    onlyRow(
      await write<ContactAddressRow>(tx, VERIFY_CONTACT_ADDRESS_SQL, [
        current.id,
        input.verifiedAt.toISOString(),
      ]),
      operation,
    ),
  );
  return Object.freeze({
    outcome: 'changed' as const,
    state: verified,
    audit: Object.freeze({ before: summary(current), after: summary(verified) }),
  });
}
