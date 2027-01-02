/**
 * Test support of the FIX-ID-002 API integration suites (decisions D3, D4, D10, D13 and D15): the
 * real pipeline (`createApiServer`) over the real PostgreSQL named by `DATABASE_URL` with every
 * bundled migration, the composed identity routes, the fake authentication provider of
 * `@fixora/platform-auth/testing` with a pool of tokens, and an authoriser a suite switches per test
 * (a `createFakeAuthorizer` with the grants the test names, the AC-09 reading authoriser, or one
 * that is unavailable). Writes are recorded per transaction (`recordTransactionWrites`) so a suite
 * can assert ADR-0011 T1 on what an HTTP request committed, and a fault hook lets a suite stall or
 * fail a request's transaction. Every response a suite reads through `call` is checked against the
 * operation's schema in `contracts/api/openapi.yaml`, and an error's code against the operation's
 * published `x-fixora-error-codes`. Test-only: excluded from the build.
 */
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type CustomerIdentityApplication,
  type PrivacyExportRuntime,
  type SystemActorsOverride,
  createCustomerIdentityApplication,
} from '@fixora/domain-customer-identity/application';
import {
  type HomeIntelligenceApplication,
  type SystemActorsOverride as HomeSystemActorsOverride,
  type WaitlistConsentPort,
  type WaitlistConsentStatus,
  createHomeIntelligenceApplication,
} from '@fixora/domain-home-intelligence/application';
import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { createHomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import {
  type DeclaredPolicies,
  TECHNICIAN_COMPLIANCE_POLICY_NAME,
  createComplianceRequirementsReader,
  createDeclaredPolicies,
  createEligibilityBlockStateReader,
  createOpenClaimStateReader,
  createTrustRiskFacade,
} from '@fixora/domain-trust-risk';
import {
  type TrustRiskApplication,
  createTrustRiskApplication,
} from '@fixora/domain-trust-risk/application';
import { type ApiContract, loadApiContract } from '@fixora/platform-api-contract';
import { assertResponseMatchesSchema } from '@fixora/platform-api-contract/testing';
import type {
  AuthenticationFacts,
  AuthorizationDecision,
  AuthorizationRequest,
  Authorizer,
} from '@fixora/platform-auth';
import {
  type FakeAuthenticationProvider,
  type FakeAuthorizationGrant,
  createFakeAuthenticationProvider,
  createFakeAuthorizer,
} from '@fixora/platform-auth/testing';
import { type AppEnvironment, SecretValue } from '@fixora/platform-config';
import {
  DECISION_POOL_SETTINGS,
  type Database,
  type DatabasePoolSettings,
  type QueryParam,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  loadEventContracts,
} from '@fixora/platform-events';
import type { FlagDefinition } from '@fixora/platform-feature-flags';
import { CONSUMER_MARKER_WINDOW } from '@fixora/platform-idempotency';
import { createOutbox } from '@fixora/platform-outbox';
import {
  type MemorySink,
  NOOP_TELEMETRY,
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';

import { composeCustomerIdentity } from '../composition/customer-identity.js';
import { composeGrowthPorts } from '../composition/growth.js';
import { createIncidentWorkOrderReader } from '../composition/incident-work-order.js';
import { createBlockSubjectReader } from '../composition/block-subject.js';
import { createHoldSubjectReader } from '../composition/hold-subject.js';
import { composeOverrideScope } from '../composition/override-scope.js';
import {
  createEligibilityBlockAdapter,
  createRequirementsAdapter,
  createStepGateAdapter,
} from '../composition/supply.js';
import { composeTechnicianBrief } from '../composition/technician-brief.js';
import { composeServiceHistoryText } from '../composition/service-history.js';
import { composeWorkOrderEquipment } from '../composition/work-order-equipment.js';
import {
  createDiagnosisBookingReader,
  createDiagnosisPropertyAccessAdapter,
  createTradeCatalogAdapter,
  createMediaConsentAdapter,
} from '../composition/diagnosis.js';
import { createBookingAreaReader } from '../composition/booking-area.js';
import { readBookingCase } from '../composition/diagnosis-booking.js';
import {
  SERVICE_DECIDED_VALUE_POLICIES,
  createServiceFulfillmentAdapter,
  createServicePolicyAdapter,
  minimumPriceAlert,
  createServicePropertyAccessAdapter,
  createServiceTechnicianAdapter,
  createServiceTradeAdapter,
} from '../composition/service-execution.js';
import { watchProviderReads } from '../composition/provider-read-alert.js';
import {
  createServiceExecutionVisitWork,
  createServiceExecutionWorkOrderCounts,
} from '@fixora/domain-service-execution';
import { composeOrganizationConfirmation } from '../composition/organization.js';
import { composeContractorJobReport } from '../composition/contractor-job-report.js';
import { composeBusinessSettingRoutes } from '../composition/business-settings.js';
import { composeFeatureFlagRoutes, composeFlagCatalog } from '../composition/feature-flags.js';
import { composeIntelligenceRoutes } from '../composition/intelligence.js';
import { composeIntelligenceApplication } from '@fixora/domain-intelligence/application';
import { createEventRedeliveries } from '../composition/event-redeliveries.js';
import { createPlatformRecordReads } from '../composition/platform-records.js';
import type { RateLimiter } from '@fixora/platform-security';
import type {
  LabelReadingComposition,
  TradeCatalogPort,
} from '@fixora/domain-diagnosis-ai/application';
import { composeWorkOrderLabels } from '../composition/label-reading.js';
import type { SoleHolderQuery } from '../composition/trust-risk.js';
import { createWaitlistConsentAdapter } from '../composition/waitlist-consent.js';
import {
  composeEngagementApplication,
  createEngagementContactFactsAdapter,
} from '../composition/engagement.js';
import type { ActorResolver } from '../http/actor.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import type { FulfillmentRoutesOptions } from '../routes/fulfillment.js';
import { apiRoutes } from '../routes/index.js';
import { diagnosisRoutesForTests } from './diagnosis-api.js';
import {
  type CandidatePoolPort,
  type FulfillmentPolicyPort,
  type ServiceAddressPort,
  composeFulfillmentApplication,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  activeTechnicianIdsOf,
  composeFulfillmentPorts,
  createRegionTimeZoneAdapter,
  createTechnicianIdentityAdapter,
} from '../composition/fulfillment.js';
import { createServiceAddressAdapter } from '../composition/customer-disclosure.js';
import { createAreaTechniciansAdapter } from '../composition/area-technicians.js';
import { createJobPartiesAdapter } from '../composition/end-visit.js';
import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import {
  createServiceExecutionCompletedWork,
  createServiceExecutionJobRecords,
  createServiceExecutionFacade,
} from '@fixora/domain-service-execution';
import {
  type ServiceApplicationDeps,
  TECHNICIAN_WORK_ORDER_RECORD,
  composeServiceApplication,
} from '@fixora/domain-service-execution/application';
import type {
  DeliveryDrillSettings,
  EngagementApplication,
  UnsubscribeLinks,
} from '@fixora/domain-engagement/application';
import {
  type EcosystemApplication,
  type EcosystemApplicationDeps,
  composeEcosystemApplication,
} from '@fixora/domain-ecosystem/application';
import {
  ESCALATION_REASONS,
  type ManualActionPort,
  type ManualActionPorts,
  composeOperationsApplication,
} from '@fixora/domain-operations/application';
import { type GrowthPorts, composeGrowthApplication } from '@fixora/domain-growth/application';
import { MANUAL_ACTION_REASONS, createManualActionPorts } from '../bootstrap.js';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';
import {
  COMMERCE_DECIDED_VALUE_POLICIES,
  composeCommerceApplication,
  createApprovedScopeAdapter,
  createCommercePolicyAdapter,
  createOrganizationMembershipAdapter,
  createPaymentPartiesAdapter,
  createStaffStandingAdapter,
  createPayeeCompanyAdapter,
  createPayoutRiskAdapter,
  createTechnicianWorkAdapter,
  createWorkOrderClaimsAdapter,
  createWorkRecordsAdapter,
} from '../composition/commerce.js';
import { sampleMinimumPricePolicy } from './minimum-price.js';
import { supplyRoutesForTests } from './supply-api.js';
import { createLocalStatusNotifier } from '@fixora/platform-realtime';
import type { ObjectStore } from '@fixora/platform-storage';
import type { StreamSettings } from '../http/stream.js';

const IDENTITY = Object.freeze({
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development' as const,
});
const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

/** The fake provider's label: every identity of these suites is `{ provider: 'fake', subject }`. */
export const PROVIDER = 'fake';

/**
 * A test system actor registered only in the suites' registry (D10), never in `SYSTEM_ACTORS`.
 * Since FIX-ID-005 (D8) the registry is the production one plus the two fixtures, at the production
 * version, so the registration actor `customer-identity.registration` validates under it.
 */
export const TEST_SYSTEM_ACTOR_ID = '8b0f9e1a-8a07-47f8-9e8d-167c19a0a08d';
/** A registered test system actor that no operation names (FIX-HOME-006 AC-07). */
export const TEST_UNNAMED_SYSTEM_ACTOR_ID = '5e2f6c41-3d0b-4a8e-9c71-2b6d0f4a9e13';
const TEST_REGISTRY: SystemActorRegistry = Object.freeze({
  version: SYSTEM_ACTORS.version,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'fixture-api-identity-system',
      actor_id: TEST_SYSTEM_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-ID-002',
      since: 1,
      description: 'A test-only system actor of the FIX-ID-002 API suites.',
    }),
    Object.freeze({
      key: 'fixture-api-unnamed-system',
      actor_id: TEST_UNNAMED_SYSTEM_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-HOME-006',
      since: 1,
      description: 'A test-only system actor no operation names (FIX-HOME-006 AC-07).',
    }),
  ]),
});
/** FIX-HOME-006 D10: the test actor may remove a user's waitlist entries; the unnamed one may not. */
const TEST_HOME_SYSTEM_ACTORS: HomeSystemActorsOverride = Object.freeze({
  registry: TEST_REGISTRY,
  keys: Object.freeze({
    RemoveUserWaitlistEntries: Object.freeze(['fixture-api-identity-system']),
  }),
});
const TEST_SYSTEM_ACTORS: SystemActorsOverride = Object.freeze({
  registry: TEST_REGISTRY,
  keys: Object.freeze({
    VerifyUser: Object.freeze(['fixture-api-identity-system']),
    GrantPropertyAccess: Object.freeze(['fixture-api-identity-system']),
  }),
});

