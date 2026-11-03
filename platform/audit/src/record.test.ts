import { SecretValue } from '@fixora/platform-config';
import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { ACTOR_CASES } from '@fixora/platform-events/testing';
import { runWithContext } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  type AuditActor,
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
/** A fixture internal User id (ADR-0012 R3); never a provider subject. */
const USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0e1';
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
  actor: { type: 'user', id: USER_ID },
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
      'user',
      USER_ID,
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
      'user',
      USER_ID,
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
      [{ ...minimal, actor: null }, 'actor must be'],
      [{ ...minimal, actor: { type: 'User', id: USER_ID } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'user', id: '' } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'user', id: '   ' } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'user', id: 'a\u0000b' } }, 'actor must be'],
      [{ ...minimal, actor: { type: 'user', id: 'operator-1' } }, 'ACTOR_ID_INVALID'],
      [
        { ...minimal, actor: { type: 'u'.repeat(MAX_AUDIT_TYPE_LENGTH + 1), id: USER_ID } },
        'actor must be',
      ],
      [
        { ...minimal, actor: { type: 'user', id: 'i'.repeat(MAX_AUDIT_IDENTIFIER_LENGTH + 1) } },
        'actor must be',
      ],
      [{ ...minimal, resource: { type: 'Case', id: 'case-7' } }, 'resource must be'],
      [
        { ...minimal, resource: { type: 'case', id: 'i'.repeat(MAX_AUDIT_IDENTIFIER_LENGTH + 1) } },
        'resource must be',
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

  test('AC-07: every case of the shared ADR-0012 table is refused before any statement, or recorded', async () => {
    for (const actorCase of ACTOR_CASES) {
      const { tx, calls } = fakeTransaction();
      const outcome = runWithContext(CONTEXT, () =>
        recordAuditEvent(tx, {
          ...minimal,
          actor: { type: actorCase.type as AuditActor['type'], id: actorCase.id },
        }),
      );
      if (actorCase.violation === undefined) {
        await expect(outcome, actorCase.name).resolves.toEqual({ auditId: AUDIT_ID });
        expect(calls[0]?.params?.slice(0, 2), actorCase.name).toEqual([
          actorCase.type,
          actorCase.id,
        ]);
      } else {
        const error = await outcome.then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(error, actorCase.name).toBeInstanceOf(TypeError);
        expect((error as TypeError).message, actorCase.name).toContain(actorCase.violation);
        // the message names the rule, never the value
        if (actorCase.id !== '') {
          expect((error as TypeError).message, actorCase.name).not.toContain(actorCase.id);
        }
        expect(calls, actorCase.name).toHaveLength(0);
      }
    }
  });

  test("an audit write with actor_type 'homeowner' is refused before any statement", async () => {
    const { tx, calls } = fakeTransaction();
    await expect(
      runWithContext(CONTEXT, () =>
        recordAuditEvent(tx, { ...minimal, actor: { type: 'homeowner' as never, id: USER_ID } }),
      ),
    ).rejects.toThrow('ACTOR_TYPE_UNKNOWN');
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

  test('FIX-ID-002 D10: a test registry admits its system actor; the default registry refuses it', async () => {
    const testActorId = '0b5e7c2a-6f1d-4c3b-9a8e-00000000d010';
    const registry = {
      version: 1,
      entries: [
        {
          key: 'fixture-system-actor',
          actor_id: testActorId,
          kind: 'job' as const,
          owner: 'FIX-ID-002',
          since: 1,
          description: 'A test-only system actor.',
        },
      ],
    };
    const input: AuditEventInput = { actor: { type: 'system', id: testActorId }, action: 'x.y' };
    const refused = fakeTransaction();
    await expect(
      runWithContext(CONTEXT, () => recordAuditEvent(refused.tx, input)),
    ).rejects.toThrow('ACTOR_SYSTEM_UNREGISTERED');
    expect(refused.calls).toHaveLength(0);
    const { tx, calls } = fakeTransaction();
    await runWithContext(CONTEXT, () => recordAuditEvent(tx, input, { registry }));
    expect(calls[0]?.params?.slice(0, 2)).toEqual(['system', testActorId]);
    // a user id that the test registry holds is refused (R3, R4) under that registry
    await expect(
      runWithContext(CONTEXT, () =>
        recordAuditEvent(tx, { ...input, actor: { type: 'user', id: testActorId } }, { registry }),
      ),
    ).rejects.toThrow('ACTOR_USER_REGISTERED');
  });

  test('FIX-ID-002 D10: malformed options are a TypeError before any statement', async () => {
    const { tx, calls } = fakeTransaction();
    for (const options of [null, 'x', { registry: {} }, { registry: { entries: 'x' } }]) {
      await expect(
        runWithContext(CONTEXT, () =>
          recordAuditEvent(
            tx,
            minimal,
            options as unknown as Parameters<typeof recordAuditEvent>[2],
          ),
        ),
      ).rejects.toThrow(TypeError);
    }
    expect(calls).toHaveLength(0);
  });
});
