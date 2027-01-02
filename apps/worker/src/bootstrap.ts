import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type DeclaredPolicyEntry,
  createComplianceRequirementsReader,
  createDeclaredPolicies,
  createEligibilityBlockStateReader,
  createPolicyEffectiveDateJob,
  samplePolicyHealth,
} from '@fixora/domain-trust-risk';
import {
  createClaimSlaMonitorJob,
  createDeletionSweepJob,
  createIdentityDeletionRequestedConsumer,
  createTrustRiskWorker,
} from '@fixora/domain-trust-risk/application';
import {
  FULFILLMENT_AGGREGATE_OPERATION_RETENTION,
  composeFulfillmentApplication,
  createFulfillmentWorker,
  createPrivacyExportConsumer as createFulfillmentExportConsumer,
  openOwnRequestIds,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  type PrivacyExportSectionDeps,
  SERVICE_AGGREGATE_OPERATION_RETENTION,
  composeServiceApplication,
  createPrivacyExportConsumer as createServiceExportConsumer,
  createServiceFulfillmentPort,
  createServiceWorker,
} from '@fixora/domain-service-execution/application';
import { createServiceExecutionFacade } from '@fixora/domain-service-execution';
import {
  ENGAGEMENT_AGGREGATE_OPERATION_RETENTION,
  createEngagementWorkflowHealthSampler,
} from '@fixora/domain-engagement/application';
import { COMMERCE_AGGREGATE_OPERATION_RETENTION } from '@fixora/domain-commerce/application';
import { GROWTH_AGGREGATE_OPERATION_RETENTION } from '@fixora/domain-growth/application';
import {
  ECOSYSTEM_AGGREGATE_OPERATION_RETENTION,
  ECOSYSTEM_JOB_SETTINGS,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import {
  createOperationsCaseIntake,
  createOperationsTimeline,
  createOperationsWorker,
} from '@fixora/domain-operations/application';
import {
  SUPPLY_AGGREGATE_OPERATION_RETENTION,
  UNKNOWN_SERVICE_AREA,
  createSupplyWorker,
} from '@fixora/domain-marketplace-supply/application';
import {
  type FixtureDeletionRule,
  PRIVACY_EXPORT_RETENTION,
  type RetentionHoldPort,
  createCustomerIdentityWorker,
} from '@fixora/domain-customer-identity/application';
import {
  createDiagnosisCaseOwnerReader,
  createPrivacyExportConsumer as createDiagnosisPrivacyExportConsumer,
} from '@fixora/domain-diagnosis-ai/application';
import {
  createEquipmentFactConsumer,
  createPrivacyExportConsumer as createHomePrivacyExportConsumer,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import { type ConfigSource, loadServerConfig } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  DECISION_POOL_SETTINGS,
  LOCK_WAIT_MS,
  type Database,
  createDatabase,
  databaseSection,
  type Transaction,
} from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type FlagDefinition, createFlagCatalog } from '@fixora/platform-feature-flags';
import { createPostgresFlagSource } from '@fixora/platform-feature-flags/store';
import {
  type OutboundTransport,
  createStandInPartner,
  createSystemTransport,
  integrationScriptedPartnerSection,
  scriptedPartnerSwitchFrom,
} from '@fixora/platform-integrations';
import {
  type LogSink,
  type TelemetryExporter,
  createLogger,
  createLogExporter,
  createStdoutSink,
  type Telemetry,
  createTelemetry,
  describeError,
  serviceIdentityFrom,
  singleFlight,
} from '@fixora/platform-observability';
import {
  type TickResult,
  createOutbox,
  createOutboxDispatcher,
  dispatchSettingsFrom,
  outboxDispatchSection,
  readOutboxHealth,
} from '@fixora/platform-outbox';
import {
  createBullmqEventPublisher,
  createEventJobWorker,
  createFinishedJobCleaner,
  createLoggedQueueFactory,
  createQueueConnection,
  REDIS_UNAVAILABLE,
  createQueueDepthReader,
  queuePrefix,
  redisSection,
} from '@fixora/platform-queues';
import {
  type RetentionBindings,
  createRetentionExpiryJob,
  retentionExpirySection,
  retentionExpirySettingsFrom,
} from '@fixora/platform-retention';
import { CONSUMER_MARKER_WINDOW, type EventConsumer } from '@fixora/platform-idempotency';
import { createScheduler } from '@fixora/platform-scheduler';
import {
  createPrivacyExportStorage,
  createR2ObjectStore,
  optionalStorageSection,
  optionalStorageSettingsFrom,
  privacyExportSection,
  privacyExportSettingsFrom,
  withObjectBytes,
} from '@fixora/platform-storage';

import {
  STRIPE_REPORTED_OPERATIONS,
  STRIPE_REPORT_RETRY_MS,
} from '@fixora/platform-payments-stripe';
import { workerHealthSection, workerHealthSettingsFrom } from './config.js';
import { createBrowserSignInClosingJob } from './browser-sign-in-closing.js';
import { createPaymentReportArrivalJob, paymentReportsSection } from './payment-report-arrival.js';
import {
  PAYMENTS_QUEUE,
  PAYMENTS_RUNNER_SETTINGS,
  createCommerceWorker,
} from './commerce-worker.js';
import { createJobEndPorts } from './composition/job-ends.js';
import { composeWorkerPayments, paymentsSection } from './composition/payments.js';
import { createConsumerRouter } from './consumers.js';
import {
  accountDeletionSection,
  organizationInvitationSettingsFrom,
  organizationInvitationsSection,
  accountDeletionSettingsFrom,
  assertRedeliveryHorizon,
  MARKER_WINDOW_MS,
  eventConsumerSection,
  eventConsumerSettingsFrom,
  redeliveryHorizonMs,
} from './event-consumer-config.js';
import {
  EVENT_REDISPATCH_SETTINGS,
  type KeepOutBefore,
  createRedispatchJob,
} from './redispatch.js';
import { createFinishedJobCleanupJob } from './finished-jobs.js';
import { REMOTE_DELIVERIES } from './remote-deliveries.js';
import { createRedeliveryJob, redeliverySettingsFor } from './redelivery.js';
import {
  createExportCleanupJob,
  privacyExportIncomplete,
  privacyExportJobSection,
  privacyExportJobSettingsFrom,
} from './privacy-export-config.js';
import {
  policyEffectiveDateSection,
  policyEffectiveDateSettingsFrom,
} from './policy-effective-date-config.js';
import { FLAG_DEFINITIONS } from './flag-definitions.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { POLICY_DEFINITIONS } from './policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { COMMERCE_POLICY_DEFINITIONS } from './commerce-policy-definitions.js';
import { SUPPLY_POLICY_DEFINITIONS } from './supply-policy-definitions.js';
import {
  SUPPLY_JOB_SETTINGS,
  supplyExpirySection,
  supplyWarningWindowMsFrom,
} from './supply-config.js';
import { accountErasureDecisionsFrom, accountErasureSection } from './account-erasure-config.js';
import {
  FULFILLMENT_JOB_SETTINGS,
  FULFILLMENT_RETRY_SETTINGS,
  fulfillmentMatchingModeFrom,
  fulfillmentMatchingSection,
} from './fulfillment-config.js';
import { composeFulfillmentPorts } from './fulfillment-composition.js';
import { composeEngagementWorker } from './engagement-composition.js';
import {
  engagementPromotionalModeFrom,
  engagementPromotionalSection,
} from './engagement-promotional-config.js';
import { composeGrowthWorker } from './growth-composition.js';
import { createEngagementPromotionalFixture } from './engagement-fixture.js';
import { fixtureList, workerFixtureModeFrom, workerFixturesSection } from './fixture-config.js';
import { createGrowthFixtures } from './growth-fixtures.js';
import { composeIntelligenceWorker } from './intelligence-composition.js';
import { composeEmailChannel, emailProviderSection } from './email-composition.js';
import {
  composeUnsubscribeLinks,
  engagementUnsubscribeSection,
} from './engagement-unsubscribe-config.js';
import { createEligibilityBlockPort } from './supply-blocks.js';
import { createRequirementsPort } from './supply-requirements.js';
import { singleFlightSampler, tickRecorder, workflowHealthSampler } from './telemetry.js';
import { type WorkerHealthServer, startWorkerHealthServer } from './health.js';
import {
  PLATFORM_RETENTION_BINDINGS,
  type WorkerRetention,
  assertWorkerRetention,
  workerRetentionOf,
} from './retention.js';