export function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-ID-002 API suites fail closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

/** An authoriser whose implementation a test replaces; it denies until one is set. */
export interface SwitchableAuthorizer extends Authorizer {
  use(authorizer: Authorizer): void;
  /** A fresh `createFakeAuthorizer` allowing exactly these grants (and nothing else). */
  allow(grants: readonly FakeAuthorizationGrant[]): void;
  /** Every request rejects with `error`: the authoriser-unavailable path. */
  fail(error: Error): void;
  /**
   * The real Customer & Identity `Authorizer` (FIX-ID-005 D15) over the suite's database, composed
   * exactly as production composes it; it stays in use until `use` or `allow` replaces it.
   */
  useReal(): void;
  /** Whether the real authoriser is in use. */
  readonly real: boolean;
  readonly decisions: number;
  /** Every request the pipeline asked it to decide, in order (FIX-SUP-002: which organization was used). */
  readonly requests: readonly AuthorizationRequest[];
}

function createSwitchableAuthorizer(realAuthorizer: Authorizer): SwitchableAuthorizer {
  let current: Authorizer | undefined;
  let failure: Error | undefined;
  let decisions = 0;
  const requests: AuthorizationRequest[] = [];
  return {
    name: 'switchable-test-authorizer',
    requests,
    get decisions() {
      return decisions;
    },
    get real() {
      return current === realAuthorizer;
    },
    useReal() {
      failure = undefined;
      current = realAuthorizer;
    },
    decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      decisions += 1;
      requests.push(request);
      if (failure !== undefined) return Promise.reject(failure);
      return current === undefined ? Promise.resolve(DENY) : current.decide(request);
    },
    use(authorizer: Authorizer) {
      failure = undefined;
      current = authorizer;
    },
    allow(grants: readonly FakeAuthorizationGrant[]) {
      failure = undefined;
      current = createFakeAuthorizer({ grants });
    },
    fail(error: Error) {
      failure = error;
    },
  };
}

/** Runs before each statement of a request transaction; may stall or throw. */
export type StatementHook = (sql: string) => Promise<void> | void;

/**
 * The database the server and the application use: the recording database, with a switch that
 * refuses every new transaction (database unavailable), a statement hook, and a hook run after the
 * request's work and before its commit (a failure after the audit write).
 */
export interface FaultableDatabase extends Database {
  unavailable(error: Error | undefined): void;
  onStatement(hook: StatementHook | undefined): void;
  beforeCommit(hook: (() => void) | undefined): void;
}

function createFaultableDatabase(recording: RecordingDatabase): FaultableDatabase {
  let refusal: Error | undefined;
  let statementHook: StatementHook | undefined;
  let commitHook: (() => void) | undefined;
  return {
    ping: () => recording.ping(),
    provisionSchemas: () => recording.provisionSchemas(),
    verifySchemas: () => recording.verifySchemas(),
    assertSchemas: () => recording.assertSchemas(),
    awaitMigrations: (options) => recording.awaitMigrations(options),
    close: () => recording.close(),
    transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      if (refusal !== undefined) return Promise.reject(refusal);
      const hook = statementHook;
      const commit = commitHook;
      return recording.transaction(async (tx) => {
        const wrapped: Transaction =
          hook === undefined
            ? tx
            : {
                query: async (sql: string, params?: readonly QueryParam[]) => {
                  await hook(sql);
                  return tx.query(sql, params);
                },
              };
        const value = await fn(wrapped);
        commit?.();
        return value;
      });
    },
    unavailable(error: Error | undefined) {
      refusal = error;
    },
    onStatement(hook: StatementHook | undefined) {
      statementHook = hook;
    },
    beforeCommit(hook: (() => void) | undefined) {
      commitHook = hook;
    },
  };
}

/** A principal of the fake provider: its bearer token and its verified identity. */
export interface Principal {
  readonly token: string;
  readonly subject: string;
}

export interface CallInput {
  readonly operationId: string;
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly path: string;
  readonly principal?: Principal;
  /** The `Idempotency-Key`; a fresh one when omitted on a mutation, none when `null`. */
  readonly key?: string | null;
  readonly body?: unknown;
  /** FIX-VS-001: the `x-correlation-id` the caller sends (a client's own); the pipeline mints one when omitted. */
  readonly correlationId?: string;
}

export interface CallResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly headers: Headers;
  readonly data: Record<string, unknown>;
  readonly code: string | undefined;
}

export interface IdentityApi {
  readonly base: string;
  /** The real handle, for fixtures and counts. */
  readonly database: Database;
  readonly admin: DatabaseTestAdmin;
  readonly recording: RecordingDatabase;
  readonly faults: FaultableDatabase;
  readonly application: CustomerIdentityApplication;
  /** The Home Intelligence application the home routes run (FIX-HOME-002). */
  readonly home: HomeIntelligenceApplication;
  /** The decision pool (FIX-HOME-006 D7): the consent port's facade reads here. */
  readonly decision: Database;
  /**
   * The waitlist-consent port the home application uses (FIX-HOME-006 D8): the real adapter over
   * the Customer & Identity facade on the decision pool unless a suite passed its own; it counts
   * reads and can be made to fail.
   */
  readonly consent: WaitlistConsentPort & {
    readonly reads: number;
    fail(error: Error | undefined): void;
  };
  /** FIX-DIAG-002: the Diagnosis & AI routes' application, port fakes and object store. */
  readonly diagnosis: ReturnType<typeof diagnosisRoutesForTests>;
  /**
   * FIX-ENG-002: the real Engagement application the inbox routes run, its contact-facts port the
   * real adapter over the Customer & Identity facade on the decision pool, counted and switchable to
   * a failure (the port's rejection, as the pool's acquire timeout gives it).
   */
  readonly engagement: {
    readonly application: EngagementApplication;
    readonly contactFacts: { readonly reads: number; fail(error: Error | undefined): void };
  };
  /** FIX-ECO-002: the Ecosystem application the staff routes run (the suite's ports, if any). */
  readonly ecosystem: { readonly application: EcosystemApplication };
  /**
   * FIX-VS-008 Part 1 (plan D-2): the Service Execution application the routes run, so a suite can
   * run a staff command no route reaches yet (`RecordServiceOutcome`: OD-SVC-002-03 placeholder B)
   * as its own staff actor, over the same outbox. Test-only; no deployable exposes it.
   */
  readonly serviceExecution: {
    readonly application: ReturnType<typeof composeServiceApplication>;
  };
  /**
   * FIX-COM-002: the Commerce application the routes run, when the suite composes one, so a suite can
   * run the consumer and the job that create a payout (no route does). Test-only.
   */
  readonly commerce:
    { readonly application: ReturnType<typeof composeCommerceApplication> } | undefined;
  /**
   * FIX-CON-009: the job report's three owner reads, as the bootstrap composes them; `fail` makes
   * one of them reject while set (`undefined`: the real read), for the no-partial-report rule.
   */
  readonly jobReport: {
    fail(source: 'supply' | 'fulfillment' | 'service', error: Error | undefined): void;
  };
  /** FIX-SUP-002: the Marketplace Supply routes' application, port controls and object store. */
  readonly supply: ReturnType<typeof supplyRoutesForTests>;
  /** FIX-FUL-006 review M1: the zone source of the booking fails while set (`undefined`: the real one). */
  readonly zones: { fail(error: Error | undefined): void };
  /** FIX-VS-004: the real Fulfillment ports (policy, candidate pool) when `fulfillmentReal` was set. */
  readonly fulfillmentPorts:
    | {
        readonly policy: FulfillmentPolicyPort;
        readonly pool: CandidatePoolPort;
        readonly clock?: () => Date;
      }
    | undefined;
  /** FIX-RISK-005: the Trust & Risk application the authoring routes run. */
  readonly risk: TrustRiskApplication;
  /** FIX-RISK-005: the declared policies the Trust & Risk application was given. */
  readonly declared: DeclaredPolicies;
  /**
   * FIX-RISK-005 D3: the geography lookup the create route reads, the real Home Intelligence facade
   * on the decision pool unless replaced; it counts reads and can fail or answer a fixed value.
   */
  readonly geography: {
    readonly reads: number;
    fail(error: Error | undefined): void;
    answer(value: unknown): void;
    real(): void;
  };
  /**
   * FIX-RISK-005 D4: the switchable sole-holder double the approve route reads; it answers `false`
   * (the bootstrap's `REFUSING_SOLE_HOLDER_QUERY`) until a test sets it.
   */
  readonly soleHolder: {
    readonly reads: readonly { readonly userId: string; readonly permissionKey: string }[];
    answer(value: unknown): void;
    fail(error: Error | undefined): void;
    /** Reads the real Customer & Identity facade query on the decision pool (production's). */
    real(): void;
  };
  /**
   * FIX-RISK-012 D-7: the override route's independence scope, the real composition over the block
   * read, the Supply facade and the Customer & Identity memberships on the decision pool; it counts
   * reads and its membership read can be made to fail.
   */
  readonly overrideScope: {
    readonly reads: number;
    failMemberships(error: Error | undefined): void;
  };
  /**
   * FIX-OPS-005 D-9: the Operations manual-action ports the routes run. `override` replaces one
   * kind's port while set (`undefined`: the composed one, real by default); every call is counted.
   */
  readonly operationsPorts: {
    readonly calls: number;
    override(kind: string, port: ManualActionPort | undefined): void;
  };
  /**
   * FIX-RISK-007 D-7: the incident route's work order read, the real composition over Service
   * Execution's facade on the decision pool; it counts reads and can be made to fail.
   */
  readonly incidentWorkOrder: {
    readonly reads: number;
    fail(error: Error | undefined): void;
  };
  /**
   * FIX-RISK-014 D-4: the block create route's subject read, the real composition over Supply's
   * facade on the decision pool; it counts reads and can be made to fail.
   */
  readonly blockSubject: {
    readonly reads: number;
    fail(error: Error | undefined): void;
  };
  /** FIX-RISK-005: the place-hold route's subject read over the real facades; it can be made to fail. */
  readonly holdSubject: { fail(error: Error | undefined): void };
  /**
   * FIX-ID-007: the organization confirmation the organization routes call; the real Supply facade
   * on the decision pool unless a test makes it fail. It counts reads.
   */
  readonly organizations: {
    readonly reads: readonly string[];
    fail(error: Error | undefined): void;
  };
  readonly authorizer: SwitchableAuthorizer;
  readonly provider: FakeAuthenticationProvider;
  readonly resolver: ActorResolver & { fail(error: Error | undefined): void };
  readonly sink: MemorySink;
  /** Every telemetry record the Home Intelligence application emitted (FIX-HOME-006 R2: gauges). */
  readonly metrics: readonly TelemetryRecord[];
  /** Every telemetry record the identity composition emitted (FIX-ID-005 D14: the authoriser). */
  readonly identityMetrics: readonly TelemetryRecord[];
  readonly contract: ApiContract;
  /** An unused principal of the pool. */
  principal(): Principal;
  /** A token the provider answers as expired. */
  readonly expiredToken: string;
  call(input: CallInput): Promise<CallResult>;
  close(): Promise<void>;
}

