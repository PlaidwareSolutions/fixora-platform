import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { status } from '../status/fixtures.test-support';
import { result } from './fixtures.test-support';
import { loadResult } from './load';

/**
 * FIX-HO-007 D3, D5: the status is read first; the result only for `READY`; a stop is never
 * followed by a result read; a refused result read after a ready status is a normal "not ready";
 * any other failure is the failure.
 */
type Reads = Record<string, ApiResult<unknown>>;
function fakeApi(reads: Reads) {
  const calls: string[] = [];
  return {
    calls,
    api: {
      call: (operation: string) => {
        calls.push(operation);
        const answer = reads[operation];
        if (answer === undefined) return Promise.reject(new Error(`unexpected ${operation}`));
        return Promise.resolve(answer);
      },
    } as never,
  };
}
const ok = (data: unknown): ApiResult<unknown> => ({ ok: true, data }) as never;
const refusal = (code: string, status = 409): ApiResult<unknown> =>
  ({
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: 'm',
      retryable: false,
      details: {},
      correlationId: 'c',
    },
  }) as never;

describe('loadResult', () => {
  it.each([
    'NOT_SENT',
    'MORE_EVIDENCE',
    'RECEIVED',
    'WAITING_FOR_PERSON',
    'PREPARING_RESULT',
    'STOPPED',
    'CANCELLED',
  ])('%s reads the status only, never the result', async (step) => {
    const { api, calls } = fakeApi({ getAnalysisStatus: ok(status({ step: step as never })) });
    const answer = await loadResult(api, 'case', 'corr');
    expect(calls).toEqual(['getAnalysisStatus']);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'status' } });
  });

  it('READY reads the result and carries both', async () => {
    const { api, calls } = fakeApi({
      getAnalysisStatus: ok(status({ step: 'READY' })),
      getPreliminaryResult: ok(result()),
    });
    const answer = await loadResult(api, 'case', 'corr');
    expect(calls).toEqual(['getAnalysisStatus', 'getPreliminaryResult']);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'result' } });
  });

  it('a result refused as not ready after a ready status is a normal not-ready page, not an error', async () => {
    const { api } = fakeApi({
      getAnalysisStatus: ok(status({ step: 'READY' })),
      getPreliminaryResult: refusal('DIAGNOSIS_RESULT_NOT_READY'),
    });
    expect(await loadResult(api, 'case', 'corr')).toMatchObject({
      ok: true,
      data: { kind: 'status' },
    });
  });

  it('every other failure is the failure, from either read', async () => {
    const notFound = refusal('DIAGNOSIS_CASE_NOT_FOUND', 404);
    const first = fakeApi({ getAnalysisStatus: notFound });
    expect(await loadResult(first.api, 'case', 'corr')).toBe(notFound);
    const unavailable = refusal('API_UNAVAILABLE', 503);
    const second = fakeApi({
      getAnalysisStatus: ok(status({ step: 'READY' })),
      getPreliminaryResult: unavailable,
    });
    expect(await loadResult(second.api, 'case', 'corr')).toBe(unavailable);
  });
});
