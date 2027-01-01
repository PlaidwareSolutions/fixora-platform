import { randomUUID } from 'node:crypto';

import type { AppEnvironment } from '@fixora/platform-config';
import { getContext } from '@fixora/platform-observability';
import { readOpenJobFailures, recordJobFailure, resolveJobFailure } from '@fixora/platform-outbox';
import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  COMPLETION_EVIDENCE_POLICY_NAME,
  MINIMUM_JOB_PRICE_POLICY_NAME,
  PROVISIONAL_CLOSE_REASONS,
  type FulfillmentContextLookups,
  type MinimumPriceAlertPort,
  type ServicePolicyPort,
  type ServicePropertyAccessPort,
  type ServiceTechnicianPort,
  type ServiceTradePort,
  composeServiceApplication,
  createServiceFulfillmentPort,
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
 * The Fulfillment port over Fulfillment's `lookups`: since FIX-SVC-004 (D-13) the mapping lives in the
 * domain's application entry, so `fixora-api` and `fixora-worker` compose the one adapter. This module
 * still reaches one domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION); the bootstrap hands
 * Fulfillment's `lookups` over, and a change of their shape fails the bootstrap's type check.
 */
export const createServiceFulfillmentAdapter = createServiceFulfillmentPort;
export type { FulfillmentContextLookups };

/** Every Supply technician row of a user with its status (D-13: only ACTIVE may act). */
export function createServiceTechnicianAdapter(
  supply: Pick<
    MarketplaceSupplyFacade,
    'techniciansOfUser' | 'technicianAffiliation' | 'isTechnicianOfContractor'
  >,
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
    // OD-SVC-003-02 review MAJOR-1: any row of the user at the contractor, whatever its status
    isTechnicianOfContractor: (contractorId: string, userId: string) =>
      supply.isTechnicianOfContractor(contractorId, userId),
    // FIX-SVC-005 review M1: the row's user whatever its status (the independence rule)
    ownerOfTechnician: async (technicianId: string) => {
      const found = await supply.technicianAffiliation(technicianId);
      // OD-SVC-003-02 D-5: and the row's contractor (the staff close's independence check)
      return found === null
        ? null
        : Object.freeze({ userId: found.userId, contractorId: found.contractorId });
    },
  });
}

/**
 * OD-SVC-003-04 option D (founder round 25; plan section 8, D-R2): the properties a user may access,
 * over Customer & Identity's facade `getPropertyAccess` (ADR-0011 R1; the bootstrap passes the facade
 * on the decision pool): the staff close refuses an owner or member of the request's household. And
 * the organizations a user is an active member of, over `getOrganizationMemberships` (note of
 * 2026-12-30): a member of the technician's company is refused as well. Ids only; a rejection propagates and the command reads it as `SERVICE_PORT_UNAVAILABLE`.
 */
export function createServicePropertyAccessAdapter(
  identity: Pick<CustomerIdentityFacade, 'getPropertyAccess' | 'getOrganizationMemberships'>,
): ServicePropertyAccessPort {
  return Object.freeze({
    propertyIdsOfUser: async (userId: string) =>
      (await identity.getPropertyAccess(userId)).propertyIds,
    organizationIdsOfUser: async (userId: string) =>
      (await identity.getOrganizationMemberships(userId)).organizationIds,
  });
}

export { composeServiceApplication };

/** OD-SVC-003-03 option D (founder round 25): the provisional close reasons the bootstrap passes. */
export { PROVISIONAL_CLOSE_REASONS };

/**
 * FIX-HO-014 Part 2 (OD-W7-13, counsel placeholder; founder round 16: interim artifacts are labelled
 * "INTERIM - pending counsel review", active in test environments only, and a release composition
 * refuses interim wording; the `interimAgreementVersion` precedent): the version label of the
 * homeowner's sign-off statement ("the work was completed as described", OD-W7-07 option A). Served
 * in Development, Staging and tests only; production reads null, so no homeowner is offered or can
 * record a sign-off on interim wording there. Counsel's wording supersedes this label. A closed code,
 * because the audit row of the sign-off carries it (FIX-SVC-002 D-19: closed values only).
 */
export const INTERIM_SIGNOFF_STATEMENT_VERSION = 'INTERIM_2026_11';