const POOL = 120;

export interface StartIdentityApiOptions {
  /**
   * FIX-PROD-004: the database URL of the API's two pools, for example an outage proxy in front of
   * the test database; `DATABASE_URL` when absent.
   */
  readonly databaseUrl?: string;
  /** FIX-DIAG-013: a fake label reader and its limits; absent, "not available", as every deployable. */
  readonly labelReading?: LabelReadingComposition;
  /**
   * FIX-VS-013: Diagnosis reads the media consents a person gave through the account routes, by the
   * bootstrap's own adapter; absent, a fake whose consents a test sets by hand.
   */
  readonly diagnosisRealConsent?: boolean;
  /** FIX-OPSW-005 AC-18: the Diagnosis application with its release gates on; the alpha when absent. */
  readonly diagnosisRelease?: boolean;
  /** FIX-OPSW-005 AC-18: Supply's trades as a test scripts them; the real adapter when absent. */
  readonly diagnosisTradeCatalog?: TradeCatalogPort;
  /** FIX-OPSW-005 AC-18: Diagnosis without an object store, as a deployment that has none. */
  readonly diagnosisWithoutStore?: boolean;
  /** FIX-DIAG-013: needed with a label reader, whose routes are counted. */
  readonly rateLimiter?: RateLimiter;
  /** FIX-PLAT-010: the flags the harness declares; none by default, as `FLAG_DEFINITIONS`. */
  readonly flagDefinitions?: readonly FlagDefinition[];
  /** FIX-OPS-002 D-13: the escalation reasons a suite composes; none by default (OD-OPS-002-01). */
  readonly operationsEscalationReasons?: readonly string[];
  /**
   * FIX-INT-002 (OD-W9-15): the minimum group size a suite composes to prove the boundary, for
   * people and for event counts alike; absent, the bootstrap's composition (10 for both).
   */
  readonly intelligenceMinimumGroupSize?: number;
  /**
   * FIX-OPS-002 Part 2: the Operations manual-action ports; the real adapters over the harness's
   * Fulfillment and Service Execution applications by default, as the bootstrap.
   */
  readonly operationsManualActionPorts?: ManualActionPorts;
  /** FIX-OPS-005 D-9: the manual-action port timeout; the bootstrap's 10 seconds when absent. */
  readonly operationsManualActionPortTimeoutMs?: number;
  /**
   * FIX-GROW-002: the Growth ports; the real adapters over the harness's Customer & Identity,
   * Home Intelligence and Trust & Risk on the decision pool by default, as the bootstrap.
   */
  readonly growthPorts?: GrowthPorts;
  /** The request deadline; 10 seconds by default (a deadline test shortens it). */
  readonly requestTimeoutMs?: number;
  /** FIX-HOME-006: the request pool's settings; the driver default when absent. */
  readonly requestPool?: DatabasePoolSettings;
  /** FIX-HOME-006: the decision pool's settings; `DECISION_POOL_SETTINGS` when absent. */
  readonly decisionPool?: DatabasePoolSettings;
  /** FIX-HOME-006: a pause inside each decision-pool transaction, holding its connection. */
  readonly decisionDelayMs?: number;
  /** FIX-RISK-005: the deployment environment the approve route passes; `development` by default. */
  readonly environment?: AppEnvironment;
  /** FIX-RISK-005: the declared policies of the Trust & Risk application; none by default. */
  readonly declared?: DeclaredPolicies;
  /**
   * FIX-ID-007: the organization invitation lifetime in milliseconds (OD-W3-08). None by default,
   * as in a real environment: creating an invitation then fails closed.
   */
  readonly organizationInvitationLifetimeMs?: number;
  /** FIX-ID-010: a test wording for `voice_input`; absent, it is not offered (the shipped state). */
  readonly voiceInputWordingVersion?: string;
  /** FIX-ID-007: a controllable clock for the identity application (invitation expiry). */
  readonly clock?: () => Date;
  /** FIX-ID-006 Part C: the export storage of the identity application; absent, the export is unavailable (the production default). */
  readonly privacyExport?: PrivacyExportRuntime;
  /**
   * FIX-SUP-005: the clock of the real Trust & Risk policy evaluation behind Supply's `'real'`
   * ports, so a suite can move past a policy version's window. The system clock by default.
   */
  readonly riskClock?: () => Date;
  /**
   * FIX-SEC-004: other sign-ins of every pool principal, by name: the same subject with these facts
   * (none for `undefined`), reached with `sessionAs(principal, name)`.
   */
  readonly sessions?: Readonly<Record<string, AuthenticationFacts | undefined>>;
  /**
   * FIX-VS-004 part 1: compose Fulfillment as the bootstrap does (the real policy adapter over the
   * Trust & Risk facade and the real candidate pool over the Supply facade and the Trust & Risk
   * readers), so the matching and booking commands can succeed once a suite has authored the policy
   * versions. Absent, Fulfillment has no policy and no pool (fail closed), as before. `clock` is the
   * Fulfillment application's clock (an offer's expiry), the system clock by default. The suite's
   * `declared` must include the Fulfillment and technician compliance definitions.
   */
  readonly fulfillmentReal?: {
    readonly clock?: () => Date;
    /** G-FUL-002-1, Q7a: `false` as in Production; a placeholder rule acts by default. */
    readonly acceptPlaceholderValues?: boolean;
  };
  /** OD-W4-09: turns the address for the assigned technician on; the suite may wrap the real port. */
  readonly serviceAddresses?: (real: ServiceAddressPort) => ServiceAddressPort;
  /** Wraps the real read of how far the work is, so a suite can make it fail. */
  readonly workOfRequests?: (
    real: FulfillmentRoutesOptions['workOfRequests'],
  ) => FulfillmentRoutesOptions['workOfRequests'];
  /** FIX-OPSW-014: mounts the Operations queue and case streams with these settings; none by default. */
  readonly operationsStream?: StreamSettings;
  /**
   * FIX-SVC-002: what a Service Execution suite injects into the real application (the object
   * store, the evidence limits, the policy port, the outcome codes); absent, each fails closed as
   * in production with nothing configured. `policy: 'real'` composes the production adapter over a
   * Trust & Risk facade with the suite's `declared` policies; absent, only a sample minimum job price
   * is in force (G-SVC-006-1) and every other policy has no active version.
   */
  readonly serviceExecution?: Partial<
    Pick<
      ServiceApplicationDeps,
      | 'objectStore'
      | 'evidenceLimits'
      | 'outcomeCodes'
      | 'closeReasons'
      | 'signoffStatementVersion'
      | 'acceptPlaceholderValues'
    >
  > & {
    readonly policy?: 'real';
    /**
     * FIX-SVC-008 review MAJOR-1 (ADR-0011 P1): the Fulfillment and Supply ports of the Service
     * Execution commands on the decision pool, exactly as the bootstrap composes them, instead of
     * this harness's single request pool, so a suite can saturate the request pool and prove a
     * command reads nothing else on it.
     */
    readonly portsOnDecisionPool?: boolean;
  };
  /**
   * FIX-COM-002: the Commerce routes, composed as the bootstrap composes them (the real ports over
   * Service Execution, Fulfillment, Supply, Customer & Identity and Trust & Risk with the suite's
   * `declared` policies) plus, unlike any deployable, the suite's registered payment provider (the
   * scripted fake, passed in because only a test file may import a `/testing` entry). Absent, no
   * payment route is composed.
   */
  readonly commerce?: { readonly providers?: RegisteredPaymentProviders };
  /**
   * FIX-ECO-002: what an Ecosystem suite injects into the real application (the scripted partner
   * adapter, a secret environment, a destination resolver, a short partner deadline, a sink).
   * Absent, each fails closed as in `fixora-api` on `main`: no adapter, no secret, no resolver.
   */
  readonly ecosystem?: Partial<
    Pick<
      EcosystemApplicationDeps,
      'adapters' | 'secrets' | 'resolveDestination' | 'transitions' | 'partnerCallTimeoutMs'
    >
  >;
  /**
   * FIX-VS-011 (plan D-10, D-13): the keyring the anonymous unsubscribe route verifies a link with,
   * a test key the suite derives itself. Absent, as in a deployment with no sealed key: every link
   * is refused alike.
   */
  readonly engagementUnsubscribeLinks?: UnsubscribeLinks;
  /** FIX-VS-010 plan section 12: the drill's one test customer; absent, as deployed, it is off. */
  readonly engagementDeliveryDrill?: DeliveryDrillSettings;
  /**
   * FIX-PROD-004: the file store of the Diagnosis and Supply routes, for a drill over the real
   * adapter; the in-memory one when absent.
   */
  readonly objectStore?: ObjectStore;
}

