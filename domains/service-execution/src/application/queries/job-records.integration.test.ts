import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  createWorkOrder,
  later,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/service.test-support.js';
import { createServiceExecutionJobRecords } from './job-records.js';

/**
 * FIX-COM-005 box 4 against a real PostgreSQL: the photos and parts of one work order that a staff charge of
 * a kept hold may name. Never one of another job, never a photo that is not there, never a corrected part.
 */
describe('FIX-COM-005 box 4: recordsOfWorkOrder', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const read = (id: string) =>
    createServiceExecutionJobRecords({ database: db() }).recordsOfWorkOrder(id);

  const photo = async (
    workOrderId: string,
    status: 'UPLOADED' | 'PENDING_UPLOAD' | 'REJECTED',
    minutes: number,
    deletion = 'ACTIVE',
  ): Promise<string> => {
    const id = newId();
    await inTx((tx) =>
      tx.query(
        `INSERT INTO service.completion_evidence
           (id, work_order_id, evidence_kind, bucket, object_key, content_type, size_bytes, uploaded_by,
            uploaded_at, processing_status, deletion_status)
         VALUES ($1::uuid, $2::uuid, 'BEFORE', 'evidence',
                 'work-orders/' || $2::uuid::text || '/before/' || $1::uuid::text,
                 'image/jpeg', 10, $3, $4, $5, $6)`,
        [
          id,
          workOrderId,
          newId(),
          status === 'PENDING_UPLOAD' ? null : later(minutes),
          status,
          deletion,
        ],
      ),
    );
    return id;
  };

  const part = async (
    order: { readonly id: string; readonly technicianId: string },
    description: string,
    minutes: number,
    supersedes: string | null = null,
  ): Promise<string> => {
    const id = newId();
    await inTx((tx) =>
      tx.query(
        `INSERT INTO service.installed_parts
           (id, work_order_id, description, quantity, installed_by_technician_id, installed_at,
            supersedes_installed_part_id)
         VALUES ($1, $2, $3, 1, $4, $5, $6)`,
        [id, order.id, description, order.technicianId, later(minutes), supersedes],
      ),
    );
    return id;
  };

  test('the uploaded photos and the parts of this job, oldest first', async () => {
    const order = await inTx((tx) => createWorkOrder(tx));
    const other = await inTx((tx) => createWorkOrder(tx));
    const trap = await part(order, 'P trap', 20);
    const before = await photo(order.id, 'UPLOADED', 10);
    await photo(other.id, 'UPLOADED', 5);
    await part(other, 'Valve', 5);
    const answer = await read(order.id);
    expect(answer).toEqual([
      { kind: 'PHOTO', id: before, recordedAt: later(10), label: 'BEFORE' },
      { kind: 'MATERIAL', id: trap, recordedAt: later(20), label: 'P trap' },
    ]);
    expect(Object.isFrozen(answer)).toBe(true);
  });

  test('no photo that was never uploaded, was refused or is being deleted', async () => {
    const order = await inTx((tx) => createWorkOrder(tx));
    await photo(order.id, 'PENDING_UPLOAD', 1);
    await photo(order.id, 'REJECTED', 1);
    await photo(order.id, 'UPLOADED', 1, 'DELETION_PENDING');
    await photo(order.id, 'UPLOADED', 1, 'DELETED');
    expect(await read(order.id)).toEqual([]);
  });

  test('a corrected part is read as its correction only', async () => {
    const order = await inTx((tx) => createWorkOrder(tx));
    const wrong = await part(order, 'Trap', 1);
    const right = await part(order, 'P trap', 2, wrong);
    expect((await read(order.id)).map((record) => record.id)).toEqual([right]);
  });

  test('an unknown job has none; a wrong id and a failed read reject, never "no records"', async () => {
    expect(await read(newId())).toEqual([]);
    await expect(read('not-a-uuid')).rejects.toThrow(TypeError);
    const broken = createServiceExecutionJobRecords({
      database: {
        ...db(),
        transaction: () => Promise.reject(new Error('pool exhausted')),
      } as never,
    });
    await expect(broken.recordsOfWorkOrder(newId())).rejects.toThrow('pool exhausted');
    expect(() => createServiceExecutionJobRecords({} as never)).toThrow(TypeError);
  });
});
