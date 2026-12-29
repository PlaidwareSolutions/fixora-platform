import type { VersionSummary } from './use-policies';

/**
 * The lifecycle of one policy version as the screen offers it (FIX-MGMT-005 D-3; ADR-0010 PE-12):
 * which step each state allows, which version an activation closes, and the reason's bounds. The
 * server decides every step; these only choose what to offer and what to state before "Confirm".
 */

export type LifecycleStep = 'validate' | 'approve' | 'activate' | 'retire' | 'abandon';

/** The permission each step needs (Trust & Risk `permissions.ts`); retire covers abandon. */
export const STEP_PERMISSION: Readonly<Record<LifecycleStep, string>> = Object.freeze({
  validate: 'policy-version.validate',
  approve: 'policy-version.approve',
  activate: 'policy-version.activate',
  retire: 'policy-version.retire',
  abandon: 'policy-version.retire',
});

/** PE-12: the steps out of each state, in the order they are offered. */
export function stepsFor(state: VersionSummary['state']): readonly LifecycleStep[] {
  switch (state) {
    case 'DRAFT':
      return ['validate', 'abandon'];
    case 'VALIDATED':
      return ['approve', 'abandon'];
    case 'APPROVED':
      return ['activate', 'abandon'];
    case 'ACTIVE':
      return ['retire'];
    case 'RETIRED':
      return [];
  }
}

const sameScope = (a: VersionSummary['scope'], b: VersionSummary['scope']): boolean => {
  const keys = ['country', 'state', 'market', 'service_region'] as const;
  return a.trade === b.trade && keys.every((key) => a.geography[key] === b.geography[key]);
};

const instant = (at: string | null, open: number): number => (at === null ? open : Date.parse(at));

/**
 * What activating `version` does to the other ACTIVE versions at exactly its scope
 * (`predecessorClose`, PE-7(a)): an open-ended one starting at or before the new start is closed at
 * that start (`replaced`); any other whose window overlaps the new one makes the server refuse
 * (`conflicts`); one that does not overlap is left alone and not named.
 */
export function supersededBy(
  version: VersionSummary,
  versions: readonly VersionSummary[],
  now: number = Date.now(),
): { readonly replaced: readonly VersionSummary[]; readonly conflicts: readonly VersionSummary[] } {
  const newFrom = instant(version.effective_from, now);
  const newTo = instant(version.effective_to, Number.POSITIVE_INFINITY);
  const replaced: VersionSummary[] = [];
  const conflicts: VersionSummary[] = [];
  for (const other of versions) {
    if (
      other.policy_version_id === version.policy_version_id ||
      other.state !== 'ACTIVE' ||
      !sameScope(other.scope, version.scope)
    ) {
      continue;
    }
    const from = instant(other.effective_from, now);
    const to = instant(other.effective_to, Number.POSITIVE_INFINITY);
    if (other.effective_to === null && from <= newFrom) replaced.push(other);
    else if (Math.max(from, newFrom) < Math.min(to, newTo)) conflicts.push(other);
  }
  // two open-ended predecessors cannot both be closed: the server refuses (exclusive-scope)
  if (replaced.length > 1) return { replaced: [], conflicts: [...replaced, ...conflicts] };
  return { replaced, conflicts };
}

/** Where an ACTIVE version stands now: its period over, not yet begun, or in force (PE-4). */
export function periodOf(
  version: VersionSummary,
  now: number = Date.now(),
): 'ended' | 'not_started' | 'in_force' {
  if (version.effective_to !== null && Date.parse(version.effective_to) <= now) return 'ended';
  if (version.effective_from !== null && Date.parse(version.effective_from) > now)
    return 'not_started';
  return 'in_force';
}

const STATE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  DRAFT: 'Draft',
  VALIDATED: 'Validated',
  APPROVED: 'Approved',
  ACTIVE: 'Active',
  RETIRED: 'Retired',
});

/**
 * How a version reads in the list. The server keeps a version ACTIVE after its period is over, until
 * someone retires it, and before its period begins; "Active" alone would read as "applies now" for
 * all of them, so those two say so. A start set by the activation itself is never "later", even when
 * this device's clock is a little behind the server's.
 */
export function stateText(version: VersionSummary, now: number = Date.now()): string {
  if (version.state === 'ACTIVE') {
    const period = periodOf(version, now);
    if (period === 'ended') return 'Ended';
    const startedWhenActivated =
      version.effective_from !== null &&
      version.activated_at !== null &&
      Date.parse(version.effective_from) <= Date.parse(version.activated_at);
    if (period === 'not_started' && !startedWhenActivated) return 'Starts later';
  }
  return STATE_WORDS[version.state] ?? version.state;
}

/**
 * When an activation would start (the stored start, else the moment of activation) and whether the
 * stored start is already past, which activation refuses (PE-16, `back-dated`).
 */
export function activationStart(
  version: VersionSummary,
  now: number = Date.now(),
): {
  readonly from: string | null;
  readonly backDated: boolean;
  readonly endNotAfterStart: boolean;
} {
  const from = version.effective_from;
  const start = from === null ? now : Date.parse(from);
  return {
    from,
    backDated: from !== null && start < now,
    endNotAfterStart: version.effective_to !== null && Date.parse(version.effective_to) <= start,
  };
}

const MAX_REASON = 1000;
const CONTROL = /\p{Cc}/u;

/** The route's reason bounds: 1 to 1,000 characters, no control character; `undefined` when fine. */
export function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return 'Give a reason.';
  if (reason.length > MAX_REASON) return 'The reason is longer than 1,000 characters.';
  if (CONTROL.test(reason)) return 'The reason holds a line break or another control character.';
  return undefined;
}
