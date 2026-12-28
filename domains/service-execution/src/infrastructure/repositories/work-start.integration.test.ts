import { readFileSync } from 'node:fs';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { WORK_ORDER_TRANSITIONS } from '../../domain/state-machines/transitions.js';
import { WORK_ORDER_STATES, type WorkOrderState } from '../../domain/value-objects/vocabulary.js';
import { createWorkOrder, refusal, useTestDatabase } from './service.test-support.js';
import { workOrderRepository as repo } from './work-order-repository.js';

/**
 * G-FUL-002-1 step 2 (migration `0163`): whether work had started is kept by the database, also after
 * the work order is `CANCELLED`, so nobody can later take a started job for one that never began.
 */

/** Every state that can only follow `StartWork`, derived from the transition table; not `CANCELLED`. */
const FOLLOWS_START = (() => {
  const found = new Set<WorkOrderState>(['IN_PROGRESS']);
  for (const state of found) {
    for (const t of WORK_ORDER_TRANSITIONS) if (t.from === state) found.add(t.to);
  }
  found.delete('CANCELLED');
  return found;
})();

/** One child row that only a started work order can have; the references are not read here. */
const CHILD_SQL: Readonly<Record<string, string>> = {
  work_tasks: `INSERT INTO service.work_tasks
    (work_order_id, scope_version_id, description, performed_by_technician_id, completed_at)
    VALUES ($1, gen_random_uuid(), 'a task', gen_random_uuid(), now())`,
  installed_parts: `INSERT INTO service.installed_parts
    (work_order_id, description, quantity, installed_by_technician_id, installed_at)
    VALUES ($1, 'a part', 1, gen_random_uuid(), now())`,
  scope_changes: `INSERT INTO service.scope_changes
    (work_order_id, base_scope_version_id, proposed_scope_version_id, requested_by_technician_id, requested_at)
    VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now())`,
};

class Undo extends Error {}

describe('G-FUL-002-1 step 2: whether work had started', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const startOf = async (tx: Transaction, id: string) =>
    (await repo.loadWorkOrder(tx, id))?.workStart;
  const put = (tx: Transaction, id: string, state: WorkOrderState) =>
    tx.query('UPDATE service.work_orders SET state = $2 WHERE id = $1', [id, state]);

  test.each(WORK_ORDER_STATES)(
    'entering %s answers it, and it is still known after CANCELLED',
    async (state) => {
      await inTx(async (tx) => {
        const { id, workStart } = await createWorkOrder(tx);
        expect(workStart).toBe('NOT_STARTED');
        await put(tx, id, state);
        const expected = FOLLOWS_START.has(state) ? 'STARTED' : 'NOT_STARTED';
        expect(await startOf(tx, id)).toBe(expected);
        await put(tx, id, 'CANCELLED');
        expect(await startOf(tx, id)).toBe(expected);
      });
    },
  );

  test('no statement writes it: neither back to NOT_STARTED, nor forward', async () => {
    await inTx(async (tx) => {
      const write = (id: string, value: string) =>
        tx.query('UPDATE service.work_orders SET work_start = $2 WHERE id = $1', [id, value]);
      const started = await createWorkOrder(tx);
      await put(tx, started.id, 'IN_PROGRESS');
      await write(started.id, 'NOT_STARTED');
      await put(tx, started.id, 'CANCELLED');
      await write(started.id, 'NOT_STARTED');
      expect(await startOf(tx, started.id)).toBe('STARTED');
      const waiting = await createWorkOrder(tx);
      await write(waiting.id, 'STARTED');
      expect(await startOf(tx, waiting.id)).toBe('NOT_STARTED');
    });
    expect(
      (
        await refusal(
          inTx((tx) =>
            tx.query(
              `INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id, state, work_start)
               VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'NO_STATE', 'STARTED')`,
            ),
          ),
        )
      ).constraint,
    ).toBe('work_orders_state_check');
  });

  test('a row that arrives already CANCELLED does not tell', async () => {
    await inTx(async (tx) => {
      const { rows } = await tx.query<{ work_start: string }>(
        `INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id, state, work_start)
         VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'CANCELLED', 'NOT_STARTED')
         RETURNING work_start`,
      );
      expect(rows[0]?.work_start).toBe('NOT_KNOWN');
    });
  });

  test('the rows from before the migration: known from the state or from recorded work, else NOT_KNOWN', async () => {
    const sql = readFileSync(
      new URL(
        '../../../../../platform/database/migrations/0163_service-work-start.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const fill = /^UPDATE service\.work_orders w SET work_start[^;]+;/m.exec(sql)?.[0];
    if (fill === undefined) throw new Error('the migration has no fill statement');
    const seen: Record<string, string | undefined> = {};
    await expect(
      inTx(async (tx) => {
        const ids: Record<string, string> = {};
        for (const state of WORK_ORDER_STATES) {
          ids[state] = (await createWorkOrder(tx)).id;
          await put(tx, ids[state], state);
        }
        // the rows as the old schema held them, with one child each; only this transaction sees it
        await tx.query("SET LOCAL session_replication_role = 'replica'");
        for (const [table, insert] of Object.entries(CHILD_SQL)) {
          const { id } = await createWorkOrder(tx);
          ids[table] = id;
          await put(tx, id, 'CANCELLED');
          await tx.query(insert, [id]);
        }
        await tx.query("UPDATE service.work_orders SET work_start = 'NOT_STARTED'");
        const kept = `SELECT id, state, version, state_changed_at, updated_at
          FROM service.work_orders ORDER BY id`;
        const before = await tx.query(kept);
        await tx.query(fill);
        const after = await tx.query(kept);
        expect(after.rows).toEqual(before.rows);
        for (const [name, id] of Object.entries(ids)) seen[name] = await startOf(tx, id);
        throw new Undo();
      }),
    ).rejects.toThrow(Undo);
    expect(seen).toEqual({
      ...Object.fromEntries(
        WORK_ORDER_STATES.map((s) => [
          s,
          s === 'CANCELLED' ? 'NOT_KNOWN' : FOLLOWS_START.has(s) ? 'STARTED' : 'NOT_STARTED',
        ]),
      ),
      work_tasks: 'STARTED',
      installed_parts: 'STARTED',
      scope_changes: 'STARTED',
    });
  });
});
