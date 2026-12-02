import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { REVEAL_AUDIT_TEXT_SQL, revealAuditEventText } from './reveal.js';

/**
 * FIX-MGMT-013 D-4 (founder round 31, OD-PLAT-009-01 A): the per-row reveal reads one row's reason
 * and summaries by a bound id, in the caller's transaction, and nothing else.
 */

const ID = '00000000-0000-4000-8000-000000000001';

function recordingTx(rows: readonly QueryRow[]): {
  tx: Transaction;
  calls: { sql: string; params: readonly QueryParam[] | undefined }[];
} {
  const calls: { sql: string; params: readonly QueryParam[] | undefined }[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

describe('the reveal of one audit row', () => {
  test('is one SELECT of the free-text columns of one row, the id bound and lower-cased', async () => {
    const { tx, calls } = recordingTx([
      {
        audit_id: ID,
        reason: 'Customer asked by phone',
        before_summary: { status: 'ACTIVE' },
        after_summary: null,
      },
    ]);
    const revealed = await revealAuditEventText(tx, ID.toUpperCase());
    expect(calls).toEqual([{ sql: REVEAL_AUDIT_TEXT_SQL, params: [ID] }]);
    expect(REVEAL_AUDIT_TEXT_SQL).toMatch(
      /^SELECT audit_id, reason, before_summary, after_summary /,
    );
    expect(REVEAL_AUDIT_TEXT_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|FOR UPDATE)\b/i);
    expect(REVEAL_AUDIT_TEXT_SQL).not.toContain(ID);
    expect(revealed).toEqual({
      auditId: ID,
      reason: 'Customer asked by phone',
      beforeSummary: { status: 'ACTIVE' },
      afterSummary: null,
    });
    expect(Object.isFrozen(revealed)).toBe(true);
  });

  test('answers null when no row has the id', async () => {
    const { tx } = recordingTx([]);
    await expect(revealAuditEventText(tx, ID)).resolves.toBeNull();
  });

  test.each([['not-a-uuid'], [''], [`${ID}' OR '1'='1`]])(
    'refuses the id %j before any statement',
    async (id) => {
      const { tx, calls } = recordingTx([]);
      await expect(revealAuditEventText(tx, id)).rejects.toThrow(TypeError);
      expect(calls).toHaveLength(0);
    },
  );

  test('refuses something that is not a transaction', async () => {
    await expect(revealAuditEventText({} as never, ID)).rejects.toThrow(TypeError);
  });
});
