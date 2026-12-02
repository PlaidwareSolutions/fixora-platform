import type {
  IncidentListResponse,
  IncidentResponse,
  OpenIncidentRequest,
} from '@fixora/api-client';

import { type ClaimDeps, type ClaimResult, keyed, readWith, submit } from '../claims/claim-api';

/**
 * Every call the incident screens make (FIX-OPSW-009 Part 2 D-14): the incidents of one work order,
 * one incident and the open command, with the claim screens' mechanics. An incident has one state
 * (`OPEN`) and no step: nothing else is offered.
 */

export const readIncidents = (
  deps: ClaimDeps,
  workOrderId: string,
): Promise<ClaimResult<IncidentListResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listIncidents', { query: { work_order_id: workOrderId }, correlationId }),
  );

export const readIncident = (
  deps: ClaimDeps,
  incidentId: string,
): Promise<ClaimResult<IncidentResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getIncident', { params: { incidentId }, correlationId }),
  );

/** The draft scope of the incident list (the work order looked at and the open form). */
export const INCIDENT_LIST_SCOPE = 'incidents-list';

/**
 * The instant a `datetime-local` field names, in the browser's zone, as an RFC 3339 instant with an
 * offset (`Z`); `undefined` for an empty or unreadable value. The server refuses a future instant.
 */
export function occurredAtOf(local: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local)) return undefined;
  const at = new Date(local);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

export const openIncidentBody = (
  workOrderId: string,
  reasonCode: string,
  occurredAt: string,
): OpenIncidentRequest => ({
  work_order_id: workOrderId,
  reason_code: reasonCode,
  occurred_at: occurredAt,
});

export function openIncident(
  deps: ClaimDeps,
  workOrderId: string,
  reasonCode: string,
  occurredAt: string,
): Promise<ClaimResult<IncidentResponse>> {
  const body = openIncidentBody(workOrderId, reasonCode, occurredAt);
  return submit(deps, `${INCIDENT_LIST_SCOPE}:open`, body, (intent) =>
    deps.api.call('openIncident', { body, ...keyed(intent) }),
  );
}
