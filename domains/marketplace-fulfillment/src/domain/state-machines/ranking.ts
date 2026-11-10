import type { EligibilityFinding, RankedFinding } from './eligibility.js';

/**
 * The ordering of ELIGIBLE candidates (founder round 12, OD-W4-03 A): soonest arrival first, ties
 * broken by least-recently-offered rotation, a final tie by technician id so the order is
 * reproducible (a determinism device, not a founder value). Pure.
 *
 * This module never decides eligibility and is never asked about a refused technician: the caller
 * passes a finding AND the facts for every technician, and `selectCandidates` (eligibility.ts)
 * decides each entry's eligibility BEFORE it reads the rank, so ranking cannot lift a block
 * (invariants 1 and 4). A rank here is a position, never a score.
 */
export interface RankFacts {
  readonly technicianId: string;
  /** The earliest feasible arrival start, or `null` when no window is feasible. */
  readonly earliestArrival: Date | null;
  /** The latest offer made to this technician; `null` means never offered. */
  readonly lastOfferedAt: Date | null;
}

export function compareFacts(a: RankFacts, b: RankFacts): number {
  // no feasible window sorts last
  if (a.earliestArrival === null && b.earliestArrival !== null) return 1;
  if (a.earliestArrival !== null && b.earliestArrival === null) return -1;
  const byArrival =
    a.earliestArrival === null || b.earliestArrival === null
      ? 0
      : a.earliestArrival.getTime() - b.earliestArrival.getTime();
  if (byArrival !== 0) return byArrival;
  // never offered (null) sorts first; two never-offered technicians tie here, so the id decides
  // (time(null) - time(null) would be NaN, which a sort comparator must never return)
  if (a.lastOfferedAt === null && b.lastOfferedAt !== null) return -1;
  if (a.lastOfferedAt !== null && b.lastOfferedAt === null) return 1;
  if (a.lastOfferedAt !== null && b.lastOfferedAt !== null) {
    const byRotation = a.lastOfferedAt.getTime() - b.lastOfferedAt.getTime();
    if (byRotation !== 0) return byRotation > 0 ? 1 : -1;
  }
  return a.technicianId < b.technicianId ? -1 : a.technicianId > b.technicianId ? 1 : 0;
}

/**
 * Pairs each finding with a rank: its 1-based position among the technicians that have a feasible
 * window, ordered as above; `null` for a technician with none. Facts are gathered for every finding
 * passed, but the rank of a refused finding is never read downstream (`selectCandidates`).
 */
export function rankFindings(
  findings: readonly EligibilityFinding[],
  facts: (technicianId: string) => RankFacts,
): RankedFinding[] {
  const ordered = findings.map((finding) => facts(finding.technicianId)).sort(compareFacts);
  const positions = new Map<string, number>();
  let position = 0;
  for (const f of ordered) {
    if (f.earliestArrival !== null) positions.set(f.technicianId, ++position);
  }
  return findings.map((finding) => ({
    finding,
    rank: positions.get(finding.technicianId) ?? null,
  }));
}
