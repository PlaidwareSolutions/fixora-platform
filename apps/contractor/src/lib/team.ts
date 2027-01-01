import type { ApiFailure } from '@fixora/api-client';

import { type PartnerRole, ROLE_LABEL } from './org-context';

/**
 * The team screen's pure rules (FIX-CON-011). The vocabulary is OD-W3-07's and nothing more: the
 * two partner roles of `org-context.ts`, a person may hold one or both (a sole proprietor holds
 * both). Role keys are opaque outside Customer & Identity (ADR-0012 R10): this module looks a key
 * up in a table and sends it, and never compares one against a literal. The server decides every
 * change (organization scope, last administrator, unknown role); these functions only choose which
 * words and checkboxes to show, so a wrong answer here can mislabel a row but never grant anything.
 */

/** The roles the screen offers, in display order: the keys of the shared label table. */
export const ROLE_CHOICES: readonly PartnerRole[] = Object.freeze(
  Object.keys(ROLE_LABEL) as PartnerRole[],
);

function isChoice(key: string): key is PartnerRole {
  return Object.hasOwn(ROLE_LABEL, key);
}

/** The words for a role key; an unknown key shows as "Other role", never as raw text. */
export function roleName(key: string): string {
  return isChoice(key) ? ROLE_LABEL[key] : 'Other role';
}

/** A short reference for a member (the server gives no name): the first eight characters of the user id. */
export function memberRef(userId: string): string {
  return userId.slice(0, 8);
}

/** What a member holds, split into the roles this screen can set and those it cannot. */
export interface HeldRoles {
  readonly known: readonly PartnerRole[];
  readonly unknown: number;
}

export function heldRoles(keys: readonly string[]): HeldRoles {
  const known = ROLE_CHOICES.filter((choice) => keys.includes(choice));
  return Object.freeze({ known, unknown: new Set(keys).size - known.length });
}

/**
 * Whether the screen may offer to change a member. It sets the complete role set, so a member who
 * holds a role outside the table (or none) is left to the server and to support: saving would end
 * a role the person never saw (fail closed).
 */
export function isEditable(keys: readonly string[]): boolean {
  const held = heldRoles(keys);
  return held.unknown === 0 && held.known.length > 0;
}

/** Adds or removes one role from a selection, keeping the display order and no duplicate. */
export function toggleRole(
  selection: readonly PartnerRole[],
  role: PartnerRole,
  on: boolean,
): readonly PartnerRole[] {
  return ROLE_CHOICES.filter((choice) => (choice === role ? on : selection.includes(choice)));
}

export function sameRoles(a: readonly PartnerRole[], b: readonly PartnerRole[]): boolean {
  return a.length === b.length && a.every((role) => b.includes(role));
}

/** Whether the selection may be submitted: at least one role, and not what the member already holds. */
export function canReview(before: readonly PartnerRole[], after: readonly PartnerRole[]): boolean {
  return after.length > 0 && !sameRoles(before, after);
}

/** Whether the row is the signed-in person's: unknown while their own memberships load or failed. */
export type Identity = 'self' | 'other' | 'unknown';

export function identityOf(userId: string, self: string | undefined): Identity {
  if (self === undefined) return 'unknown';
  return userId === self ? 'self' : 'other';
}

/** What a role lets a person do in the company (words only; presentation, looked up by key). */
const ABILITY: Readonly<Record<PartnerRole, string>> = Object.freeze({
  contractor_admin:
    'manage the company profile, the technicians, the service areas and the people and their roles',
  technician: 'work as a technician for the company',
});

/**
 * The sentences that name what a change does, shown before it is confirmed. They are derived by
 * looking each gained and each lost role up in the tables above; no role is compared with a literal.
 * Access changes on the person's next request, which the last sentence says.
 */
export function consequences(
  before: readonly PartnerRole[],
  after: readonly PartnerRole[],
  identity: Identity,
): readonly string[] {
  const gained = after.filter((role) => !before.includes(role));
  const lost = before.filter((role) => !after.includes(role));
  const who =
    identity === 'self'
      ? 'You'
      : identity === 'unknown'
        ? 'This member (or you, if this row is yours: we could not confirm)'
        : 'This member';
  const lines = [
    ...gained.map((role) => `${who} will be able to ${ABILITY[role]}.`),
    ...lost.map((role) => `${who} will no longer be able to ${ABILITY[role]}.`),
  ];
  return Object.freeze([
    ...lines,
    'The change takes effect the next time the app is used. The company always keeps at least one administrator.',
  ]);
}

export type ChangeRefusal =
  'last_administrator' | 'already_gone' | 'role_unavailable' | 'sign_in_again' | undefined;

/** The refusals the role route is specified to give (stable codes), if that is the failure. */
export function changeRefusal(failure: ApiFailure): ChangeRefusal {
  if (failure.kind !== 'api') return undefined;
  switch (failure.code) {
    // G-OPSW-007-8: the screen stays, `Protected` offers the sign-in, and the same request is sent again
    case 'AUTH_RECENT_SIGN_IN_REQUIRED':
      return 'sign_in_again';
    case 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED':
      return 'last_administrator';
    case 'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND':
      return 'already_gone';
    case 'IDENTITY_ROLE_NOT_FOUND':
    case 'IDENTITY_ROLE_SCOPE_NOT_ALLOWED':
      return 'role_unavailable';
    default:
      return undefined;
  }
}

export const REFUSAL_COPY: Readonly<Record<Exclude<ChangeRefusal, undefined>, string>> =
  Object.freeze({
    last_administrator:
      'A company must always have at least one administrator. Make someone else an administrator first.',
    already_gone: 'This member is no longer in the company.',
    sign_in_again:
      'An administrator runs the company, so we need to know it is you. Nothing was changed yet. Sign in again at the top of this page, then confirm the change here.',
    role_unavailable: 'One of those roles is not available just now. Press Back and choose again.',
  });

/** `sign_in_again` after a try whose answer was lost: whether anything was changed is not known. */
export const SIGN_IN_AGAIN_UNCLEAR = REFUSAL_COPY.sign_in_again.replace(
  ' Nothing was changed yet.',
  '',
);

/** Whether a finished change reloads the list: after a change or when the member is already gone. */
export function reloadsAfter(
  outcome: { readonly ok: true } | { readonly ok: false; readonly failure: ApiFailure },
): boolean {
  return outcome.ok || changeRefusal(outcome.failure) === 'already_gone';
}
