import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import type { OpsQueueRepository, SlaRepository } from '../../domain/aggregates/model.js';
import { runSlaMonitor, runStaleCaseReminder } from './sla-jobs.js';

/**
 * FIX-OPS-004 Part A1, plan D-11 (OD-W8-05 B): with no SLA target both runs compute nothing; a
 * target without the rule that reads it is refused (fail closed, no invented threshold).
 */
const at = new Date('2026-11-30T12:00:00.000Z');
const queues = (n: number): OpsQueueRepository =>
  ({
    listQueues: () =>
      Promise.resolve(
        Array.from({ length: n }, (_, i) => ({
          id: `q${String(i)}`,
          queueKey: `Q${String(i)}`,
          createdAt: at,
        })),
      ),
  }) as unknown as OpsQueueRepository;
const slas = (perQueue: number): SlaRepository => ({
  listSlasForQueue: (_tx, queueId) =>
    Promise.resolve(
      Array.from({ length: perQueue }, (_, i) => ({
        id: `${queueId}-${String(i)}`,
        opsQueueId: queueId,
        createdAt: at,
      })),
    ),
});

describe('FIX-OPS-004 D-11: SLAMonitor and StaleCaseReminder are inert without a target', () => {
  test.each([
    ['SLAMonitor', runSlaMonitor],
    ['StaleCaseReminder', runStaleCaseReminder],
  ] as const)(
    '%s: no target, nothing flagged, no statement but the reads it was given',
    async (_n, run) => {
      const { tx, calls } = createRecordingTransaction();
      expect(await run({ queues: queues(6), slas: slas(0) }, tx)).toEqual({
        queues: 6,
        targets: 0,
        flagged: 0,
      });
      expect(calls).toHaveLength(0);
    },
  );

  test.each([
    ['SLAMonitor', runSlaMonitor],
    ['StaleCaseReminder', runStaleCaseReminder],
  ] as const)('%s: a target without its rule is refused', async (name, run) => {
    const { tx } = createRecordingTransaction();
    await expect(run({ queues: queues(1), slas: slas(1) }, tx)).rejects.toThrow(
      new RegExp(`^${name}: an SLA target exists but no rule reads it`),
    );
  });
});
