import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import type { Notification } from '../../domain/aggregates/model.js';
import { readRetryPolicy } from '../../domain/state-machines/delivery-rules.js';
import {
  NOTIFICATION_MACHINE,
  sourceOf,
  targetOf,
} from '../../domain/state-machines/transitions.js';
import { INBOX_STATE } from '../../domain/value-objects/vocabulary.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import type { CommandResult } from './runtime.js';
import type { NotificationCommandData } from './notification-commands.js';
import { actorIdOf } from './consumers.js';
import type { EngagementRuntime } from './runtime.js';

/**
 * The two built Engagement jobs of specification section 16 (FIX-ENG-004 plan D-8 to D-10, section
 * 6). Each is a `ScheduledJob`: bounded by the run bound and the stop signal, one notice per
 * transaction, a failure for one logged with its code while the run goes on (`partial`). No job is
 * time-based in the sense of OD-W7-10: neither sends a reminder, a digest or a re-contact; each acts
 * on a notice an event created, as soon as it can.
 *
 * - `SendNotification` (`engagement.send-notification`): the first in-app send of every `QUEUED`
 *   notice never withheld (D-8: a withheld notice is marked once and never retried, OD-ENG-003-01
 *   placeholder C), then the stale-`SENT` check: a notice whose latest attempt is still open after
 *   `staleSentAfterMs` is marked (`stale_flagged_at`, write-once) and recorded once for a person
 *   (`engagement.notification.stale-sent`), never completed or resent (FIX-ENG-003 hand-off).
 * - `RetryDelivery` (`engagement.retry-delivery`): `FAILED` -> the rule's one step (retry or final
 *   failure); `RETRYING` whose backoff has passed -> resend after the recheck, or abandon.
 *
 * **Idempotency.** Every step runs under an operation id derived from (job, notice[, attempt count]):
 * a crashed run replays as `unchanged`, a moved notice is not selected. **Backoff.** base doubled
 * after each failed attempt, capped, measured from the failed attempt's recorded outcome.
 * **Terminal failure.** `FAILED_FINAL` with its reason, escalated (invariant 6). The numbers are
 * engineering settings `fixora-worker` passes in (`validateDeliverySettings`), never founder values.
 */

export const SEND_NOTIFICATION_JOB = 'engagement.send-notification';
export const RETRY_DELIVERY_JOB = 'engagement.retry-delivery';
export const SEND_NOTIFICATION_JOB_NAME = 'engagement-send-notification';
export const RETRY_DELIVERY_JOB_NAME = 'engagement-retry-delivery';
export const STALE_SENT_ACTION = 'engagement.notification.stale-sent';

/**
 * The engineering cap on the configured retry budget (FIX-ENG-003 review m6): a bound on what a
 * configuration may say, not a product value. The configured budget itself is `fixora-worker`'s.
 */
export const MAX_RETRY_ATTEMPTS = 10;

export interface EngagementJobSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Notices one page loads; a bound on one run, not a business value. */
  readonly pageSize: number;
}

/**
 * Review m-5: the name the FIX-ENG-003 retry rule records for these settings. They are engineering
 * settings of the in-app delivery (which does not fail in practice), NOT a governed policy: no
 * version of them exists in Trust & Risk, and the `engineering.` prefix says so. The rule's input
 * shape (`policyName`, `policyVersion`) is FIX-ENG-003's and is filled here, never by configuration.
 */
export const ENGINEERING_RETRY_SETTINGS_NAME = 'engineering.in-app-delivery-retry';

/** What `fixora-worker` configures: engineering values only, never a founder or product count. */
export interface DeliveryRetryInput {
  /** Every attempt counts, the first included. */
  readonly maxAttempts: number;
  /** Raised when the engineering values change, so a recorded retry names the values it used. */
  readonly settingsVersion: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  /** How long an attempt may stay open before its notice is surfaced for a person. */
  readonly staleSentAfterMs: number;
}

