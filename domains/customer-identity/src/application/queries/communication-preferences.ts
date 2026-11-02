import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId } from './query-support.js';
import { IDENTITY_USER_NOT_FOUND } from '../../domain/errors/identity-errors.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * `GetCommunicationPreferences` (FIX-ID-002 decision D11): the acting user's stored channel and
 * topic choices, by channel then topic in bytewise order. An erased user has none.
 */

export const COMMUNICATION_PREFERENCE_READ = declareIdentityPermission({
  key: 'communication-preference.read',
  description: "Read one's own communication preferences (GetCommunicationPreferences).",
});

export interface CommunicationPreferencesDto {
  readonly preferences: readonly {
    readonly channel: string;
    readonly topic: string;
    readonly enabled: boolean;
  }[];
}

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export async function getCommunicationPreferences(
  database: Database,
  userId: string,
): Promise<CommunicationPreferencesDto> {
  const id = assertUserId(userId, 'GetCommunicationPreferences');
  const account = await database.transaction((tx) => userAccountRepository.loadAccount(tx, id));
  if (account === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
  const preferences = account.communicationPreferences
    .map((preference) =>
      Object.freeze({
        channel: preference.channel,
        topic: preference.topic,
        enabled: preference.enabled,
      }),
    )
    .sort((a, b) => byCodePoint(a.channel, b.channel) || byCodePoint(a.topic, b.topic));
  return Object.freeze({ preferences: Object.freeze(preferences) });
}
