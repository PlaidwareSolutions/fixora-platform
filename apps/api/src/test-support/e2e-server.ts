/**
 * The E2E API composition of FIX-HO-001 (plan D14): the real `fixora-api` pipeline, routes and
 * migrations over the dedicated PostgreSQL database named by `DATABASE_URL`, composed with the fake
 * authentication provider of `@fixora/platform-auth/testing` and the E2E authoriser, for the browser
 * suites of `tests/e2e`. A loopback control server lets a test mint principals and drive failures.
 * Test-only: under `src/test-support/`, excluded from the deployable build; `build:e2e` emits it to
 * `dist/e2e/` and the harness starts it by path, so nothing depends on the application.
 *
 * Environment: `DATABASE_URL` (required; a dedicated test database, torn down at start),
 * `E2E_API_PORT` (4310), `E2E_CONTROL_PORT` (4311), `E2E_WEB_ORIGIN` (the homeowner origin(s), comma separated, CORS
 * allows, `http://127.0.0.1:3101`). Authorisation is the real Customer & Identity `Authorizer`
 * (the re-proof after FIX-ID-005) and account verification is the real ADR-0014 step: a `homeowner`
 * principal is minted with the provider fact "email verified", so the API itself verifies its
 * account on the next request as the `identity.email-verification` system actor; no test-only
 * system actor remains. Property access is granted by the real `customer-identity.property-created`
 * consumer, fed by the real outbox dispatcher in-process (see `startE2eApi`); tests call
 * `drainOutbox()` of the harness to wait for it.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { join } from 'node:path';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { assertResponseMatchesSchema } from '@fixora/platform-api-contract/testing';
import { createHomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import {
  createComplianceRequirementsReader,
  createDeclaredPolicies,
  createEligibilityBlockStateReader,
  createOpenClaimStateReader,
  createTrustRiskFacade,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import { createFulfillmentWorker } from '@fixora/domain-marketplace-fulfillment/application';
import {
  createServiceExecutionVisitWork,
  createServiceExecutionCompletedWork,
  createServiceExecutionJobRecords,
  createServiceExecutionFacade,
  createServiceExecutionWorkOrderCounts,
} from '@fixora/domain-service-execution';
import {
  TECHNICIAN_WORK_ORDER_RECORD,
  composeServiceApplication,
  createServiceWorker,
} from '@fixora/domain-service-execution/application';
import { createManualActionPorts } from '../bootstrap.js';
import { createDiagnosisCaseOwnerReader } from '@fixora/domain-diagnosis-ai/application';
import {
  createContactFactsAdapter,
  createDeliveryAddressAdapter,
  createEngagementWorker,
  validateDeliverySettings,
} from '@fixora/domain-engagement/application';
import {
  ESCALATION_REASONS,
  composeOperationsApplication,
  createOperationsCaseIntake,
} from '@fixora/domain-operations/application';
import { composeGrowthApplication } from '@fixora/domain-growth/application';
import {
  composeEngagementApplication,
  createEngagementContactFactsAdapter,
} from '../composition/engagement.js';
import { createSupplyApplication } from '@fixora/domain-marketplace-supply/application';
import {
  PROPERTY_CREATED_CONSUMER,
  UNRESOLVED_RETENTION_HOLDS,
  createCustomerIdentityWorker,
} from '@fixora/domain-customer-identity/application';
import type {
  AuthCredential,
  AuthenticationFacts,
  AuthenticationProvider,
} from '@fixora/platform-auth';
import {
  type FakeAuthenticationProvider,
  type FakeIdentityRecord,
  createFakeAuthenticationProvider,
} from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createStdoutSink,
  runWithContext,
} from '@fixora/platform-observability';
import { isAppError } from '@fixora/platform-errors';
import { CONSUMER_MARKER_WINDOW, consumeOnce } from '@fixora/platform-idempotency';
import { noActiveVersionError } from '@fixora/platform-policy';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';

import {
  createDiagnosisBookingReader,
  createMediaConsentAdapter,
  createDiagnosisPropertyAccessAdapter,
  createTradeCatalogAdapter,
} from '../composition/diagnosis.js';
import { createBrowserSignInReports } from '../composition/browser-sign-in-reports.js';
import { composeGrowthPorts } from '../composition/growth.js';
import { createBookingAreaReader } from '../composition/booking-area.js';
import { readBookingCase } from '../composition/diagnosis-booking.js';
import { composeWorkOrderLabels } from '../composition/label-reading.js';
import { composeServiceHistoryText } from '../composition/service-history.js';
import { composeCustomerIdentity } from '../composition/customer-identity.js';
import {
  FULFILLMENT_DECIDED_VALUE_POLICIES,
  composeFulfillmentApplication,
  activeTechnicianIdsOf,
  composeFulfillmentPorts,
  createRegionTimeZoneAdapter,
  createServiceRegionCheck,
} from '../composition/fulfillment.js';
import { createAreaTechniciansAdapter } from '../composition/area-technicians.js';
import { createJobPartiesAdapter } from '../composition/end-visit.js';
import { composeHomeIntelligence } from '../composition/home-intelligence.js';
import { composeOrganizationConfirmation } from '../composition/organization.js';
import { composeContractorJobReport } from '../composition/contractor-job-report.js';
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
} from '../composition/commerce.js';
import { composeBusinessSettingRoutes } from '../composition/business-settings.js';
import { composeFeatureFlagRoutes, composeFlagCatalog } from '../composition/feature-flags.js';
import { composeIntelligenceRoutes } from '../composition/intelligence.js';
import { createEventRedeliveries } from '../composition/event-redeliveries.js';
import { createPlatformRecordReads } from '../composition/platform-records.js';
import { createIncidentWorkOrderReader } from '../composition/incident-work-order.js';
import { createBlockSubjectReader } from '../composition/block-subject.js';
import { createHoldSubjectReader } from '../composition/hold-subject.js';
import { composeOverrideScope } from '../composition/override-scope.js';
import {
  createDeciderScopeAdapter,
  createEligibilityBlockAdapter,
  createRequirementsAdapter,
  createServiceAreaAdapter,
  createStepGateAdapter,
  interimAgreementVersion,
  supplyApplicationOptions,
} from '../composition/supply.js';
import {
  SERVICE_DECIDED_VALUE_POLICIES,
  createServiceFulfillmentAdapter,
  createServicePropertyAccessAdapter,
  createServicePolicyAdapter,
  createServiceTechnicianAdapter,
  createServiceTradeAdapter,
  acceptPlaceholderValues,
  minimumPriceAlert,
  interimSignoffStatementVersion,
} from '../composition/service-execution.js';
import { composeTechnicianBrief } from '../composition/technician-brief.js';
import { composeWorkOrderEquipment } from '../composition/work-order-equipment.js';
import { composeTrustRisk } from '../composition/trust-risk.js';
import { createWaitlistConsentAdapter } from '../composition/waitlist-consent.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from '../fulfillment-policy-definitions.js';
import { parseCorsOrigins } from '../http/cors.js';
import { diagnosisRoutesForTests } from './diagnosis-api.js';
import { advanceCase, isPipelineStep } from './diagnosis-pipeline.js';
import { createHomeLearning } from './e2e-home-learning.js';
import { createE2eStorage } from './e2e-storage.js';
import { fulfillmentRows, seedActiveTechnicians, seedFulfillmentWorld } from './e2e-fulfillment.js';
import { visitDayHasCome } from './visit-day.js';
import { createRouter } from '../http/router.js';
import { createApiServer } from '../http/server.js';
import { POLICY_DEFINITIONS } from '../policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from '../service-policy-definitions.js';
import { SUPPLY_POLICY_DEFINITIONS } from '../supply-policy-definitions.js';
import { apiRoutes } from '../routes/index.js';
import { type E2eProfile, createE2eAuthorizer, isE2eProfile } from './e2e-authorizer.js';
import { assertLocalTestRun } from './e2e-guard.js';
import { createE2ePartner } from './e2e-partner.js';
import { E2E_ENTRY_CLIENT_KEY, E2E_REPORT_SECRET, createE2ePayments } from './e2e-payments.js';
import { SAMPLE_MINIMUM_PRICE, SAMPLE_MINIMUM_PRICE_REASON } from './minimum-price.js';

const IDENTITY = Object.freeze({
  service_name: 'fixora-api',
  service_version: 'e2e',
  environment: 'development' as const,
});

function repositoryRoot(): string {
  const root = findRepositoryRoot(process.cwd());
  if (root === undefined) throw new Error('the E2E composition runs inside the repository');
  return root;
}

/** The published contract (the generated JSON copy of `contracts/api/openapi.yaml`), read once. */
let contract: Record<string, unknown> | undefined;
function contractDocument(): Record<string, unknown> {
  contract ??= JSON.parse(
    readFileSync(join(repositoryRoot(), 'contracts/generated/api/openapi.json'), 'utf8'),
  ) as Record<string, unknown>;
  return contract;
}

