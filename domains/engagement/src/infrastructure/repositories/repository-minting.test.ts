import { describe, expect, test } from 'vitest';

import { notification, review } from '../../domain/state-machines/fixtures.test-support.js';
import { queueNotification } from '../../domain/state-machines/notification-operations.js';
import { submitReview } from '../../domain/state-machines/review-operations.js';
import { NO_FEEDBACK_ANSWERS } from '../../domain/value-objects/vocabulary.js';
import { notificationRepository } from './notification-repository.js';
import { reviewRepository } from './review-repository.js';

/**
 * FIX-ENG-003 decision D-2 (AC-3): a save takes only a change a state-machine operation returned.
 * A hand-made change, a copy of a minted one or an altered one is a `TypeError` before any statement
 * reaches the database (the fake transaction records every statement).
 */
function fakeTransaction() {
  const statements: string[] = [];
  return {
    statements,
    tx: {
      query: (sql: string) => {
        statements.push(sql);
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    } as never,
  };
}

describe('the repositories save only minted changes (D-2)', () => {
  test('a hand-made notification change is refused before any statement', async () => {
    const { tx, statements } = fakeTransaction();
    const n = notification('SENT');
    await expect(
      notificationRepository.saveNotification(tx, { id: n.id, state: 'DELIVERED', version: 4 }),
    ).rejects.toThrow(/change must be a change a state-machine operation returned/);
    expect(statements).toEqual([]);
  });

  test('a copy of a minted change is refused, and a minted change cannot be altered', async () => {
    const { tx, statements } = fakeTransaction();
    const { change } = queueNotification(notification('CREATED'));
    await expect(notificationRepository.saveNotification(tx, { ...change })).rejects.toThrow(
      TypeError,
    );
    expect(() => {
      (change as { state: string }).state = 'DELIVERED';
    }).toThrow(TypeError);
    expect(statements).toEqual([]);
  });

  test('a minted change reaches the database', async () => {
    const { tx, statements } = fakeTransaction();
    const { change } = queueNotification(notification('CREATED'));
    // the fake returns no row, so the save reports the notification missing after its statement
    await expect(notificationRepository.saveNotification(tx, change)).rejects.toMatchObject({
      code: 'ENGAGEMENT_NOTIFICATION_NOT_FOUND',
    });
    expect(statements.length).toBeGreaterThan(0);
  });

  test('a hand-made review change (answers included) is refused before any statement', async () => {
    const { tx, statements } = fakeTransaction();
    const r = review('REQUESTED');
    await expect(
      reviewRepository.saveReview(tx, {
        id: r.id,
        state: 'SUBMITTED',
        submittedAt: r.requestedAt,
        answers: { ...NO_FEEDBACK_ANSWERS, problem_fixed: 'YES' },
        version: r.version,
      }),
    ).rejects.toThrow(/change must be a change a state-machine operation returned/);
    // a copy of a minted change is hand-made too
    const { change } = submitReview(r, NO_FEEDBACK_ANSWERS, r.requestedAt);
    await expect(reviewRepository.saveReview(tx, { ...change })).rejects.toThrow(
      /change must be a change a state-machine operation returned/,
    );
    expect(statements).toEqual([]);
  });
});
