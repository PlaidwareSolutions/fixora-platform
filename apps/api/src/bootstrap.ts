import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { type AppError, isAppError } from '@fixora/platform-errors';
import type { FlagDefinition } from '@fixora/platform-feature-flags';
import { createHomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import {
  type DeclaredPolicyEntry,
  createDeclaredPolicies,
  createComplianceRequirementsReader,
  createEligibilityBlockStateReader,
  createOpenClaimStateReader,
  createTrustRiskFacade,
  relaxesProductionRules,
} from '@fixora/domain-trust-risk';
import { stytchSection } from '@fixora/platform-auth-stytch';
import {
  type ListableObjectStore,
  createPrivacyExportStorage,
  createR2ObjectStore,
  optionalStorageSection,
  optionalStorageSettingsFrom,
  privacyExportSection,
  privacyExportSettingsFrom,
  privacyExportWithoutStorage,
  withObjectBytes,
} from '@fixora/platform-storage';
import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import {
  DECISION_POOL_SETTINGS,
  LOCK_WAIT_MS,
  type Database,
  REQUEST_POOL_SETTINGS,
  type Transaction,
  createDatabase,
  databaseSection,
  isWaitLimitFailure,
} from '@fixora/platform-database';
import {
  type LogSink,
  createLogger,
  createStdoutSink,
  describeError,
  serviceIdentityFrom,
  singleFlight,
  createLogExporter,
  type Telemetry,
  createTelemetry,
} from '@fixora/platform-observability';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  createStandInPartner,
  integrationScriptedPartnerSection,
  scriptedPartnerSwitchFrom,
} from '@fixora/platform-integrations';
import { CONSUMER_MARKER_WINDOW } from '@fixora/platform-idempotency';
import { createOutbox } from '@fixora/platform-outbox';

import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  CREDENTIAL_REJECTION_REASONS,
  type SupplyApplication,
} from '@fixora/domain-marketplace-supply/application';
import {
  type FulfillmentApplication,
  STAFF_DISPATCH_ESCALATION_REASONS,
  STAFF_TAKEOVER_REASONS,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  ESCALATION_REASONS,
  MANUAL_ACTION_PORT_TIMEOUT_MS,
  type ManualActionCall,
  type ManualActionPort,
  type ManualActionPorts,
  composeOperationsApplication,
} from '@fixora/domain-operations/application';
import { composeGrowthApplication } from '@fixora/domain-growth/application';
import {
  type ServiceApplication,
  TECHNICIAN_WORK_ORDER_RECORD,
} from '@fixora/domain-service-execution/application';
import {
  createServiceExecutionFacade,
  createServiceExecutionCompletedWork,
  createServiceExecutionJobRecords,
  createServiceExecutionVisitWork,
  createServiceExecutionWorkOrderCounts,
} from '@fixora/domain-service-execution';

import { composeCustomerIdentity } from './composition/customer-identity.js';
import {
  FULFILLMENT_DECIDED_VALUE_POLICIES,
  composeFulfillmentApplication,
  activeTechnicianIdsOf,
  composeFulfillmentPorts,
  createRegionTimeZoneAdapter,
  createServiceRegionCheck,
} from './composition/fulfillment.js';
import { composeCustomerDisclosure } from './composition/customer-disclosure.js';
import { createAreaTechniciansAdapter } from './composition/area-technicians.js';
import { createJobPartiesAdapter } from './composition/end-visit.js';
import { composeWorkOrderLabels } from './composition/label-reading.js';
import { composeOrganizationConfirmation } from './composition/organization.js';
import { composeContractorJobReport } from './composition/contractor-job-report.js';
import { composeBusinessSettingRoutes } from './composition/business-settings.js';
import {
  composeFeatureFlagRoutes,
  composeFlagCatalog,
  composeFlagSource,
} from './composition/feature-flags.js';
import { createEventRedeliveries } from './composition/event-redeliveries.js';
import { composeIntelligenceRoutes } from './composition/intelligence.js';
import { createPlatformRecordReads } from './composition/platform-records.js';
import { createLocalStatusNotifier } from '@fixora/platform-realtime';
import { composeGrowthPorts } from './composition/growth.js';
import {
  COMMERCE_DECIDED_VALUE_POLICIES,
  COMMERCE_POLICY_DEFINITIONS,
  composeCommerceApplication,
  createApprovedScopeAdapter,
  createCommercePolicyAdapter,
  createOrganizationMembershipAdapter,
  createPaymentPartiesAdapter,
  createStaffStandingAdapter,
  createPayeeCompanyAdapter,
  createPayoutRiskAdapter,
  createWorkOrderClaimsAdapter,
  createWorkRecordsAdapter,
  createTechnicianWorkAdapter,
} from './composition/commerce.js';
import {
  PROVISIONAL_CLOSE_REASONS,
  SERVICE_DECIDED_VALUE_POLICIES,
  composeServiceApplication,
  createServiceFulfillmentAdapter,
  createServicePolicyAdapter,
  createServicePropertyAccessAdapter,
  createServiceTechnicianAdapter,
  createServiceTradeAdapter,
  acceptPlaceholderValues,
  minimumPriceAlert,
  interimSignoffStatementVersion,
} from './composition/service-execution.js';
import {
  composeEngagementApplication,
  deliveryDrillFrom,
  createEngagementContactFactsAdapter,
} from './composition/engagement.js';
import { composeEcosystem } from './composition/ecosystem.js';
import { composeEmailWebhook, emailProviderSection } from './composition/email-webhook.js';
import {
  composeUnsubscribeLinks,
  engagementUnsubscribeSection,
} from './composition/engagement-unsubscribe.js';
import { composePayments, paymentsSection } from './composition/payments.js';
import { createBrowserSignInReports } from './composition/browser-sign-in-reports.js';
import { watchRefusedReports } from './composition/refused-reports.js';
import { watchProviderReads } from './composition/provider-read-alert.js';
import {
  composeDiagnosis,
  createMediaConsentAdapter,
  createDiagnosisBookingReader,
  createDiagnosisPropertyAccessAdapter,
  createTradeCatalogAdapter,
  createRetentionHoldAdapter,
  createSafetyPolicyAdapter,
} from './composition/diagnosis.js';
import { composeHomeIntelligence } from './composition/home-intelligence.js';
import { composeTechnicianBrief } from './composition/technician-brief.js';
import { composeServiceHistoryText } from './composition/service-history.js';
import { composeWorkOrderEquipment } from './composition/work-order-equipment.js';
import {
  composeSupply,
  createEligibilityBlockAdapter,
  createDeciderScopeAdapter,
  interimAgreementVersion,
  createRequirementsAdapter,
  createServiceAreaAdapter,
  createStepGateAdapter,
} from './composition/supply.js';
import { createIncidentWorkOrderReader } from './composition/incident-work-order.js';
import { createBlockSubjectReader } from './composition/block-subject.js';
import { composeOverrideScope } from './composition/override-scope.js';
import { composeTrustRisk } from './composition/trust-risk.js';
import { createWaitlistConsentAdapter } from './composition/waitlist-consent.js';
import { apiSection, apiSettingsFrom, refuseSettings } from './config.js';
import { selectAuthenticationProvider } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ListeningAddress, createApiServer } from './http/server.js';
import { labelReadingFrom, labelReadingSection } from './label-reading/index.js';
import { LABEL_READ_BUCKET } from './routes/diagnosis.js';
import { FLAG_DEFINITIONS } from './flag-definitions.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { POLICY_DEFINITIONS } from './policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { SUPPLY_POLICY_DEFINITIONS } from './supply-policy-definitions.js';
import { createBookingAreaReader } from './composition/booking-area.js';
import { readBookingCase } from './composition/diagnosis-booking.js';
import { apiRoutes } from './routes/index.js';
import { testReceiverComposition } from './routes/integrations-webhook.js';

