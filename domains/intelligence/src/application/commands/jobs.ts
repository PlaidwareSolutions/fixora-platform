import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import {
  OPERATIONAL_EVENT_COUNTS,
  PROJECTED_EVENT_TYPES,
  factTypeOf,
} from '../../contracts/events.js';
import type {
  EventProjection,
  FactPosition,
  MetricDefinition,
} from '../../domain/aggregates/model.js';
import { derivedFact, metricValueFor } from '../../domain/state-machines/invariant-rules.js';
import {
  type SourceHead,
  completeBuild,
  completeRebuild,
  markStale,
} from '../../domain/state-machines/projection-operations.js';
import { SERVABLE_PROJECTION_STATE } from '../../domain/state-machines/transitions.js';
import { isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  METRIC_CATALOG,
  type MetricCatalogEntry,
} from '../../domain/value-objects/metric-catalog.js';
import type { CanonicalEvent } from '../ports/ports.js';
import { projectionRebuiltEvent } from './intelligence-events.js';
import {
  type IntelligenceRuntime,
  type SystemActor,
  requireOutbox,
  systemActorOf,
} from './runtime.js';

/**
 * The two scheduled Intelligence jobs (FIX-INT-004 plan D-3 to D-6 and section 6; specification
 * section 16). Each is a `ScheduledJob`, bounded by its run bound and the stop signal, working in
 * steps of one transaction each on `intelligence` tables only: no producer's transaction waits on
 * or fails with it (section 17).
 *
 * - `ComputeMetrics` (`intelligence.compute-metrics`): for the `CURRENT` projection, under a
 *   `FOR UPDATE` lock that excludes the fact writers, first the staleness check (D-5): if a fact
 *   lies in a period whose stored value did not count it (an event applied after the value was
 *   written), the projection is marked `STALE` (`markStale`, audited) and nothing is computed; a
 *   stale projection is not served until staff run `RebuildProjection`. Otherwise, for each stored
 *   definition version of the metric list, each closed UTC day and each market, the value is
 *   recorded with every counted event as a source (`metricValueFor`), and the watermark moves to
 *   the newest fact (D-3).
 * - `RebuildAnalyticsProjection` (`intelligence.rebuild-analytics-projection`): for a `PENDING` or
 *   `REBUILDING` projection, replays the recorded events of the eight types from the
 *   `CanonicalEventSource` in source order, a page per transaction, recording each fact and moving
 *   the watermark to the page's last event; then, when the watermark is the source head read in the
 *   same transaction and every closed period has its values, completes the build (`completeBuild`
 *   or `completeRebuild`: invariant 6), audited, with `PROJECTION_REBUILT` for a rebuild.
 *
 * **A period** is one UTC day; it is closed once it ended more than the settle margin ago (an
 * engineering setting). A value is written once and never overwritten. A `RATIO` whose denominator
 * counted nothing has no value (the schema refuses a zero denominator), and a period with no event
 * of a `COUNT` has none either: an absent value is "no event", never a stored zero.
 *
 * **Idempotency.** A fact per source event, a value per definition version, period and market, the
 * watermark and the state by compare-and-set under the row lock. **Retry and backoff.** The next
 * run (the interval) resumes from the stored watermark and the periods still without a value.
 * **Timeout.** The run bound, checked between steps. No statement timeout bounds a step itself
 * (lead item G-INT-005-2). **Terminal failure.** A contract
 * fault (a `TypeError`: a malformed source answer, a broken invariant) or a refusing source ends
 * the run `partial` with its code; the projection stays not served, and nothing half-done is
 * visible (each step's transaction rolled back). The numbers are engineering settings, never
 * founder values.
 */

export const COMPUTE_METRICS_JOB = 'intelligence.compute-metrics';
export const REBUILD_PROJECTION_JOB = 'intelligence.rebuild-analytics-projection';
export const COMPUTE_METRICS_JOB_NAME = 'intelligence-compute-metrics';
export const REBUILD_PROJECTION_JOB_NAME = 'intelligence-rebuild-analytics-projection';

