import { PAYMENT_STAFF_READ } from '@fixora/domain-commerce/application';
import {
  type CustomerIdentityApplication,
  USER_FIND_BY_EMAIL,
  USER_READ,
} from '@fixora/domain-customer-identity/application';
import { DISPATCH_ASSIGN } from '@fixora/domain-marketplace-fulfillment/application';
import {
  CREDENTIAL_REJECT,
  CREDENTIAL_VERIFY,
} from '@fixora/domain-marketplace-supply/application';
import {
  OPS_CASE_READ,
  type SearchHit,
  type SearchService,
} from '@fixora/domain-operations/application';
import {
  WORK_ORDER_ENDED_ASSIGNMENT_CLOSE,
  WORK_ORDER_REJECTION_PATH_CONFIRM,
  WORK_ORDER_STAFF_READ,
} from '@fixora/domain-service-execution/application';
import { type PermissionDefinition, authorize } from '@fixora/platform-auth';
import { isAppError } from '@fixora/platform-errors';
import type { ServiceIdentity } from '@fixora/platform-observability';

import type { ApiRequest, RouteDefinition } from '../http/router.js';
import { apiRootRoute } from './api-root.js';
import { type HealthRoutesOptions, healthRoutes } from './health.js';
import { type HomeRoutesOptions, homeRoutes } from './home.js';
import { type DiagnosisRoutesOptions, diagnosisRoutes } from './diagnosis.js';
import { type EcosystemRoutesOptions, ecosystemRoutes } from './ecosystem.js';
import { type EngagementRoutesOptions, engagementRoutes } from './engagement.js';
import { identityRoutes } from './identity.js';
import { type FulfillmentRoutesOptions, fulfillmentRoutes } from './fulfillment.js';
import { type ServiceExecutionRoutesOptions, serviceExecutionRoutes } from './service-execution.js';
import { type SupplyRoutesOptions, supplyRoutes } from './supply.js';
import {
  type ContractorJobReportRoutesOptions,
  contractorJobReportRoutes,
} from './contractor-job-report.js';
import { type OrganizationRoutesOptions, organizationRoutes } from './organization.js';
import { type CommerceRoutesOptions, commerceRoutes } from './commerce.js';
import { type PaymentWebhookComposition, paymentWebhookRoutes } from './payments-webhook.js';
import {
  type IntegrationWebhookComposition,
  integrationWebhookRoutes,
} from './integrations-webhook.js';
import { type EmailWebhookComposition, emailWebhookRoutes } from './email-webhook.js';
import { type TrustRiskRoutesOptions, trustRiskRoutes } from './trust-risk.js';
import {
  type ManualActionOwningPermissions,
  type OperationsRoutesOptions,
  operationsRoutes,
} from './operations.js';
import { type BrowserSignInRoutesOptions, browserSignInRoutes } from './browser-sign-in.js';
import { type BusinessSettingRoutesOptions, businessSettingRoutes } from './business-settings.js';
import { type FeatureFlagRoutesOptions, featureFlagRoutes } from './feature-flags.js';
import { type IntelligenceRoutesOptions, intelligenceRoutes } from './intelligence.js';
import { type PlatformRecordRoutesOptions, platformRecordRoutes } from './platform-records.js';
import { type EventRedeliveryRoutesOptions, eventRedeliveryRoutes } from './event-redeliveries.js';
import { type GrowthRoutesOptions, growthRoutes } from './growth.js';

/**
 * The domain modules the API composes routes for, each through its composition-root entry
 * (FIX-ID-002 decision D5): Customer & Identity since FIX-ID-002, Home Intelligence since
 * FIX-HOME-002 with the property-access lookup its composed list reads from the Customer & Identity
 * facade (ADR-0011 R1; FIX-HOME-002 D11), and Trust & Risk since FIX-RISK-005 with the two facts its
 * authoring routes read as command input (D3, D4). A later domain adds its own
 * member here and its own route module, which receives only its own member: this module, the
 * bootstrap and `main.ts` are the only modules that may reach several domains' application entries,
 * and a route module that imports `ApiDomains` reaches them all (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */
