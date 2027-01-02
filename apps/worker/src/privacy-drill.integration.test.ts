import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';

import {
  createDeclaredPolicies,
  deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
} from '@fixora/domain-trust-risk';
import {
  DELETION_SWEEP_ACTOR_KEY,
  createDeletionRequestedConsumer,
  createHomeDeletionRequestedConsumer,
  createIdentityDeletionRequestedConsumer,
  createTrustRiskApplication,
  runDeletionSweep,
} from '@fixora/domain-trust-risk/application';
import { COMMERCE_HELD_REPORT_CONSUMER } from '@fixora/domain-commerce/application';
import {
  ERASURE_HARD_DELETE_ACTOR_KEY,
  PRIVACY_EXPORT_CLEANUP_ACTOR_KEY,
  createCustomerIdentityApplication,
  createCustomerIdentityWorker,
} from '@fixora/domain-customer-identity/application';
import {
  HARD_DELETE_ACTOR_KEY,
  createDeletionConsumers,
  createPrivacyExportConsumer as createDiagnosisExportConsumer,
  runHardDeletePass,
} from '@fixora/domain-diagnosis-ai/application';
import {
  ECOSYSTEM_HELD_REPORT_CONSUMER,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { createEngagementWorker } from '@fixora/domain-engagement/application';
import { createGrowthWorker } from '@fixora/domain-growth/application';
import {
  WAITLIST_HARD_DELETE_ACTOR_KEY,
  createPrivacyExportConsumer as createHomeExportConsumer,
  createWaitlistDeletionConsumers,
  runWaitlistHardDeletePass,
} from '@fixora/domain-home-intelligence/application';
import { createIntelligenceWorker } from '@fixora/domain-intelligence/application';
import {
  ERASURE_HELD_REPORT_CONSUMER as FULFILLMENT_HELD_REPORT_CONSUMER,
  createFulfillmentWorker,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  NO_REQUIREMENTS,
  SUPPLY_HELD_REPORT_CONSUMER,
  UNKNOWN_BLOCK_STATE,
  UNKNOWN_SERVICE_AREA,
  createSupplyApplication,
  createSupplyWorker,
  refusingBackgroundCheckPort,
} from '@fixora/domain-marketplace-supply/application';
import { createOperationsWorker } from '@fixora/domain-operations/application';
import {
  ERASURE_HELD_REPORT_CONSUMER as SERVICE_HELD_REPORT_CONSUMER,
  createServiceWorker,
} from '@fixora/domain-service-execution/application';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type EventConsumer, deliverEvent } from '@fixora/platform-idempotency';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  EVENT_DISPATCH_JOB,
  QUEUE_NAMES,
  type QueueConnection,
  createBullmqEventPublisher,
  createFinishedJobCleaner,
  createQueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import {
  RETENTION_CLASSES,
  RETENTION_EXPIRY_ACTOR_KEY,
  activeRetentionClasses,
  windowParams,
} from '@fixora/platform-retention';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { RETENTION_BINDINGS, createBookingExportConsumers } from './bootstrap.js';
import { createCommerceWorker } from './commerce-worker.js';
import { createConsumerRouter } from './consumers.js';
import { ENGAGEMENT_DELIVERY_SETTINGS } from './engagement-composition.js';
import { FULFILLMENT_JOB_SETTINGS, FULFILLMENT_RETRY_SETTINGS } from './fulfillment-config.js';
import { GROWTH_JOB_SETTINGS } from './growth-composition.js';
import { INTELLIGENCE_JOB_SETTINGS, outboxEventSource } from './intelligence-composition.js';
import { COPY, leadsUnsaid } from './test-support/privacy-drill-copy.js';
import {
  type Column,
  type PlantOverride,
  createPlanter,
  holdsPersonId,
  holdsWords,
  plantedId,
  readColumns,
} from './test-support/privacy-drill-planter.js';
import {
  DRILL_BUCKET,
  type Leftover,
  PLACES,
  REGISTER,
  type RegisterLine,
  SUPPORTING_TABLES,
} from './test-support/privacy-drill-register.js';
import {
  type Findings,
  NEEDLE_KINDS,
  type NeedleKind,
  type SyntheticPerson,
  kindsIn,
  listTables,
  searchBucket,
  searchDatabase,
  searchRedis,
  summary,
} from './test-support/privacy-drill-search.js';
import { type Backup, restoreBackup, takeBackup } from './test-support/privacy-drill-restore.js';

