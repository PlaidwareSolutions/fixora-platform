import type { PermissionDefinition } from '@fixora/platform-auth';
import { isAppError } from '@fixora/platform-errors';

import type { WorkOrderLabelFacts } from '../routes/diagnosis.js';

/**
 * FIX-DIAG-013 (ADR-0011 S4, S6, P1): the facts a technician's label read is decided on, each read
 * from its owner when it is asked and never kept. The caller holds no transaction. The relation is
 * Service Execution's own participant rule (an active technician row and a live assignment), not a
 * copy of it. A failed read rejects, and the read is refused. The owners' queries come in by shape.
 */
export interface WorkOrderLabelDeps {
  readonly permission: PermissionDefinition;
  readonly workOrderFacts: (
    workOrderId: string,
  ) => Promise<{ readonly serviceRequestId: string; readonly technicianId: string } | undefined>;
  readonly contractorOfTechnician: (technicianId: string) => Promise<string | undefined>;
  /** Service Execution's read of one work order as its technician; it refuses anyone else. */
  readonly getWorkOrder: (
    viewer: { readonly kind: 'TECHNICIAN'; readonly userId: string },
    workOrderId: string,
  ) => Promise<unknown>;
  readonly requestFacts: (
    serviceRequestId: string,
  ) => Promise<{ readonly requesterUserId: string; readonly propertyId: string } | undefined>;
}

/** Service Execution's one answer to a person who is not the work order's technician. */
const NOT_THE_TECHNICIAN = 'SERVICE_ACTOR_NOT_PERMITTED';

export function composeWorkOrderLabels(deps: WorkOrderLabelDeps): WorkOrderLabelFacts {
  const requestOf = async (workOrderId: string) => {
    const order = await deps.workOrderFacts(workOrderId);
    return order === undefined ? undefined : deps.requestFacts(order.serviceRequestId);
  };
  return Object.freeze({
    permission: deps.permission,
    async organizationOf(workOrderId: string) {
      const order = await deps.workOrderFacts(workOrderId);
      return order === undefined ? undefined : deps.contractorOfTechnician(order.technicianId);
    },
    async isAssignedTechnician(userId: string, workOrderId: string) {
      try {
        await deps.getWorkOrder({ kind: 'TECHNICIAN', userId }, workOrderId);
        return true;
      } catch (error) {
        if (isAppError(error) && error.code === NOT_THE_TECHNICIAN) return false;
        throw error;
      }
    },
    homeownerOf: async (workOrderId: string) => (await requestOf(workOrderId))?.requesterUserId,
    propertyOf: async (workOrderId: string) => (await requestOf(workOrderId))?.propertyId,
  });
}
