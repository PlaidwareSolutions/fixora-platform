import type { ClientState } from '@fixora/api-client';

/**
 * Who the signed-in person acts for (FIX-CON-001 D-2, D-3, D-4). Pure: it maps what the server
 * answered to what the screen shows. The server decides every read and write; this derivation only
 * chooses what to display, so a wrong answer here can hide or mislabel a screen but never grant
 * access (the API refuses what the person may not do).
 */

/** The two partner roles a contractor-app member can hold (ADR-0012 R8, opaque keys). */
export type PartnerRole = 'contractor_admin' | 'technician';

/** The part of a membership this app reads. */
export interface MembershipFact {
  readonly organization_id: string;
  readonly role_keys: readonly string[];
}

export type OrgContext =
  | { readonly kind: 'none' }
  | { readonly kind: 'ambiguous' }
  | {
      readonly kind: 'organization';
      readonly organizationId: string;
      readonly role: PartnerRole;
    };

/**
 * `contractor_admin` outranks `technician` when a person holds both in one organization. Role keys
 * are opaque data outside Customer & Identity (ADR-0012 R10): this is a display ranking looked up in a
 * table, never a comparison against a literal, and it decides nothing the server does not also decide.
 */
const RANK: Readonly<Record<PartnerRole, number>> = Object.freeze({
  contractor_admin: 2,
  technician: 1,
});
const PARTNER_ROLES = Object.keys(RANK) as PartnerRole[];

function strongest(keys: readonly string[]): PartnerRole | undefined {
  return PARTNER_ROLES.filter((key) => keys.includes(key)).sort((a, b) => RANK[b] - RANK[a])[0];
}

/**
 * This is the administrator app (FIX-CON-001 D-2). Migration 0030 allows one active membership per
 * (user, organization) and nothing stops a person belonging to two organizations (for example a
 * technician at A and an administrator at B through two invitations), so the rule is:
 * - exactly one organization where the person is an administrator: that one (technician memberships
 *   elsewhere are not shown);
 * - two or more administrator organizations: ambiguous;
 * - no administrator organization and exactly one technician organization: that one;
 * - no administrator organization and two or more technician organizations: ambiguous;
 * - no partner membership: none.
 * Switching organizations is out of scope; an ambiguous person sees nothing and is told so.
 */
export function deriveContext(memberships: readonly MembershipFact[]): OrgContext {
  const partner = new Map<string, PartnerRole>();
  for (const membership of memberships) {
    const role = strongest(membership.role_keys);
    if (role === undefined) continue;
    const held = partner.get(membership.organization_id);
    // the same organization twice: keep the stronger role
    if (held === undefined || RANK[role] > RANK[held]) {
      partner.set(membership.organization_id, role);
    }
  }
  if (partner.size === 0) return { kind: 'none' };
  const top = Math.max(...[...partner.values()].map((role) => RANK[role]));
  const best = [...partner.entries()].filter(([, role]) => RANK[role] === top);
  if (best.length > 1) return { kind: 'ambiguous' };
  const [entry] = best;
  if (entry === undefined) return { kind: 'none' };
  return { kind: 'organization', organizationId: entry[0], role: entry[1] };
}

/** What a screen renders. `signed_out` is the state before sign-in: nothing is loaded. */
export type OrgView =
  | { readonly phase: 'signed_out' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'none' }
  | { readonly phase: 'ambiguous' }
  | {
      readonly phase: 'error';
      readonly state: ClientState;
      readonly reference?: string;
    }
  | {
      readonly phase: 'ready';
      readonly organizationId: string;
      readonly name: string;
      readonly role: PartnerRole;
    };

/** A load as the screens see it (the shape `useLoad` returns), without the retry. */
export type Loaded<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'success'; readonly data: T }
  | {
      readonly phase: 'error';
      readonly state: ClientState;
      readonly failure: { readonly correlationId?: string | undefined };
    };

function errorView(load: Extract<Loaded<unknown>, { phase: 'error' }>): OrgView {
  const reference = load.failure.correlationId;
  return reference === undefined
    ? { phase: 'error', state: load.state }
    : { phase: 'error', state: load.state, reference };
}

