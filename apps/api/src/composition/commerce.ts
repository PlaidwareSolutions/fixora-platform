import {
  type ApprovedScopePort,
  COMMERCE_DECIDED_VALUE_POLICIES,
  type CommercePolicyPort,
  type OrganizationMembershipPort,
  PAYMENT_RECONCILE,
  type StaffStandingPort,
  type PayeeCompanyPort,
  type PaymentPartiesPort,
  type PayoutRiskPort,
  type WorkOrderClaimsPort,
  type TechnicianWorkPort,
  type WorkRecordsPort,
  assignmentStandingOf,
  composeCommerceApplication,
  isPayable,
  payoutReleaseContextSchema,
  payoutReleasePolicy,
  platformFeeContextSchema,
  platformFeePolicy,
  refundContextSchema,
  refundPolicy,
} from '@fixora/domain-commerce/application';
import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import type {
  ServiceExecutionCompletedWork,
  ServiceExecutionJobRecords,
  ServiceExecutionFacade,
} from '@fixora/domain-service-execution';
import type {
  DeclaredPolicyEntry,
  EligibilityBlockStateReader,
  OpenClaimStateReader,
  TrustRiskFacade,
} from '@fixora/domain-trust-risk';
import type { Transaction } from '@fixora/platform-database';

import type { StaffGrantChecks } from './feature-flags.js';

/**
 * The Commerce composition of `fixora-api` (FIX-COM-002 Part 1, plan D-7, D-8, D-21; ADR-0011 S2,
 * S3, P1). The ports Commerce declares are implemented here over the provider domains' own public
 * entries, each composed on the DECISION pool because a command reads them while its request
 * transaction is open (P1): Service Execution's `getApprovedScopeVersion` (FIX-SVC-006), the payer
 * and payee from Fulfillment's lookups and the Supply facade, the confirmer's organizations from
 * Customer & Identity, and Trust & Risk's policy evaluation. Ids, instants, states and `Money` only;
 * nothing here writes another domain. **No payment provider is composed** (OD-W6-17, OD-W6-09).
 */

/**
 * FIX-COM-005 box 4: whether a colleague may still settle alerts about money. Customer & Identity answers in the
 * command's own transaction and holds the grant until it ends, as for flags and role changes (FIX-PLAT-010 D-16).
 */
export function createStaffStandingAdapter(staffGrants: StaffGrantChecks): StaffStandingPort {
  return Object.freeze({
    maySettleAlerts: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, PAYMENT_RECONCILE.permission),
  });
}

