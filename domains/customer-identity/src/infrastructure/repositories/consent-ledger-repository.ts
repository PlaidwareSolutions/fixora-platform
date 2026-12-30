import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type {
  ConsentKey,
  ConsentLedgerRepository,
  ConsentRecord,
  ConsentStatus,
  ConsentType,
  EffectiveConsent,
  EffectiveConsentStatus,
  NewConsentRecord,
  NewTermsAcceptance,
  TermsAcceptance,
} from '../../domain/aggregates/consent-ledger.js';
import {
  effectiveConsentRecord,
  isConsentScope,
  isConsentStatus,
  isConsentType,
} from '../../domain/aggregates/consent-ledger.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { isSnakeKey, isUuid, isVersionIdentifier } from '../../domain/value-objects/identifiers.js';
import { assertTransaction, assertUuid, onlyRow, write } from './sql.js';

/**
 * The Consent ledger repository (FIX-ID-001, decisions D5, D6 and D8) over `identity.consents`
 * and `identity.terms_acceptances`. It appends and reads only; the database refuses `UPDATE`,
 * `DELETE` and `TRUNCATE` on both tables. See `ConsentLedgerRepository`.
 */

export interface ConsentRow extends QueryRow {
  readonly id: string;
  readonly seq: string;
  readonly user_id: string;
  readonly consent_type: ConsentType;
  readonly scope: string;
  readonly household_id: string | null;
  readonly status: ConsentStatus;
  readonly policy_or_terms_version: string | null;
  readonly effective_at: Date;
  readonly recorded_at: Date;
}

interface TermsRow extends QueryRow {
  readonly id: string;
  readonly seq: string;
  readonly user_id: string;
  readonly document_type: string;
  readonly terms_version: string;
  readonly accepted_at: Date;
  readonly recorded_at: Date;
}

const CONSENT_COLUMNS =
  'id, seq::text AS seq, user_id, consent_type, scope, household_id, status, policy_or_terms_version, effective_at, recorded_at';
const TERMS_COLUMNS =
  'id, seq::text AS seq, user_id, document_type, terms_version, accepted_at, recorded_at';

// The select lists return `seq` as text under the name `seq`, and an unqualified ORDER BY name binds
// to an output column first, so every ORDER BY names the table column (`consents.seq`): ordering by
// the text alias puts seq 10 before seq 9 (found by FIX-ID-003).

export const INSERT_CONSENT_SQL = `INSERT INTO identity.consents (user_id, consent_type, scope, household_id, status, policy_or_terms_version, effective_at) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, now())) RETURNING ${CONSENT_COLUMNS}`;
export const SELECT_LATEST_CONSENT_SQL = `SELECT ${CONSENT_COLUMNS} FROM identity.consents WHERE user_id = $1 AND consent_type = $2 AND scope = $3 AND household_id IS NOT DISTINCT FROM $4 ORDER BY consents.seq DESC LIMIT 1`;
export const SELECT_CONSENTS_SQL = `SELECT ${CONSENT_COLUMNS} FROM identity.consents WHERE user_id = $1 ORDER BY consents.seq`;
export const INSERT_TERMS_SQL = `INSERT INTO identity.terms_acceptances (user_id, document_type, terms_version, accepted_at) VALUES ($1, $2, $3, COALESCE($4, now())) RETURNING ${TERMS_COLUMNS}`;
export const SELECT_TERMS_SQL = `SELECT ${TERMS_COLUMNS} FROM identity.terms_acceptances WHERE user_id = $1 ORDER BY terms_acceptances.seq`;

/** D10: an unknown loaded consent type or status fails closed with `IDENTITY_STATE_INVALID`. */
export function toConsent(row: ConsentRow): ConsentRecord {
  return Object.freeze({
    id: row.id,
    seq: row.seq,
    userId: row.user_id,
    consentType: isConsentType(row.consent_type) ? row.consent_type : stateInvalid(),
    scope: row.scope,
    householdId: row.household_id,
    status: isConsentStatus(row.status) ? row.status : stateInvalid(),
    policyOrTermsVersion: row.policy_or_terms_version,
    effectiveAt: row.effective_at,
    recordedAt: row.recorded_at,
  });
}