/** The operation the contract declares for `method` on a concrete `/api/v1/...` path. */
function operationOfPath(method: string, path: string): string | undefined {
  const paths = (contractDocument().paths ?? {}) as Record<
    string,
    Record<string, { operationId?: string }>
  >;
  for (const [template, operations] of Object.entries(paths)) {
    const pattern = new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`);
    if (pattern.test(path)) {
      const id = operations[method.toLowerCase()]?.operationId;
      if (id !== undefined) return id;
    }
  }
  return undefined;
}

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535)
    throw new Error(`${name} must be a port`);
  return value;
}

function databaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set (a dedicated test database)');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  assertLocalTestRun(raw, process.env.NODE_ENV);
  return outcome.value;
}

/**
 * What the fixture provider reports about a fresh sign-in (ADR-0014 decision 1): just now, by email
 * code, the address verified for every profile but `homeowner-unverified`.
 */
function factsFor(profile: E2eProfile, overrides: FactOverrides = {}): AuthenticationFacts {
  const minutesAgo = overrides.authenticatedMinutesAgo ?? 0;
  const now = new Date().toISOString();
  return {
    authenticatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    // FIX-SEC-004: a staff profile has enrolled and passed its second factor; a homeowner has one
    factors:
      overrides.factors ??
      (profile === 'platform-admin' || profile === 'homeowner-two-factor'
        ? ['email_code', 'totp']
        : ['email_code']),
    emailVerified: overrides.emailVerified ?? profile !== 'homeowner-unverified',
    // FIX-SEC-004: the session began at this sign-in (a staff route counts its 8 hours from here)
    sessionStartedAt: now,
  };
}

/**
 * FIX-HO-021: what a test may say about a sign-in beyond its profile: the factor used, whether the
 * provider verified the address (the identity-provider simulator verifies it when a code is
 * confirmed), and how long ago the person signed in (for the 15-minute rule).
 */
interface FactOverrides {
  readonly factors?: AuthenticationFacts['factors'];
  readonly emailVerified?: boolean;
  readonly authenticatedMinutesAgo?: number;
}

const FACTOR_NAMES = new Set(['email_code', 'password', 'passkey', 'oauth', 'totp', 'other']);

function overridesOf(body: unknown): FactOverrides {
  if (typeof body !== 'object' || body === null) return {};
  const raw = body as Record<string, unknown>;
  const factors = Array.isArray(raw.factors)
    ? raw.factors.filter((f): f is string => typeof f === 'string' && FACTOR_NAMES.has(f))
    : undefined;
  return {
    ...(factors === undefined || factors.length === 0
      ? {}
      : { factors: factors as AuthenticationFacts['factors'] }),
    ...(typeof raw.email_verified === 'boolean' ? { emailVerified: raw.email_verified } : {}),
    ...(typeof raw.authenticated_minutes_ago === 'number'
      ? { authenticatedMinutesAgo: raw.authenticated_minutes_ago }
      : {}),
  };
}

/** The fake provider, rebuilt as principals are minted; one switch for the provider-unavailable path. */
interface MintingProvider extends AuthenticationProvider {
  mint(
    profile: E2eProfile,
    overrides?: FactOverrides,
  ): { readonly token: string; readonly subject: string };
  expire(token: string): boolean;
  /** A new token for the same subject and profile: the same person signing in again. */
  renew(
    token: string,
    overrides?: FactOverrides,
  ): { readonly token: string; readonly subject: string } | undefined;
  /** FIX-HO-021: the same token, but its sign-in is now `minutes` old (the 15-minute rule). */
  age(token: string, minutes: number): boolean;
  unavailable(on: boolean): void;
  profileOf(subject: string): E2eProfile | undefined;
  subjectOf(token: string): string | undefined;
}

function createMintingProvider(): MintingProvider {
  const credentials = new Map<string, FakeIdentityRecord>();
  const profiles = new Map<string, E2eProfile>();
  let current: FakeAuthenticationProvider = createFakeAuthenticationProvider({ credentials: {} });
  let down = false;
  const rebuild = (): void => {
    // FIX-VS-009: each token also in a session JWT's three-part shape (tests/e2e
    // `harness/operations.ts`), which the staff apps' own server insists on
    current = createFakeAuthenticationProvider({
      credentials: Object.fromEntries(
        [...credentials].flatMap(([token, record]) => [
          [token, record],
          [`e2e.${token}.session`, record],
        ]),
      ),
    });
    if (down) current.setUnavailable(new Error('the E2E provider is switched off'));
  };
  return {
    name: 'fake',
    verify: (credential: AuthCredential) => current.verify(credential),
    mint(profile: E2eProfile, overrides?: FactOverrides) {
      const id = randomUUID();
      const token = `fixture-${id}`;
      const subject = `e2e-${profile}-${id}`;
      credentials.set(token, { subject, authentication: factsFor(profile, overrides) });
      profiles.set(subject, profile);
      rebuild();
      return { token, subject };
    },
    expire(token: string) {
      const record = credentials.get(token);
      if (record === undefined) return false;
      credentials.set(token, { ...record, expired: true });
      rebuild();
      return true;
    },
    age(token: string, minutes: number) {
      const record = credentials.get(token);
      if (record?.authentication === undefined) return false;
      credentials.set(token, {
        ...record,
        authentication: {
          ...record.authentication,
          authenticatedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
        },
      });
      rebuild();
      return true;
    },
    renew(token: string, overrides?: FactOverrides) {
      const record = credentials.get(token);
      if (record === undefined) return undefined;
      // the renewed token keeps the minted uuid (FIX-AUTH-CLIENT-RENEWAL-SUBJECT): the browser's
      // fixture adapter names the person by it, so the same person renews as the same subject
      const stem = /^fixture-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(
        token,
      )?.[1];
      const next = `fixture-${stem ?? randomUUID()}-${randomUUID().slice(0, 8)}`;
      credentials.set(next, {
        subject: record.subject,
        authentication: factsFor(profiles.get(record.subject) ?? 'homeowner', overrides),
      });
      rebuild();
      return { token: next, subject: record.subject };
    },
    unavailable(on: boolean) {
      down = on;
      if (on) current.setUnavailable(new Error('the E2E provider is switched off'));
      else current.setAvailable();
    },
    profileOf: (subject: string) => profiles.get(subject),
    subjectOf: (token: string) => credentials.get(token)?.subject,
  };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? {} : (JSON.parse(text) as unknown);
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** Gives the registered user behind a provider subject the platform_admin assignment; 0 when unknown. */
async function grantPlatformAdmin(database: Database, subject: string): Promise<number> {
  return database.transaction(async (tx) => {
    const result = await tx.query(
      `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
       SELECT a.user_id, r.id, 'platform'
         FROM identity.auth_identity_references a, identity.roles r
        WHERE a.subject = $1 AND r.key = 'platform_admin' AND r.scope_type = 'platform'
          AND NOT EXISTS (
            SELECT 1 FROM identity.role_assignments x
             WHERE x.user_id = a.user_id AND x.role_id = r.id AND x.revoked_at IS NULL)
       RETURNING id`,
      [subject],
    );
    if (result.rows.length > 0) return result.rows.length;
    const known = await tx.query(
      'SELECT 1 FROM identity.auth_identity_references WHERE subject = $1',
      [subject],
    );
    return known.rows.length;
  });
}

/** FIX-HO-017 D-12: the registered user behind a provider subject, if any. */
async function userOfSubject(database: Database, subject: string): Promise<string | undefined> {
  return database.transaction(async (tx) => {
    const found = await tx.query(
      'SELECT user_id FROM identity.auth_identity_references WHERE subject = $1',
      [subject],
    );
    return (found.rows[0] as { user_id?: string } | undefined)?.user_id;
  });
}

/** Adds the registered user behind a provider subject to a household as a plain `member`. */
async function addHouseholdMember(
  database: Database,
  householdId: string,
  subject: string,
): Promise<number> {
  return database.transaction(async (tx) => {
    const result = await tx.query(
      `INSERT INTO identity.household_members (household_id, user_id, household_role)
       SELECT $1, a.user_id, 'member'
         FROM identity.auth_identity_references a
        WHERE a.subject = $2
       RETURNING id`,
      [householdId, subject],
    );
    return result.rows.length;
  });
}

export async function startE2eApi(): Promise<{ close(): Promise<void> }> {
  const logger = createLogger({ identity: IDENTITY, sink: createStdoutSink(), level: 'warn' });
  const database = createDatabase({
    config: { DATABASE_URL: new SecretValue(databaseUrl()) },
    logger,
  });
  const admin = createDatabaseTestAdmin(database, {
    applyBundledMigrations: true,
    tables: BUNDLED_MIGRATION_TABLES,
    functions: BUNDLED_MIGRATION_FUNCTIONS,
  });
  await admin.assertDedicated();
  await admin.tearDown();
  await admin.setUp();
  const provider = createMintingProvider();
  // as the bootstrap: the process's one outbox over the repository's event contracts (FIX-ID-004 D7,
  // FIX-HOME-004 D6)
  const outbox = createOutbox({
    contracts: loadEventContracts({ repositoryRoot: repositoryRoot() }),
  });
  const composition = composeCustomerIdentity({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    // FIX-VS-003 part 2a: an E2E test value (one hour). The real value is the
    // ORGANIZATION_INVITATION_LIFETIME_MS setting (OD-W3-08; the owner's 7 days, 604800000): checked
    // by grep, `deploy/railway/development.json` and `staging.json` set it, no production manifest
    // exists yet and `bootstrap.ts` has no default, so an environment without the variable stays
    // fail-closed (IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE).
    organizationInvitationLifetimeMs: 3_600_000,
  });
  const application = composition.application;
  // as the bootstrap: the waitlist consent is read through the facade on its own pool (FIX-HOME-006 D8)
  const decisionDatabase = createDatabase({
    config: { DATABASE_URL: new SecretValue(databaseUrl()) },
    logger,
  });
  const identityFacade = createCustomerIdentityFacade({ database: decisionDatabase });
  const home = composeHomeIntelligence({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    waitlistConsent: createWaitlistConsentAdapter(identityFacade),
  });
  const homeGeography = createHomeIntelligenceFacade({ database: decisionDatabase });
  // FIX-FUL-006 (FIX-DIAG-010 H-5): the booking's property read on the decision pool, as the bootstrap
  const homeOnDecisionPool = composeHomeIntelligence({
    database: decisionDatabase,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    waitlistConsent: createWaitlistConsentAdapter(identityFacade),
  });

  // FIX-HO-004: the Diagnosis routes over the property facts of Home Intelligence (the bootstrap's
  // `propertyContext`), and a scripted safety port. With no script the port answers "no active
  // policy" as the real Trust & Risk does (a `review`, OD-W2-04); a test drives the other answers
  // through the control server, never the browser.
  // FIX-HO-005 D10: the real consent ledger behind the upload gate, a loopback storage a browser can
  // reach, and E2E media limits (test data; the real limits are OD-W2-02 and are not set)
  const storagePort = port('E2E_STORAGE_PORT', 4312);
  const storage = createE2eStorage({
    webOrigin: process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:3101',
    origin: () => `http://127.0.0.1:${String(storagePort)}`,
  });
  await storage.listen(storagePort);
  const diagnosis = diagnosisRoutesForTests({
    database,
    // FIX-DIAG-011 review M-1: the real staff-grant check, as the bootstrap binds it
    staffGrants: application.staffGrants,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    consent: createMediaConsentAdapter(identityFacade),
    // FIX-DIAG-010: the production trade-catalog adapter over Supply's facade on the decision pool
    tradeCatalog: createTradeCatalogAdapter(
      createMarketplaceSupplyFacade({ database: decisionDatabase }),
    ),
    // the production adapter: a reviewer is independent of the case (A-57)
    propertyAccess: createDiagnosisPropertyAccessAdapter(identityFacade),
    store: storage.store,
    mediaLimits: {
      allowedContentTypes: ['video/webm', 'audio/webm', 'image/jpeg', 'image/png'],
      maxSizeBytes: 5_000_000,
      maxPhotoSizeBytes: 1_000_000,
      maxAssetsPerCase: 4,
      maxDurationSeconds: null,
    },
    propertyContext: async (propertyId) => {
      let property;
      try {
        property = await home.queries.getProperty(propertyId);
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
        hasEquipment: async (equipmentId: string) => {
          try {
            await home.queries.getEquipment(propertyId, equipmentId);
            return true;
          } catch (error) {
            if (isAppError(error) && error.code === 'HOME_SUBJECT_NOT_FOUND') return false;
            throw error;
          }
        },
      };
    },
  });
  const scriptSafety = (outcome: string): boolean => {
    if (outcome === 'unresolved') diagnosis.safety.script(noActiveVersionError());
    else if (outcome === 'unavailable') diagnosis.safety.script(new Error('policy unavailable'));
    else if (outcome === 'allow' || outcome === 'deny' || outcome === 'review') {
      diagnosis.safety.script({
        policyName: 'diagnosis.safety-check',
        policyVersion: 'v1',
        outcome,
        reasonCodes: ['E2E_SCRIPTED'],
      });
    } else return false;
    return true;
  };
  scriptSafety('unresolved');

  // What grants property access after a property is created: Home Intelligence's PROPERTY_CREATED
  // event goes through the outbox, and Customer & Identity's real consumer
  // (`customer-identity.property-created`, run by `fixora-worker` in a deployment) calls
  // GrantPropertyAccess as its registered system actor. Here the real outbox dispatcher hands each
  // event to that consumer in-process through `consumeOnce` (no Redis, no queue), on a short timer
  // and on demand (`POST /outbox/drain`), so a test never depends on timing.
  const identityWorker = createCustomerIdentityWorker({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    retentionHolds: UNRESOLVED_RETENTION_HOLDS,
    accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
  });
  const consumers = identityWorker.consumers.filter((c) => c.name === PROPERTY_CREATED_CONSUMER);
  // FIX-VS-004 Part 2a: the Fulfillment consumers of `fixora-worker` (the suspension and block
  // consumers among them), fed by the same in-process dispatcher only while a spec switches them on
  // through `POST /fulfillment/consumers` (off by default, so no earlier spec changes behaviour)
  let fulfillmentConsumers: typeof consumers = [];
  // FIX-VS-005 Part 2a: the Service Execution consumers of `fixora-worker` (TECHNICIAN_ASSIGNED
  // creates the work order, TECHNICIAN_ARRIVED records the visit on it), switched the same way
  // through `POST /service/consumers` (off by default: the specs that create their work order through
  // the staff route keep the H-9 shape of FIX-SVC-004)
  let serviceConsumers: typeof consumers = [];
  // FIX-VS-010 Part 2a: the Engagement consumers of `fixora-worker` (a producer's event makes the
  // homeowner's notice) and the Operations case intake (a final failure opens a case), switched the
  // same way through `POST /engagement/consumers` (off by default: no earlier spec gets a notice)
  let engagementConsumers: typeof consumers = [];
  // FIX-VS-007 Part 2a: Commerce's consumers of `fixora-worker` (a completed job reaches Commerce),
  // switched through `POST /commerce/consumers` (off by default: no earlier spec's job reaches it)
  let commerceConsumers: typeof consumers = [];
  // FIX-VS-008 Part 2a: the Home Intelligence learning consumers of `fixora-worker` (the service
  // history and the technician-confirmed facts), switched through `POST /home/consumers` (off by
  // default: no earlier spec's completed job reaches the home's history)
  const homeLearning = createHomeLearning({ database, outbox, logger });
  // FIX-VS-012 Part 2a: the scripted partner and the worker's integration lane over it, switched
  // through `POST /partner/lane` (off by default: no earlier spec's event becomes a delivery)
  const partner = createE2ePartner({ database, outbox, logger });
  const dispatcher = createOutboxDispatcher({
    database,
    logger,
    publisher: {
      async publish(event) {
        for (const consumer of [
          ...consumers,
          ...fulfillmentConsumers,
          ...serviceConsumers,
          ...engagementConsumers,
          ...commerceConsumers,
          ...partner.consumers(),
        ]) {
          if (consumer.eventType !== event.event_type) continue;
          if (!consumer.versions.includes(event.event_version)) continue;
          // as the worker's runner: the consumer works under the event's correlation, caused by the
          // event, so what follows from a request is told apart from what the request itself wrote
          await runWithContext(
            { correlation_id: event.correlation_id, causation_id: event.event_id },
            () =>
              database.transaction((tx) =>
                consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
                  consumer.handle(handlerTx, event),
                ),
              ),
          );
        }
        await homeLearning.deliver(event);
      },
    },
    settings: {
      batchSize: 50,
      maxAttempts: 3,
      backoffBaseMs: 100,
      backoffMaxMs: 1_000,
      publishTimeoutMs: 10_000,
    },
  });
  const dispatching = new AbortController();
  // Every tick, the timer's and a drain's, goes through one queue. The claim is `FOR UPDATE SKIP
  // LOCKED`, so a drain that ran while the timer's tick held the rows (publishing, not yet
  // committed) claimed nothing and returned before the grant existed. Serialised, a drain starts
  // only after the in-flight tick committed, and then ticks until nothing is due.
  let ticks: Promise<unknown> = Promise.resolve();
  const serialTick = (): Promise<{ readonly claimed: number }> => {
    const next = ticks.then(() => dispatcher.tick());
    ticks = next.catch(() => undefined);
    return next;
  };
  const dispatchLoop = (async (): Promise<void> => {
    while (!dispatching.signal.aborted) {
      try {
        await serialTick();
      } catch (error) {
        logger.error('e2e outbox tick failed; the loop continues', { error: String(error) });
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        dispatching.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  })();

  // FIX-VS-003 part 2a: the REAL Marketplace Supply and Trust & Risk compositions of the bootstrap
  // (the same adapters over the decision pool), so a browser run reaches the real routes. The only
  // differences from production, all test-side: the evidence store is the loopback storage and the
  // evidence limits are E2E data (the real limits are OD-SUP-002-01 and are not set); the agreement
  // version is the interim label the environment serves outside production (OD-W3-01); the
  // technician compliance requirements stay unset until a test authors a FIXTURE policy version
  // through the control server, so the fail-closed state is the default.
  // FIX-TECH-003: the Fulfillment definitions join the declared set, as the bootstrap's do
  // FIX-VS-003 part 2b: and the Supply step policies, so the declared set is the bootstrap's
  const declaredPolicies = createDeclaredPolicies([
    ...POLICY_DEFINITIONS,
    ...FULFILLMENT_POLICY_DEFINITIONS,
    ...SUPPLY_POLICY_DEFINITIONS,
    ...SERVICE_POLICY_DEFINITIONS,
    // FIX-VS-007 Part 2a: and Commerce's, as the bootstrap's; no version is active until a spec asks
    ...COMMERCE_POLICY_DEFINITIONS,
  ]);
  const trustRisk = composeTrustRisk({
    database,
    declared: declaredPolicies,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
  });
  const trustRiskReads = composeTrustRisk({
    database: decisionDatabase,
    declared: declaredPolicies,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
  });
  const trustRiskFacade = createTrustRiskFacade({
    database: decisionDatabase,
    declared: declaredPolicies,
    logger,
    telemetry: NOOP_TELEMETRY,
    serviceVersion: IDENTITY.service_version,
    // as the bootstrap (FIX-FUL-002): the decided values of these three Fulfillment policies may be read
    // FIX-TECH-012: and the completion evidence policy of Service Execution, as the bootstrap
    decidedValuesPolicies: [
      ...FULFILLMENT_DECIDED_VALUE_POLICIES,
      ...SERVICE_DECIDED_VALUE_POLICIES,
      // FIX-VS-007 Part 2a: and the fee rate of the version a charge took, as the bootstrap
      ...COMMERCE_DECIDED_VALUE_POLICIES,
    ],
  });
  // No version of an onboarding step policy is active here, so the REAL step gate answers "undetermined"
  // and every step confirmation fails closed. A test may switch the gate to a fixture "allow" through
  // the control server (as the Part 1 suite's harness gate does) after proving the refusal.
  const realStepGate = createStepGateAdapter(trustRiskFacade);
  let stepGateFixtureAllow = false;
  const stepGate: typeof realStepGate = {
    evaluate: (request) =>
      stepGateFixtureAllow
        ? Promise.resolve({
            policyName: request.policyName,
            policyVersion: 1,
            outcome: 'allow' as const,
            reasonCodes: [],
          })
        : realStepGate.evaluate(request),
  };
  const supplyApplication = createSupplyApplication({
    ...supplyApplicationOptions({
      database,
      logger,
      telemetry: NOOP_TELEMETRY,
      deciderScope: createDeciderScopeAdapter(identityFacade),
      stepGate,
      serviceArea: createServiceAreaAdapter(homeGeography),
      requirements: createRequirementsAdapter(
        createComplianceRequirementsReader({
          database: decisionDatabase,
          declared: declaredPolicies,
          logger,
          telemetry: NOOP_TELEMETRY,
          serviceVersion: IDENTITY.service_version,
        }),
      ),
      blocks: createEligibilityBlockAdapter(
        createEligibilityBlockStateReader({ database: decisionDatabase, logger }),
      ),
      outbox,
      objectStore: storage.store,
      agreementVersion: () => interimAgreementVersion(IDENTITY.environment),
    }),
    evidenceLimits: { allowedContentTypes: ['application/pdf'], maxSizeBytes: 1_000_000 },
  });
  // FIX-TECH-003 (closes the TECH-002 hand-off F-1): the REAL Marketplace Fulfillment application and
  // routes, composed as the bootstrap composes them (real policy adapter over the Trust & Risk
  // facade, real candidate pool over the Supply facade and the Trust & Risk readers). Only the
  // INPUTS no route creates yet (a service request, its offers, the technician's eligibility facts)
  // are seeded by the control server below; every read and write under test is the real route.
  // FIX-SVC-008 review MAJOR-1 (P1): the request facts the part's equipment check reads, on the
  // decision pool as the bootstrap's `fulfillmentForService`
  const decisionFulfillmentLookups = composeFulfillmentApplication({
    database: decisionDatabase,
    logger,
    outbox,
  }).lookups;
  // FIX-DIAG-010 review item 3 (ADR-0011 P1): the booking's Diagnosis read on the decision pool
  const diagnosisBooking = createDiagnosisBookingReader({ database: decisionDatabase });
  const fulfillmentSupply = createMarketplaceSupplyFacade({ database: decisionDatabase });
  const fulfillment = composeFulfillmentApplication({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    // FIX-TECH-020, FIX-FUL-006: the zone of a service region, from Home Intelligence's own query on
    // the decision pool; displayed to technicians and read by the booking rule. API-only wiring, not
    // a port of the shared spread
    regionTimeZones: createRegionTimeZoneAdapter(homeOnDecisionPool.queries),
    jobParties: createJobPartiesAdapter(fulfillmentSupply, identityFacade),
    areaTechnicians: createAreaTechniciansAdapter(fulfillmentSupply),
    acceptPlaceholderValues: acceptPlaceholderValues(IDENTITY.environment),
    // FIX-FUL-009 review M1: the shared wiring, as both bootstraps compose it
    ...composeFulfillmentPorts({
      decisionDatabase,
      declared: declaredPolicies,
      logger,
      telemetry: NOOP_TELEMETRY,
      serviceVersion: IDENTITY.service_version,
    }),
  });
  // FIX-VS-004 Part 2a: the worker side of Fulfillment, composed as `fixora-worker` composes it with
  // the switch `FULFILLMENT_MATCHING_ENABLED` on (the same jobs over the same shared ports, on the
  // decision pool), but run ON DEMAND by the control server instead of every minute: the named
  // stand-in for the worker's schedule (`POST /fulfillment/jobs/run`). A run may be told to happen
  // `advance_minutes` later than the wall clock (the jobs' own clock option, as the FIX-FUL-009 suite
  // drives them), because an offer's two hours cannot pass in a browser run; the API keeps the wall
  // clock. The consumers are the switchable set the dispatcher above feeds.
  let jobClockOffsetMs = 0;
  const jobClock = (): Date => new Date(Date.now() + jobClockOffsetMs);
  const fulfillmentWorker = createFulfillmentWorker({
    database,
    logger,
    outbox,
    ...composeFulfillmentPorts({
      decisionDatabase,
      declared: declaredPolicies,
      logger,
      telemetry: NOOP_TELEMETRY,
      serviceVersion: IDENTITY.service_version,
      clock: jobClock,
    }),
    matching: { wired: true },
    jobs: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 },
    retry: { maxConsecutiveFailures: 3, backoffBaseMs: 60_000, backoffMaxMs: 600_000 },
    clock: jobClock,
  });
  const fulfillmentJobs = {
    match: fulfillmentWorker.matchServiceRequest,
    retry: fulfillmentWorker.dispatchRetry,
    expire: fulfillmentWorker.expireJobOffers,
  } as const;
  const overrideScope = composeOverrideScope({
    decisionDatabase,
    blockSubject: (blockId) => trustRiskReads.queries.getEligibilityBlockSubject(blockId),
    memberships: identityFacade,
    logger,
  });
  // test-only actors of the fixture policy authoring (as the Part 1 suite's `creator` and `approver`)
  const policyCreator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
  const policyApprover = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const risk = trustRisk.commands;
  /**
   * Authors, validates, approves and activates a FIXTURE technician compliance version (opaque
   * codes). The two-person rule is deliberately exercised, not bypassed: creation and validation by
   * one actor, approval and activation by a different one, with `approverIsSoleHolder: false`. The
   * `environment` argument is the approval command's own input (the Part 1 suite passes 'staging'
   * too); it is not the API route's 'development', which only labels the override route, and no
   * approval rule in this composition keys on it.
   */
  const activateVersion = (
    policyName: string,
    values: Record<string, unknown>,
    reason = 'E2E fixture policy',
  ): Promise<{ readonly id: string; readonly version: number }> =>
    inContext(async () => {
      const created = await database.transaction((tx) =>
        risk.createPolicyVersion(tx, {
          policyName,
          scope: {},
          values,
          effectiveFrom: null,
          effectiveTo: null,
          actor: policyCreator,
        }),
      );
      const validated = await database.transaction((tx) =>
        risk.validatePolicyVersion(tx, {
          versionId: created.policy_version_id,
          expectedVersion: created.version,
          actor: policyCreator,
        }),
      );
      const approved = await database.transaction((tx) =>
        risk.approvePolicyVersion(tx, {
          versionId: created.policy_version_id,
          expectedVersion: validated.version,
          reason,
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: policyApprover,
        }),
      );
      const active = await database.transaction((tx) =>
        risk.activatePolicyVersion(tx, {
          environment: 'development' as const,
          versionId: approved.policy_version_id,
          expectedVersion: approved.version,
          reason,
          actor: policyApprover,
        }),
      );
      return { id: active.policy_version_id, version: active.version };
    });
  /**
   * FIX-FUL-007 review m7: the FIXTURE scheduling version a spec activated, so activation is idempotent
   * (a second call while it is active does nothing) and the spec can retire it in its teardown.
   */
  let schedulingFixture: { readonly id: string; readonly version: number } | undefined;
  /** FIX-FUL-006: the FIXTURE booking-blocks version activated with it, retired with it. */
  let blocksFixture: { readonly id: string; readonly version: number } | undefined;
  /** FIX-TECH-012: the FIXTURE completion evidence version a spec activated, retired by the spec. */
  let completionFixture: { readonly id: string; readonly version: number } | undefined;
  /** FIX-VS-007 Part 2a: the FIXTURE versions of Commerce's three rules, retired by the spec. */
  let commerceFixtures: readonly { readonly id: string; readonly version: number }[] = [];
  // G-SVC-006-1 (OD-W6-05): the test server starts with a sample minimum, so the browser tests
  // meet the rule; its recorded reason says it is a placeholder
  await activateVersion(
    'service.minimum-job-price',
    { ...SAMPLE_MINIMUM_PRICE },
    SAMPLE_MINIMUM_PRICE_REASON,
  );
  const activateFixturePolicy = async (codes: readonly string[]): Promise<void> => {
    await activateVersion(technicianCompliancePolicy.name, {
      requiredCredentialCodes: [...codes],
      requiredSkillIds: [],
    });
  };
  /** A staff block on a technician (the block feed's input); the clear is the real override route. */
  const createFixtureBlock = (technicianId: string, staffUserId: string): Promise<string> =>
    inContext(async () => {
      const made = await database.transaction((tx) =>
        risk.createEligibilityBlock(tx, {
          subject: { type: 'technician', id: technicianId },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          // FIX-RISK-014 D-3: a person's block records a reason
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: { type: 'user', id: staffUserId },
        }),
      );
      return made.block.id;
    });

  // FIX-ENG-002: the Engagement application of the routes, as the bootstrap; FIX-HO-017 D-12: the
  // control server delivers notices through the same instance (`POST /engagement/notices`)
  const engagementApplication = composeEngagementApplication({
    database,
    logger,
    outbox, // FIX-ENG-004 D-3, as the bootstrap
    contactFacts: createEngagementContactFactsAdapter(identityFacade),
  });
  // FIX-CON-009: the lookups of a Fulfillment instance on the decision pool (P1), for the job report
  const reportFulfillment = composeFulfillmentApplication({
    database: decisionDatabase,
    logger,
    outbox,
  });
  const authorizer = createE2eAuthorizer({
    real: composition.authorizer,
    profileOf: (subject) => provider.profileOf(subject),
  });
  const webOrigin = process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:3101';
  const serviceOnDecisionPool = composeServiceApplication({
    database: decisionDatabase,
    logger,
    outbox, // never used: only the lookups of this instance are read
  });
  // FIX-OPS-002 Part 2: hoisted so the Operations manual-action ports reach the same application
  // (FIX-HO-015: also the service history's text reads)
  const serviceExecutionApplication = composeServiceApplication({
    database,
    // FIX-SVC-007 D-5: refused completions recorded on the decision pool, as the bootstrap
    refusalDatabase: decisionDatabase,
    logger,
    outbox, // FIX-SVC-004 D-4, as the bootstrap
    // as the bootstrap: the lookups of a Fulfillment instance on the decision pool (P1)
    fulfillment: createServiceFulfillmentAdapter(
      composeFulfillmentApplication({ database: decisionDatabase, logger, outbox }).lookups,
    ),
    technicians: createServiceTechnicianAdapter(fulfillmentSupply),
    trades: createServiceTradeAdapter(fulfillmentSupply),
    // as the bootstrap: without it no path is confirmed and no work order closed by staff
    propertyAccess: createServicePropertyAccessAdapter(identityFacade),
    // test data, not the decided limits (OD-SVC-001-01 is configuration of a deployed API)
    objectStore: storage.store,
    evidenceLimits: {
      allowedContentTypes: ['image/jpeg', 'image/png'],
      maxSizeBytes: 100_000,
    },
    // FIX-TECH-012: the production completion policy adapter over the real Trust & Risk
    // facade, as the bootstrap; no version is active until a spec activates a FIXTURE one
    policy: createServicePolicyAdapter(trustRiskFacade),
    // FIX-HO-014 H-6: as the bootstrap, the interim sign-off statement version this
    // environment serves (development: served; production would read null, OD-W7-13)
    signoffStatementVersion: interimSignoffStatementVersion(IDENTITY.environment),
    // G-SVC-006-1: as the bootstrap, a sample minimum job price acts outside production
    acceptPlaceholderValues: acceptPlaceholderValues(IDENTITY.environment),
    minimumPriceAlert,
  });
  // FIX-VS-005 Part 2a: the worker side of Service Execution, composed as `fixora-worker` composes it
  // (the outbox sink, the lookups of a Fulfillment instance on the decision pool); its consumers are
  // the switchable set the dispatcher above feeds (`POST /service/consumers`)
  const serviceWorker = createServiceWorker({
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    fulfillment: createServiceFulfillmentAdapter(
      composeFulfillmentApplication({ database: decisionDatabase, logger, outbox }).lookups,
    ),
  });
  // FIX-VS-010 Part 2a (plan P2a-4, P2a-5): the Engagement worker and the Operations case intake,
  // wired as `fixora-worker` wires them (`apps/worker/src/engagement-composition.ts`, which an
  // application may not import): contact facts and recipients on the decision pool, the worker's
  // engineering settings, no email channel, promotional delivery off. The jobs run ON DEMAND
  // (`POST /engagement/jobs/run`) in place of the worker's one-minute schedule.
  const caseOwners = createDiagnosisCaseOwnerReader({ database: decisionDatabase });
  const decisionServiceLookups = composeServiceApplication({
    database: decisionDatabase,
    logger,
    outbox, // never used: only the lookups of this instance are read
  }).lookups;
  const engagementWorker = createEngagementWorker({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    contactFacts: createContactFactsAdapter(identityFacade),
    deliveryAddress: createDeliveryAddressAdapter(identityFacade),
    recipients: Object.freeze({
      diagnosticCaseOwner: async (id: string) => (await caseOwners.caseOwner(id)) ?? null,
      serviceRequestRequester: async (id: string) =>
        (await decisionFulfillmentLookups.requestFacts(id))?.requesterUserId ?? null,
      // keep in step with createNoticeRecipients (apps/worker/src/engagement-composition.ts)
      homeownerQuestionAnswerer: async (id: string) => {
        const question = await decisionFulfillmentLookups.homeownerQuestion(id);
        if (question === undefined) return null;
        if (question.waitsFor === null) return { userId: null };
        const { requesterUserId, propertyId } = question.waitsFor;
        const { propertyIds } = await identityFacade.getPropertyAccess(requesterUserId);
        return { userId: propertyIds.includes(propertyId) ? requesterUserId : null };
      },
      companyAdministrators: (id: string) => identityFacade.listOrganizationAdministrators(id),
      workOrderServiceRequest: async (id: string) =>
        (await decisionServiceLookups.workOrderFacts(id))?.serviceRequestId ?? null,
    }),
    ...validateDeliverySettings(
      { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 },
      {
        maxAttempts: 3,
        settingsVersion: 1,
        backoffBaseMs: 60_000,
        backoffMaxMs: 900_000,
        staleSentAfterMs: 900_000,
      },
    ),
  });
  const engagementJobs = {
    send: engagementWorker.sendNotificationJob,
    retry: engagementWorker.retryDeliveryJob,
  } as const;
  const operationsIntake = createOperationsCaseIntake({ outbox, logger });
  const payments = createE2ePayments();
  const commerceApplication = composeCommerceApplication({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    approvedScope: createApprovedScopeAdapter(
      createServiceExecutionFacade({ database: decisionDatabase }),
    ),
    parties: createPaymentPartiesAdapter({
      requestFacts: (id) => decisionFulfillmentLookups.requestFacts(id),
      assignmentContext: (id) => decisionFulfillmentLookups.assignmentContext(id),
      supply: fulfillmentSupply,
    }),
    memberships: createOrganizationMembershipAdapter(identityFacade),
    staffStanding: createStaffStandingAdapter(application.staffGrants),
    policy: createCommercePolicyAdapter(trustRiskFacade),
    riskHolds: createPayoutRiskAdapter(
      createEligibilityBlockStateReader({ database: decisionDatabase, logger }),
    ),
    workOrderClaims: createWorkOrderClaimsAdapter(
      createOpenClaimStateReader({ database: decisionDatabase, logger }),
    ),
    providers: payments.providers,
    entryClientKey: E2E_ENTRY_CLIENT_KEY,
    payeeCompanies: createPayeeCompanyAdapter(fulfillmentSupply),
    technicianWork: createTechnicianWorkAdapter({
      supply: fulfillmentSupply,
      completedWork: createServiceExecutionCompletedWork({ database: decisionDatabase }),
    }),
    // FIX-COM-005 box 4: the records a staff charge of a kept hold may name
    workRecords: createWorkRecordsAdapter({
      jobRecords: createServiceExecutionJobRecords({ database: decisionDatabase }),
      arrivedVisits: (id) => decisionFulfillmentLookups.arrivedVisitsOfAssignment(id),
    }),
  });
  const server = createApiServer({
    router: createRouter(
      apiRoutes(
        IDENTITY,
        { checks: [], checkTimeoutMs: 1000, draining: () => false },
        {
          supply: {
            application: supplyApplication,
            regionExists: createServiceRegionCheck(homeGeography),
            listServiceRegions: () => homeGeography.listServiceRegions(),
          },
          // FIX-ENG-002: the Engagement routes over the real application, as the bootstrap
          engagement: { application: engagementApplication },
          // FIX-ECO-002: the Ecosystem staff routes; FIX-VS-012 Part 2a: over the scripted partner
          ecosystem: { application: partner.application },
          // FIX-PLAT-009: the staff reads of platform records, on the request pool, as the bootstrap
          platformRecords: { reads: createPlatformRecordReads({ database }) },
          // FIX-PLAT-010: the feature flag administration, as the bootstrap (no flag declared)
          featureFlags: composeFeatureFlagRoutes({
            database,
            catalog: composeFlagCatalog([]),
            staffGrants: application.staffGrants,
          }),
          // G-PROD-006-4: what the apps report about failed browser sign-ins
          browserSignIn: {
            take: createBrowserSignInReports({ database, logger, telemetry: NOOP_TELEMETRY }),
          },
          // FIX-MGMT-008 Part 2: the business settings; the contact is read again at every request, so
          // a browser test sees an activation at once
          businessSettings: composeBusinessSettingRoutes({
            database,
            staffGrants: application.staffGrants,
            environment: IDENTITY.environment,
            contactTtlMs: 0,
          }),
          // G-PLAT-EVT-REDELIVER-1: the operator's event redelivery requests (the worker delivers)
          eventRedeliveries: {
            redeliveries: createEventRedeliveries({
              database,
              markerWindow: CONSUMER_MARKER_WINDOW,
            }),
          },
          // FIX-OPS-002 Part 1: the Operations routes, as the bootstrap (no escalation reason)
          operations: {
            application: composeOperationsApplication({
              database,
              logger,
              escalationReasons: ESCALATION_REASONS,
              // FIX-OPS-004 D-12: the case events through the process's outbox
              outbox,
              // FIX-OPS-002 Part 2: the manual-action ports, as the bootstrap
              manualActionPorts: createManualActionPorts({
                database,
                fulfillment,
                serviceExecution: serviceExecutionApplication,
                supply: supplyApplication,
              }),
            }),
          },
          // FIX-INT-002: the Intelligence staff routes, as the bootstrap (no minimum group size)
          intelligence: composeIntelligenceRoutes({ database, logger }),
          // FIX-GROW-002: the Growth routes, as the bootstrap (ports on the decision pool)
          growth: {
            application: composeGrowthApplication({
              database,
              logger,
              outbox,
              ports: composeGrowthPorts({
                contactFacts: identityFacade,
                propertyRegion: {
                  getProperty: (propertyId) => homeOnDecisionPool.queries.getProperty(propertyId),
                  listServiceRegions: () => homeGeography.listServiceRegions(),
                },
                policy: trustRiskFacade,
                staffGrants: application.staffGrants,
              }),
            }),
          },
          // FIX-TECH-013: the Commerce routes as the bootstrap composes them: Commerce itself on the
          // request pool, its ports on the decision pool. FIX-HO-013 H-3: the payment provider is the
          // scripted fake (`e2e-payments.ts`), which answers only what a spec set beforehand. No
          // Commerce policy version is active until a spec asks (FIX-VS-007 Part 2a), so a charge, a
          // refund and a payout release fail closed exactly as in the bootstrap
          commerce: {
            application: commerceApplication,
            contractorExists: (contractorId) => fulfillmentSupply.contractorExists(contractorId),
          },
          // FIX-VS-007 Part 2a: the provider's reports on the real webhook route, as the bootstrap
          // composes it, with the test verifier in place of the provider's signature
          payments: {
            provider: payments.providers.provider,
            verifier: createTestWebhookVerifier({ secret: E2E_REPORT_SECRET }),
            database,
            recorder: commerceApplication.providerWebhooks.recorder,
            payeeChanged: commerceApplication.payeeStatus.askAfterReport,
          },
          // FIX-CON-009: the job report, three owner reads on the decision pool, as the bootstrap
          contractorJobReport: {
            contractorExists: (contractorId) => fulfillmentSupply.contractorExists(contractorId),
            readJobReport: composeContractorJobReport({
              technicianIdsOfContractor: (contractorId) =>
                fulfillmentSupply.technicianIdsOfContractor(contractorId),
              assignmentCountsOfTechnicians: (ids) =>
                reportFulfillment.lookups.assignmentCountsOfTechnicians(ids),
              countWorkOrdersOfTechnicians: createServiceExecutionWorkOrderCounts({
                database: decisionDatabase,
              }).countWorkOrdersOfTechnicians,
            }),
          },
          // FIX-SVC-002: the Service Execution routes over the real application (FIX-TECH-010: with the
          // loopback store and E2E evidence limits)
          serviceExecution: {
            application: serviceExecutionApplication,
            requestProperty: async (serviceRequestId) =>
              (await fulfillment.lookups.requestFacts(serviceRequestId))?.propertyId,
            contractorOfTechnician: async (technicianId) =>
              (await fulfillmentSupply.technicianAffiliation(technicianId))?.contractorId,
            contractorExists: (contractorId) => fulfillmentSupply.contractorExists(contractorId),
            // FIX-SVC-008 D-2 (S4, P1; review MAJOR-1): as the bootstrap, on the decision pool
            workOrderEquipmentIds: composeWorkOrderEquipment({
              workOrderFacts: serviceOnDecisionPool.lookups.workOrderFacts,
              requestFacts: (id) => decisionFulfillmentLookups.requestFacts(id),
              home: homeOnDecisionPool,
            }),
          },
          fulfillment: {
            application: fulfillment,
            contractorOfTechnician: async (technicianId) =>
              (await fulfillmentSupply.technicianAffiliation(technicianId))?.contractorId,
            contractorsOfUser: async (userId) =>
              (await fulfillmentSupply.techniciansOfUser(userId)).map((row) => row.contractorId),
            activeTechnicianIdsOfUser: activeTechnicianIdsOf(fulfillmentSupply),
            workOfRequests: createServiceExecutionVisitWork({ database: decisionDatabase })
              .workOfRequests,
            technicianBrief: composeTechnicianBrief({ diagnosis: diagnosis.application, home }),
            // FIX-DIAG-010 (D-9): the production reader, the case and its published result's trade
            diagnosisCase: (caseId, propertyId) =>
              readBookingCase(diagnosisBooking, caseId, propertyId),
            // FIX-FUL-006 (D-4; FIX-DIAG-010 H-5): the production reader, on the decision pool
            propertyArea: createBookingAreaReader({
              getProperty: (propertyId) => homeOnDecisionPool.queries.getProperty(propertyId),
              getGeographyPath: (id) => homeGeography.getGeographyPath(id),
            }),
          },
          customerIdentity: application,
          organization: {
            application,
            organizations: composeOrganizationConfirmation({ decisionDatabase }),
          },
          homeIntelligence: {
            application: home,
            propertyAccess: composition.propertyAccess,
            // FIX-HO-015: as the bootstrap, over Fulfillment's request read and Service Execution's
            // household reads
            serviceHistoryText: composeServiceHistoryText({
              requests: fulfillment.queries,
              workOrders: serviceExecutionApplication.queries,
            }),
          },
          diagnosis: {
            ...diagnosis,
            // FIX-DIAG-013: as the bootstrap; no reader is composed, so a label read is not available
            workOrderLabels: composeWorkOrderLabels({
              permission: TECHNICIAN_WORK_ORDER_RECORD.permission,
              workOrderFacts: (id) => serviceOnDecisionPool.lookups.workOrderFacts(id),
              contractorOfTechnician: async (technicianId) =>
                (await fulfillmentSupply.technicianAffiliation(technicianId))?.contractorId,
              getWorkOrder: (viewer, id) =>
                serviceExecutionApplication.queries.getWorkOrder(viewer, id),
              requestFacts: (id) => decisionFulfillmentLookups.requestFacts(id),
            }),
          },
          trustRisk: {
            application: trustRisk,
            geography: (id) => homeGeography.getGeographyPath(id),
            activeTrade: (id) => fulfillmentSupply.activeTradeExists(id),
            isSoleActivePlatformHolder: (userId, permissionKey) =>
              identityFacade.isSoleActivePlatformHolder(userId, permissionKey),
            overrideScope,
            // FIX-RISK-007 D-7: as the bootstrap, Service Execution's facade on the decision pool
            incidentWorkOrder: createIncidentWorkOrderReader(
              createServiceExecutionFacade({ database: decisionDatabase }),
            ),
            // FIX-RISK-014 D-4: as the bootstrap, Supply's facade on the decision pool
            blockSubject: createBlockSubjectReader(
              createMarketplaceSupplyFacade({ database: decisionDatabase }),
            ),
            holdSubject: createHoldSubjectReader(identityFacade, homeGeography),
            environment: 'development',
            telemetry: NOOP_TELEMETRY,
          },
        },
      ),
    ),
    // FIX-HO-020 AC-2: the request lines, as production writes them, so a browser test can find a
    // client report's correlation id in the server's own telemetry (the rest of the server stays quiet)
    logger: createLogger({ identity: IDENTITY, sink: createStdoutSink(), level: 'info' }),
    telemetry: NOOP_TELEMETRY,
    database,
    provider,
    authorizer,
    actorResolver: composition.actorResolver,
    accountVerifier: composition.accountVerifier,
    settings: {
      bodyLimitBytes: 16_384,
      requestTimeoutMs: 10_000,
      cors: parseCorsOrigins(webOrigin, 'development'),
    },
  });
  await server.listen(port('E2E_API_PORT', 4310), '127.0.0.1');

  const control = createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (request.method === 'POST' && url.pathname === '/principals') {
          const body = await readJson(request);
          const profile = (body as { profile?: unknown }).profile;
          if (!isE2eProfile(profile)) {
            send(response, 400, { error: 'unknown profile' });
            return;
          }
          send(response, 201, provider.mint(profile, overridesOf(body)));
          return;
        }
        const expire = /^\/principals\/([A-Za-z0-9-]+)\/expire$/.exec(url.pathname);
        if (request.method === 'POST' && expire !== null) {
          send(response, provider.expire(expire[1] ?? '') ? 204 : 404, {});
          return;
        }
        const age = /^\/principals\/([A-Za-z0-9-]+)\/age$/.exec(url.pathname);
        if (request.method === 'POST' && age !== null) {
          const minutes = ((await readJson(request)) as { minutes?: unknown }).minutes;
          const done = typeof minutes === 'number' && provider.age(age[1] ?? '', minutes);
          send(response, done ? 204 : 404, {});
          return;
        }
        const renew = /^\/principals\/([A-Za-z0-9-]+)\/renew$/.exec(url.pathname);
        if (request.method === 'POST' && renew !== null) {
          const renewed = provider.renew(renew[1] ?? '', overridesOf(await readJson(request)));
          send(response, renewed === undefined ? 404 : 201, renewed ?? {});
          return;
        }
        // FIX-HO-002 D11 (spike result: the application's assignRole needs a registered operator, and
        // the first platform_admin has none, so the fixture is seeded the way FIX-ID-005's own
        // fixtures are): the registered user of a token gets the platform_admin assignment.
        const admin = /^\/principals\/([A-Za-z0-9-]+)\/platform-admin$/.exec(url.pathname);
        if (request.method === 'POST' && admin !== null) {
          const subject = provider.subjectOf(admin[1] ?? '');
          const done = subject === undefined ? 0 : await grantPlatformAdmin(database, subject);
          send(response, done === 0 ? 404 : 204, {});
          return;
        }
        // Invitations fail closed (IDENTITY_INVITATIONS_UNAVAILABLE, OD-ID-002-01 open), so a household
        // member is seeded as a household_members row, as FIX-HOME-005's real-actor fixtures do.
        const member = /^\/households\/([0-9a-f-]{36})\/members$/.exec(url.pathname);
        if (request.method === 'POST' && member !== null) {
          const body = (await readJson(request)) as { token?: unknown };
          const subject =
            typeof body.token === 'string' ? provider.subjectOf(body.token) : undefined;
          const done =
            subject === undefined
              ? 0
              : await addHouseholdMember(database, member[1] ?? '', subject);
          send(response, done === 0 ? 404 : 204, {});
          return;
        }
        // FIX-HO-004: scripts the answer of the safety port (`unresolved` is the default: no active
        // policy, as the real system answers until OD-W2-04 is decided).
        if (request.method === 'POST' && url.pathname === '/diagnosis/safety') {
          const body = (await readJson(request)) as { outcome?: unknown };
          const done = typeof body.outcome === 'string' && scriptSafety(body.outcome);
          send(response, done ? 204 : 400, {});
          return;
        }
        // G-HO-004-1: asks one more safety question, whose yes is a danger, until told to stop
        if (request.method === 'POST' && url.pathname === '/diagnosis/safety-question') {
          const body = (await readJson(request)) as { case_id?: unknown };
          if (typeof body.case_id === 'string') await diagnosis.safetyQuestion.ask(body.case_id);
          else diagnosis.safetyQuestion.stop();
          send(response, 204, {});
          return;
        }
        // FIX-HO-006 D8: one step of the scripted pipeline, by the real commands as the AI worker
        if (request.method === 'POST' && url.pathname === '/diagnosis/advance') {
          const body = (await readJson(request)) as { case_id?: unknown; step?: unknown };
          if (typeof body.case_id !== 'string' || !isPipelineStep(body.step)) {
            send(response, 400, {});
            return;
          }
          try {
            send(
              response,
              200,
              await advanceCase(diagnosis.application, database, body.case_id, body.step),
            );
          } catch (error) {
            send(response, 409, { code: isAppError(error) ? error.code : 'ERROR' });
          }
          return;
        }
        // FIX-HO-006 D8: the governed waiting age (`maxWaitSeconds`); `null` is the open default
        if (request.method === 'POST' && url.pathname === '/diagnosis/max-wait') {
          const body = (await readJson(request)) as { seconds?: unknown };
          if (body.seconds !== null && !(typeof body.seconds === 'number' && body.seconds >= 1)) {
            send(response, 400, {});
            return;
          }
          diagnosis.settings.maxWaitSeconds = body.seconds;
          send(response, 204, {});
          return;
        }
        // FIX-HO-005: the loopback storage controls (counts and sizes only, never a key or a link)
        if (request.method === 'POST' && url.pathname === '/storage/expire-links') {
          storage.expireLinks();
          send(response, 204, {});
          return;
        }
        if (request.method === 'POST' && url.pathname === '/storage/refuse') {
          const body = (await readJson(request)) as { count?: unknown };
          const count = typeof body.count === 'number' ? body.count : 0;
          storage.refuseNext(Math.max(0, Math.min(10, Math.trunc(count))));
          send(response, 204, {});
          return;
        }
        if (request.method === 'GET' && url.pathname === '/storage/objects') {
          send(response, 200, storage.objects());
          return;
        }
        if (request.method === 'POST' && url.pathname === '/provider/unavailable') {
          provider.unavailable(true);
          send(response, 204, {});
          return;
        }
        if (request.method === 'POST' && url.pathname === '/provider/available') {
          provider.unavailable(false);
          send(response, 204, {});
          return;
        }
        if (request.method === 'POST' && url.pathname === '/outbox/drain') {
          // ticks until nothing is due, so every event recorded so far has reached its consumer
          for (let pass = 0; pass < 20; pass += 1) {
            if ((await serialTick()).claimed === 0) break;
          }
          send(response, 204, {});
          return;
        }
        // FIX-VS-001 part 2: read-only evidence of one correlation identifier (AC-02), the audit and
        // outbox rows the browser's request left. Ids and names only, never a payload.
        if (request.method === 'GET' && url.pathname === '/rows/by-correlation') {
          const correlation = url.searchParams.get('id') ?? '';
          if (!/^[0-9a-f-]{36}$/.test(correlation)) {
            send(response, 400, {});
            return;
          }
          const rows = await database.transaction(async (tx) => {
            const audit = await tx.query(
              `SELECT action, actor_type, actor_id, request_id, correlation_id
                 FROM platform.audit_events WHERE correlation_id = $1 ORDER BY occurred_at`,
              [correlation],
            );
            const outbox = await tx.query(
              `SELECT id, event_type, correlation_id, causation_id, market_id, (published_at IS NOT NULL) AS published
                 FROM platform.outbox_events WHERE correlation_id = $1 ORDER BY recorded_at`,
              [correlation],
            );
            return { audit: audit.rows, outbox: outbox.rows };
          });
          send(response, 200, rows);
          return;
        }
        // FIX-VS-003 part 2a: the FIXTURE technician compliance version (opaque codes, no founder value)
        // authored through Trust & Risk's own commands; until a test calls this nobody is eligible.
        if (request.method === 'POST' && url.pathname === '/supply/fixture-policy') {
          const body = (await readJson(request)) as { codes?: unknown };
          const codes = Array.isArray(body.codes)
            ? body.codes.filter(
                (c): c is string => typeof c === 'string' && /^[A-Z0-9_]{3,64}$/.test(c),
              )
            : [];
          if (codes.length === 0) {
            send(response, 400, {});
            return;
          }
          await activateFixturePolicy(codes);
          send(response, 204, {});
          return;
        }
        // FIX-VS-003 part 2a: the fixture step gate (OD-W3-10 undefined): `allow` true switches it on
        if (request.method === 'POST' && url.pathname === '/supply/step-gate') {
          const body = (await readJson(request)) as { allow?: unknown };
          if (typeof body.allow !== 'boolean') {
            send(response, 400, {});
            return;
          }
          stepGateFixtureAllow = body.allow;
          send(response, 204, {});
          return;
        }
        // FIX-VS-003 part 2a: one staff block on a technician (the override route is the real one)
        if (request.method === 'POST' && url.pathname === '/supply/blocks') {
          const body = (await readJson(request)) as { technician_id?: unknown; token?: unknown };
          const subject =
            typeof body.token === 'string' ? provider.subjectOf(body.token) : undefined;
          const technicianId = body.technician_id;
          if (subject === undefined || typeof technicianId !== 'string') {
            send(response, 400, {});
            return;
          }
          const users = await database.transaction((tx) =>
            tx.query('SELECT user_id FROM identity.auth_identity_references WHERE subject = $1', [
              subject,
            ]),
          );
          const staffUserId = (users.rows[0] as { user_id?: string } | undefined)?.user_id;
          if (staffUserId === undefined) {
            send(response, 404, {});
            return;
          }
          send(response, 201, { block_id: await createFixtureBlock(technicianId, staffUserId) });
          return;
        }
        // FIX-TECH-003: the FIXTURE eligibility-freshness version (the shape OD-W4-14 decided: 5
        // minutes), authored through Trust & Risk's own commands; until a test calls this every
        // acceptance fails closed on "no active policy"
        if (request.method === 'POST' && url.pathname === '/fulfillment/policy') {
          await activateVersion('fulfillment.eligibility-freshness', {
            eligibilityFindingMaxAgeSeconds: 300,
          });
          send(response, 204, {});
          return;
        }
        // FIX-FUL-007: a FIXTURE scheduling version (the shape OD-W4-04 decided: a 120-minute arrival
        // window, 1 to 14 days ahead, two reschedules per side; the fixture trade), authored through
        // Trust & Risk's own commands; until a test calls this every scheduling command fails closed
        if (request.method === 'POST' && url.pathname === '/fulfillment/scheduling-policy') {
          schedulingFixture ??= await activateVersion('fulfillment.scheduling', {
            bookableTradeCodes: ['PLUMBING'],
            arrivalWindowMinutes: 120,
            leadDays: 1,
            horizonDays: 14,
            maxReschedulesPerSide: 2,
          });
          // FIX-FUL-006: the FIXTURE booking-blocks version in the shape OD-W4-17 decided, carrying the
          // owner's confirmed values (2026-11-24: 8 am to 12 pm, 12 pm to 5 pm, Monday to Saturday,
          // the whole pilot area) as fixture data; without it no offer is made and every booking is
          // refused
          blocksFixture ??= await activateVersion('fulfillment.booking-blocks', {
            morningStartMinute: 480,
            morningEndMinute: 720,
            afternoonStartMinute: 720,
            afternoonEndMinute: 1020,
            offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
          });
          send(response, 204, {});
          return;
        }
        // FIX-TECH-012: a FIXTURE completion evidence version (test data, NOT OD-W5-08's list, which is
        // not supplied: one verified after-work photo), authored through Trust & Risk's own commands
        // with the two-person rule; until a spec calls this every completion is refused as unconfigured
        if (request.method === 'POST' && url.pathname === '/service/completion-policy') {
          completionFixture ??= await activateVersion('service.completion-evidence', {
            minimumBeforeCount: 0,
            minimumAfterCount: 1,
            minimumScopeChangeCount: 0,
            minimumCompletionCount: 0,
          });
          send(response, 204, {});
          return;
        }
        // FIX-TECH-012: retires it through the lifecycle command (idempotent)
        if (request.method === 'POST' && url.pathname === '/service/completion-policy/retire') {
          const active = completionFixture;
          if (active !== undefined) {
            await inContext(() =>
              database.transaction((tx) =>
                risk.retirePolicyVersion(tx, {
                  versionId: active.id,
                  expectedVersion: active.version,
                  reason: 'E2E fixture policy',
                  actor: policyApprover,
                }),
              ),
            );
          }
          completionFixture = undefined;
          send(response, 204, {});
          return;
        }
        // FIX-FUL-007 review m7: retires the fixture version through the lifecycle command, so a later
        // spec does not inherit an active scheduling version (idempotent: nothing active, nothing done)
        if (request.method === 'POST' && url.pathname === '/fulfillment/scheduling-policy/retire') {
          for (const active of [schedulingFixture, blocksFixture]) {
            if (active === undefined) continue;
            await inContext(() =>
              database.transaction((tx) =>
                risk.retirePolicyVersion(tx, {
                  versionId: active.id,
                  expectedVersion: active.version,
                  reason: 'E2E fixture policy',
                  actor: policyApprover,
                }),
              ),
            );
          }
          schedulingFixture = undefined;
          blocksFixture = undefined;
          send(response, 204, {});
          return;
        }
        // FIX-FUL-006: the one named stand-in for the media pipeline (FIX-VS-002 Part 1, FIX-VS-004
        // Part 2a): one verified, PROCESSED upload row on a case, the floor of a reviewer's result
        // (A-27). A metadata row only; no object is stored. No route creates it on the local stack
        if (request.method === 'POST' && url.pathname === '/diagnosis/processed-media') {
          const body = (await readJson(request)) as { case_id?: unknown };
          const caseId = body.case_id;
          if (typeof caseId !== 'string' || !/^[0-9a-f-]{36}$/.test(caseId)) {
            send(response, 400, {});
            return;
          }
          const id = crypto.randomUUID();
          await database.transaction((tx) =>
            tx.query(
              `INSERT INTO diagnosis.media_assets
                 (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy,
                  uploaded_by, uploaded_at, verified_at, processing_status)
               VALUES ($1, $2, 'e2e-bucket', $3, 'video/mp4', 500, 'DIAGNOSTIC_RAW_MEDIA', $4, now(),
                  now(), 'PROCESSED')`,
              [id, caseId, `diagnostics/${caseId}/original/${id}`, crypto.randomUUID()],
            ),
          );
          send(response, 201, { asset_id: id });
          return;
        }
        // FIX-TECH-003: the inputs no route creates yet (see `e2e-fulfillment.ts`)
        if (request.method === 'POST' && url.pathname === '/fulfillment/offers') {
          const body = (await readJson(request)) as {
            contractor_id?: unknown;
            tokens?: unknown;
            expires_in_seconds?: unknown;
            credential_code?: unknown;
            requester_token?: unknown;
            property_id?: unknown;
            with_region?: unknown;
            diagnostic_case_id?: unknown;
          };
          const tokens = Array.isArray(body.tokens)
            ? body.tokens.filter((t): t is string => typeof t === 'string')
            : [];
          const subjects = tokens.map((t) => provider.subjectOf(t));
          if (
            typeof body.contractor_id !== 'string' ||
            typeof body.credential_code !== 'string' ||
            tokens.length === 0 ||
            subjects.some((s) => s === undefined)
          ) {
            send(response, 400, {});
            return;
          }
          // FIX-FUL-007: an optional homeowner (a registered principal) and property for the request
          const requesterSubject =
            typeof body.requester_token === 'string'
              ? provider.subjectOf(body.requester_token)
              : undefined;
          if (typeof body.requester_token === 'string' && requesterSubject === undefined) {
            send(response, 400, {});
            return;
          }
          // FIX-SVC-008 Part B (rulings 5 and 6): an optional existing case of the seeded property
          const caseId = body.diagnostic_case_id;
          if (
            caseId !== undefined &&
            (typeof caseId !== 'string' ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(caseId))
          ) {
            send(response, 400, {});
            return;
          }
          send(
            response,
            201,
            await seedFulfillmentWorld(database, {
              contractorId: body.contractor_id,
              subjects: subjects as string[],
              credentialCode: body.credential_code,
              expiresInSeconds:
                typeof body.expires_in_seconds === 'number' ? body.expires_in_seconds : 7200,
              ...(requesterSubject === undefined ? {} : { requesterSubject }),
              ...(typeof body.property_id === 'string' ? { propertyId: body.property_id } : {}),
              ...(body.with_region === true ? { withRegion: true } : {}),
              ...(caseId === undefined
                ? {}
                : {
                    diagnosticCaseId: caseId,
                    caseProperty: (id: string) =>
                      diagnosis.application.queries.resolveCaseProperty(id),
                  }),
            }),
          );
          return;
        }
        // FIX-VS-004 Part 2a: the onboarding OUTCOME for registered principals (see `e2e-fulfillment.ts`)
        if (request.method === 'POST' && url.pathname === '/fulfillment/technicians') {
          const body = (await readJson(request)) as {
            contractor_id?: unknown;
            tokens?: unknown;
            credential_code?: unknown;
          };
          const tokens = Array.isArray(body.tokens)
            ? body.tokens.filter((t): t is string => typeof t === 'string')
            : [];
          const subjects = tokens.map((t) => provider.subjectOf(t));
          if (
            typeof body.contractor_id !== 'string' ||
            typeof body.credential_code !== 'string' ||
            tokens.length === 0 ||
            subjects.some((s) => s === undefined)
          ) {
            send(response, 400, {});
            return;
          }
          send(response, 201, {
            technicians: await seedActiveTechnicians(database, {
              contractorId: body.contractor_id,
              subjects: subjects as string[],
              credentialCode: body.credential_code,
            }),
          });
          return;
        }
        // FIX-VS-004 Part 2a: one run of a worker job (the stand-in for its one-minute schedule)
        if (request.method === 'POST' && url.pathname === '/fulfillment/jobs/run') {
          const body = (await readJson(request)) as { job?: unknown; advance_minutes?: unknown };
          const job =
            body.job === 'match' || body.job === 'retry' || body.job === 'expire'
              ? fulfillmentJobs[body.job]
              : undefined;
          const advance = body.advance_minutes ?? 0;
          if (
            job === undefined ||
            typeof advance !== 'number' ||
            !Number.isInteger(advance) ||
            advance < 0 ||
            advance > 1440
          ) {
            send(response, 400, {});
            return;
          }
          const correlationId = randomUUID();
          jobClockOffsetMs = advance * 60_000;
          try {
            const result = await runWithContext(
              { request_id: `job-${randomUUID()}`, correlation_id: correlationId },
              () =>
                job.run({
                  signal: new AbortController().signal,
                  correlationId,
                  runBoundMs: 30_000,
                  boundReached: () => false,
                }),
            );
            send(response, 200, { job: job.name, correlation_id: correlationId, result });
          } finally {
            jobClockOffsetMs = 0;
          }
          return;
        }
        // FIX-HO-017 D-12: one in-app notice of a catalogue type for the registered user behind a
        // fixture token, created, queued and delivered through the real Engagement commands as the
        // registered send job's system actor, so the real recheck (suppression, the real ContactFacts
        // adapter's consent and preference) decides it. Answers the notice id and its state:
        // `DELIVERED`, or `QUEUED` when the recheck withheld it.
        if (request.method === 'POST' && url.pathname === '/engagement/notices') {
          const body = (await readJson(request)) as {
            token?: unknown;
            notification_type?: unknown;
            related_record_id?: unknown;
          };
          const subject =
            typeof body.token === 'string' ? provider.subjectOf(body.token) : undefined;
          const userId = subject === undefined ? undefined : await userOfSubject(database, subject);
          if (
            userId === undefined ||
            typeof body.notification_type !== 'string' ||
            typeof body.related_record_id !== 'string'
          ) {
            send(response, 400, {});
            return;
          }
          const sender = SYSTEM_ACTORS.entries.find(
            (e) => e.key === 'engagement.send-notification',
          );
          if (sender === undefined)
            throw new Error('engagement.send-notification is not registered');
          const actor = { type: 'system' as const, id: sender.actor_id };
          const notificationType = body.notification_type;
          const relatedRecordId = body.related_record_id;
          const created = await inContext(() =>
            database.transaction((tx) =>
              engagementApplication.commands.createNotification(tx, {
                actor,
                recipientUserId: userId,
                notificationType,
                channel: 'IN_APP',
                relatedRecordId,
                sourceEventId: randomUUID(),
              }),
            ),
          );
          const notificationId = created.aggregateId;
          await inContext(() =>
            database.transaction((tx) =>
              engagementApplication.commands.queueNotification(tx, {
                actor,
                operationId: randomUUID(),
                notificationId,
              }),
            ),
          );
          const sent = await inContext(() =>
            engagementApplication.deliverInApp({
              actor,
              operationId: randomUUID(),
              notificationId,
            }),
          );
          send(response, 201, {
            notification_id: notificationId,
            state: sent.data.notification.state,
          });
          return;
        }
        // FIX-VS-010 Part 2a: the worker's Engagement consumers and the Operations case intake, on or
        // off (off by default)
        if (request.method === 'POST' && url.pathname === '/engagement/consumers') {
          const body = (await readJson(request)) as { on?: unknown };
          if (typeof body.on !== 'boolean') {
            send(response, 400, {});
            return;
          }
          engagementConsumers = body.on
            ? [...engagementWorker.consumers, ...operationsIntake.consumers]
            : [];
          send(response, 204, {});
          return;
        }
        // FIX-VS-010 Part 2a: one run of the worker's SendNotification or RetryDelivery job
        if (request.method === 'POST' && url.pathname === '/engagement/jobs/run') {
          const body = (await readJson(request)) as { job?: unknown };
          if (body.job !== 'send' && body.job !== 'retry') {
            send(response, 400, {});
            return;
          }
          const job = engagementJobs[body.job];
          const correlationId = randomUUID();
          const result = await runWithContext(
            { request_id: `job-${randomUUID()}`, correlation_id: correlationId },
            () =>
              job.run({
                signal: new AbortController().signal,
                correlationId,
                runBoundMs: 30_000,
                boundReached: () => false,
              }),
          );
          send(response, 200, { job: job.name, correlation_id: correlationId, result });
          return;
        }
        // FIX-VS-010 Part 2a (plan D-7, P2a-6): the channel stand-in. The in-app channel does not fail,
        // so a queued notice is sent through Engagement's own command and the channel's answer is a
        // permanent failure; what follows (RetryDelivery, the event, the case) is the real path
        if (request.method === 'POST' && url.pathname === '/engagement/channel-answer') {
          const body = (await readJson(request)) as { notification_id?: unknown };
          const notificationId = body.notification_id;
          const sender = SYSTEM_ACTORS.entries.find(
            (e) => e.key === 'engagement.send-notification',
          );
          if (typeof notificationId !== 'string' || sender === undefined) {
            send(response, 400, {});
            return;
          }
          const actor = { type: 'system' as const, id: sender.actor_id };
          const sent = await inContext(() =>
            database.transaction((tx) =>
              engagementApplication.commands.sendMessage(tx, {
                actor,
                operationId: randomUUID(),
                notificationId,
              }),
            ),
          );
          await inContext(() =>
            database.transaction((tx) =>
              engagementApplication.commands.recordDeliveryStatus(tx, {
                actor,
                operationId: randomUUID(),
                notificationId,
                deliveryAttemptId: sent.data.delivery_attempt_id,
                outcome: 'FAILED_PERMANENT',
              }),
            ),
          );
          send(response, 204, {});
          return;
        }
        // FIX-VS-010 Part 2a: read-only evidence, the notices one event made (ids, codes and counts;
        // never an address or a word of a notice)
        if (request.method === 'GET' && url.pathname === '/engagement/rows') {
          const eventId = url.searchParams.get('source_event_id') ?? '';
          if (!/^[0-9a-f-]{36}$/.test(eventId)) {
            send(response, 400, {});
            return;
          }
          const rows = await database.transaction((tx) =>
            tx.query(
              `SELECT n.id, n.notification_type, n.channel, n.state, n.withheld_reason,
                      n.related_record_type, n.related_record_id,
                      (SELECT count(*)::int FROM engagement.delivery_attempts d
                        WHERE d.notification_id = n.id) AS attempts
                 FROM engagement.notifications n WHERE n.source_event_id = $1 ORDER BY n.id`,
              [eventId],
            ),
          );
          send(response, 200, { notices: rows.rows });
          return;
        }
        // FIX-VS-004 Part 2a: the worker's Fulfillment consumers on or off (off by default)
        if (request.method === 'POST' && url.pathname === '/fulfillment/consumers') {
          const body = (await readJson(request)) as { on?: unknown };
          if (typeof body.on !== 'boolean') {
            send(response, 400, {});
            return;
          }
          fulfillmentConsumers = body.on ? [...fulfillmentWorker.consumers] : [];
          send(response, 204, {});
          return;
        }
        // FIX-VS-005 Part 2a: the worker's Service Execution consumers on or off (off by default)
        if (request.method === 'POST' && url.pathname === '/service/consumers') {
          const body = (await readJson(request)) as { on?: unknown };
          if (typeof body.on !== 'boolean') {
            send(response, 400, {});
            return;
          }
          serviceConsumers = body.on ? [...serviceWorker.consumers] : [];
          send(response, 204, {});
          return;
        }
        // FIX-HO-013 H-3: the scripted payment provider's next answer, and what it was asked to hold
        if (request.method === 'POST' && url.pathname === '/payments/answer') {
          const set = payments.answerNext(await readJson(request));
          send(response, set === undefined ? 400 : 201, set ?? {});
          return;
        }
        if (request.method === 'GET' && url.pathname === '/payments/holds') {
          send(response, 200, {
            holds: payments.holdsAsked(),
            raises: payments.raisesAsked(),
            new_holds: payments.newHoldsAsked(),
          });
          return;
        }
        // FIX-VS-007 Part 2a: FIXTURE versions of the fee, the refund and the payout release rule, through
        // Trust & Risk's own commands by two people. Test values, none proposed for real use
        if (request.method === 'POST' && url.pathname === '/commerce/policies') {
          if (commerceFixtures.length === 0)
            commerceFixtures = [
              await activateVersion('commerce.platform-fee', { feeRateBps: 1_000 }),
              await activateVersion('commerce.refund', { staffRefundsAllowed: true }),
              await activateVersion('commerce.payout-release', {
                requireCustomerSignoff: false,
                reviewPeriodSeconds: 0,
              }),
            ];
          send(response, 204, {});
          return;
        }
        if (request.method === 'POST' && url.pathname === '/commerce/policies/retire') {
          for (const active of commerceFixtures)
            await inContext(() =>
              database.transaction((tx) =>
                risk.retirePolicyVersion(tx, {
                  versionId: active.id,
                  expectedVersion: active.version,
                  reason: 'E2E fixture policy',
                  actor: policyApprover,
                }),
              ),
            );
          commerceFixtures = [];
          send(response, 204, {});
          return;
        }
        if (request.method === 'POST' && url.pathname === '/commerce/consumers') {
          const body = (await readJson(request)) as { on?: unknown };
          if (typeof body.on !== 'boolean') {
            send(response, 400, {});
            return;
          }
          commerceConsumers = body.on ? [...commerceApplication.consumers] : [];
          send(response, 204, {});
          return;
        }
        // FIX-VS-007 Part 2a: one run of the worker's payout jobs, for the schedule nobody waits for here
        if (request.method === 'POST' && url.pathname === '/commerce/jobs/run') {
          const { job } = (await readJson(request)) as { job?: unknown };
          if (job !== 'create-payouts' && job !== 'evaluate-payouts') {
            send(response, 400, {});
            return;
          }
          const { jobs } = commerceApplication;
          const outcomes = await inContext(async (): Promise<object> => {
            if (job === 'create-payouts') return (await jobs.createCapturePayouts()).outcomes;
            return (await jobs.evaluatePayouts()).outcomes;
          });
          send(response, 200, { outcomes });
          return;
        }
        // FIX-VS-007 Part 2a: the provider reports a payout, signed, on the API's own webhook route
        if (request.method === 'POST' && url.pathname === '/payments/report') {
          const report = payments.payoutReport(await readJson(request));
          if (report === undefined) {
            send(response, 400, {});
            return;
          }
          const answered = await fetch(
            `http://127.0.0.1:${String(port('E2E_API_PORT', 4310))}/webhooks/payments/${payments.providers.provider}`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                [TEST_SIGNATURE_HEADER]: signTestWebhook(E2E_REPORT_SECRET, report),
              },
              body: report,
            },
          );
          send(response, answered.status, {});
          return;
        }
        if (request.method === 'GET' && url.pathname === '/payments/sent') {
          send(response, 200, payments.sent());
          return;
        }
        // FIX-VS-008 Part 2a: the worker's Home learning consumers on or off (off by default), with
        // at most one named consumer that refuses (the forced projection failure)
        if (request.method === 'POST' && url.pathname === '/home/consumers') {
          const body = (await readJson(request)) as { on?: unknown; refuse?: unknown };
          const valid =
            typeof body.on === 'boolean' &&
            (body.refuse === undefined || typeof body.refuse === 'string') &&
            homeLearning.configure({
              on: body.on,
              ...(body.refuse === undefined ? {} : { refuse: body.refuse }),
            });
          send(response, valid ? 204 : 400, {});
          return;
        }
        // FIX-VS-008 Part 2a: one run of the worker's `event-redelivery` job for those consumers
        if (request.method === 'POST' && url.pathname === '/home/redeliveries/run') {
          send(response, 200, { outcomes: await homeLearning.runRedeliveries() });
          return;
        }
        // FIX-VS-012 Part 2a: the scripted partner up, holding or down; the lane on or off; and what
        // the partner was sent
        if (request.method === 'POST' && url.pathname === '/partner/mode') {
          const body = (await readJson(request)) as { mode?: unknown };
          send(response, partner.setMode(body.mode) ? 204 : 400, {});
          return;
        }
        if (request.method === 'POST' && url.pathname === '/partner/lane') {
          const body = (await readJson(request)) as { on?: unknown };
          if (typeof body.on !== 'boolean') {
            send(response, 400, {});
            return;
          }
          await partner.setLane(body.on);
          send(response, 204, {});
          return;
        }
        if (request.method === 'GET' && url.pathname === '/partner/state') {
          send(response, 200, partner.state());
          return;
        }
        // G-FUL-007-1: a visit's days pass in the store (a browser run cannot wait for them)
        if (request.method === 'POST' && url.pathname === '/fulfillment/visit-day') {
          const { appointment_id: appointmentId } = (await readJson(request)) as {
            appointment_id?: unknown;
          };
          if (typeof appointmentId !== 'string' || !/^[0-9a-f-]{36}$/.test(appointmentId)) {
            send(response, 400, {});
            return;
          }
          await database.transaction(async (tx) => {
            await visitDayHasCome((text, values) => tx.query(text, values), appointmentId);
          });
          send(response, 200, {});
          return;
        }
        // FIX-TECH-003: counts the browser run left (assignments and offer states), ids and counts only
        if (request.method === 'GET' && url.pathname === '/fulfillment/rows') {
          const requestId = url.searchParams.get('request_id') ?? '';
          if (!/^[0-9a-f-]{36}$/.test(requestId)) {
            send(response, 400, {});
            return;
          }
          send(response, 200, await fulfillmentRows(database, requestId));
          return;
        }
        // FIX-FUL-007 review m4: a mocked browser answer is checked against the contract the real
        // routes publish, so a spec cannot mock a shape the server never sends (test-only)
        if (request.method === 'POST' && url.pathname === '/contract/response') {
          const body = (await readJson(request)) as {
            method?: unknown;
            path?: unknown;
            status?: unknown;
            body?: unknown;
          };
          if (
            typeof body.method !== 'string' ||
            typeof body.path !== 'string' ||
            typeof body.status !== 'number'
          ) {
            send(response, 400, {});
            return;
          }
          const operationId = operationOfPath(body.method, body.path);
          if (operationId === undefined) {
            send(response, 422, { problem: `no operation answers ${body.method} ${body.path}` });
            return;
          }
          try {
            assertResponseMatchesSchema(contractDocument(), operationId, body.status, body.body);
            send(response, 200, { operation_id: operationId });
          } catch (failure) {
            send(response, 422, {
              operation_id: operationId,
              problem: failure instanceof Error ? failure.message : String(failure),
            });
          }
          return;
        }
        if (request.method === 'GET' && url.pathname === '/ready') {
          send(response, 200, { ready: true });
          return;
        }
        send(response, 404, {});
        return;
      } catch {
        send(response, 500, {});
        return;
      }
    })();
  });
  await new Promise<void>((resolve) => {
    control.listen(port('E2E_CONTROL_PORT', 4311), '127.0.0.1', resolve);
  });
  return {
    async close() {
      await new Promise<void>((resolve) => {
        control.close(() => {
          resolve();
        });
      });
      await storage.close();
      await partner.setLane(false);
      dispatching.abort();
      await dispatchLoop;
      await server.close(1000);
      await admin.tearDown();
      await decisionDatabase.close();
      await database.close();
    },
  };
}

// started by path (`node dist/e2e/test-support/e2e-server.js`): run until SIGTERM or SIGINT
if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  const running = await startE2eApi();
  process.stdout.write('fixora-api e2e composition ready\n');
  const stop = (): void => {
    void running.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
