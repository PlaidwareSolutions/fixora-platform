import type { Database } from '@fixora/platform-database';

import { ACCOUNT_CONSENT_SCOPE } from '../commands/consents.js';
import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId } from './query-support.js';
import { CONSENT_TYPES } from '../../domain/aggregates/consent-ledger.js';
import { consentLedgerRepository } from '../../infrastructure/repositories/consent-ledger-repository.js';

/**
 * `GetEffectiveConsent` (FIX-ID-002 decision D11; FD-14 statement 1; AC-06): the effective status
 * of each of the five consent types on the user's account scope (`homeowner_account`, no
 * household), derived from the latest record of each key (invariant 3) and read from current data,
 * so a grant or withdrawal shows at once. A type with no record is `NOT_GRANTED` (fail closed).
 */

export const CONSENT_READ = declareIdentityPermission({
  key: 'consent.read',
  description: "Read the effective status of one's own consents (GetEffectiveConsent).",
});

export interface EffectiveConsentDto {
  readonly consents: readonly {
    readonly consent_type: string;
    readonly scope: string;
    /** `GRANTED`, `WITHDRAWN` or `NOT_GRANTED`. */
    readonly status: string;
  }[];
}

export async function getEffectiveConsent(
  database: Database,
  userId: string,
): Promise<EffectiveConsentDto> {
  const id = assertUserId(userId, 'GetEffectiveConsent');
  return database.transaction(async (tx) => {
    const consents = [];
    for (const consentType of CONSENT_TYPES) {
      const status = await consentLedgerRepository.readEffectiveConsent(tx, {
        userId: id,
        consentType,
        scope: ACCOUNT_CONSENT_SCOPE,
        householdId: null,
      });
      consents.push(
        Object.freeze({ consent_type: consentType, scope: ACCOUNT_CONSENT_SCOPE, status }),
      );
    }
    return Object.freeze({ consents: Object.freeze(consents) });
  });
}
