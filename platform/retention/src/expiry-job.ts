import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, JsonValue } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import { type Logger, type Telemetry, describeError } from '@fixora/platform-observability';
import { recordJobFailure, resolveJobFailure } from '@fixora/platform-outbox';
import {
  type JobRunContext,
  type JobRunResult,
  type RunOutcome,
  type ScheduledJob,
  runFailureCode,
} from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import type { RetentionExpirySettings } from './config.js';
import {
  RETENTION_CLASS_FAILURES,
  RETENTION_OVERDUE_OLDEST_AGE,
  RETENTION_ROWS_EXPIRED,
} from './metrics.js';
import { MAX_RETENTION_BATCH_SIZE, RETENTION_EXPIRY_ACTOR_KEY } from './operation.js';
import type { RetentionOperation } from './operation.js';
import {
  type ActiveRetentionClass,
  RETENTION_CLASSES,
  type RetentionRegistry,
  activeRetentionClasses,
} from './registry.js';
import {
  type RetentionBindings,
  RetentionRegistryError,
  validateRetentionBindings,
  validateRetentionBudget,
  validateRetentionRegistry,
} from './validate.js';
import { describeWindow, readRetentionCutoff } from './window.js';

/** The scheduled job's name, also the `job_type` of its failure records (decision D9). */
export const RETENTION_EXPIRY_JOB_NAME = 'retention-expiry';

/** The audit action of one committed batch (decision D9). */
export const RETENTION_EXPIRE_ACTION = 'retention.expire';

export interface RetentionExpiryJobOptions {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly settings: RetentionExpirySettings;
  /** The deployable's operations, by class id: exactly one per active class. */
  readonly bindings: RetentionBindings;
  /** The registry the job runs; `RETENTION_CLASSES` by default (a test passes a copy with a test class). */
  readonly registry?: RetentionRegistry;
}

/** How one class ended in a run; `not_run` when the run stopped before reaching it. */
export type ClassOutcome = 'completed' | 'failed' | 'interrupted' | 'not_run';

/** One class's part of the run summary: counts and a stable code, never a key or identifier. */
export interface ClassSummary {
  readonly data_class: string;
  readonly outcome: ClassOutcome;
  readonly batches: number;
  readonly deleted: number;
  /** The class used its whole share of the run's batch budget with rows left; the next run continues. */
  readonly limited: boolean;
  readonly error_code?: string;
}

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function assertSettings(settings: unknown): asserts settings is RetentionExpirySettings {
  if (!isRecord(settings)) {
    throw new TypeError('createRetentionExpiryJob: settings must be an object');
  }
  if (!wholeIn(settings.intervalMs, 1, 2_147_483_647)) {
    throw new TypeError('createRetentionExpiryJob: settings.intervalMs must be a positive integer');
  }
  if (!wholeIn(settings.batchSize, 1, MAX_RETENTION_BATCH_SIZE)) {
    throw new TypeError(
      `createRetentionExpiryJob: settings.batchSize must be an integer from 1 to ${String(MAX_RETENTION_BATCH_SIZE)}`,
    );
  }
  if (!wholeIn(settings.maxBatchesPerRun, 1, Number.MAX_SAFE_INTEGER)) {
    throw new TypeError(
      'createRetentionExpiryJob: settings.maxBatchesPerRun must be a positive integer',
    );
  }
  if (
    !wholeIn(settings.runBoundMs, 1, Number.MAX_SAFE_INTEGER) ||
    settings.runBoundMs >= settings.intervalMs
  ) {
    throw new TypeError(
      'createRetentionExpiryJob: settings.runBoundMs must be a positive integer shorter than intervalMs',
    );
  }
}

/** The stop the run has reached, if any: the scheduler's signal or the run bound. */
const stopped = (context: JobRunContext): boolean =>
  context.signal.aborted || context.boundReached();