export interface ApiBootstrapOptions {
  /** The environment the process reads its configuration from; `process.env` in production. */
  readonly source: ConfigSource;
  /** Aborting it stops the server; `startApi` then closes everything and resolves. */
  readonly signal: AbortSignal;
  /** The log destination; standard output by default. */
  readonly sink?: LogSink;
  /** Called once with the process's telemetry; `main.ts` gives its error reporter to the last-resort handler. */
  readonly onTelemetry?: (telemetry: Telemetry) => void;
  /** Called once the server is bound, with the address (a smoke test's hook on `PORT=0`). */
  readonly onListening?: (address: ListeningAddress) => void;
  /** Creates the database handle; `createDatabase` by default (a test injects a fake, FIX-DEP-007 D4). */
  readonly createDatabase?: typeof createDatabase;
  /**
   * Creates the object store from the storage settings when all five `storage` keys are set
   * (FIX-VS-002 Part 2); `createR2ObjectStore` by default. A test injects a loopback store and never
   * reaches R2.
   */
  readonly createObjectStore?: typeof createR2ObjectStore;
  /**
   * The HTTP boundary of label reading's provider (FIX-DIAG-013); the platform's `fetch` by default.
   * `main.ts` never passes it: no test reaches the network.
   */
  readonly labelReaderFetch?: typeof fetch;
  /**
   * The declared code policies (FIX-RISK-002 D7); `POLICY_DEFINITIONS` by default. `main.ts` never
   * passes it: a test passes an invalid entry, which is refused before anything opens.
   */
  readonly policyDefinitions?: readonly DeclaredPolicyEntry[];
  /**
   * The declared feature flags (FIX-PLAT-010 D-5); `FLAG_DEFINITIONS` by default. `main.ts` never
   * passes it: a test passes a flag of its own, or an invalid entry, which is refused before
   * anything opens.
   */
  readonly flagDefinitions?: readonly FlagDefinition[];
  /**
   * The repository root whose `contracts/events` the outbox validates against (FIX-HOME-004 D6);
   * found from this module's own path by default, as the worker does. `main.ts` never passes it: a
   * test points it at a root without contracts, which is refused before anything opens.
   */
  readonly repositoryRoot?: string;
}

/** The checkout this module runs from: Railway runs the API from the repository checkout. */
function defaultRepositoryRoot(): string {
  const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
  if (root === undefined) {
    throw new Error('fixora-api: the repository root (pnpm-workspace.yaml) was not found');
  }
  return root;
}

/** Resolves when the signal aborts; at once when it already has. */
function aborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * The `fixora-api` process (FIX-API-001, decisions D1, D5 and D6): load and validate the
 * configuration (runtime, database, api), create the logger, the database handle (asserting the
 * fourteen-schema baseline and, since FIX-DEP-007 D4, that the ledger holds every migration this
 * build carries, never creating structure), the Customer & Identity composition (FIX-ID-002: its
 * application and the actor resolver over its facade) and the Home Intelligence composition
 * (FIX-HOME-002), the router with the API root, the health routes, the identity routes and the
 * home routes, and the server with the unselected authentication provider, the deny-all
 * authoriser and the cross-origin policy of `API_CORS_ALLOWED_ORIGINS` (FIX-SEC-002; a rate limiter
 * only with label reading, the one feature that binds a bucket, FIX-DIAG-013); listen until the signal aborts; then stop accepting, give in-flight requests the
 * request deadline, close the remaining connections and the database. A configuration error throws
 * before anything is opened; a stop signal during start-up ends the process without listening; a
 * start-up failure is logged as one, with our own code and never a value. Nothing here reads a
 * secret except the database adapter that needs it. Since FIX-RISK-002 (D7) the declared code
 * policies pass through `createDeclaredPolicies` right after the configuration, so an invalid
 * entry also throws before anything is opened.
 */
