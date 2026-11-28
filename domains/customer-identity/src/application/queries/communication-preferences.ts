import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  COMMUNICATION_PREFERENCE_UPDATE,
  COMMUNICATION_TOPICS,
  invalidPreferenceKey,
} from '../commands/communication-preference.js';
import { declareIdentityPermission } from '../commands/permission.js';
import { ownAccountGrant } from './authorizer.js';
import { SWITCHED_ON_CHANNELS } from './contact-facts.js';
import { assertUserId } from './query-support.js';
import { IDENTITY_USER_NOT_FOUND } from '../../domain/errors/identity-errors.js';
import { authorizationRepository } from '../../infrastructure/repositories/authorization-repository.js';
import { preferenceChangeRefusal } from '../../infrastructure/repositories/consent-transitions.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * `GetCommunicationPreferences` (FIX-ID-002 decision D11): the acting user's stored channel and
 * topic choices, by channel then topic in bytewise order. An erased user has none.
 *
 * FIX-HO-017 Part 2 (plan D-13 to D-16; G-HO-017-1 option A, lead-adopted 2026-11-27): `choices`
 * states what the person may set, so no client holds a channel or topic list. One choice per
 * switched-on channel (`SWITCHED_ON_CHANNELS`, the list `GetContactFacts` answers on) and per topic of
 * the command's vocabulary (`COMMUNICATION_TOPICS`), by channel then topic. `enabled` is the stored
 * value, `false` when none is stored (the OD-W7-12 placeholder). `can_enable` is whether
 * `UpdateCommunicationPreference` with `enabled: true` would be accepted now, by the command's own
 * steps in its order: the route's permission (the Authorizer's own rule), the command's input rule, the erasure check, then the
 * runner's guards through the same `preferenceChangeRefusal` the runner calls. Read without the
 * user-row lock; the command decides again under it. Nothing here claims a topic cannot be switched
 * off (OD-ENG-002-02 placeholder A).
 */

export const COMMUNICATION_PREFERENCE_READ = declareIdentityPermission({
  key: 'communication-preference.read',
  description: "Read one's own communication preferences (GetCommunicationPreferences).",
});

export interface CommunicationPreferenceChoiceDto {
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
  readonly can_enable: boolean;
}

export interface CommunicationPreferencesDto {
  readonly preferences: readonly {
    readonly channel: string;
    readonly topic: string;
    readonly enabled: boolean;
  }[];
  readonly choices: readonly CommunicationPreferenceChoiceDto[];
}

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export async function getCommunicationPreferences(
  database: Database,
  userId: string,
): Promise<CommunicationPreferencesDto> {
  const id = assertUserId(userId, 'GetCommunicationPreferences');
  return database.transaction(async (tx) => {
    const account = await userAccountRepository.loadAccount(tx, id);
    if (account === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
    const stored = account.communicationPreferences;
    const preferences = stored
      .map((preference) =>
        Object.freeze({
          channel: preference.channel,
          topic: preference.topic,
          enabled: preference.enabled,
        }),
      )
      .sort((a, b) => byCodePoint(a.channel, b.channel) || byCodePoint(a.topic, b.topic));
    // step 1, the route's authorization, by the Authorizer's own rule for a key with no resource
    // type on the user's own id (`ownAccountGrant`: a platform-scope role only, never a household
    // role); its account-status rules are narrower than step 4's
    const permission = await authorizationRepository.findPermission(
      tx,
      COMMUNICATION_PREFERENCE_UPDATE.permission.key,
    );
    const permitted =
      permission !== undefined &&
      permission.resourceType === null &&
      (await ownAccountGrant(tx, id, permission)) !== undefined;
    const user = account.user;
    const locked = Object.freeze([
      Object.freeze({
        id: user.id,
        status: user.status,
        erased: user.erasedAt !== null,
        version: user.version,
      }),
    ]);
    const actor = Object.freeze({ type: 'user' as const, userId: id });
    const channels = [...SWITCHED_ON_CHANNELS].sort(byCodePoint);
    const topics = [...COMMUNICATION_TOPICS].sort(byCodePoint);
    const choices: CommunicationPreferenceChoiceDto[] = [];
    for (const channel of channels) {
      for (const topic of topics) {
        const enabled =
          stored.find((p) => p.channel === channel && p.topic === topic)?.enabled ?? false;
        let canEnable =
          permitted && invalidPreferenceKey(channel, topic).length === 0 && user.erasedAt === null;
        if (canEnable) {
          const choice = { channel, topic, enabled: true };
          canEnable = (await preferenceChangeRefusal(tx, locked, actor, id, choice)) === undefined;
        }
        choices.push(Object.freeze({ channel, topic, enabled, can_enable: canEnable }));
      }
    }
    return Object.freeze({
      preferences: Object.freeze(preferences),
      choices: Object.freeze(choices),
    });
  });
}
