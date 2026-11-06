import type {
  AnalysisStatusResponse,
  ApiClient,
  PreliminaryResultResponse,
} from '@fixora/api-client';

import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { viewOf } from '../status/steps';

/**
 * What one load of the result screen reads (FIX-HO-007 D3, D5): the server's status first, because
 * the stop and its wording live there; the result only when the step is `READY` (the result read
 * answers). A stop is never followed by a result read.
 */
export type Loaded =
  | {
      readonly kind: 'result';
      readonly status: AnalysisStatusResponse;
      readonly result: PreliminaryResultResponse;
      readonly at: Date;
    }
  | { readonly kind: 'status'; readonly status: AnalysisStatusResponse; readonly at: Date }
  /** The status said ready but the result read refused twice: a neutral page, never the ready notice. */
  | { readonly kind: 'neutral'; readonly status: AnalysisStatusResponse; readonly at: Date };

export async function loadResult(
  api: Pick<ApiClient, 'call'>,
  caseId: string,
  correlationId: string,
): Promise<LoadAnswer<Loaded>> {
  const status = await api.call('getAnalysisStatus', {
    params: { diagnosticId: caseId },
    correlationId,
  });
  if (!status.ok) return status;
  if (viewOf(status.data.step).kind !== 'ready') {
    return { ok: true, data: { kind: 'status', status: status.data, at: new Date() } };
  }
  const result = await api.call('getPreliminaryResult', {
    params: { diagnosticId: caseId },
    correlationId,
  });
  if (result.ok) {
    return {
      ok: true,
      data: { kind: 'result', status: status.data, result: result.data, at: new Date() },
    };
  }
  // a race: the result read refused after the status said ready (a stop recorded in between, for
  // instance). Read the status once more and use that answer; if it still says ready, the page is
  // neutral, never the ready notice with nothing under it.
  if (result.failure.kind === 'api' && result.failure.code === 'DIAGNOSIS_RESULT_NOT_READY') {
    const again = await api.call('getAnalysisStatus', {
      params: { diagnosticId: caseId },
      correlationId,
    });
    if (!again.ok) return again;
    const kind = viewOf(again.data.step).kind === 'ready' ? 'neutral' : 'status';
    return { ok: true, data: { kind, status: again.data, at: new Date() } };
  }
  return result;
}
