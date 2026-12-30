import type { Database, Transaction } from '@fixora/platform-database';

import { ACCOUNT_CONSENT_SCOPE } from '../commands/consents.js';
import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId } from './query-support.js';
import { CONSENT_TYPES, type EffectiveConsent } from '../../domain/aggregates/consent-ledger.js';
import { consentLedgerRepository } from '../../infrastructure/repositories/consent-ledger-repository.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * `GetEffectiveConsent` (FIX-ID-002 decision D11; FD-14 statement 1; AC-06): the effective status
 * of each FD-14 consent type on the user's account scope (`homeowner_account`, no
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

/** One ledger record as the person sees it: what was recorded, when, never anyone else's data. */
export interface ConsentHistoryDto {
  readonly history: readonly {
    readonly consent_type: string;
    readonly scope: string;
    /** `GRANTED` or `WITHDRAWN`. */
    readonly status: string;
    readonly policy_or_terms_version: string | null;
    readonly effective_at: string;
    readonly recorded_at: string;
  }[];
}

/**
 * `GetConsentHistory` (FIX-ID-006 Part A, plan D3): the append-only consent ledger of the acting
 * user, oldest first. Withdrawal never rewrites the past (invariant 3): the list shows every grant
 * and withdrawal. Permission `consent.read`.
 */
export async function getConsentHistory(
  database: Database,
  userId: string,
): Promise<ConsentHistoryDto> {
  const id = assertUserId(userId, 'GetConsentHistory');
  return database.transaction(async (tx) => {
    const records = await consentLedgerRepository.listConsents(tx, id);
    return Object.freeze({
      history: Object.freeze(
        records.map((record) =>
          Object.freeze({
            consent_type: record.consentType,
            scope: record.scope,
            status: record.status,
            policy_or_terms_version: record.policyOrTermsVersion,
            effective_at: record.effectiveAt.toISOString(),
            recorded_at: record.recordedAt.toISOString(),
          }),
        ),
      ),
    });
  });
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

/** The `voice_input` consent as its own person sees it (FIX-ID-010 D-8). */
export interface VoiceInputConsentDto {
  /** Whether it can be granted at all: only while a wording is current. */
  readonly offered: boolean;
  /** The wording a grant has to name, or `null` while it is not offered. */
  readonly current_version: string | null;
  /** `OUTDATED` is a grant of another wording than the current one; it opens nothing. */
  readonly status: 'NOT_GRANTED' | 'GRANTED' | 'WITHDRAWN' | 'OUTDATED';
}

const readVoiceInput = (tx: Transaction, userId: string): Promise<EffectiveConsent> =>
  consentLedgerRepository.readEffectiveConsentRecord(tx, {
    userId,
    consentType: 'voice_input',
    scope: ACCOUNT_CONSENT_SCOPE,
    householdId: null,
  });

/** A grant counts only for the wording that is current now; with none current, no grant counts. */
function voiceInputStatus(
  consent: EffectiveConsent,
  currentVersion: string | undefined,
): VoiceInputConsentDto['status'] {
  if (consent.status !== 'GRANTED') return consent.status;
  return currentVersion !== undefined && consent.policyOrTermsVersion === currentVersion
    ? 'GRANTED'
    : 'OUTDATED';
}

/** `GetVoiceInputConsent` (FIX-ID-010 D-8): the acting user's own. Permission `consent.read`. */
export async function getVoiceInputConsent(
  database: Database,
  userId: string,
  currentVersion: string | undefined,
): Promise<VoiceInputConsentDto> {
  const id = assertUserId(userId, 'GetVoiceInputConsent');
  const consent = await database.transaction((tx) => readVoiceInput(tx, id));
  return Object.freeze({
    offered: currentVersion !== undefined,
    current_version: currentVersion ?? null,
    status: voiceInputStatus(consent, currentVersion),
  });
}

/**
 * `MayUseVoiceInput` (FIX-ID-010 D-7): may this person's speech be sent now? Read from current data
 * at every call, never cached. Yes only for an `ACTIVE`, not erased account whose latest
 * `voice_input` record is a grant of the current wording. A failed read rejects; the caller treats a
 * rejection as no.
 */
export async function mayUseVoiceInput(
  database: Database,
  userId: string,
  currentVersion: string | undefined,
): Promise<boolean> {
  const id = assertUserId(userId, 'MayUseVoiceInput');
  return database.transaction(async (tx) => {
    const account = await userAccountRepository.loadAccount(tx, id);
    if (account?.user.erasedAt !== null || account.user.status !== 'ACTIVE') return false;
    return voiceInputStatus(await readVoiceInput(tx, id), currentVersion) === 'GRANTED';
  });
}
