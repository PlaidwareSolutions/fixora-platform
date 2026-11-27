import type { ServiceExecutionFacade } from '@fixora/domain-service-execution';

/**
 * The work order facts the incident route passes to `OpenIncident` as command input (FIX-RISK-007
 * decision D-7; ADR-0011 S2, S4, P1). Trust & Risk declares no port and calls no other domain, so the
 * composition root reads the work order from Service Execution's public facade, built on the
 * decision pool, before the command runs, and hands the route only the two identifiers the incident
 * keeps. `undefined` is an unknown work order (the route answers `INCIDENT_WORK_ORDER_UNKNOWN`); a
 * rejection is a failed read, passed through so the route fails closed with
 * `RISK_INPUT_SOURCE_UNAVAILABLE` and writes nothing (S6). No scope, price or state leaves here.
 */

export interface IncidentWorkOrderFacts {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
}

export type IncidentWorkOrderReader = (
  workOrderId: string,
) => Promise<IncidentWorkOrderFacts | undefined>;

export function createIncidentWorkOrderReader(
  facade: Pick<ServiceExecutionFacade, 'getApprovedScopeVersion'>,
): IncidentWorkOrderReader {
  if (typeof facade.getApprovedScopeVersion !== 'function') {
    throw new TypeError('createIncidentWorkOrderReader: the Service Execution facade is required');
  }
  return async (workOrderId) => {
    const found = await facade.getApprovedScopeVersion(workOrderId);
    if (found === undefined) return undefined;
    return Object.freeze({
      workOrderId: found.workOrderId,
      serviceRequestId: found.serviceRequestId,
    });
  };
}