/**
 * FIX-PROD-005 Part 1, the privacy drill (`docs/implementation/FIX-PROD-005-plan.md`): one synthetic
 * person has a row in every table that can name a person, asks for a copy of their data, closes the
 * account, is held by a legal hold and then erased by every domain's own pass. A search of every
 * table, every Redis key and every stored file then says what is left, and the register must say the
 * same, both ways. Events travel through the real outbox, BullMQ and the worker's consumer router.
 * Part 2 (plan section 12) adds what the person's copy is made from, the log lines, and what a restored
 * backup brings back.
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Decided values, given here as data: the closure delay, the veto window and the export's life. */
const CLOSURE_DELAY = 14 * DAY;
const WINDOW_HOURS = 24;
const ADMIN = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const APPROVER = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const system = (key: string) => ({
  type: 'system' as const,
  id: systemActorId(key, SYSTEM_ACTORS),
});
const required = (name: 'DATABASE_URL' | 'REDIS_URL'): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} must be set`);
  return value;
};

function syntheticPerson(name: string): SyntheticPerson {
  const random = randomUUID().replaceAll('-', '');
  const digits = String(Math.floor(Math.random() * 10_000_000)).padStart(7, '0');
  return {
    userId: randomUUID(),
    subject: `drill-${name}-${random}`,
    email: `drill.${name}.${random}@example.test`,
    phone: `+1555${digits}`,
    street: `${digits} ${name} Drill Street ${random.slice(0, 8)}`,
    marker: `marker${name}${random}`,
  };
}

type Expected = Record<string, NeedleKind[]>;
const lines = Object.entries(REGISTER);
const kindsOf = (left: readonly Leftover[]): NeedleKind[] =>
  NEEDLE_KINDS.filter((kind) => left.some((entry) => entry.kind === kind));
/**
 * Who answers an erasure (G-SVC-DEL-2): a domain whose own pass erases (`erasurePasses`, each of which
 * the drill runs), Trust & Risk, which decides, or a domain that reports what it still holds. Together they are every
 * domain directory, so a new domain fails the drill until it is one of them.
 */
const DECIDING_DOMAIN = 'trust-risk';
const DOMAINS = readdirSync(new URL('../../../domains/', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name)
  .sort();

const expected = (keep: (entry: Leftover) => boolean): Expected =>
  Object.fromEntries(
    [
      ...lines.map(([place, line]) => [place, line.person ? line.left : []] as const),
      ...Object.entries(PLACES),
    ]
      .map(([place, left]): [string, NeedleKind[]] => [place, kindsOf(left.filter(keep))])
      .filter(([, kinds]) => kinds.length > 0)
      .sort(([a], [b]) => a.localeCompare(b, 'en')),
  );

/** What a table the database holds, or one of its columns, still needs before the drill can run. */
function unclassified(
  tables: readonly string[],
  columns: ReadonlyMap<string, readonly Column[]>,
  register: Readonly<Record<string, RegisterLine>> = REGISTER,
): string[] {
  const problems: string[] = [];
  for (const table of tables) {
    const line = Object.hasOwn(register, table) ? register[table] : undefined;
    if (line === undefined) {
      problems.push(`${table}: no line in the register`);
      continue;
    }
    const exempt = line.exempt ?? {};
    const named = columns.get(table) ?? [];
    for (const name of Object.keys(exempt)) {
      if (!named.some((c) => c.name === name)) problems.push(`${table}.${name}: no such column`);
    }
    if (line.person) continue;
    for (const column of named) {
      if (column.name in exempt) continue;
      if (holdsPersonId(column) || holdsWords(column)) {
        problems.push(`${table}.${column.name}: can hold a person, and the table says it cannot`);
      }
    }
  }
  for (const table of Object.keys(register)) {
    if (!tables.includes(table)) problems.push(`${table}: a line without a table`);
  }
  return problems.sort();
}

describe('FIX-PROD-005: the privacy drill', () => {
  /** Every line the run logs, at every level: the last test searches them. */
  const logs = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink: logs, level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  const store = createMemoryObjectBytesStore({ bucket: DRILL_BUCKET });
  /** The keys written, so that the bucket can be listed: the stand-in has no list of its own. */
  const written = new Set<string>();
  const listed: typeof store = {
    ...store,
    write: (key, object, context) => {
      written.add(key);
      return store.write(key, object, context);
    },
  };
  const storage = createPrivacyExportStorage(listed);
  const CONTEXT = { correlationId: randomUUID(), cancellation: NEVER_CANCELLED };
  const declared = createDeclaredPolicies([
    { definition: deletionVetoWindowPolicy, contextSchema: deletionVetoWindowContextSchema },
  ]);
  const me = syntheticPerson('me');
  const other = syntheticPerson('other');
  /**
   * The drill's days are in the past, because the database guards a deletion with its own clock: an
   * erasure whose window ends in the future is refused there, whatever the program's clock says.
   */
  let now = new Date(Date.now() - 120 * DAY);
  let columns: ReadonlyMap<string, readonly Column[]> = new Map();
  let handles:
    | {
        readonly database: Database;
        readonly admin: DatabaseTestAdmin;
        readonly connection: QueueConnection;
        readonly harness: TestQueueHarness;
      }
    | undefined;
  const h = () => {
    if (handles === undefined) throw new Error('not initialised');
    return handles;
  };
  const rows = <Row extends Record<string, unknown>>(
    sql: string,
    params: readonly (string | number | boolean | null)[] = [],
  ): Promise<Row[]> => h().admin.rows<Row>(sql, params);
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    unit(() => h().database.transaction(work));
  const clock = (): Date => now;
  const passDays = (days: number): void => {
    now = new Date(now.getTime() + days * DAY);
  };

  // the composition: every participant of the export and of the deletion protocol, on one clock ------

  const section = { storage, storageTimeoutMs: 5_000 };
  const exportRuntime = {
    ...section,
    downloadLinkSeconds: 300,
    failAfterMs: DAY,
    readyWindowMs: 7 * DAY,
  };
  const never = () => Promise.reject(new Error('not reached by the drill'));
  const shared = () => ({
    database: h().database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox,
    clock,
  });
  const identity = () =>
    createCustomerIdentityWorker({
      ...shared(),
      accountDeletion: { intervalMs: HOUR, runBoundMs: 60_000 },
      fixtureDeletionRule: { delayMs: CLOSURE_DELAY },
      privacyExport: exportRuntime,
      privacyExportJob: { intervalMs: HOUR, runBoundMs: 60_000 },
    });
  const engagement = () => createEngagementWorker({ ...shared(), ...ENGAGEMENT_DELIVERY_SETTINGS });
  const growth = () =>
    createGrowthWorker({
      ...shared(),
      ports: {
        contact: { readMarketingContact: never },
        region: { readPropertyRegion: never },
        frequency: { evaluateFrequency: never },
        staffGrants: { lockApproverGrant: never, proposerStillEligible: never },
      },
      jobs: GROWTH_JOB_SETTINGS,
      serviceRequests: { readRequestFacts: never },
    });
  const intelligence = () =>
    createIntelligenceWorker({
      ...shared(),
      minimumGroupSize: null,
      evaluationConsent: never,
      eventSource: outboxEventSource,
      jobs: INTELLIGENCE_JOB_SETTINGS,
    });
  const trustRiskDeps = () => ({ outbox, logger, telemetry: NOOP_TELEMETRY, clock });
  const domainDeps = () => ({ outbox, logger, clock });
  const trustRisk = () =>
    createTrustRiskApplication({
      database: h().database,
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      clock,
    });
  const named = <C extends { readonly name: string }>(consumers: readonly C[], name: string) =>
    consumers.filter((c) => c.name === name);
  const router = () => {
    const identityWorker = identity();
    const sectionDeps = { ...section, exportState: identityWorker.exportSectionState };
    return createConsumerRouter({
      database: h().database,
      contracts,
      consumers: [
        ...identityWorker.consumers,
        createHomeExportConsumer(sectionDeps),
        createDiagnosisExportConsumer(sectionDeps),
        engagement().privacyExportConsumer(sectionDeps),
        ...createBookingExportConsumers(sectionDeps, identityWorker.openHomes),
        // the Trust & Risk half: no deployable composes it yet (plan D-1)
        createIdentityDeletionRequestedConsumer(trustRiskDeps()),
        createDeletionRequestedConsumer(trustRiskDeps()),
        createHomeDeletionRequestedConsumer(trustRiskDeps()),
        // the participants that erase
        ...createDeletionConsumers(domainDeps()),
        ...createWaitlistDeletionConsumers(domainDeps()),
        ...engagement().erasureConsumers,
        ...growth().erasureConsumers,
        ...intelligence().erasureConsumers,
        // the domains that only report what they still hold
        ...named(createCommerceWorker(shared()).consumers, COMMERCE_HELD_REPORT_CONSUMER),
        ...named(createEcosystemWorker(shared()).consumers, ECOSYSTEM_HELD_REPORT_CONSUMER),
        ...createOperationsWorker().consumers,
        ...named(
          createServiceWorker({ logger, telemetry: NOOP_TELEMETRY, outbox }).consumers,
          SERVICE_HELD_REPORT_CONSUMER,
        ),
        ...named(
          createFulfillmentWorker({
            ...shared(),
            matching: { wired: false },
            jobs: FULFILLMENT_JOB_SETTINGS,
            retry: FULFILLMENT_RETRY_SETTINGS,
          }).consumers,
          FULFILLMENT_HELD_REPORT_CONSUMER,
        ),
        ...named(
          createSupplyWorker({
            ...shared(),
            requirements: NO_REQUIREMENTS,
            blocks: UNKNOWN_BLOCK_STATE,
            serviceArea: UNKNOWN_SERVICE_AREA,
            expiration: { intervalMs: HOUR, runBoundMs: 600_000, warningWindowMs: null },
            recalculation: { intervalMs: 300_000, runBoundMs: 240_000 },
          }).consumers,
          SUPPLY_HELD_REPORT_CONSUMER,
        ),
      ],
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 10_000,
    });
  };

  /**
   * Publishes every waiting outbox row to BullMQ and hands each job to the router, until both are
   * empty. A consumer that asks for a retry (an answer that arrived before its question) gets one.
   */
  async function deliverEvents(): Promise<void> {
    const { connection, database, harness } = h();
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    const dispatcher = createOutboxDispatcher({
      database,
      publisher,
      logger,
      settings: {
        batchSize: 100,
        maxAttempts: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 1_000,
        publishTimeoutMs: 5_000,
      },
    });
    const r = router();
    let retries = 0;
    try {
      for (;;) {
        await dispatcher.tick();
        let taken = 0;
        for (const queue of QUEUE_NAMES) {
          for (
            let job = await harness.takeNext(queue);
            job !== undefined;
            job = await harness.takeNext(queue)
          ) {
            taken += 1;
            try {
              await r.process({
                id: job.id,
                name: EVENT_DISPATCH_JOB,
                data: job.data,
                attempt: job.attemptsStarted,
                final: false,
              });
            } catch (error) {
              retries += 1;
              await job.release();
              if (retries > 100) throw error;
              continue;
            }
            await job.complete();
          }
        }
        const [waiting] = await rows<{ n: string }>(
          'SELECT count(*) AS n FROM platform.outbox_events WHERE published_at IS NULL',
        );
        if (taken === 0 && waiting?.n === '0') return;
      }
    } finally {
      await publisher.close();
    }
  }

  const jobContext = () => ({
    signal: new AbortController().signal,
    correlationId: randomUUID(),
    runBoundMs: 60_000,
    boundReached: () => false,
  });
  const sweep = () =>
    inTx((tx) =>
      runDeletionSweep(trustRiskDeps(), tx, {
        actor: system(DELETION_SWEEP_ACTOR_KEY),
        asOf: now,
        batchSize: 50,
      }),
    );
  /** Every participant's own erasure pass, as the runbook's operator would run them. */
  const batchSize = 50;
  /** The one list of the erasing domains: a name stands here only with its pass, and every pass is run. */
  const erasurePasses: Readonly<Record<string, () => Promise<number>>> = {
    'customer-identity': async () =>
      (
        await identity().runErasureHardDeletePass({
          actor: system(ERASURE_HARD_DELETE_ACTOR_KEY),
          batchSize,
        })
      ).erased,
    'diagnosis-ai': async () =>
      (
        await runHardDeletePass(
          { ...domainDeps(), database: h().database },
          {
            actor: system(HARD_DELETE_ACTOR_KEY),
            store: listed,
            storageTimeoutMs: 5_000,
            batchSize,
          },
        )
      ).deleted,
    'home-intelligence': async () =>
      (
        await runWaitlistHardDeletePass(
          { ...domainDeps(), database: h().database },
          { actor: system(WAITLIST_HARD_DELETE_ACTOR_KEY), batchSize },
        )
      ).deleted,
    engagement: async () => (await engagement().runErasureHardDeletePass({ batchSize })).erased,
    growth: async () => (await growth().runErasureHardDeletePass({ batchSize })).erased,
    intelligence: async () => (await intelligence().runErasureHardDeletePass({ batchSize })).erased,
  };
  const erasingDomains = Object.keys(erasurePasses);

  async function runErasurePasses(): Promise<Record<string, number>> {
    return unit(async () => {
      const erased: Record<string, number> = {};
      for (const [domain, pass] of Object.entries(erasurePasses)) erased[domain] = await pass();
      return erased;
    });
  }

  async function activateVetoWindow(): Promise<void> {
    const { commands } = trustRisk();
    const reason = 'Reviewed at the policy board';
    const created = await inTx((tx) =>
      commands.createPolicyVersion(tx, {
        policyName: deletionVetoWindowPolicy.name,
        scope: {},
        values: { vetoWindowHours: WINDOW_HOURS },
        effectiveFrom: null,
        effectiveTo: null,
        actor: ADMIN,
      }),
    );
    const versionId = created.policy_version_id;
    const validated = await inTx((tx) =>
      commands.validatePolicyVersion(tx, {
        versionId,
        expectedVersion: created.version,
        actor: ADMIN,
      }),
    );
    const approved = await inTx((tx) =>
      commands.approvePolicyVersion(tx, {
        versionId,
        expectedVersion: validated.version,
        reason,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: APPROVER,
      }),
    );
    await inTx((tx) =>
      commands.activatePolicyVersion(tx, {
        environment: 'development',
        versionId,
        expectedVersion: approved.version,
        reason,
        actor: APPROVER,
      }),
    );
  }

  // planting and searching --------------------------------------------------------------------------

  /** Runs with triggers and foreign keys off (plan D-2), so one row per table is enough. */
  const inTransaction =
    (tx: Transaction) =>
    async <Row extends Record<string, unknown>>(
      sql: string,
      params: readonly (string | number | boolean | null)[] = [],
    ): Promise<Row[]> => [...(await tx.query<Row>(sql, [...params])).rows];
  const reasonOf = (error: unknown): string =>
    JSON.stringify(
      error,
      Object.getOwnPropertyNames(error).filter((n) => n !== 'stack'),
    );
  const plantOne = (person: SyntheticPerson, table: string, line: RegisterLine) =>
    h().database.transaction(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      const plant = createPlanter(inTransaction(tx), columns);
      await plant(person, table, line.person ? line : {});
      for (const set of line.person ? (line.also ?? []) : []) {
        await plant(person, table, { ...line, set });
      }
    });
  const FILES: readonly (readonly [string, (person: SyntheticPerson) => string])[] = [
    [
      'diagnostics',
      (p) =>
        `diagnostics/${plantedId(p, 'diagnosis.diagnostic_cases')}/original/${plantedId(p, 'diagnosis.media_assets')}`,
    ],
    [
      'work-orders',
      (p) =>
        `work-orders/${plantedId(p, 'service.work_orders')}/after/${plantedId(p, 'service.completion_evidence')}`,
    ],
    [
      'credentials',
      (p) =>
        `credentials/${plantedId(p, 'supply.credentials')}/${plantedId(p, 'supply.evidence_objects')}`,
    ],
  ];
  const putFile = (key: string, text: string) =>
    listed.write(
      key,
      { contentType: 'text/plain', bytes: new TextEncoder().encode(text) },
      CONTEXT,
    );

  async function plantPerson(person: SyntheticPerson): Promise<void> {
    // every failing table in one message, so a new table is not found one run at a time
    const failed: string[] = [];
    for (const [table, line] of lines) {
      const supporting = SUPPORTING_TABLES.some((name) => name === table);
      if (!supporting && (!line.person || line.writtenByRun === true)) continue;
      try {
        await plantOne(person, table, line);
      } catch (error) {
        failed.push(`${table}: ${reasonOf(error)}`);
      }
    }
    expect(failed).toEqual([]);
    for (const [, keyOf] of FILES) await putFile(keyOf(person), `a file of ${person.marker}`);
  }

  const bucket = {
    keys: () => [...written],
    bytesOf: (key: string): Uint8Array => contents.get(key) ?? new Uint8Array(),
  };
  let contents = new Map<string, Uint8Array>();
  async function search(person: SyntheticPerson): Promise<Findings[]> {
    contents = new Map();
    for (const key of [...written]) {
      const bytes = await store.read(key, CONTEXT);
      if (bytes === undefined) written.delete(key);
      else contents.set(key, bytes);
    }
    return [
      await searchDatabase(rows, person),
      await searchRedis(h().connection, person),
      searchBucket(bucket, person),
    ];
  }
  const found = async (person: SyntheticPerson): Promise<Expected> =>
    summary(...(await search(person)));
  const plantedTables = lines.flatMap(([table, line]) =>
    line.person && line.writtenByRun !== true ? [table] : [],
  );

  async function closeAccount(person: SyntheticPerson): Promise<void> {
    const app = createCustomerIdentityApplication({
      ...shared(),
      privacyExport: exportRuntime,
    });
    const [user] = await rows<{ version: number }>(
      'SELECT version FROM identity.users WHERE id = $1',
      [person.userId],
    );
    await inTx((tx) =>
      app.commands.closeOwnAccount(tx, {
        actor: { type: 'user', userId: person.userId },
        body: { expected_version: user?.version },
      }),
    );
    // the database dates a status change itself: the closing is moved to the drill's own day
    await rows('UPDATE identity.users SET status_changed_at = $2::timestamptz WHERE id = $1', [
      person.userId,
      now.toISOString(),
    ]);
    await deliverEvents();
  }
  const makeDeletionDue = async (): Promise<void> => {
    now = new Date(now.getTime() + CLOSURE_DELAY + HOUR);
    expect(await unit(() => identity().accountDeletionJob.run(jobContext()))).toMatchObject({
      outcome: 'succeeded',
      summary: { published: 1 },
    });
    await deliverEvents();
  };
  const passWindow = async () => {
    now = new Date(now.getTime() + WINDOW_HOURS * HOUR + 60_000);
    const swept = await sweep();
    await deliverEvents();
    return swept;
  };
  const erasedAt = async (person: SyntheticPerson): Promise<unknown> =>
    (
      await rows<{ erased_at: unknown }>('SELECT erased_at FROM identity.users WHERE id = $1', [
        person.userId,
      ])
    )[0]?.erased_at;

  beforeAll(async () => {
    const database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    const admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(required('REDIS_URL')) },
      logger,
    });
    const harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `drill-${randomUUID().slice(0, 8)}`,
    });
    handles = { database, admin, connection, harness };
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    columns = await readColumns(rows);
  });
  afterAll(async () => {
    try {
      await handles?.harness.close();
      await handles?.connection.close();
      await handles?.admin.tearDown();
    } finally {
      await handles?.database.close();
    }
  });

  let otherBefore: Findings[] = [];

  /**
   * The person changes the times they can work, through Supply's own command: its audit row keeps the
   * times before and after (owner decision 2026-12-25, statement 3).
   */
  const changeWorkingTimes = async (person: SyntheticPerson, starts: string, ends: string) => {
    const supply = createSupplyApplication({
      ...shared(),
      deciderScope: { contractorIdsOf: () => Promise.reject(new Error('not asked')) },
      stepGate: { evaluate: () => Promise.reject(new Error('not asked')) },
      requirements: NO_REQUIREMENTS,
      blocks: UNKNOWN_BLOCK_STATE,
      serviceArea: UNKNOWN_SERVICE_AREA,
      backgroundCheck: refusingBackgroundCheckPort,
    });
    const technicianId = plantedId(person, 'supply.technicians');
    const { version } = await supply.queries.getMyAvailability(technicianId, person.userId);
    await inTx((tx) =>
      supply.commands.setMyAvailability(tx, {
        actor: { type: 'user', userId: person.userId },
        operationId: randomUUID(),
        technicianId,
        body: { expected_version: version, windows: [{ starts_at: starts, ends_at: ends }] },
      }),
    );
  };
  const timesRecords = (person: SyntheticPerson) =>
    rows<{ row: string }>(
      `SELECT to_jsonb(a)::text AS row FROM platform.audit_events a
        WHERE action = 'technician.availability-set' AND actor_id = $1 ORDER BY occurred_at, audit_id`,
      [person.userId],
    );
  let timesBefore: { row: string }[] = [];

  test('every table and column of the database is classified; a new table or column is not', async () => {
    expect(unclassified(await listTables(rows), columns)).toEqual([]);
    await rows('CREATE TABLE home.drill_new_table (id uuid PRIMARY KEY, note text)');
    await rows('ALTER TABLE home.properties ADD COLUMN drill_added_by uuid');
    try {
      expect(unclassified(await listTables(rows), await readColumns(rows))).toEqual([
        'home.drill_new_table: no line in the register',
        'home.properties.drill_added_by: can hold a person, and the table says it cannot',
      ]);
    } finally {
      await rows('ALTER TABLE home.properties DROP COLUMN drill_added_by');
      await rows('DROP TABLE home.drill_new_table');
    }
  });

  test('a table that leads to a person is in the list of the copy, whatever the register calls it', async () => {
    expect(leadsUnsaid(columns)).toEqual([]);
    await rows(
      `CREATE TABLE home.drill_leading (id uuid PRIMARY KEY, work_order_id uuid,
         about uuid REFERENCES home.properties (id), asked_by_user_id uuid, label text)`,
    );
    try {
      expect(leadsUnsaid(await readColumns(rows))).toEqual([
        "home.drill_leading.about: leads to home.properties, and the copy's list does not name it",
        "home.drill_leading.asked_by_user_id: leads to identity.users, and the copy's list does not name it",
        "home.drill_leading.work_order_id: leads to service.work_orders, and the copy's list does not name it",
      ]);
    } finally {
      await rows('DROP TABLE home.drill_leading');
    }
  });

  test('the search finds the person in every place a row or a file was planted', async () => {
    await activateVetoWindow();
    now = new Date(now.getTime() + HOUR);
    await plantPerson(me);
    await plantPerson(other);
    const before = await found(me);
    expect(Object.keys(before).sort()).toEqual(
      [...plantedTables, ...FILES.map(([place]) => `files:${place}`)].sort(),
    );
    // each table shows at least what the register says it keeps
    for (const [table, line] of lines) {
      if (!line.person || line.writtenByRun === true) continue;
      expect(before[table], table).toEqual(expect.arrayContaining(kindsOf(line.left)));
    }
    otherBefore = await search(other);
    // after the search, because the change also writes an event
    await changeWorkingTimes(me, '2031-03-04T05:06:07Z', '2031-03-04T15:16:17Z');
    await changeWorkingTimes(me, '2032-03-04T05:06:07Z', '2032-03-04T15:16:17Z');
    timesBefore = await timesRecords(me);
    expect(timesBefore).toHaveLength(2);
    expect(timesBefore[1]?.row).toContain('2031-03-04T05:06:07.000Z/2031-03-04T15:16:17.000Z');
    expect(timesBefore[1]?.row).toContain('2032-03-04T05:06:07.000Z/2032-03-04T15:16:17.000Z');
  });

  /**
   * The person's whole copy, made inside one transaction with the real commands, consumers and job, in
   * a file store of its own; `without` first removes the rows of one table: the person's own, or those of
   * `of`. The tables that only lead to a person get a row for both people here. Undone at the end.
   */
  const undone = new Error('undone on purpose');
  /** The tables that only lead to the person: all of the two domains of a booking, and one the copy reads. */
  const linkedTables = lines.flatMap(([table, line]) =>
    table === 'engagement.delivery_attempts' ||
    (!line.person && line.open !== undefined && /^(fulfillment|service)\./.test(table))
      ? [table]
      : [],
  );
  /** The app shows findings, parts and the outcome of completed work only. */
  const LINKED_ROWS: Readonly<Record<string, PlantOverride>> = {
    'service.work_orders': {
      set: { state: 'COMPLETED', state_changed_at: '2026-01-02T00:00:00Z' },
    },
    'fulfillment.request_availability_windows': {
      set: { starts_at: '2026-01-02T08:00:00Z', ends_at: '2026-01-02T12:00:00Z' },
    },
  };
  /** The app opens a home through a household's grant only; the register's own row is a direct one. */
  const GRANTS = 'identity.property_access_grants';
  const householdGrant = (owner: SyntheticPerson): PlantOverride => ({
    set: {
      id: randomUUID(),
      grantee_type: 'household',
      household_id: plantedId(owner, 'identity.households'),
      user_id: null,
    },
  });
  async function copyOf(person: SyntheticPerson, without?: string, of = person): Promise<string> {
    let copy = '';
    const files = createPrivacyExportStorage(
      createMemoryObjectBytesStore({ bucket: DRILL_BUCKET }),
    );
    const work = async (tx: Transaction): Promise<void> => {
      await tx.query('SET LOCAL session_replication_role = replica');
      const plant = createPlanter(inTransaction(tx), columns);
      for (const table of linkedTables) {
        for (const owner of [me, other]) await plant(owner, table, LINKED_ROWS[table]);
      }
      for (const owner of [me, other]) await plant(owner, GRANTS, householdGrant(owner));
      if (without !== undefined) {
        // a row of a linked table holds no value of the person, only the id of another planted row
        const values = [...linkedTables, GRANTS].includes(without)
          ? lines.map(([table]) => plantedId(of, table))
          : [of.userId, of.street, of.marker];
        const removed = await tx.query(
          `DELETE FROM ${without} t WHERE to_jsonb(t)::text LIKE ANY ($1::text[])`,
          [values.map((value) => `%${value}%`)],
        );
        expect(removed.rowCount, without).toBeGreaterThan(0);
      }
      await tx.query('SET LOCAL session_replication_role = origin');
      const database = {
        ...h().database,
        transaction: <T>(inner: (own: Transaction) => Promise<T>): Promise<T> => inner(tx),
      };
      const runtime = { ...exportRuntime, storage: files };
      const deps = { ...shared(), database, privacyExport: runtime };
      const requested = await createCustomerIdentityApplication(deps).commands.requestDataExport(
        tx,
        {
          actor: { type: 'user', userId: person.userId },
        },
      );
      const exportId = requested.data.export_id;
      const worker = createCustomerIdentityWorker({
        ...deps,
        accountDeletion: { intervalMs: HOUR, runBoundMs: 60_000 },
        privacyExportJob: { intervalMs: HOUR, runBoundMs: 60_000 },
      });
      const section = {
        storage: files,
        storageTimeoutMs: 5_000,
        exportState: worker.exportSectionState,
      };
      const consumers: EventConsumer[] = [
        createHomeExportConsumer(section),
        createDiagnosisExportConsumer(section),
        engagement().privacyExportConsumer(section),
        ...createBookingExportConsumers(section, worker.openHomes),
      ];
      const at = now.toISOString();
      const event = {
        event_id: randomUUID(),
        event_type: 'fixora.customer_identity.privacy_export_requested',
        event_version: 1,
        aggregate_type: 'ExportRequest',
        aggregate_id: exportId,
        occurred_at: at,
        recorded_at: at,
        actor_type: 'user' as const,
        actor_id: person.userId,
        market_id: null,
        correlation_id: randomUUID(),
        causation_id: null,
        payload: { export_id: exportId, user_id: person.userId },
        metadata: { producer: 'customer-identity', schema: 'drill' },
      };
      for (const consumer of consumers) {
        expect(await deliverEvent(database.transaction, consumer, event)).toMatchObject({
          outcome: 'applied',
        });
      }
      const job = worker.privacyExportPreparationJob;
      if (job === undefined) throw new Error('no export job');
      expect(await job.run(jobContext())).toMatchObject({ summary: { ready: 1 } });
      const read = async (name: string): Promise<string> =>
        new TextDecoder('utf-8', { fatal: false }).decode(
          await files.read(exportId, name, CONTEXT),
        );
      // the parts, not the archive: its checksums follow the export's own id
      const parts = [...(await read('bundle.zip')).matchAll(/"name": "([a-z-]+\.json)"/g)];
      expect(parts.length).toBeGreaterThan(1);
      for (const [, name = ''] of parts) copy += (await read(name)).replaceAll(exportId, 'ID');
      throw undone;
    };
    await inTx(work).catch((error: unknown) => {
      if (error !== undone) throw error;
    });
    return copy;
  }

  const NO_COPY_WITHOUT = ['identity.users', 'service.scope_version_price_lines'];

  test('copy: which tables a person’s copy is made from is exactly what the list says', async () => {
    const whole = await copyOf(me);
    expect(await copyOf(me)).toBe(whole); // so that a difference below comes from the table alone
    const wrong: string[] = [];
    for (const table of [...plantedTables, ...linkedTables]) {
      if (NO_COPY_WITHOUT.includes(table)) continue;
      const used = (await copyOf(me, table)) !== whole;
      if (used !== (typeof COPY[table] === 'string')) {
        wrong.push(`${table}: ${used ? 'in the copy' : 'left out'}, and the list says otherwise`);
      }
    }
    expect(wrong).toEqual([]);
    // the other way round: no row of another person changes the copy, whatever its values look like
    const strangers: string[] = [];
    for (const table of [...plantedTables, ...linkedTables]) {
      if ((await copyOf(me, table, other)) !== whole) strangers.push(table);
    }
    expect(strangers, 'tables whose rows of another person are in the copy').toEqual([]);
    // without the account there is no copy at all, and a price without its lines cannot be read
    await expect(copyOf(me, 'identity.users')).rejects.toThrow('The user account was not found');
    await expect(copyOf(me, 'service.scope_version_price_lines')).rejects.toThrow(TypeError);
  }, 240_000); // two copies for every table: 17 s in CI, past 60 s on a slow machine

  test('export: the bundle holds the person’s data, nothing of the other person, and expires', async () => {
    const app = createCustomerIdentityApplication({ ...shared(), privacyExport: exportRuntime });
    const requested = await inTx((tx) =>
      app.commands.requestDataExport(tx, { actor: { type: 'user', userId: me.userId } }),
    );
    const exportId = requested.data.export_id;
    await deliverEvents();
    const job = identity().privacyExportPreparationJob;
    if (job === undefined) throw new Error('no export job');
    expect(await unit(() => job.run(jobContext()))).toMatchObject({ outcome: 'succeeded' });
    const bundle = await storage.read(exportId, 'bundle.zip', CONTEXT);
    if (bundle === undefined) throw new Error('no bundle');
    // stored entries, not compressed: the JSON is readable inside the archive
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bundle);
    expect(kindsIn(me, text)).toEqual(expect.arrayContaining(['account id', 'contact']));
    expect(kindsIn(other, text)).toEqual([]);
    for (const name of [
      'home-intelligence',
      'diagnosis-ai',
      'engagement',
      'marketplace-fulfillment',
      'service-execution',
    ]) {
      expect(text).toContain(`"section": "${name}"`);
    }
    // the export has no Supply section and no audit record: the working times are not in it, neither
    // today's nor the ones an audit row keeps (FIX-OPSW-007 plan, section 15)
    expect(text).not.toContain('2031-03-04');
    expect(text).not.toContain('2032-03-04');
    // seven days later the bundle and its parts are gone
    passDays(8);
    const operation = RETENTION_BINDINGS['identity-privacy-export'];
    if (operation === undefined) throw new Error('no export retention');
    await inTx((tx) =>
      operation.expire(tx, {
        actor: system(RETENTION_EXPIRY_ACTOR_KEY),
        asOf: now,
        cutoff: new Date(now.getTime() - 7 * DAY),
        batchSize: 50,
      }),
    );
    await unit(() =>
      identity().runExportObjectCleanupPass({
        actor: system(PRIVACY_EXPORT_CLEANUP_ACTOR_KEY),
        batchSize: 50,
      }),
    );
    await search(me);
    expect([...written].filter((key) => key.includes(exportId))).toEqual([]);
  });

  /** Two backups of the whole database: before the person closes the account, and while they wait. */
  const backups: { active?: Backup; waiting?: Backup } = {};
  const backUp = (): Promise<Backup> => inTx(takeBackup);

  test('hold: while the person is held nothing is erased anywhere, and a release starts again', async () => {
    backups.active = await backUp();
    const hold = await inTx((tx) =>
      trustRisk().commands.placeRetentionHold(tx, {
        subject: { type: 'user', id: me.userId },
        kind: 'legal',
        reason: `Held by the drill, ${me.marker}`,
        actor: ADMIN,
      }),
    );
    await closeAccount(me);
    const before = await found(me);
    await makeDeletionDue();
    expect(await passWindow()).toMatchObject({ cleared: 0 });
    expect(await runErasurePasses()).toEqual({
      'customer-identity': 0,
      'diagnosis-ai': 0,
      'home-intelligence': 0,
      engagement: 0,
      growth: 0,
      intelligence: 0,
    });
    const held = await found(me);
    for (const [place, kinds] of Object.entries(before)) {
      expect(held[place], place).toEqual(expect.arrayContaining(kinds));
    }
    await inTx((tx) =>
      trustRisk().commands.releaseRetentionHold(tx, {
        holdId: hold.hold_id,
        expectedVersion: hold.version,
        reason: `Released by the drill, ${me.marker}`,
        actor: ADMIN,
      }),
    );
    expect((await sweep()).reopened).toBeGreaterThan(0);
    await deliverEvents();
  });

  test('erase: what is left is exactly what the register lists, and the other person is untouched', async () => {
    backups.waiting = await backUp();
    expect((await passWindow()).cleared).toBeGreaterThan(0);
    const passes = await runErasurePasses();
    for (const [name, count] of Object.entries(passes)) expect(count, name).toBeGreaterThan(0);
    await deliverEvents();
    expect(await erasedAt(me)).toBeInstanceOf(Date);
    expect(await found(me)).toEqual(expected(() => true));
    // audit rows stay unchanged (FD-14 statement 3), the working times in them too: beside the
    // anonymous account id, and nothing else that names the person
    const timesAfter = await timesRecords(me);
    expect(timesAfter).toEqual(timesBefore);
    expect(kindsIn(me, timesAfter.map(({ row }) => row).join('\n'))).toEqual(['account id']);
    const otherAfter = await search(other);
    expect(otherAfter[0]).toEqual(otherBefore[0]);
    expect(otherAfter[2]).toEqual(otherBefore[2]);
  });

  test('every domain answered the erasure: it erased, decided, or reported each of its tables that is left (G-SVC-DEL-2)', async () => {
    const reports = await rows<{ domain: string; generation: string; tables: { table: string }[] }>(
      `SELECT after_summary->>'domain' AS domain, after_summary->>'generation' AS generation,
              after_summary->'tables' AS tables
         FROM platform.audit_events
        WHERE action = 'account-erasure.held' AND resource_type = 'user' AND resource_id = $1
        ORDER BY 1`,
      [me.userId],
    );
    // the held run before this one and the run that erased: each reporter answers both
    const generations = [...new Set(reports.map(({ generation }) => generation))];
    expect(generations).toHaveLength(2);
    const left = Object.keys(await found(me));
    for (const generation of generations) {
      const own = reports.filter((r) => r.generation === generation);
      expect([...own.map((r) => r.domain), ...erasingDomains, DECIDING_DOMAIN].sort()).toEqual(
        DOMAINS,
      );
      // what is left in a table of a reporting domain is a table that this run's report names
      const named = new Set(own.flatMap(({ tables }) => tables.map(({ table }) => table)));
      const schemas = new Set([...named].map((table) => table.split('.')[0]));
      schemas.delete('platform');
      expect(schemas.size).toBeGreaterThanOrEqual(own.length);
      const held = left.filter((place) => schemas.has(place.split('.')[0]));
      expect(held.length).toBeGreaterThan(0);
      expect(held.filter((table) => !named.has(table))).toEqual([]);
    }
  });

  test('the search reports leftovers planted on purpose: a table, a hashed value in Redis, a file', async () => {
    const clean = expected(() => true);
    const table = 'home.waitlist_entries';
    expect(clean[table]).toBeUndefined();
    const line = REGISTER[table];
    if (line?.person !== true) throw new Error('the register changed');
    const key = 'fixora:development:cache:drill:leftover';
    const { client } = h().connection;
    await plantOne(me, table, line);
    await client.set(key, Buffer.from(me.email).toString('base64'), 'PX', 60_000);
    await putFile('leftovers/one', Buffer.from(me.street).toString('hex'));
    try {
      expect(await found(me)).toEqual({
        ...clean,
        [table]: ['account id'],
        'files:leftovers': ['street address'],
        'redis:cache': ['contact'],
      });
    } finally {
      await h().database.transaction(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(`DELETE FROM ${table} WHERE user_id = $1`, [me.userId]);
      });
      await client.del(key);
      await store.delete('leftovers/one', CONTEXT);
    }
    expect(await found(me)).toEqual(clean);
  });

  test('what the anonymous account id still leads to: the home’s street address, the technician, the payments', async () => {
    // G-ID-RET-1 and G-HOME-RET-1: neither the grant nor the address has a decision yet
    const [link] = await rows<{ line1: string }>(
      `SELECT a.line1 FROM identity.property_access_grants g
         JOIN home.property_addresses a ON a.property_id = g.property_id
        WHERE to_jsonb(g)::text LIKE '%' || $1 || '%'`,
      [me.userId],
    );
    expect(link?.line1).toBe(me.street);
    // and through these ids to every table the register calls linked (G-SUP-DEL-1, G-COM-DEL-1)
    const records = await rows<{ id: string }>(
      `SELECT id FROM supply.technicians WHERE user_id = $1
       UNION ALL SELECT payment_id FROM commerce.provider_call_intents WHERE asked_by_user_id = $1`,
      [me.userId],
    );
    expect(records.map((row) => row.id).sort()).toEqual(
      ['supply.technicians', 'commerce.payments'].map((table) => plantedId(me, table)).sort(),
    );
  });

  test('expire: 30 days and one year later the decided short-lived records are gone', async () => {
    const asOf = new Date(Date.now() + 400 * DAY);
    const swept = activeRetentionClasses(RETENTION_CLASSES);
    for (const entry of swept) {
      const { years, days } = windowParams(entry.window);
      const cutoff = new Date(asOf.getTime() - (years * 366 + days) * DAY);
      const operation = RETENTION_BINDINGS[entry.id];
      if (operation === undefined) throw new Error(`${entry.id} has no operation`);
      let deleted: number;
      do {
        ({ deleted } = await inTx((tx) =>
          operation.expire(tx, {
            actor: system(RETENTION_EXPIRY_ACTOR_KEY),
            asOf,
            cutoff,
            batchSize: 500,
          }),
        ));
      } while (deleted === 500);
    }
    // G-PROD-005-1: the queues are quiet now; the worker's clean-up, for every job that has finished
    const finishedJobs = createFinishedJobCleaner({
      connection: h().connection,
      environment: 'development',
      logger,
      prefix: h().harness.prefix,
    });
    try {
      await finishedJobs.clean(1, new AbortController().signal);
    } finally {
      await finishedJobs.close();
    }
    expect(await found(me)).toEqual(expected((entry) => !('expires' in entry)));
  });

  test('a hold on the person’s work order does not stop the erasure today (OD-ENG-004-02, open)', async () => {
    await inTx((tx) =>
      trustRisk().commands.placeRetentionHold(tx, {
        subject: { type: 'work_order', id: plantedId(other, 'service.work_orders') },
        kind: 'legal',
        reason: 'Held by the drill',
        actor: ADMIN,
      }),
    );
    await closeAccount(other);
    await makeDeletionDue();
    await passWindow();
    await runErasurePasses();
    // recorded, not approved: whether this should wait is the owners' question
    expect(await erasedAt(other)).toBeInstanceOf(Date);
  });

  /** The database goes back to the backup; Redis starts empty, as the restore runbook says. */
  async function restore(backup: Backup | undefined): Promise<void> {
    if (backup === undefined) throw new Error('no backup was taken');
    await inTx((tx) => restoreBackup(tx, backup));
    expect(await backUp()).toEqual(backup);
    const { connection, harness, ...rest } = h();
    await harness.close();
    handles = {
      ...rest,
      connection,
      harness: createTestQueueHarness({
        connection,
        environment: 'development',
        logger,
        run: `drill-${randomUUID().slice(0, 8)}`,
      }),
    };
  }
  const nothingErased = {
    'customer-identity': 0,
    'diagnosis-ai': 0,
    'home-intelligence': 0,
    engagement: 0,
    growth: 0,
    intelligence: 0,
  };
  /** The database and the files; the queues were rebuilt, so what is in Redis depends on the run. */
  const stored = (places: Expected): Expected =>
    Object.fromEntries(Object.entries(places).filter(([place]) => !place.startsWith('redis:')));

  test('restore: a backup from before the request brings the person back, and nothing erases them again by itself', async () => {
    expect(await erasedAt(me)).toBeInstanceOf(Date);
    await restore(backups.active);
    // recorded, not approved: what must happen now is counsel's question (OD-DATA-006-05)
    expect(await erasedAt(me)).toBeNull();
    const back = await found(me);
    for (const table of plantedTables) expect(back[table], table).toBeDefined();
    // the erased files stay erased: the rows that came back point at nothing
    expect(back['files:diagnostics']).toBeUndefined();
    now = new Date(now.getTime() + CLOSURE_DELAY + HOUR);
    expect(await unit(() => identity().accountDeletionJob.run(jobContext()))).toMatchObject({
      summary: { published: 0 },
    });
    await deliverEvents();
    expect(await runErasurePasses()).toEqual(nothingErased);
    expect(await erasedAt(me)).toBeNull();
  });

  test('restore: asked again, the normal way erases the person a second time, the missing files included', async () => {
    await closeAccount(me);
    await makeDeletionDue();
    expect((await passWindow()).cleared).toBeGreaterThan(0);
    await runErasurePasses();
    await deliverEvents();
    expect(await erasedAt(me)).toBeInstanceOf(Date);
    // the backup is older than the hold, so its record is not in this database
    const { 'risk.retention_holds': hold, ...left } = stored(expected(() => true));
    expect(hold).toBeDefined();
    expect(stored(await found(me))).toEqual(left);
  });

  test('restore: a backup from while the request was waiting finishes the erasure by itself', async () => {
    await restore(backups.waiting);
    expect(await erasedAt(me)).toBeNull();
    expect((await passWindow()).cleared).toBeGreaterThan(0);
    await runErasurePasses();
    await deliverEvents();
    expect(await erasedAt(me)).toBeInstanceOf(Date);
    expect(stored(await found(me))).toEqual(stored(expected(() => true)));
  });

  test('logs: every line of the whole run, at every level, names the person by the account id only', () => {
    const text = logs.records.map((record) => JSON.stringify(record)).join('\n');
    expect(logs.records.length).toBeGreaterThan(100);
    // how long log lines are kept is open (FD-14 F-4)
    for (const person of [me, other]) expect(kindsIn(person, text)).toEqual(['account id']);
  });
});
