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
 * key grammar with no closed vocabulary; the topic is closed to `marketing`, the only topic any
 * source gives a meaning (FIX-ID-003 D7), so no promotional topic can broaden legal consent. Any
 * other topic is refused with `IDENTITY_REQUEST_INVALID` until the Engagement requirement declares
 * the vocabulary (follow-up IDN2-F2). Enabling needs effective marketing consent (the runner).
 */

/** D11: the topics a preference may name in Wave 1. */
export const COMMUNICATION_TOPICS: readonly string[] = Object.freeze(['marketing']);

export const COMMUNICATION_PREFERENCE_UPDATE = declareIdentityPermission({
  key: 'communication-preference.update',
  description: "Set one of one's own communication preferences (UpdateCommunicationPreference).",
});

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
      const invalid: string[] = [];
      if (!isSnakeKey(input.channel)) invalid.push('channel');
      if (typeof input.topic !== 'string' || !COMMUNICATION_TOPICS.includes(input.topic)) {
        invalid.push('topic');
      }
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