/** FIX-SEC-004: the same person signed in another way (`StartIdentityApiOptions.sessions`). */
export function sessionAs(principal: Principal, name: string): Principal {
  return { token: `${principal.token}~${name}`, subject: principal.subject };
}

/** Starts the API over the test database; `assertDedicated`, tear-down and set-up first. */
export async function startIdentityApi(
  options: StartIdentityApiOptions = {},
): Promise<IdentityApi> {
  const sink = createMemorySink();
  const databaseUrl = options.databaseUrl ?? testDatabaseUrl();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const database = createDatabase({
    config: { DATABASE_URL: new SecretValue(databaseUrl) },
    logger,
    ...(options.requestPool === undefined ? {} : { pool: options.requestPool }),
  });
  // FIX-HOME-006 D7: the decision pool the consent port reads on (ADR-0011 P1)
  const decisionHandle = createDatabase({
    config: { DATABASE_URL: new SecretValue(databaseUrl) },
    logger,
    pool: options.decisionPool ?? DECISION_POOL_SETTINGS,
  });
  const delay = options.decisionDelayMs;
  const decision: Database =
    delay === undefined
      ? decisionHandle
      : {
          ...decisionHandle,
          transaction: <T>(fn: (tx: Transaction) => Promise<T>) =>
            decisionHandle.transaction(async (tx) => {
              await new Promise((resolve) => setTimeout(resolve, delay));
              return fn(tx);
            }),
        };
  const admin = createDatabaseTestAdmin(database, {
    applyBundledMigrations: true,
    tables: BUNDLED_MIGRATION_TABLES,
    functions: BUNDLED_MIGRATION_FUNCTIONS,
  });
  await admin.assertDedicated();
  await admin.tearDown();
  await admin.setUp();
  const recording = recordTransactionWrites(database);
  const faults = createFaultableDatabase(recording);
  const run = randomUUID().slice(0, 8);
  const pool: Principal[] = Array.from({ length: POOL }, (_, index) => ({
    token: `token-${String(index)}-${run}`,
    subject: `subject-${String(index)}-${run}`,
  }));
  const expiredToken = `expired-${run}`;
  // FIX-SEC-004: the pool signs in with two factor kinds in a session begun now, so a suite that
  // calls a staff route passes the staff rules; the email is not reported verified, as before (the
  // pipeline's verification step is unchanged). The homeowner regression with one factor and a
  // 29-day session is its own suite (`staff-routes.test.ts`), so this cannot hide it.
  const signedIn = new Date().toISOString();
  const authentication = {
    authenticatedAt: signedIn,
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: signedIn,
  } as const;
  const provider = createFakeAuthenticationProvider({
    name: PROVIDER,
    credentials: {
      ...Object.fromEntries(
        pool.map((entry) => [entry.token, { subject: entry.subject, authentication }]),
      ),
      ...Object.fromEntries(
        Object.entries(options.sessions ?? {}).flatMap(([name, facts]) =>
          pool.map((entry) => [
            sessionAs(entry, name).token,
            { subject: entry.subject, ...(facts === undefined ? {} : { authentication: facts }) },
          ]),
        ),
      ),
      [expiredToken]: { subject: `expired-${run}`, expired: true },
    },
  });
  // FIX-HOME-004 D6 and FIX-ID-004 D7: one real outbox over the repository's event contracts, as the
  // bootstrap composes it; the application with the test system actor appends through a second
  // one that also accepts the suites' registry (production composes no override)
  const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });
  const testActorOutbox = createOutbox({
    contracts: loadEventContracts({ repositoryRoot }),
    registry: TEST_SYSTEM_ACTORS.registry,
  });
  // FIX-ID-005 D14: the identity composition records its telemetry (the authoriser's counters)
  const identityMetrics: TelemetryRecord[] = [];
  const composition = composeCustomerIdentity({
    database: faults,
    logger,
    telemetry: createTelemetry({
      identity: IDENTITY,
      exporter: {
        export(record) {
          identityMetrics.push(record);
        },
      },
    }),
    outbox,
  });
  const authorizer = createSwitchableAuthorizer(composition.authorizer);
  let resolverFailure: Error | undefined;
  const resolver = {
    resolve: (...args: Parameters<ActorResolver['resolve']>) =>
      resolverFailure === undefined
        ? composition.actorResolver.resolve(...args)
        : Promise.reject(resolverFailure),
    fail(error: Error | undefined) {
      resolverFailure = error;
    },
  };
  // the test system actor may verify users (D10); production composes no override
  const application = createCustomerIdentityApplication({
    database: faults,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox: testActorOutbox,
    systemActors: TEST_SYSTEM_ACTORS,
    ...(options.organizationInvitationLifetimeMs === undefined
      ? {}
      : { organizationInvitationLifetimeMs: options.organizationInvitationLifetimeMs }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.privacyExport === undefined ? {} : { privacyExport: options.privacyExport }),
    ...(options.voiceInputWordingVersion === undefined
      ? {}
      : { voiceInputWordingVersion: options.voiceInputWordingVersion }),
  });
  // FIX-ID-007: the Supply confirmation on the decision pool, counted and switchable to a failure
  const confirmation = composeOrganizationConfirmation({ decisionDatabase: decision });
  const organizationReads: string[] = [];
  let organizationFailure: Error | undefined;
  const organizations = {
    reads: organizationReads,
    fail(error: Error | undefined) {
      organizationFailure = error;
    },
    confirm(candidate: string): Promise<string | undefined> {
      organizationReads.push(candidate);
      if (organizationFailure !== undefined) return Promise.reject(organizationFailure);
      return confirmation.confirm(candidate);
    },
  };
  // FIX-HOME-006 D8: the real consent adapter over the facade on the decision pool, counted and
  // switchable to a failure
  const identityFacade = createCustomerIdentityFacade({ database: decision });
  const adapter = createWaitlistConsentAdapter(identityFacade);
  let consentFailure: Error | undefined;
  let consentReads = 0;
  const consent = {
    get reads() {
      return consentReads;
    },
    readWaitlistConsent(userId: string): Promise<WaitlistConsentStatus> {
      consentReads += 1;
      return consentFailure === undefined
        ? adapter.readWaitlistConsent(userId)
        : Promise.reject(consentFailure);
    },
    fail(error: Error | undefined) {
      consentFailure = error;
    },
  };
  // FIX-HOME-002: the home routes too, with the composed list over the identity facade;
  // FIX-HOME-004 D6: over a real outbox on the repository's event contracts, as the bootstrap does
  const metrics: TelemetryRecord[] = [];
  const home = createHomeIntelligenceApplication({
    database: faults,
    outbox,
    logger,
    telemetry: createTelemetry({
      identity: IDENTITY,
      exporter: {
        export(record) {
          metrics.push(record);
        },
      },
    }),
    waitlistConsent: consent,
    systemActors: TEST_HOME_SYSTEM_ACTORS,
  });
  // FIX-FUL-006 (FIX-DIAG-010 H-5): the booking's property read on the decision pool, as the bootstrap
  const homeOnDecisionPool = createHomeIntelligenceApplication({
    database: decision,
    outbox,
    logger,
    telemetry: NOOP_TELEMETRY,
    waitlistConsent: consent,
    systemActors: TEST_HOME_SYSTEM_ACTORS,
  });
  // FIX-RISK-005 D1, D8: the Trust & Risk application over the same outbox and telemetry
  const declared = options.declared ?? createDeclaredPolicies([]);
  const riskTelemetry = createTelemetry({
    identity: IDENTITY,
    exporter: {
      export(record) {
        metrics.push(record);
      },
    },
  });
  const risk = createTrustRiskApplication({
    database: faults,
    declared,
    outbox,
    logger,
    telemetry: riskTelemetry,
  });
  // FIX-RISK-012 D-7: the real independence scope on the decision pool, counted; its membership read
  // can be made to fail
  let membershipFailure: Error | undefined;
  let scopeReads = 0;
  const scopeReader = composeOverrideScope({
    decisionDatabase: decision,
    blockSubject: (blockId) =>
      createTrustRiskApplication({
        database: decision,
        declared,
        outbox,
        logger,
        telemetry: riskTelemetry,
      }).queries.getEligibilityBlockSubject(blockId),
    memberships: {
      getOrganizationMemberships: (userId) => {
        scopeReads += 1;
        if (membershipFailure !== undefined) return Promise.reject(membershipFailure);
        return identityFacade.getOrganizationMemberships(userId);
      },
    },
    logger,
  });
  const overrideScope = {
    get reads() {
      return scopeReads;
    },
    failMemberships(error: Error | undefined) {
      membershipFailure = error;
    },
  };
  // FIX-RISK-007 D-7: the real work order read on the decision pool, counted; it can be made to fail
  const realIncidentWorkOrder = createIncidentWorkOrderReader(
    createServiceExecutionFacade({ database: decision }),
  );
  let incidentWorkOrderFailure: Error | undefined;
  let incidentWorkOrderReads = 0;
  const incidentWorkOrderReader = (workOrderId: string) => {
    incidentWorkOrderReads += 1;
    if (incidentWorkOrderFailure !== undefined) return Promise.reject(incidentWorkOrderFailure);
    return realIncidentWorkOrder(workOrderId);
  };
  const incidentWorkOrder = {
    get reads() {
      return incidentWorkOrderReads;
    },
    fail(error: Error | undefined) {
      incidentWorkOrderFailure = error;
    },
  };
  // FIX-RISK-014 D-4: the real subject read on the decision pool, counted; it can be made to fail
  const realBlockSubject = createBlockSubjectReader(
    createMarketplaceSupplyFacade({ database: decision }),
  );
  let blockSubjectFailure: Error | undefined;
  let blockSubjectReads = 0;
  const blockSubjectReader = (subject: Parameters<typeof realBlockSubject>[0]) => {
    blockSubjectReads += 1;
    if (blockSubjectFailure !== undefined) return Promise.reject(blockSubjectFailure);
    return realBlockSubject(subject);
  };
  const blockSubject = {
    get reads() {
      return blockSubjectReads;
    },
    fail(error: Error | undefined) {
      blockSubjectFailure = error;
    },
  };
  // D3: the real geography query on the decision pool, counted and replaceable
  const homeFacade = createHomeIntelligenceFacade({ database: decision });
  const realHoldSubject = createHoldSubjectReader(identityFacade, homeFacade);
  let holdSubjectFailure: Error | undefined;
  const holdSubject = {
    fail(error: Error | undefined) {
      holdSubjectFailure = error;
    },
  };
  let geographyFailure: Error | undefined;
  let geographyAnswer: { readonly value: unknown } | undefined;
  let geographyReads = 0;
  const geography = {
    get reads() {
      return geographyReads;
    },
    fail(error: Error | undefined) {
      geographyFailure = error;
    },
    answer(value: unknown) {
      geographyAnswer = { value };
    },
    real() {
      geographyFailure = undefined;
      geographyAnswer = undefined;
    },
  };
  const lookup = (id: string): Promise<unknown> => {
    geographyReads += 1;
    if (geographyFailure !== undefined) return Promise.reject(geographyFailure);
    if (geographyAnswer !== undefined) return Promise.resolve(geographyAnswer.value);
    return homeFacade.getGeographyPath(id);
  };
  // D4: the sole-holder double, `false` (the refusing stub) until a test sets it
  let soleAnswer: unknown = false;
  let soleFailure: Error | undefined;
  let soleReal = false;
  const soleReads: { userId: string; permissionKey: string }[] = [];
  const soleHolder = {
    get reads() {
      return soleReads;
    },
    answer(value: unknown) {
      soleReal = false;
      soleFailure = undefined;
      soleAnswer = value;
    },
    fail(error: Error | undefined) {
      soleFailure = error;
    },
    real() {
      soleReal = true;
      soleFailure = undefined;
    },
  };
  const isSoleActivePlatformHolder: SoleHolderQuery = (userId, permissionKey) => {
    soleReads.push({ userId, permissionKey });
    if (soleFailure !== undefined) return Promise.reject(soleFailure);
    if (soleReal) return identityFacade.isSoleActivePlatformHolder(userId, permissionKey);
    return Promise.resolve(soleAnswer as boolean);
  };
  // FIX-DIAG-002: the Diagnosis routes over the port fakes and an in-memory object store
  const diagnosis = diagnosisRoutesForTests({
    database: faults,
    ...(options.objectStore === undefined ? {} : { store: options.objectStore }),
    ...(options.diagnosisWithoutStore === true ? { store: 'none' as const } : {}),
    ...(options.labelReading === undefined ? {} : { labelReading: options.labelReading }),
    ...(options.diagnosisRealConsent === true
      ? { consent: createMediaConsentAdapter(identityFacade) }
      : {}),
    ...(options.diagnosisRelease === true
      ? { release: { databaseUrl: options.databaseUrl ?? testDatabaseUrl() } }
      : {}),
    // FIX-DIAG-011 review M-1: the real staff-grant check, as the bootstrap binds it
    staffGrants: application.staffGrants,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    // FIX-DIAG-010: the production trade-catalog adapter over Supply's facade on the decision pool
    tradeCatalog:
      options.diagnosisTradeCatalog ??
      createTradeCatalogAdapter(createMarketplaceSupplyFacade({ database: decision })),
    // the production adapter: a reviewer is independent of the case (A-57)
    propertyAccess: createDiagnosisPropertyAccessAdapter(identityFacade),
    propertyContext: async (propertyId) => {
      const property = await home.queries.getProperty(propertyId);
      return {
        propertyId,
        householdId: property.household_id,
        version: property.version,
        scope: { geography: {} },
        archived: property.status === 'ARCHIVED',
        hasEquipment: async (equipmentId: string) => {
          try {
            await home.queries.getEquipment(propertyId, equipmentId);
            return true;
          } catch {
            return false;
          }
        },
      };
    },
  });
  // FIX-SUP-005: the production adapters of the Trust & Risk ports on the decision pool, built when
  // the suite declared the compliance policy; a suite switches a port to 'real' to use them
  const realSupplyPorts = declared.has(TECHNICIAN_COMPLIANCE_POLICY_NAME)
    ? {
        stepGate: createStepGateAdapter(
          createTrustRiskFacade({
            database: decision,
            declared,
            logger,
            telemetry: riskTelemetry,
            serviceVersion: 'test',
            ...(options.riskClock === undefined ? {} : { clock: options.riskClock }),
          }),
        ),
        requirements: createRequirementsAdapter(
          createComplianceRequirementsReader({
            database: decision,
            declared,
            logger,
            telemetry: riskTelemetry,
            serviceVersion: 'test',
            ...(options.riskClock === undefined ? {} : { clock: options.riskClock }),
          }),
        ),
        blocks: createEligibilityBlockAdapter(
          createEligibilityBlockStateReader({ database: decision, logger }),
        ),
      }
    : undefined;
  // FIX-SUP-002: the Supply routes over programmable port fakes and an in-memory object store
  const supply = supplyRoutesForTests({
    ...(options.objectStore === undefined ? {} : { files: options.objectStore }),
    ...(realSupplyPorts === undefined ? {} : { real: realSupplyPorts }),
    database: faults,
    logger,
    telemetry: riskTelemetry,
    identity: identityFacade,
    outbox,
  });
  // FIX-FUL-006: the zone port over Home Intelligence on the decision pool, as the bootstrap; a test
  // can make the source fail (review M1)
  const realZones = createRegionTimeZoneAdapter(homeOnDecisionPool.queries);
  let zoneFailure: Error | undefined;
  const zonePort = {
    timeZonesOf: (ids: readonly string[]) =>
      zoneFailure === undefined ? realZones.timeZonesOf(ids) : Promise.reject(zoneFailure),
  };
  // FIX-VS-004 part 1: the real Fulfillment ports, as the bootstrap composes them, when asked for
  const fulfillmentPorts =
    options.fulfillmentReal === undefined
      ? undefined
      : {
          ...(options.fulfillmentReal.clock === undefined
            ? {}
            : { clock: options.fulfillmentReal.clock }),
          // FIX-FUL-009 review M1: the shared wiring, as both bootstraps compose it (all three ports on
          // the decision pool; the application itself runs on the fault harness)
          ...composeFulfillmentPorts({
            decisionDatabase: decision,
            declared,
            logger,
            telemetry: riskTelemetry,
            serviceVersion: 'test',
            ...(options.fulfillmentReal.clock === undefined
              ? {}
              : { clock: options.fulfillmentReal.clock }),
            ...(options.riskClock === undefined ? {} : { riskClock: options.riskClock }),
          }),
        };
  // FIX-SVC-002: the real Service Execution application; its Fulfillment port reads a Fulfillment
  // instance over the same database (one pool in this harness) and its technician port the real
  // Supply facade, as the bootstrap composes them
  const operationsNotifier =
    options.operationsStream === undefined ? undefined : createLocalStatusNotifier();
  const serviceFulfillment = composeFulfillmentApplication({
    database: faults,
    logger,
    telemetry: riskTelemetry,
    outbox,
  });
  // FIX-SVC-008 review MAJOR-1 (P1): the request facts the part's equipment check reads, on the
  // decision pool as the bootstrap's `fulfillmentForService`
  const decisionFulfillment = composeFulfillmentApplication({
    database: decision,
    logger,
    telemetry: riskTelemetry,
    outbox,
  });
  // The Fulfillment application behind the routes. FIX-OPS-006: the manual-action ports call this
  // one, as the bootstrap passes its routed application, so an assign meets the same ports a route's
  // assign does
  const routedFulfillment = composeFulfillmentApplication({
    database: faults,
    logger,
    telemetry: riskTelemetry,
    outbox, // FIX-FUL-004: the same real outbox, so a route's events are validated
    // FIX-FUL-006: the zone port over Home Intelligence on the decision pool, as the bootstrap
    regionTimeZones: zonePort,
    // OD-W4-09: off as the bootstrap's default; a suite turns it on over the real address
    ...(options.serviceAddresses === undefined
      ? {}
      : {
          serviceAddresses: options.serviceAddresses(
            createServiceAddressAdapter(homeOnDecisionPool.queries),
          ),
        }),
    // G-FUL-002-1: as the bootstrap, on the decision pool
    jobParties: createJobPartiesAdapter(
      createMarketplaceSupplyFacade({ database: decision }),
      identityFacade,
    ),
    areaTechnicians: createAreaTechniciansAdapter(
      createMarketplaceSupplyFacade({ database: decision }),
    ),
    acceptPlaceholderValues: options.fulfillmentReal?.acceptPlaceholderValues ?? true,
    // FIX-FUL-009 second review item 5: with the real ports the shared wiring is the only wiring
    // (no port replaced after it); without them, the signed-in user's own technician through the
    // real Supply facade over the fault harness (FIX-FUL-002 Part B), and no policy or pool
    ...(fulfillmentPorts ?? {
      technicians: createTechnicianIdentityAdapter(
        createMarketplaceSupplyFacade({ database: faults }),
      ),
    }),
  });
  // FIX-DIAG-010 review item 3 (ADR-0011 P1): the booking's Diagnosis read on the decision pool
  const diagnosisBooking = createDiagnosisBookingReader({ database: decision });
  const serviceSupply = createMarketplaceSupplyFacade({ database: faults });
  const serviceOnDecisionPool = composeServiceApplication({
    database: decision,
    logger,
    telemetry: riskTelemetry,
    outbox, // never used: only the lookups of this instance are read
  });
  const serviceExecution = {
    application: composeServiceApplication({
      database: faults,
      // FIX-SVC-007 D-5: refused completions are recorded on the decision pool, as the bootstrap
      refusalDatabase: decision,
      logger,
      telemetry: riskTelemetry,
      outbox, // FIX-SVC-004 D-4: the same real outbox, so a route's events are validated
      ...(options.serviceExecution?.portsOnDecisionPool === true
        ? {
            fulfillment: createServiceFulfillmentAdapter(decisionFulfillment.lookups),
            technicians: createServiceTechnicianAdapter(
              createMarketplaceSupplyFacade({ database: decision }),
            ),
          }
        : {
            fulfillment: createServiceFulfillmentAdapter(serviceFulfillment.lookups),
            technicians: createServiceTechnicianAdapter(serviceSupply),
          }),
      trades: createServiceTradeAdapter(
        options.serviceExecution?.portsOnDecisionPool === true
          ? createMarketplaceSupplyFacade({ database: decision })
          : serviceSupply,
      ),
      // OD-SVC-003-04 option D: the production adapter over the real Customer & Identity facade
      propertyAccess: createServicePropertyAccessAdapter(identityFacade),
      ...(options.serviceExecution?.objectStore === undefined
        ? {}
        : { objectStore: options.serviceExecution.objectStore }),
      ...(options.serviceExecution?.evidenceLimits === undefined
        ? {}
        : { evidenceLimits: options.serviceExecution.evidenceLimits }),
      ...(options.serviceExecution?.outcomeCodes === undefined
        ? {}
        : { outcomeCodes: options.serviceExecution.outcomeCodes }),
      // OD-SVC-003-02: the close reasons a suite configures (absent: none, as in production)
      ...(options.serviceExecution?.closeReasons === undefined
        ? {}
        : { closeReasons: options.serviceExecution.closeReasons }),
      // FIX-HO-014 Part 2 (OD-W7-13): the sign-off statement a suite serves (absent: none, as in
      // production)
      ...(options.serviceExecution?.signoffStatementVersion === undefined
        ? {}
        : { signoffStatementVersion: options.serviceExecution.signoffStatementVersion }),
      // review M4: the production policy adapter over a real Trust & Risk facade, when asked for
      ...(options.serviceExecution?.policy === 'real'
        ? {
            policy: createServicePolicyAdapter(
              createTrustRiskFacade({
                database: decision,
                declared,
                logger,
                telemetry: riskTelemetry,
                serviceVersion: 'test',
                decidedValuesPolicies: SERVICE_DECIDED_VALUE_POLICIES,
              }),
            ),
          }
        : { policy: sampleMinimumPricePolicy() }),
      // G-SVC-006-1: as the bootstrap outside production
      acceptPlaceholderValues: options.serviceExecution?.acceptPlaceholderValues ?? true,
      minimumPriceAlert,
    }),
    requestProperty: async (serviceRequestId: string) =>
      (await serviceFulfillment.lookups.requestFacts(serviceRequestId))?.propertyId,
    contractorOfTechnician: async (technicianId: string) =>
      (await serviceSupply.technicianAffiliation(technicianId))?.contractorId,
    contractorExists: (contractorId: string) => serviceSupply.contractorExists(contractorId),
    // FIX-SVC-008 D-2 (S4, P1; review MAJOR-1): as the bootstrap, every read on the decision pool
    workOrderEquipmentIds: composeWorkOrderEquipment({
      workOrderFacts: serviceOnDecisionPool.lookups.workOrderFacts,
      requestFacts: (id: string) => decisionFulfillment.lookups.requestFacts(id),
      home: homeOnDecisionPool,
    }),
  };
  // FIX-CON-009: the work-order counts, and the switchable failures of the three report reads
  const workOrderCounts = createServiceExecutionWorkOrderCounts({ database: faults });
  const jobReportFailure: Record<'supply' | 'fulfillment' | 'service', Error | undefined> = {
    supply: undefined,
    fulfillment: undefined,
    service: undefined,
  };
  // FIX-ENG-002: the real Engagement application, as the bootstrap composes it
  const contactAdapter = createEngagementContactFactsAdapter(identityFacade);
  let contactFailure: Error | undefined;
  let contactReads = 0;
  const engagementApplication = composeEngagementApplication({
    database: faults,
    logger,
    outbox, // FIX-ENG-004 D-3, as the bootstrap
    // FIX-VS-011 D-13: the suite's test keyring, when it passes one (none by default)
    ...(options.engagementUnsubscribeLinks === undefined
      ? {}
      : { unsubscribeLinks: options.engagementUnsubscribeLinks }),
    ...(options.engagementDeliveryDrill === undefined
      ? {}
      : { deliveryDrill: options.engagementDeliveryDrill }),
    contactFacts: {
      contactFacts(request) {
        contactReads += 1;
        return contactFailure === undefined
          ? contactAdapter.contactFacts(request)
          : Promise.reject(contactFailure);
      },
    },
  });
  const engagement = {
    application: engagementApplication,
    contactFacts: {
      get reads() {
        return contactReads;
      },
      fail(error: Error | undefined) {
        contactFailure = error;
      },
    },
  };
  // FIX-ECO-002: the Ecosystem staff application over the harness's database, the suite's ports
  const ecosystemApplication = composeEcosystemApplication({
    database: faults,
    logger,
    outbox,
    // FIX-ECO-005: its command counter reaches `metrics`, so the secret battery can scan it
    telemetry: riskTelemetry,
    ...options.ecosystem,
  });
  // FIX-COM-002: Commerce as the bootstrap composes it, with the suite's provider when it gives one
  const serviceFacade = createServiceExecutionFacade({ database: decision });
  const commerce =
    options.commerce === undefined
      ? undefined
      : {
          application: composeCommerceApplication({
            database: faults,
            logger,
            telemetry: riskTelemetry,
            // FIX-COM-004 D-13: the harness's real outbox, as the bootstrap composes it
            outbox,
            ...(options.commerce.providers === undefined
              ? {}
              : {
                  providers: watchProviderReads(options.commerce.providers, {
                    database: faults,
                    logger,
                    telemetry: riskTelemetry,
                  }),
                }),
            approvedScope: createApprovedScopeAdapter(serviceFacade),
            parties: createPaymentPartiesAdapter({
              // on the decision pool, as the bootstrap's `fulfillmentForService` (P1): a hold and a
              // charge read it while their request transaction is open (G-COM-002-22)
              requestFacts: (id) => decisionFulfillment.lookups.requestFacts(id),
              assignmentContext: (id) => decisionFulfillment.lookups.assignmentContext(id),
              supply: createMarketplaceSupplyFacade({ database: decision }),
            }),
            memberships: createOrganizationMembershipAdapter(identityFacade),
            staffStanding: createStaffStandingAdapter(application.staffGrants),
            policy: createCommercePolicyAdapter(
              createTrustRiskFacade({
                database: decision,
                declared,
                logger,
                telemetry: riskTelemetry,
                serviceVersion: 'test',
                decidedValuesPolicies: COMMERCE_DECIDED_VALUE_POLICIES,
              }),
            ),
            // FIX-COM-002 Part 3, G-COM-004-3: the payee's risk hold and the work order's open
            // claims, Trust & Risk's own reads, as the bootstrap composes them
            riskHolds: createPayoutRiskAdapter(
              createEligibilityBlockStateReader({ database: decision, logger }),
            ),
            workOrderClaims: createWorkOrderClaimsAdapter(
              createOpenClaimStateReader({ database: decision, logger }),
            ),
            // FIX-COM-002 Part 11: the payee company exists, as the bootstrap composes it
            payeeCompanies: createPayeeCompanyAdapter(
              createMarketplaceSupplyFacade({ database: decision }),
            ),
            // FIX-TECH-013: the technician's own completed work, as the bootstrap composes it
            technicianWork: createTechnicianWorkAdapter({
              supply: createMarketplaceSupplyFacade({ database: decision }),
              completedWork: createServiceExecutionCompletedWork({ database: decision }),
            }),
            // FIX-COM-005 box 4: the records a staff charge of a kept hold may name
            workRecords: createWorkRecordsAdapter({
              jobRecords: createServiceExecutionJobRecords({ database: decision }),
              arrivedVisits: (id) => decisionFulfillment.lookups.arrivedVisitsOfAssignment(id),
            }),
          }),
          contractorExists: (contractorId: string) => serviceSupply.contractorExists(contractorId),
        };
  // FIX-OPS-005 D-9: each composed port, replaceable per kind and counted
  const portOverrides = new Map<string, ManualActionPort>();
  const portCalls = { count: 0 };
  const switchablePorts = (ports: ManualActionPorts): ManualActionPorts =>
    Object.freeze(
      Object.fromEntries(
        Object.entries(ports).map(([kind, port]): [string, ManualActionPort] => [
          kind,
          (call) => {
            portCalls.count += 1;
            return (portOverrides.get(kind) ?? port)(call);
          },
        ]),
      ),
    );
  const server: ApiServer = createApiServer({
    router: createRouter(
      apiRoutes(IDENTITY, HEALTH, {
        supply,
        serviceExecution,
        ...(commerce === undefined ? {} : { commerce }),
        engagement: { application: engagementApplication },
        ecosystem: { application: ecosystemApplication },
        // FIX-PLAT-009: the staff reads of platform records over the fault harness, as the bootstrap
        platformRecords: { reads: createPlatformRecordReads({ database: faults }) },
        // FIX-PLAT-010: the feature flag administration over the harness's database, as the bootstrap
        featureFlags: composeFeatureFlagRoutes({
          database: faults,
          catalog: composeFlagCatalog(options.flagDefinitions ?? []),
          staffGrants: application.staffGrants,
        }),
        browserSignIn: { take: () => undefined },
        // FIX-MGMT-008 Part 2: the business settings, in the suite's environment
        businessSettings: composeBusinessSettingRoutes({
          database: faults,
          staffGrants: application.staffGrants,
          environment: options.environment ?? 'development',
          contactTtlMs: 0,
        }),
        // G-PLAT-EVT-REDELIVER-1: the operator's event redelivery requests (the worker delivers)
        eventRedeliveries: {
          redeliveries: createEventRedeliveries({
            database: faults,
            markerWindow: CONSUMER_MARKER_WINDOW,
          }),
        },
        // FIX-OPS-002 Part 1: the Operations routes over the harness's database; the escalation
        // reasons are the suite's (none by default, as the bootstrap: OD-OPS-002-01)
        operations: {
          // FIX-OPSW-014 D-2: the streams exist only with their settings, as the bootstrap
          ...(operationsNotifier === undefined ? {} : { stream: { notifier: operationsNotifier } }),
          application: composeOperationsApplication({
            database: faults,
            logger,
            escalationReasons: options.operationsEscalationReasons ?? ESCALATION_REASONS,
            // FIX-OPS-002 Part 2: the manual-action ports, as the bootstrap unless the suite fakes them
            manualActionPorts: switchablePorts(
              options.operationsManualActionPorts ??
                createManualActionPorts({
                  database: faults,
                  fulfillment: routedFulfillment,
                  serviceExecution: serviceExecution.application,
                  supply: supply.application,
                }),
            ),
            ...(options.operationsManualActionPortTimeoutMs === undefined
              ? {}
              : { manualActionPortTimeoutMs: options.operationsManualActionPortTimeoutMs }),
            // founder round 34 item 4: the takeover reasons, as the bootstrap
            manualActionReasons: MANUAL_ACTION_REASONS,
            // FIX-OPS-004 D-12: the case events through the harness's outbox
            outbox,
          }),
        },
        // FIX-INT-002: the Intelligence staff routes over the harness's database, as the bootstrap
        // unless the suite names a minimum group size
        intelligence:
          options.intelligenceMinimumGroupSize === undefined
            ? composeIntelligenceRoutes({ database: faults, logger })
            : {
                application: composeIntelligenceApplication({
                  database: faults,
                  logger,
                  minimumGroupSize: options.intelligenceMinimumGroupSize,
                  eventCountMinimumGroupSize: options.intelligenceMinimumGroupSize,
                }),
              },
        // FIX-GROW-002: the Growth routes over the harness's database; no freshness bound and no
        // attribution rule, as the bootstrap (G-GROW-003-1, OD-W9-10)
        growth: {
          application: composeGrowthApplication({
            database: faults,
            logger,
            outbox,
            ports:
              options.growthPorts ??
              composeGrowthPorts({
                contactFacts: identityFacade,
                propertyRegion: {
                  getProperty: (propertyId) => homeOnDecisionPool.queries.getProperty(propertyId),
                  listServiceRegions: () => homeFacade.listServiceRegions(),
                },
                policy: createTrustRiskFacade({
                  database: decision,
                  declared,
                  logger,
                  telemetry: riskTelemetry,
                  serviceVersion: 'test',
                }),
                staffGrants: application.staffGrants,
              }),
          }),
        },
        // FIX-CON-009: the job report over the harness's database, as the bootstrap composes it
        contractorJobReport: {
          contractorExists: (contractorId: string) => serviceSupply.contractorExists(contractorId),
          readJobReport: composeContractorJobReport({
            technicianIdsOfContractor: (contractorId) =>
              jobReportFailure.supply === undefined
                ? serviceSupply.technicianIdsOfContractor(contractorId)
                : Promise.reject(jobReportFailure.supply),
            assignmentCountsOfTechnicians: (ids) =>
              jobReportFailure.fulfillment === undefined
                ? serviceFulfillment.lookups.assignmentCountsOfTechnicians(ids)
                : Promise.reject(jobReportFailure.fulfillment),
            countWorkOrdersOfTechnicians: (ids) =>
              jobReportFailure.service === undefined
                ? workOrderCounts.countWorkOrdersOfTechnicians(ids)
                : Promise.reject(jobReportFailure.service),
          }),
        },
        // FIX-FUL-002: the real Fulfillment application over the suite's database, with no policy and no
        // candidate pool composed (every policy-gated command fails closed); the facts are read through
        // the Diagnosis and Home Intelligence applications of the same harness (ADR-0011 S4)
        fulfillment: {
          application: routedFulfillment,
          contractorOfTechnician: async (technicianId) =>
            (
              await createMarketplaceSupplyFacade({ database: faults }).technicianAffiliation(
                technicianId,
              )
            )?.contractorId,
          contractorsOfUser: async (userId) =>
            (
              await createMarketplaceSupplyFacade({ database: faults }).techniciansOfUser(userId)
            ).map((row) => row.contractorId),
          activeTechnicianIdsOfUser: activeTechnicianIdsOf(
            createMarketplaceSupplyFacade({ database: faults }),
          ),
          workOfRequests: (options.workOfRequests ?? ((real) => real))(
            createServiceExecutionVisitWork({ database: decision }).workOfRequests,
          ),
          technicianBrief: composeTechnicianBrief({ diagnosis: diagnosis.application, home }),
          // FIX-DIAG-010 (D-9): the production reader, the case and its published result's trade
          diagnosisCase: (caseId, propertyId) =>
            readBookingCase(diagnosisBooking, caseId, propertyId),
          // FIX-FUL-006 (D-4; FIX-DIAG-010 H-5): the production reader, on the decision pool
          propertyArea: createBookingAreaReader({
            getProperty: (propertyId) => homeOnDecisionPool.queries.getProperty(propertyId),
            getGeographyPath: (id) => homeFacade.getGeographyPath(id),
          }),
        },
        diagnosis: {
          ...diagnosis,
          telemetry: riskTelemetry,
          // FIX-DIAG-013: as the bootstrap
          workOrderLabels: composeWorkOrderLabels({
            permission: TECHNICIAN_WORK_ORDER_RECORD.permission,
            workOrderFacts: (id) => serviceOnDecisionPool.lookups.workOrderFacts(id),
            contractorOfTechnician: async (technicianId) =>
              (await serviceSupply.technicianAffiliation(technicianId))?.contractorId,
            getWorkOrder: (viewer, id) =>
              serviceExecution.application.queries.getWorkOrder(viewer, id),
            requestFacts: (id) => decisionFulfillment.lookups.requestFacts(id),
          }),
        },
        customerIdentity: application,
        organization: { application, organizations },
        homeIntelligence: {
          application: home,
          propertyAccess: composition.propertyAccess,
          // FIX-HO-015: the production composition over the harness's Fulfillment and Service
          // Execution applications, as the bootstrap
          serviceHistoryText: composeServiceHistoryText({
            requests: serviceFulfillment.queries,
            workOrders: serviceExecution.application.queries,
          }),
        },
        trustRisk: {
          application: risk,
          geography: lookup,
          activeTrade: (id) =>
            createMarketplaceSupplyFacade({ database: decision }).activeTradeExists(id),
          isSoleActivePlatformHolder,
          overrideScope: scopeReader,
          incidentWorkOrder: incidentWorkOrderReader,
          blockSubject: blockSubjectReader,
          holdSubject: (subject) =>
            holdSubjectFailure === undefined
              ? realHoldSubject(subject)
              : Promise.reject(holdSubjectFailure),
          environment: options.environment ?? 'development',
          telemetry: riskTelemetry,
        },
      }),
    ),
    logger,
    database: faults,
    provider,
    authorizer,
    actorResolver: resolver,
    // ADR-0014 decision 4 as in production; it acts only when a sign-in reports the email verified
    accountVerifier: composition.accountVerifier,
    telemetry: riskTelemetry,
    ...(options.rateLimiter === undefined ? {} : { rateLimiter: options.rateLimiter }),
    settings: {
      bodyLimitBytes: 16_384,
      requestTimeoutMs: options.requestTimeoutMs ?? 10_000,
      ...(options.operationsStream === undefined ? {} : { stream: options.operationsStream }),
    },
  });
  const base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  const contract = loadApiContract({ repositoryRoot, baseline: false });
  const errorCodes = new Map(
    contract.operations.map((operation) => [operation.operationId, operation.errorCodes]),
  );
  let next = 0;

  async function call(input: CallInput): Promise<CallResult> {
    const headers: Record<string, string> = {};
    if (input.principal !== undefined) headers.authorization = `Bearer ${input.principal.token}`;
    if (input.method !== 'GET' && input.key !== null) {
      headers['idempotency-key'] = input.key ?? `key-${randomUUID()}`;
    }
    if (input.body !== undefined) headers['content-type'] = 'application/json';
    if (input.correlationId !== undefined) headers['x-correlation-id'] = input.correlationId;
    const response = await fetch(`${base}${input.path}`, {
      method: input.method,
      headers,
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    });
    const body = (await response.json()) as Record<string, unknown>;
    // D13: every response matches its declared schema; every error code is published
    assertResponseMatchesSchema(contract, input.operationId, response.status, body);
    const error = body.error as { code?: string } | undefined;
    if (
      error !== undefined &&
      !(errorCodes.get(input.operationId) ?? []).includes(error.code ?? '')
    ) {
      throw new Error(
        `${input.operationId} answered ${String(error.code)}, which its x-fixora-error-codes do not publish`,
      );
    }
    return {
      status: response.status,
      body,
      headers: response.headers,
      data: (body.data ?? {}) as Record<string, unknown>,
      code: error?.code,
    };
  }

  return {
    base,
    database,
    admin,
    recording,
    faults,
    application,
    home,
    decision,
    consent,
    risk,
    diagnosis,
    engagement,
    ecosystem: { application: ecosystemApplication },
    serviceExecution: { application: serviceExecution.application },
    commerce,
    jobReport: {
      fail(source: 'supply' | 'fulfillment' | 'service', error: Error | undefined) {
        jobReportFailure[source] = error;
      },
    },
    declared,
    supply,
    zones: {
      fail(error: Error | undefined) {
        zoneFailure = error;
      },
    },
    fulfillmentPorts,
    geography,
    soleHolder,
    overrideScope,
    operationsPorts: {
      get calls() {
        return portCalls.count;
      },
      override(kind: string, port: ManualActionPort | undefined) {
        if (port === undefined) portOverrides.delete(kind);
        else portOverrides.set(kind, port);
      },
    },
    incidentWorkOrder,
    blockSubject,
    holdSubject,
    organizations,
    authorizer,
    provider,
    resolver,
    sink,
    metrics,
    identityMetrics,
    contract,
    expiredToken,
    principal() {
      const found = pool[next];
      if (found === undefined) throw new Error('the principal pool is exhausted');
      next += 1;
      return found;
    },
    call,
    async close() {
      try {
        await server.close(1000);
        await admin.tearDown();
      } finally {
        await decisionHandle.close();
        await database.close();
      }
    },
  };
}

