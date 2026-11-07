import type { PreliminaryResultResponse } from '@fixora/api-client';

/** A result as the server returns it, with test text that is not any real wording. */
export function result(over: Partial<PreliminaryResultResponse> = {}): PreliminaryResultResponse {
  return {
    label: 'PRELIMINARY',
    technician_confirmed: false,
    diagnostic_case_id: '11111111-1111-4111-8111-111111111111',
    status: 'CUSTOMER_DECISION',
    recommendations: [
      {
        recommendation_code: 'RAW_CODE_NOT_FOR_DISPLAY',
        source_type: 'HUMAN_REVIEWED',
        confidence: 0.42,
        text: 'SERVER RECOMMENDATION TEXT',
      },
    ],
    scope: null,
    presentation: {
      wording_set_id: 'test-wording',
      wording_version: 1,
      release_status: 'NOT_FOR_RELEASE',
      preliminary_label: 'SERVER PRELIMINARY LABEL',
      confidence_notice: 'SERVER CONFIDENCE',
      limitations_notice: 'SERVER LIMITS',
      safety_instruction: 'SERVER SAFETY INSTRUCTION',
      next_step_notice: 'SERVER NEXT STEP',
      booking_notice: 'SERVER BOOKING',
      reviewed_notice: 'SERVER REVIEWED',
    },
    ...over,
  };
}
