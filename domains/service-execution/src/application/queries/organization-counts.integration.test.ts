import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { WORK_ORDER_STATES } from '../../domain/value-objects/vocabulary.js';
import {
  createWorkOrder,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/service.test-support.js';
import { createServiceExecutionWorkOrderCounts } from './organization-counts.js';

/**
 * FIX-CON-009 (plan D-1, D-2) against a real PostgreSQL: the work-order counts per state over the
 * named technician rows only. Each test uses fresh technician ids, so rows of other suites never count.
 */
describe('FIX-CON-009: countWorkOrdersOfTechnicians', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const counts = () => createServiceExecutionWorkOrderCounts({ database: db() });

  const workOrderIn = async (technicianId: string, state: string): Promise<void> => {
    const created = await inTx((tx) => createWorkOrder(tx, { technicianId }));
    if (state !== 'CREATED') {
      await inTx((tx) =>
        tx.query('UPDATE service.work_orders SET state = $2 WHERE id = $1', [created.id, state]),
      );
    }
  };

  test('every state of the closed list, zero when none, and only the named technicians counted', async () => {
    const mine = [newId(), newId()];
    const other = newId();
    await workOrderIn(mine[0] ?? '', 'CLOSED');
    await workOrderIn(mine[0] ?? '', 'CLOSED');
    await workOrderIn(mine[1] ?? '', 'IN_PROGRESS');
    await workOrderIn(mine[1] ?? '', 'CANCELLED');
    await workOrderIn(other, 'CLOSED');
    await workOrderIn(other, 'SCHEDULED');
    const answer = await counts().countWorkOrdersOfTechnicians(mine);
    expect(Object.keys(answer)).toEqual([...WORK_ORDER_STATES]);
    expect(answer).toEqual({
      ...Object.fromEntries(WORK_ORDER_STATES.map((s) => [s, 0])),
      CLOSED: 2,
      IN_PROGRESS: 1,
      CANCELLED: 1,
    });
    expect(Object.isFrozen(answer)).toBe(true);
    // a technician named twice counts once
    expect((await counts().countWorkOrdersOfTechnicians([...mine, ...mine])).CLOSED).toBe(2);
  });

  test('no technician rows: all zero, and no statement is needed', async () => {
    const answer = await counts().countWorkOrdersOfTechnicians([]);
    expect(Object.values(answer).every((n) => n === 0)).toBe(true);
    expect(Object.keys(answer)).toHaveLength(WORK_ORDER_STATES.length);
  });

  test('an id that is not a lowercase uuid is refused before any read', async () => {
    await expect(counts().countWorkOrdersOfTechnicians(['not-a-uuid'])).rejects.toThrow(TypeError);
  });

  test('review m3: at most 1,000 technician rows; a longer list is refused, never truncated', async () => {
    const many = Array.from({ length: 1001 }, () => newId());
    await expect(counts().countWorkOrdersOfTechnicians(many)).rejects.toThrow(TypeError);
    const bound = await counts().countWorkOrdersOfTechnicians(many.slice(0, 1000));
    expect(Object.keys(bound)).toHaveLength(WORK_ORDER_STATES.length);
  });

  test('a failed read rejects and is never read as zero (ADR-0011 S6)', async () => {
    const failing = createServiceExecutionWorkOrderCounts({
      database: {
        ...db(),
        transaction: () => Promise.reject(new Error('pool exhausted')),
      } as never,
    });
    await expect(failing.countWorkOrdersOfTechnicians([newId()])).rejects.toThrow('pool exhausted');
  });
});
