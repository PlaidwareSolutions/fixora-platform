import type { ApiFailure } from '@fixora/api-client';

/**
 * Removing a member of the company (FIX-CON-004). Presentation tables for the member list and the
 * refusals of `removeOrganizationMember`. The server decides who may be removed; these only choose words.
 */

/**
 * The words for a role key. Role keys are opaque outside Customer & Identity (ADR-0012 R10): this is a
 * lookup table, never a comparison, and an unknown key shows as "Other role", never as raw text.
 */
const ROLE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  contractor_admin: 'Administrator',
  technician: 'Technician',
});

export function roleWords(key: string): string {
  return Object.hasOwn(ROLE_WORDS, key) ? (ROLE_WORDS[key] ?? 'Other role') : 'Other role';
}

/** A short reference for a member (the server gives no name): the first eight characters of the user id. */
export function memberRef(userId: string): string {
  return userId.slice(0, 8);
}

export type RemovalRefusal = 'last_administrator' | 'already_gone' | undefined;

/** The two refusals the removal route is specified to give (stable codes), if that is the failure. */
export function removalRefusal(failure: ApiFailure): RemovalRefusal {
  if (failure.kind !== 'api') return undefined;
  if (failure.code === 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED') return 'last_administrator';
  if (failure.code === 'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND') return 'already_gone';
  return undefined;
}
