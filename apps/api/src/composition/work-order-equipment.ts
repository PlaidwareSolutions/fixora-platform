import { type BriefHomeQueries, equipmentIdsOf } from './technician-brief.js';

/**
 * FIX-SVC-008 D-2 (ADR-0011 S4, P1; review MAJOR-1): the equipment ids of a work order's property,
 * for `recordInstalledPart`'s equipment check. The route calls it inside its request transaction,
 * so every read here runs on the DECISION pool and never takes a second request-pool connection:
 * the work order's request from a Service Execution instance on the decision pool, the request's
 * property from Fulfillment's lookups on the decision pool, the equipment from Home Intelligence on
 * the decision pool. An unknown work order, request or property gives no id, so the command refuses
 * the name. The facade queries are closures by shape: this module imports no domain.
 */
export interface WorkOrderEquipmentDeps {
  readonly workOrderFacts: (
    workOrderId: string,
  ) => Promise<{ readonly serviceRequestId: string } | undefined>;
  readonly requestFacts: (
    serviceRequestId: string,
  ) => Promise<{ readonly propertyId: string } | undefined>;
  readonly home: { readonly queries: BriefHomeQueries };
}

export function composeWorkOrderEquipment(
  deps: WorkOrderEquipmentDeps,
): (workOrderId: string) => Promise<readonly string[]> {
  return async (workOrderId) => {
    const order = await deps.workOrderFacts(workOrderId);
    if (order === undefined) return Object.freeze([]);
    const request = await deps.requestFacts(order.serviceRequestId);
    if (request === undefined) return Object.freeze([]);
    return equipmentIdsOf(deps.home, request.propertyId);
  };
}
