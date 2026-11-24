import type { JsonValue } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import { bookingBlocksPolicy } from '../../policies/booking-blocks.js';

/**
 * FIX-FUL-006 plan D-1, D-2: `fulfillment.booking-blocks` judges each window's local facts against
 * the version's two blocks and weekdays. The values are TEST DATA in the decided shape (OD-W4-17).
 */
const VALUES = {
  morningStartMinute: 480,
  morningEndMinute: 720,
  afternoonStartMinute: 720,
  afternoonEndMinute: 1020,
  offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
};
const w = (weekday: string, startMinute: number, endMinute: number, wallClockExact = true) => ({
  weekday,
  startMinute,
  endMinute,
  wallClockExact,
});
const run = (windows: unknown[], values: Record<string, unknown> = VALUES) =>
  (
    bookingBlocksPolicy.evaluate as (
      c: JsonValue,
      v: unknown,
    ) => { outcome: string; reasons: string[] }
  )({ windows } as JsonValue, values);

describe('fulfillment.booking-blocks', () => {
  test('the morning and the afternoon block of an offered weekday match', () => {
    expect(run([w('TUE', 480, 720)])).toEqual({ outcome: 'allow', reasons: ['BLOCKS_MATCH'] });
    expect(run([w('SAT', 720, 1020), w('MON', 480, 720)])).toEqual({
      outcome: 'allow',
      reasons: ['BLOCKS_MATCH'],
    });
  });

  test('anything else is not offered: a day not offered, a shift, a union, an inexact instant, one bad of two', () => {
    for (const windows of [
      [w('SUN', 480, 720)],
      [w('TUE', 481, 721)],
      [w('TUE', 480, 1020)],
      [w('TUE', 480, 720, false)],
      [w('TUE', 480, 720), w('TUE', 720, 1019)],
      [w('TUE', 480, 720 + 1440)],
    ]) {
      expect(run(windows)).toEqual({ outcome: 'deny', reasons: ['WINDOW_NOT_OFFERED'] });
    }
  });

  test('asked with no windows, a usable version answers NO_WINDOWS', () => {
    expect(run([])).toEqual({ outcome: 'deny', reasons: ['NO_WINDOWS'] });
  });

  test('values that cannot describe two blocks are refused whatever is asked', () => {
    for (const values of [
      { ...VALUES, morningStartMinute: -1 },
      { ...VALUES, morningEndMinute: 480 },
      { ...VALUES, afternoonStartMinute: 700 },
      { ...VALUES, afternoonEndMinute: 720 },
      { ...VALUES, afternoonEndMinute: 1441 },
      { ...VALUES, offeredWeekdays: [] },
      { ...VALUES, offeredWeekdays: ['MONDAY'] },
      { ...VALUES, offeredWeekdays: ['MON', 'MON'] },
    ]) {
      expect(run([], values)).toEqual({ outcome: 'deny', reasons: ['VALUES_INVALID'] });
      expect(run([w('TUE', 480, 720)], values)).toEqual({
        outcome: 'deny',
        reasons: ['VALUES_INVALID'],
      });
    }
  });
});
