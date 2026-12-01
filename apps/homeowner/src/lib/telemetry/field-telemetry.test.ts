import type { ApiClient, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from '../reporting';
import { observeApi, startPageTelemetry } from './field-telemetry';

const SENT = '44444444-4444-4444-8444-444444444444';
const ROUTE = () => '/service/acd061c7-60c3-4619-b6e2-c138cbb34abe/complete';

function answering(result: ApiResult<unknown>): ApiClient {
  return { call: () => Promise.resolve(result) } as unknown as ApiClient;
}

function strict() {
  const seen: ClientReport[] = [];
  const reporter = createReporter((report) => seen.push(report));
  return {
    seen,
    report: (fields: Readonly<Record<string, string>>) => {
      reporter.report(fields);
    },
  };
}

describe('FIX-HO-020 D-7: API failures carry the correlation id the call sent (AC-2)', () => {
  it('T-FT-1 a server refusal reports api_failed: operation, kind, client state and the id sent; never the server code', async () => {
    const { seen, report } = strict();
    const api = observeApi(
      answering({
        ok: false,
        failure: {
          kind: 'api',
          status: 409,
          code: 'VERSION_CONFLICT',
          correlationId: SENT,
          retryable: false,
        },
      } as unknown as ApiResult<unknown>),
      report,
      ROUTE,
    );
    const answer = await api.call('submitReview', {
      params: { reviewId: SENT },
      body: { expected_version: 1, answers: {} },
      idempotencyKey: 'k',
      correlationId: SENT,
    });
    expect(answer.ok).toBe(false);
    expect(seen).toEqual([
      {
        kind: 'error',
        name: 'api_failed',
        route: '/service/[requestId]/complete',
        operation: 'submitReview',
        code: 'api',
        state: 'conflict',
        correlationId: SENT,
      },
    ]);
    expect(JSON.stringify(seen)).not.toContain('VERSION_CONFLICT');
  });

  it('T-FT-2 a network failure reports its kind and the id sent; an abort and a success report nothing', async () => {
    const { seen, report } = strict();
    await observeApi(
      answering({ ok: false, failure: { kind: 'network', correlationId: SENT } }),
      report,
      ROUTE,
    ).call('getBookingOffer', {} as never);
    await observeApi(
      answering({ ok: false, failure: { kind: 'aborted', correlationId: SENT } }),
      report,
      ROUTE,
    ).call('getBookingOffer', {} as never);
    await observeApi(
      answering({ ok: true, data: {} } as unknown as ApiResult<unknown>),
      report,
      ROUTE,
    ).call('getBookingOffer', {} as never);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ code: 'network', state: 'offline', correlationId: SENT });
  });

  it('T-FT-3 a reporting fault never reaches the caller', async () => {
    const answer = await observeApi(
      answering({ ok: false, failure: { kind: 'timeout', correlationId: SENT } }),
      () => {
        throw new Error('sink down');
      },
      ROUTE,
    ).call('getBookingOffer', {} as never);
    expect(answer.ok).toBe(false);
  });
});

describe('FIX-HO-020 D-7, D-8: page telemetry', () => {
  function target() {
    const listeners = new Map<string, () => void>();
    return {
      listeners,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
  }

  it('T-FT-4 reports the switch once, runtime errors by code only, and stops cleanly', () => {
    const { seen, report } = strict();
    const t = target();
    const stop = startPageTelemetry(t, {
      report,
      serviceWorkerEnabled: true,
      route: () => '/home',
    });
    t.listeners.get('error')?.();
    t.listeners.get('unhandledrejection')?.();
    expect(seen).toEqual([
      { kind: 'funnel', name: 'feature_flag_exposed', route: '/home', code: 'service_worker_on' },
      { kind: 'error', name: 'runtime_error', route: '/home', code: 'uncaught_error' },
      { kind: 'error', name: 'runtime_error', route: '/home', code: 'unhandled_rejection' },
    ]);
    stop();
    expect(t.listeners.size).toBe(0);
  });
});
