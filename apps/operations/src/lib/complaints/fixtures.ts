import type { ComplaintResponse, IncidentResponse } from '@fixora/api-client';

/** Real-shaped complaint and incident records for the unit tests (FIX-OPSW-009 Part 2). Fixture ids. */
export const COMPLAINT_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000910101';
export const INCIDENT_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000910401';
export const WORK_ORDER_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000910201';
export const SERVICE_REQUEST_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000910301';

export function complaint(overrides: Partial<ComplaintResponse> = {}): ComplaintResponse {
  return {
    complaint_id: COMPLAINT_ID,
    work_order_id: WORK_ORDER_ID,
    service_request_id: SERVICE_REQUEST_ID,
    subject_kind: 'TECHNICIAN',
    category_code: 'LATE_ARRIVAL',
    policy_version: 'v1',
    status: 'OPEN',
    version: 1,
    opened_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

export function incident(overrides: Partial<IncidentResponse> = {}): IncidentResponse {
  return {
    incident_id: INCIDENT_ID,
    work_order_id: WORK_ORDER_ID,
    service_request_id: SERVICE_REQUEST_ID,
    reason_code: 'WATER_DAMAGE',
    policy_version: 'v1',
    occurred_at: '2026-12-01T09:00:00.000Z',
    status: 'OPEN',
    version: 1,
    opened_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}