/**
 * The two sections of a person's copy that hold what they booked (FIX-PROD-005 plan section 17).
 * Service Execution does not know who booked a job, so it asks Marketplace Fulfillment here,
 * and both ask Customer & Identity which homes the person can open now.
 */
export function createBookingExportConsumers(
  section: Omit<PrivacyExportSectionDeps, 'openOwnRequestIds'>,
  openHomes: (tx: Transaction, userId: string) => Promise<ReadonlySet<string>>,
): readonly EventConsumer[] {
  return [
    createFulfillmentExportConsumer({ ...section, openHomes }),
    createServiceExportConsumer({
      ...section,
      openOwnRequestIds: async (tx, userId) =>
        openOwnRequestIds(tx, userId, await openHomes(tx, userId)),
    }),
  ];
}

/**
 * The retention classes this deployable expires, bound to their owner's operation by class id
 * (FIX-DATA-007 D2, D4): the platform classes of `retention.ts` and, composed here because only a
 * composition module may reach two domains' application entries, the operation keys of Marketplace
 * Supply (FIX-SUP-004 D-12), Marketplace Fulfillment (FIX-FUL-004 D-16; FD-14 statement 8, 30 days)
 * and Service Execution (FIX-SVC-004 D-12; the same 30 days), Commerce (FIX-COM-004 Part 4; 30 days
 * by the owner decision of 2026-12-24, not by FD-14), Engagement (FIX-ENG-004 D-13; the same
 * 30 days), Ecosystem (FIX-ECO-002 D-16; the same 30 days), Growth (FIX-GROW-004 D-14; the same 30
 * days) and Customer & Identity's finished
 * privacy exports (FIX-ID-006 Part C; founder round 15, 7 days).
 * Exactly one per active class of `RETENTION_CLASSES` (`bindings.test.ts`).
 */
export const RETENTION_BINDINGS: RetentionBindings = Object.freeze({
  ...PLATFORM_RETENTION_BINDINGS,
  'supply-aggregate-operation': SUPPLY_AGGREGATE_OPERATION_RETENTION,
  'fulfillment-aggregate-operation': FULFILLMENT_AGGREGATE_OPERATION_RETENTION,
  'service-aggregate-operation': SERVICE_AGGREGATE_OPERATION_RETENTION,
  // FIX-COM-004 Part 4: the Commerce operation keys, 30 days (owner decision 2026-12-24)
  'commerce-aggregate-operation': COMMERCE_AGGREGATE_OPERATION_RETENTION,
  // FIX-ENG-004 D-13: the Engagement operation keys, 30 days (FD-14 statement 8)
  'engagement-aggregate-operation': ENGAGEMENT_AGGREGATE_OPERATION_RETENTION,
  // FIX-ECO-002 D-16: the Ecosystem operation keys, 30 days (FD-14 statement 8)
  'ecosystem-aggregate-operation': ECOSYSTEM_AGGREGATE_OPERATION_RETENTION,
  // FIX-GROW-004 D-14: the Growth operation keys, 30 days (FD-14 statement 8)
  'growth-aggregate-operation': GROWTH_AGGREGATE_OPERATION_RETENTION,
  // FIX-ID-006 Part C: READY exports past 7 days become EXPIRED; the cleanup job deletes their objects
  'identity-privacy-export': PRIVACY_EXPORT_RETENTION,
});

/** The registry and bindings the worker runs by default. */
export const DEFAULT_WORKER_RETENTION: WorkerRetention = workerRetentionOf(RETENTION_BINDINGS);

export interface WorkerBootstrapOptions {
  /** The environment the process reads its configuration from; `process.env` in production. */
  readonly source: ConfigSource;
  /** Aborting it stops the dispatch loop; `startWorker` then closes everything and resolves. */
  readonly signal: AbortSignal;
  /** The log destination; standard output by default. */
  readonly sink?: LogSink;
  /** Called once with the process's telemetry; `main.ts` gives its error reporter to the last-resort handler. */
  readonly onTelemetry?: (telemetry: Telemetry) => void;
  /** Called after every dispatch tick (a smoke test's hook). */
  readonly onTick?: (result: TickResult) => void;
  /** Called with the private health listener's port once it listens (FIX-OBS-001; tests). */
  readonly onHealthListening?: (port: number) => void;
  /** The telemetry destination; the log at `debug` by default (a smoke test's hook). */
  readonly telemetryExporter?: TelemetryExporter;
  /** Creates the database handle; `createDatabase` by default (a test injects a fake, FIX-DEP-007 D4). */
  readonly createDatabase?: typeof createDatabase;
  /** Creates the object store of the privacy export; `createR2ObjectStore` by default (a test injects a stand-in). */
  readonly createObjectStore?: typeof createR2ObjectStore;
  /**
   * The retention registry and the bindings the expiry job runs (FIX-DATA-007 D8); the real
   * `RETENTION_CLASSES` and `RETENTION_BINDINGS` by default. `main.ts` never passes it: a test passes
   * an invalid registry (refused at start) or a test class whose operation waits on a gate.
   */
  readonly retention?: WorkerRetention;
  /**
   * The declared code policies (FIX-RISK-002 D7); `POLICY_DEFINITIONS` by default. `main.ts` never
   * passes it: a test passes an invalid entry, which is refused before anything opens.
   */
  readonly policyDefinitions?: readonly DeclaredPolicyEntry[];
  /**
   * The declared feature flags (FIX-PLAT-010 D-5); `FLAG_DEFINITIONS` by default. `main.ts` never
   * passes it: a test passes an invalid entry, which is refused before anything opens.
   */
  readonly flagDefinitions?: readonly FlagDefinition[];
  /**
   * The repository root holding `contracts/events`, which the outbox of the Trust & Risk
   * effective-date job validates against (FIX-RISK-004 D10); found from this module's own path by
   * default. A test passes a directory without contracts, which is refused before anything opens.
   */
  readonly repositoryRoot?: string;
  /**
   * Test-only: the fixture rule standing in for OD-0011-2 (`main.ts` never passes it: production
   * passes no rule, so nothing is ever due). `retentionHolds` is accepted and ignored since FIX-ID-006
   * Part B (ADR-0017 retired the check-then-act hold port; the hold check is Trust & Risk's own
   * consumer).
   */
  readonly customerIdentity?: {
    readonly retentionHolds?: RetentionHoldPort;
    readonly fixtureDeletionRule?: FixtureDeletionRule;
  };
  /**
   * Test-only: a queue prefix replacing `fixora:{environment}:queue` for the consumer runner, the
   * `payments` queue (its producer and its runner) and the clean-up of finished jobs.
   */
  readonly consumerQueuePrefix?: string;
  /**
   * Test-only: the transport of the scripted partner (FIX-VS-012 Part 2b); the system transport by
   * default. `main.ts` never passes it, and it is unused while the switch is off.
   */
  readonly integrationTransport?: OutboundTransport;
}