export async function startApi(options: ApiBootstrapOptions): Promise<void> {
  const { config } = loadServerConfig({
    source: options.source,
    sections: [
      databaseSection,
      apiSection,
      stytchSection,
      optionalStorageSection,
      privacyExportSection,
      emailProviderSection,
      engagementUnsubscribeSection,
      paymentsSection,
      labelReadingSection,
      integrationScriptedPartnerSection,
    ],
  });
  const settings = apiSettingsFrom(config.api, config.runtime.APP_ENV);
  // FIX-ENG-007 D-10: refused here, before anything opens, when the sealed keys are malformed
  const unsubscribeLinks = composeUnsubscribeLinks(config.engagement_unsubscribe);
  // FIX-COM-006 Part 2 (P2-D9, P2-D10; ADR-0021): the payment provider, refused here before anything
  // opens when `PAYMENT_PROVIDER=stripe` and a key is missing, malformed or live; with `unselected`
  // (the default) nothing is composed and Commerce keeps COMMERCE_PROVIDER_NOT_CONFIGURED
  const payments = composePayments(config.payments, config.runtime.APP_ENV);
  // FIX-DIAG-013 step 3 (ADR-0016, amendment of 2026-12-25): off unless a provider is named, and then
  // refused here, before anything opens, unless its key, limits and Redis are all set
  const labelReading = labelReadingFrom({
    source: options.source,
    config: config.labelReading,
    environment: config.runtime.APP_ENV,
    ...(options.labelReaderFetch === undefined ? {} : { fetch: options.labelReaderFetch }),
  });
  // FIX-VS-012 Part 2b (OD-W10-03 A): the scripted partner and its test receiver; off unless set, and
  // refused here, before anything opens, in production or without its secret
  const scriptedPartner = scriptedPartnerSwitchFrom(
    config.integrationScriptedPartner,
    config.runtime.APP_ENV,
  );
  // FIX-VS-010 plan section 12: the delivery failure drill; off unless its one test customer is named,
  // and refused here, before anything opens, in any environment but Development and Staging
  const deliveryDrill = ((): ReturnType<typeof deliveryDrillFrom> => {
    try {
      return deliveryDrillFrom(
        config.api.ENGAGEMENT_DELIVERY_DRILL_RECIPIENT,
        config.runtime.APP_ENV,
      );
    } catch {
      return refuseSettings(
        ['ENGAGEMENT_DELIVERY_DRILL_RECIPIENT'],
        'must be empty, or in Development or Staging one user id (a uuid)',
      );
    }
  })();
  // FIX-VS-002 Part 2: the private object store of this environment, only when all five storage keys
  // are set (a partial set is refused here, by key); absent, Diagnosis keeps its
  // DIAGNOSIS_STORAGE_UNAVAILABLE refusal
  const storageSettings = optionalStorageSettingsFrom(config.storage);
  const objectStore: ListableObjectStore | undefined =
    storageSettings === undefined
      ? undefined
      : (options.createObjectStore ?? createR2ObjectStore)({ settings: storageSettings });
  // FIX-ID-006 Part C activation: the privacy export (request, status, download link) is composed
  // only when the four PRIVACY_EXPORT_* keys and the object store are set; the keys without the
  // store are refused here. Absent, RequestDataExport keeps its 503 refusal.
  const exportSettings = privacyExportSettingsFrom(config.privacy_export);
  if (exportSettings !== undefined && objectStore === undefined) {
    throw privacyExportWithoutStorage();
  }
  const privacyExport =
    exportSettings === undefined || objectStore === undefined
      ? undefined
      : { storage: createPrivacyExportStorage(withObjectBytes(objectStore)), ...exportSettings };
  // FIX-RISK-002 D7 (ADR-0010 PE-17): the declared code policies, checked before anything opens; the
  // frozen set is what the first composer of the Trust & Risk facade or commands passes on (H-8)
  const declaredPolicies = createDeclaredPolicies(
    // FIX-FUL-002: the Fulfillment definitions join here, not in `policy-definitions.ts`: a module
    // imports at most one domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION)
    options.policyDefinitions ?? [
      ...POLICY_DEFINITIONS,
      ...FULFILLMENT_POLICY_DEFINITIONS,
      ...SUPPLY_POLICY_DEFINITIONS,
      // FIX-SVC-002 review M4: the completion evidence conditions of OD-W5-08
      ...SERVICE_POLICY_DEFINITIONS,
      // FIX-COM-002 D-11, D-12: the fee and refund policies (no version: capture and refund refuse)
      ...COMMERCE_POLICY_DEFINITIONS,
    ],
  );
  // FIX-PLAT-010 D-5: the declared flags, checked before anything opens; only these hold a state
  const flagCatalog = composeFlagCatalog(options.flagDefinitions ?? FLAG_DEFINITIONS);
  // FIX-HOME-004 D6: the one outbox of the process, over the event contracts loaded and validated
  // once from the checkout, before anything opens (fail closed, as the worker does)
  const outbox = createOutbox({
    contracts: loadEventContracts({
      repositoryRoot: options.repositoryRoot ?? defaultRepositoryRoot(),
    }),
  });
  const identity = serviceIdentityFrom(config.runtime);
  const logger = createLogger({
    identity,
    sink: options.sink ?? createStdoutSink(),
    level: settings.logLevel,
  });
  const openDatabase = options.createDatabase ?? createDatabase;
  // ADR-0011 P1 to P3 (FIX-HOME-006 D7): the request pool here; the decision pool once the gate passed
  const database = openDatabase({
    lockWaitMs: LOCK_WAIT_MS.API,
    config: config.database,
    logger,
    pool: REQUEST_POOL_SETTINGS,
  });
  const labelReads = labelReading?.openRateLimiter(LABEL_READ_BUCKET, logger);
  let decisionDatabase: Database | undefined;
  let started = false;
  try {
    // FIX-DEP-007 D4: the migration gate with no wait, a fail-closed check that the pre-deploy
    // release step (`db:migrate`) ran: the API never serves a build ahead of the ledger;
    // FIX-DEP-008 D-3: in Production never a build behind it either
    const verification = database.assertSchemas().then(() =>
      database.awaitMigrations({
        waitMs: 0,
        refuseAhead: config.runtime.APP_ENV === 'production',
      }),
    );
    verification.catch(() => undefined); // its failure is reported through the race below, or not at all once aborted
    const verified = await Promise.race([
      verification.then(() => true),
      aborted(options.signal).then(() => false),
    ]);
    if (!verified) {
      logger.info('fixora-api stopped before listening: the stop signal arrived during start-up');
      return;
    }
    let draining = false;
    // FIX-OBS-002: the Day-1 sink is the log at debug until the owner selects a vendor
    const telemetry = createTelemetry({ identity, exporter: createLogExporter(logger) });
    options.onTelemetry?.(telemetry);
    // FIX-ID-002 D4, D5: the Customer & Identity application and the actor step over its facade;
    // no test-only system-actor override (D10)
    // FIX-ID-004 D7: the identity commands append through the same one outbox (FIX-HOME-004 H-2)
    const customerIdentity = composeCustomerIdentity({
      database,
      logger,
      telemetry,
      outbox,
      // FIX-ID-007 (OD-W3-08): no default; unset, creating an invitation fails closed
      ...(settings.organizationInvitationLifetimeMs === undefined
        ? {}
        : { organizationInvitationLifetimeMs: settings.organizationInvitationLifetimeMs }),
      ...(privacyExport === undefined ? {} : { privacyExport }),
    });
    // FIX-HOME-006 D7, D8 (ADR-0011 P1, S2): the decision pool, on which the cross-domain reads a
    // request makes while it holds a request connection run; its acquire wait is bounded
    decisionDatabase = openDatabase({
      lockWaitMs: LOCK_WAIT_MS.DECISION,
      config: config.database,
      logger,
      pool: DECISION_POOL_SETTINGS,
    });
    const identityFacade = createCustomerIdentityFacade({ database: decisionDatabase });
    // FIX-PLAT-010 D-4: the PostgreSQL flag source on the decision pool, cached reads, off when the
    // store cannot be read. No route resolves a flag yet (none is declared); a handler that gates a
    // code path receives this source
    const flagSource = composeFlagSource({ decisionDatabase, catalog: flagCatalog });
    const waitlistConsent = createWaitlistConsentAdapter(identityFacade);
    // FIX-HOME-002 D1, D11: the Home Intelligence application; its composed property list reads
    // the caller's property ids from the Customer & Identity facade (ADR-0011 R1); FIX-HOME-006 D8:
    // its waitlist reads the consent through the port over the decision pool; FIX-HOME-004 D6: its
    // property commands append their events through the outbox
    const homeIntelligence = composeHomeIntelligence({
      database,
      logger,
      telemetry,
      waitlistConsent,
      outbox,
    });
    // FIX-FUL-006 (FIX-DIAG-010 H-5; ADR-0011 P1): the same application over the decision pool, for
    // the booking's property read only (its queries; no command is called through it)
    const homeOnDecisionPool = composeHomeIntelligence({
      database: decisionDatabase,
      logger,
      telemetry,
      waitlistConsent,
      outbox,
    });
    // FIX-RISK-005 D1, D8: the Trust & Risk application over the request transaction, with the
    // declared policies and the process outbox (FIX-RISK-004 H-2); D3: its create route reads the
    // scope's geography path from Home Intelligence's facade on the decision pool (ADR-0011 P1,
    // S4); D4: its approve route reads the sole-holder fact, refused (always false) until FIX-ID-005
    // provides the Customer & Identity facade query, which then replaces the stub here
    const trustRisk = composeTrustRisk({
      database,
      declared: declaredPolicies,
      logger,
      telemetry,
      outbox,
    });
    // FIX-RISK-012 D-7 (ADR-0011 S4, P1): the override route's independence scope, read on the decision
    // pool from Trust & Risk (the block's subject), Marketplace Supply (the technician's contractor and
    // user) and Customer & Identity (the caller's organizations); a failed read is refused
    const trustRiskReads = composeTrustRisk({
      database: decisionDatabase,
      declared: declaredPolicies,
      logger,
      telemetry,
      outbox,
    });
    const overrideScope = composeOverrideScope({
      decisionDatabase,
      blockSubject: (blockId) => trustRiskReads.queries.getEligibilityBlockSubject(blockId),
      memberships: identityFacade,
      logger,
    });
    const homeGeography = createHomeIntelligenceFacade({ database: decisionDatabase });
    // FIX-DIAG-002 D-1, D-2, D-12: the Diagnosis & AI application; its three ports run over the
    // Customer & Identity and Trust & Risk facades on the decision pool (ADR-0011 S2, P1), and the
    // placeholder governance is refused when APP_ENV is production. The object store is composed
    // only when the storage section is fully set (FIX-VS-002 Part 2, D-17).
    const trustRiskFacade = createTrustRiskFacade({
      database: decisionDatabase,
      declared: declaredPolicies,
      logger,
      telemetry,
      serviceVersion: identity.service_version,
      // FIX-FUL-002: the values of a decided Fulfillment policy version may be read, these three only
      // FIX-SVC-002 review M4: and the completion evidence policy of Service Execution
      decidedValuesPolicies: [
        ...FULFILLMENT_DECIDED_VALUE_POLICIES,
        ...SERVICE_DECIDED_VALUE_POLICIES,
        // FIX-COM-002 D-11: the fee rate of the version a capture took
        ...COMMERCE_DECIDED_VALUE_POLICIES,
      ],
    });
    const diagnosis = composeDiagnosis({
      database,
      logger,
      telemetry,
      consent: createMediaConsentAdapter(identityFacade),
      safety: createSafetyPolicyAdapter(trustRiskFacade),
      retentionHold: createRetentionHoldAdapter(trustRiskFacade),
      // FIX-DIAG-010 (A-52): the reviewer's bookable trade, checked against Supply's trades through
      // Supply's facade on the decision pool (ADR-0011 S2, P1)
      tradeCatalog: createTradeCatalogAdapter(
        createMarketplaceSupplyFacade({ database: decisionDatabase }),
      ),
      propertyAccess: createDiagnosisPropertyAccessAdapter(identityFacade),
      environment: config.runtime.APP_ENV,
      // FIX-DIAG-011 review M-1: the rollout approval re-reads both staff grants in its transaction
      staffGrants: customerIdentity.application.staffGrants,
      outbox,
      ...(objectStore === undefined ? {} : { objectStore }),
      // FIX-VS-002 F-1 (OD-W2-02): the decided limits; null while the keys are unset (fail closed)
      mediaLimits: settings.mediaLimits,
      ...(labelReading === undefined || labelReads === undefined
        ? {}
        : {
            labelReading: { ...labelReading.composition, dayAllowance: labelReads.dayAllowance },
          }),
    });
    // FIX-SUP-002 D1, D2 (ADR-0011 S2, P1): the Marketplace Supply application; its ports run over the
    // Customer & Identity, Trust & Risk and Home Intelligence facades on the decision pool. No object
    // store is composed until a deployment wires the storage section; the requirement set is the
    // versioned technician compliance policy (FIX-RISK-013, values OD-W3-02 and OD-W3-03, none yet:
    // no active policy means no requirement set and nobody is eligible), and the background-check
    // provider and evidence limits are the fail-closed placeholders of OD-W3-04 and OD-SUP-002-01.
    const supply = composeSupply({
      database,
      logger,
      telemetry,
      deciderScope: createDeciderScopeAdapter(identityFacade),
      stepGate: createStepGateAdapter(trustRiskFacade),
      serviceArea: createServiceAreaAdapter(homeGeography),
      // FIX-RISK-013 D-10: the requirement set is Trust & Risk's own reader on the decision pool
      requirements: createRequirementsAdapter(
        createComplianceRequirementsReader({
          database: decisionDatabase,
          declared: declaredPolicies,
          logger,
          telemetry,
          serviceVersion: identity.service_version,
        }),
      ),
      // FIX-RISK-010 D-9: the block feed is Trust & Risk's own reader on the decision pool
      blocks: createEligibilityBlockAdapter(
        createEligibilityBlockStateReader({ database: decisionDatabase, logger }),
      ),
      outbox,
      // OD-W3-01 (founder round 16): the interim agreement version outside production; null in
      // production, where the agreement stays not available until counsel's wording arrives
      agreementVersion: () => interimAgreementVersion(config.runtime.APP_ENV),
      // FIX-VS-003 (OD-SUP-002-01): the credential document store and limits; absent, an upload
      // request keeps refusing (SUPPLY_STORAGE_UNAVAILABLE, SUPPLY_EVIDENCE_LIMITS_NOT_SET)
      ...(objectStore === undefined ? {} : { objectStore }),
      evidenceLimits: settings.evidenceLimits,
    });
    // FIX-FUL-002 Part A (ADR-0011 S2, S4, P1; lead ruling 2026-11-10); FIX-FUL-009 D-1: the cross-domain
    // eligibility Fulfillment needs is assembled once, by Fulfillment's own `createCandidatePool`, over
    // the sources the shared composition module forwards (the worker composes the identical module).
    // Supply's plain facts, Trust & Risk's requirement set and block state, and Home Intelligence's
    // region check are each read at depth 1 on the decision pool; the policy port is Trust & Risk's own
    // facade.
    // FIX-DIAG-010 review item 3 (ADR-0011 P1): the booking's Diagnosis read on the decision pool
    const diagnosisBooking = createDiagnosisBookingReader({ database: decisionDatabase });
    const fulfillmentSupply = createMarketplaceSupplyFacade({ database: decisionDatabase });
    const fulfillment = composeFulfillmentApplication({
      database,
      // a refused new visit is told to dispatch staff in a transaction of its own (ADR-0011 P1)
      refusalDatabase: decisionDatabase,
      logger,
      telemetry,
      outbox, // FIX-FUL-004 D-17: the events of every command, in its own transaction
      // FIX-TECH-020, FIX-FUL-006: the zone of a service region, from Home Intelligence's own query on
      // the decision pool; displayed to technicians and read by the booking rule (the blocks' wall
      // clock). API-only wiring, not a port of the shared spread
      regionTimeZones: createRegionTimeZoneAdapter(homeOnDecisionPool.queries),
      // OD-W4-09 (open with counsel): the address of a job for its assigned technician, on the decision
      // pool. Without the switch the port does not exist, so no address is read. API-only wiring
      ...composeCustomerDisclosure(
        settings.technicianCustomerDisclosure,
        homeOnDecisionPool.queries,
      ),
      // G-FUL-002-1: who has a tie to a job, for the staff command that ends a visit. API-only wiring
      jobParties: createJobPartiesAdapter(fulfillmentSupply, identityFacade),
      // who works in the trade and area of a request, for the staff list. API-only wiring
      areaTechnicians: createAreaTechniciansAdapter(fulfillmentSupply),
      // G-FUL-002-1, Q7a: a sample rule for an unreached homeowner acts outside production only
      acceptPlaceholderValues: acceptPlaceholderValues(config.runtime.APP_ENV),
      // FIX-FUL-009 review M1: the whole port wiring (providers and the pool each reads) is the shared
      // composition module's, the same call the worker makes
      ...composeFulfillmentPorts({
        decisionDatabase,
        declared: declaredPolicies,
        logger,
        telemetry,
        serviceVersion: identity.service_version,
      }),
    });
    // FIX-SVC-002 (ADR-0011 S2, P1; plan D-12, D-13): the Service Execution application. Its
    // Fulfillment port reads a Fulfillment instance composed on the DECISION pool (a command reads it
    // while its request transaction is open); its technician port reads the Supply facade on the
    // decision pool. The object store and the work-order evidence limits (OD-SVC-001-01) are composed
    // when the environment sets them; the completion conditions (OD-W5-08) are the declared policy
    // service.completion-evidence (no active version: completion refuses) and the outcome codes
    // (OD-SVC-002-02) are not supplied; the staff close's reasons are the provisional list
    // (OD-SVC-003-03 option D) and its household test reads Customer & Identity (OD-SVC-003-04).
    // Events: FIX-SVC-004 D-4, the bootstrap's one outbox, so every command's canonical events are
    // written in the transaction of its state change.
    const fulfillmentForService = composeFulfillmentApplication({
      database: decisionDatabase,
      logger,
      telemetry,
      outbox, // never used: only the lookups of this instance are read
    });
    // the lookups the routes compose, on the decision pool (ADR-0011 P1)
    const serviceOnDecisionPool = composeServiceApplication({
      database: decisionDatabase,
      logger,
      telemetry,
      outbox, // never used: only the lookups of this instance are read
    });
    const serviceExecution = composeServiceApplication({
      database,
      // FIX-SVC-007 D-5: a completion refused for unconfigured conditions is recorded in its own
      // transaction on the decision pool while the request transaction is still open (P1)
      refusalDatabase: decisionDatabase,
      logger,
      telemetry,
      outbox,
      fulfillment: createServiceFulfillmentAdapter(fulfillmentForService.lookups),
      technicians: createServiceTechnicianAdapter(fulfillmentSupply),
      // C-10: the trade of a job, for a minimum price of one trade (Supply, on the decision pool)
      trades: createServiceTradeAdapter(fulfillmentSupply),
      // OD-SVC-003-04 option D: who has a tie to the job by home or company (Customer &
      // Identity, on the decision pool)
      propertyAccess: createServicePropertyAccessAdapter(identityFacade),
      // OD-SVC-003-03 option D (founder round 25): the provisional closed list of close reasons
      closeReasons: PROVISIONAL_CLOSE_REASONS,
      // FIX-HO-014 Part 2 (OD-W7-13): the interim sign-off statement outside production only
      signoffStatementVersion: interimSignoffStatementVersion(config.runtime.APP_ENV),
      // G-SVC-006-1 (OD-W6-05): a sample minimum job price acts outside production only
      acceptPlaceholderValues: acceptPlaceholderValues(config.runtime.APP_ENV),
      minimumPriceAlert,
      // review M4: CompleteWork evaluates service.completion-evidence through Trust & Risk
      policy: createServicePolicyAdapter(trustRiskFacade),
      ...(objectStore === undefined ? {} : { objectStore }),
      evidenceLimits: settings.workOrderEvidenceLimits,
    });
    // FIX-COM-002 Part 1 (ADR-0011 S2, P1; plan D-7, D-8, D-21): the Commerce application. Its ports
    // read Service Execution's approved scope, Fulfillment's and Supply's payer and payee, Customer &
    // Identity's memberships and Trust & Risk's policies, all on the decision pool. A payment
    // provider is composed only with PAYMENT_PROVIDER=stripe (FIX-COM-006 Part 2; every manifest
    // keeps `unselected`, OD-W6-09): otherwise every command that would call one refuses with
    // COMMERCE_PROVIDER_NOT_CONFIGURED before any write. FIX-COM-004 D-13: the bootstrap's one outbox,
    // so every change's canonical events are written in the transaction of the change
    const serviceExecutionFacade = createServiceExecutionFacade({ database: decisionDatabase });
    const commerce = composeCommerceApplication({
      database,
      logger,
      telemetry,
      outbox,
      approvedScope: createApprovedScopeAdapter(serviceExecutionFacade),
      parties: createPaymentPartiesAdapter({
        requestFacts: (id) => fulfillmentForService.lookups.requestFacts(id),
        assignmentContext: (id) => fulfillmentForService.lookups.assignmentContext(id),
        supply: fulfillmentSupply,
      }),
      memberships: createOrganizationMembershipAdapter(identityFacade),
      staffStanding: createStaffStandingAdapter(customerIdentity.application.staffGrants),
      policy: createCommercePolicyAdapter(trustRiskFacade),
      // FIX-COM-002 Part 3 (OD-W6-07 A): the payee's risk hold, Trust & Risk's block read
      riskHolds: createPayoutRiskAdapter(
        createEligibilityBlockStateReader({ database: decisionDatabase, logger }),
      ),
      // G-COM-004-3: the work order's open claims as Trust & Risk itself knows them
      workOrderClaims: createWorkOrderClaimsAdapter(
        createOpenClaimStateReader({ database: decisionDatabase, logger }),
      ),
      // FIX-COM-002 Part 11 (P11-D2): the payee company exists, Supply's facade
      payeeCompanies: createPayeeCompanyAdapter(fulfillmentSupply),
      // FIX-TECH-013 (plan D-5, D-6): the technician's own completed work, Supply and Service Execution
      technicianWork: createTechnicianWorkAdapter({
        supply: fulfillmentSupply,
        completedWork: createServiceExecutionCompletedWork({ database: decisionDatabase }),
      }),
      // FIX-COM-005 box 4: the records a staff charge of a kept hold may name
      workRecords: createWorkRecordsAdapter({
        jobRecords: createServiceExecutionJobRecords({ database: decisionDatabase }),
        arrivedVisits: (id) => fulfillmentForService.lookups.arrivedVisitsOfAssignment(id),
      }),
      // FIX-COM-006 Part 2: the Stripe ports, only when PAYMENT_PROVIDER=stripe
      // FIX-HO-013 Part 2 (P2-1): the public browser key the card-entry answer carries
      ...(payments === undefined
        ? {}
        : {
            // G-COM-002-5: a failed read is counted, and a refused key shows on the failed jobs list
            providers: watchProviderReads(payments.providers, { database, logger, telemetry }),
            entryClientKey: payments.publishableKey,
          }),
    });
    // FIX-ENG-002 (ADR-0011 S2, P1; plan D-5, D-8, D-14): the Engagement application. Its
    // ContactFacts port reads Customer & Identity's facade on the decision pool, so every send reads
    // current consent and preference at decision time; the quiet-hours configuration is the empty
    // default (OD-W7-10 open: no email is sent). FIX-ENG-004 D-3: the bootstrap's one outbox, so
    // every command's canonical events are written in the transaction of its state change
    const engagement = composeEngagementApplication({
      database,
      logger,
      telemetry,
      outbox,
      contactFacts: createEngagementContactFactsAdapter(identityFacade),
      // FIX-ENG-007 D-10: the keyring that verifies an unsubscribe link; absent, every link is refused
      ...(unsubscribeLinks === undefined ? {} : { unsubscribeLinks }),
      ...(deliveryDrill === undefined ? {} : { deliveryDrill }),
    });
    // FIX-ECO-002 (plan D-9, D-10, D-17): the Ecosystem staff application on the request pool. The
    // credential variables are read by name only from the process environment's INTEGRATION_SECRET_*
    // variables; the destination guard resolves through the operating system's resolver. Since
    // FIX-ECO-004 its events go through the outbox. A partner is composed only while FIX-VS-012's
    // switch is on (OD-W10-03 A)
    const ecosystem = composeEcosystem({
      database,
      outbox,
      logger,
      telemetry,
      source: options.source,
      // the API tests a connection and reads a catalogue; it delivers nothing, so it has no transport
      ...(scriptedPartner.on
        ? {
            adapters: [
              createStandInPartner({
                environment: config.runtime.APP_ENV,
                mode: scriptedPartner.mode,
              }),
            ],
          }
        : {}),
    });
    // FIX-ENG-006 D-4, D-8: the email delivery webhook, only when the channel is switched on
    const emailWebhook = composeEmailWebhook(config.emailProvider, engagement);
    const router = createRouter(
      apiRoutes(
        identity,
        {
          // ping, not assertSchemas: the schemas were asserted at start-up and cannot vanish without a
          // migration, and ping logs its success at debug, so a probe never floods the log (D5);
          // single-flight, so a stalled database never queues more than one probe on the pool
          checks: [singleFlight({ name: 'database', run: () => database.ping() })],
          checkTimeoutMs: settings.healthCheckTimeoutMs,
          draining: () => draining,
        },
        {
          supply: {
            application: supply,
            regionExists: createServiceRegionCheck(homeGeography),
            listServiceRegions: () => homeGeography.listServiceRegions(),
          },
          customerIdentity: customerIdentity.application,
          // FIX-ID-007 (ADR-0012 R9 amendment): the organization is confirmed through the Supply
          // facade on the decision pool, before any request transaction opens (ADR-0011 P1)
          organization: {
            application: customerIdentity.application,
            organizations: composeOrganizationConfirmation({ decisionDatabase }),
          },
          homeIntelligence: {
            application: homeIntelligence,
            propertyAccess: customerIdentity.propertyAccess,
            // FIX-HO-015 (plan D-4, D-5, D-7; ADR-0011 R1, S4): the trade of each history entry from
            // Fulfillment's request read and the creator's text from Service Execution's household
            // reads, by the ids the entry carries; a GET holds no transaction, so both run on their
            // own short transactions on the request pool (P1)
            serviceHistoryText: composeServiceHistoryText({
              requests: fulfillment.queries,
              workOrders: serviceExecution.queries,
            }),
          },
          trustRisk: {
            application: trustRisk,
            geography: (id) => homeGeography.getGeographyPath(id),
            activeTrade: (id) => fulfillmentSupply.activeTradeExists(id),
            // FIX-RISK-005 D4 (ADR-0011 P1): the sole-holder fact is read from the Customer & Identity
            // facade on the decision pool; advisory, and the route fails closed when it cannot answer
            isSoleActivePlatformHolder: (userId, permissionKey) =>
              identityFacade.isSoleActivePlatformHolder(userId, permissionKey),
            overrideScope,
            // FIX-RISK-007 D-7 (ADR-0011 S2, S4, P1): the work order an incident names, read from
            // Service Execution's facade on the decision pool before the command runs
            incidentWorkOrder: createIncidentWorkOrderReader(
              createServiceExecutionFacade({ database: decisionDatabase }),
            ),
            // FIX-RISK-014 D-4 (ADR-0011 S4, P1): whether the subject of a staff block exists, read
            // from Marketplace Supply's facade on the decision pool before the command runs
            blockSubject: createBlockSubjectReader(fulfillmentSupply),
            environment: config.runtime.APP_ENV,
            telemetry,
          },
          engagement: { application: engagement },
          ecosystem: { application: ecosystem },
          ...(emailWebhook === undefined ? {} : { emailWebhook }),
          // FIX-VS-012 Part 2b (FIX-ECO-006 D-17): the test receiver, only while the switch is on;
          // without it there is no route under `/webhooks/integrations/`
          ...(scriptedPartner.on
            ? {
                integrations: [
                  testReceiverComposition({
                    keyring: scriptedPartner.receiverKeyring,
                    now: () => new Date(),
                  }),
                ],
              }
            : {}),
          // G-PROD-006-5: a refused report is counted, and staff are told where that is certain
          // FIX-COM-006 Part 2 (P2-D10, P2-D11): `/webhooks/payments/stripe`, only with the provider;
          // the signature is verified before any statement (ADR-0019 PC-8), then Commerce records it
          ...(payments === undefined
            ? {}
            : {
                payments: watchRefusedReports(
                  payments.webhook(
                    commerce.providerWebhooks.recorder,
                    database,
                    // G-COM-002-7: an account the provider reports as changed is asked about again
                    commerce.payeeStatus.askAfterReport,
                    // G-COM-006-3: an event acknowledged and not applied, by its type and id only
                    (event) => {
                      logger.info('payment webhook acknowledged, not applied', {
                        provider: event.provider,
                        event_type: event.eventType,
                        event_id: event.eventId,
                        reason: event.reason,
                      });
                    },
                  ),
                  { database, logger, telemetry },
                ),
              }),
          // FIX-COM-002: the Commerce payment routes (a provider only with PAYMENT_PROVIDER=stripe)
          commerce: {
            application: commerce,
            // FIX-TECH-013 (plan D-3): the company the earnings path names, confirmed through Supply
            contractorExists: (contractorId) => fulfillmentSupply.contractorExists(contractorId),
            // FIX-COM-005 box 4: the existing two-person rule and its exception outside Production
            onePersonMayDecide: relaxesProductionRules(config.runtime.APP_ENV),
          },
          // FIX-PLAT-009: the staff reads of audit events and job failures, on the request pool
          // (no cross-domain call, ADR-0011 P1); each read writes its own audit row (OD-W8-08 A)
          platformRecords: { reads: createPlatformRecordReads({ database }) },
          // FIX-PLAT-010 (D-12): the feature flag administration over the platform flag store: the list
          // on the request pool in its own transaction, the commands in the request transaction
          featureFlags: composeFeatureFlagRoutes({
            database,
            catalog: flagCatalog,
            staffGrants: customerIdentity.application.staffGrants,
          }),
          // G-PROD-006-4: what the apps report about failed browser sign-ins, at a bounded cost
          browserSignIn: { take: createBrowserSignInReports({ database, logger, telemetry }) },
          // FIX-MGMT-008 Part 2 (ADR-0024): the business settings and the public support contact
          businessSettings: composeBusinessSettingRoutes({
            database,
            staffGrants: customerIdentity.application.staffGrants,
            environment: config.runtime.APP_ENV,
          }),
          // G-PLAT-EVT-REDELIVER-1: the operator's event redelivery requests (the worker delivers)
          eventRedeliveries: {
            redeliveries: createEventRedeliveries({
              database,
              markerWindow: CONSUMER_MARKER_WINDOW,
            }),
          },
          // FIX-OPS-002 Part 1 (plan D-13, D-18): the Operations case and queue routes, on the request
          // pool, no cross-domain call (ADR-0011 P1). No escalation reason exists until the owner
          // names the list (OD-OPS-002-01), so every escalation is refused
          operations: {
            // FIX-OPSW-014 D-2, D-4: the queue and case streams exist only where this process has its
            // stream settings; one process-local notifier (a change made in another process is seen
            // at the next `sync`, G-OPSW-014-1)
            ...(settings.stream === undefined
              ? {}
              : { stream: { notifier: createLocalStatusNotifier() } }),
            application: composeOperationsApplication({
              database,
              logger,
              telemetry,
              escalationReasons: ESCALATION_REASONS,
              // FIX-OPS-004 D-8, D-12: the case events through the process's outbox
              outbox,
              // FIX-OPS-002 Part 2 (plan D-23; ADR-0011 S3 manual-action amendment): one port per
              // declared kind over the owning applications on the request pool, called only from
              // the execute route's after-commit step, when no connection is held (P1)
              manualActionPorts: createManualActionPorts({
                database,
                fulfillment,
                serviceExecution,
                supply,
              }),
              // founder round 34 item 4: the takeover's reason is checked at propose against the
              // list Fulfillment enforces, so no approved action fails on its reason
              manualActionReasons: MANUAL_ACTION_REASONS,
            }),
          },
          // FIX-GROW-002 (plan D-10 to D-12; ADR-0011 S2, S3, P1): the Growth staff routes on the
          // request pool; the recipient reads go through the four ports on the decision pool. No
          // consent freshness bound (G-GROW-003-1) and no attribution rule (OD-W9-10) are composed:
          // no send is requested and no conversion is claimed
          growth: {
            application: composeGrowthApplication({
              database,
              logger,
              telemetry,
              // FIX-GROW-004 D-3: the six events, in the transaction of their state change
              outbox,
              ports: composeGrowthPorts({
                contactFacts: identityFacade,
                propertyRegion: {
                  getProperty: (propertyId) => homeOnDecisionPool.queries.getProperty(propertyId),
                  listServiceRegions: () => homeGeography.listServiceRegions(),
                },
                policy: trustRiskFacade,
                staffGrants: customerIdentity.application.staffGrants,
              }),
            }),
          },
          // FIX-INT-002 (plan D-13): the Intelligence staff routes on the request pool, no
          // cross-domain call (ADR-0011 P1); no minimum group size is composed (OD-W9-15), so every
          // count is withheld, and no evaluation consent reader (FIX-INT-004)
          intelligence: composeIntelligenceRoutes({ database, logger, telemetry }),
          // FIX-CON-009 (plan D-2; ADR-0011 S2, P1): the job report, three owner reads on the
          // decision pool: Supply's technician rows, Fulfillment's assignment counts (the lookups of
          // the decision-pool instance) and Service Execution's work-order counts
          contractorJobReport: {
            contractorExists: (contractorId) => fulfillmentSupply.contractorExists(contractorId),
            readJobReport: composeContractorJobReport({
              technicianIdsOfContractor: (contractorId) =>
                fulfillmentSupply.technicianIdsOfContractor(contractorId),
              assignmentCountsOfTechnicians: (ids) =>
                fulfillmentForService.lookups.assignmentCountsOfTechnicians(ids),
              countWorkOrdersOfTechnicians: createServiceExecutionWorkOrderCounts({
                database: decisionDatabase,
              }).countWorkOrdersOfTechnicians,
            }),
          },
          serviceExecution: {
            application: serviceExecution,
            // S4: the property of a request, for the homeowner routes' resource (resolve-then-authorize)
            requestProperty: async (serviceRequestId) =>
              (await fulfillment.lookups.requestFacts(serviceRequestId))?.propertyId,
            contractorOfTechnician: async (technicianId) =>
              (await fulfillmentSupply.technicianAffiliation(technicianId))?.contractorId,
            contractorExists: (contractorId) => fulfillmentSupply.contractorExists(contractorId),
            // FIX-SVC-008 D-2 (S4, P1; review MAJOR-1): the work order's property's equipment ids,
            // every read on the decision pool (the route reads them inside its transaction)
            workOrderEquipmentIds: composeWorkOrderEquipment({
              workOrderFacts: serviceOnDecisionPool.lookups.workOrderFacts,
              requestFacts: (id) => fulfillmentForService.lookups.requestFacts(id),
              home: homeOnDecisionPool,
            }),
          },
          fulfillment: {
            application: fulfillment,
            // S4: the organization of a technician route comes from the RESOURCE's technician row
            // (resolve-then-authorize), or the user's first working row for the list routes
            contractorOfTechnician: async (technicianId) =>
              (await fulfillmentSupply.technicianAffiliation(technicianId))?.contractorId,
            contractorsOfUser: async (userId) =>
              (await fulfillmentSupply.techniciansOfUser(userId)).map((row) => row.contractorId),
            // FIX-TECH-006 M1: the brief refuses a technician whose Supply row is not ACTIVE
            activeTechnicianIdsOfUser: activeTechnicianIdsOf(fulfillmentSupply),
            // G-FUL-002-1 (S4, P1): how far the work is, Service Execution's own read
            workOfRequests: createServiceExecutionVisitWork({ database: decisionDatabase })
              .workOfRequests,
            // FIX-TECH-006 (R1, S4): the technician brief, composed over Diagnosis and Home Intelligence
            technicianBrief: composeTechnicianBrief({ diagnosis, home: homeIntelligence }),
            // S4: the case a booking is made from; `undefined` when unknown
            // FIX-DIAG-010 (D-9): the case and the trade its reviewer gave the published result
            diagnosisCase: (caseId, propertyId) =>
              readBookingCase(diagnosisBooking, caseId, propertyId),
            // S4: the property's area and the geography scope of its policy subject
            // FIX-FUL-006 (D-4; FIX-DIAG-010 H-5): the property's area, scope and zone, on the
            // decision pool (ADR-0011 P1)
            propertyArea: createBookingAreaReader({
              getProperty: (propertyId) => homeOnDecisionPool.queries.getProperty(propertyId),
              getGeographyPath: (id) => homeGeography.getGeographyPath(id),
            }),
          },
          // D-3 (ADR-0011 S4): the property facts a case route passes in, read from Home
          // Intelligence and its geography facade; an unknown property is `undefined`
          diagnosis: {
            application: diagnosis,
            telemetry,
            // FIX-DIAG-013 (S4): the facts of a technician's label read; the route holds no transaction (P1)
            workOrderLabels: composeWorkOrderLabels({
              permission: TECHNICIAN_WORK_ORDER_RECORD.permission,
              workOrderFacts: (id) => serviceOnDecisionPool.lookups.workOrderFacts(id),
              contractorOfTechnician: async (technicianId) =>
                (await fulfillmentSupply.technicianAffiliation(technicianId))?.contractorId,
              getWorkOrder: (viewer, id) => serviceExecution.queries.getWorkOrder(viewer, id),
              requestFacts: (id) => fulfillmentForService.lookups.requestFacts(id),
            }),
            propertyContext: async (propertyId) => {
              let property;
              try {
                property = await homeIntelligence.queries.getProperty(propertyId);
              } catch (error) {
                if (isAppError(error) && error.code === 'HOME_PROPERTY_NOT_FOUND') return undefined;
                throw error;
              }
              const node = property.geography.service_region_id ?? property.geography.market_id;
              const path = node === null ? undefined : await homeGeography.getGeographyPath(node);
              return {
                propertyId,
                householdId: property.household_id,
                version: property.version,
                scope: { geography: path?.found === true ? path.path : {} },
                archived: property.status === 'ARCHIVED',
                // L3: the equipment is the property's own; Home Intelligence answers not-found
                hasEquipment: async (equipmentId: string) => {
                  try {
                    await homeIntelligence.queries.getEquipment(propertyId, equipmentId);
                    return true;
                  } catch (error) {
                    if (isAppError(error) && error.code === 'HOME_SUBJECT_NOT_FOUND') return false;
                    throw error;
                  }
                },
              };
            },
          },
        },
      ),
    );
    const server = createApiServer({
      router,
      logger,
      telemetry,
      database,
      provider: selectAuthenticationProvider(config.stytch, {
        logger,
        telemetry,
        appEnv: config.runtime.APP_ENV,
      }),
      // FIX-ID-005 D15: the Customer & Identity authoriser decides every protected route
      authorizer: customerIdentity.authorizer,
      actorResolver: customerIdentity.actorResolver,
      // FIX-HO-001, ADR-0014 decision 4: verifies the account on the provider's email-verified report
      accountVerifier: customerIdentity.accountVerifier,
      // FIX-DIAG-013: label reads are the only counted requests; without a reader no route has a bucket
      ...(labelReads === undefined ? {} : { rateLimiter: labelReads.limiter }),
      settings: {
        bodyLimitBytes: settings.bodyLimitBytes,
        requestTimeoutMs: settings.requestTimeoutMs,
        cors: settings.cors,
        ...(settings.stream === undefined ? {} : { stream: settings.stream }),
      },
    });
    const address = await server.listen(settings.port);
    started = true;
    try {
      logger.info('fixora-api started: listening', {
        address: address.address,
        port: address.port,
        body_limit_bytes: settings.bodyLimitBytes,
        request_timeout_ms: settings.requestTimeoutMs,
        health_check_timeout_ms: settings.healthCheckTimeoutMs,
        log_level: settings.logLevel,
        auth_provider: config.stytch.AUTH_PROVIDER,
        label_reading: config.labelReading.LABEL_READING_PROVIDER,
        label_reading_placeholder_limits: labelReading?.placeholderLimits ?? false, // FIX-DIAG-013 D-47
        authorizer: customerIdentity.authorizer.name,
        routes: router.routes.length,
        cors_allowed_origins: settings.cors.origins.size, // the count only, never an origin (D8)
        declared_policies: declaredPolicies.names.length, // FIX-RISK-002 D7
        declared_flags: flagCatalog.flags.length, // FIX-PLAT-010 D-5
        flag_source: flagSource.name, // FIX-PLAT-010 D-4
      });
      if (scriptedPartner.on) {
        logger.warn('fixora-api started with the SCRIPTED PARTNER (not the product)', {
          scripted_partner: scriptedPartner.mode,
        });
      }
      if (config.stytch.AUTH_PROVIDER === 'unselected') {
        logger.warn(
          'no identity provider is selected: every credentialed request is refused as AUTH_PROVIDER_UNAVAILABLE until one is composed',
        );
      }
      options.onListening?.(address);
      await aborted(options.signal);
      logger.info('fixora-api stopping: no longer accepting connections');
    } finally {
      draining = true; // readiness now fails, so traffic drains while in-flight requests finish (D3)
      await server.close(settings.requestTimeoutMs);
    }
  } catch (error) {
    if (!started) {
      // the driver's code and the place are in the line of `uncaught.ts`, from closed lists
      logger.error('fixora-api failed to start', describeError(error));
    }
    throw error;
  } finally {
    try {
      await labelReads?.close();
    } finally {
      try {
        await decisionDatabase?.close();
      } finally {
        await database.close();
      }
    }
    if (started) logger.info('fixora-api stopped');
  }
}

