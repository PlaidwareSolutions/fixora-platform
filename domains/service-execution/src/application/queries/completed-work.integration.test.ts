import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  createWorkOrder,
  later,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/service.test-support.js';
import { createServiceExecutionCompletedWork } from './completed-work.js';

/**
 * FIX-TECH-013 (plan D-6) against a real PostgreSQL: the work orders the named technician rows
 * completed, newest completion first, bounded. Each test uses fresh technician ids, so rows of other
 * suites never appear.
 */
describe('FIX-TECH-013: completedWorkOfTechnicians', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const read = () => createServiceExecutionCompletedWork({ database: db() });

  /** A work order of the technician, completed by it at `minutes` after the fixed instant. */
  const completed = async (technicianId: string, minutes: number): Promise<string> => {
    const workOrder = await inTx((tx) => createWorkOrder(tx, { technicianId }));
    await inTx((tx) =>
      tx.query(
        `INSERT INTO service.technician_completions (work_order_id, completed_by_technician_id, completed_at)
         VALUES ($1, $2, $3)`,
        [workOrder.id, technicianId, later(minutes)],
      ),
    );
    return workOrder.id;
  };

  test("only the named rows' completions, newest first, ids and instants only", async () => {
    const mine = [newId(), newId()];
    const colleague = newId();
    const first = await completed(mine[0] ?? '', 10);
    const second = await completed(mine[1] ?? '', 20);
    await completed(colleague, 30);
    // a work order of mine that is not completed is not listed
    await inTx((tx) => createWorkOrder(tx, { technicianId: mine[0] ?? '' }));
    const answer = await read().completedWorkOfTechnicians(mine, 50);
    expect(answer).toEqual([
      { workOrderId: second, completedAt: later(20) },
      { workOrderId: first, completedAt: later(10) },
    ]);
    expect(Object.isFrozen(answer)).toBe(true);
    expect(Object.keys(answer[0] ?? {})).toEqual(['workOrderId', 'completedAt']);
    // a row named twice lists each work order once
    expect(await read().completedWorkOfTechnicians([...mine, ...mine], 50)).toHaveLength(2);
  });

  test('at most `limit`, the newest kept', async () => {
    const me = newId();
    const ids = [];
    for (const minutes of [1, 2, 3]) ids.push(await completed(me, minutes));
    const answer = await read().completedWorkOfTechnicians([me], 2);
    expect(answer.map((w) => w.workOrderId)).toEqual([ids[2], ids[1]]);
  });

  test('no rows: empty, and no statement is needed', async () => {
    expect(await read().completedWorkOfTechnicians([], 50)).toEqual([]);
  });

  test('a bad id, too many ids or a limit out of range is refused before any read', async () => {
    await expect(read().completedWorkOfTechnicians(['not-a-uuid'], 50)).rejects.toThrow(TypeError);
    const many = Array.from({ length: 1001 }, () => newId());
    await expect(read().completedWorkOfTechnicians(many, 50)).rejects.toThrow(TypeError);
    for (const limit of [0, 101, 1.5, Number.NaN]) {
      await expect(read().completedWorkOfTechnicians([newId()], limit)).rejects.toThrow(TypeError);
    }
  });

  test('a failed read rejects and is never read as no completed work (ADR-0011 S6)', async () => {
    const failing = createServiceExecutionCompletedWork({
      database: {
        ...db(),
        transaction: () => Promise.reject(new Error('pool exhausted')),
      } as never,
    });
    await expect(failing.completedWorkOfTechnicians([newId()], 50)).rejects.toThrow(
      'pool exhausted',
    );
  });
});
