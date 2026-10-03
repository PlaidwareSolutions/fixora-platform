import { SecretValue } from '@fixora/platform-config';
import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  type AuditEventInput,
  INSERT_AUDIT_EVENT_SQL,
  MAX_AUDIT_ACTION_LENGTH,
  MAX_AUDIT_IDENTIFIER_LENGTH,
  MAX_AUDIT_REASON_LENGTH,
  MAX_AUDIT_SUMMARY_BYTES,
  MAX_AUDIT_TYPE_LENGTH,
  recordAuditEvent,
} from './record.js';

const AUDIT_ID = '00000000-0000-4000-8000-000000000001';
const CONTEXT = { correlation_id: 'fixture-correlation-1', request_id: 'fixture-request-1' };

interface Call {
  readonly sql: string;
  readonly params: readonly QueryParam[] | undefined;
}

/** A recording fake transaction: it records every statement and answers with the given rows. */
function fakeTransaction(rows: readonly QueryRow[] = [{ audit_id: AUDIT_ID }]) {
  const calls: Call[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

/** The serialised text of a JSON parameter, read through its internal accessor. */
const jsonText = (param: QueryParam | undefined): unknown =>
  (param as unknown as { readonly text: string } | null)?.text;

const minimal: AuditEventInput = {
  actor: { type: 'fixture-operator', id: 'operator-1' },
  action: 'fixture.case.close',
};

const full: AuditEventInput = {
  ...minimal,
  resource: { type: 'fixture_case', id: 'case-7' },
  reason: 'Customer asked to close the case.',
  before: { state: 'open' },
  after: { state: 'closed' },
};

describe('recordAuditEvent', () => {
  test('sends one parameterised insert with every column in order, in the current unit of work', async () => {
    const { tx, calls } = fakeTransaction();
    const recorded = await runWithContext(CONTEXT, () => recordAuditEvent(tx, full));
    expect(recorded).toEqual({ auditId: AUDIT_ID });
    expect(Object.isFrozen(recorded)).toBe(true);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.sql).toBe(INSERT_AUDIT_EVENT_SQL);
    expect(call?.sql).toContain('INSERT INTO platform.audit_events');
    const params = call?.params ?? [];
    expect(params).toHaveLength(10);
    expect(params.slice(0, 5)).toEqual([
      'fixture-operator',
      'operator-1',
      'fixture.case.close',
      'fixture_case',
      'case-7',
    ]);
    expect(jsonText(params[5])).toBe('{"state":"open"}');
    expect(jsonText(params[6])).toBe('{"state":"closed"}');
    expect(params.slice(7)).toEqual([
      'Customer asked to close the case.',
      'fixture-request-1',
      'fixture-correlation-1',
    ]);
  });

  test('optional fields are sent as null; a job context without a request id records none', async () => {
    const { tx, calls } = fakeTransaction();
    await runWithContext({ correlation_id: 'fixture-job-correlation' }, () =>
      recordAuditEvent(tx, minimal),
    );
    expect(calls[0]?.params).toEqual([
      'fixture-operator',
      'operator-1',
      'fixture.case.close',
      null,
      null,
      null,
      null,
      null,
      null,
      'fixture-job-correlation',
    ]);
  });

  test('outside a unit of work recording is refused before any statement', async () => {
    const { tx, calls } = fakeTransaction();
    await expect(recordAuditEvent(tx, full)).rejects.toThrow(TypeError);
    await expect(recordAuditEvent(tx, full)).rejects.toThrow('no unit-of-work context');
    expect(calls).toHaveLength(0);
  });

  test('every invalid input is a TypeError before any statement', async () => {
    const { tx, calls } = fakeTransaction();
    const cases: [unknown, string][] = [
      [undefined, 'input must be an object'],
      [{ ...minimal, actor: undefined }, 'actor must be'],
      [{ ...minimal, actor: { type: 'Operator', id: 'x' } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'operator', id: '' } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'operator', id: '   ' } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'operator', id: 'a\u0000b' } }, 'actor must be'],
      [
        { ...minimal, actor: { type: 'o'.repeat(MAX_AUDIT_TYPE_LENGTH + 1), id: 'x' } },
        'actor must be',
      ],
      [
        {
          ...minimal,
          actor: { type: 'operator', id: 'i'.repeat(MAX_AUDIT_IDENTIFIER_LENGTH + 1) },
        },
        'actor must be',
      ],
      [{ ...minimal, action: '' }, 'action must be'],
      [{ ...minimal, action: 'Case.Close' }, 'action must be'],
      [{ ...minimal, action: 'case..close' }, 'action must be'],
      [{ ...minimal, action: `a.${'b'.repeat(MAX_AUDIT_ACTION_LENGTH)}` }, 'action must be'],
      [{ ...minimal, action: 42 }, 'action must be'],
      [{ ...minimal, resource: null }, 'resource must be'],
      [{ ...minimal, resource: { type: 'case' } }, 'resource must be'],
      [{ ...minimal, reason: '' }, 'reason must be'],
      [{ ...minimal, reason: '  ' }, 'reason must be'],
      [{ ...minimal, reason: 'r'.repeat(MAX_AUDIT_REASON_LENGTH + 1) }, 'reason must be'],
      [{ ...minimal, reason: 'bell\u0007' }, 'reason must be'],
      [{ ...minimal, before: { at: new Date(0) } }, 'before must be a JSON summary'],
      [
        { ...minimal, after: { secret: new SecretValue('fixture-not-a-secret') } },
        'after must be a JSON summary',
      ],
      [{ ...minimal, after: { big: 10n } }, 'after must be a JSON summary'],
      [{ ...minimal, before: { blob: 'x'.repeat(MAX_AUDIT_SUMMARY_BYTES) } }, 'not a snapshot'],
    ];
    for (const [input, message] of cases) {
      const outcome = runWithContext(CONTEXT, () => recordAuditEvent(tx, input as AuditEventInput));
      await expect(outcome).rejects.toThrow(TypeError);
      await expect(
        runWithContext(CONTEXT, () => recordAuditEvent(tx, input as AuditEventInput)),
      ).rejects.toThrow(message);
    }
    expect(calls).toHaveLength(0);
  });

  test('a cyclic summary is refused', async () => {
    const { tx, calls } = fakeTransaction();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await expect(
      runWithContext(CONTEXT, () => recordAuditEvent(tx, { ...minimal, before: cyclic as never })),
    ).rejects.toThrow('before must be a JSON summary');
    expect(calls).toHaveLength(0);
  });

  test('accepts a reason with line breaks and summaries up to the bound', async () => {
    const { tx, calls } = fakeTransaction();
    const blob = 'x'.repeat(MAX_AUDIT_SUMMARY_BYTES - '{"b":""}'.length);
    await runWithContext(CONTEXT, () =>
      recordAuditEvent(tx, { ...minimal, reason: 'line one\nline two', before: { b: blob } }),
    );
    expect(calls).toHaveLength(1);
  });

  test('a non-transaction is a TypeError', async () => {
    for (const tx of [undefined, null, {}, { query: 'x' }]) {
      await expect(
        runWithContext(CONTEXT, () => recordAuditEvent(tx as unknown as Transaction, minimal)),
      ).rejects.toThrow('tx must be a Transaction');
    }
  });

  test('a database failure propagates unchanged; a missing audit_id is an error', async () => {
    const failure = new Error('fixture database failure');
    const failing: Transaction = { query: () => Promise.reject(failure) };
    await expect(runWithContext(CONTEXT, () => recordAuditEvent(failing, minimal))).rejects.toBe(
      failure,
    );
    const { tx } = fakeTransaction([]);
    await expect(runWithContext(CONTEXT, () => recordAuditEvent(tx, minimal))).rejects.toThrow(
      'did not return an audit_id',
    );
  });
});