/**
 * The Operations manual-action ports, composed here because each adapter reaches Operations and
 * one owning domain's application (ADR-0011 T1 allows that only in a composition module)
 * (FIX-OPS-002 Part 2, plan D-23, D-24; ADR-0011 S2 and the S3
 * manual-action amendment of 2026-12-01; OD-W8-17 A). One adapter per declared kind, each calling
 * exactly the owning domain's existing staff command, in a transaction of its own on the request
 * pool. Every adapter runs from the execute route's after-commit step, after the Operations claim
 * committed and with no connection held (ADR-0011 P1); the owning command is idempotent on the
 * action's `execution_operation_id` (its own operation record), so a repeat of the same call is
 * answered without a second effect.
 *
 * The answer (FIX-OPS-003 D-9, D-10):
 * - the command returned: `APPLIED` (it committed, or had already committed this operation);
 * - it refused with a stable client error (a 4xx, not retryable) thrown inside its transaction:
 *   `REFUSED`, the owning code as the outcome (the transaction rolled back, so nothing committed);
 * - a lock was not free in time (G-COM-005-62): the transaction rolled back, so the same call with the
 *   same key is made again while a whole further wait fits inside the port's time. After the last of them
 *   `FAILED`: every try was rolled back, nothing was committed, and the action can be proposed again;
 * - anything else (a retryable or server error, a database error that could have reached the
 *   commit, a non-AppError): rethrown, which the command reads as unresolved; the action stays
 *   `EXECUTING` for a person (G-OPS-003-3).
 */