export interface IntelligenceJobSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Events replayed and periods computed in one transaction; a bound on one step. */
  readonly pageSize: number;
  /** How long after a UTC day ended it is treated as closed (D-4). */
  readonly settleMs: number;
}

/** The engineering defaults (plan section 6): every 5 min, at most 45 s a run, 200 a step, 6 h. */
export const DEFAULT_INTELLIGENCE_JOB_SETTINGS: IntelligenceJobSettings = Object.freeze({
  intervalMs: 300_000,
  runBoundMs: 45_000,
  pageSize: 200,
  settleMs: 21_600_000,
});

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/** Refuses (a `TypeError` naming the setting, never its value) settings the jobs cannot run with. */
export function validateIntelligenceJobSettings(settings: unknown): IntelligenceJobSettings {
  const s = isRecord(settings) ? settings : {};
  const fail = (setting: string): never => {
    throw new TypeError(`intelligence job settings: ${setting} is invalid`);
  };
  if (!wholeIn(s.intervalMs, 1_000, 3_600_000)) fail('intervalMs');
  if (!wholeIn(s.runBoundMs, 1_000, 600_000)) fail('runBoundMs');
  if (!wholeIn(s.pageSize, 1, 1_000)) fail('pageSize');
  if (!wholeIn(s.settleMs, 0, 604_800_000)) fail('settleMs');
  return Object.freeze({
    intervalMs: s.intervalMs as number,
    runBoundMs: s.runBoundMs as number,
    pageSize: s.pageSize as number,
    settleMs: s.settleMs as number,
  });
}

export interface IntelligenceJobDeps {
  readonly runtime: IntelligenceRuntime;
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly settings: IntelligenceJobSettings;
}

const DAY_MS = 86_400_000;

const stopped = (context: JobRunContext): boolean =>
  context.signal.aborted || context.boundReached();

function warn(runtime: IntelligenceRuntime, message: string, fields: Record<string, string>): void {
  try {
    runtime.logger.warn(message, fields);
  } catch {
    // telemetry never fails the run
  }
}

/** A step that failed: its stable code (a contract fault is named as one), never a value. */
const codeOf = (error: unknown): string =>
  isAppError(error) ? error.code : error instanceof TypeError ? 'CONTRACT_FAULT' : 'INTERNAL';

/** The fact types (event constants) a catalogue entry counts; an unknown event type is a fault. */
function factTypesOf(eventTypes: readonly string[]): readonly string[] {
  return eventTypes.map((eventType) => {
    const factType = factTypeOf(eventType);
    if (factType === undefined) {
      throw new TypeError('the metric list counts an event type that is not projected');
    }
    return factType;
  });
}

interface StoredDefinition {
  readonly entry: MetricCatalogEntry;
  readonly definition: MetricDefinition;
  readonly numerator: readonly string[];
  readonly denominator: readonly string[] | null;
}

/** The definition versions of the metric list that staff have recorded (`DefineMetric`). */
async function storedDefinitions(
  runtime: IntelligenceRuntime,
  tx: Transaction,
): Promise<readonly StoredDefinition[]> {
  const stored: StoredDefinition[] = [];
  for (const entry of METRIC_CATALOG) {
    const definition = await runtime.metrics.findMetricDefinition(
      tx,
      entry.metricKey,
      entry.definitionVersion,
    );
    if (definition === undefined) continue;
    stored.push({
      entry,
      definition,
      numerator: factTypesOf(entry.numeratorEvents),
      denominator: entry.denominatorEvents === null ? null : factTypesOf(entry.denominatorEvents),
    });
  }
  return stored;
}

const countedTypes = (d: StoredDefinition): readonly string[] => [
  ...new Set([...d.numerator, ...(d.denominator ?? [])]),
];

/**
 * D-4: the values of up to `limit` closed periods that have none, in the caller's transaction and
 * under its lock on the projection. Returns how many were written and whether the budget ran out
 * (more may remain).
 */
