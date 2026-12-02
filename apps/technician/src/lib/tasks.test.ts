import type { ApiFailure, ApiResult, WorkOrderCommandResponse } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type TaskIntent, createTaskIntentStore } from './task-intents';
import {
  MAX_TASK,
  TASKS_OPERATIONS,
  isTaskRefusal,
  loadTasks,
  parseTasks,
  resolvesTask,
  sendTask,
  settleTask,
} from './tasks';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const V1 = '33333333-3333-4333-8333-333333333333';
const OWNER = '44444444-4444-4444-8444-444444444444';

const failure = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const ok = <T>(data: T, status = 200): ApiResult<T> => ({
  ok: true,
  status,
  data,
  replayed: false,
  correlationId: 'c',
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(queue.shift());
      },
    } as never,
  };
}
const session = {
  withRenewal: <T>(run: () => Promise<T>) => run(),
  current: () => true,
} as never;

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  scope_version_id: V1,
  description: `Task ${id.slice(0, 2)}`,
  completed_at: '2030-01-05T15:00:00.000Z',
  ...extra,
});
const body = (extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  tasks: [row(T1), row(T2)],
  work_order_version: 9,
  can_record_task: true,
  scope_version_id: V1,
  ...extra,
});

describe('the read (D-3): an allowlist that decides nothing', () => {
  it('reads the tasks newest first (the server lists oldest first), the version and the scope version the server names', () => {
    expect(parseTasks(body(), WORK_ORDER)).toEqual({
      kind: 'tasks',
      view: {
        workOrderId: WORK_ORDER,
        tasks: [
          { id: T2, description: 'Task 22', completedAt: '2030-01-05T15:00:00.000Z' },
          { id: T1, description: 'Task 11', completedAt: '2030-01-05T15:00:00.000Z' },
        ],
        version: 9,
        canRecord: true,
        scopeVersionId: V1,
      },
    });
  });

  it('only the exact boolean true, a usable version and a named scope version open the form', () => {
    for (const extra of [
      { can_record_task: 'true' },
      { can_record_task: 1 },
      { can_record_task: false },
      { work_order_version: 0 },
      { work_order_version: '9' },
      { scope_version_id: null },
      { scope_version_id: 'v1' },
    ]) {
      const answer = parseTasks(body(extra), WORK_ORDER);
      expect(answer.kind, JSON.stringify(extra)).toBe('tasks');
      if (answer.kind !== 'tasks') continue;
      expect(answer.view.canRecord, JSON.stringify(extra)).toBe(false);
      expect(answer.view.scopeVersionId, JSON.stringify(extra)).toBeNull();
    }
  });

  it('a body naming another work order, or any task this app cannot read whole, is unreadable as a whole', () => {
    expect(parseTasks(body({ work_order_id: REQUEST }), WORK_ORDER).kind).toBe('unreadable');
    expect(parseTasks(null, WORK_ORDER).kind).toBe('unreadable');
    expect(parseTasks(body({ tasks: 'x' }), WORK_ORDER).kind).toBe('unreadable');
    for (const bad of [
      row(T1, { work_order_id: REQUEST }),
      row(T1, { id: 'x' }),
      row(T1, { description: 5 }),
      row(T1, { completed_at: 'not a time' }),
      row(T1, { scope_version_id: null }),
    ]) {
      expect(parseTasks(body({ tasks: [bad] }), WORK_ORDER).kind, JSON.stringify(bad)).toBe(
        'unreadable',
      );
    }
  });

  it('OD-W5-04: no money field is copied, even when a body carries one', () => {
    const answer = parseTasks(
      body({ price: { amount: 1 }, tasks: [row(T1, { amount_minor: 100 })] }),
      WORK_ORDER,
    );
    expect(JSON.stringify(answer)).not.toMatch(/price|amount|minor/);
  });

  it('one call; a 403 or 404 is the neutral refusal; any other failure stays a failure', async () => {
    const read = scripted(ok(body()));
    expect((await loadTasks(read.api, WORK_ORDER, 'c')).ok).toBe(true);
    expect(read.seen).toEqual([
      {
        operation: 'getWorkTasksAsTechnician',
        input: { params: { workOrderId: WORK_ORDER }, correlationId: 'c' },
      },
    ]);
    for (const status of [403, 404]) {
      const refused = await loadTasks(
        scripted(failure(status, 'AUTH_FORBIDDEN')).api,
        WORK_ORDER,
        'c',
      );
      expect(refused.ok && refused.data, String(status)).toEqual({ kind: 'refused' });
    }
    const down = await loadTasks(
      scripted(failure(503, 'DATABASE_UNAVAILABLE')).api,
      WORK_ORDER,
      'c',
    );
    expect(down.ok).toBe(false);
  });

  it('the bound EQUALS the request bound of the published contract, so it cannot drift', () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: Record<string, { properties: Record<string, { maxLength?: number }> }>;
      };
    };
    const request = contract.components.schemas.WorkTaskRequest?.properties;
    expect(request?.description?.maxLength).toBe(MAX_TASK);
    expect(Object.keys(request ?? {}).sort()).toEqual([
      'completed_at',
      'description',
      'expected_version',
      'scope_version_id',
    ]);
  });
});

