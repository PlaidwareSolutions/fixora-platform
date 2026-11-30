import type { ApiClient, ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from '../offline-queue';
import { createReplayer } from '../offline-replay';
import { type ClientReport, createReporter } from '../reporting';
import { observeApi, startFieldTelemetry } from './field-telemetry';

/**
 * FIX-TECH-019 AC-2 (unit half): the correlation id a report carries is the one the API call sent.
 * The browser half is `tests/e2e/src/specs/tech-019-field-telemetry.spec.ts`.
 */

const SENT = '7b7b7b7b-1111-4111-8111-111111111111';
const USER = '44444444-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';

function reports() {
  const seen: ClientReport[] = [];
  const reporter = createReporter((report) => seen.push(report));
  return {
    seen,
    report: (fields: Readonly<Record<string, string>>) => {
      reporter.report(fields);
    },
  };
}

/** A fake API that answers with `answer` and echoes the correlation id the call sent, as the API does. */
function answering(make: (correlationId: string) => ApiResult<unknown>) {
  const sent: string[] = [];
  const api = {
    call: (_operation: string, input: { readonly correlationId?: string }) => {
      const correlationId = input.correlationId ?? 'missing';
      sent.push(correlationId);
      return Promise.resolve(make(correlationId));
    },
  } as unknown as ApiClient;
  return { api, sent };
}

const apiFailure = (correlationId: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status: 409,
    code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    message: 'Words the server wrote for a person: Mrs Alvarez at 12 Oak Lane',
    retryable: false,
    details: { description: 'Water stain behind the heater' },
    correlationId,
  } satisfies ApiFailure,
});

describe('observeApi (D-7)', () => {
  it('reports a failed call with the correlation id THE CALL SENT, its operation, code and state, and nothing of the message or details (T-FT-1)', async () => {
    const { api, sent } = answering(apiFailure);
    const { seen, report } = reports();
    const observed = observeApi(api, report, () => '/jobs/[requestId]/findings');
    const answer = await observed.call('recordTechnicianFinding', {
      params: { workOrderId: WORK_ORDER },
      body: {
        expected_version: 1,
        description: 'x',
        observed_at: '2030-01-05T15:00:00.000Z',
        supersedes_finding_id: null,
      },
      idempotencyKey: SENT,
      correlationId: SENT,
    });
    expect(answer.ok).toBe(false);
    expect(sent).toEqual([SENT]);
    expect(seen).toEqual([
      {
        kind: 'error',
        name: 'api_failed',
        route: '/jobs/[requestId]/findings',
        operation: 'recordTechnicianFinding',
        code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
        state: 'conflict',
        correlationId: SENT,
      },
    ]);
    const text = JSON.stringify(seen);
    for (const leak of ['Alvarez', 'Oak Lane', 'Water stain', WORK_ORDER]) {
      expect(text).not.toContain(leak);
    }
  });

  it('names a server code the contract does not declare for the operation `undeclared_code` (review M-1, T-FT-1b)', async () => {
    const { api } = answering(apiFailure);
    const { seen, report } = reports();
    // getTechnicianFindings declares no SERVICE_WRITE_NOT_ALLOWED_IN_STATE
    await observeApi(api, report, () => '/sync').call('getTechnicianFindings', {
      params: { workOrderId: WORK_ORDER },
      correlationId: SENT,
    });
    expect(seen.map((r) => [r.operation, r.code])).toEqual([
      ['getTechnicianFindings', 'undeclared_code'],
    ]);
  });

  it('reports a network failure by its kind and its id; reports nothing for a success or an abort (T-FT-2)', async () => {
    const { seen, report } = reports();
    const failing = observeApi(
      answering((correlationId) => ({ ok: false, failure: { kind: 'network', correlationId } }))
        .api,
      report,
      () => '/sync',
    );
    await failing.call('getOrganizationMemberships', { correlationId: SENT });
    expect(seen).toEqual([
      {
        kind: 'error',
        name: 'api_failed',
        route: '/sync',
        operation: 'getOrganizationMemberships',
        code: 'network',
        state: 'offline',
        correlationId: SENT,
      },
    ]);
    seen.length = 0;
    const fine = observeApi(
      answering((correlationId) => ({
        ok: true,
        status: 200,
        data: {},
        replayed: false,
        correlationId,
      })).api,
      report,
    );
    await fine.call('getOrganizationMemberships', { correlationId: SENT });
    const aborted = observeApi(
      answering((correlationId) => ({ ok: false, failure: { kind: 'aborted', correlationId } }))
        .api,
      report,
    );
    await aborted.call('getOrganizationMemberships', { correlationId: SENT });
    expect(seen).toEqual([]);
  });

  it('returns the answer unchanged even when reporting throws (T-FT-3)', async () => {
    const { api } = answering(apiFailure);
    const observed = observeApi(api, () => {
      throw new Error('reporter down');
    });
    const answer = await observed.call('getOrganizationMemberships', { correlationId: SENT });
    expect(answer).toEqual(apiFailure(SENT));
  });
});

