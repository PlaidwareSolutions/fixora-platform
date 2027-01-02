import { BROWSER_SIGN_IN_ALERTS } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { Logger } from '@fixora/platform-observability';
import { resolveQuietJobFailure } from '@fixora/platform-outbox';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

/**
 * G-PROD-006-4: closes the records of failing browser sign-ins, which `fixora-api` opens from what the
 * apps report. No report says that a sign-in works again, because anybody could send that one too, so a
 * record closes once none renewed it for a day.
 */
export const BROWSER_SIGN_IN_CLOSING_JOB_NAME = 'browser-sign-in-closing';

/** A demo value until the owner decides it with the other alert values (OD-W11-22). */
export const BROWSER_SIGN_IN_QUIET_MS = 24 * 60 * 60_000;

/** The interval of the other checks; engineering constants. */
export const BROWSER_SIGN_IN_CLOSING_SETTINGS = Object.freeze({
  intervalMs: 5 * 60_000,
  runBoundMs: 30_000,
});

export function createBrowserSignInClosingJob(deps: {
  readonly database: Database;
  readonly logger: Logger;
}): ScheduledJob {
  async function run(context: JobRunContext): Promise<JobRunResult> {
    if (context.signal.aborted) return { outcome: 'interrupted', summary: {} };
    try {
      const closed = await deps.database.transaction(async (tx) => {
        let count = 0;
        for (const { jobType, jobId } of Object.values(BROWSER_SIGN_IN_ALERTS)) {
          const quietMs = BROWSER_SIGN_IN_QUIET_MS;
          if (await resolveQuietJobFailure(tx, { jobType, jobId, quietMs })) count += 1;
        }
        return count;
      });
      return { outcome: 'succeeded', summary: { closed } };
    } catch (error) {
      const error_code = isAppError(error) ? error.code : 'INTERNAL';
      deps.logger.error(
        'records of failing browser sign-ins not checked; the next run tries again',
        {
          error_code,
        },
      );
      return { outcome: 'failed', summary: { error_code } };
    }
  }
  return Object.freeze({
    name: BROWSER_SIGN_IN_CLOSING_JOB_NAME,
    ...BROWSER_SIGN_IN_CLOSING_SETTINGS,
    run,
  });
}