/** A try that begins before this still ends inside the port's time, half a second to spare. */
const TRY_AGAIN_BEFORE_MS = MANUAL_ACTION_PORT_TIMEOUT_MS - LOCK_WAIT_MS.API - 500;

export interface ManualActionOwners {
  /** The request pool: every owning command runs in a transaction of its own. */
  readonly database: Pick<Database, 'transaction'>;
  readonly fulfillment: {
    readonly commands: Pick<
      FulfillmentApplication['commands'],
      'takeOverServiceRequest' | 'assignTechnician'
    >;
    readonly queries: Pick<FulfillmentApplication['queries'], 'getServiceRequest'>;
  };
  /** FIX-OPS-006 D-4: the two staff decisions on a credential. */
  readonly supply: {
    readonly commands: Pick<SupplyApplication['commands'], 'verifyCredential' | 'rejectCredential'>;
  };
  readonly serviceExecution: {
    readonly commands: Pick<
      ServiceApplication['commands'],
      'confirmRejectionPath' | 'closeWorkOrderAfterAssignmentEnded'
    >;
  };
}

/** A refusal the owning domain answered before committing anything. */
function isRefusal(error: unknown): error is AppError {
  return isAppError(error) && error.status >= 400 && error.status < 500 && !error.retryable;
}