/** The repository root above this module (`pnpm-workspace.yaml`), or a `TypeError`. */
function defaultRepositoryRoot(): string {
  const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
  if (root === undefined) {
    throw new TypeError('fixora-worker: no repository root (pnpm-workspace.yaml) above the worker');
  }
  return root;
}

/**
 * The migration gate's wait and interval (FIX-DEP-007 D4, engineering values): the worker starts
 * only once the ledger holds every migration its build carries, waiting up to 240 s for the API's
 * pre-deploy release step, inside the 300 s health-check window, and ending the wait at once on
 * the stop signal (Railway's SIGTERM when a newer deployment replaces this one).
 */
export const MIGRATION_GATE = Object.freeze({ waitMs: 240_000, intervalMs: 5_000 });

/**
 * Runs the long-lived loops side by side and waits for every one (FIX-DATA-007 D8): a loop that
 * rejects is logged and marked, the others keep running until the stop signal, and the first
 * rejection is rethrown once all have ended, so no handle closes under a running loop.
 */
async function runSideBySide(
  loops: readonly { readonly name: string; readonly run: () => Promise<void> }[],
  onFailure: (name: string, error: unknown) => void,
): Promise<void> {
  const results = await Promise.allSettled(
    loops.map(({ name, run }) =>
      run().catch((error: unknown) => {
        onFailure(name, error);
        throw error;
      }),
    ),
  );
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

/**
 * The `fixora-worker` process (FIX-EVT-003, decision D1): load and validate the configuration
 * (runtime, database, redis, outbox, retention expiry), check the retention registry against the
 * worker's bindings (FIX-DATA-007 D2), create the logger, the database handle (asserting the schema
 * baseline, never creating structure, then waiting at the migration gate of FIX-DEP-007 D4 until the
 * ledger holds every migration this build carries), the queue connection and the publisher, run the outbox
 * dispatcher and the scheduler with the retention expiry job (FIX-DATA-007 D8, D9) side by side until
 * the signal aborts, sampling the workflow health at its poll interval (FIX-OBS-003), wait for both
 * to stop (a retention run in progress finishes its batch, records `interrupted` and releases its
 * lease), then close the publisher, the connection and the database.
 * A configuration error (`ConfigError`) or an invalid registry (`RetentionRegistryError`) throws
 * before anything is opened; nothing here reads a secret except the two adapters that need it.
 * Since FIX-RISK-002 the declared code policies pass through `createDeclaredPolicies` before
 * anything opens (D7), and the Trust & Risk placeholder gauge is sampled beside the workflow
 * health (D19). Since FIX-RISK-004 the scheduler also runs the Trust & Risk effective-date job
 * (D8), which appends through an outbox over the event contracts loaded before anything opens
 * (D10); its settings are the required `policy_effective_date` section (D9).
 */
export async function startWorker(options: WorkerBootstrapOptions): Promise<void> {
  const { config } = loadServerConfig({
    source: options.source,
    sections: [
      databaseSection,
      redisSection,
      outboxDispatchSection,
      workerHealthSection,
      retentionExpirySection,
      policyEffectiveDateSection,
      eventConsumerSection,
      accountDeletionSection,
      organizationInvitationsSection,
      supplyExpirySection,
      optionalStorageSection,
      privacyExportSection,
      privacyExportJobSection,
      fulfillmentMatchingSection,
      accountErasureSection,
      emailProviderSection,
      engagementPromotionalSection,
      workerFixturesSection,
      engagementUnsubscribeSection,
      paymentsSection,
      paymentReportsSection,
      integrationScriptedPartnerSection,
    ],
  });
  // FIX-ENG-006 D-4: refused here, before anything opens, unless none or switched on and complete
  const emailChannel = composeEmailChannel(config.emailProvider, config.runtime.APP_ENV);
  // FIX-ENG-007 D-12: off unless set; test refused in production, live refused until switched on
  const promotionalDelivery = engagementPromotionalModeFrom(
    config.engagement_promotional,
    config.runtime.APP_ENV,
  );
  // FIX-PLAT-011: the non-production fixture composition; off unless set, refused in production
  // (and without promotional delivery `test`) here, before anything opens
  const fixtureMode = workerFixtureModeFrom(
    config.worker_fixtures,
    config.runtime.APP_ENV,
    promotionalDelivery,
  );
  // FIX-ENG-007 D-10: the unsubscribe link's keyring, lifetime and addresses; a malformed key or
  // address is refused here, before anything opens. Absent, no promotional email is handed off
  const unsubscribeLinks = composeUnsubscribeLinks(config.engagement_unsubscribe);
  // FIX-COM-006 Part 2 (P2-D9): the payment provider, refused here before anything opens when
  // PAYMENT_PROVIDER=stripe and the key is missing, malformed or live; `unselected` composes nothing
  const paymentProviders = composeWorkerPayments(config.payments, config.runtime.APP_ENV);
  // FIX-VS-012 Part 2b (OD-W10-03 A): the scripted partner of the integration lane; off unless set,
  // and refused here, before anything opens, in production or without the receiver's secret
  const scriptedPartner = scriptedPartnerSwitchFrom(
    config.integrationScriptedPartner,
    config.runtime.APP_ENV,
  );
  const settings = dispatchSettingsFrom(config.outbox);
  const healthSettings = workerHealthSettingsFrom(config.worker_health);
  const retentionSettings = retentionExpirySettingsFrom(config.retention_expiry);
  const retention = options.retention ?? DEFAULT_WORKER_RETENTION;
  assertWorkerRetention(retention, retentionSettings.maxBatchesPerRun);
  // FIX-RISK-002 D7 (ADR-0010 PE-17): the declared code policies, checked before anything opens
  const declaredPolicies = createDeclaredPolicies(
    // FIX-FUL-002: the Fulfillment definitions join here, not in `policy-definitions.ts`: a module
    // imports at most one domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION)
    options.policyDefinitions ?? [
      ...POLICY_DEFINITIONS,
      ...FULFILLMENT_POLICY_DEFINITIONS,
      ...SUPPLY_POLICY_DEFINITIONS,
      // FIX-SVC-002 review M4: the completion evidence conditions of OD-W5-08
      ...SERVICE_POLICY_DEFINITIONS,
      // FIX-COM-002 D-11, D-12: the fee and refund policies, as fixora-api declares them
      ...COMMERCE_POLICY_DEFINITIONS,
    ],
  );
  // FIX-PLAT-010 D-5: the declared flags, checked before anything opens; only these hold a state
  const flagCatalog = createFlagCatalog(options.flagDefinitions ?? FLAG_DEFINITIONS);
  // FIX-RISK-004 D9, D10: the effective-date job's settings and the outbox it appends through,
  // over the event contracts loaded and validated once, before anything opens
  const policyJobSettings = policyEffectiveDateSettingsFrom(config.policy_effective_date);
  // FIX-ID-004 D13, D16: the runner's settings, and the redelivery horizon below the marker window
  const consumerSettings = eventConsumerSettingsFrom(config.event_consumer);
  assertRedeliveryHorizon(settings, consumerSettings);
  const accountDeletionSettings = accountDeletionSettingsFrom(config.account_deletion);
  // FIX-ID-007 (OD-W3-08): no lifetime in code; the expiry job exists only once the setting does
  const organizationInvitations = organizationInvitationSettingsFrom(
    config.organization_invitations,
  );
  // FIX-SUP-004 D-6: the warning window is OD-SUP-004-01 (decided 2026-11-08: 30 days, set per environment, never in code); unset marks nothing early
  const supplyWarningWindowMs = supplyWarningWindowMsFrom(config.supply_expiry);
  // FIX-FUL-009 D-2: automatic matching is a per-environment switch, off unless set; production refuses it
  const matchingMode = fulfillmentMatchingModeFrom(
    config.fulfillment_matching,
    config.runtime.APP_ENV,
  );
  // FIX-PROD-005: Trust & Risk's half of an account erasure (it decides, it erases nothing); off
  // unless set, and refused in production here, before anything opens
  const erasureDecisions = accountErasureDecisionsFrom(
    config.account_erasure,
    config.runtime.APP_ENV,
  );
  // FIX-ID-006 Part C activation: the privacy export runs only when its settings, its job cadence
  // and the storage keys are all set; any other combination is refused here, by key, before
  // anything opens. All absent keeps today's behaviour (no export consumer, job or cleanup).
  const exportStorageSettings = optionalStorageSettingsFrom(config.storage);
  const exportSettings = privacyExportSettingsFrom(config.privacy_export);
  const exportJobSettings = privacyExportJobSettingsFrom(config.privacy_export_job);
  const exportParts = [
    ['settings', exportSettings],
    ['job', exportJobSettings],
    ['storage', exportStorageSettings],
  ] as const;
  const exportMissing = exportParts.filter(([, value]) => value === undefined).map(([k]) => k);
  if (exportMissing.length > 0 && exportMissing.length < exportParts.length) {
    throw privacyExportIncomplete(exportMissing);
  }
  const privacyExport =
    exportSettings === undefined ||
    exportJobSettings === undefined ||
    exportStorageSettings === undefined
      ? undefined
      : {
          runtime: {
            storage: createPrivacyExportStorage(
              withObjectBytes(
                (options.createObjectStore ?? createR2ObjectStore)({
                  settings: exportStorageSettings,
                }),
              ),
            ),
            ...exportSettings,
          },
          job: exportJobSettings,
        };
  const contracts = loadEventContracts({
    repositoryRoot: options.repositoryRoot ?? defaultRepositoryRoot(),
  });
  const outbox = createOutbox({ contracts });
  const identity = serviceIdentityFrom(config.runtime);
  const logger = createLogger({
    identity,
    sink: options.sink ?? createStdoutSink(),
  });
  const database = (options.createDatabase ?? createDatabase)({
    lockWaitMs: LOCK_WAIT_MS.JOB,
    config: config.database,
    logger,
  });
  // FIX-OBS-002: the Day-1 sink is the log at debug until the owner selects a vendor
  const telemetry = createTelemetry({
    identity,
    exporter: options.telemetryExporter ?? createLogExporter(logger),
  });
  options.onTelemetry?.(telemetry);
  const recordTick = tickRecorder(telemetry);
  // FIX-RISK-010 M-1 (ADR-0011 P1): the pool Trust & Risk's block reader runs on, opened once the
  // migration gate has passed; a consumer or job holding a transaction of `database` never waits on
  // its own pool for the reader's connection
  let decisionDatabase: Database | undefined;
  try {
    try {
      await database.assertSchemas();
      // FIX-DEP-007 D4: never dispatch against a ledger missing a migration this build carries;
      // FIX-DEP-008 D-3: in Production never against a ledger ahead of it either
      await database.awaitMigrations({
        ...MIGRATION_GATE,
        signal: options.signal,
        refuseAhead: config.runtime.APP_ENV === 'production',
      });
      decisionDatabase = (options.createDatabase ?? createDatabase)({
        lockWaitMs: LOCK_WAIT_MS.DECISION,
        config: config.database,
        logger,
        pool: DECISION_POOL_SETTINGS,
      });
    } catch (error) {
      logger.error('fixora-worker failed to start', describeError(error));
      throw error;
    }
    // FIX-PLAT-010 D-4: the PostgreSQL flag source on the decision pool, cached reads, off when the
    // store cannot be read. No consumer or job resolves a flag yet (none is declared); one that gates
    // a code path receives this source
    const flagSource = createPostgresFlagSource({
      database: decisionDatabase,
      catalog: flagCatalog,
    });
    const connection = createQueueConnection({ config: config.redis, logger });
    connection.endOnStop(options.signal); // G-PROD-004-6: a stop never waits for Redis
    try {
      const publisher = createBullmqEventPublisher({
        connection,
        environment: config.runtime.APP_ENV,
        logger,
      });
      const depth = createQueueDepthReader({
        connection,
        environment: config.runtime.APP_ENV,
        logger,
      });
      // G-PROD-005-1: removes finished jobs from every queue, the quiet ones too
      const finishedJobs = createFinishedJobCleaner({
        connection,
        environment: config.runtime.APP_ENV,
        logger,
        ...(options.consumerQueuePrefix === undefined
          ? {}
          : { prefix: options.consumerQueuePrefix }),
      });
      // FIX-COM-004 Part 3 (P3-D11; ADR-0019 PC-11): the `payments` queue the provider sweep's
      // trigger adds to; its errors are logged, never printed raw
      const paymentsQueue = createLoggedQueueFactory(logger)(PAYMENTS_QUEUE, {
        connection: connection.client,
        prefix: options.consumerQueuePrefix ?? queuePrefix(config.runtime.APP_ENV),
      });
      // FIX-OBS-003: workflow health gauges, sampled at the dispatch poll interval whether or not a
      // tick succeeds, so a database outage still records the queue depth and logs the failed read
      const sampler = workflowHealthSampler({
        telemetry,
        readOutbox: () => database.transaction((tx) => readOutboxHealth(tx)),
        // while Redis reconnects a read would only wait in the client's offline queue
        readQueues: () =>
          publisher.isAvailable() ? depth.read() : Promise.reject(new AppError(REDIS_UNAVAILABLE)),
        readTimeoutMs: settings.publishTimeoutMs,
        logger,
      });
      // FIX-RISK-002 D19: the Trust & Risk business-health gauge, on the same interval, one sample
      // at a time; a failed read is logged by the sampler and never stops the worker
      const policyHealth = singleFlightSampler({
        name: 'policy-health',
        run: () => samplePolicyHealth({ database, logger, telemetry }),
        logger,
      });
      // G-ENG-005-3: Engagement's notices waiting for a person (FAILED_FINAL, NEEDS_PERSON), read
      // from its own tables on the same interval (OD-W7-19 option A's second leg); the counts are
      // cumulative until a resolution record exists (G-ENG-005-1), so their rise is the signal
      const sampleEngagementHealth = createEngagementWorkflowHealthSampler({ logger, telemetry });
      const engagementHealth = singleFlightSampler({
        name: 'engagement-health',
        run: () => sampleEngagementHealth(database),
        logger,
      });
      try {
        const dispatcher = createOutboxDispatcher({
          database,
          publisher,
          logger,
          settings,
          markerWindow: CONSUMER_MARKER_WINDOW, // G-PROD-006-2
          onTick: (result) => {
            recordTick(result); // FIX-OBS-002
            options.onTick?.(result);
          },
        });
        // FIX-DATA-007 D8, D9: logs the active and deferred classes it runs (ids only)
        const retentionJob = createRetentionExpiryJob({
          database,
          logger,
          telemetry,
          settings: retentionSettings,
          bindings: retention.bindings,
          registry: retention.registry,
        });
        // FIX-RISK-004 D8 (ADR-0010 PE-16): retires ACTIVE versions whose window has closed
        const policyJob = createPolicyEffectiveDateJob({
          database,
          outbox,
          declared: declaredPolicies,
          logger,
          telemetry,
          settings: policyJobSettings,
        });
        // FIX-ID-004 D8 to D11: the Customer & Identity consumers and AccountDeletionWorkflow
        const customerIdentity = createCustomerIdentityWorker({
          database,
          logger,
          telemetry,
          outbox,
          accountDeletion: accountDeletionSettings,
          ...(organizationInvitations === undefined ? {} : { organizationInvitations }),
          ...(privacyExport === undefined
            ? {}
            : { privacyExport: privacyExport.runtime, privacyExportJob: privacyExport.job }),
          ...(options.customerIdentity?.fixtureDeletionRule === undefined
            ? {}
            : { fixtureDeletionRule: options.customerIdentity.fixtureDeletionRule }),
        });
        // FIX-RISK-006 D-7: the Trust & Risk consumer of SAFETY_ESCALATED; FIX-RISK-010 D-8: of
        // CREDENTIAL_EXPIRED; FIX-RISK-011 D-6: the three Commerce payment consumers that record
        // payment facts and fraud signals (record only, OD-W6-22 option A; no outbox append)
        const trustRisk = createTrustRiskWorker({ logger, telemetry, outbox });
        // FIX-SUP-004 D-7 to D-9: the Supply consumers, the two expiration scans and the eligibility
        // recalculation; the block feed and the requirement set are Trust & Risk's readers on the decision
        // pool (FIX-RISK-010, FIX-RISK-013); the service area stays a fail-closed placeholder until FIX-HOME-006
        const supply = createSupplyWorker({
          database,
          logger,
          telemetry,
          outbox,
          requirements: createRequirementsPort(
            createComplianceRequirementsReader({
              database: decisionDatabase,
              declared: declaredPolicies,
              logger,
              telemetry,
              serviceVersion: identity.service_version,
            }),
          ),
          blocks: createEligibilityBlockPort(
            createEligibilityBlockStateReader({ database: decisionDatabase, logger }),
          ),
          serviceArea: UNKNOWN_SERVICE_AREA,
          expiration: { ...SUPPLY_JOB_SETTINGS.expiration, warningWindowMs: supplyWarningWindowMs },
          recalculation: SUPPLY_JOB_SETTINGS.recalculation,
        });
        // FIX-FUL-004 D-7, D-10 to D-12: the Fulfillment consumers and time-driven jobs. FIX-FUL-009 D-1:
        // the matching jobs run over the SAME composition as the API (the identical module
        // `fulfillment-composition.ts` forwarding to Fulfillment's one assembly), every read on the
        // decision pool (ADR-0011 P1): Supply's facts, Trust & Risk's requirement set, block state and
        // policy facade, Home Intelligence's region check. D-2: whether they run is the switch
        // `FULFILLMENT_MATCHING_ENABLED` (off: both log `deferred`); the consumers and the offer expiry
        // run either way
        const fulfillment = createFulfillmentWorker({
          database,
          logger,
          telemetry,
          outbox,
          ...composeFulfillmentPorts({
            decisionDatabase,
            declared: declaredPolicies,
            logger,
            telemetry,
            serviceVersion: identity.service_version,
          }),
          matching: matchingMode,
          jobs: FULFILLMENT_JOB_SETTINGS,
          retry: FULFILLMENT_RETRY_SETTINGS,
        });
        // FIX-SVC-004 D-7, D-8, D-13: the Service Execution consumers of TECHNICIAN_ASSIGNED and
        // TECHNICIAN_ARRIVED, over the same command runtime as the API with the outbox sink. Their
        // Fulfillment port reads the lookups of a Fulfillment instance on the DECISION pool (a consumer
        // reads them while the runner's transaction is open, ADR-0011 P1), the one mapping the API
        // composes too. No Service Execution job runs in Wave 5 (D-11)
        const decisionFulfillment = composeFulfillmentApplication({
          database: decisionDatabase,
          logger,
          telemetry,
          outbox, // never used: only the lookups of this instance are read
        });
        const serviceExecution = createServiceWorker({
          logger,
          telemetry,
          outbox,
          fulfillment: createServiceFulfillmentPort(decisionFulfillment.lookups),
        });
        // FIX-ENG-004 D-6, D-7, D-9, D-10, D-16: the Engagement consumers and jobs over the same
        // command runtime as the API with the outbox sink; every read of another domain (contact
        // facts, the case owner, the request's requester, the work order's request) runs on the
        // DECISION pool (ADR-0011 P1). The erasure pass is exposed and NEVER scheduled here (D-12;
        // review M-4: the runbook gate, OD-ENG-004-02, then together with Identity's pass)
        const decisionService = composeServiceApplication({
          database: decisionDatabase,
          logger,
          telemetry,
          outbox, // never used: only the lookups of this instance are read
        });
        const caseOwners = createDiagnosisCaseOwnerReader({ database: decisionDatabase });
        const engagement = composeEngagementWorker({
          database,
          decisionDatabase,
          logger,
          telemetry,
          outbox,
          lookups: {
            caseOwner: (id: string) => caseOwners.caseOwner(id),
            requestFacts: decisionFulfillment.lookups.requestFacts,
            homeownerQuestion: decisionFulfillment.lookups.homeownerQuestion,
            workOrderFacts: decisionService.lookups.workOrderFacts,
          },
          ...(emailChannel === undefined ? {} : { emailChannel }),
          promotionalDelivery,
          ...(fixtureMode.on ? { promotionalPolicy: createEngagementPromotionalFixture() } : {}),
          ...(unsubscribeLinks === undefined ? {} : { unsubscribeLinks }),
          // FIX-ENG-007 D-11: the opt-out an unsubscribe link asked for reaches Customer & Identity
          // through its own command, in its own transaction (Engagement never writes `identity`)
          marketingOptOutRecorder: customerIdentity,
        });
        // FIX-INT-004 D-15: the Intelligence consumers (projection, evaluation, withdrawal, erasure)
        // and its two jobs over the worker's outbox; the consent read runs on the DECISION pool and
        // the rebuild replays the outbox in its own transaction. The erasure pass is exposed and
        // NEVER scheduled here (D-13: the runbook gate, with the other domains' passes)
        const intelligence = composeIntelligenceWorker({
          database,
          decisionDatabase,
          logger,
          telemetry,
          outbox,
        });
        // FIX-COM-004 Part 1 (D-7, D-8, D-13): the Commerce consumers and the record-only
        // ReconcilePayments sweep over the worker's outbox; no payment provider is composed
        const commerce = createCommerceWorker({
          database,
          logger,
          telemetry,
          outbox,
          signal: options.signal,
          ...(paymentProviders === undefined ? {} : { providers: paymentProviders }),
          // G-COM-004-1 step 3: whether a job ended, read on the decision pool
          jobEnds: createJobEndPorts({
            serviceExecution: createServiceExecutionFacade({ database: decisionDatabase }),
            requestFacts: decisionFulfillment.lookups.requestFacts,
            assignmentContext: decisionFulfillment.lookups.assignmentContext,
          }),
          // FIX-COM-002 Part 9: the payout evaluation reads the release rule and the payee's block
          // state of Trust & Risk on the decision pool
          payoutEvaluation: {
            decisionDatabase,
            declared: declaredPolicies,
            serviceVersion: identity.service_version,
          },
        });
        // FIX-ID-006 Part C: each contributing domain writes its own section of a requested export
        const exportSection =
          privacyExport === undefined
            ? undefined
            : {
                storage: privacyExport.runtime.storage,
                storageTimeoutMs: privacyExport.runtime.storageTimeoutMs,
                // G-PROD-004-1: whether the export still takes a section, asked of its owner in the
                // writer's own transaction (ADR-0011 S4)
                exportState: customerIdentity.exportSectionState,
              };
        // FIX-ECO-004 (plan D-13, D-18; OD-W10-16 A): the Ecosystem consumers (the held report and the
        // three delivery consumers, which only create deliveries) and the integration lane's six jobs,
        // over the worker's outbox. Signing secrets are read by name only, and only the
        // INTEGRATION_SECRET_* variables are resolvable. Without a partner, a delivery or probe is
        // deferred, never attempted; one is composed only while FIX-VS-012's switch is on (OD-W10-03 A)
        const ecosystem = createEcosystemWorker({
          database,
          outbox,
          logger,
          telemetry,
          secrets: options.source,
          ...(scriptedPartner.on
            ? {
                adapters: [
                  createStandInPartner({
                    environment: config.runtime.APP_ENV,
                    mode: scriptedPartner.mode,
                    transport: options.integrationTransport ?? createSystemTransport(),
                  }),
                ],
              }
            : {}),
        });
        // FIX-GROW-004 Part A (D-5, D-7, D-10, D-13): the Growth consumers (suppression on a
        // person's marketing consent or preference event; the ADR-0017 erasure participant) and its
        // two recipient jobs over the worker's outbox, the ports on the DECISION pool. The erasure
        // pass is exposed and NEVER scheduled here (the runbook gate, as Engagement's)
        const growth = composeGrowthWorker({
          database,
          decisionDatabase,
          declared: declaredPolicies,
          serviceVersion: identity.service_version,
          logger,
          telemetry,
          outbox,
          // FIX-VS-011 F-3: the home of a completed job's request, for the reminder facts
          serviceRequests: { requestFacts: decisionFulfillment.lookups.requestFacts },
          ...(fixtureMode.on ? { fixtures: createGrowthFixtures(fixtureMode.audience) } : {}),
        });
        const eventConsumers = [
          ...customerIdentity.consumers,
          ...(exportSection === undefined
            ? []
            : [
                createHomePrivacyExportConsumer(exportSection),
                createDiagnosisPrivacyExportConsumer(exportSection),
                // FIX-ENG-004 D-11 (OD-ENG-001-02 A): Identity now expects the engagement section
                engagement.privacyExportConsumer(exportSection),
                // FIX-PROD-005 plan section 17: what the person booked, and only the homes
                // they can open now; each fact is asked of its owner in the writer's own transaction
                ...createBookingExportConsumers(exportSection, customerIdentity.openHomes),
              ]),
          ...trustRisk.consumers,
          // FIX-PROD-005: the hold check and the veto window of ACCOUNT_ERASURE_REQUESTED (ADR-0017).
          // In this one list it gets its event route, the redispatch and the redelivery together
          ...(erasureDecisions
            ? [createIdentityDeletionRequestedConsumer({ outbox, logger, telemetry })]
            : []),
          ...supply.consumers,
          ...fulfillment.consumers,
          ...serviceExecution.consumers,
          ...engagement.consumers,
          ...engagement.erasureConsumers,
          // FIX-GROW-004 D-5, D-7: the two contact consumers and the four erasure consumers
          ...growth.consumers,
          ...growth.erasureConsumers,
          // FIX-GROW-004 Part B: the two consumers of Engagement's settling events
          ...growth.sendOutcomeConsumers,
          // FIX-VS-011 (OD-W9-10 A): what followed a reminder, recorded as facts
          ...growth.factConsumers,
          // FIX-INT-004 D-2, D-7 to D-13: derived analytics only; a failure here is recorded per
          // consumer and never reaches a producer's transaction (specification section 17)
          ...intelligence.projectionConsumers,
          ...intelligence.evaluationConsumers,
          ...intelligence.erasureConsumers,
          // G-OPS-001-1 (reporting half; founder round 31): the Operations held report of the
          // ADR-0017 run, one audit row per account intent and generation; it erases nothing
          ...createOperationsWorker().consumers,
          // FIX-OPS-004 Part A1 (plan D-2): the Operations case intake, one consumer per failure
          // signal; each opens or links one case per subject and kind
          ...createOperationsCaseIntake({ outbox, logger, telemetry }).consumers,
          // FIX-OPS-004 Part A2 (plan D-14): the unified timeline projection, one consumer per event
          // type that names a case subject; identifiers only, never authority
          ...createOperationsTimeline().consumers,
          // G-ECO-DEL-1 (reporting half): the Ecosystem held report of the ADR-0017 run, one audit
          // row per account intent and generation; it erases nothing. FIX-ECO-004 section 5: the
          // delivery consumers of the three integration-health events
          ...ecosystem.consumers,
          // FIX-HOME-008 D-15: the completed-work learning projections (home rows only, no port)
          ...createServiceHistoryConsumers(),
          // FIX-COM-004 D-8: the seven Commerce consumers of specification section 10
          ...commerce.consumers,
          // FIX-SVC-008 D-16 (FIX-HOME-008 Part 2): the technician-confirmed equipment facts of
          // PART_INSTALLED version 2, through the Property aggregate's operations and this outbox
          createEquipmentFactConsumer({ outbox, logger, telemetry }),
        ];
        // FIX-PLAT-011 (V-5): a fixture run never runs a Growth or Engagement consumer on an event
        // recorded before the run (the sweep owes them none, and the router skips them when the
        // job is published for another consumer)
        const keepOutBefore: KeepOutBefore | undefined = fixtureMode.on
          ? {
              consumers: new Set(
                [
                  ...engagement.consumers,
                  ...engagement.erasureConsumers,
                  ...growth.consumers,
                  ...growth.erasureConsumers,
                  ...growth.sendOutcomeConsumers,
                  ...growth.factConsumers,
                ].map((c) => c.name),
              ),
              recordedBefore: fixtureMode.watermark,
            }
          : undefined;
        const router = createConsumerRouter({
          ...(keepOutBefore === undefined ? {} : { keepOutBefore }),
          database,
          contracts,
          consumers: eventConsumers,
          logger,
          telemetry,
          statementTimeoutMs: consumerSettings.jobTimeoutMs,
        });
        const consumerRunner = createEventJobWorker({
          connection,
          environment: config.runtime.APP_ENV,
          logger,
          settings: consumerSettings,
          process: (job) => router.process(job),
          onExhausted: (job, error) => router.onExhausted(job, error),
          ...(options.consumerQueuePrefix === undefined
            ? {}
            : { prefix: options.consumerQueuePrefix }),
        });
        // FIX-COM-004 Part 3 (P3-D11): the runner of the `payments` queue, one sweep at a time
        const paymentsRunner = createEventJobWorker({
          connection,
          environment: config.runtime.APP_ENV,
          logger,
          settings: PAYMENTS_RUNNER_SETTINGS,
          queue: PAYMENTS_QUEUE,
          process: (job) => commerce.paymentsRunner.process(job),
          onExhausted: (job, error) => commerce.paymentsRunner.onExhausted(job, error),
          ...(options.consumerQueuePrefix === undefined
            ? {}
            : { prefix: options.consumerQueuePrefix }),
        });
        // FIX-EVT-003B: redispatches a published event whose job Redis lost; rows older than the
        // marker window less the redelivery horizon are recorded for an operator, never resent
        const redispatchJob = createRedispatchJob({
          database,
          publisher,
          consumers: eventConsumers,
          remoteDeliveries: REMOTE_DELIVERIES,
          logger,
          telemetry,
          settings: EVENT_REDISPATCH_SETTINGS,
          maxAgeMs: MARKER_WINDOW_MS - redeliveryHorizonMs(settings, consumerSettings),
          ...(keepOutBefore === undefined ? {} : { keepOutBefore }),
        });
        // G-PLAT-EVT-REDELIVER-1 (plan D-4): delivers an operator's requested event to the one named
        // consumer only, in this process, through the router; never publishes, never re-marks
        // review M-2: the run bound and lease cover at least one consumer timeout
        const redeliverySettings = redeliverySettingsFor(consumerSettings.jobTimeoutMs);
        const redeliveryJob = createRedeliveryJob({
          database,
          router,
          consumers: eventConsumers,
          remoteDeliveries: REMOTE_DELIVERIES,
          logger,
          telemetry,
          settings: redeliverySettings,
          markerWindow: CONSUMER_MARKER_WINDOW,
        });
        // the one list of scheduled jobs: the scheduler runs it and the start-up line names it
        const scheduledJobs = [
          retentionJob,
          policyJob,
          // FIX-RISK-009 D-12: ClaimSLAMonitor reports the claims waiting in each state; no target,
          // writes nothing (OD-W6-16)
          createClaimSlaMonitorJob({ database, logger }),
          // FIX-PROD-005: the late hold check and the re-open. No erasure pass is scheduled with it:
          // the four passes go in together, after OD-ENG-004-02 (docs/runbooks/account-erasure.md)
          ...(erasureDecisions
            ? [createDeletionSweepJob({ database, outbox, logger, telemetry })]
            : []),
          customerIdentity.accountDeletionJob,
          ...(customerIdentity.organizationInvitationExpiryJob === undefined
            ? []
            : [customerIdentity.organizationInvitationExpiryJob]),
          // FIX-ID-006 Part C: the assembly and, with it, the cleanup of expired, failed and
          // erased exports' objects (the runbook makes the cleanup part of activation)
          ...(privacyExport === undefined ||
          customerIdentity.privacyExportPreparationJob === undefined
            ? []
            : [
                customerIdentity.privacyExportPreparationJob,
                createExportCleanupJob({
                  settings: privacyExport.job,
                  logger,
                  runPass: customerIdentity.runExportObjectCleanupPass,
                }),
              ]),
          supply.credentialExpirationScan,
          supply.insuranceExpirationScan,
          supply.eligibilityRecalculationJob,
          fulfillment.expireJobOffers,
          fulfillment.matchServiceRequest,
          fulfillment.dispatchRetry,
          fulfillment.unfulfilledRequestEscalation,
          // FIX-ENG-004 D-9, D-10: the first in-app send (and the stale-SENT check), and the retry
          engagement.sendNotificationJob,
          engagement.retryDeliveryJob,
          // FIX-ENG-007 D-11: forwards each unsubscribe link's opt-out to Customer & Identity
          engagement.marketingOptOutForwardJob,
          // FIX-GROW-004 D-10: EvaluateCampaignAudience and ProcessCampaignRecipients
          growth.evaluateCampaignAudienceJob,
          growth.processCampaignRecipientsJob,
          // FIX-INT-004 D-4 to D-6: metric values for closed periods, and the build or rebuild
          intelligence.computeMetricsJob,
          intelligence.rebuildProjectionJob,
          // FIX-COM-004 D-7: ReconcilePayments part 1 (record-only; never calls a provider)
          commerce.reconcilePaymentsJob,
          // G-PROD-006-4: the records of failing browser sign-ins, which `fixora-api` opens
          createBrowserSignInClosingJob({ database, logger }),
          // G-PROD-006-5: monitoring of incoming payment reports, only with a provider
          ...(paymentProviders === undefined
            ? []
            : [
                createPaymentReportArrivalJob({
                  database,
                  logger,
                  provider: paymentProviders.provider,
                  operations: STRIPE_REPORTED_OPERATIONS,
                  retryMs: STRIPE_REPORT_RETRY_MS,
                  waitMinutes: config.payment_reports.PAYMENT_REPORT_WAIT_MINUTES,
                }),
              ]),
          // FIX-COM-004 Part 3 (P3-D11): one `payments` queue job per slot for the provider sweep
          commerce.reconcileProviderFactsTrigger(async (name, jobId) => {
            await paymentsQueue.add(name, {}, { jobId });
          }),
          redispatchJob,
          redeliveryJob,
          // G-PROD-005-1: a finished job, with the account id in its event, is gone within 30 days
          createFinishedJobCleanupJob({
            cleaner: finishedJobs,
            isAvailable: () => publisher.isAvailable(),
            logger,
          }),
        ];
        const scheduler = createScheduler({
          database,
          logger,
          telemetry,
          jobs: scheduledJobs,
        });
        // FIX-ECO-004 D-13 (OD-W10-16 A): the integration lane, a scheduler of its own that runs only
        // the Ecosystem jobs, so a slow or failing partner never delays a core job or a consumer
        const integrationLane = createScheduler({
          database,
          logger,
          telemetry,
          jobs: ecosystem.integrationJobs,
        });
        if (fixtureMode.on) {
          // FIX-PLAT-011: the run record shows every fixture; names and instants only, no identity
          logger.warn('fixora-worker started with the FIXTURE composition (not the product)', {
            fixtures: fixtureList(),
            fixture_watermark: fixtureMode.watermark.toISOString(),
            fixture_regions: fixtureMode.audience.size,
          });
        }
        if (scriptedPartner.on) {
          logger.warn('fixora-worker started with the SCRIPTED PARTNER (not the product)', {
            scripted_partner: scriptedPartner.mode,
          });
        }
        logger.info('fixora-worker started: outbox dispatcher running', {
          poll_interval_ms: settings.pollIntervalMs,
          batch_size: settings.batchSize,
          max_attempts: settings.maxAttempts,
          backoff_base_ms: settings.backoffBaseMs,
          backoff_max_ms: settings.backoffMaxMs,
          publish_timeout_ms: settings.publishTimeoutMs,
          declared_policies: declaredPolicies.names.length, // FIX-RISK-002 D7
          declared_flags: flagCatalog.flags.length, // FIX-PLAT-010 D-5
          flag_source: flagSource.name, // FIX-PLAT-010 D-4
          fulfillment_matching: matchingMode.wired, // FIX-FUL-009 D-2: the switch, at every start
          account_erasure_decisions: erasureDecisions, // FIX-PROD-005: the switch, at every start
          promotional_delivery: promotionalDelivery, // FIX-ENG-007 D-12
          fixture_composition: fixtureMode.on, // FIX-PLAT-011: the switch, at every start
        });
        logger.info('fixora-worker consumer runner running', {
          consumers: Object.values(router.routes).flat(),
          concurrency: consumerSettings.concurrency,
          max_attempts: consumerSettings.maxAttempts,
          backoff_base_ms: consumerSettings.backoffBaseMs,
          backoff_max_ms: consumerSettings.backoffMaxMs,
          job_timeout_ms: consumerSettings.jobTimeoutMs,
        });
        let running = true;
        let loopFailed = false;
        let health: WorkerHealthServer | undefined;
        sampler.sample();
        policyHealth.sample();
        engagementHealth.sample();
        const sampling = setInterval(() => {
          sampler.sample();
          policyHealth.sample(); // FIX-RISK-002 D19
          engagementHealth.sample(); // G-ENG-005-3
        }, settings.pollIntervalMs);
        try {
          if (healthSettings !== undefined) {
            // private only (Deployment Manifest section 11): never published by the platform
            health = await startWorkerHealthServer({
              port: healthSettings.port,
              checkTimeoutMs: healthSettings.checkTimeoutMs,
              alive: () => running && !loopFailed,
              // single-flight: neither probe observes its abort, so at most one runs at a time
              checks: [
                singleFlight({ name: 'database', run: () => database.ping() }),
                singleFlight({
                  name: 'redis',
                  run: () => connection.client.ping().then(() => undefined),
                }),
              ],
              logger,
            });
            logger.info('fixora-worker health listener started', { health_port: health.port });
            options.onHealthListening?.(health.port);
          }
          logger.info('fixora-worker scheduler running', {
            jobs: scheduledJobs.map((job) => job.name),
            interval_ms: retentionSettings.intervalMs,
            run_bound_ms: retentionSettings.runBoundMs,
            policy_interval_ms: policyJobSettings.intervalMs, // FIX-RISK-004 D9
            policy_run_bound_ms: policyJobSettings.runBoundMs,
            // G-PLAT-EVT-REDELIVER-1 re-review m-d: derived from EVENT_CONSUMER_JOB_TIMEOUT_MS
            redelivery_interval_ms: redeliverySettings.intervalMs,
            redelivery_run_bound_ms: redeliverySettings.runBoundMs,
          });
          logger.info('fixora-worker integration lane running', {
            jobs: ecosystem.integrationJobs.map((job) => job.name),
            integrations_in_parallel: ECOSYSTEM_JOB_SETTINGS.integrationsInParallel,
            per_integration_concurrency: ECOSYSTEM_JOB_SETTINGS.perIntegrationConcurrency,
          });
          // FIX-DATA-007 D8: side by side; neither loop's failure stops the other, and both must
          // end (the scheduler after releasing its lease) before any handle closes
          await runSideBySide(
            [
              {
                name: 'outbox-dispatcher',
                run: () => dispatcher.run(options.signal, settings.pollIntervalMs),
              },
              { name: 'scheduler', run: () => scheduler.run(options.signal) },
              // FIX-ECO-004 D-13: the Ecosystem integration lane beside the core scheduler
              { name: 'integration-lane', run: () => integrationLane.run(options.signal) },
              // FIX-ID-004 D8: Redis loss pauses it (BullMQ reconnects); readiness reports Redis
              { name: 'consumer-runner', run: () => consumerRunner.run(options.signal) },
              // FIX-COM-004 Part 3 (P3-D11; ADR-0019 PC-11): the provider sweep's queue
              { name: 'payments-runner', run: () => paymentsRunner.run(options.signal) },
            ],
            (name, error) => {
              loopFailed = true;
              logger.error('fixora-worker loop stopped; the other keeps running until the signal', {
                loop: name,
                ...describeError(error),
              });
            },
          );
        } finally {
          running = false;
          clearInterval(sampling);
          await health?.close();
        }
      } finally {
        await sampler.drain(); // a sample still reading must finish before its handles close
        await policyHealth.drain();
        await engagementHealth.drain();
        await depth.close();
        await finishedJobs.close();
        await paymentsQueue.close();
        await publisher.close();
      }
    } finally {
      await connection.close();
    }
  } finally {
    try {
      await decisionDatabase?.close();
    } finally {
      await database.close();
    }
    logger.info('fixora-worker stopped');
  }
}
