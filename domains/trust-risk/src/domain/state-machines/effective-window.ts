import { AppError } from '@fixora/platform-errors';

import {
  type PolicyVersionAggregate,
  parsePolicyVersionLabel,
} from '../aggregates/policy-version.js';
import { POLICY_EFFECTIVE_WINDOW_INVALID, POLICY_SCOPE_CONFLICT } from '../errors/risk-errors.js';
import { validDate } from '../value-objects/identifiers.js';
import { PolicyScope } from '../value-objects/policy-scope.js';

/**
 * Effective dating at activation (ADR-0010 PE-16; FIX-RISK-003 decision D7). The window is chosen
 * at activation: `effectiveFrom` defaults to the stored draft value, else the activation time
 * `at`; `effectiveTo` to the stored value, else open. A window is never back-dated and always ends
 * after it starts. Activating at the same exact scope as an open-ended `ACTIVE` predecessor that
 * starts at or before the new start closes the predecessor at the new start, in the same unit of
 * work, written first so the database's exclusive-activation guard sees the closed window. `at` is
 * the caller's clock (the command's time), never read here.
 */

/** Why a window is refused; the closed set of `POLICY_EFFECTIVE_WINDOW_INVALID` `details.reason`. */
export const EFFECTIVE_WINDOW_FAULTS = Object.freeze([
  'back-dated',
  'end-not-after-start',
] as const);

export type EffectiveWindowFault = (typeof EFFECTIVE_WINDOW_FAULTS)[number];

export interface ActivationWindowInput {
  /** The window stored on the draft. */
  readonly stored: Pick<PolicyVersionAggregate, 'effectiveFrom' | 'effectiveTo'>;
  /** The activation time. */
  readonly at: Date;
  /** The requested start; defaults to the stored one, else `at`. */
  readonly effectiveFrom?: Date | undefined;
  /** The requested end; `undefined` keeps the stored one, `null` makes the window open-ended. */
  readonly effectiveTo?: Date | null | undefined;
}

/** A window an activation writes: a start, and an end or `null` for open-ended. */
export interface ActivationWindow {
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
}

function refused(reason: EffectiveWindowFault): AppError {
  return new AppError(POLICY_EFFECTIVE_WINDOW_INVALID, { details: { reason } });
}

/**
 * The window an activation writes, with its defaults. A start before `at` is `back-dated`; an end
 * equal to or before the start is `end-not-after-start` (`POLICY_EFFECTIVE_WINDOW_INVALID`, no
 * instant echoed). A value that is not a valid `Date` is a `TypeError`.
 */
export function activationWindow(input: ActivationWindowInput): ActivationWindow {
  const at = validDate(input.at, 'at');
  const effectiveFrom = validDate(
    input.effectiveFrom ?? input.stored.effectiveFrom ?? at,
    'effectiveFrom',
  );
  const requestedTo =
    input.effectiveTo === undefined ? input.stored.effectiveTo : input.effectiveTo;
  const effectiveTo = requestedTo === null ? null : validDate(requestedTo, 'effectiveTo');
  if (effectiveFrom.getTime() < at.getTime()) throw refused('back-dated');
  if (effectiveTo !== null && effectiveTo.getTime() <= effectiveFrom.getTime()) {
    throw refused('end-not-after-start');
  }
  return Object.freeze({ effectiveFrom, effectiveTo });
}

/** The predecessor an activation closes, and the end it gets. */
export interface PredecessorClose {
  readonly predecessor: PolicyVersionAggregate;
  readonly effectiveTo: Date;
}

type ActivationTarget = Pick<PolicyVersionAggregate, 'id' | 'label' | 'scope'>;

function conflict(
  rule: 'exclusive-scope' | 'predecessor-starts-later',
  labels: string[],
): AppError {
  return new AppError(POLICY_SCOPE_CONFLICT, { details: { rule, versions: labels } });
}

function byNumber(left: string, right: string): number {
  return (parsePolicyVersionLabel(left) ?? 0) - (parsePolicyVersionLabel(right) ?? 0);
}

/**
 * Finds the predecessor an activation closes among the `ACTIVE` versions of the policy (the target
 * excluded), at the same exact scope as the target:
 *
 * - an open-ended one starting at or before the new start is closed at the new start (an empty
 *   window when they are equal, which the database admits);
 * - an open-ended one starting after the new start whose window overlaps the new one is
 *   `POLICY_SCOPE_CONFLICT` (`predecessor-starts-later`);
 * - a bounded one overlapping the new window is `POLICY_SCOPE_CONFLICT` (`exclusive-scope`), as is
 *   a second open-ended one to close (two such versions already overlap each other).
 *
 * `details.versions` lists the `v<n>` labels, the lower number first. Returns `undefined` when
 * nothing is closed. Versions at another scope are PE-7's (`scopeConflicts`).
 */
export function predecessorClose(
  target: ActivationTarget,
  window: ActivationWindow,
  active: readonly PolicyVersionAggregate[],
): PredecessorClose | undefined {
  const newFrom = window.effectiveFrom.getTime();
  const newTo =
    window.effectiveTo === null ? Number.POSITIVE_INFINITY : window.effectiveTo.getTime();
  const labels = (other: PolicyVersionAggregate): string[] =>
    [target.label, other.label].sort(byNumber);
  let found: PolicyVersionAggregate | undefined;
  for (const other of active) {
    if (other.id === target.id || !PolicyScope.sameScope(other.scope, target.scope)) continue;
    if (other.effectiveFrom === null) {
      throw new TypeError('predecessorClose: an ACTIVE version always has an effectiveFrom');
    }
    const from = other.effectiveFrom.getTime();
    const to = other.effectiveTo === null ? Number.POSITIVE_INFINITY : other.effectiveTo.getTime();
    const overlaps = Math.max(from, newFrom) < Math.min(to, newTo);
    if (other.effectiveTo === null && from <= newFrom) {
      if (found !== undefined) throw conflict('exclusive-scope', labels(other));
      found = other;
    } else if (other.effectiveTo === null && overlaps) {
      throw conflict('predecessor-starts-later', labels(other));
    } else if (overlaps) {
      throw conflict('exclusive-scope', labels(other));
    }
  }
  return found === undefined
    ? undefined
    : Object.freeze({ predecessor: found, effectiveTo: new Date(newFrom) });
}
