import type { Transaction } from '@fixora/platform-database';

import { OPERATIONAL_EVENT_COUNTS } from '../../contracts/events.js';
import type { IntelligenceRuntime } from './runtime.js';

/**
 * The deletion of everything Intelligence holds about one person (FIX-INT-004 plan D-12, D-13;
 * FIX-INT-001 review a and M-1), shared by the consent withdrawal and the erasure pass. Under the
 * transaction lock on the person, so no writer lands a row after it: the person's evaluation
 * records and links, and the facts and metric-value sources derived from the canonical events those
 * rows named. Metric values stay, as de-identified counts (a fact and its value source are deleted
 * together, so the deletion never reads as a late event: plan D-5). The erasure pass also deletes
 * the person's experiment assignments.
 *
 * KNOWN LIMIT (review M-1; lead item G-INT-004-6): a fact holds no person, so once the person's
 * rows are gone nothing remembers which events were theirs. A projection consumer that delivers
 * one of those events late, or a staff rebuild while the outbox still holds it (30 days), records
 * the fact again: an event reference, a constant, an instant and a market, the same as every fact
 * of the person that no evaluation row ever named.
 */

export interface PersonRecordCounts {
  readonly evaluations: number;
  readonly links: number;
  readonly facts: number;
  readonly valueSources: number;
  readonly assignments: number;
}

/** `deleteBySourceEvents` takes 1 to 1000 ids. */
const SOURCE_BATCH = 1000;

export async function deletePersonRecords(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  userId: string,
  options: { readonly assignments: boolean },
): Promise<PersonRecordCounts> {
  await runtime.links.lockSubject(tx, userId);
  // then the projection, shared (review M-1): `ComputeMetrics` and a rebuild hold it FOR UPDATE
  // while they write a value and its sources, so this delete never misses a source row a job has
  // written and not yet committed. The jobs never take the person's lock: no cycle.
  const projection = await runtime.projections.findProjection(tx, OPERATIONAL_EVENT_COUNTS);
  if (projection !== undefined) {
    await runtime.projections.lockProjection(tx, projection.id, 'SHARE');
  }
  const sources = [
    ...new Set([
      ...(await runtime.evaluations.sourceEventsOfSubject(tx, userId)),
      ...(await runtime.links.sourceEventsOfSubject(tx, userId)),
    ]),
  ];
  const evaluations = (await runtime.evaluations.deleteEvaluationsOfSubject(tx, userId)).deleted;
  const links = (await runtime.links.deleteLinksOfSubject(tx, userId)).deleted;
  let facts = 0;
  let valueSources = 0;
  for (let from = 0; from < sources.length; from += SOURCE_BATCH) {
    const batch = sources.slice(from, from + SOURCE_BATCH);
    facts += (await runtime.projections.deleteBySourceEvents(tx, batch)).deleted;
    valueSources += (await runtime.metrics.deleteBySourceEvents(tx, batch)).deleted;
  }
  const assignments = options.assignments
    ? (await runtime.experiments.deleteAssignmentsOfSubject(tx, userId)).deleted
    : 0;
  return Object.freeze({ evaluations, links, facts, valueSources, assignments });
}

export const totalOf = (counts: PersonRecordCounts): number =>
  counts.evaluations + counts.links + counts.facts + counts.valueSources + counts.assignments;
