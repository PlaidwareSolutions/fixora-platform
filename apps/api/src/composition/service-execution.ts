import type { FulfillmentApplication } from '@fixora/domain-marketplace-fulfillment/application';
import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  type ServiceFulfillmentPort,
  type ServiceTechnicianPort,
  composeServiceApplication,
} from '@fixora/domain-service-execution/application';

/**
 * The Service Execution composition of `fixora-api` (FIX-SVC-002 plan D-12, D-13; ADR-0011 S2, P1).
 * The ports Service Execution declares are implemented here over the provider domains' own entries:
 * Fulfillment's application lookups (an instance composed on the DECISION pool, because a command
 * reads them while its request transaction is open, P1) and the Marketplace Supply facade (also on
 * the decision pool). Ids, instants and states only; nothing here writes another domain. A provider
 * rejection propagates and the command reads it as `SERVICE_PORT_UNAVAILABLE` (S6).
 */
export function createServiceFulfillmentAdapter(
  lookups: Pick<FulfillmentApplication['lookups'], 'assignmentContext' | 'requestFacts'>,
): ServiceFulfillmentPort {
  return Object.freeze({
    assignment: async (assignmentId: string) => {
      const found = await lookups.assignmentContext(assignmentId);
      return found === undefined
        ? null
        : Object.freeze({
            assignmentId: found.assignmentId,
            serviceRequestId: found.serviceRequestId,
            technicianId: found.technicianId,
            endedAt: found.endedAt,
            liveAppointment: found.liveAppointment,
          });
    },
    request: async (serviceRequestId: string) => {
      const found = await lookups.requestFacts(serviceRequestId);
      return found === undefined
        ? null
        : Object.freeze({
            serviceRequestId: found.id,
            propertyId: found.propertyId,
            requesterUserId: found.requesterUserId,
          });
    },
  });
}

/** Every Supply technician row of a user with its status (D-13: only ACTIVE may act). */
export function createServiceTechnicianAdapter(
  supply: Pick<MarketplaceSupplyFacade, 'techniciansOfUser'>,
): ServiceTechnicianPort {
  return Object.freeze({
    techniciansOfUser: async (userId: string) =>
      (await supply.techniciansOfUser(userId)).map((row) =>
        Object.freeze({ technicianId: row.technicianId, status: row.status }),
      ),
  });
}

export { composeServiceApplication };