export async function computeValues(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  projection: EventProjection,
  definitions: readonly StoredDefinition[],
  options: { readonly now: Date; readonly settleMs: number; readonly limit: number },
): Promise<{ readonly written: number; readonly more: boolean }> {
  const closedBefore = new Date(options.now.getTime() - options.settleMs);
  let budget = options.limit;
  let written = 0;
  for (const d of definitions) {
    if (budget === 0) return { written, more: true };
    const periods = await runtime.metrics.listUncomputedPeriods(tx, {
      eventProjectionId: projection.id,
      metricDefinitionId: d.definition.id,
      // a ratio has a value only where its denominator counted something; a count where it did
      periodFactTypes: d.denominator ?? d.numerator,
      closedBefore,
      limit: budget,
    });
    for (const period of periods) {
      const periodEnd = new Date(period.periodStart.getTime() + DAY_MS);
      const facts = await runtime.projections.listFactsInPeriod(tx, {
        eventProjectionId: projection.id,
        factTypes: countedTypes(d),
        periodStart: period.periodStart,
        periodEnd,
        marketId: period.marketId,
      });
      const numerator = facts.filter((f) => d.numerator.includes(f.factType)).length;
      const denominator =
        d.denominator === null
          ? null
          : facts.filter((f) => d.denominator?.includes(f.factType)).length;
      const value = metricValueFor(
        d.definition,
        { metricKey: d.entry.metricKey, definitionVersion: d.entry.definitionVersion },
        {
          eventProjectionId: projection.id,
          periodStart: period.periodStart,
          periodEnd,
          marketId: period.marketId,
          serviceRegionId: null,
          numerator,
          denominator,
          computedAt: options.now,
          sourceEventIds: [...new Set(facts.map((f) => f.sourceEventId))].sort(),
        },
      );
      await runtime.metrics.recordMetricValue(tx, value);
      written += 1;
    }
    budget -= periods.length;
  }
  return { written, more: budget === 0 };
}

/** Source order: the instant to the millisecond, then the event id (plan D-6). */
function isAfter(position: FactPosition, projection: EventProjection): boolean {
  if (projection.lastSourceEventId === null || projection.lastSourceOccurredAt === null) {
    return true;
  }
  const delta = position.occurredAt.getTime() - projection.lastSourceOccurredAt.getTime();
  return delta > 0 || (delta === 0 && position.sourceEventId > projection.lastSourceEventId);
}

/** The projection of the key under the lock that excludes every fact writer. */
async function lockedProjection(
  runtime: IntelligenceRuntime,
  tx: Transaction,
): Promise<EventProjection> {
  const ensured = await runtime.projections.ensureProjection(tx, OPERATIONAL_EVENT_COUNTS);
  const projection = await runtime.projections.lockProjection(tx, ensured.id, 'UPDATE');
  if (projection === undefined) throw new Error('the projection cannot be locked');
  return projection;
}

interface Tally {
  steps: number;
  written: number;
  replayed: number;
  marked_stale: number;
  completed: number;
  failed: number;
  codes: Set<string>;
}

const newTally = (): Tally => ({
  steps: 0,
  written: 0,
  replayed: 0,
  marked_stale: 0,
  completed: 0,
  failed: 0,
  codes: new Set(),
});

function result(tally: Tally, interrupted: boolean): JobRunResult {
  return Object.freeze({
    outcome: tally.failed > 0 ? 'partial' : interrupted ? 'interrupted' : 'succeeded',
    summary: {
      steps: tally.steps,
      values_written: tally.written,
      events_replayed: tally.replayed,
      marked_stale: tally.marked_stale,
      completed: tally.completed,
      failed: tally.failed,
      error_codes: [...tally.codes].sort(),
    },
  });
}

/** Runs `step` until it reports no more work, the run is stopped, or a step fails. */
async function runSteps(
  deps: IntelligenceJobDeps,
  context: JobRunContext,
  job: string,
  step: (tx: Transaction, tally: Tally) => Promise<boolean>,
): Promise<JobRunResult> {
  const tally = newTally();
  for (;;) {
    if (stopped(context)) return result(tally, true);
    try {
      // the step's counts are kept only when its transaction committed
      const attempt = newTally();
      const more = await deps.database.transaction((tx) => step(tx, attempt));
      tally.steps += 1;
      tally.written += attempt.written;
      tally.replayed += attempt.replayed;
      tally.marked_stale += attempt.marked_stale;
      tally.completed += attempt.completed;
      for (const code of attempt.codes) tally.codes.add(code);
      if (attempt.codes.size > 0) tally.failed += 1;
      if (!more) return result(tally, false);
    } catch (error) {
      const code = codeOf(error);
      tally.failed += 1;
      tally.codes.add(code);
      warn(deps.runtime, 'intelligence job step failed', {
        job,
        error_code: code,
        aggregate_type: 'EventProjection',
      });
      return result(tally, false);
    }
  }
}

