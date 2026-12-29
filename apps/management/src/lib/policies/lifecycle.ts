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

/**
 * The moment the periods are told by: this device's clock, but never earlier than what the server is
 * known to have recorded already. A device a little behind would otherwise call a version that was
 * just activated "not begun", and the one it replaced still in force.
 */
export function clockOf(versions: readonly VersionSummary[], device: number): number {
  return versions.reduce((latest, { state_changed_at, activated_at, retired_at }) => {
    const known = [state_changed_at, activated_at, retired_at]
      .filter((at) => at !== null)
      .map((at) => Date.parse(at));
    return Math.max(latest, ...known);
  }, device);
}

/** The next moment after `now` at which an ACTIVE version starts or ends. */
export function nextBoundary(versions: readonly VersionSummary[], now: number): number | undefined {
  const coming = versions
    .filter(({ state }) => state === 'ACTIVE')
    .flatMap(({ effective_from, effective_to }) => [effective_from, effective_to])
    .filter((at) => at !== null)
    .map((at) => Date.parse(at))
    .filter((at) => at > now);
  return coming.length === 0 ? undefined : Math.min(...coming);
}

/**
 * Where an ACTIVE version stands at `now`: its period over, not yet begun, or in force (PE-4); or
 * `never`, when another with the same start replaced it before it began and its period is empty.
 */
export function periodOf(
  version: VersionSummary,
  now: number,
): 'ended' | 'never' | 'not_started' | 'in_force' {
  if (
    version.effective_from !== null &&
    version.effective_to !== null &&
    Date.parse(version.effective_to) <= Date.parse(version.effective_from)
  )
    return 'never';
  if (version.effective_to !== null && Date.parse(version.effective_to) <= now) return 'ended';
  if (version.effective_from !== null && Date.parse(version.effective_from) > now)
    return 'not_started';
  return 'in_force';
}

const STATE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  DRAFT: 'Draft',
  VALIDATED: 'Validated',
  APPROVED: 'Approved',
  RETIRED: 'Retired',
});
const PERIOD_WORDS: Readonly<Record<ReturnType<typeof periodOf>, string>> = Object.freeze({
  ended: 'Ended',
  never: 'Never applied',
  not_started: 'Starts later',
  in_force: 'Active',
});

/**
 * How a version reads in the list. The server keeps a version ACTIVE after its period is over, until
 * someone retires it, and before its period begins; "Active" alone would read as "applies now" for
 * all of them, so those say so. `now` is the page's one clock (`useVersionClock`).
 */
export function stateText(version: VersionSummary, now: number): string {
  if (version.state !== 'ACTIVE') return STATE_WORDS[version.state] ?? version.state;
  return PERIOD_WORDS[periodOf(version, now)];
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