const answerOf = (state: string, code = 'X', details = {}) =>
  ({
    ok: false,
    state,
    failure: {
      kind: 'api',
      status: 409,
      code,
      message: 'm',
      retryable: false,
      details,
      correlationId: 'ref-9',
    },
    intent: { idempotencyKey: 'k', correlationId: 'c' },
  }) as never;

describe('the settle table (plan section 3)', () => {
  it('maps every answer to its row', () => {
    expect(
      settleTask({
        ok: true,
        data: { work_order: {} } as WorkOrderCommandResponse,
        replayed: true,
        intent: { idempotencyKey: 'k', correlationId: 'c' },
      }),
    ).toEqual({ kind: 'saved' });
    expect(settleTask(answerOf('forbidden'))).toEqual({ kind: 'forbidden' });
    expect(settleTask(answerOf('not_found'))).toEqual({ kind: 'forbidden' });
    expect(settleTask(answerOf('conflict', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE'))).toEqual({
      kind: 'not_now',
    });
    expect(settleTask(answerOf('conflict', 'SERVICE_SCOPE_APPROVAL_REQUIRED'))).toEqual({
      kind: 'changed',
    });
    expect(settleTask(answerOf('conflict', 'VERSION_CONFLICT'))).toEqual({ kind: 'changed' });
    expect(settleTask(answerOf('key_reused'))).toEqual({ kind: 'key_reused' });
    expect(settleTask(answerOf('conflict', 'SERVICE_IDEMPOTENCY_MISMATCH'))).toEqual({
      kind: 'key_reused',
    });
    for (const state of [
      'unavailable',
      'rate_limited',
      'session_expired',
      'provider_unavailable',
    ]) {
      expect(settleTask(answerOf(state)), state).toEqual({ kind: 'not_delivered' });
    }
    for (const state of ['timeout', 'offline', 'in_progress', 'unexpected', 'aborted']) {
      expect(settleTask(answerOf(state)), state).toEqual({ kind: 'unconfirmed' });
    }
    expect(settleTask(answerOf('conflict', 'DATABASE_COMMIT_UNKNOWN'))).toEqual({
      kind: 'unconfirmed',
    });
    expect(settleTask(answerOf('not_registered'))).toEqual({ kind: 'refused' });
    expect(settleTask(answerOf('something_new'))).toEqual({
      kind: 'failed',
      state: 'something_new',
      reference: 'ref-9',
    });
  });

  it('a 400 names only the fields the server named that a person can act on', () => {
    expect(
      settleTask(
        answerOf('validation', 'SERVICE_REQUEST_INVALID', {
          fields: ['description', 'completed_at', 'scope_version_id', 'secret', 'description'],
        }),
      ),
    ).toEqual({ kind: 'invalid', fields: ['description', 'completed_at', 'scope_version_id'] });
    expect(settleTask(answerOf('validation', 'SERVICE_REQUEST_INVALID'))).toEqual({
      kind: 'invalid',
      fields: [],
    });
  });

  it('only a definitive answer resolves the key; an unknown answer keeps it; a refusal keeps the words', () => {
    for (const kind of ['unconfirmed', 'not_delivered'] as const) {
      expect(resolvesTask({ kind }), kind).toBe(false);
    }
    expect(resolvesTask({ kind: 'failed', state: 'x', reference: 'r' })).toBe(false);
    for (const kind of [
      'saved',
      'forbidden',
      'not_now',
      'changed',
      'key_reused',
      'refused',
    ] as const) {
      expect(resolvesTask({ kind }), kind).toBe(true);
    }
    expect(resolvesTask({ kind: 'invalid', fields: [] })).toBe(true);
    expect(isTaskRefusal({ kind: 'saved' })).toBe(false);
    expect(isTaskRefusal({ kind: 'forbidden' })).toBe(true);
    expect(isTaskRefusal({ kind: 'unconfirmed' })).toBe(false);
  });
});

describe('the send (D-6): one key per intent, the stored body unchanged on every retry', () => {
  const store = createTaskIntentStore(undefined);
  const begun = store.begin(REQUEST, OWNER, WORK_ORDER, 'record', {
    expected_version: 7,
    scope_version_id: V1,
    description: 'Cleared the trap',
    completed_at: '2030-01-05T15:00:00.000Z',
  });
  const intent = (begun as { intent: TaskIntent }).intent;

  it('calls recordWorkTask with exactly the contract fields, the stored body and key; a retried timeout keeps both', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    const outcome = await sendTask(api, session, intent, { sleep: () => Promise.resolve() });
    expect(outcome.ok).toBe(true);
    expect(TASKS_OPERATIONS).toEqual(['getWorkTasksAsTechnician', 'recordWorkTask']);
    expect(seen.map((s) => s.operation)).toEqual(['recordWorkTask', 'recordWorkTask']);
    for (const call of seen) {
      expect(call.input).toEqual({
        params: { workOrderId: WORK_ORDER },
        body: {
          expected_version: 7,
          scope_version_id: V1,
          description: 'Cleared the trap',
          completed_at: '2030-01-05T15:00:00.000Z',
        },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      });
    }
  });
});
