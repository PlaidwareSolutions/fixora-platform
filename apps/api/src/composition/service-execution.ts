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
/**
 * The two Fulfillment lookups the adapter reads, declared structurally: this module reaches one
 * domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION); the bootstrap hands Fulfillment's
 * `lookups` over, and a change of their shape fails the bootstrap's type check.
 */
export interface FulfillmentContextLookups {
  readonly assignmentContext: (assignmentId: string) => Promise<
    | {
        readonly assignmentId: string;
        readonly serviceRequestId: string;
        readonly technicianId: string;
        readonly endedAt: Date | null;
        readonly liveAppointment: { readonly appointmentId: string; readonly state: string } | null;
      }
    | undefined
  >;
  readonly requestFacts: (
    serviceRequestId: string,
  ) => Promise<
    | { readonly id: string; readonly propertyId: string; readonly requesterUserId: string }
    | undefined
  >;
}

export function createServiceFulfillmentAdapter(
  lookups: FulfillmentContextLookups,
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