export interface DeliveryRetrySettings {
  /** The `RetryPolicy` input of FIX-ENG-003, filled from the engineering settings. */
  readonly retryPolicy: {
    readonly policyName: string;
    readonly policyVersion: number;
    readonly maxAttempts: number;
  };
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  readonly staleSentAfterMs: number;
}

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/** Refuses (a `TypeError` naming the setting, never its value) a configuration the jobs cannot run. */
export function validateDeliverySettings(
  jobs: unknown,
  retry: unknown,
): { readonly jobs: EngagementJobSettings; readonly retry: DeliveryRetrySettings } {
  const j = typeof jobs === 'object' && jobs !== null ? (jobs as Record<string, unknown>) : {};
  const r = typeof retry === 'object' && retry !== null ? (retry as Record<string, unknown>) : {};
  const fail = (setting: string): never => {
    throw new TypeError(`engagement delivery settings: ${setting} is invalid`);
  };
  if (!wholeIn(j.intervalMs, 1_000, 3_600_000)) fail('intervalMs');
  if (!wholeIn(j.runBoundMs, 1_000, 600_000)) fail('runBoundMs');
  if (!wholeIn(j.pageSize, 1, 500)) fail('pageSize');
  if (!wholeIn(r.settingsVersion, 1, 1_000_000)) fail('settingsVersion');
  const policy = readRetryPolicy({
    policyName: ENGINEERING_RETRY_SETTINGS_NAME,
    policyVersion: r.settingsVersion,
    maxAttempts: r.maxAttempts,
  });
  if (policy === null) fail('maxAttempts');
  if (policy !== null && policy.maxAttempts > MAX_RETRY_ATTEMPTS) fail('maxAttempts');
  if (!wholeIn(r.backoffBaseMs, 1_000, 86_400_000)) fail('backoffBaseMs');
  if (!wholeIn(r.backoffMaxMs, 1_000, 86_400_000)) fail('backoffMaxMs');
  if ((r.backoffMaxMs as number) < (r.backoffBaseMs as number)) fail('backoffMaxMs');
  if (!wholeIn(r.staleSentAfterMs, 1_000, 86_400_000)) fail('staleSentAfterMs');
  return Object.freeze({
    jobs: Object.freeze({
      intervalMs: j.intervalMs as number,
      runBoundMs: j.runBoundMs as number,
      pageSize: j.pageSize as number,
    }),
    retry: Object.freeze({
      retryPolicy: policy as DeliveryRetrySettings['retryPolicy'],
      backoffBaseMs: r.backoffBaseMs as number,
      backoffMaxMs: r.backoffMaxMs as number,
      staleSentAfterMs: r.staleSentAfterMs as number,
    }),
  });
}

/** base, doubled after every further failed attempt, never past the cap. */
export function backoffMs(retry: DeliveryRetrySettings, failedAttempts: number): number {
  let delay = retry.backoffBaseMs;
  for (let i = 1; i < failedAttempts && delay < retry.backoffMaxMs; i += 1) delay += delay;
  return Math.min(retry.backoffMaxMs, delay);
}

export interface EngagementJobDeps {
  readonly runtime: EngagementRuntime;
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly settings: EngagementJobSettings;
  readonly retry: DeliveryRetrySettings;
  /** The application's in-app delivery (FIX-ENG-002 D-7): the send, then the channel's answer. */
  readonly deliverInApp: (input: {
    readonly actor: unknown;
    readonly operationId: unknown;
    readonly notificationId: unknown;
  }) => Promise<CommandResult<NotificationCommandData>>;
  /** FIX-ENG-006 plan D-5: the first send of an `EMAIL` notice, then its hand-off. */
  readonly deliverEmail: (input: {
    readonly actor: unknown;
    readonly operationId: unknown;
    readonly notificationId: unknown;
  }) => Promise<CommandResult<NotificationCommandData>>;
  /** The resend, then the channel's answer (the same two-transaction shape). */
  readonly resendInApp: (input: {
    readonly actor: unknown;
    readonly operationId: unknown;
    readonly notificationId: unknown;
    readonly retryPolicy: unknown;
  }) => Promise<CommandResult<NotificationCommandData>>;
  readonly decideFailed: (input: {
    readonly actor: unknown;
    readonly operationId: unknown;
    readonly notificationId: unknown;
    readonly retryPolicy: unknown;
  }) => Promise<CommandResult<NotificationCommandData>>;
}