describe('startFieldTelemetry (D-7, D-8)', () => {
  function target() {
    const listeners = new Map<string, () => void>();
    return {
      listeners,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
      fire: (type: string) => listeners.get(type)?.(),
    };
  }

  it('reports the switch once, runtime errors by code only, and the network transitions; stops cleanly (T-FT-4)', () => {
    const { seen, report } = reports();
    const t = target();
    const stop = startFieldTelemetry(t, {
      report,
      serviceWorkerEnabled: true,
      route: () => '/jobs/[requestId]/evidence',
    });
    for (const type of ['error', 'unhandledrejection', 'offline', 'online']) t.fire(type);
    expect(seen.map((r) => [r.name, r.code ?? null])).toEqual([
      ['feature_flag_exposed', 'service_worker_on'],
      ['runtime_error', 'uncaught_error'],
      ['runtime_error', 'unhandled_rejection'],
      ['offline_entered', null],
      ['online_restored', null],
    ]);
    expect(seen.every((r) => r.route === '/jobs/[requestId]/evidence')).toBe(true);
    stop();
    expect(t.listeners.size).toBe(0);
    const off = reports();
    startFieldTelemetry(target(), {
      report: off.report,
      serviceWorkerEnabled: false,
      route: () => '/',
    });
    expect(off.seen.map((r) => r.code)).toEqual(['service_worker_off']);
  });
});

describe('the offline replay carries the envelope correlation id (D-10)', () => {
  it('the replayed request sends the id the queued finding was stored with, and the committed report carries the same id (T-FT-5)', async () => {
    let stored: string | null = null;
    const storage = {
      getItem: (key: string) => (key === OFFLINE_QUEUE_STORAGE_KEY ? stored : null),
      setItem: (_k: string, v: string) => {
        stored = v;
      },
      removeItem: () => {
        stored = null;
      },
    };
    const queue = createOfflineQueue(storage, {
      now: () => Date.parse('2030-01-05T15:00:00.000Z'),
    });
    const made = queue.enqueue({
      type: 'service.record_finding',
      subjectId: REQUEST,
      ownerId: USER,
      entityId: WORK_ORDER,
      payload: {
        expected_version: 4,
        description: 'Corroded valve near the water heater',
        observed_at: '2030-01-05T15:00:00.000Z',
        supersedes_finding_id: null,
      },
    });
    if (made.kind !== 'queued') throw new Error('expected queued');
    const kept = made.operation.correlation_id;
    const sent: { operation: string; correlationId: string | undefined }[] = [];
    const api = {
      call: (operation: string, input: { readonly correlationId?: string }) => {
        sent.push({ operation, correlationId: input.correlationId });
        const correlationId = input.correlationId ?? 'missing';
        if (operation === 'getOrganizationMemberships') {
          return Promise.resolve({
            ok: true,
            status: 200,
            data: { user_id: USER, memberships: [] },
            replayed: false,
            correlationId,
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          data: { work_order: { id: WORK_ORDER } },
          replayed: false,
          correlationId,
        });
      },
    };
    const { seen, report } = reports();
    const replayer = createReplayer({
      api: api as never,
      session: {
        withRenewal: (run: () => Promise<unknown>) => run(),
        getState: () => ({ status: 'signed_in' }),
        bind: () => ({ withRenewal: (run: () => Promise<unknown>) => run(), current: () => true }),
      } as never,
      queue,
      reporter: { report },
      command: { sleep: () => Promise.resolve(), attempts: 1 },
    });
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['COMMITTED']);
    expect(sent.find((s) => s.operation === 'recordTechnicianFinding')?.correlationId).toBe(kept);
    expect(seen).toEqual([
      {
        kind: 'funnel',
        name: 'offline_operation_committed',
        route: '/jobs/[requestId]/findings',
        correlationId: kept,
      },
    ]);
    expect(JSON.stringify(seen)).not.toContain('Corroded');
  });
});