/** One grant of the fake authoriser for a principal. */
export function grant(
  principal: Principal,
  permission: string,
  resource?: { readonly type: string; readonly id: string },
): FakeAuthorizationGrant {
  return {
    provider: PROVIDER,
    subject: principal.subject,
    permission,
    ...(resource === undefined ? {} : { resource }),
  };
}

/** The self-service grants of a registered user: each key on `{ type: 'user', id: userId }`. */
export function selfGrants(
  principal: Principal,
  userId: string,
  keys: readonly string[],
): FakeAuthorizationGrant[] {
  return keys.map((key) => grant(principal, key, { type: 'user', id: userId }));
}

/** Every self-service key of the plan's section 1.2.2 that a `homeowner` would hold. */
export const SELF_SERVICE_KEYS: readonly string[] = Object.freeze([
  'account.read',
  'permission.list',
  'property-access.list',
  'consent.read',
  'consent.grant',
  'consent.withdraw',
  'terms.accept',
  'communication-preference.read',
  'communication-preference.update',
  'account.close',
  'account.deletion.request',
  'account.deletion.cancel',
  'account.deletion.read',
  'household.create',
  'household-invitation.accept',
]);

/** Row counts of the `identity` schema (all tables), the audit table and the idempotency table. */
export interface RowCounts {
  readonly identity: number;
  readonly audit: number;
  readonly idempotency: number;
  /** FIX-RISK-005: every row of the `risk` schema. */
  readonly risk: number;
  /** FIX-RISK-005: the platform outbox rows. */
  readonly outbox: number;
}