type Counts = Record<string, number>;

const codeOf = (error: unknown): string =>
  isAppError(error) ? error.code : error instanceof Error ? error.name : 'UNKNOWN';

function warn(runtime: EngagementRuntime, job: string, notificationId: string, error: unknown) {
  try {
    runtime.logger.warn('engagement job step failed', {
      job,
      notification_id: notificationId,
      error_code: codeOf(error),
    });
  } catch {
    // telemetry never fails the run
  }
}

function result(counts: Counts, interrupted: boolean): JobRunResult {
  const outcome = interrupted ? 'interrupted' : (counts.failed ?? 0) > 0 ? 'partial' : 'succeeded';
  return Object.freeze({ outcome, summary: { ...counts } });
}

const stopped = (context: JobRunContext): boolean =>
  context.signal.aborted || context.boundReached();

const list = (deps: EngagementJobDeps, state: Notification['state']) =>
  deps.database.transaction((tx) =>
    deps.runtime.notifications.listNotificationsInState(tx, state, deps.settings.pageSize),
  );

/**
 * FIX-ENG-006 plan D-7 (acceptance note 2026-11-25): the in-app engineering settings are never an
 * email contact cadence and no email retry setting exists, so an `EMAIL` failure is decided with no
 * policy: the rule ends it `FAILED_FINAL` (`RETRY_POLICY_UNCONFIGURED` or `FAILURE_PERMANENT`),
 * escalated, and nothing is re-sent.
 */
export function retryPolicyOf(
  notification: Notification,
  retry: DeliveryRetrySettings,
): DeliveryRetrySettings['retryPolicy'] | null {
  return notification.channel === 'EMAIL' ? null : retry.retryPolicy;
}

export function createSendNotificationJob(deps: EngagementJobDeps): ScheduledJob {
  const { runtime } = deps;
  const actor = { type: 'system' as const, id: actorIdOf(runtime, SEND_NOTIFICATION_JOB) };
  // the states are the table's, never named here
  const queued = sourceOf(NOTIFICATION_MACHINE, 'dispatchNotification');
  const sent = sourceOf(NOTIFICATION_MACHINE, 'recordDelivered');
  return Object.freeze({
    name: SEND_NOTIFICATION_JOB_NAME,
    intervalMs: deps.settings.intervalMs,
    runBoundMs: deps.settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const counts: Counts = {
        scanned: 0,
        delivered: 0,
        withheld: 0,
        other: 0,
        failed: 0,
        stale: 0,
      };
      for (const n of await list(deps, queued)) {
        if (stopped(context)) return result(counts, true);
        counts.scanned = (counts.scanned ?? 0) + 1;
        try {
          const deliver = n.channel === 'EMAIL' ? deps.deliverEmail : deps.deliverInApp;
          const done = await deliver({
            actor,
            operationId: derivedOperationId(SEND_NOTIFICATION_JOB, n.id),
            notificationId: n.id,
          });
          const key =
            done.outcome === 'withheld'
              ? 'withheld'
              : done.data.notification.state === INBOX_STATE
                ? 'delivered'
                : 'other';
          counts[key] = (counts[key] ?? 0) + 1;
        } catch (error) {
          counts.failed = (counts.failed ?? 0) + 1;
          warn(runtime, SEND_NOTIFICATION_JOB_NAME, n.id, error);
        }
      }
      const before = new Date(runtime.clock().getTime() - deps.retry.staleSentAfterMs);
      const stale = await deps.database.transaction((tx) =>
        runtime.notifications.listStaleOpenAttempts(tx, sent, before, deps.settings.pageSize),
      );
      for (const { notification, attempt } of stale) {
        if (stopped(context)) return result(counts, true);
        try {
          const first = await deps.database.transaction(async (tx) => {
            // review m-1: a durable write-once mark, so it is surfaced exactly once and the next
            // page reaches newer stale notices
            const recorded = await runtime.notifications.markStaleFlagged(
              tx,
              notification.id,
              sent,
              runtime.clock(),
            );
            if (recorded) {
              await runtime.audit(tx, {
                actor,
                action: STALE_SENT_ACTION,
                resource: { type: 'notification', id: notification.id },
                reason: 'ATTEMPT_OPEN',
                after: { delivery_attempt_id: attempt.id, escalate: true },
              });
            }
            return recorded;
          });
          if (first) counts.stale = (counts.stale ?? 0) + 1;
        } catch (error) {
          counts.failed = (counts.failed ?? 0) + 1;
          warn(runtime, SEND_NOTIFICATION_JOB_NAME, notification.id, error);
        }
      }
      return result(counts, false);
    },
  });
}

