import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isSnakeKey } from '../../domain/value-objects/identifiers.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  observe,
  readBody,
  requestInvalid,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `UpdateCommunicationPreference` (FIX-ID-002 decision D11; invariant 4; reading R-1): sets one
 * channel and topic of the acting user to `enabled` or not. The channel is a token in the `0006`
 * key grammar with no closed vocabulary; the topic is closed to the vocabulary below, so no
 * promotional topic can broaden legal consent. Any other topic is refused with
 * `IDENTITY_REQUEST_INVALID`. Enabling a `marketing` preference needs effective marketing consent
 * (the runner and the `0012` guard); the transactional topics need none to be switched on.
 */

/**
 * The topics a preference may name. D11 (Wave 1): `marketing`, the only topic any source then gave a
 * meaning (FIX-ID-003 D7). Follow-up IDN2-F2, closed by FIX-ENG-002 (plan D-19; OD-W7-18 option A,
 * lead-adopted in round 19): `service_updates` (the homeowner's service notices) and
 * `account_notices` (the account notice that a data copy is ready). Both are transactional, not
 * marketing: the `0012` marketing-consent guard does not apply to them. OD-W7-18 A's "not
 * switch-off-able while a job is open" is not enforced (OD-ENG-002-02): every topic can be switched
 * off, the fail-closed direction.
 */
export const COMMUNICATION_TOPICS: readonly string[] = Object.freeze([
  'marketing',
  'service_updates',
  'account_notices',
]);

export const COMMUNICATION_PREFERENCE_UPDATE = declareIdentityPermission({
  key: 'communication-preference.update',
  description: "Set one of one's own communication preferences (UpdateCommunicationPreference).",
});

/**
 * The command's input rule for the choice it names (FIX-HO-017 Part 2, plan D-16 step 2): the fields
 * that make a channel and topic invalid, empty when the command accepts them. The query that states
 * `can_enable` asks this same rule.
 */
export function invalidPreferenceKey(channel: unknown, topic: unknown): string[] {
  const invalid: string[] = [];
  if (!isSnakeKey(channel)) invalid.push('channel');
  if (typeof topic !== 'string' || !COMMUNICATION_TOPICS.includes(topic)) invalid.push('topic');
  return invalid;
}

export interface UpdateCommunicationPreferenceInput {
  readonly actor: UserActor;
  readonly channel: string;
  readonly topic: string;
  /** `{ enabled }`. */
  readonly body: unknown;
}

export interface CommunicationPreferenceDto {
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
}

export function updateCommunicationPreference(
  runtime: CommandRuntime,
  tx: Transaction,
  input: UpdateCommunicationPreferenceInput,
): Promise<CommandResult<CommunicationPreferenceDto>> {
  return observe(
    runtime,
    { operation: 'UpdateCommunicationPreference', aggregateType: 'communication_preference' },
    async () => {
      if (!isRecord(input)) {
        throw new TypeError('UpdateCommunicationPreference: input must be an object');
      }
      const actor = assertUserActor(input.actor, 'UpdateCommunicationPreference');
      const body = readBody(input.body, ['enabled']);
      const invalid = invalidPreferenceKey(input.channel, input.topic);
      if (typeof body.enabled !== 'boolean') invalid.push('enabled');
      if (invalid.length > 0) throw requestInvalid(invalid);
      const result = await runtime.store.runSetCommunicationPreference(tx, {
        actor,
        userId: actor.userId,
        channel: input.channel,
        topic: input.topic,
        enabled: body.enabled as boolean,
      });
      if (result.outcome === 'refused') throw result.error;
      const preference = result.state;
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.communication_preference.update',
        resource: { type: 'communication_preference', id: preference.id },
        before: { ...result.audit.before },
        after: { ...result.audit.after },
      });
      const data: CommunicationPreferenceDto = Object.freeze({
        channel: preference.channel,
        topic: preference.topic,
        enabled: preference.enabled,
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'changed',
          aggregateId: preference.id,
          data,
          event: {
            eventType: 'COMMUNICATION_PREFERENCE_CHANGED',
            aggregateType: 'communication_preference',
            aggregateId: preference.id,
            facts: { ...data, user_id: actor.userId },
          },
        },
      );
    },
  );
}
