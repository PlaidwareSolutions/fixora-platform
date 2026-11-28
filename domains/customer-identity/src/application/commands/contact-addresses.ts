import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type ContactAddress,
  type ContactAddressState,
  isContactChannel,
  isEmailAddress,
} from '../../domain/aggregates/contact-address.js';
import {
  type CommandResult,
  type CommandRuntime,
  type SystemActor,
  type UserActor,
  assertSystemActor,
  assertUserActor,
  audit,
  iso,
  observe,
  readBody,
  readPathId,
  requestInvalid,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';

/**
 * The contact-address commands (FIX-ID-008 plan decisions D-4, D-6, D-7, D-11 to D-13):
 *
 * - `SetContactAddress`: the acting user stores or replaces their own address on a channel (email
 *   only, OD-W7-03 option B). A new or changed address is `UNVERIFIED`; the same address again is
 *   `unchanged` (no audit row, no version change). The DTO carries **no address**: the HTTP pipeline
 *   stores the response as the idempotency record for 30 days, outside export and erasure (D-6).
 * - `VerifyContactAddress`: a registered system actor records that it proved an address; the stored
 *   address must be exactly the proven one (otherwise `not-current`, nothing written). No production
 *   actor may call it until OD-ID-008-01 names a verifier (`VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS`
 *   is empty), so no address is verified in any deployed environment. No route.
 *
 * Neither publishes an event (D-7): Engagement reads the address at delivery time and keeps no copy.
 * Audit rows and log lines name the user and the row by id, with channel, state and version, never
 * the address; a refusal names the field, never its value (D-11).
 */

export const CONTACT_ADDRESS_SET = declareIdentityPermission({
  key: 'contact-address.set',
  description: "Set one's own contact address for a delivery channel (SetContactAddress).",
});

/**
 * D-4: the registry keys of the system actors that may invoke `VerifyContactAddress`. Empty until the
 * requirement that answers OD-ID-008-01 (the sign-in provider's verified email through an ADR-0014
 * amendment, or an email code through FIX-ENG-006) adds its key here and to the registry.
 */
export const VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([]);

/** What a set or verify answers: never the address. */
export interface ContactAddressStateDto {
  readonly channel: string;
  readonly state: ContactAddressState;
  readonly verified_at: string | null;
  readonly version: number;
  readonly updated_at: string;
}

export interface SetContactAddressInput {
  readonly actor: UserActor;
  readonly channel: string;
  /** `{ address }`. */
  readonly body: unknown;
}

export interface VerifyContactAddressInput {
  readonly actor: SystemActor;
  readonly userId: string;
  readonly channel: string;
  /** The address the verifier proved. */
  readonly address: string;
}

export interface VerifiedContactAddressDto {
  readonly user_id: string;
  /** `verified` when this call verified; otherwise why nothing was written. */
  readonly result: 'verified' | 'already-verified' | 'not-current';
}

const stateDto = (address: ContactAddress): ContactAddressStateDto =>
  Object.freeze({
    channel: address.channel,
    state: address.state,
    verified_at: address.verifiedAt === null ? null : iso(address.verifiedAt),
    version: address.version,
    updated_at: iso(address.updatedAt),
  });

export function setContactAddress(
  runtime: CommandRuntime,
  tx: Transaction,
  input: SetContactAddressInput,
): Promise<CommandResult<ContactAddressStateDto>> {
  return observe(
    runtime,
    { operation: 'SetContactAddress', aggregateType: 'contact_address' },
    async () => {
      if (!isRecord(input)) throw new TypeError('SetContactAddress: input must be an object');
      const actor = assertUserActor(input.actor, 'SetContactAddress');
      const body = readBody(input.body, ['address']);
      const invalid: string[] = [];
      if (!isContactChannel(input.channel)) invalid.push('channel');
      if (!isEmailAddress(body.address)) invalid.push('address');
      if (invalid.length > 0) throw requestInvalid(invalid);
      const result = await runtime.store.runSetContactAddress(tx, {
        actor,
        userId: actor.userId,
        channel: input.channel,
        address: body.address as string,
      });
      if (result.outcome === 'refused') throw result.error;
      const data = stateDto(result.state);
      if (result.outcome === 'unchanged') {
        return { outcome: 'unchanged', aggregateId: result.state.id, data, event: null };
      }
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.contact_address.set',
        resource: { type: 'contact_address', id: result.state.id },
        before: { ...result.audit.before },
        after: { ...result.audit.after },
      });
      return { outcome: result.outcome, aggregateId: result.state.id, data, event: null };
    },
  );
}

export function verifyContactAddress(
  runtime: CommandRuntime,
  tx: Transaction,
  input: VerifyContactAddressInput,
): Promise<CommandResult<VerifiedContactAddressDto>> {
  const userId = isRecord(input) && typeof input.userId === 'string' ? input.userId : undefined;
  return observe(
    runtime,
    {
      operation: 'VerifyContactAddress',
      aggregateType: 'contact_address',
      ...(userId === undefined ? {} : { aggregateId: userId }),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('VerifyContactAddress: input must be an object');
      const actor = assertSystemActor(
        runtime,
        'VerifyContactAddress',
        VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS,
        input.actor,
      );
      const id = readPathId(input.userId, 'user_id');
      const invalid: string[] = [];
      if (!isContactChannel(input.channel)) invalid.push('channel');
      if (!isEmailAddress(input.address)) invalid.push('address');
      if (invalid.length > 0) throw requestInvalid(invalid);
      const result = await runtime.store.runVerifyContactAddress(tx, {
        actor: { type: 'system' },
        userId: id,
        channel: input.channel,
        address: input.address,
        verifiedAt: runtime.clock(),
      });
      if (result.outcome === 'refused') throw result.error;
      if (result.outcome === 'not-current' || result.outcome === 'unchanged') {
        return {
          outcome: 'unchanged',
          aggregateId: result.state?.id ?? id,
          data: Object.freeze<VerifiedContactAddressDto>({
            user_id: id,
            result: result.outcome === 'unchanged' ? 'already-verified' : 'not-current',
          }),
          event: null,
        };
      }
      await audit(runtime, tx, {
        actor: { type: 'system', id: actor.id },
        action: 'identity.contact_address.verify',
        resource: { type: 'contact_address', id: result.state.id },
        before: { ...result.audit.before },
        after: { ...result.audit.after },
      });
      return {
        outcome: 'changed',
        aggregateId: result.state.id,
        data: Object.freeze<VerifiedContactAddressDto>({ user_id: id, result: 'verified' }),
        event: null,
      };
    },
  );
}