/**
 * The view from the two server reads. A person who signed in but has no Fixora account
 * (`not_registered`) has no organization, which is a state and not an error (D-4). The company's name
 * is read only for a derived organization; a failed read shows the error, never a partial context.
 */
export function resolveView(
  memberships: Loaded<readonly MembershipFact[]>,
  company: Loaded<{ readonly legal_name: string } | undefined>,
): OrgView {
  if (memberships.phase === 'loading') return { phase: 'loading' };
  if (memberships.phase === 'error') {
    return memberships.state === 'not_registered' ? { phase: 'none' } : errorView(memberships);
  }
  const context = deriveContext(memberships.data);
  if (context.kind === 'none') return { phase: 'none' };
  if (context.kind === 'ambiguous') return { phase: 'ambiguous' };
  if (company.phase === 'loading') return { phase: 'loading' };
  if (company.phase === 'error') return errorView(company);
  if (company.data === undefined) return { phase: 'loading' };
  return {
    phase: 'ready',
    organizationId: context.organizationId,
    name: company.data.legal_name,
    role: context.role,
  };
}

/** The label of a role for the person (presentation only). */
export const ROLE_LABEL: Readonly<Record<PartnerRole, string>> = Object.freeze({
  contractor_admin: 'Administrator',
  technician: 'Technician',
});

/** A line shown under the role, for the roles that have one (display only). */
export const ROLE_NOTE: Readonly<Record<PartnerRole, string | undefined>> = Object.freeze({
  contractor_admin: undefined,
  technician:
    'Technician work is in the Fixora technician app. This app is for managing the company.',
});

/**
 * The navigation (FIX-CON-001 D-8): each entry names the roles that see it. Hiding is a convenience;
 * the server refuses what a role may not do. Later requirements append rows.
 */
export interface NavEntry {
  readonly label: string;
  readonly href: string;
  readonly roles: readonly PartnerRole[];
}

export const NAV: readonly NavEntry[] = Object.freeze([
  { label: 'Dashboard', href: '/dashboard', roles: ['contractor_admin', 'technician'] },
  // FIX-CON-003: the roster is for the company's administrators; the server refuses anyone else
  { label: 'Technicians', href: '/technicians', roles: ['contractor_admin'] },
  // FIX-CON-008: availability is read-only and for the company's administrators; the server refuses anyone else
  { label: 'Availability', href: '/availability', roles: ['contractor_admin'] },
  // FIX-CON-002: the profile and the agreement are for the company's administrators; the server refuses anyone else
  { label: 'Company profile', href: '/profile', roles: ['contractor_admin'] },
  // FIX-CON-007: service areas are for the company's administrators; the server refuses anyone else
  { label: 'Service areas', href: '/service-zones', roles: ['contractor_admin'] },
  // FIX-CON-011: the company's people and their roles are for its administrators; the server refuses anyone else
  // FIX-CON-005: credentials and their documents are for the company's administrators; the server refuses anyone else
  { label: 'Credentials', href: '/credentials', roles: ['contractor_admin'] },
  // FIX-CON-006: insurance records are for the company's administrators; the server refuses anyone else
  { label: 'Insurance', href: '/insurance', roles: ['contractor_admin'] },
  { label: 'Team and roles', href: '/team', roles: ['contractor_admin'] },
  // FIX-CON-009: the job report is for the company's administrators; the server refuses anyone else
  { label: 'Jobs', href: '/jobs', roles: ['contractor_admin'] },
  // FIX-CON-010: the payout report (amounts) is for the company's administrators only (plan D-2);
  // the server refuses anyone else
  { label: 'Payouts', href: '/payouts', roles: ['contractor_admin'] },
]);

export function navFor(role: PartnerRole): readonly NavEntry[] {
  return NAV.filter((entry) => entry.roles.includes(role));
}

/**
 * Whether a role is offered a section (FIX-CON-003): the same table as the navigation, so a screen
 * and its menu entry cannot disagree. A convenience only: the server refuses what a role may not do,
 * and a refused read renders the forbidden state.
 */
export function offersSection(role: PartnerRole, href: string): boolean {
  return NAV.some((entry) => entry.href === href && entry.roles.includes(role));
}
