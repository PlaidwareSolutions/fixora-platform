import type { Transaction } from '@fixora/platform-database';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import type { NotificationHealthRow } from '../../domain/aggregates/model.js';
import {
  ENGAGEMENT_WORKFLOW_HEALTH_INSTRUMENTS,
  NOTIFICATION_FAILED_FINAL,
  NOTIFICATION_FAILED_FINAL_OLDEST_AGE,
  NOTIFICATION_NEEDS_PERSON,
  NOTIFICATION_NEEDS_PERSON_OLDEST_AGE,
  WORKFLOW_HEALTH_FAILURE_MESSAGE,
  sampleWorkflowHealth,
} from './workflow-health.js';

/**
 * G-ENG-005-3 (plan D-1, D-2, D-4): the Engagement workflow health sampler. Every channel of both
 * backlogs is set at every sample, zero included; ages come from the sampler's clock; a failed read
 * sets nothing, is logged by its code only and never throws.
 */
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development',
} as const;
const AT = new Date('2026-12-01T12:00:00.000Z');
const minutesBefore = (minutes: number): Date => new Date(AT.getTime() - minutes * 60_000);
const TX = {} as Transaction;
const database = { transaction: <T>(fn: (tx: Transaction) => Promise<T>) => fn(TX) };

function observed() {
  const sink = createMemorySink();
  const records: TelemetryRecord[] = [];
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const telemetry = createTelemetry({
    identity: IDENTITY,
    exporter: { export: (record) => void records.push(record) },
  });
  const values = (name: string) =>
    records.flatMap((record) =>
      record.kind === 'metric' && record.name === name
        ? [`${record.labels.channel ?? '?'}=${String(record.value)}`]
        : [],
    );
  return { sink, records, logger, telemetry, values };
}

const row = (
  backlog: NotificationHealthRow['backlog'],
  channel: NotificationHealthRow['channel'],
  count: number,
  oldestAt: Date,
): NotificationHealthRow => ({ backlog, channel, count, oldestAt });

