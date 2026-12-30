import type { WorkOrderResponse } from '@fixora/api-client';

import type { DispatchException, DispatchWorkbenchData, MatchCandidate } from './use-dispatch-data';

/** Synthetic records for the unit and component tests (FIX-OPSW-006); no real value. */
export const ME = '11111111-1111-4111-8111-111111111111';
export const REQUEST_ID = '00000301-0000-4000-8000-000000000000';
export const TECHNICIAN_ID = '00000501-0000-4000-8000-000000000000';
export const OTHER_TECHNICIAN_ID = '00000502-0000-4000-8000-000000000000';
export const CANDIDATE_ID = '00000401-0000-4000-8000-000000000000';
export const WORK_ORDER_ID = '00000601-0000-4000-8000-000000000000';

export function exception(overrides: Partial<DispatchException> = {}): DispatchException {
  return {
    service_request_id: REQUEST_ID,
    state: 'MANUAL_DISPATCH',
    state_changed_at: '2026-11-20T10:00:00.000Z',
    trade_code: 'FIXTURE_TRADE',
    postal_code: '00000',
    reason: 'NO_ELIGIBLE_CANDIDATE',
    version: 5,
    homeowner_contacts: [],
    homeowner_wish: 'NOT_SAID',
    ...overrides,
  };
}

export function candidate(overrides: Partial<MatchCandidate> = {}): MatchCandidate {
  return {
    id: CANDIDATE_ID,
    technician_id: TECHNICIAN_ID,
    eligibility_result: 'ELIGIBLE',
    rank: 1,
    withdrawn: false,
    assignment_ended_by_takeover: false,
    ...overrides,
  };
}

export function workOrder(overrides: Partial<WorkOrderResponse> = {}): WorkOrderResponse {
  return {
    id: WORK_ORDER_ID,
    service_request_id: REQUEST_ID,
    state: 'CREATED',
    state_changed_at: '2026-11-21T10:00:00.000Z',
    version: 1,
    ...overrides,
  };
}

export function dispatchWorkbench(
  overrides: Partial<DispatchWorkbenchData> = {},
): DispatchWorkbenchData {
  return {
    request: exception(),
    candidates: [candidate()],
    workOrders: [],
    ...overrides,
  };
}
