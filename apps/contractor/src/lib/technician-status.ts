import type { SupplyCredentialResponse, TechnicianResponse } from '@fixora/api-client';

import { dayText, localDayText } from './dates';

/**
 * The words for the server's closed vocabularies (FIX-CON-003). The roster shows what the server
 * reports and never derives, advances or predicts a status: each label is the name of the value
 * and nothing more. The tables are keyed by the OpenAPI enums (a missing key does not compile), and
 * `technician-status.test.ts` pins their keys to the contract so a new server value fails a test
 * instead of showing as raw text. No label says what a status means beyond its name: the content of
 * `TRAINING_PENDING` and `SANDBOX_TEST` is decided by OD-W3-10 and is not invented here.
 */
export type TechnicianStatus = TechnicianResponse['status'];
export type CredentialStatus = SupplyCredentialResponse['status'];
export type CredentialKind = SupplyCredentialResponse['kind'];

export const TECHNICIAN_STATUS_LABEL: Readonly<Record<TechnicianStatus, string>> = Object.freeze({
  INVITED: 'Invited',
  PROFILE_STARTED: 'Profile started',
  IDENTITY_PENDING: 'Identity pending',
  DOCUMENTS_PENDING: 'Documents pending',
  PAYMENT_PENDING: 'Payment pending',
  TRAINING_PENDING: 'Training pending',
  SANDBOX_TEST: 'Sandbox test',
  REVIEW: 'In review',
  APPROVED: 'Approved',
  ACTIVE: 'Active',
  REJECTED: 'Rejected',
  SUSPENDED: 'Suspended',
  INACTIVE: 'Inactive',
});

export const CREDENTIAL_STATUS_LABEL: Readonly<Record<CredentialStatus, string>> = Object.freeze({
  SUBMITTED: 'Submitted',
  VERIFYING: 'Being verified',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
  EXPIRING: 'Expiring',
  EXPIRED: 'Expired',
});

export const CREDENTIAL_KIND_LABEL: Readonly<Record<CredentialKind, string>> = Object.freeze({
  LICENSE: 'Licence',
  INSURANCE: 'Insurance',
  OTHER: 'Other',
});

/**
 * The label of a value the server sent. A value outside the table (a server newer than this build)
 * shows as "Unknown status", never as the raw value and never as a guess.
 */
export function labelOf(table: Readonly<Record<string, string>>, value: string): string {
  const label = Object.hasOwn(table, value) ? table[value] : undefined;
  return label ?? 'Unknown status';
}

const msOf = (instant: string): number =>
  /^\d{4}-\d{2}-\d{2}/.test(instant) ? Date.parse(instant) : Number.NaN;

/** A calendar date (an expiry, entered as a date and sent as midnight UTC): the same day everywhere. */
export function dateOf(instant: string): string {
  const ms = msOf(instant);
  return Number.isNaN(ms) ? '' : dayText(ms);
}

/** The viewer's day of something that happened at an instant (joined, changed status). */
export function happenedOn(instant: string): string {
  const ms = msOf(instant);
  return Number.isNaN(ms) ? '' : localDayText(ms);
}

/**
 * The tint beside a status word (`.chip` of the design system). The word always says it too; a value
 * without an entry here is plain, never guessed.
 */
export type Tone = 'good' | 'wait' | 'stop';

const STATUS_TONE: Readonly<Record<string, Tone>> = Object.freeze({
  ACTIVE: 'good',
  APPROVED: 'good',
  VERIFIED: 'good',
  EXPIRING: 'wait',
  EXPIRED: 'stop',
  REJECTED: 'stop',
  SUSPENDED: 'stop',
});

export function toneOf(status: string): Tone | undefined {
  return Object.hasOwn(STATUS_TONE, status) ? STATUS_TONE[status] : undefined;
}

/** A short reference for a technician (the server gives no name): the first eight characters of the id. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}
