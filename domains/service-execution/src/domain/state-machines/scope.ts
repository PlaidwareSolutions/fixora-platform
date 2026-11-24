import type { ScopeChange, ScopeConfirmation, ScopeVersion } from '../aggregates/model.js';
import { assertOwnRows } from './common.js';

/**
 * The scope rules of FIX-SVC-003 decision D-8 (invariants 2, 3 and 4). Pure functions over the rows
 * of one work order the caller loaded; a row of another work order is the caller's `TypeError`.
 *
 * The authorised scope is the confirmed version plus the proposed version of every APPROVED change;
 * the current one is the highest-numbered. A rejected proposal is never authorised, so after a
 * rejection work resumes on the last approved scope (OD-W5-06).
 */

export interface ScopeHistory {
  readonly versions: readonly ScopeVersion[];
  readonly confirmations: readonly ScopeConfirmation[];
  readonly changes: readonly ScopeChange[];
}

export function assertScopeHistory(
  history: unknown,
  workOrderId: string,
  operation: string,
): asserts history is ScopeHistory {
  if (typeof history !== 'object' || history === null) {
    throw new TypeError(`${operation}: scope must be the work order's scope history`);
  }
  const h = history as Record<string, unknown>;
  assertOwnRows(h.versions, workOrderId, operation, 'scope.versions');
  assertOwnRows(h.confirmations, workOrderId, operation, 'scope.confirmations');
  assertOwnRows(h.changes, workOrderId, operation, 'scope.changes');
  const versions = h.versions as readonly ScopeVersion[];
  for (const v of versions) {
    if (!Number.isSafeInteger(v.versionNumber) || v.versionNumber < 1) {
      throw new TypeError(`${operation}: scope.versions must carry version numbers`);
    }
  }
  const ids = new Set(versions.map((v) => v.id));
  for (const c of h.confirmations as readonly ScopeConfirmation[]) {
    if (!ids.has(c.scopeVersionId)) {
      throw new TypeError(`${operation}: scope.confirmations must name loaded versions`);
    }
  }
  for (const c of h.changes as readonly ScopeChange[]) {
    if (!ids.has(c.baseScopeVersionId) || !ids.has(c.proposedScopeVersionId)) {
      throw new TypeError(`${operation}: scope.changes must name loaded versions`);
    }
  }
}

/** The highest-numbered version of the work order, or `undefined` when there is none. */
export function latestScopeVersion(versions: readonly ScopeVersion[]): ScopeVersion | undefined {
  let latest: ScopeVersion | undefined;
  for (const v of versions)
    if (latest === undefined || v.versionNumber > latest.versionNumber) latest = v;
  return latest;
}

/** The current authorised scope version, or `undefined` before the scope is confirmed. */
export function authorisedScopeVersion(history: ScopeHistory): ScopeVersion | undefined {
  const authorised = new Set<string>(history.confirmations.map((c) => c.scopeVersionId));
  for (const change of history.changes) {
    if (change.status === 'APPROVED') authorised.add(change.proposedScopeVersionId);
  }
  return latestScopeVersion(history.versions.filter((v) => authorised.has(v.id)));
}

/** The pending change of the work order, if any (OD-W5-06: at most one). */
export const pendingScopeChange = (history: ScopeHistory): ScopeChange | undefined =>
  history.changes.find((c) => c.status === 'PENDING');
