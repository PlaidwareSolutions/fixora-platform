import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { RETENTION_CLASSES, type RetentionWindow } from './registry.js';
import {
  RETENTION_CUTOFF_SQL,
  describeWindow,
  isRetentionWindow,
  readRetentionCutoff,
  windowParams,
} from './window.js';

function recording(rows: readonly QueryRow[]) {
  const calls: { sql: string; params: readonly QueryParam[] | undefined }[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

describe('the window reading (FIX-DATA-007 D3)', () => {
  test('windowParams gives each active class its parameters: 30 days, 30 days, one year', () => {
    const params = Object.fromEntries(
      RETENTION_CLASSES.filter((entry) => entry.status === 'active').map((entry) => [
        entry.id,
        windowParams(entry.window),
      ]),
    );
    expect(params).toEqual({
      'http-idempotency-key': { years: 0, days: 30 },
      'delivered-outbox-event': { years: 0, days: 30 },
      'resolved-job-failure': { years: 1, days: 0 },
      'consumer-dedupe-marker': { years: 0, days: 30 },
      'supply-aggregate-operation': { years: 0, days: 30 },
      'fulfillment-aggregate-operation': { years: 0, days: 30 },
      'webhook-receipt-marker': { years: 0, days: 30 }, // G-COM-006-2
      'identity-privacy-export': { years: 0, days: 7 },
      'service-aggregate-operation': { years: 0, days: 30 }, // FIX-SVC-004 D-12
      'commerce-aggregate-operation': { years: 0, days: 30 }, // FIX-COM-004 Part 4
      'engagement-aggregate-operation': { years: 0, days: 30 }, // FIX-ENG-004 D-13
      'ecosystem-aggregate-operation': { years: 0, days: 30 }, // FIX-ECO-002 D-16
      'growth-aggregate-operation': { years: 0, days: 30 }, // FIX-GROW-004 D-14
    });
    expect(Object.isFrozen(windowParams({ days: 30 }))).toBe(true);
  });

  test('only whole positive days or years are windows', () => {
    for (const good of [{ days: 1 }, { days: 36_500 }, { years: 1 }, { years: 100 }]) {
      expect(isRetentionWindow(good), JSON.stringify(good)).toBe(true);
    }
    for (const bad of [
      { days: 0 },
      { days: -30 },
      { days: 30.5 },
      { days: 36_501 },
      { years: 101 },
      { days: '30' },
      { days: 30, years: 1 },
      { months: 1 },
      {},
      [],
      null,
      30,
    ]) {
      expect(isRetentionWindow(bad), JSON.stringify(bad)).toBe(false);
      expect(() => windowParams(bad as RetentionWindow), JSON.stringify(bad)).toThrow(TypeError);
    }
  });

  test('describeWindow is plain text for summaries', () => {
    expect(describeWindow({ days: 30 })).toBe('30 days');
    expect(describeWindow({ days: 1 })).toBe('1 day');
    expect(describeWindow({ years: 1 })).toBe('1 year');
    expect(describeWindow({ years: 2 })).toBe('2 years');
  });

  test('the cutoff statement subtracts the window in UTC from the reference time or now()', async () => {
    expect(RETENTION_CUTOFF_SQL).toContain(
      "(r.as_of AT TIME ZONE 'UTC' - make_interval(years => $2::int, days => $3::int)) AT TIME ZONE 'UTC'",
    );
    expect(RETENTION_CUTOFF_SQL).toContain('COALESCE($1::timestamptz, now())');
    expect(RETENTION_CUTOFF_SQL).not.toMatch(/interval '/);
    const asOf = new Date('2025-03-01T00:00:00.000Z');
    const cutoff = new Date('2024-03-01T00:00:00.000Z');
    const fixed = recording([{ as_of: asOf, cutoff }]);
    expect(await readRetentionCutoff(fixed.tx, { years: 1 }, asOf)).toEqual({ asOf, cutoff });
    expect(fixed.calls).toEqual([
      { sql: RETENTION_CUTOFF_SQL, params: ['2025-03-01T00:00:00.000Z', 1, 0] },
    ]);
    const now = recording([{ as_of: asOf, cutoff }]);
    await readRetentionCutoff(now.tx, { days: 30 });
    expect(now.calls[0]?.params).toEqual([null, 0, 30]);
    await expect(readRetentionCutoff(now.tx, { days: 30 }, new Date(Number.NaN))).rejects.toThrow(
      TypeError,
    );
    await expect(readRetentionCutoff(recording([]).tx, { days: 30 })).rejects.toThrow(
      'returned no row',
    );
  });
});
