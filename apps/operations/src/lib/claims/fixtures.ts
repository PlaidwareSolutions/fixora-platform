import type { ClaimDetailResponse, ClaimResponse } from '@fixora/api-client';

/** Real-shaped claim records for the unit tests (FIX-OPSW-009). Fixture ids only. */
export const CLAIM_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000900101';
export const WORK_ORDER_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000900201';
export const SERVICE_REQUEST_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000900301';
export const INCIDENT_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000900401';

export function claim(overrides: Partial<ClaimResponse> = {}): ClaimResponse {
  return {
    claim_id: CLAIM_ID,
    work_order_id: WORK_ORDER_ID,
    service_request_id: SERVICE_REQUEST_ID,
    incident_id: null,
    status: 'OPEN',
    outcome_code: null,
    outcome_policy_version: null,
    version: 1,
    opened_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

export function detail(overrides: Partial<ClaimResponse> = {}): ClaimDetailResponse {
  return { claim: claim(overrides), evidence: [], steps: [] };
}
