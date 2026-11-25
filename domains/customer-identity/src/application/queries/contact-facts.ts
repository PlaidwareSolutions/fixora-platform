import type { Database } from '@fixora/platform-database';

import { ACCOUNT_CONSENT_SCOPE } from '../commands/consents.js';
import { assertUserId } from './query-support.js';
import { consentLedgerRepository } from '../../infrastructure/repositories/consent-ledger-repository.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * `GetContactFacts` (amendment of 2026-11-25, FIX-ENG-002 plan D-5; Engagement invariants 1 and 2;
 * this domain's invariant 4): what Customer & Identity answers when Engagement asks, at decision time,
 * whether a notice may reach a person on a channel under a topic. Read from current data in one
 * transaction, nothing cached, for the Engagement `ContactFacts` port on the decision pool.
 *
 * Consent is this domain's to decide:
 * - topic `marketing`: the FD-14 marketing consent on the account scope (granted or not);
 * - any other topic on channel `in_app`: the basis is an `ACTIVE` account. No FD-14 consent type
 *   covers transactional messaging (OD-W7-12 question (v) asks counsel whether one is needed); the
 *   OD-W7-12 placeholder is "in-app only for real people", so an active account may be told in the
 *   app and nobody else is (registered OD-ENG-002-01 until counsel answers);
 * - any other channel: `UNDECIDED` (counsel, OD-W7-12), which Engagement reads as refused.
 *
 * Preference is the stored choice for exactly that channel and topic, `NOT_SET` when none is stored
 * (the OD-W7-12 placeholder: "every preference defaults to off where it is not essential"). An
 * unknown or erased user is `NOT_GRANTED` and `NOT_SET`: nobody is told.
 */

export type ContactConsent = 'GRANTED' | 'NOT_GRANTED' | 'UNDECIDED';
export type ContactPreference = 'ENABLED' | 'DISABLED' | 'NOT_SET';

export interface ContactFactsDto {
  readonly consent: ContactConsent;
  readonly preference: ContactPreference;
}

/** The channel key an in-app notice is chosen under (the `0006` key grammar). */
export const IN_APP_CHANNEL_KEY = 'in_app';
const MARKETING_TOPIC = 'marketing';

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
      consent = status === 'GRANTED' ? 'GRANTED' : 'NOT_GRANTED';
    } else if (request.channel === IN_APP_CHANNEL_KEY) {
      consent = account.user.status === 'ACTIVE' ? 'GRANTED' : 'NOT_GRANTED';
    } else {
      consent = 'UNDECIDED';
    }
    return Object.freeze({ consent, preference });
  });
}
