import type { Transaction } from '@fixora/platform-database';

/**
 * The Consent ledger aggregate (FIX-ID-001, decisions D5 and D8): append-only consent records and
 * terms acceptances, in `identity.consents` and `identity.terms_acceptances`, which the database
 * keeps append-only (`UPDATE`, `DELETE` and `TRUNCATE` are refused). Effective consent is derived
 * from the latest record, never stored by overwriting (specification section 6, invariant 3). Types
 * and versions are stored as keys and identifiers only, never wording or text (FD-14 F-1;
 * OD-ID-001-01).
 */

/**
 * The five separate choices of FD-14 statement 1 as amended on 2026-11-02: media capture, audio
 * narration, AI training and evaluation use, marketing, and the waitlist consent of OD-0011-3. Each
 * is its own record stream, never bundled with terms acceptance; seeded by `0007`.
 */
export const CONSENT_TYPES = Object.freeze([
  'media_capture',
  'audio_narration',
  'ai_training_evaluation',
  'marketing',
  'waitlist',
] as const);

export type ConsentType = (typeof CONSENT_TYPES)[number];

export function isConsentType(value: unknown): value is ConsentType {
  return typeof value === 'string' && (CONSENT_TYPES as readonly string[]).includes(value);
}

/** The recorded statuses; `NOT_GRANTED` is the absence of a record (specification section 5). */
export const CONSENT_STATUSES = Object.freeze(['GRANTED', 'WITHDRAWN'] as const);

export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export type EffectiveConsentStatus = ConsentStatus | 'NOT_GRANTED';

export function isConsentStatus(value: unknown): value is ConsentStatus {
  return typeof value === 'string' && (CONSENT_STATUSES as readonly string[]).includes(value);
}

export const MAX_CONSENT_SCOPE_LENGTH = 128;

/** An identifier, optionally followed by `:<uuid>`: `homeowner_account`, `property:<uuid>` (`consents_scope_check`). */
const CONSENT_SCOPE =
  /^[a-z][a-z0-9_]*(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;

/** A scope is an identifier, not free text, so no personal text can survive erasure in it. */
export function isConsentScope(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_CONSENT_SCOPE_LENGTH &&
    CONSENT_SCOPE.test(value)
  );
}

/**
 * What effective consent is derived for. A `null` household matches only a `null` household, and a
 * record on one scope or household never counts for another (specification section 17, fail closed).
 */
export interface ConsentKey {
  readonly userId: string;
  readonly consentType: ConsentType;
  readonly scope: string;
  readonly householdId: string | null;
}

export interface ConsentRecord extends ConsentKey {
  readonly id: string;
  /** The append order, a decimal string (PostgreSQL `bigint`). */
  readonly seq: string;
  readonly status: ConsentStatus;
  readonly policyOrTermsVersion: string | null;
  /** The stated business time; it never decides the order. */
  readonly effectiveAt: Date;
  readonly recordedAt: Date;
}

export interface TermsAcceptance {
  readonly id: string;
  readonly seq: string;
  readonly userId: string;
  /** Which document was accepted, a snake_case key (migration `identity-application`, FIX-ID-002 D12). */
  readonly documentType: string;
  readonly termsVersion: string;
  readonly acceptedAt: Date;
  readonly recordedAt: Date;
}

/**
 * The effective-consent rule (D8): among the records of exactly this key, the status of the one
 * with the highest `seq`, the append order. `effectiveAt` is never compared, so a withdrawal
 * recorded after a grant always wins, whatever business time either states. No record of the key
 * is `NOT_GRANTED`.
 */
export function effectiveConsent(
  records: readonly ConsentRecord[],
  key: ConsentKey,
): EffectiveConsentStatus {
  let latest: ConsentRecord | undefined;
  for (const record of records) {
    if (
      record.userId !== key.userId ||
      record.consentType !== key.consentType ||
      record.scope !== key.scope ||
      record.householdId !== key.householdId
    ) {
      continue;
    }
    if (latest === undefined || BigInt(record.seq) > BigInt(latest.seq)) latest = record;
  }
  return latest?.status ?? 'NOT_GRANTED';
}

export interface NewConsentRecord extends ConsentKey {
  readonly status: ConsentStatus;
  readonly policyOrTermsVersion?: string;
  /** An earlier business time; never later than the recording time (`consents_effective_at_check`). Defaults to now. */
  readonly effectiveAt?: Date;
}

export interface NewTermsAcceptance {
  readonly userId: string;
  /**
   * Which document is accepted, a snake_case key; there is no closed list, because the documents
   * are OD-ID-001-01's (FIX-ID-002 D11, D12).
   */
  readonly documentType: string;
  /** An identifier only, never terms text (OD-ID-001-01). */
  readonly termsVersion: string;
  /** An earlier business time; never later than the recording time. Defaults to now. */
  readonly acceptedAt?: Date;
}

/** The Consent ledger repository: append and read only; it has no update or delete. */
export interface ConsentLedgerRepository {
  appendConsent(tx: Transaction, input: NewConsentRecord): Promise<ConsentRecord>;
  /** `effectiveConsent` over the latest record of the key, read by `seq`. */
  readEffectiveConsent(tx: Transaction, key: ConsentKey): Promise<EffectiveConsentStatus>;
  /** Every consent record of one user, in append order. */
  listConsents(tx: Transaction, userId: string): Promise<readonly ConsentRecord[]>;
  appendTermsAcceptance(tx: Transaction, input: NewTermsAcceptance): Promise<TermsAcceptance>;
  /** Every terms acceptance of one user, in append order. */
  listTermsAcceptances(tx: Transaction, userId: string): Promise<readonly TermsAcceptance[]>;
}
