import { AppError } from '@fixora/platform-errors';
import type { Logger } from '@fixora/platform-observability';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';

import {
  type PolicyConditions,
  type PolicyVersionAggregate,
  type PolicyVersionState,
  parsePolicyVersionLabel,
} from '../aggregates/policy-version.js';
import { type GeographyNode, PolicyScope } from '../value-objects/policy-scope.js';
import type { SubjectPath } from '../value-objects/subject-path.js';

/**
 * Resolution of the one applicable version (ADR-0010 PE-4 to PE-6; FIX-RISK-002 decision D8), pure:
 * a function of the candidates, the checked subject path (PE-3, `assertSubjectPath`) and `at` only,
 * with no clock, read or cache (PE-23). The `PolicySource` adapter, `GetEffectivePolicy` and
 * `previewPolicy` read a policy's `ACTIVE` versions and call it.
 *
 * - **Applicability (PE-4).** A candidate applies when its state is `ACTIVE`, `effective_from <= at
 *   < effective_to` (a null end open, a missing start never applies), and in each dimension its node
 *   is absent or equal to the subject's value at that level with every stored ancestor equal. A
 *   candidate in force whose deepest geography node equals the subject's value at that level while
 *   a stored ancestor differs is a *moved ancestor*: the geography changed after authoring, and
 *   resolution fails closed with `POLICY_UNRESOLVED` naming it.
 * - **Winner (PE-5).** Each applicable candidate is ranked by (geography depth 0-4, trade depth
 *   0-1); the winner's rank is at least every other's in both components, and it must be the only
 *   such candidate. No applicable candidate is `none`; no single dominating candidate is
 *   `ambiguous`, naming every candidate not strictly dominated by another, and fails closed. Never
 *   "first row wins".
 * - **Whole version (PE-6).** The winner's values are returned as stored, never merged.
 *
 * A stored version may be for one trade where its policy is declared with `tradeScopes` (PE-2 as
 * amended 2026-12-28, C-10). The database keeps one `ACTIVE` version per exact scope and instant, and
 * PE-7 refuses an activation that would leave two versions with no winner (`scope-conflict.ts`), so
 * `ambiguous` is the second line behind it; the unit table proves its paths.
 */

/** One version as resolution reads it. */
export interface ResolutionCandidate {
  readonly versionId: string;
  /** `v<n>`; the only version text a log line or error cause carries. */
  readonly label: string;
  readonly state: PolicyVersionState;
  /** The stored geography path, root first. */
  readonly path: readonly GeographyNode[];
  /** The trade node of a trade-scoped version; `null` for any trade (PE-2 as amended 2026-12-28). */
  readonly trade: string | null;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
  readonly values: PolicyConditions;
}

/** The candidate of a stored version: its geography path and its trade, if any. */
export function resolutionCandidate(version: PolicyVersionAggregate): ResolutionCandidate {
  return Object.freeze({
    versionId: version.id,
    label: version.label,
    state: version.state,
    path: PolicyScope.geographyPath(version.scope),
    trade: version.scope.trade ?? null,
    effectiveFrom: version.effectiveFrom,
    effectiveTo: version.effectiveTo,
    values: version.conditions,
  });
}

/** The outcome of resolution; `labels` are ordered by version number. */
export type Resolution =
  | { readonly kind: 'found'; readonly candidate: ResolutionCandidate }
  | { readonly kind: 'none' }
  | { readonly kind: 'ambiguous'; readonly labels: readonly string[] }
  | { readonly kind: 'moved-ancestor'; readonly labels: readonly string[] };

type Match = 'applies' | 'moved-ancestor' | 'no';

/** `ACTIVE` and inside its window at `at` (epoch milliseconds). */
export function inForce(
  candidate: Pick<ResolutionCandidate, 'state' | 'effectiveFrom' | 'effectiveTo'>,
  at: number,
): boolean {
  if (candidate.state !== 'ACTIVE' || candidate.effectiveFrom === null) return false;
  return (
    candidate.effectiveFrom.getTime() <= at &&
    (candidate.effectiveTo === null || at < candidate.effectiveTo.getTime())
  );
}

function subjectValue(subject: SubjectPath, node: GeographyNode): string | undefined {
  return subject.geography.find((item) => item.level === node.level)?.id;
}

function geographyMatch(candidate: ResolutionCandidate, subject: SubjectPath): Match {
  const deepest = candidate.path.at(-1);
  if (deepest === undefined) return 'applies';
  if (subjectValue(subject, deepest) !== deepest.id) return 'no';
  const ancestorsEqual = candidate.path
    .slice(0, -1)
    .every((node) => subjectValue(subject, node) === node.id);
  return ancestorsEqual ? 'applies' : 'moved-ancestor';
}

