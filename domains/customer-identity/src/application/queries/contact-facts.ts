import type { Database } from '@fixora/platform-database';

import { COMMUNICATION_TOPICS } from '../commands/communication-preference.js';
import { ACCOUNT_CONSENT_SCOPE } from '../commands/consents.js';
import { assertUserId } from './query-support.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import { consentLedgerRepository } from '../../infrastructure/repositories/consent-ledger-repository.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * `GetContactFacts` (amendment of 2026-11-25, FIX-ENG-002 plan D-5; Engagement invariants 1 and 2;
 * this domain's invariant 4): what Customer & Identity answers when Engagement asks, at decision time,
 * whether a notice may reach a person on a channel under a topic. Read from current data in one
 * transaction, nothing cached, for the Engagement `ContactFacts` port on the decision pool.
 *
 * Consent is this domain's to decide:
 * - topic `marketing`: the FD-14 marketing consent on the account scope, `GRANTED` only for an
 *   `ACTIVE` account and, on `in_app`, only with the permission to read its notifications
 *   (otherwise `UNDECIDED`), as for a transactional topic (FIX-ENG-007 hand-off H-4 item 2);
 * - a transactional topic of the vocabulary on channel `in_app`: `NOT_REQUIRED`, never `GRANTED`
 *   (OD-ENG-002-01, lead-adopted 2026-11-25: no consent record is required or claimed; FD-14 has
 *   none for transactional messages; counsel's M-1 item 5 may require one). It is answered only
 *   for an `ACTIVE` account (otherwise `NOT_GRANTED`) that holds the permission to read its
 *   notifications through its own role assignments (otherwise `UNDECIDED`), so a notice is never
 *   recorded delivered to someone who could never list it (review m4);
 * - any other topic or channel: `UNDECIDED` (counsel, OD-W7-12), which Engagement reads as refused.
 *
 * Preference is the stored choice for exactly that channel and topic, `NOT_SET` when none is stored
 * (the OD-W7-12 placeholder: "every preference defaults to off where it is not essential"). An
 * unknown or erased user is `NOT_GRANTED` and `NOT_SET`: nobody is told.
 */

export type ContactConsent = 'GRANTED' | 'NOT_GRANTED' | 'NOT_REQUIRED' | 'UNDECIDED';
export type ContactPreference = 'ENABLED' | 'DISABLED' | 'NOT_SET';

export interface ContactFactsDto {
  readonly consent: ContactConsent;
  readonly preference: ContactPreference;
}

/** The channel key an in-app notice is chosen under (the `0006` key grammar). */
export const IN_APP_CHANNEL_KEY = 'in_app';
/**
 * The channels that are switched on (FIX-HO-017 Part 2, plan D-14; G-HO-017-1 option A): the ONE
 * list of the channels on which this domain answers a basis for a transactional topic. Every other
 * channel is `UNDECIDED` here, so Engagement refuses it, and `GetCommunicationPreferences` states no
 * choice on it (acceptance criterion 3). Email stays off (OD-W7-03, OD-W7-15); the requirement that
 * switches a channel on changes this list, and with it both reads.
 */
export const SWITCHED_ON_CHANNELS: readonly string[] = Object.freeze([IN_APP_CHANNEL_KEY]);
const MARKETING_TOPIC = 'marketing';
/**
 * The permission an in-app notice is read through (Engagement's `notification.read`, seeded by the
 * `identity-engagement-permissions` migration): a permission key, never a role key (ADR-0012 R16).
 */
export const NOTIFICATION_READ_PERMISSION_KEY = 'notification.read';

export async function getContactFacts(
  database: Database,
  userId: string,
  request: { readonly channel: string; readonly topic: string },
): Promise<ContactFactsDto> {
  const id = assertUserId(userId, 'GetContactFacts');
  if (typeof request.channel !== 'string' || typeof request.topic !== 'string') {
    throw new TypeError('GetContactFacts: channel and topic must be strings');
  }
  return database.transaction(async (tx) => {
    const account = await userAccountRepository.loadAccount(tx, id);
    if (account?.user.erasedAt !== null) {
      return Object.freeze({ consent: 'NOT_GRANTED' as const, preference: 'NOT_SET' as const });
    }
    const stored = account.communicationPreferences.find(
      (p) => p.channel === request.channel && p.topic === request.topic,
    );
    const preference: ContactPreference =
      stored === undefined ? 'NOT_SET' : stored.enabled ? 'ENABLED' : 'DISABLED';
    let consent: ContactConsent;
    if (request.topic === MARKETING_TOPIC) {
      const status = await consentLedgerRepository.readEffectiveConsent(tx, {
        userId: id,
        consentType: MARKETING_TOPIC,
        scope: ACCOUNT_CONSENT_SCOPE,
        householdId: null,
      });
      if (status !== 'GRANTED' || account.user.status !== 'ACTIVE') consent = 'NOT_GRANTED';
      else if (request.channel !== IN_APP_CHANNEL_KEY) consent = 'GRANTED';
      else {
        // FIX-ENG-007 H-4 item 2: as for a transactional topic, never claimed for an in-app notice
        // its person could not list
        const permissions = await applicationRepository.listEffectivePermissionKeys(tx, id);
        consent = permissions.includes(NOTIFICATION_READ_PERMISSION_KEY) ? 'GRANTED' : 'UNDECIDED';
      }
    } else if (
      SWITCHED_ON_CHANNELS.includes(request.channel) &&
      COMMUNICATION_TOPICS.includes(request.topic)
    ) {
      if (account.user.status !== 'ACTIVE') consent = 'NOT_GRANTED';
      else {
        const permissions = await applicationRepository.listEffectivePermissionKeys(tx, id);
        consent = permissions.includes(NOTIFICATION_READ_PERMISSION_KEY)
          ? 'NOT_REQUIRED'
          : 'UNDECIDED';
      }
    } else {
      consent = 'UNDECIDED';
    }
    return Object.freeze({ consent, preference });
  });
}