/** Service Execution's approved scope, the price `Money` passed through as returned (never re-parsed). */
export function createApprovedScopeAdapter(
  facade: Pick<ServiceExecutionFacade, 'getApprovedScopeVersion'>,
): ApprovedScopePort {
  return Object.freeze({
    approvedScope: async (workOrderId: string) => {
      const view = await facade.getApprovedScopeVersion(workOrderId);
      if (view === undefined) return undefined;
      return Object.freeze({
        workOrderId: view.workOrderId,
        serviceRequestId: view.serviceRequestId,
        assignmentId: view.assignmentId,
        // FIX-COM-004 review MAJOR-1: carried as returned, so Commerce refuses a cancelled work order
        workOrderState: view.workOrderState,
        // G-FUL-002-1 step 2: carried as returned, `NOT_KNOWN` included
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
  });
}

/** What the payer and payee are read from: Fulfillment's lookups and the Supply facade. */
export interface PartiesSources {
  readonly requestFacts: (
    serviceRequestId: string,
  ) => Promise<{ readonly requesterUserId: string } | undefined>;
  readonly assignmentContext: (assignmentId: string) => Promise<
    | {
        readonly serviceRequestId: string;
        readonly technicianId: string;
        readonly endedAt: Date | null;
        readonly endReason: string | null;
      }
    | undefined
  >;
  readonly supply: Pick<MarketplaceSupplyFacade, 'technicianAffiliation'>;
}

/**
 * The request's creator pays (OD-W6-18 A). The contractor company of the work order's own assignment
 * is paid (FD-11), while it is live or once its work was completed (G-COM-002-21, G-COM-002-22):
 * OD-COM-004-01 lets a payment be created after completion, and completion ends the assignment. Any
 * other end (takeover, cancellation, an unrecorded reason) names nobody, and no other assignment of the request
 * is looked at, so a reassigned job never pays the company that did not do this work order.
 */
export function createPaymentPartiesAdapter(sources: PartiesSources): PaymentPartiesPort {
  return Object.freeze({
    partiesOfRequest: async (
      serviceRequestId: string,
      assignmentId: string,
      workCompleted: boolean,
    ) => {
      const facts = await sources.requestFacts(serviceRequestId);
      if (facts === undefined) return null;
      const read = await sources.assignmentContext(assignmentId);
      const assignment = read?.serviceRequestId === serviceRequestId ? read : undefined;
      const assignmentStanding = assignmentStandingOf(assignment, workCompleted);
      const affiliation =
        assignment !== undefined && isPayable(assignmentStanding)
          ? await sources.supply.technicianAffiliation(assignment.technicianId)
          : null;
      return Object.freeze({
        serviceRequestId,
        payerUserId: facts.requesterUserId,
        payeeOrganizationId: affiliation?.contractorId ?? null,
        assignmentStanding,
        assignmentEndedAt: assignment?.endedAt ?? null,
      });
    },
  });
}

export function createOrganizationMembershipAdapter(
  identity: Pick<CustomerIdentityFacade, 'getOrganizationMemberships'>,
): OrganizationMembershipPort {
  return Object.freeze({
    organizationsOf: async (userId: string) =>
      (await identity.getOrganizationMemberships(userId)).organizationIds,
  });
}

/** Over Trust & Risk's facade, the FIX-SVC-002 review M4 adapter shape. */
export function createCommercePolicyAdapter(
  facade: Pick<TrustRiskFacade, 'evaluatePolicy' | 'readDecidedPolicyValues'>,
): CommercePolicyPort {
  return Object.freeze({
    evaluate: (request: Parameters<CommercePolicyPort['evaluate']>[0]) =>
      facade.evaluatePolicy({
        policyName: request.policyName,
        subject: request.subject,
        scope: request.scope,
        context: request.context,
        operationId: request.operationId,
        actor: request.actor,
      }),
    valuesOf: async (decision: Parameters<CommercePolicyPort['valuesOf']>[0]) =>
      (
        await facade.readDecidedPolicyValues({
          policyName: decision.policyName,
          policyVersion: decision.policyVersion,
        })
      ).values,
  });
}

/**
 * The payout's risk hold (FIX-COM-002 Part 3, P3-D3; OD-W6-07 option A): Trust & Risk's one block
 * read, asked about the payee contractor company (the payee organization IS the contractor, FD-11) on
 * the decision pool, in a transaction of its own (ADR-0011 T2). Only the literal `CLEAR` lets a payout
 * through; `BLOCKED` holds it and `UNKNOWN` refuses the evaluation, so a doubt never pays.
 */
export function createPayoutRiskAdapter(reader: EligibilityBlockStateReader): PayoutRiskPort {
  return Object.freeze({
    payeeBlockState: async (payeeOrganizationId: string) =>
      (await reader.stateOf({ subjects: [{ type: 'contractor', id: payeeOrganizationId }] })).state,
  });
}

/**
 * G-COM-004-3: Trust & Risk's own open-claim read of the work order, passed on as it answers. Only the
 * literal `NONE` lets a payout through.
 */
export function createWorkOrderClaimsAdapter(reader: OpenClaimStateReader): WorkOrderClaimsPort {
  return Object.freeze({
    openClaimState: (workOrderId: string) => reader.stateOf(workOrderId),
  });
}

/**
 * FIX-COM-002 Part 11 (P11-D2): the company a staff member starts provider onboarding for is a
 * contractor company (FD-11), read from Supply's facade on the decision pool. A rejection
 * propagates (Commerce reads it as unavailable, S6).
 */
export function createPayeeCompanyAdapter(
  supply: Pick<MarketplaceSupplyFacade, 'contractorExists'>,
): PayeeCompanyPort {
  return Object.freeze({
    contractorExists: (payeeOrganizationId: string) => supply.contractorExists(payeeOrganizationId),
  });
}

/**
 * FIX-TECH-013 (plan D-5, D-6): the caller's own completed work in one company, for
 * `GetTechnicianEarnings`. Supply names the caller's technician rows; only the `ACTIVE` rows of the
 * named company count (the requirement's actor), and none is `null` (Commerce refuses as the
 * non-participant). Service Execution lists the work orders those rows completed. Both on the
 * decision pool, each in its own transaction; a rejection propagates (Commerce reads it as
 * unavailable, S6).
 */
export function createTechnicianWorkAdapter(sources: {
  readonly supply: Pick<MarketplaceSupplyFacade, 'techniciansOfUser'>;
  readonly completedWork: ServiceExecutionCompletedWork;
}): TechnicianWorkPort {
  return Object.freeze({
    completedWorkOf: async (userId: string, contractorId: string, limit: number) => {
      const rows = await sources.supply.techniciansOfUser(userId);
      const active = rows
        .filter((row) => row.status === 'ACTIVE' && row.contractorId === contractorId)
        .map((row) => row.technicianId);
      if (active.length === 0) return null;
      return sources.completedWork.completedWorkOfTechnicians(active, limit);
    },
  });
}

/**
 * FIX-COM-005 box 4: the records of one job a staff charge of a kept hold may name: Service Execution's
 * photos and parts and Fulfillment's visits at which the technician arrived. Both on the decision pool, each
 * in its own transaction; a rejection propagates (Commerce reads it as unavailable, S6).
 */
export function createWorkRecordsAdapter(sources: {
  readonly jobRecords: ServiceExecutionJobRecords;
  readonly arrivedVisits: (
    assignmentId: string,
  ) => Promise<readonly { readonly appointmentId: string; readonly arrivedAt: Date }[]>;
}): WorkRecordsPort {
  return Object.freeze({
    recordsOf: async ({ workOrderId, assignmentId }) => {
      const records = await sources.jobRecords.recordsOfWorkOrder(workOrderId);
      const visits = await sources.arrivedVisits(assignmentId);
      return Object.freeze([
        ...records,
        ...visits.map((visit) =>
          Object.freeze({
            kind: 'VISIT' as const,
            id: visit.appointmentId,
            recordedAt: visit.arrivedAt,
            label: null,
          }),
        ),
      ]);
    },
  } satisfies WorkRecordsPort);
}

/** The Commerce policies this deployable hands to Trust & Risk (declaring opens nothing). */
export const COMMERCE_POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: platformFeePolicy, contextSchema: platformFeeContextSchema },
  { definition: refundPolicy, contextSchema: refundContextSchema },
  { definition: payoutReleasePolicy, contextSchema: payoutReleaseContextSchema },
]);

export { COMMERCE_DECIDED_VALUE_POLICIES, composeCommerceApplication };
