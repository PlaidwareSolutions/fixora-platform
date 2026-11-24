import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  COMPLETION_EVIDENCE_POLICY_NAME,
  type ServiceFulfillmentPort,
  type ServicePolicyPort,
  type ServiceTechnicianPort,
  composeServiceApplication,
} from '@fixora/domain-service-execution/application';
import type { TrustRiskFacade } from '@fixora/domain-trust-risk';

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
        readonly assignedAt: Date;
        readonly endedAt: Date | null;
        /** FIX-FUL-008: why it ended (Fulfillment's closed code), `null` while live. */
        readonly endReason: string | null;
        readonly serviceRequestState: string;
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
            assignedAt: found.assignedAt,
            endedAt: found.endedAt,
            endReason: found.endReason,
            serviceRequestState: found.serviceRequestState,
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
        Object.freeze({
          technicianId: row.technicianId,
          contractorId: row.contractorId,
          status: row.status,
        }),
      ),
  });
}

export { composeServiceApplication };

/**
 * Over Trust & Risk's facade (review M4; ADR-0010 PE-22; ADR-0011 S2, S3): `evaluatePolicy` is the
 * one synchronous command, `readDecidedPolicyValues` reads the values of the version a decision
 * named (allowlisted: `SERVICE_DECIDED_VALUE_POLICIES`). The FIX-FUL-002 adapter's shape.
 */
export function createServicePolicyAdapter(
  facade: Pick<TrustRiskFacade, 'evaluatePolicy' | 'readDecidedPolicyValues'>,
): ServicePolicyPort {
  return Object.freeze({
    evaluate: (request: Parameters<ServicePolicyPort['evaluate']>[0]) =>
      facade.evaluatePolicy({
        policyName: request.policyName,
        subject: request.subject,
        scope: request.scope,
        context: request.context,
        operationId: request.operationId,
        actor: request.actor,
      }),
    valuesOf: async (decision: Parameters<ServicePolicyPort['valuesOf']>[0]) =>
      (
        await facade.readDecidedPolicyValues({
          policyName: decision.policyName,
          policyVersion: decision.policyVersion,
        })
      ).values,
  });
}

/** The policies whose decided values Service Execution may read through Trust & Risk. */
export const SERVICE_DECIDED_VALUE_POLICIES: readonly string[] = Object.freeze([
  COMPLETION_EVIDENCE_POLICY_NAME,
]);