/**
 * The retention expiry job (FIX-DATA-007, decisions D9 and D16), scheduled by
 * `@fixora/platform-scheduler`. Creating it validates the registry, the bindings and the batch
 * budget and throws a `RetentionRegistryError` with every finding, so the worker refuses to start.
 *
 * One run takes the active classes in registry order. Each class may use
 * `floor(remaining budget / classes still to run)` batches, so the run never exceeds
 * `maxBatchesPerRun` and a backlog in one class never starves the next. A batch is one transaction:
 * read `asOf` and the cutoff on the database clock, call the owner's `expire` as the system actor
 * `retention-expiry`, and, when it deleted rows, write one audit record (`retention.expire`, resource
 * `{ type: <class id>, id: <run correlation id> }`, counts only). A class stops on a short batch, on
 * its share, on the run bound or on the signal; then `oldestOverdue` sets
 * `retention.overdue.oldest_age`. A class that throws rolls its batch back with its audit record, is
 * counted in `retention.class.failures`, opens or updates its `platform.job_failures` record
 * (`retention-expiry` / class id, with the consecutive failures counted in this process) and the run
 * continues; a class that completes resolves that record. The run is `succeeded`, `partial`, `failed`
 * or `interrupted` (the run bound or the signal).
 */
export function createRetentionExpiryJob(options: RetentionExpiryJobOptions): ScheduledJob {
  if (!isRecord(options))
    throw new TypeError('createRetentionExpiryJob: options must be an object');
  const database: unknown = options.database;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createRetentionExpiryJob: database must be a Database');
  }
  if (!isRecord(options.logger) || typeof options.logger.warn !== 'function') {
    throw new TypeError('createRetentionExpiryJob: logger must be a Logger');
  }
  if (!isRecord(options.telemetry) || typeof options.telemetry.counter !== 'function') {
    throw new TypeError('createRetentionExpiryJob: telemetry must be a Telemetry');
  }
  assertSettings(options.settings);
  const registry = options.registry ?? RETENTION_CLASSES;
  const registryFindings = validateRetentionRegistry(registry);
  const findings =
    registryFindings.length > 0
      ? registryFindings
      : [
          ...validateRetentionBindings(registry, options.bindings),
          ...validateRetentionBudget(registry, options.settings.maxBatchesPerRun),
        ];
  if (findings.length > 0) throw new RetentionRegistryError(findings);

  const { logger, telemetry, settings } = options;
  const db = options.database;
  const actor = Object.freeze({
    type: 'system' as const,
    id: systemActorId(RETENTION_EXPIRY_ACTOR_KEY),
  });
  const classes = activeRetentionClasses(registry);
  /** Each active class with its bound operation, in run order (the bindings were validated above). */
  const plan = classes.map((entry) => {
    const operation = options.bindings[entry.id];
    if (operation === undefined) {
      throw new RetentionRegistryError([
        { code: 'RETENTION_OPERATION_UNBOUND', classId: entry.id },
      ]);
    }
    return Object.freeze({ entry, operation });
  });
  const expired = telemetry.counter(RETENTION_ROWS_EXPIRED);
  const failures = telemetry.counter(RETENTION_CLASS_FAILURES);
  const overdue = telemetry.gauge(RETENTION_OVERDUE_OLDEST_AGE);
  const observe = (record: () => void): void => {
    try {
      record();
    } catch {
      // telemetry never fails the work it observes
    }
  };
  /** Consecutive failed runs per class, in this process (decision D9); reset on success and on restart. */
  const consecutive = new Map<string, number>();

  logger.info('retention expiry job ready', {
    active_classes: classes.map((entry) => entry.id),
    deferred_classes: registry
      .filter((entry) => entry.status === 'deferred')
      .map((entry) => entry.id),
    interval_ms: settings.intervalMs,
    batch_size: settings.batchSize,
    max_batches_per_run: settings.maxBatchesPerRun,
    run_bound_ms: settings.runBoundMs,
  });

  /** One batch in one transaction: cutoff, delete, audit. Returns the rows deleted. */
  const batch = (
    entry: ActiveRetentionClass,
    operation: RetentionOperation,
    context: JobRunContext,
  ) =>
    db.transaction(async (tx) => {
      const { asOf, cutoff } = await readRetentionCutoff(tx, entry.window);
      const result: unknown = await operation.expire(tx, {
        actor,
        asOf,
        cutoff,
        batchSize: settings.batchSize,
      });
      const deleted = isRecord(result) ? result.deleted : undefined;
      if (!wholeIn(deleted, 0, settings.batchSize)) {
        throw new TypeError(
          `retention class ${entry.id}: expire must resolve with { deleted } between 0 and the batch size`,
        );
      }
      if (deleted > 0) {
        await recordAuditEvent(tx, {
          actor,
          action: RETENTION_EXPIRE_ACTION,
          resource: { type: entry.id, id: context.correlationId },
          after: {
            deleted,
            cutoff: cutoff.toISOString(),
            window: describeWindow(entry.window),
            source: entry.source,
          },
        });
      }
      return deleted;
    });

  const readOverdueAge = (entry: ActiveRetentionClass, operation: RetentionOperation) =>
    db.transaction(async (tx) => {
      const window = await readRetentionCutoff(tx, entry.window);
      const due = await operation.oldestOverdue(tx, window);
      return due === null ? 0 : Math.max(0, window.asOf.getTime() - due.getTime());
    });

  const runClass = async (
    entry: ActiveRetentionClass,
    operation: RetentionOperation,
    share: number,
    context: JobRunContext,
  ): Promise<ClassSummary> => {
    const labels = { data_class: entry.id };
    let batches = 0;
    let deleted = 0;
    let drained = false;
    let interrupted = false;
    try {
      while (batches < share) {
        if (stopped(context)) {
          interrupted = true;
          break;
        }
        const count = await batch(entry, operation, context);
        batches += 1;
        deleted += count;
        if (count > 0) {
          observe(() => {
            expired.add(count, labels);
          });
        }
        if (count < settings.batchSize) {
          drained = true;
          break;
        }
      }
      if (!context.signal.aborted) {
        const ageMs = await readOverdueAge(entry, operation);
        observe(() => {
          overdue.set(ageMs, labels);
        });
      }
      if (interrupted) {
        return Object.freeze({
          data_class: entry.id,
          outcome: 'interrupted',
          batches,
          deleted,
          limited: false,
        });
      }
      await db.transaction((tx) => resolveJobFailure(tx, RETENTION_EXPIRY_JOB_NAME, entry.id));
      consecutive.delete(entry.id);
      return Object.freeze({
        data_class: entry.id,
        outcome: 'completed',
        batches,
        deleted,
        limited: !drained,
      });
    } catch (error) {
      const code = runFailureCode(error);
      const attempts = (consecutive.get(entry.id) ?? 0) + 1;
      consecutive.set(entry.id, attempts);
      observe(() => {
        failures.add(1, { data_class: entry.id, error_code: code });
      });
      logger.warn('retention class failed; its batch rolled back and the run continues', {
        data_class: entry.id,
        batches_committed: batches,
        consecutive_failures: attempts,
        ...describeError(error),
      });
      try {
        await db.transaction((tx) =>
          recordJobFailure(tx, {
            jobType: RETENTION_EXPIRY_JOB_NAME,
            jobId: entry.id,
            entityType: null,
            entityId: null,
            code,
            attemptCount: attempts,
            failedAt: new Date(),
            correlationId: context.correlationId,
          }),
        );
      } catch (recordError) {
        logger.error('retention class failure could not be recorded in platform.job_failures', {
          data_class: entry.id,
          ...describeError(recordError),
        });
      }
      return Object.freeze({
        data_class: entry.id,
        outcome: 'failed',
        batches,
        deleted,
        limited: false,
        error_code: code,
      });
    }
  };

  return Object.freeze({
    name: RETENTION_EXPIRY_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const list: ClassSummary[] = [];
      let remaining = settings.maxBatchesPerRun;
      let halted = false;
      for (const [index, { entry, operation }] of plan.entries()) {
        if (halted || stopped(context)) {
          halted = true;
          list.push({
            data_class: entry.id,
            outcome: 'not_run',
            batches: 0,
            deleted: 0,
            limited: false,
          });
          continue;
        }
        const share = Math.floor(remaining / (plan.length - index));
        const summary = await runClass(entry, operation, share, context);
        list.push(summary);
        remaining -= summary.batches;
        if (summary.outcome === 'interrupted') halted = true;
      }
      const failed = list.filter((summary) => summary.outcome === 'failed').length;
      const outcome: RunOutcome = halted
        ? 'interrupted'
        : failed === 0
          ? 'succeeded'
          : failed === list.length
            ? 'failed'
            : 'partial';
      const summary: JsonValue = {
        batches: list.reduce((sum, entry) => sum + entry.batches, 0),
        deleted: list.reduce((sum, entry) => sum + entry.deleted, 0),
        // an array, so the run order survives jsonb, which reorders object keys
        classes: list as unknown as JsonValue,
      };
      return Object.freeze({ outcome, summary });
    },
  });
}
