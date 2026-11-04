import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  observe,
  readBody,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `CreateHousehold` (FIX-ID-002 decision D7; ADR-0012 R13, R20; AC-08): a separate call after
 * registration, through the `runCreateHousehold` runner, so a pending, suspended or closed account
 * is refused by the FIX-ID-003 actor rule and a concurrent closure of the creator cannot leave a
 * `CLOSED` owner. The creator becomes the first member with the household role `owner`. The body
 * is empty: a household holds no other field in Wave 1.
 */

export const HOUSEHOLD_CREATE = declareIdentityPermission({
  key: 'household.create',
  description: 'Create a household with oneself as its first owner (CreateHousehold).',
});

export interface CreateHouseholdCommandInput {
  readonly actor: UserActor;
  readonly body?: unknown;
}

export interface CreatedHouseholdDto {
  readonly household_id: string;
  readonly version: number;
  readonly household_member_id: string;
  /** The creator's household role, an opaque string to clients (ADR-0012 R10). */
  readonly household_role: string;
}

export function createHousehold(
  runtime: CommandRuntime,
  tx: Transaction,
  input: CreateHouseholdCommandInput,
): Promise<CommandResult<CreatedHouseholdDto>> {
  return observe(
    runtime,
    { operation: 'CreateHousehold', aggregateType: 'household' },
    async () => {
      if (!isRecord(input)) throw new TypeError('CreateHousehold: input must be an object');
      const actor = assertUserActor(input.actor, 'CreateHousehold');
      readBody(input.body, []);
      const result = await runtime.store.runCreateHousehold(tx, { actor });
      if (result.outcome === 'refused') throw result.error;
      const { household, membershipId, householdRole } = result.state;
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.household.create',
        resource: { type: 'household', id: household.id },
        before: { ...result.audit.before },
        after: { ...result.audit.after },
      });
      const data: CreatedHouseholdDto = Object.freeze({
        household_id: household.id,
        version: household.version,
        household_member_id: membershipId,
        household_role: householdRole,
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'created',
          aggregateId: household.id,
          data,
          event: {
            eventType: 'HOUSEHOLD_CREATED',
            aggregateType: 'household',
            aggregateId: household.id,
            facts: {
              household_id: household.id,
              created_by_user_id: actor.userId,
              household_member_id: membershipId,
              household_role: householdRole,
            },
          },
        },
      );
    },
  );
}