describe('the conflict and refused replays carry the envelope correlation id too (review minor 2)', () => {
  const answers = {
    conflict: {
      ok: false,
      failure: {
        kind: 'api',
        status: 409,
        code: 'VERSION_CONFLICT',
        message: 'x',
        retryable: false,
        details: {},
        correlationId: 'set-below',
      },
    },
    rejected: {
      ok: false,
      failure: {
        kind: 'api',
        status: 403,
        code: 'AUTH_FORBIDDEN',
        message: 'x',
        retryable: false,
        details: {},
        correlationId: 'set-below',
      },
    },
  } as const;
  for (const [outcome, answer] of Object.entries(answers)) {
    it(`a ${outcome} replay reports offline_operation_${outcome} with the id the request sent (T-FT-6 ${outcome})`, async () => {
      let stored: string | null = null;
      const storage = {
        getItem: (key: string) => (key === OFFLINE_QUEUE_STORAGE_KEY ? stored : null),
        setItem: (_k: string, v: string) => {
          stored = v;
        },
        removeItem: () => {
          stored = null;
        },
      };
      const queue = createOfflineQueue(storage, {
        now: () => Date.parse('2030-01-05T15:00:00.000Z'),
      });
      const made = queue.enqueue({
        type: 'service.record_finding',
        subjectId: REQUEST,
        ownerId: USER,
        entityId: WORK_ORDER,
        payload: {
          expected_version: 4,
          description: 'Corroded valve near the water heater',
          observed_at: '2030-01-05T15:00:00.000Z',
          supersedes_finding_id: null,
        },
      });
      if (made.kind !== 'queued') throw new Error('expected queued');
      const kept = made.operation.correlation_id;
      const sent: (string | undefined)[] = [];
      const api = {
        call: (operation: string, input: { readonly correlationId?: string }) => {
          const correlationId = input.correlationId ?? 'missing';
          if (operation === 'getOrganizationMemberships') {
            return Promise.resolve({
              ok: true,
              status: 200,
              data: { user_id: USER, memberships: [] },
              replayed: false,
              correlationId,
            });
          }
          sent.push(input.correlationId);
          return Promise.resolve({
            ...answer,
            failure: { ...answer.failure, correlationId },
          });
        },
      };
      const { seen, report } = reports();
      const replayer = createReplayer({
        api: api as never,
        session: {
          withRenewal: (run: () => Promise<unknown>) => run(),
          getState: () => ({ status: 'signed_in' }),
          bind: () => ({
            withRenewal: (run: () => Promise<unknown>) => run(),
            current: () => true,
          }),
        } as never,
        queue,
        reporter: { report },
        command: { sleep: () => Promise.resolve(), attempts: 1 },
      });
      expect((await replayer.replay()).map((r) => r.replay)).toEqual([outcome.toUpperCase()]);
      expect(sent).toEqual([kept]);
      expect(seen).toEqual([
        {
          kind: 'funnel',
          name: `offline_operation_${outcome}`,
          route: '/jobs/[requestId]/findings',
          correlationId: kept,
        },
      ]);
    });
  }
});