export interface ApiDomains {
  readonly customerIdentity: CustomerIdentityApplication;
  /** FIX-ID-007: the organization routes, with the Supply confirmation their access declarations call. */
  readonly organization: OrganizationRoutesOptions;
  /** FIX-HO-015: with the trade and text of the service history, composed by the bootstrap. */
  readonly homeIntelligence: HomeRoutesOptions;
  readonly trustRisk: TrustRiskRoutesOptions;
  readonly diagnosis: DiagnosisRoutesOptions;
  /** FIX-SUP-002: the Marketplace Supply routes; their ports and the region lookup are composed by the bootstrap. */
  readonly supply: SupplyRoutesOptions;
  /** FIX-FUL-002 Part A: the Marketplace Fulfillment routes; the facts they read are composed by the bootstrap. */
  readonly fulfillment: FulfillmentRoutesOptions;
  /** FIX-SVC-002: the Service Execution routes; the Fulfillment and Supply facts they read are composed by the bootstrap. */
  readonly serviceExecution: ServiceExecutionRoutesOptions;
  /**
   * FIX-COM-006 (plan D-9): the payments webhook ingress, composed only once a payment provider and
   * the owning domain's record exist (Part 2 and FIX-COM-004). Absent, there is no payments webhook
   * route, so every delivery under `/webhooks/payments/` is refused before any statement.
   */
  readonly payments?: PaymentWebhookComposition;
  /**
   * FIX-ECO-006 (plan D-13): the partner webhook ingress, one composition per partner, composed only
   * once Ecosystem's record exists (FIX-ECO-002) or, on Staging, the test receiver (FIX-VS-012 Part 2).
   * Absent, there is no partner webhook route, so every delivery under `/webhooks/integrations/` is
   * refused before any statement.
   */
  readonly integrations?: readonly IntegrationWebhookComposition[];
  /**
   * FIX-ENG-006 (plan D-4, D-8): the email delivery webhook, composed only when the email channel
   * is switched on. Absent (every environment on main), no route exists under `/webhooks/messaging/`.
   */
  readonly emailWebhook?: EmailWebhookComposition;
  /** FIX-ENG-002: the Engagement routes (the inbox and the staff template, suppression and status routes). */
  readonly engagement: EngagementRoutesOptions;
  /** FIX-CON-009: the contractor job report; its three owner reads are composed by the bootstrap. */
  readonly contractorJobReport: ContractorJobReportRoutesOptions;
  /**
   * FIX-COM-002 Part 1: the Commerce payment routes. Absent (a test composition without Commerce),
   * no payment route exists.
   */
  readonly commerce?: CommerceRoutesOptions;
  /**
   * FIX-PLAT-009: the staff reads of platform records (audit events and job failures), over the
   * platform packages, not a domain; each read writes its own audit row (OD-W8-08 A).
   */
  readonly platformRecords: PlatformRecordRoutesOptions;
  /**
   * FIX-PLAT-010: the feature flag administration (the staff list, and a rollout proposed by one
   * person and approved or declined by another), over the platform flag store, not a domain.
   */
  readonly featureFlags: FeatureFlagRoutesOptions;
  /** G-PROD-006-4: what the apps report about failed browser sign-ins. */
  readonly browserSignIn: BrowserSignInRoutesOptions;
  /** FIX-MGMT-008 Part 2: the business settings and the public support contact. */
  readonly businessSettings: BusinessSettingRoutesOptions;
  /**
   * G-PLAT-EVT-REDELIVER-1: the operator's audited re-delivery of one published event to one named
   * consumer (the request record and its read), over the platform outbox package, not a domain.
   */
  readonly eventRedeliveries: EventRedeliveryRoutesOptions;
  /** FIX-OPS-002 Part 1: the Operations case and queue routes under `/api/v1/manage/ops`. */
  readonly operations: OperationsRoutesOptions;
  /**
   * FIX-INT-002: the Intelligence staff routes under `/api/v1/manage/analytics` (metrics, dashboard
   * projections, service-region density, model evaluations; DefineMetric and RebuildProjection).
   */
  readonly intelligence: IntelligenceRoutesOptions;
  /** FIX-GROW-002: the Growth campaign, segment and status routes under `/api/v1/manage/growth`. */
  readonly growth: GrowthRoutesOptions;
  /**
   * FIX-ECO-002: the Ecosystem staff routes under `/api/v1/manage/partners` and
   * `/api/v1/manage/integrations` (no partner adapter composed on `main`, plan D-17).
   */
  readonly ecosystem: EcosystemRoutesOptions;
}

/**
 * FIX-OPS-002 Part 2 (plan D-26): each manual-action kind's owning staff-route permission. Held
 * here, in a composition module, so the Operations route module reaches only Operations' entry
 * (ADR-0011 T1). Every declared kind has one (`routes/operations.test.ts`).
 */
export const MANUAL_ACTION_OWNING_PERMISSIONS: ManualActionOwningPermissions = Object.freeze({
  DISPATCH_TAKEOVER: DISPATCH_ASSIGN.permission,
  REJECTION_PATH_CONFIRM: WORK_ORDER_REJECTION_PATH_CONFIRM.permission,
  WORK_ORDER_STAFF_CLOSE: WORK_ORDER_ENDED_ASSIGNMENT_CLOSE.permission,
  // FIX-OPS-006 D-3, D-4: the staff assign and the two credential decisions
  DISPATCH_ASSIGN: DISPATCH_ASSIGN.permission,
  CREDENTIAL_VERIFY: CREDENTIAL_VERIFY.permission,
  CREDENTIAL_REJECT: CREDENTIAL_REJECT.permission,
});

/**
 * FIX-OPSW-003 D-3, D-4 (OD-W8-06 A, OD-W8-19 A): the search port of one request. Each kind is
 * asked of its owning domain through that domain's own staff read, and only when the caller holds
 * that read's key (asked of the authorizer now; a refusal skips the kind). A record the domain does
 * not hold skips it too, so a search never answers what its caller could not open on its own route.
 * Identifiers and status only. Held here because it reaches several domains' entries (ADR-0011 T1).
 */
