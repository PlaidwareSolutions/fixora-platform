import {
  type ApprovedScopePort,
  type PaymentPartiesPort,
  assignmentStandingOf,
} from '@fixora/domain-commerce/application';
import type { ServiceExecutionFacade } from '@fixora/domain-service-execution';

/**
 * What the regular check of the card holds reads to know whether a job ended (G-COM-004-1 step 3):
 * Service Execution's work order and, from Marketplace Fulfillment, how the work order's own assignment
 * ended. Both on the DECISION pool, as `fixora-api` composes them. The company is never named here: the
 * check pays nobody, and `null` refuses every command that would.
 */
export interface JobEndSources {
  readonly serviceExecution: Pick<ServiceExecutionFacade, 'getApprovedScopeVersion'>;
  /** Fulfillment's lookups. */
  readonly requestFacts: (
    serviceRequestId: string,
  ) => Promise<{ readonly requesterUserId: string } | undefined>;
  readonly assignmentContext: (assignmentId: string) => Promise<
    | {
        readonly serviceRequestId: string;
        readonly endedAt: Date | null;
        readonly endReason: string | null;
      }
    | undefined
  >;
}

export interface JobEndPorts {
  readonly approvedScope: ApprovedScopePort;
  readonly parties: PaymentPartiesPort;
}

export function createJobEndPorts(sources: JobEndSources): JobEndPorts {
  return Object.freeze({
    approvedScope: Object.freeze({
      approvedScope: async (workOrderId: string) => {
        const view = await sources.serviceExecution.getApprovedScopeVersion(workOrderId);
        if (view === undefined) return undefined;
        return Object.freeze({
          workOrderId: view.workOrderId,
          serviceRequestId: view.serviceRequestId,
          assignmentId: view.assignmentId,
          workOrderState: view.workOrderState,
          workStart: view.workStart,
          current:
            view.current === null
              ? null
              : Object.freeze({
                  scopeVersionId: view.current.scopeVersionId,
                  total: view.current.price === null ? null : view.current.price.total,
                }),
          changePending: view.changePending,
        });
      },
    }),
    parties: Object.freeze({
      partiesOfRequest: async (
        serviceRequestId: string,
        assignmentId: string,
        workCompleted: boolean,
      ) => {
        const facts = await sources.requestFacts(serviceRequestId);
        if (facts === undefined) return null;
        const read = await sources.assignmentContext(assignmentId);
        const assignment = read?.serviceRequestId === serviceRequestId ? read : undefined;
        return Object.freeze({
          serviceRequestId,
          payerUserId: facts.requesterUserId,
          payeeOrganizationId: null,
          assignmentStanding: assignmentStandingOf(assignment, workCompleted),
          assignmentEndedAt: assignment?.endedAt ?? null,
        });
      },
    }),
  });
}