async function auditMove(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  actor: SystemActor,
  action: string,
  before: EventProjection,
  after: EventProjection,
  operation: string,
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'system', id: actor.actorId },
    action,
    resource: { type: 'event_projection', id: after.id },
    before: {
      projection_key: before.projectionKey,
      state: before.state,
      version: before.version,
    },
    after: {
      projection_key: after.projectionKey,
      state: after.state,
      version: after.version,
      operations: [operation],
    },
  });
}

export function createComputeMetricsJob(deps: IntelligenceJobDeps): ScheduledJob {
  const { runtime, settings } = deps;
  const actor = systemActorOf(runtime, COMPUTE_METRICS_JOB);
  return Object.freeze({
    name: COMPUTE_METRICS_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run: (context: JobRunContext): Promise<JobRunResult> =>
      runSteps(deps, context, COMPUTE_METRICS_JOB, async (tx, tally) => {
        const projection = await lockedProjection(runtime, tx);
        // a projection being built or rebuilt is the rebuild job's; a stale one waits for staff
        if (projection.state !== SERVABLE_PROJECTION_STATE) return false;
        const definitions = await storedDefinitions(runtime, tx);
        for (const d of definitions) {
          const late = await runtime.metrics.hasUncountedFact(tx, {
            eventProjectionId: projection.id,
            metricDefinitionId: d.definition.id,
            factTypes: countedTypes(d),
          });
          if (!late) continue;
          // D-5: a stored value no longer reflects its source; marked, never recomputed in place
          const move = markStale(projection);
          const stale = await runtime.projections.saveProjectionState(tx, move.change);
          await auditMove(
            runtime,
            tx,
            actor,
            'intelligence.projection.marked-stale',
            projection,
            stale,
            move.transition.operation,
          );
          tally.marked_stale += 1;
          return false;
        }
        const computed = await computeValues(runtime, tx, projection, definitions, {
          now: runtime.clock(),
          settleMs: settings.settleMs,
          limit: settings.pageSize,
        });
        tally.written += computed.written;
        const newest = await runtime.projections.newestFact(tx, projection.id);
        if (newest !== undefined && isAfter(newest, projection)) {
          await runtime.projections.advanceWatermark(tx, {
            id: projection.id,
            expectedVersion: projection.version,
            sourceEventId: newest.sourceEventId,
            occurredAt: newest.occurredAt,
          });
        }
        return computed.more;
      }),
  });
}

/** A source answer is another owner's: checked before it is used (a `TypeError` otherwise). */
function assertEvents(value: unknown, limit: number): asserts value is readonly CanonicalEvent[] {
  const ok =
    Array.isArray(value) &&
    value.length <= limit &&
    value.every(
      (e: unknown) =>
        isRecord(e) &&
        isUuid(e.eventId) &&
        typeof e.eventType === 'string' &&
        isDate(e.occurredAt) &&
        (e.marketId === null || isUuid(e.marketId)),
    );
  if (!ok) throw new TypeError('the canonical event source answered a malformed page');
}

function headOf(value: unknown): SourceHead {
  if (value === null) return Object.freeze({ kind: 'EMPTY' });
  if (isRecord(value) && isUuid(value.sourceEventId) && isDate(value.occurredAt)) {
    return Object.freeze({
      kind: 'AT',
      eventId: value.sourceEventId,
      occurredAt: value.occurredAt,
    });
  }
  throw new TypeError('the canonical event source answered a malformed head');
}

const atHead = (projection: EventProjection, head: SourceHead): boolean =>
  head.kind === 'EMPTY'
    ? projection.lastSourceEventId === null
    : projection.lastSourceEventId === head.eventId &&
      projection.lastSourceOccurredAt?.getTime() === head.occurredAt.getTime();

