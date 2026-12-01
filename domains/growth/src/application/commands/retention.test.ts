import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { RETENTION_EXPIRY_ACTOR_KEY, activeRetentionClass } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import {
  GROWTH_AGGREGATE_OPERATION_CLASS_ID,
  createGrowthAggregateOperationRetention,
} from './retention.js';
import {
  DEFAULT_GROWTH_JOB_SETTINGS,
  derivedOperationId,
  validateGrowthJobSettings,
} from './jobs.js';

/**
 * FIX-GROW-004 D-14: the expiry of `growth-aggregate-operation` accepts only the registered
 * `retention-expiry` actor and deletes keys at or before the cutoff the job passes (30 days, the
 * registry's window); D-10: the job settings and the derived operation id.
 */
const asOf = new Date('2026-12-01T12:00:00.000Z');
const cutoff = new Date('2026-11-01T12:00:00.000Z');
const expiry = {
  type: 'system' as const,
  id: systemActorId(RETENTION_EXPIRY_ACTOR_KEY, SYSTEM_ACTORS),
};

describe('FIX-GROW-004 D-14: the key expiry', () => {
  test('the class is active with 30 days', () => {
    expect(activeRetentionClass(GROWTH_AGGREGATE_OPERATION_CLASS_ID).window).toEqual({ days: 30 });
  });

  test('only retention-expiry may expire, before any statement; the repository deletes in one batch', async () => {
    const calls: unknown[] = [];
    const operation = createGrowthAggregateOperationRetention({
      repository: {
        expireOperations: (_tx, c, limit) => {
          calls.push([c, limit]);
          return Promise.resolve(3);
        },
        oldestOverdueOperation: () => Promise.resolve(null),
      },
    });
    const { tx } = createRecordingTransaction();
    await expect(
      operation.expire(tx, {
        actor: { type: 'system' as const, id: randomUUID() },
        asOf,
        cutoff,
        batchSize: 10,
      }),
    ).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
    await expect(
      operation.expire(tx, { actor: expiry, asOf, cutoff, batchSize: 10 }),
    ).resolves.toEqual({
      deleted: 3,
    });
    expect(calls).toEqual([[cutoff, 10]]);
    await expect(
      operation.expire(tx, { actor: expiry, asOf: cutoff, cutoff: asOf, batchSize: 10 }),
    ).rejects.toThrow(TypeError);
  });
});

describe('FIX-GROW-004 D-10: job settings and operation ids', () => {
  test('the defaults validate; a setting outside its bounds is named', () => {
    expect(validateGrowthJobSettings(DEFAULT_GROWTH_JOB_SETTINGS)).toEqual(
      DEFAULT_GROWTH_JOB_SETTINGS,
    );
    expect(() =>
      validateGrowthJobSettings({ ...DEFAULT_GROWTH_JOB_SETTINGS, pageSize: 0 }),
    ).toThrow(/pageSize/);
  });

  test('a derived operation id is a stable uuid of (scope, parts)', () => {
    const id = randomUUID();
    const a = derivedOperationId('growth.evaluate-campaign-audience', id, 'CANDIDATE');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(derivedOperationId('growth.evaluate-campaign-audience', id, 'CANDIDATE')).toBe(a);
    expect(derivedOperationId('growth.process-campaign-recipients', id, 'CANDIDATE')).not.toBe(a);
  });
});
