import type { ApiResult } from '@fixora/api-client';
import {
  type AccessState,
  type NavEntry,
  accessFromResult as sharedAccessFromResult,
  decideContext as sharedDecideContext,
  navigationFor as sharedNavigationFor,
} from '@fixora/staff-shell';

/**
 * Who may enter the Operations shell (FIX-OPSW-001 D3 to D5). The server decides: the client reads
 * `GET /api/v1/me` (current data, no cache) and shows or withholds the shell. This module holds no
 * role name and grants nothing; every Operations call made by a later requirement is authorised
 * again by the server (ADR-0012 R19: the permission list is for navigation, never authority).
 */

/**
 * The permission whose presence in the server's list admits a person to the shell. Operations has
 * no key of its own yet; the reviewer key of the permission seed (migration 0024, FIX-DIAG-002;
 * ADR-0012 R12: a reviewer is a staff role in Wave 2) is the only Operations-facing key that exists
 * and the one the first Operations screen will itself require. Widening this is one edit here when
 * an owning requirement seeds a broader key. A contract test ties it to the seed.
 */
export const OPERATIONS_ENTRY_PERMISSION = 'diagnostic.review.read';

/**
 * The shared access rules of the staff shell (`@fixora/staff-shell`, FIX-SEC-005 Part 2b), bound to
 * this application's entry permission. Re-exported so this app's modules keep one import.
 */
export {
  KEPT_DENIALS,
  MULTI_FACTOR_CODE,
  RECENT_SIGN_IN_CODE,
  SESSION_TOO_OLD_CODE,
  nextAccess,
} from '@fixora/staff-shell';
export type { AccessState, DenialState, KeptDenial, NavEntry } from '@fixora/staff-shell';

/** The decision from the server's answer, for this application's entry permission. */
export function decideContext(data: unknown): AccessState {
  return sharedDecideContext(data, OPERATIONS_ENTRY_PERMISSION);
}

/** The access state of one API answer, for this application's entry permission. */
export function accessFromResult(result: ApiResult<unknown>): AccessState {
  return sharedAccessFromResult(result, OPERATIONS_ENTRY_PERMISSION);
}

/**
 * The key of the credential review screens (FIX-SUP-007 D-1: the queue and the evidence read).
 * Presentation only: it decides whether the navigation shows the entry; every call is authorised by
 * its route. A contract test ties it to the seed.
 */
export const CREDENTIAL_REVIEW_PERMISSION = 'credential.review.read';

/**
 * The key of the dispatch exception screens (FIX-FUL-002: `listOpenDispatchExceptions` and
 * `getMatchCandidates`; FIX-OPSW-006 D-1). Presentation only: it decides whether the navigation shows
 * the entry; every call is authorised by its route. A contract test ties it to the seed.
 */
export const DISPATCH_EXCEPTION_PERMISSION = 'dispatch.exception.read';

export const NAVIGATION: readonly NavEntry[] = Object.freeze([
  Object.freeze({
    label: 'Operations home',
    path: '/ops',
    permission: OPERATIONS_ENTRY_PERMISSION,
  }),
  Object.freeze({
    label: 'AI review',
    path: '/ops/ai-review',
    permission: OPERATIONS_ENTRY_PERMISSION,
  }),
  Object.freeze({
    label: 'Credential review',
    path: '/ops/credentials',
    permission: CREDENTIAL_REVIEW_PERMISSION,
  }),
  Object.freeze({
    label: 'Dispatch exceptions',
    path: '/ops/dispatch',
    permission: DISPATCH_EXCEPTION_PERMISSION,
  }),
]);

/** The entries the server's permission list shows. Presentation only. */
export function navigationFor(permissions: readonly string[]): readonly NavEntry[] {
  return sharedNavigationFor(NAVIGATION, permissions);
}
