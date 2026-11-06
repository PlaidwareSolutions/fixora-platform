import type { AnalysisStatusResponse } from '@fixora/api-client';

/** A status as the server returns it, with test text that is not any real wording. */
export const CASE_ID = '11111111-1111-4111-8111-111111111111';

export function status(over: Partial<AnalysisStatusResponse> = {}): AnalysisStatusResponse {
  const step = over.step ?? 'RECEIVED';
  return {
    diagnostic_case_id: CASE_ID,
    status: 'SUBMITTED',
    version: 4,
    latest_analysis_outcome: null,
    review_status: null,
    step,
    stuck: false,
    safety_notice: null,
    wording_set_id: 'test-wording',
    wording_version: 1,
    release_status: 'NOT_FOR_RELEASE',
    notice: { title: `SERVER TITLE ${step}`, text: `SERVER TEXT ${step}` },
    stuck_notice: null,
    turnaround_notice: null,
    ...over,
  };
}
