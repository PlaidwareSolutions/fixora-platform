import { type Logger, describeError } from '@fixora/platform-observability';
import type { FinishedJobCleaner } from '@fixora/platform-queues';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

/**
 * The 30-day limit of finished background jobs (G-PROD-005-1; the owner's answer of 2026-12-24): a job
 * that ended, well or badly, leaves Redis within 30 days, whether or not its queue has traffic. Every
 * hour it asks all four queues, the AI worker's included, to drop what finished more than 29 days ago:
 * the day between is the room for a run that fails or a worker that is down. The shorter retention a
 * worker sets for its own queue (one day today) still applies when there is traffic.
 */
export const FINISHED_JOB_CLEANUP_JOB_NAME = 'finished-job-cleanup';

const DAY_MS = 24 * 3_600_000;
/** The owner's limit. */
export const FINISHED_JOB_LIMIT_MS = 30 * DAY_MS;

/** Engineering constants: no worker variable, so no deployment change. */
export const FINISHED_JOB_CLEANUP_SETTINGS = Object.freeze({
  intervalMs: 3_600_000,
  runBoundMs: 60_000,
  maxAgeMs: FINISHED_JOB_LIMIT_MS - DAY_MS,
});

export interface FinishedJobCleanupOptions {
  readonly cleaner: Pick<FinishedJobCleaner, 'clean'>;
  /** Whether Redis can be asked now: a command sent while it reconnects would only wait. */
  readonly isAvailable: () => boolean;
  readonly logger: Logger;
}

export function createFinishedJobCleanupJob(options: FinishedJobCleanupOptions): ScheduledJob {
  const { cleaner, isAvailable } = options;
  const { intervalMs, runBoundMs, maxAgeMs } = FINISHED_JOB_CLEANUP_SETTINGS;
  const logger = options.logger.child({ job: FINISHED_JOB_CLEANUP_JOB_NAME });
  async function run(context: JobRunContext): Promise<JobRunResult> {
    if (context.signal.aborted) return { outcome: 'interrupted', summary: { removed: 0 } };
    if (!isAvailable()) {
      logger.warn('finished jobs not cleaned: redis is not available; the next run tries again');
      return { outcome: 'failed', summary: { removed: 0 } };
    }
    const stop = AbortSignal.any([context.signal, AbortSignal.timeout(context.runBoundMs)]);
    const ended = new Promise<'ended'>((resolve) => {
      stop.addEventListener('abort', () => {
        resolve('ended');
      });
    });
    try {
      // a command can wait for Redis without end: the run ends at its bound all the same
      const cleaning = cleaner.clean(maxAgeMs, stop);
      cleaning.catch(() => undefined);
      const removed = await Promise.race([cleaning, ended]);
      if (removed === 'ended') return { outcome: 'interrupted', summary: { removed: null } };
      return { outcome: stop.aborted ? 'interrupted' : 'succeeded', summary: { removed } };
    } catch (error) {
      logger.warn('finished jobs not cleaned; the next run tries again', describeError(error));
      return { outcome: 'failed', summary: { removed: null } };
    }
  }
  return Object.freeze({ name: FINISHED_JOB_CLEANUP_JOB_NAME, intervalMs, runBoundMs, run });
}
