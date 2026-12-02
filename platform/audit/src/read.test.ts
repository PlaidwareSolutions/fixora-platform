import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import {
  AUDIT_READ_COLUMNS,
  PLATFORM_READ_PAGE_LIMIT,
  auditEventPageStatement,
  listAuditEventPage,
  presentAuditRow,
} from './read.js';

/**
 * FIX-PLAT-009 (plan section 1.2, D-1, D-2, D-4, D-5): the staff read of audit events selects no
 * free-text column, binds every value, pages by keyset, and returns an identifier only when it is a
 * uuid and a code only in the writer's grammar.
 */

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ACTOR = '11111111-1111-4111-8111-111111111111';

function stored(n: number, change: Record<string, unknown> = {}) {
  return {
    audit_id: ID(n),
    actor_type: 'user',
    actor_id: ACTOR,
    action: 'case.close',
    resource_type: 'work_order',
    resource_id: ID(1000 + n),
    request_id: ID(2000 + n),
    correlation_id: ID(3000 + n),
    occurred_at: new Date(Date.UTC(2026, 10, 28, 12, 0, n)),
    reason_recorded: true,
    before_recorded: false,
    after_recorded: true,
    ...change,
  };
}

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

describe('the statement', () => {
  test('never selects reason or a summary as a value: each appears only inside IS NOT NULL', () => {
    const { sql } = auditEventPageStatement({});
    const select = sql.slice(0, sql.indexOf(' FROM '));
    for (const column of ['reason', 'before_summary', 'after_summary']) {
      const uses = select.match(new RegExp(`\\b${column}\\b[^,]*`, 'g')) ?? [];
      expect(uses.length, column).toBe(1);
      expect(uses[0], column).toMatch(new RegExp(`^${column} IS NOT NULL AS `));
    }
    expect(select).toBe(`SELECT ${AUDIT_READ_COLUMNS}`);
  });

  test('is one SELECT, newest first, bounded by one page plus one, with no filter when none is given', () => {
    const { sql, params } = auditEventPageStatement({});
    expect(sql).toMatch(/^SELECT /);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|FOR UPDATE|FOR SHARE)\b/i);
    expect(sql).not.toContain(' WHERE ');
    expect(sql).toContain('ORDER BY occurred_at DESC, audit_id DESC LIMIT $1');
    expect(params).toEqual([PLATFORM_READ_PAGE_LIMIT + 1]);
  });

  test('an area alone filters by the type, with no id condition (FIX-MGMT-013 D-2)', () => {
    const { sql, params } = auditEventPageStatement({ resource: { type: 'policy_version' } });
    expect(sql).toContain('WHERE resource_type = $1 ORDER BY');
    expect(sql).not.toContain('resource_id =');
    expect(params).toEqual(['policy_version', PLATFORM_READ_PAGE_LIMIT + 1]);
  });

  test('binds every filter value, never interpolating it', () => {
    const from = new Date('2026-11-01T00:00:00Z');
    const before = new Date('2026-11-02T00:00:00Z');
    const { sql, params } = auditEventPageStatement({
      resource: { type: 'work_order', id: ID(7) },
      actorId: ACTOR,
      action: 'case.close',
      occurredFrom: from,
      occurredBefore: before,
      after: ID(9),
    });
    expect(sql).toContain(
      'WHERE resource_type = $1 AND resource_id = $2 AND actor_id = $3 AND action = $4 AND occurred_at >= $5 AND occurred_at < $6 AND (occurred_at, audit_id) < (SELECT c.occurred_at, c.audit_id FROM platform.audit_events c WHERE c.audit_id = $7::uuid)',
    );
    expect(params).toEqual([
      'work_order',
      ID(7),
      ACTOR,
      'case.close',
      from,
      before,
      ID(9),
      PLATFORM_READ_PAGE_LIMIT + 1,
    ]);
    for (const value of [ID(7), ACTOR, 'case.close', ID(9)]) expect(sql).not.toContain(value);
  });
});

describe('the field rules (plan section 1.2, D-5)', () => {
  test('a well-formed row is shown with its flags and nothing withheld', () => {
    expect(presentAuditRow(stored(1))).toEqual({
      auditId: ID(1),
      actorType: 'user',
      actorId: ACTOR,
      action: 'case.close',
      resourceType: 'work_order',
      resourceId: ID(1001),
      requestId: ID(2001),
      correlationId: ID(3001),
      occurredAt: '2026-11-28T12:00:01.000Z',
      reasonRecorded: true,
      beforeRecorded: false,
      afterRecorded: true,
      withheld: [],
    });
  });

  test('an identifier that is not a uuid is withheld and named', () => {
    const view = presentAuditRow(
      stored(2, {
        actor_id: 'provider-subject|abc',
        resource_id: 'jane.doe@example.com',
        request_id: 'req 1',
        correlation_id: '+1 713 555 0100',
      }),
    );
    expect([view.actorId, view.resourceId, view.requestId, view.correlationId]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(view.withheld).toEqual(['actor_id', 'resource_id', 'request_id', 'correlation_id']);
  });

  test('a code outside the writer grammar is withheld and named; absent values are null, not withheld', () => {
    const view = presentAuditRow(
      stored(3, {
        actor_type: 'platform_admin',
        action: 'Closed by Jane',
        resource_type: null,
        resource_id: null,
        request_id: null,
      }),
    );
    expect(view.actorType).toBeNull();
    expect(view.action).toBeNull();
    expect(view.resourceType).toBeNull();
    expect(view.withheld).toEqual(['actor_type', 'action']);
    expect(presentAuditRow(stored(4, { resource_type: 'Risk Queue' })).withheld).toEqual([
      'resource_type',
    ]);
  });
});

describe('listAuditEventPage', () => {
  test('returns one page and the cursor of its last row when more rows exist', async () => {
    const rows = Array.from({ length: PLATFORM_READ_PAGE_LIMIT + 1 }, (_, i) => stored(i + 1));
    const { tx, calls } = recordingTx(rows);
    const page = await listAuditEventPage(tx, {});
    expect(page.rows).toHaveLength(PLATFORM_READ_PAGE_LIMIT);
    expect(page.nextAfter).toBe(ID(PLATFORM_READ_PAGE_LIMIT));
    expect(calls).toHaveLength(1);
  });

  test('has no cursor on the last page', async () => {
    const { tx } = recordingTx([stored(1), stored(2)]);
    const page = await listAuditEventPage(tx, {});
    expect(page.rows.map((row) => row.auditId)).toEqual([ID(1), ID(2)]);
    expect(page.nextAfter).toBeNull();
  });

  test.each([
    ['a resource whose id is not a uuid', { resource: { type: 'work_order', id: 'x' } }],
    ['a resource whose type is not a code', { resource: { type: 'Work Order', id: ID(1) } }],
    ['an area whose type is not a code', { resource: { type: 'Work Order' } }],
    ['an actor that is not a uuid', { actorId: 'someone' }],
    ['an action outside the grammar', { action: 'Case Close' }],
    ['an invalid time bound', { occurredFrom: new Date('nope') }],
    ['a cursor that is not a uuid', { after: '1' }],
  ])('refuses %s before any statement', async (_label, query) => {
    const { tx, calls } = recordingTx([]);
    await expect(listAuditEventPage(tx, query as never)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  test('refuses something that is not a transaction', async () => {
    await expect(listAuditEventPage({} as never, {})).rejects.toThrow(TypeError);
  });
});
