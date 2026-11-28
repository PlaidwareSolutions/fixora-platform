import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { exportRequestRepository } from '../../infrastructure/repositories/export-request-repository.js';
import {
  type CommandResult,
  type CommandRuntime,
  type SystemActor,
  assertSystemActor,
  audit,
  observe,
  readPathId,
} from './command-support.js';

/**
 * `EraseUserPersonalData` (FIX-ID-004 decision D11; ADR-0011 "Account deletion"; FD-14 statements
 * 2 and 3): the FIX-ID-001 erase operation behind a system-only command, with no route. It erases
 * the user's provider identity references, communication preferences, contact addresses and
 * profile, the HTTP idempotency records of those identities (FIX-ID-008, G-ID-008-1), and stamps
 * `erased_at`, in the caller's transaction, with one audit row naming the system actor; it keeps the
 * anonymous internal User id and every audit row, so audit history and events stay valid. It erases
 * only a `CLOSED` account: any other status is `unchanged` (the deletion event names only closed
 * users, so another status means the event is stale or forged). Idempotent: an erased or unknown user
 * is `unchanged`. Publishes no event: nothing consumes an erasure in Wave 1.
 */

/** D11: the registry keys of the system actors that may invoke `EraseUserPersonalData`. */
export const ERASE_USER_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  // FIX-ID-006 Part B: the ADR-0017 hard-delete pass replaced the check-then-act consumer
  'customer-identity.hard-delete',
]);

export interface EraseUserInput {
  readonly actor: SystemActor;
  readonly userId: string;
}

export interface ErasedUserDto {
  readonly user_id: string;
  /** `erased` when this call erased; otherwise why nothing was erased. */
  readonly result: 'erased' | 'already-erased' | 'not-found' | 'not-closed';
}

export function eraseUserPersonalData(
  runtime: CommandRuntime,
  tx: Transaction,
  input: EraseUserInput,
): Promise<CommandResult<ErasedUserDto>> {
  const userId = isRecord(input) && typeof input.userId === 'string' ? input.userId : undefined;
  return observe(
    runtime,
    {
      operation: 'EraseUserPersonalData',
      aggregateType: 'user',
      ...(userId === undefined ? {} : { aggregateId: userId }),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('EraseUserPersonalData: input must be an object');
      const actor = assertSystemActor(
        runtime,
        'EraseUser',
        ERASE_USER_SYSTEM_ACTOR_KEYS,
        input.actor,
      );
      const id = readPathId(input.userId, 'user_id');
      const unchanged = (result: ErasedUserDto['result']): CommandResult<ErasedUserDto> => ({
        outcome: 'unchanged',
        aggregateId: id,
        data: Object.freeze({ user_id: id, result }),
        event: null,
      });
      const account = await runtime.store.loadAccount(tx, id);
      if (account === undefined) return unchanged('not-found');
      if (account.user.status !== 'CLOSED') return unchanged('not-closed');
      const outcome = await runtime.store.erasePersonalData(tx, id);
      if (outcome !== 'erased') return unchanged(outcome);
      // G-ID-008-1: the HTTP idempotency records keep the caller's provider:subject and a fingerprint
      // of each request body (an address, for the contact-address PUT) for 30 days; they go with the
      // account, in this transaction, through the platform's own operation. The identity references
      // were read above, before the erase deleted them; only registration ever links one, so a CLOSED
      // account's list cannot grow in between.
      await runtime.store.forgetHttpRecordsOf(
        tx,
        account.identities.map(({ provider, subject }) => ({ provider, subject })),
      );
      // erasure dominates export: no export assembly continues for an erased user (security review);
      // the objects already written are removed by the export cleanup pass
      await exportRequestRepository.failOpenForUser(tx, { userId: id, at: runtime.clock() });
      await audit(runtime, tx, {
        actor: { type: 'system', id: actor.id },
        action: 'identity.user.erase',
        resource: { type: 'user', id },
        before: { erased: false },
        after: { erased: true },
      });
      return {
        outcome: 'changed',
        aggregateId: id,
        data: Object.freeze({ user_id: id, result: 'erased' as const }),
        event: null,
      };
    },
  );
}