export function createRebuildProjectionJob(deps: IntelligenceJobDeps): ScheduledJob {
  const { runtime, settings } = deps;
  const actor = systemActorOf(runtime, REBUILD_PROJECTION_JOB);
  const eventTypes = Object.freeze(Object.values(PROJECTED_EVENT_TYPES));
  return Object.freeze({
    name: REBUILD_PROJECTION_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run: (context: JobRunContext): Promise<JobRunResult> =>
      runSteps(deps, context, REBUILD_PROJECTION_JOB, async (tx, tally) => {
        let projection = await lockedProjection(runtime, tx);
        if (projection.state !== 'PENDING' && projection.state !== 'REBUILDING') return false;
        const rebuilding = projection.state === 'REBUILDING';
        const source = runtime.eventSource;
        if (source === undefined) {
          throw new TypeError('no canonical event source is composed (FIX-INT-004 D-6)');
        }
        // found before any write: a rebuild that could not announce itself never completes
        const outbox = rebuilding ? requireOutbox(runtime, 'RebuildAnalyticsProjection') : null;

        const after: FactPosition | null =
          projection.lastSourceEventId === null || projection.lastSourceOccurredAt === null
            ? null
            : {
                sourceEventId: projection.lastSourceEventId,
                occurredAt: projection.lastSourceOccurredAt,
              };
        const page: unknown = await source.readAfter(tx, {
          eventTypes,
          after,
          limit: settings.pageSize,
        });
        assertEvents(page, settings.pageSize);
        let previous = after;
        for (const event of page) {
          const position = { sourceEventId: event.eventId, occurredAt: event.occurredAt };
          // the watermark never moves ahead of a gap: the page must be in source order (D-3)
          if (
            previous !== null &&
            !isAfter(position, {
              ...projection,
              lastSourceEventId: previous.sourceEventId,
              lastSourceOccurredAt: previous.occurredAt,
            })
          ) {
            throw new TypeError('the canonical event source answered a page out of source order');
          }
          previous = position;
          const factType = factTypeOf(event.eventType);
          if (factType === undefined) {
            throw new TypeError('the canonical event source answered an event type not asked for');
          }
          await runtime.projections.recordFact(
            tx,
            derivedFact({
              eventProjectionId: projection.id,
              factType,
              sourceEventId: event.eventId,
              sourceEventType: factType,
              occurredAt: event.occurredAt,
              marketId: event.marketId,
              serviceRegionId: null,
            }),
          );
        }
        tally.replayed += page.length;
        if (previous !== null && page.length > 0) {
          projection = await runtime.projections.advanceWatermark(tx, {
            id: projection.id,
            expectedVersion: projection.version,
            sourceEventId: previous.sourceEventId,
            occurredAt: previous.occurredAt,
          });
        }
        if (page.length === settings.pageSize) return true;

        // invariant 6: complete only at the head this transaction read
        const head = headOf(await source.readNewest(tx, { eventTypes }));
        if (!atHead(projection, head)) {
          // an event recorded since the page was read is replayed by the next step; a watermark
          // the source no longer reaches (its rows expired) cannot complete and is reported
          if (page.length > 0) return true;
          tally.codes.add('WATERMARK_NOT_AT_HEAD');
          return false;
        }
        const computed = await computeValues(
          runtime,
          tx,
          projection,
          await storedDefinitions(runtime, tx),
          { now: runtime.clock(), settleMs: settings.settleMs, limit: settings.pageSize },
        );
        tally.written += computed.written;
        if (computed.more) return true;

        const move = rebuilding
          ? completeRebuild(projection, head)
          : completeBuild(projection, head);
        const current = await runtime.projections.saveProjectionState(tx, move.change);
        await auditMove(
          runtime,
          tx,
          actor,
          rebuilding ? 'intelligence.projection.rebuilt' : 'intelligence.projection.built',
          projection,
          current,
          move.transition.operation,
        );
        if (outbox !== null) await outbox.append(tx, projectionRebuiltEvent(actor, current));
        tally.completed += 1;
        return false;
      }),
  });
}
