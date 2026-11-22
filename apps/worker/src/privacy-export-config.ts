import type { ExportCleanupSummary } from '@fixora/domain-customer-identity/application';
import {
  ConfigError,
  type ConfigFinding,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';
import { systemActorId } from '@fixora/platform-events';
import type { Logger } from '@fixora/platform-observability';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

const OWNER = 'FIX-ID-006';
const SECTION = 'privacy_export_job';

/**
 * The `privacy_export_job` configuration category (FIX-ID-006 Part C activation): the cadence of
 * the worker's two export jobs, the assembly (`privacy-export-preparation`) and the object cleanup
 * (`privacy-export-cleanup`). Engineering values, optional together: unset, the worker schedules
 * neither job. They are set only with the `privacy_export` and `storage` keys
 * (`privacyExportJobSettingsFrom` and the bootstrap refuse any other combination).
 */
export const privacyExportJobSection = defineSection('privacy_export_job', {
  PRIVACY_EXPORT_JOB_INTERVAL_MS: field
    .integer({
      min: 60_000,
      max: 86_400_000,
      description:
        'Time from the end of one privacy export job run to the start of the next, in milliseconds; at most one day; set with PRIVACY_EXPORT_JOB_RUN_BOUND_MS or not at all',
      owner: OWNER,
    })
    .optional(),
  PRIVACY_EXPORT_JOB_RUN_BOUND_MS: field
    .integer({
      min: 1_000,
      max: 86_400_000,
      description:
        'Longest one privacy export job run continues before it stops between requests, in milliseconds; shorter than the interval',
      owner: OWNER,
    })
    .optional(),
});

export type PrivacyExportJobConfig = SectionValues<typeof privacyExportJobSection.fields>;

export interface PrivacyExportJobSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
}

/** The two jobs' cadence, or `undefined` while neither key is set; a half set or a bound not below the interval is refused. */
export function privacyExportJobSettingsFrom(
  config: PrivacyExportJobConfig,
): PrivacyExportJobSettings | undefined {
  const intervalMs = config.PRIVACY_EXPORT_JOB_INTERVAL_MS;
  const runBoundMs = config.PRIVACY_EXPORT_JOB_RUN_BOUND_MS;
  if (intervalMs === undefined && runBoundMs === undefined) return undefined;
  if (intervalMs === undefined || runBoundMs === undefined) {
    const findings: ConfigFinding[] = [
      {
        code: 'CONFIG_MISSING',
        section: SECTION,
        key:
          intervalMs === undefined
            ? 'PRIVACY_EXPORT_JOB_INTERVAL_MS'
            : 'PRIVACY_EXPORT_JOB_RUN_BOUND_MS',
        message: 'is set together with the other privacy export job key or not at all',
        owner: OWNER,
      },
    ];
    throw new ConfigError(findings);
  }
  if (runBoundMs >= intervalMs) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: SECTION,
        key: 'PRIVACY_EXPORT_JOB_RUN_BOUND_MS',
        message: 'must be shorter than PRIVACY_EXPORT_JOB_INTERVAL_MS',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({ intervalMs, runBoundMs });
}

/**
 * The finding raised when the export keys are not set as one whole: the runtime settings, the job
 * cadence and the object store are all present or all absent in the worker.
 */
export function privacyExportIncomplete(missing: readonly ('settings' | 'job' | 'storage')[]) {
  const KEY = {
    settings: ['privacy_export', 'PRIVACY_EXPORT_FAIL_AFTER_MS'],
    job: [SECTION, 'PRIVACY_EXPORT_JOB_INTERVAL_MS'],
    storage: ['storage', 'R2_BUCKET'],
  } as const;
  return new ConfigError(
    missing.map((part) => ({
      code: 'CONFIG_MISSING' as const,
      section: KEY[part][0],
      key: KEY[part][1],
      message:
        'the privacy export needs its settings, its job cadence and the storage keys together',
      owner: OWNER,
    })),
  );
}

export const PRIVACY_EXPORT_CLEANUP_JOB_NAME = 'privacy-export-cleanup';
export const PRIVACY_EXPORT_CLEANUP_BATCH = 20;
const CLEANUP_ACTOR_KEY = 'customer-identity.export-cleanup';

export interface ExportCleanupJobOptions {
  readonly settings: PrivacyExportJobSettings;
  readonly logger: Logger;
  /** The Customer & Identity worker's pass (actor `customer-identity.export-cleanup`). */
  readonly runPass: (options: {
    readonly actor: unknown;
    readonly batchSize: number;
    readonly signal?: AbortSignal;
  }) => Promise<ExportCleanupSummary>;
}

/**
 * The scheduled form of `runExportObjectCleanupPass` (runbook `account-erasure.md`: the pass is
 * part of activation, since nothing else deletes the objects of expired, failed or erased exports).
 * ONE pass per run. The pass also re-visits requests it already cleaned (for 30 days, to catch a
 * section written late) and counts them as deleted, so "repeat until nothing is deleted" would
 * never end; a backlog larger than one batch drains over the following runs, never-cleaned
 * requests first. The pass stops between requests when the scheduler stops or the run bound is used.
 */
export function createExportCleanupJob(options: ExportCleanupJobOptions): ScheduledJob {
  const { settings, runPass } = options;
  // fail closed at construction: the actor must be registered before any run
  const actor = Object.freeze({ type: 'system' as const, id: systemActorId(CLEANUP_ACTOR_KEY) });
  const logger = options.logger.child({ job: PRIVACY_EXPORT_CLEANUP_JOB_NAME });

  async function run(context: JobRunContext): Promise<JobRunResult> {
    const none = { examined: 0, deleted: 0, retained: 0 };
    if (context.signal.aborted || context.boundReached()) {
      return { outcome: 'interrupted', summary: none };
    }
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(settings.runBoundMs)]);
    try {
      const pass = await runPass({ actor, batchSize: PRIVACY_EXPORT_CLEANUP_BATCH, signal });
      const summary = { examined: pass.examined, deleted: pass.deleted, retained: pass.retained };
      if (signal.aborted) return { outcome: 'interrupted', summary };
      return { outcome: pass.retained > 0 ? 'partial' : 'succeeded', summary };
    } catch (error) {
      logger.warn('privacy export cleanup pass failed; the next run retries', {
        error_code:
          typeof error === 'object' &&
          error !== null &&
          typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code
            : 'UNKNOWN',
      });
      return { outcome: 'failed', summary: none };
    }
  }

  return Object.freeze({
    name: PRIVACY_EXPORT_CLEANUP_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}
