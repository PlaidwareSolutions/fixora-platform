import { AppError } from '@fixora/platform-errors';

import {
  type PolicyVersionAggregate,
  parsePolicyVersionLabel,
} from '../aggregates/policy-version.js';
import { POLICY_SCOPE_CONFLICT } from '../errors/risk-errors.js';
import { type GeographyNode, PolicyScope } from '../value-objects/policy-scope.js';

/**
 * The authoring-time scope conflict rule of ADR-0010 PE-7 (FIX-RISK-003 decision D8), pure, over
 * stored scope paths only: no other domain, no port (ADR-0011 S4).
 *
 * Two versions *could both apply* to one subject when one geography path equals or is a prefix of
 * the other and their trades are equal or one is absent. A version's rank is (path length, trade
 * present); two ranks are *comparable* when one is at least the other in both.
 *
 * - (a) Two `ACTIVE` versions at the same exact scope with overlapping windows violate the rule
 *   (`exclusive-scope`).
 * - (b) Two `ACTIVE` versions that could both apply, have incomparable ranks and overlapping windows
 *   violate it (`incomparable-scopes`) unless the `ACTIVE` versions at their combined scope (the
 *   longer path with the present trade) together cover the whole overlap; successive windows that
 *   tile the overlap count, because PE-16 closes predecessors at that scope.
 *
 * Windows are compared from `at` onward, each clipped to `[at, to)`: a gating evaluation resolves at
 * its own time, after the change, and a read at an earlier instant that meets a gap fails closed
 * (PE-5). A change is refused only for a violation present after it and not before it, so an older
 * fault never blocks its own repair.
 *
 * A stored version has a trade only where its policy is declared with `tradeScopes` (PE-2 as amended
 * 2026-12-28, C-10); every other version has `trade: null`, and any two of those that could both
 * apply are comparable. The unit table proves (b), and the command tests prove it with stored rows.
 */

/** The rules a violation breaks; the domain's values of `POLICY_SCOPE_CONFLICT` `details.rule`. */
export const SCOPE_CONFLICT_RULES = Object.freeze([
  'exclusive-scope',
  'incomparable-scopes',
] as const);

export type ScopeConflictRule = (typeof SCOPE_CONFLICT_RULES)[number];

/** One `ACTIVE` version as the rule reads it. */
export interface ScopeWindow {
  readonly versionId: string;
  /** `v<n>`; the only version text an error carries. */
  readonly label: string;
  /** The stored geography path, root first. */
  readonly path: readonly GeographyNode[];
  /** The trade node of a trade-scoped version; `null` for any trade (PE-2 as amended 2026-12-28). */
  readonly trade: string | null;
  readonly from: Date;
  /** `null`: open-ended. */
  readonly to: Date | null;
}

/** A violation: the rule and the two versions, by id and by label, ordered by version number. */
export interface ScopeViolation {
  readonly rule: ScopeConflictRule;
  readonly versionIds: readonly [string, string];
  readonly labels: readonly [string, string];
}

/** The `ScopeWindow` of a stored `ACTIVE` version; a version with no `effectiveFrom` is a `TypeError`. */
export function scopeWindow(
  version: Pick<PolicyVersionAggregate, 'id' | 'label' | 'scope' | 'effectiveFrom' | 'effectiveTo'>,
): ScopeWindow {
  if (version.effectiveFrom === null) {
    throw new TypeError('scopeWindow: an ACTIVE version always has an effectiveFrom');
  }
  return Object.freeze({
    versionId: version.id,
    label: version.label,
    path: PolicyScope.geographyPath(version.scope),
    trade: version.scope.trade ?? null,
    from: version.effectiveFrom,
    to: version.effectiveTo,
  });
}

interface Interval {
  readonly start: number;
  readonly end: number;
}

function clipped(window: ScopeWindow, at: number): Interval {
  return {
    start: Math.max(window.from.getTime(), at),
    end: window.to === null ? Number.POSITIVE_INFINITY : window.to.getTime(),
  };
}

function intersection(left: Interval, right: Interval): Interval | undefined {
  const start = Math.max(left.start, right.start);
  const end = Math.min(left.end, right.end);
  return start < end ? { start, end } : undefined;
}

function sameNode(left: GeographyNode, right: GeographyNode): boolean {
  return left.level === right.level && left.id === right.id;
}

function isPrefix(shorter: readonly GeographyNode[], longer: readonly GeographyNode[]): boolean {
  return (
    shorter.length <= longer.length &&
    shorter.every((node, index) => {
      const other = longer[index];
      return other !== undefined && sameNode(node, other);
    })
  );
}

