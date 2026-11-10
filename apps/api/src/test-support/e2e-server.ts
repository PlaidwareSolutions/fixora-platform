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
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { createHomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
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
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { NOOP_TELEMETRY, createLogger, createStdoutSink } from '@fixora/platform-observability';
import { isAppError } from '@fixora/platform-errors';
import { consumeOnce } from '@fixora/platform-idempotency';
import { noActiveVersionError } from '@fixora/platform-policy';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';

import { createMediaConsentAdapter } from '../composition/diagnosis.js';
import { composeCustomerIdentity } from '../composition/customer-identity.js';
import { composeHomeIntelligence } from '../composition/home-intelligence.js';
import { composeOrganizationConfirmation } from '../composition/organization.js';
import { REFUSING_OVERRIDE_SCOPE } from '../composition/override-scope.js';
import { composeTrustRisk } from '../composition/trust-risk.js';
import { createWaitlistConsentAdapter } from '../composition/waitlist-consent.js';
import { parseCorsOrigins } from '../http/cors.js';
import { diagnosisRoutesForTests } from './diagnosis-api.js';
import { stubFulfillmentRoutes, stubSupplyRoutes } from './domains.js';
import { advanceCase, isPipelineStep } from './diagnosis-pipeline.js';
import { createE2eStorage } from './e2e-storage.js';
import { createRouter } from '../http/router.js';
import { createApiServer } from '../http/server.js';
import { POLICY_DEFINITIONS } from '../policy-definitions.js';
import { apiRoutes } from '../routes/index.js';
import { type E2eProfile, createE2eAuthorizer, isE2eProfile } from './e2e-authorizer.js';
import { assertLocalTestRun } from './e2e-guard.js';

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
    current = createFakeAuthenticationProvider({ credentials: Object.fromEntries(credentials) });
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
      const next = `fixture-${randomUUID()}`;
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

  // FIX-HO-004: the Diagnosis routes over the property facts of Home Intelligence (the bootstrap's
  // `propertyContext`), and a scripted safety port. With no script the port answers "no active
  // policy" as the real Trust & Risk does (a `review`, OD-W2-04); a test drives the other answers
  // through the control server, never the browser.
  // FIX-HO-005 D10: the real consent ledger behind the upload gate, a loopback storage a browser can
  // reach, and E2E media limits (test data; the real limits are OD-W2-02 and are not set)
  const storagePort = port('E2E_STORAGE_PORT', 4312);
  const storage = createE2eStorage({
    webOrigin: (process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:3101').split(',')[0] ?? '',
    origin: () => `http://127.0.0.1:${String(storagePort)}`,
  });
  await storage.listen(storagePort);
  const diagnosis = diagnosisRoutesForTests({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    consent: createMediaConsentAdapter(identityFacade),
    store: storage.store,
    mediaLimits: {
      allowedContentTypes: ['video/webm', 'audio/webm', 'image/jpeg', 'image/png'],
      maxSizeBytes: 5_000_000,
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
  const dispatcher = createOutboxDispatcher({
    database,
    logger,
    publisher: {
      async publish(event) {
        for (const consumer of consumers) {
          if (consumer.eventType !== event.event_type) continue;
          if (!consumer.versions.includes(event.event_version)) continue;
          await database.transaction((tx) =>
            consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
              consumer.handle(handlerTx, event),
            ),
          );
        }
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

  const authorizer = createE2eAuthorizer({
    real: composition.authorizer,
    profileOf: (subject) => provider.profileOf(subject),
  });
  const webOrigin = process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:3101';
  const server = createApiServer({
    router: createRouter(
      apiRoutes(
        IDENTITY,
        { checks: [], checkTimeoutMs: 1000, draining: () => false },
        {
          supply: stubSupplyRoutes(),
          fulfillment: stubFulfillmentRoutes(),
          customerIdentity: application,
          organization: {
            application,
            organizations: composeOrganizationConfirmation({ decisionDatabase }),
          },
          homeIntelligence: { application: home, propertyAccess: composition.propertyAccess },
          diagnosis,
          trustRisk: {
            application: composeTrustRisk({
              database,
              declared: createDeclaredPolicies(POLICY_DEFINITIONS),
              logger,
              telemetry: NOOP_TELEMETRY,
              outbox,
            }),
            geography: (id) => homeGeography.getGeographyPath(id),
            isSoleActivePlatformHolder: (userId, permissionKey) =>
              identityFacade.isSoleActivePlatformHolder(userId, permissionKey),
            overrideScope: REFUSING_OVERRIDE_SCOPE,
            environment: 'development',
            telemetry: NOOP_TELEMETRY,
          },
        },
      ),
    ),
    logger,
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
  await server.listen(port('E2E_API_PORT', 4310));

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
              `SELECT id, event_type, correlation_id, market_id, (published_at IS NOT NULL) AS published
                 FROM platform.outbox_events WHERE correlation_id = $1 ORDER BY recorded_at`,
              [correlation],
            );
            return { audit: audit.rows, outbox: outbox.rows };
          });
          send(response, 200, rows);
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