function adapter(run: (call: ManualActionCall) => Promise<unknown>): ManualActionPort {
  return async (call) => {
    const answer = (result: 'APPLIED' | 'REFUSED' | 'FAILED', outcomeCode: string) =>
      Object.freeze({ result, outcomeCode, executionOperationId: call.idempotencyKey });
    const started = performance.now();
    for (;;) {
      try {
        await run(call);
        return answer('APPLIED', 'APPLIED');
      } catch (error) {
        if (isRefusal(error)) return answer('REFUSED', error.code);
        if (!isAppError(error) || !isWaitLimitFailure(error)) throw error;
        if (performance.now() - started >= TRY_AGAIN_BEFORE_MS) return answer('FAILED', error.code);
      }
    }
  };
}

const actorOf = (call: ManualActionCall) => ({ type: 'user' as const, userId: call.actorUserId });
/** G-FUL-002-2, G-OPS-006-4: the owning domain asks about whoever proposed and authorized the action too. */
const decidedBy = (call: ManualActionCall): readonly string[] =>
  [call.proposedByUserId, call.authorizedByUserId].filter((id) => id !== null);

/**
 * Founder round 34 item 4: the reason codes each manual-action kind's owning command accepts, read
 * from the owning domain (Fulfillment's takeover list). The other kinds' owning commands take no
 * closed list, so the machine's check stands for them.
 */
