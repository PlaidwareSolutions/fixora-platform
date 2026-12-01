import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  type InstrumentDefinition,
  type Logger,
  type Telemetry,
  defineGauge,
} from '@fixora/platform-observability';

import type {
  NotificationHealthBacklog,
  NotificationRepository,
} from '../../domain/aggregates/model.js';
import { isDate, isRecord } from '../../domain/value-objects/checks.js';
import { DELIVERY_CHANNELS } from '../../domain/value-objects/vocabulary.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';

/**
 * Engagement's workflow health (G-ENG-005-3; OD-W7-19 option A's second leg; the FIX-OBS-003 D6
 * convention `<domain>.<aggregate>.<state>` with its `oldest_age`): how many notices wait for a
 * person, and since when, by channel. `FAILED_FINAL` is the terminal failure every final failure
 * ends in; `NEEDS_PERSON` is a `SENT` notice whose latest attempt holds an answer that can never be
 * mapped (FIX-ENG-003 D-5). Sampled by `fixora-worker` from Engagement's own tables; no threshold
 * (a governed value when chosen, never a constant here).
 *
 * Neither backlog can clear today (review MAJOR 1): `FAILED_FINAL` is terminal, an unmapped answer
 * is a dead end (no arrow leaves it), no command records a resolution (G-ENG-005-1) and Engagement's
 * notification retention is deferred. So both counts are CUMULATIVE and `.oldest_age` is in effect
 * the age of the first such notice ever: the signal is the count RISING (its rate or delta between
 * samples), never its level or the age. Once a resolution record exists, resolved notices leave the
 * read (the G-ENG-005-1 follow-up), and the level and age become a backlog.
 */

const LABELS = ['channel'] as const;

export const NOTIFICATION_FAILED_FINAL = defineGauge({
  name: 'engagement.notification.failed_final',
  unit: '1',
  description: 'Notifications in FAILED_FINAL, waiting for a person, by channel',
  labels: LABELS,
});
export const NOTIFICATION_FAILED_FINAL_OLDEST_AGE = defineGauge({
  name: 'engagement.notification.failed_final.oldest_age',
  unit: 'ms',
  description: 'Age of the oldest FAILED_FINAL notification since its state change; 0 when none',
  labels: LABELS,
});
export const NOTIFICATION_NEEDS_PERSON = defineGauge({
  name: 'engagement.notification.needs_person',
  unit: '1',
  description:
    'SENT notifications whose latest attempt holds an answer that can never be mapped, by channel',
  labels: LABELS,
});
export const NOTIFICATION_NEEDS_PERSON_OLDEST_AGE = defineGauge({
  name: 'engagement.notification.needs_person.oldest_age',
  unit: 'ms',
  description: 'Age of the oldest unmapped answer of a SENT notification; 0 when none',
  labels: LABELS,
});

/** Every instrument of the Engagement workflow health. */
export const ENGAGEMENT_WORKFLOW_HEALTH_INSTRUMENTS: readonly InstrumentDefinition[] =
  Object.freeze([
    NOTIFICATION_FAILED_FINAL,
    NOTIFICATION_FAILED_FINAL_OLDEST_AGE,
    NOTIFICATION_NEEDS_PERSON,
    NOTIFICATION_NEEDS_PERSON_OLDEST_AGE,
  ]);

/** The fixed message of a failed sample, so a search finds every one. */
export const WORKFLOW_HEALTH_FAILURE_MESSAGE = 'engagement workflow health sample failed';

export interface WorkflowHealthDeps {
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
  /** Test-only: a wrapper over the notification repository. */
  readonly read?: Pick<NotificationRepository, 'readNotificationHealth'>;
}

const BACKLOGS: readonly NotificationHealthBacklog[] = Object.freeze([
  'FAILED_FINAL',
  'NEEDS_PERSON',
]);

/** Samples the four gauges once over `database`; resolves whether or not the sample succeeded. */
export type WorkflowHealthSampler = (database: Pick<Database, 'transaction'>) => Promise<void>;

/**
 * Builds the sampler once (the gauge handles are taken here, the FIX-RISK-002 D19 pattern). Each
 * call reads in a read transaction of its own and sets every channel of every backlog, zero
 * included. The counts are cumulative while nothing can resolve a notice (see above): a reader
 * watches them rise. A failed read, a clock that is not a valid instant or a fault while setting the
 * gauges is logged at `error` under one fixed message by its code only (never a message, an id or a
 * value); nothing is thrown, so the worker's sampling timer keeps running.
 */
export function createWorkflowHealthSampler(
  deps: Omit<WorkflowHealthDeps, 'database'>,
): WorkflowHealthSampler {
  const owner = 'createEngagementWorkflowHealthSampler';
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  const { logger, telemetry } = deps;
  if (!isRecord(logger) || typeof logger.error !== 'function') {
    throw new TypeError(`${owner}: deps.logger must be a Logger`);
  }
  if (!isRecord(telemetry) || typeof telemetry.gauge !== 'function') {
    throw new TypeError(`${owner}: deps.telemetry must be a Telemetry`);
  }
  const clock = deps.clock ?? (() => new Date());
  const read = deps.read ?? notificationRepository;
  const gauges = {
    FAILED_FINAL: {
      count: telemetry.gauge(NOTIFICATION_FAILED_FINAL),
      age: telemetry.gauge(NOTIFICATION_FAILED_FINAL_OLDEST_AGE),
    },
    NEEDS_PERSON: {
      count: telemetry.gauge(NOTIFICATION_NEEDS_PERSON),
      age: telemetry.gauge(NOTIFICATION_NEEDS_PERSON_OLDEST_AGE),
    },
  } as const;

  /** Logs a failed sample under the fixed message; a log failure never escapes. */
  function failed(error: unknown): void {
    try {
      logger.error(WORKFLOW_HEALTH_FAILURE_MESSAGE, {
        domain: 'engagement',
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // a log failure never escapes the sampler
    }
  }

  return async (database) => {
    try {
      const at = clock();
      if (!isDate(at)) throw new TypeError(`${owner}: clock() must return a valid Date`);
      const rows = await database.transaction((tx) => read.readNotificationHealth(tx));
      for (const backlog of BACKLOGS) {
        for (const channel of DELIVERY_CHANNELS) {
          const row = rows.find((r) => r.backlog === backlog && r.channel === channel);
          const labels = { channel };
          gauges[backlog].count.set(row?.count ?? 0, labels);
          gauges[backlog].age.set(
            row === undefined ? 0 : Math.max(0, at.getTime() - row.oldestAt.getTime()),
            labels,
          );
        }
      }
    } catch (error) {
      failed(error);
    }
  };
}

/** One sample over `deps.database` (tests and one-off callers; the worker builds the sampler once). */
export function sampleWorkflowHealth(deps: WorkflowHealthDeps): Promise<void> {
  if (!isRecord(deps) || !isRecord(deps.database)) {
    return Promise.reject(
      new TypeError('sampleEngagementWorkflowHealth: deps must hold a database'),
    );
  }
  const { database, ...rest } = deps;
  try {
    return createWorkflowHealthSampler(rest)(database);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new TypeError(String(error)));
  }
}