export function createRetryDeliveryJob(deps: EngagementJobDeps): ScheduledJob {
  const { runtime, retry } = deps;
  const actor = { type: 'system' as const, id: actorIdOf(runtime, RETRY_DELIVERY_JOB) };
  const failed = sourceOf(NOTIFICATION_MACHINE, 'scheduleRetry');
  const retrying = sourceOf(NOTIFICATION_MACHINE, 'resendNotification');
  const abandoned = targetOf(NOTIFICATION_MACHINE, retrying, 'abandonRetry');
  return Object.freeze({
    name: RETRY_DELIVERY_JOB_NAME,
    intervalMs: deps.settings.intervalMs,
    runBoundMs: deps.settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const counts: Counts = { decided: 0, resent: 0, abandoned: 0, backoff: 0, failed: 0 };
      for (const n of await list(deps, failed)) {
        if (stopped(context)) return result(counts, true);
        try {
          const attempts = await deps.database.transaction((tx) =>
            runtime.notifications.listDeliveryAttempts(tx, n.id),
          );
          await deps.decideFailed({
            actor,
            operationId: derivedOperationId(
              RETRY_DELIVERY_JOB,
              'decide',
              n.id,
              String(attempts.length),
            ),
            notificationId: n.id,
            retryPolicy: retryPolicyOf(n, retry),
          });
          counts.decided = (counts.decided ?? 0) + 1;
        } catch (error) {
          counts.failed = (counts.failed ?? 0) + 1;
          warn(runtime, RETRY_DELIVERY_JOB_NAME, n.id, error);
        }
      }
      const now = runtime.clock().getTime();
      for (const n of await list(deps, retrying)) {
        if (stopped(context)) return result(counts, true);
        try {
          const attempts = await deps.database.transaction((tx) =>
            runtime.notifications.listDeliveryAttempts(tx, n.id),
          );
          const answeredAt = attempts.at(-1)?.outcomeRecordedAt ?? n.stateChangedAt;
          if (now < answeredAt.getTime() + backoffMs(retry, attempts.length)) {
            counts.backoff = (counts.backoff ?? 0) + 1;
            continue;
          }
          const done = await deps.resendInApp({
            actor,
            operationId: derivedOperationId(
              RETRY_DELIVERY_JOB,
              'resend',
              n.id,
              String(attempts.length),
            ),
            notificationId: n.id,
            retryPolicy: retryPolicyOf(n, retry),
          });
          const key = done.data.notification.state === abandoned ? 'abandoned' : 'resent';
          counts[key] = (counts[key] ?? 0) + 1;
        } catch (error) {
          counts.failed = (counts.failed ?? 0) + 1;
          warn(runtime, RETRY_DELIVERY_JOB_NAME, n.id, error);
        }
      }
      return result(counts, false);
    },
  });
}
