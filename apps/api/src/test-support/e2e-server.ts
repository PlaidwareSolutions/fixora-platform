/**
 * The E2E API composition of FIX-HO-001 (plan D14): the real `fixora-api` pipeline, routes and
 * migrations over the dedicated PostgreSQL database named by `DATABASE_URL`, composed with the fake
 * authentication provider of `@fixora/platform-auth/testing` and the E2E authoriser, for the browser
 * suites of `tests/e2e`. A loopback control server lets a test mint principals and drive failures.
 * Test-only: under `src/test-support/`, excluded from the deployable build; `build:e2e` emits it to
 * `dist/e2e/` and the harness starts it by path, so nothing depends on the application.
 *
 * Environment: `DATABASE_URL` (required; a dedicated test database, torn down at start),
 * `E2E_API_PORT` (4310), `E2E_CONTROL_PORT` (4311), `E2E_WEB_ORIGIN` (the homeowner origin CORS
 * allows, `http://127.0.0.1:3101`). Every account it registers for the `homeowner` profile is
 * verified on its next request through the test system actor, in its own transaction (plan D6):
 * the real path waits on ADR-0014.
 */
import { randomUUID } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type SystemActorsOverride,
  createCustomerIdentityApplication,
} from '@fixora/domain-customer-identity/application';
import type { AuthCredential, AuthenticationProvider } from '@fixora/platform-auth';
import {
  type FakeAuthenticationProvider,
  type FakeIdentityRecord,
  createFakeAuthenticationProvider,
} from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  type SystemActorRegistry,
  findRepositoryRoot,
  loadEventContracts,
} from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createStdoutSink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';

import { composeCustomerIdentity } from '../composition/customer-identity.js';
import { composeHomeIntelligence } from '../composition/home-intelligence.js';
import { createWaitlistConsentAdapter } from '../composition/waitlist-consent.js';
import type { ActorResolver, ResolvedActor } from '../http/actor.js';
import { parseCorsOrigins } from '../http/cors.js';
import { createRouter } from '../http/router.js';
import { createApiServer } from '../http/server.js';
import { apiRoutes } from '../routes/index.js';
import { type E2eProfile, createE2eAuthorizer, isE2eProfile } from './e2e-authorizer.js';

const IDENTITY = Object.freeze({
  service_name: 'fixora-api',
  service_version: 'e2e',
  environment: 'development' as const,
});