export function operationalSearch(domains: ApiDomains): (request: ApiRequest) => SearchService {
  const ops = domains.operations.application.queries;
  const identity = domains.customerIdentity.queries;
  const work = domains.serviceExecution.application.queries;
  const payments = domains.commerce?.application.queries;
  return (request) => {
    const actor = request.actor;
    if (actor?.kind !== 'user') {
      throw new Error('the operational search was reached without a registered actor');
    }
    const user = Object.freeze({ type: 'user' as const, userId: actor.id });
    const holds = async (permission: PermissionDefinition): Promise<boolean> => {
      try {
        await authorize(
          { principal: request.principal, permission },
          { authorizer: request.authorizer },
        );
        return true;
      } catch (failure) {
        if (isAppError(failure) && failure.code === 'AUTH_FORBIDDEN') return false;
        throw failure;
      }
    };
    /** One kind's lookup: null when the caller lacks the key or the domain holds no such record. */
    const find = async (
      permission: PermissionDefinition,
      missing: readonly string[],
      read: () => Promise<SearchHit>,
    ): Promise<SearchHit | null> => {
      if (!(await holds(permission))) return null;
      try {
        return await read();
      } catch (failure) {
        if (isAppError(failure) && missing.includes(failure.code)) return null;
        throw failure;
      }
    };
    const hit = (
      kind: SearchHit['kind'],
      id: string,
      status: string,
      serviceRequestId: string | null = null,
    ): SearchHit => Object.freeze({ kind, id, status, serviceRequestId });
    return Object.freeze<SearchService>({
      byIdentifier: async (id) => {
        const found = [
          await find(OPS_CASE_READ.permission, ['OPERATIONS_CASE_NOT_FOUND'], async () => {
            const c = await ops.getOpsCaseSlaStatus(id);
            return hit('OPS_CASE', c.case_id, c.state);
          }),
          await find(USER_READ.permission, ['IDENTITY_USER_NOT_FOUND'], async () => {
            const u = await identity.getUser({ actor: user, userId: id });
            return hit('CUSTOMER', u.user_id, u.status);
          }),
          await find(
            WORK_ORDER_STAFF_READ.permission,
            ['SERVICE_WORK_ORDER_NOT_FOUND'],
            async () => {
              const w = await work.getWorkOrder({ kind: 'STAFF', userId: actor.id }, id);
              return hit('WORK_ORDER', w.id, w.state, w.service_request_id);
            },
          ),
          payments === undefined
            ? null
            : await find(
                PAYMENT_STAFF_READ.permission,
                ['COMMERCE_PAYMENT_NOT_FOUND', 'COMMERCE_ACTOR_NOT_PERMITTED'],
                async () => {
                  const p = await payments.getPaymentAsStaff(id);
                  return hit('PAYMENT', p.id, p.state);
                },
              ),
        ];
        return found.filter((h): h is SearchHit => h !== null);
      },
      byEmail: async (email) => {
        if (!(await holds(USER_FIND_BY_EMAIL.permission))) return null;
        const answer = await identity.findUsersByEmail({ actor: user, body: { email } });
        return answer.users.map((u) => hit('CUSTOMER', u.user_id, u.status));
      },
    });
  };
}

/**
 * Every route the API composes, in one place: the bootstrap mounts them and the contract test
 * compares them with `contracts/api/openapi.yaml` (FIX-API-002), so the running API and the
 * published contract cannot drift apart. A domain module adds its routes here when its requirement
 * arrives, together with the operations in the contract.
 */
export function apiRoutes(
  identity: ServiceIdentity,
  health: HealthRoutesOptions,
  domains: ApiDomains,
): RouteDefinition[] {
  return [
    apiRootRoute(identity),
    ...healthRoutes(health),
    ...identityRoutes(domains.customerIdentity),
    ...organizationRoutes(domains.organization),
    ...homeRoutes(domains.homeIntelligence),
    ...trustRiskRoutes(domains.trustRisk),
    ...diagnosisRoutes(domains.diagnosis),
    ...supplyRoutes(domains.supply),
    ...fulfillmentRoutes(domains.fulfillment),
    ...serviceExecutionRoutes(domains.serviceExecution),
    ...paymentWebhookRoutes(domains.payments),
    ...integrationWebhookRoutes(domains.integrations, identity.environment),
    ...emailWebhookRoutes(domains.emailWebhook),
    ...engagementRoutes(domains.engagement),
    ...contractorJobReportRoutes(domains.contractorJobReport),
    ...commerceRoutes(domains.commerce),
    ...platformRecordRoutes(domains.platformRecords),
    ...featureFlagRoutes(domains.featureFlags),
    ...browserSignInRoutes(domains.browserSignIn),
    ...businessSettingRoutes(domains.businessSettings),
    ...eventRedeliveryRoutes(domains.eventRedeliveries),
    ...operationsRoutes(
      domains.operations,
      MANUAL_ACTION_OWNING_PERMISSIONS,
      operationalSearch(domains),
    ),
    ...intelligenceRoutes(domains.intelligence),
    ...growthRoutes(domains.growth),
    ...ecosystemRoutes(domains.ecosystem),
  ];
}
