import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { AssignmentEndReason } from '../../domain/value-objects/vocabulary.js';
import { ASSIGNMENT_END_REASONS } from '../../domain/value-objects/vocabulary.js';
import { assignmentRepository } from './assignment-repository.js';
import {
  createAssignment,
  createRequestWithCandidates,
  newId,
  useTestDatabase,
} from './fulfillment.test-support.js';

/**
 * FIX-CON-009 (plan D-1, D-2) against a real PostgreSQL: the assignment counts of the named technician
 * rows, live and ended by each closed reason. Each test uses fresh technician ids.
 */
describe('FIX-CON-009: countAssignmentsOfTechnicians', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const later = new Date('2026-11-11T12:00:00.000Z');

  /** One assignment of `technicianId` on a fresh request, ended with `reason` unless `live`. */
  const assignment = async (
    technicianId: string,
    end: AssignmentEndReason | 'live' | 'ended-without-reason',
  ): Promise<void> => {
    const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
    const made = await inTx((tx) => createAssignment(tx, request, technicianId));
    if (end === 'live') return;
    if (end === 'ended-without-reason') {
      // the pre-deploy window of 0061: an end with no stored reason
      await inTx((tx) =>
        tx.query('UPDATE fulfillment.assignments SET ended_at = $2 WHERE id = $1', [
          made.id,
          later,
        ]),
      );
      return;
    }
    await inTx((tx) =>
      assignmentRepository.endAssignment(tx, {
        id: made.id,
        endedAt: later,
        version: made.version,
        reason: end as Exclude<AssignmentEndReason, 'UNRECORDED'>,
      }),
    );
  };

  test('live and ended by reason, only the named technicians, every reason present', async () => {
    const [a, b, other] = [newId(), newId(), newId()] as const;
    await assignment(a, 'live');
    await assignment(b, 'live');
    await assignment(a, 'WORK_COMPLETED');
    await assignment(a, 'WORK_COMPLETED');
    await assignment(b, 'REQUEST_CANCELLED');
    await assignment(b, 'ended-without-reason');
    await assignment(other, 'live');
    await assignment(other, 'WORK_COMPLETED');
    const counts = await inTx((tx) =>
      assignmentRepository.countAssignmentsOfTechnicians(tx, [a, b]),
    );
    expect(counts).toEqual({
      live: 2,
      ended: { REQUEST_CANCELLED: 1, STAFF_TAKEOVER: 0, WORK_COMPLETED: 2, UNRECORDED: 1 },
    });
    expect(Object.keys(counts.ended)).toEqual([...ASSIGNMENT_END_REASONS]);
    expect(Object.isFrozen(counts)).toBe(true);
    // a technician named twice counts once
    expect(
      (await inTx((tx) => assignmentRepository.countAssignmentsOfTechnicians(tx, [a, a, b]))).live,
    ).toBe(2);
  });

  test('no technician rows: all zero', async () => {
    expect(await inTx((tx) => assignmentRepository.countAssignmentsOfTechnicians(tx, []))).toEqual({
      live: 0,
      ended: { REQUEST_CANCELLED: 0, STAFF_TAKEOVER: 0, WORK_COMPLETED: 0, UNRECORDED: 0 },
    });
  });

  test('review m3: at most 1,000 technician rows; a longer list is refused, never truncated', async () => {
    const many = Array.from({ length: 1001 }, () => newId());
    await expect(
      inTx((tx) => assignmentRepository.countAssignmentsOfTechnicians(tx, many)),
    ).rejects.toThrow(TypeError);
    expect(
      (
        await inTx((tx) =>
          assignmentRepository.countAssignmentsOfTechnicians(tx, many.slice(0, 1000)),
        )
      ).live,
    ).toBe(0);
  });

  test('an id that is not a lowercase uuid is refused', async () => {
    await expect(
      inTx((tx) => assignmentRepository.countAssignmentsOfTechnicians(tx, ['nope'])),
    ).rejects.toThrow(TypeError);
  });
});