function toTerms(row: TermsRow): TermsAcceptance {
  return Object.freeze({
    id: row.id,
    seq: row.seq,
    userId: row.user_id,
    documentType: row.document_type,
    termsVersion: row.terms_version,
    acceptedAt: row.accepted_at,
    recordedAt: row.recorded_at,
  });
}

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function assertKey(value: unknown, operation: string): ConsentKey {
  if (
    !isRecord(value) ||
    !isUuid(value.userId) ||
    !isConsentType(value.consentType) ||
    !isConsentScope(value.scope) ||
    !(value.householdId === null || isUuid(value.householdId))
  ) {
    throw new TypeError(
      `${operation}: the consent key must be a uuid userId, one of the FD-14 consent types, a scope identifier and a uuid or null householdId`,
    );
  }
  return {
    userId: value.userId,
    consentType: value.consentType,
    scope: value.scope,
    householdId: value.householdId,
  };
}

export const consentLedgerRepository: ConsentLedgerRepository = Object.freeze({
  async appendConsent(tx: Transaction, input: NewConsentRecord): Promise<ConsentRecord> {
    const operation = 'appendConsent';
    assertTransaction(tx, operation);
    const key = assertKey(input, operation);
    if (!isConsentStatus(input.status)) {
      throw new TypeError(`${operation}: input.status must be GRANTED or WITHDRAWN`);
    }
    const version = input.policyOrTermsVersion ?? null;
    if (version !== null && !isVersionIdentifier(version)) {
      throw new TypeError(
        `${operation}: input.policyOrTermsVersion must be a version identifier of at most 64 characters`,
      );
    }
    const effectiveAt = input.effectiveAt ?? null;
    if (effectiveAt !== null && !isValidDate(effectiveAt)) {
      throw new TypeError(`${operation}: input.effectiveAt must be a valid Date when given`);
    }
    const result = await write<ConsentRow>(tx, INSERT_CONSENT_SQL, [
      key.userId,
      key.consentType,
      key.scope,
      key.householdId,
      input.status,
      version,
      effectiveAt,
    ]);
    return toConsent(onlyRow(result, operation));
  },

  async readEffectiveConsent(tx: Transaction, key: ConsentKey): Promise<EffectiveConsentStatus> {
    return (await consentLedgerRepository.readEffectiveConsentRecord(tx, key)).status;
  },

  async readEffectiveConsentRecord(tx: Transaction, key: ConsentKey): Promise<EffectiveConsent> {
    const operation = 'readEffectiveConsent';
    assertTransaction(tx, operation);
    const valid = assertKey(key, operation);
    const result = await tx.query<ConsentRow>(SELECT_LATEST_CONSENT_SQL, [
      valid.userId,
      valid.consentType,
      valid.scope,
      valid.householdId,
    ]);
    return effectiveConsentRecord(result.rows.map(toConsent), valid);
  },

  async listConsents(tx: Transaction, userId: string): Promise<readonly ConsentRecord[]> {
    assertTransaction(tx, 'listConsents');
    assertUuid(userId, 'listConsents', 'userId');
    const result = await tx.query<ConsentRow>(SELECT_CONSENTS_SQL, [userId]);
    return Object.freeze(result.rows.map(toConsent));
  },

  async appendTermsAcceptance(
    tx: Transaction,
    input: NewTermsAcceptance,
  ): Promise<TermsAcceptance> {
    const operation = 'appendTermsAcceptance';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const userId = assertUuid(input.userId, operation, 'input.userId');
    if (!isSnakeKey(input.documentType)) {
      throw new TypeError(
        `${operation}: input.documentType must be a snake_case key of at most 64 characters`,
      );
    }
    if (!isVersionIdentifier(input.termsVersion)) {
      throw new TypeError(
        `${operation}: input.termsVersion must be a version identifier of at most 64 characters`,
      );
    }
    const acceptedAt = input.acceptedAt ?? null;
    if (acceptedAt !== null && !isValidDate(acceptedAt)) {
      throw new TypeError(`${operation}: input.acceptedAt must be a valid Date when given`);
    }
    const result = await write<TermsRow>(tx, INSERT_TERMS_SQL, [
      userId,
      input.documentType,
      input.termsVersion,
      acceptedAt,
    ]);
    return toTerms(onlyRow(result, operation));
  },

  async listTermsAcceptances(tx: Transaction, userId: string): Promise<readonly TermsAcceptance[]> {
    assertTransaction(tx, 'listTermsAcceptances');
    assertUuid(userId, 'listTermsAcceptances', 'userId');
    const result = await tx.query<TermsRow>(SELECT_TERMS_SQL, [userId]);
    return Object.freeze(result.rows.map(toTerms));
  },
});
