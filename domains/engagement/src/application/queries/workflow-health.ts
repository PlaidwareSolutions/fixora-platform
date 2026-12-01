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
  NotificationHealthRow,
  NotificationRepository,
} from '../../domain/aggregates/model.js';
import { isRecord } from '../../domain/value-objects/checks.js';
import { DELIVERY_CHANNELS } from '../../domain/value-objects/vocabulary.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';

/**
 * Engagement's workflow health (G-ENG-005-3; OD-W7-19 option A's second leg; the FIX-OBS-003 D6
 * convention `<domain>.<aggregate>.<state>` with its `oldest_age`): how many notices wait for a
 * person, and since when, by channel. `FAILED_FINAL` is the terminal failure every final failure
 * ends in; `NEEDS_PERSON` is a `SENT` notice whose latest attempt holds an answer that can never be
 * mapped (FIX-ENG-003 D-5). Sampled by `fixora-worker` from Engagement's own tables; no threshold
 * (a governed value when chosen, never a constant here).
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

/**
 * Samples the four gauges once, in a read transaction of its own. Every channel of every backlog is
 * set at every sample, zero included, so a cleared backlog reads zero. A failed read sets nothing
 * and is logged at `error` by its code only (never a message, an id or a value); it never throws,
 * so the worker's sampling timer keeps running.
 */
export async function sampleWorkflowHealth(deps: WorkflowHealthDeps): Promise<void> {
  const owner = 'sampleEngagementWorkflowHealth';
  if (!isRecord(deps) || !isRecord(deps.database)) {
    throw new TypeError(`${owner}: deps must hold a database`);
  }
  const { database, logger, telemetry } = deps;
  if (!isRecord(logger) || typeof logger.error !== 'function') {
    throw new TypeError(`${owner}: deps.logger must be a Logger`);
  }
  if (!isRecord(telemetry) || typeof telemetry.gauge !== 'function') {
    throw new TypeError(`${owner}: deps.telemetry must be a Telemetry`);
  }
  const clock = deps.clock ?? (() => new Date());
  const read = deps.read ?? notificationRepository;
  let rows: readonly NotificationHealthRow[];
  try {
    rows = await database.transaction((tx) => read.readNotificationHealth(tx));
  } catch (error) {
    try {
      logger.error(WORKFLOW_HEALTH_FAILURE_MESSAGE, {
        domain: 'engagement',
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // a log failure never escapes the sampler
    }
    return;
  }
  try {
    const now = clock().getTime();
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
    for (const backlog of BACKLOGS) {
      for (const channel of DELIVERY_CHANNELS) {
        const row = rows.find((r) => r.backlog === backlog && r.channel === channel);
        const labels = { channel };
        gauges[backlog].count.set(row?.count ?? 0, labels);
        gauges[backlog].age.set(
          row === undefined ? 0 : Math.max(0, now - row.oldestAt.getTime()),
          labels,
        );
      }
    }
  } catch {
    // telemetry never fails the work it observes
  }
}