/** The statement version the environment serves: the interim label everywhere except production. */
export function interimSignoffStatementVersion(appEnv: AppEnvironment): string | null {
  return appEnv === 'production' ? null : INTERIM_SIGNOFF_STATEMENT_VERSION;
}

/**
 * G-SVC-006-1 (OD-W6-05; the interim-wording precedent above): a policy version marked as a
 * placeholder, such as a sample minimum job price, may act everywhere except in production.
 */
export const acceptPlaceholderValues = (appEnv: AppEnvironment): boolean => appEnv !== 'production';

/** What staff read on the list of failed jobs when a placeholder is in the way of a minimum price. */
export const MINIMUM_PRICE_ALERT = Object.freeze({
  jobType: 'service-minimum-price-placeholder',
  code: 'SERVICE_MINIMUM_PRICE_PLACEHOLDER_ACTIVE',
});

/** One record per policy version; the staff read shows only a uuid as a record's id. */
const MINIMUM_PRICE_ALERT_ID = '00000000-0000-4000-8061-';
export const minimumPriceAlertId = (version: number): string =>
  `${MINIMUM_PRICE_ALERT_ID}${String(version).padStart(12, '0')}`;

/** What one read of the open failures may return; a record beyond it only stays open longer. */
const OPEN_FAILURES_READ = 1_000;

/**
 * G-SVC-006-1: the alert over `platform.job_failures`, which staff read in the Operations app (the
 * G-COM-002-31 precedent). It names the first work order priced past the placeholder, never an amount.
 */
export const minimumPriceAlert: MinimumPriceAlertPort = Object.freeze<MinimumPriceAlertPort>({
  openVersions: async (tx) =>
    (await readOpenJobFailures(tx, { limit: OPEN_FAILURES_READ }))
      .filter((failure) => failure.job_type === MINIMUM_PRICE_ALERT.jobType)
      .map((failure) => Number(failure.job_id.slice(MINIMUM_PRICE_ALERT_ID.length))),
  open: (tx, alert) =>
    recordJobFailure(tx, {
      jobType: MINIMUM_PRICE_ALERT.jobType,
      jobId: minimumPriceAlertId(alert.version),
      entityType: 'WorkOrder',
      entityId: alert.workOrderId,
      code: MINIMUM_PRICE_ALERT.code,
      attemptCount: 1,
      failedAt: alert.at,
      correlationId: getContext()?.correlation_id ?? randomUUID(),
    }),
  close: (tx, version) =>
    resolveJobFailure(tx, MINIMUM_PRICE_ALERT.jobType, minimumPriceAlertId(version)),
});

/** The trade of a job by its code, from Supply (C-10): retired ones included, so an old job keeps its trade. */
export function createServiceTradeAdapter(
  supply: Pick<MarketplaceSupplyFacade, 'tradeIdOfCode'>,
): ServiceTradePort {
  return Object.freeze({ tradeId: (tradeCode: string) => supply.tradeIdOfCode(tradeCode) });
}

/**
 * Over Trust & Risk's facade (review M4; ADR-0010 PE-22; ADR-0011 S2, S3): `evaluatePolicy` is the
 * one synchronous command, `previewPolicy` the unrecorded evaluation of a read (FIX-TECH-012 D-3),
 * `readDecidedPolicyValues` reads the values of the version a decision
 * named (allowlisted: `SERVICE_DECIDED_VALUE_POLICIES`). The FIX-FUL-002 adapter's shape.
 */
export function createServicePolicyAdapter(
  facade: Pick<
    TrustRiskFacade,
    'evaluatePolicy' | 'readDecidedPolicyValues' | 'listActivePolicyValues' | 'previewPolicy'
  >,
): ServicePolicyPort {
  return Object.freeze({
    activeValues: (policyName: string) => facade.listActivePolicyValues({ policyName }),
    // FIX-TECH-012 D-3: the read's statement previews the policy; nothing is recorded (PE-22)
    preview: (request: Parameters<NonNullable<ServicePolicyPort['preview']>>[0]) =>
      facade.previewPolicy({
        policyName: request.policyName,
        subject: request.subject,
        scope: request.scope,
        context: request.context,
      }),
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
  MINIMUM_JOB_PRICE_POLICY_NAME,
]);