describe('G-ENG-005-3: the Engagement workflow health gauges', () => {
  test('the four gauges follow the FIX-OBS-003 D6 convention with the channel label only', () => {
    expect(
      ENGAGEMENT_WORKFLOW_HEALTH_INSTRUMENTS.map(({ kind, name, unit, labels }) => ({
        kind,
        name,
        unit,
        labels,
      })),
    ).toEqual([
      {
        kind: 'gauge',
        name: 'engagement.notification.failed_final',
        unit: '1',
        labels: ['channel'],
      },
      {
        kind: 'gauge',
        name: 'engagement.notification.failed_final.oldest_age',
        unit: 'ms',
        labels: ['channel'],
      },
      {
        kind: 'gauge',
        name: 'engagement.notification.needs_person',
        unit: '1',
        labels: ['channel'],
      },
      {
        kind: 'gauge',
        name: 'engagement.notification.needs_person.oldest_age',
        unit: 'ms',
        labels: ['channel'],
      },
    ]);
  });

  test('sets the count and the oldest age per channel, and zero for a channel with none', async () => {
    const seen = observed();
    await sampleWorkflowHealth({
      database,
      logger: seen.logger,
      telemetry: seen.telemetry,
      clock: () => AT,
      read: {
        readNotificationHealth: () =>
          Promise.resolve([
            row('FAILED_FINAL', 'IN_APP', 3, minutesBefore(5)),
            row('NEEDS_PERSON', 'EMAIL', 2, minutesBefore(1)),
          ]),
      },
    });
    expect(seen.values(NOTIFICATION_FAILED_FINAL.name)).toEqual(['IN_APP=3', 'EMAIL=0']);
    expect(seen.values(NOTIFICATION_FAILED_FINAL_OLDEST_AGE.name)).toEqual([
      'IN_APP=300000',
      'EMAIL=0',
    ]);
    expect(seen.values(NOTIFICATION_NEEDS_PERSON.name)).toEqual(['IN_APP=0', 'EMAIL=2']);
    expect(seen.values(NOTIFICATION_NEEDS_PERSON_OLDEST_AGE.name)).toEqual([
      'IN_APP=0',
      'EMAIL=60000',
    ]);
    // the identity of the deployable, and nothing but the channel as a label
    for (const record of seen.records) {
      if (record.kind !== 'metric') continue;
      expect(Object.keys(record.labels)).toEqual(['channel']);
      expect(record.resource.service_name).toBe('fixora-worker');
    }
    expect(seen.sink.records).toHaveLength(0);
  });

  test('a cleared backlog reads zero, not its last value; a clock behind the row is an age of 0', async () => {
    const seen = observed();
    const sample = (rows: readonly NotificationHealthRow[]) =>
      sampleWorkflowHealth({
        database,
        logger: seen.logger,
        telemetry: seen.telemetry,
        clock: () => AT,
        read: { readNotificationHealth: () => Promise.resolve(rows) },
      });
    await sample([row('FAILED_FINAL', 'EMAIL', 1, new Date(AT.getTime() + 1_000))]);
    expect(seen.values(NOTIFICATION_FAILED_FINAL_OLDEST_AGE.name)).toEqual(['IN_APP=0', 'EMAIL=0']);
    seen.records.length = 0;
    await sample([]);
    expect(seen.values(NOTIFICATION_FAILED_FINAL.name)).toEqual(['IN_APP=0', 'EMAIL=0']);
    expect(seen.values(NOTIFICATION_NEEDS_PERSON.name)).toEqual(['IN_APP=0', 'EMAIL=0']);
  });

  test('a failed read sets nothing, is logged once by its code with no message, and never throws', async () => {
    const seen = observed();
    await expect(
      sampleWorkflowHealth({
        database,
        logger: seen.logger,
        telemetry: seen.telemetry,
        read: {
          readNotificationHealth: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)),
        },
      }),
    ).resolves.toBeUndefined();
    expect(seen.records.filter((record) => record.kind === 'metric')).toHaveLength(0);
    expect(seen.sink.records).toEqual([
      expect.objectContaining({
        level: 'error',
        message: WORKFLOW_HEALTH_FAILURE_MESSAGE,
        domain: 'engagement',
        error_code: DATABASE_UNAVAILABLE.code,
      }),
    ]);
    // an error that is not an AppError is described by a fixed code, never its text
    const other = observed();
    await sampleWorkflowHealth({
      database: { transaction: () => Promise.reject(new Error('secret@example.com')) },
      logger: other.logger,
      telemetry: other.telemetry,
    });
    expect(other.sink.records[0]).toMatchObject({ error_code: 'INTERNAL' });
    expect(JSON.stringify(other.sink.records)).not.toContain('secret@example.com');
  });

  test('a telemetry or logger fault never escapes', async () => {
    const seen = observed();
    await expect(
      sampleWorkflowHealth({
        database,
        logger: seen.logger,
        telemetry: {
          ...seen.telemetry,
          gauge: () => {
            throw new Error('exporter down');
          },
        },
        read: { readNotificationHealth: () => Promise.resolve([]) },
      }),
    ).resolves.toBeUndefined();
    await expect(
      sampleWorkflowHealth({
        database: { transaction: () => Promise.reject(new Error('down')) },
        logger: {
          ...seen.logger,
          error: () => {
            throw new Error('log down');
          },
        },
        telemetry: seen.telemetry,
      }),
    ).resolves.toBeUndefined();
  });

  test('refuses deps without a database, a logger or a telemetry', async () => {
    const seen = observed();
    await expect(sampleWorkflowHealth(undefined as never)).rejects.toThrow(TypeError);
    await expect(
      sampleWorkflowHealth({ database, logger: {} as never, telemetry: seen.telemetry }),
    ).rejects.toThrow(/logger/);
    await expect(
      sampleWorkflowHealth({ database, logger: seen.logger, telemetry: {} as never }),
    ).rejects.toThrow(/telemetry/);
  });
});