function tradeApplies(candidate: ResolutionCandidate, subject: SubjectPath): boolean {
  return candidate.trade === null || candidate.trade === subject.trade;
}

/** `left`'s rank is at least `right`'s in both components. */
function atLeast(left: ResolutionCandidate, right: ResolutionCandidate): boolean {
  return (
    left.path.length >= right.path.length &&
    (left.trade === null ? 0 : 1) >= (right.trade === null ? 0 : 1)
  );
}

function strictlyDominates(left: ResolutionCandidate, right: ResolutionCandidate): boolean {
  return atLeast(left, right) && !atLeast(right, left);
}

function byVersionNumber(left: ResolutionCandidate, right: ResolutionCandidate): number {
  const leftNumber = parsePolicyVersionLabel(left.label) ?? Number.MAX_SAFE_INTEGER;
  const rightNumber = parsePolicyVersionLabel(right.label) ?? Number.MAX_SAFE_INTEGER;
  if (leftNumber !== rightNumber) return leftNumber - rightNumber;
  if (left.versionId < right.versionId) return -1;
  return left.versionId > right.versionId ? 1 : 0;
}

function labelsOf(candidates: readonly ResolutionCandidate[]): readonly string[] {
  return Object.freeze([...candidates].sort(byVersionNumber).map((item) => item.label));
}

/**
 * Resolves the candidates for a checked subject path at `at` (PE-4 to PE-6) without throwing or
 * logging; `resolveEffectiveVersion` turns a failure into `POLICY_UNRESOLVED`. A moved ancestor
 * among the candidates in force is reported before any winner is chosen.
 */
export function resolveCandidates(
  candidates: readonly ResolutionCandidate[],
  subject: SubjectPath,
  at: Date,
): Resolution {
  const instant = at instanceof Date ? at.getTime() : Number.NaN;
  if (Number.isNaN(instant)) throw new TypeError('resolveCandidates: at must be a valid Date');
  const applicable: ResolutionCandidate[] = [];
  const moved: ResolutionCandidate[] = [];
  for (const candidate of candidates) {
    if (!inForce(candidate, instant) || !tradeApplies(candidate, subject)) continue;
    const match = geographyMatch(candidate, subject);
    if (match === 'applies') applicable.push(candidate);
    else if (match === 'moved-ancestor') moved.push(candidate);
  }
  if (moved.length > 0) return Object.freeze({ kind: 'moved-ancestor', labels: labelsOf(moved) });
  if (applicable.length === 0) return Object.freeze({ kind: 'none' });
  const dominating = applicable.filter((candidate) =>
    applicable.every((other) => other === candidate || atLeast(candidate, other)),
  );
  const [winner] = dominating;
  if (dominating.length === 1 && winner !== undefined) {
    return Object.freeze({ kind: 'found', candidate: winner });
  }
  const tied = applicable.filter(
    (candidate) => !applicable.some((other) => strictlyDominates(other, candidate)),
  );
  return Object.freeze({ kind: 'ambiguous', labels: labelsOf(tied) });
}

/** The fixed message of a resolution fault line, so a search finds every one. */
export const RESOLUTION_FAULT_MESSAGE = 'trust-risk policy resolution fault';

/**
 * Resolves like `resolveCandidates` and returns the winner, or `undefined` when no version applies.
 * A moved ancestor or an ambiguity is a configuration fault (PE-4, PE-5): it is logged once at
 * `error` with `policy_name`, `fault` and `versions` (the `v<n>` labels only) and thrown as
 * `POLICY_UNRESOLVED`, whose internal cause names the policy and the versions; the error body
 * carries neither. A logger that throws never changes the outcome.
 */
export function resolveEffectiveVersion(
  candidates: readonly ResolutionCandidate[],
  subject: SubjectPath,
  at: Date,
  context: { readonly policyName: string; readonly logger: Logger },
): ResolutionCandidate | undefined {
  const resolution = resolveCandidates(candidates, subject, at);
  if (resolution.kind === 'found') return resolution.candidate;
  if (resolution.kind === 'none') return undefined;
  const versions = resolution.labels.join(', ');
  try {
    context.logger.error(RESOLUTION_FAULT_MESSAGE, {
      policy_name: context.policyName,
      fault: resolution.kind,
      versions,
    });
  } catch {
    // a log failure never changes a fail-closed outcome
  }
  const reason =
    resolution.kind === 'ambiguous'
      ? `has no single dominating version among ${versions} (ADR-0010 PE-5)`
      : `has versions ${versions} whose stored geography ancestors differ from the subject's (ADR-0010 PE-4)`;
  throw new AppError(POLICY_UNRESOLVED, {
    cause: new Error(`policy "${context.policyName}" ${reason}`),
  });
}
