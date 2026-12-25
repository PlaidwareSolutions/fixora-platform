import { describe, expect, test } from 'vitest';

import type { ReconciliationItem } from '../../domain/aggregates/model.js';
import { isCheckByPerson } from './earlier-requests.js';

/**
 * G-COM-002-14 (review of #803, MEDIUM 3). Today the transaction that applies a second attempt's
 * decline also opens a new item, which holds the next request back by itself. This rule still decides
 * for requests that ended before that, so it is tested alone. Times are the database's, in seconds.
 */
describe('isCheckByPerson: which closing of an item is a check of an ended request', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 11, 24, 12, 0, second));
  const counts = (input: {
    closed: number;
    ended: number;
    possibleUntil: number;
    afterLoss?: boolean;
    status?: string;
  }) =>
    isCheckByPerson(
      {
        status: input.status ?? 'RESOLVED',
        updatedAt: at(input.closed),
        // the server's clock, wrong by a minute: never read
        resolvedAt: at(input.closed + 60),
      } as ReconciliationItem,
      {
        ownAnswer: input.afterLoss === true ? null : 'DECLINED',
        answerExpected: false,
        answerPossibleUntil: at(input.possibleUntil),
        attempts: 2,
        settledAfterLoss: input.afterLoss === true,
      },
      { updatedAt: at(input.ended) },
    );

  test('closed after the request ended: a check', () => {
    expect(counts({ closed: 30, ended: 20, possibleUntil: 10 })).toBe(true);
  });

  test("closed by the transaction that applied the call's own answer, or by one that began before it: no check", () => {
    expect(counts({ closed: 20, ended: 20, possibleUntil: 10 })).toBe(false);
    expect(counts({ closed: 15, ended: 20, possibleUntil: 10 })).toBe(false);
  });

  test('a lost answer: the CONFIRM that ended the request is itself the check', () => {
    expect(counts({ closed: 20, ended: 20, possibleUntil: 10, afterLoss: true })).toBe(true);
  });

  test('closed while the call could still answer, or not closed: no check', () => {
    expect(counts({ closed: 9, ended: 5, possibleUntil: 10 })).toBe(false);
    expect(counts({ closed: 9, ended: 5, possibleUntil: 10, afterLoss: true })).toBe(false);
    expect(counts({ closed: 30, ended: 20, possibleUntil: 10, status: 'OPEN' })).toBe(false);
  });
});