/** The test system actor that verifies E2E accounts; registered only in this composition's registry. */
const E2E_SYSTEM_ACTOR_ID = '5d1f6c0e-3b0a-4c47-9a51-0e2f4b7d9c21';
const E2E_REGISTRY: SystemActorRegistry = Object.freeze({
  version: 1,
  entries: Object.freeze([
    Object.freeze({
      key: 'fixture-e2e-verification',
      actor_id: E2E_SYSTEM_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-HO-001',
      since: 1,
      description: 'A test-only system actor of the FIX-HO-001 E2E composition (plan D6).',
    }),
  ]),
});
const E2E_SYSTEM_ACTORS: SystemActorsOverride = Object.freeze({
  registry: E2E_REGISTRY,
  keys: Object.freeze({
    VerifyUser: Object.freeze(['fixture-e2e-verification']),
    GrantPropertyAccess: Object.freeze(['fixture-e2e-verification']),
  }),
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
  return outcome.value;
}

/** The fake provider, rebuilt as principals are minted; one switch for the provider-unavailable path. */
interface MintingProvider extends AuthenticationProvider {
  mint(profile: E2eProfile): { readonly token: string; readonly subject: string };
  expire(token: string): boolean;
  /** A new token for the same subject and profile: the same person signing in again. */
  renew(token: string): { readonly token: string; readonly subject: string } | undefined;
  unavailable(on: boolean): void;
  profileOf(subject: string): E2eProfile | undefined;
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
    mint(profile: E2eProfile) {
      const id = randomUUID();
      const token = `fixture-${id}`;
      const subject = `e2e-${profile}-${id}`;
      credentials.set(token, { subject });
      profiles.set(subject, profile);
      rebuild();
      return { token, subject };
    },
    expire(token: string) {
      const record = credentials.get(token);
      if (record === undefined) return false;
      credentials.set(token, { subject: record.subject, expired: true });
      rebuild();
      return true;
    },
    renew(token: string) {
      const record = credentials.get(token);
      if (record === undefined) return undefined;
      const next = `fixture-${randomUUID()}`;
      credentials.set(next, { subject: record.subject });
      rebuild();
      return { token: next, subject: record.subject };
    },
    unavailable(on: boolean) {
      down = on;
      if (on) current.setUnavailable(new Error('the E2E provider is switched off'));
      else current.setAvailable();
    },
    profileOf: (subject: string) => profiles.get(subject),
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
  const composition = composeCustomerIdentity({ database, logger, telemetry: NOOP_TELEMETRY });
  const application = createCustomerIdentityApplication({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    systemActors: E2E_SYSTEM_ACTORS,
  });
  // as the bootstrap: the waitlist consent is read through the facade on its own pool (FIX-HOME-006 D8)
  const decisionDatabase = createDatabase({
    config: { DATABASE_URL: new SecretValue(databaseUrl()) },
    logger,
  });
  const home = composeHomeIntelligence({
    database,
    logger,
    telemetry: NOOP_TELEMETRY,
    // FIX-HOME-004 D6: a real outbox over the repository's event contracts, as the bootstrap does
    outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: repositoryRoot() }) }),
    waitlistConsent: createWaitlistConsentAdapter(
      createCustomerIdentityFacade({ database: decisionDatabase }),
    ),
  });

  // D6: a `homeowner` account is verified on its next request, in its own transaction, by the test
  // system actor; `homeowner-unverified` stays PENDING_VERIFICATION
  const resolver: ActorResolver = {
    async resolve(identity, signal): Promise<ResolvedActor> {
      const actor = await composition.actorResolver.resolve(identity, signal);
      if (actor.kind !== 'user' || actor.status !== 'PENDING_VERIFICATION') return actor;
      if (provider.profileOf(identity.subject) !== 'homeowner') return actor;
      const context = await application.queries.getCurrentUserContext(identity);
      if (!context.registered || context.version === undefined) return actor;
      const version = context.version;
      await runWithContext({ correlation_id: randomUUID() }, () =>
        database.transaction((tx) =>
          application.commands.verifyUser(tx, {
            actor: { type: 'system', id: E2E_SYSTEM_ACTOR_ID },
            userId: actor.id,
            expectedVersion: version,
          }),
        ),
      );
      return { kind: 'user', id: actor.id, status: 'ACTIVE' };
    },
  };
  const authorizer = createE2eAuthorizer({
    resolver: composition.actorResolver,
    application,
    propertyAccess: composition.propertyAccess,
    profileOf: (subject) => provider.profileOf(subject),
  });
  const webOrigin = process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:3101';
  const server = createApiServer({
    router: createRouter(
      apiRoutes(
        IDENTITY,
        { checks: [], checkTimeoutMs: 1000, draining: () => false },
        {
          customerIdentity: application,
          homeIntelligence: { application: home, propertyAccess: composition.propertyAccess },
        },
      ),
    ),
    logger,
    telemetry: NOOP_TELEMETRY,
    database,
    provider,
    authorizer,
    actorResolver: resolver,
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
          send(response, 201, provider.mint(profile));
          return;
        }
        const expire = /^\/principals\/([A-Za-z0-9-]+)\/expire$/.exec(url.pathname);
        if (request.method === 'POST' && expire !== null) {
          send(response, provider.expire(expire[1] ?? '') ? 204 : 404, {});
          return;
        }
        const renew = /^\/principals\/([A-Za-z0-9-]+)\/renew$/.exec(url.pathname);
        if (request.method === 'POST' && renew !== null) {
          const renewed = provider.renew(renew[1] ?? '');
          send(response, renewed === undefined ? 404 : 201, renewed ?? {});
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