function samePath(left: readonly GeographyNode[], right: readonly GeographyNode[]): boolean {
  return left.length === right.length && isPrefix(left, right);
}

function sameExactScope(left: ScopeWindow, right: ScopeWindow): boolean {
  return samePath(left.path, right.path) && left.trade === right.trade;
}

/** One path equals or is a prefix of the other, and the trades are equal or one is absent. */
export function couldBothApply(left: ScopeWindow, right: ScopeWindow): boolean {
  const nested = isPrefix(left.path, right.path) || isPrefix(right.path, left.path);
  const trades = left.trade === null || right.trade === null || left.trade === right.trade;
  return nested && trades;
}

/** One rank (path length, trade present) is at least the other in both parts. */
export function comparableRanks(left: ScopeWindow, right: ScopeWindow): boolean {
  const atLeast = (a: ScopeWindow, b: ScopeWindow): boolean =>
    a.path.length >= b.path.length && (a.trade !== null || b.trade === null);
  return atLeast(left, right) || atLeast(right, left);
}

/** True when the windows at the combined scope, clipped to `[at, ...)`, cover `overlap` with no gap. */
function covered(overlap: Interval, cover: readonly ScopeWindow[], at: number): boolean {
  const intervals = cover
    .map((window) => clipped(window, at))
    .filter((interval) => interval.start < interval.end)
    .sort((left, right) => left.start - right.start);
  let reached = overlap.start;
  for (const interval of intervals) {
    if (reached >= overlap.end) return true;
    if (interval.start > reached) return false;
    if (interval.end > reached) reached = interval.end;
  }
  return reached >= overlap.end;
}

function versionOrder(left: ScopeWindow, right: ScopeWindow): number {
  const leftNumber = parsePolicyVersionLabel(left.label) ?? Number.MAX_SAFE_INTEGER;
  const rightNumber = parsePolicyVersionLabel(right.label) ?? Number.MAX_SAFE_INTEGER;
  if (leftNumber !== rightNumber) return leftNumber - rightNumber;
  if (left.versionId < right.versionId) return -1;
  return left.versionId > right.versionId ? 1 : 0;
}

function violation(rule: ScopeConflictRule, left: ScopeWindow, right: ScopeWindow): ScopeViolation {
  return Object.freeze({
    rule,
    versionIds: Object.freeze([left.versionId, right.versionId] as const),
    labels: Object.freeze([left.label, right.label] as const),
  });
}

/**
 * Every PE-7 violation among `ACTIVE` versions from `at` onward, pairs ordered by version number
 * (the lower first), (a) before (b) for one pair.
 */
export function scopeViolations(
  windows: readonly ScopeWindow[],
  at: Date,
): readonly ScopeViolation[] {
  const now = at.getTime();
  if (Number.isNaN(now)) throw new TypeError('scopeViolations: at must be a valid Date');
  const ordered = [...windows].sort(versionOrder);
  const found: ScopeViolation[] = [];
  ordered.forEach((left, index) => {
    for (const right of ordered.slice(index + 1)) {
      const overlap = intersection(clipped(left, now), clipped(right, now));
      if (overlap === undefined || !couldBothApply(left, right)) continue;
      if (sameExactScope(left, right)) {
        found.push(violation('exclusive-scope', left, right));
        continue;
      }
      if (comparableRanks(left, right)) continue;
      const deeper = left.path.length >= right.path.length ? left : right;
      const combined: ScopeWindow = { ...deeper, trade: left.trade ?? right.trade };
      const cover = ordered.filter((candidate) => sameExactScope(candidate, combined));
      if (!covered(overlap, cover, now)) found.push(violation('incomparable-scopes', left, right));
    }
  });
  return Object.freeze(found);
}

function key(found: ScopeViolation): string {
  return `${found.rule}:${[...found.versionIds].sort().join('|')}`;
}

/**
 * Refuses a change of the `ACTIVE` set from `before` to `after` that adds a PE-7 violation: throws
 * `POLICY_SCOPE_CONFLICT` with `details { rule, versions: ['v<n>', 'v<m>'] }` for the first new
 * violation. A violation already present in `before` is not refused.
 */
export function scopeConflicts(
  before: readonly ScopeWindow[],
  after: readonly ScopeWindow[],
  at: Date,
): void {
  const existing = new Set(scopeViolations(before, at).map(key));
  const added = scopeViolations(after, at).find((found) => !existing.has(key(found)));
  if (added !== undefined) {
    throw new AppError(POLICY_SCOPE_CONFLICT, {
      details: { rule: added.rule, versions: [...added.labels] },
    });
  }
}
