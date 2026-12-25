import { describe, expect, test } from 'vitest';

import { assignmentStandingOf, isPayable } from './assignment-standing.js';

describe('G-COM-002-21: how the end of the assignment counts', () => {
  const endedAt = new Date('2026-12-25T10:00:00.000Z');

  test.each([
    ['a live one', { endedAt: null, endReason: null }, 'LIVE', true],
    ['ended by the completion', { endedAt, endReason: 'WORK_COMPLETED' }, 'COMPLETED', true],
    ['taken over by staff', { endedAt, endReason: 'STAFF_TAKEOVER' }, 'TAKEN_BACK', false],
    ['cancelled', { endedAt, endReason: 'REQUEST_CANCELLED' }, 'TAKEN_BACK', false],
    ['ended, not recorded why', { endedAt, endReason: 'UNRECORDED' }, 'UNKNOWN', false],
    ['ended without a reason', { endedAt, endReason: null }, 'UNKNOWN', false],
    ['a reason Commerce does not know', { endedAt, endReason: 'NEW_REASON' }, 'UNKNOWN', false],
    ['no assignment', undefined, 'UNKNOWN', false],
  ] as const)('%s', (_, facts, standing, payable) => {
    expect(assignmentStandingOf(facts, false)).toBe(standing);
    expect(isPayable(assignmentStandingOf(facts, false))).toBe(payable);
  });

  test('G-COM-002-22: completed work counts over a takeover or a cancellation, and over nothing Commerce does not know', () => {
    const standing = (endReason: string | null) =>
      assignmentStandingOf({ endedAt, endReason }, true);
    expect(['STAFF_TAKEOVER', 'REQUEST_CANCELLED', 'WORK_COMPLETED'].map(standing)).toEqual([
      'COMPLETED',
      'COMPLETED',
      'COMPLETED',
    ]);
    expect(['UNRECORDED', null, 'NEW_REASON'].map(standing)).toEqual([
      'UNKNOWN',
      'UNKNOWN',
      'UNKNOWN',
    ]);
    expect(assignmentStandingOf(undefined, true)).toBe('UNKNOWN');
    expect(assignmentStandingOf({ endedAt: null, endReason: null }, true)).toBe('LIVE');
  });
});