export async function rowCounts(admin: DatabaseTestAdmin): Promise<RowCounts> {
  async function schemaRows(schema: string): Promise<number> {
    const tables = await admin.rows<{ name: string }>(
      'SELECT format(\'%I.%I\', schemaname, relname) AS name FROM pg_stat_user_tables WHERE schemaname = $1 ORDER BY relname COLLATE "C"',
      [schema],
    );
    let total = 0;
    for (const table of tables) {
      // the names come from the catalog, never from input
      const [row] = await admin.rows<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${table.name}`,
      );
      total += Number(row?.n ?? '0');
    }
    return total;
  }
  const identity = await schemaRows('identity');
  const risk = await schemaRows('risk');
  const [outbox] = await admin.rows<{ n: string }>(
    'SELECT count(*)::text AS n FROM platform.outbox_events',
  );
  const [audit] = await admin.rows<{ n: string }>(
    'SELECT count(*)::text AS n FROM platform.audit_events',
  );
  const [idempotency] = await admin.rows<{ n: string }>(
    'SELECT count(*)::text AS n FROM platform.idempotency_records',
  );
  return {
    identity,
    audit: Number(audit?.n ?? '0'),
    idempotency: Number(idempotency?.n ?? '0'),
    risk,
    outbox: Number(outbox?.n ?? '0'),
  };
}

/** Registers a principal through the API (granting `account.register`) and returns its user. */
export async function register(
  api: IdentityApi,
  principal: Principal = api.principal(),
): Promise<{ readonly principal: Principal; readonly userId: string; readonly version: number }> {
  // the real authoriser allows registration to every principal (FIX-ID-005 D3)
  if (!api.authorizer.real) api.authorizer.allow([grant(principal, 'account.register')]);
  const registered = await api.call({
    operationId: 'registerUser',
    method: 'POST',
    path: '/api/v1/registrations',
    principal,
  });
  if (registered.status !== 201) {
    throw new Error(
      `registration answered ${String(registered.status)} ${String(registered.code)}`,
    );
  }
  return {
    principal,
    userId: registered.data.user_id as string,
    version: registered.data.version as number,
  };
}

/** Verifies a user through the application as the test system actor (`VerifyUser` has no route). */
export async function verify(api: IdentityApi, userId: string, version: number): Promise<number> {
  // a system command runs in a job's unit of work: its audit row carries the job's correlation
  const result = await runWithContext({ correlation_id: randomUUID() }, () =>
    api.faults.transaction((tx) =>
      api.application.commands.verifyUser(tx, {
        actor: { type: 'system', id: TEST_SYSTEM_ACTOR_ID },
        userId,
        expectedVersion: version,
      }),
    ),
  );
  return result.data.version;
}

/** A registered and verified user. */
export async function activeUser(
  api: IdentityApi,
): Promise<{ readonly principal: Principal; readonly userId: string; readonly version: number }> {
  const registered = await register(api);
  const version = await verify(api, registered.userId, registered.version);
  return { ...registered, version };
}

/** The request log lines (`api request`) the server wrote since the sink was last cleared. */
export function requestLines(sink: MemorySink): readonly Record<string, unknown>[] {
  return sink.records.filter((record) => record.message === 'api request');
}