export const MANUAL_ACTION_REASONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  DISPATCH_TAKEOVER: STAFF_TAKEOVER_REASONS,
  // FIX-OPS-006 (G-OPS-006-3, provisional): the assign takes no reason of its own, so the proposal
  // takes one of Fulfillment's approved reasons a person is asked to dispatch for
  DISPATCH_ASSIGN: STAFF_DISPATCH_ESCALATION_REASONS,
  // FIX-OPS-006 D-4: the reject's reason is Supply's closed list, refused at the proposal
  CREDENTIAL_REJECT: CREDENTIAL_REJECTION_REASONS,
});

export function createManualActionPorts(owners: ManualActionOwners): ManualActionPorts {
  const { database, fulfillment, serviceExecution, supply } = owners;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => database.transaction(work);
  return Object.freeze({
    // FIX-FUL-008: the takeover compares the request's version. The proposal recorded the intent
    // on the request, not a version of it, so the version is the one read here just before the
    // call (plan D-23): the takeover's own state rules (ASSIGNED or SCHEDULED, no visit under way)
    // decide whether the request may still be taken over; a change between the read and the call
    // is the owning VERSION_CONFLICT, a refusal.
    DISPATCH_TAKEOVER: adapter(async (call) => {
      const current = await fulfillment.queries.getServiceRequest(call.targetId);
      await inTx((tx) =>
        fulfillment.commands.takeOverServiceRequest(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          requestId: call.targetId,
          expectedVersion: current.version,
          reasonCode: call.reasonCode,
          alsoDecidedBy: decidedBy(call),
        }),
      );
    }),
    // OD-W5-06 A: the confirm reads the work order's state itself; no expected version is sent
    REJECTION_PATH_CONFIRM: adapter((call) =>
      inTx((tx) =>
        serviceExecution.commands.confirmRejectionPath(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          workOrderId: call.targetId,
          alsoDecidedBy: decidedBy(call),
        }),
      ),
    ),
    // OD-SVC-003-02: the proposal's reason is the close reason, checked by Service Execution
    // against its own list (an unknown reason is its refusal)
    WORK_ORDER_STAFF_CLOSE: adapter((call) =>
      inTx((tx) =>
        serviceExecution.commands.closeWorkOrderAfterAssignmentEnded(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          workOrderId: call.targetId,
          reasonCode: call.reasonCode,
          alsoDecidedBy: decidedBy(call),
        }),
      ),
    ),
    // FIX-OPS-006 D-3: the technician is the one the proposal recorded and the authorizer saw.
    // Fulfillment decides the rest: MANUAL_DISPATCH only, eligibility checked again, and nobody
    // behind the action with a tie to the job or the technician. The request is read first for one reason only: a request
    // Fulfillment does not hold is its NOT_FOUND, a refusal, and never an unknown answer that
    // leaves the action EXECUTING (the command records its operation against the request before
    // it loads it). Nothing of the read is sent on
    DISPATCH_ASSIGN: adapter(async (call) => {
      await fulfillment.queries.getServiceRequest(call.targetId);
      await inTx((tx) =>
        fulfillment.commands.assignTechnician(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          requestId: call.targetId,
          assigneeTechnicianId: recordedText(call, 'assignee_technician_id'),
          alsoDecidedBy: decidedBy(call),
        }),
      );
    }),
    // FIX-OPS-006 D-4: the credential at the version the proposer read. A credential that changed
    // since is Supply's VERSION_CONFLICT, a refusal: nothing is read again here
    CREDENTIAL_VERIFY: adapter((call) =>
      inTx((tx) =>
        supply.commands.verifyCredential(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          credentialId: call.targetId,
          body: { expected_version: recordedNumber(call, 'credential_version') },
          alsoDecidedBy: decidedBy(call),
        }),
      ),
    ),
    CREDENTIAL_REJECT: adapter((call) =>
      inTx((tx) =>
        supply.commands.rejectCredential(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          credentialId: call.targetId,
          body: {
            expected_version: recordedNumber(call, 'credential_version'),
            reason_code: call.reasonCode,
          },
          alsoDecidedBy: decidedBy(call),
        }),
      ),
    ),
  });
}

/**
 * A field of the recorded input (FIX-OPS-006 D-7). The proposal checked the shape against the kind's
 * declaration, so a missing or mistyped field here is a programming error: it throws before any
 * owning call, which leaves the action `EXECUTING` for a person, never a guess.
 */
function recordedText(call: ManualActionCall, field: string): string {
  const value = call.input[field];
  if (typeof value !== 'string') throw new TypeError(`manual action input ${field} is not text`);
  return value;
}

function recordedNumber(call: ManualActionCall, field: string): number {
  const value = call.input[field];
  if (typeof value !== 'number')
    throw new TypeError(`manual action input ${field} is not a number`);
  return value;
}
