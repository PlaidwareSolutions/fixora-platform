import type { SupplyCredentialResponse, TechnicianResponse } from '@fixora/api-client';

import { dayText, localDayText } from './dates';

/**
 * The words for the server's closed vocabularies (FIX-CON-003). The roster shows what the server
 * reports and never derives, advances or predicts a status: each label is the name of the value
 * and nothing more. The tables are keyed by the OpenAPI enums (a missing key does not compile), and
 * `technician-status.test.ts` pins their keys to the contract so a new server value fails a test
 * instead of showing as raw text. The words are those the technician app shows the technician, so both
 * read the same. The content of `TRAINING_PENDING` and `SANDBOX_TEST` is decided by OD-W3-10 and is
 * not invented here.
 */
export type TechnicianStatus = TechnicianResponse['status'];
export type CredentialStatus = SupplyCredentialResponse['status'];
export type CredentialKind = SupplyCredentialResponse['kind'];

export const TECHNICIAN_STATUS_LABEL: Readonly<Record<TechnicianStatus, string>> = Object.freeze({
  INVITED: 'Invited',
  PROFILE_STARTED: 'Profile started',
  IDENTITY_PENDING: 'Identity check pending',
  DOCUMENTS_PENDING: 'Documents pending',
  PAYMENT_PENDING: 'Payment setup pending',
  TRAINING_PENDING: 'Training pending',
  SANDBOX_TEST: 'Practice test pending',
  REVIEW: 'In review',
  APPROVED: 'Approved',
  ACTIVE: 'Active',
  REJECTED: 'Not approved',
  SUSPENDED: 'Suspended',
  INACTIVE: 'Inactive',
});

/** What a status means for the company and who acts next; the technician app's words, about "they". */
export const TECHNICIAN_STATUS_NOTE: Readonly<Record<TechnicianStatus, string>> = Object.freeze({
  INVITED: 'They have not started their profile yet. They do this in the Fixora technician app.',
  PROFILE_STARTED:
    'Their profile is started and not yet complete. They finish it in the Fixora technician app.',
  IDENTITY_PENDING: 'Fixora has not confirmed their identity yet. Fixora does this step.',
  DOCUMENTS_PENDING:
    'Documents are still needed before Fixora can review the profile. You can add their credentials below.',
  PAYMENT_PENDING: 'Fixora has not confirmed their payment setup yet. Fixora does this step.',
  TRAINING_PENDING: 'Fixora has not confirmed their training yet. Fixora does this step.',
  SANDBOX_TEST: 'Fixora has not confirmed their practice test yet. Fixora does this step.',
  REVIEW: 'Fixora is reviewing the profile. Nothing is needed from you unless Fixora contacts you.',
  APPROVED: 'The profile is approved. It is not active until Fixora activates it.',
  ACTIVE: 'The profile is active.',
  REJECTED:
    'The profile was not approved, and this technician cannot start again at your company yet. Ask Fixora support what happens next.',
  SUSPENDED:
    'The profile is suspended and this technician cannot take jobs. Ask Fixora support why.',
  INACTIVE:
    'The profile is not active, and whoever had it cannot start again at your company yet. Ask Fixora support what happens next.',
});

/**
 * Each reason the server can give for "cannot take jobs", in plain words (its closed list, pinned by a
 * test). A code this build does not know is spelled out by `codeWords`, never dropped.
 */
export const ELIGIBILITY_REASON_WORDS: Readonly<Record<string, string>> = Object.freeze({
  NO_ACTIVE_REQUIREMENTS: 'Fixora has not set up what a technician needs to take jobs yet.',
  TECHNICIAN_NOT_ACTIVE: 'Their profile is not active.',
  CREDENTIAL_NOT_CURRENT:
    'A credential Fixora needs is missing, not verified yet, or out of date. It can be one of theirs, listed below, or one your company holds.',
  SKILL_MISSING: 'A skill Fixora needs is not on their profile.',
  ELIGIBILITY_BLOCKED: 'Fixora has placed a block on their profile. Ask Fixora support about it.',
  BLOCK_STATE_UNKNOWN: 'Fixora could not confirm that their profile is free of blocks.',
  OUTSIDE_SERVICE_AREA: 'Their service area is outside the areas Fixora serves.',
  SERVICE_AREA_UNKNOWN: 'Fixora could not confirm their service area. Check your service areas.',
});

export const CREDENTIAL_STATUS_LABEL: Readonly<Record<CredentialStatus, string>> = Object.freeze({
  SUBMITTED: 'Waiting for review',
  VERIFYING: 'Being checked',
  VERIFIED: 'Verified',
  REJECTED: 'Not accepted',
  EXPIRING: 'Expires soon',
  EXPIRED: 'Expired',
});

export const CREDENTIAL_KIND_LABEL: Readonly<Record<CredentialKind, string>> = Object.freeze({
  LICENSE: 'License',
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

/** Why people are shown by a code, wherever they are listed. The server gives no name (register G-2). */
export const NO_NAMES_NOTE =
  'Names are not shown yet, so each person has a short code. A technician has one code under Technicians and a different one under Team and roles.';
