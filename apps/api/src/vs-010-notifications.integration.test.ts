import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  EXPORT_SECTION_DOMAINS,
  createCustomerIdentityWorker,
} from '@fixora/domain-customer-identity/application';
import {
  NOTICE_CONSUMERS,
  NOTIFICATION_CATALOGUE,
  createEngagementWorkflowHealthSampler,
} from '@fixora/domain-engagement/application';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { createQueueConnection } from '@fixora/platform-queues';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import {
  createMemoryObjectBytesStore,
  createMemoryObjectStore,
} from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';
import { visitDayHasCome } from './test-support/visit-day.js';

/**
 * FIX-VS-010 Part 1 (plan `docs/implementation/FIX-VS-010-plan.md`): the server-side proof that a
 * business event reaches the right person as a consent-checked notification through Engagement,
 * once, and that a delivery failure never undoes the business fact and reaches a person.
 *
 * The notices are Engagement's own catalogue (`NOTIFICATION_CATALOGUE`), never a copy of it: test 0
 * fails when an entry has no proof here, and tests 1 to 4 each run EVERY entry that a homeowner gets. Each notice comes from
 * its producer's own command, by its own actor (Diagnosis, Fulfillment, Service Execution, and
 * Customer & Identity's own export assembly over a memory store, plan section 11), over the real HTTP pipeline, the real Customer & Identity `Authorizer`, the real
 * Fulfillment, Service Execution and Operations compositions, the real outbox, and a REAL
 * `fixora-worker` process (its built entry point) over a real PostgreSQL and Redis: its dispatcher,
 * BullMQ, consumer runner, the Engagement consumers, `SendNotification` and `RetryDelivery` on its
 * scheduler, the Service Execution consumer and the Operations case intake. The homeowner reads the
 * notices through the real inbox routes. Then the hostile paths: redelivery and a lost marker, a
 * preference and a consent basis lost before delivery, and a forced delivery failure (a channel
 * stand-in, plan D-7) that a person resolves through the Operations routes.
 *
 * In-app is the only channel switched on (OD-W7-03 B; email off). Fixture data only: policy versions
 * authored through Trust & Risk's own commands, opaque codes, fixture ZIPs and address, no real
 * person. Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a
 * dedicated test database and `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP, not a pilot ZIP
const DAY = 86_400_000;
const HOUR = 3_600_000;
const WORDING = 'VS010 fixture wording: you have an update in Fixora.';
/**
 * The proof of each catalogue notice: the event that causes it, the record it is about and the
 * channels it is proved on. The LIST is Engagement's catalogue; test 0 holds this table to it, so a
 * new notice, a new channel or another record type fails there until it is proved.
 */
const PROOFS = {
  DIAGNOSTIC_RESULT_READY: {
    event: 'fixora.diagnosis_ai.diagnostic_result_ready',
    related: 'DIAGNOSTIC_CASE',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  TECHNICIAN_ASSIGNED: {
    event: 'fixora.marketplace_fulfillment.technician_assigned',
    related: 'SERVICE_REQUEST',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  APPOINTMENT_SCHEDULED: {
    event: 'fixora.marketplace_fulfillment.appointment_scheduled',
    related: 'APPOINTMENT',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  SCOPE_CHANGE_REQUESTED: {
    event: 'fixora.service_execution.scope_change_requested',
    related: 'WORK_ORDER',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  WORK_COMPLETED: {
    event: 'fixora.service_execution.work_completed',
    related: 'WORK_ORDER',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  REQUEST_CLOSED_BEFORE_WORK: {
    event: 'fixora.marketplace_fulfillment.request_closed_before_work',
    related: 'SERVICE_REQUEST',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  HOMEOWNER_QUESTION_ASKED: {
    event: 'fixora.marketplace_fulfillment.homeowner_question_asked',
    related: 'SERVICE_REQUEST',
    topic: 'service_updates',
    channels: ['IN_APP'],
  },
  PRIVACY_EXPORT_READY: {
    event: 'fixora.customer_identity.privacy_export_ready',
    related: 'PRIVACY_EXPORT',
    topic: 'account_notices',
    channels: ['IN_APP'],
  },
} as const;
type NoticeType = keyof typeof PROOFS;
/** Notices to a company's administrators, never to a homeowner: `payee-setup-notices.integration.test.ts`. */
const TO_A_COMPANY: readonly string[] = ['PAYEE_SETUP_REQUESTED'];
const TO_A_HOMEOWNER = NOTIFICATION_CATALOGUE.filter(
  (e) => !TO_A_COMPANY.includes(e.notificationType),
);
/** Every notice Engagement sends about a person's own service or account, from the catalogue itself. */
const CATALOGUE = TO_A_HOMEOWNER.map((e) => e.notificationType) as readonly NoticeType[];

/** What one journey produced for a notice: the producer's event and the record it is about. */
interface Produced {
  readonly eventId: string;
  readonly recordId: string;
}
type Journey = ReadonlyMap<NoticeType, Produced>;
const WORKER_IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const SEND_JOB = 'engagement-send-notification';
const RETRY_JOB = 'engagement-retry-delivery';
const SENDER = { type: 'system' as const, id: systemActorId('engagement.send-notification') };
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const FIRST_PRICE = { total: usd(12550), lines: [{ kind: 'LABOR', amount: usd(12550) }] };
const CHANGED_PRICE = { total: usd(14550), lines: [{ kind: 'LABOR', amount: usd(14550) }] };

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

/** One recorded step of the proof: the completion record's actor, step and outcome (requirement step 3). */
interface Evidence {
  readonly n: number;
  readonly scenario: string;
  readonly step: string;
  readonly actor: string;
  readonly operation: string;
  readonly status: number | null;
  readonly outcome: string;
  readonly at: string;
  /** The correlation id the server answered with: it leads to the audit and outbox rows of the hop. */
  readonly correlation_id: string | null;
}

interface Actor {
  readonly name: string;
  readonly principal: Principal | undefined;
}

interface NoticeRow extends Record<string, unknown> {
  id: string;
  notification_type: string;
  state: string;
  related_record_type: string | null;
  related_record_id: string | null;
  source_event_id: string | null;
  channel: string;
}

describe('FIX-VS-010 part 1: transactional notifications end to end (server side)', () => {
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  let world: SupplyWorld;
  let staff: Person;
  let diagnosis: DiagnosisActors;
  let owner: Actor & { userId: string };
  let other: Actor & { userId: string };
  let technician: Actor & { userId: string };
  let technicianId = '';
  let opsAgent: Actor & { userId: string };
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const evidence: Evidence[] = [];
  let scenario = 'setup';

  const root = findRepositoryRoot(process.cwd()) ?? '';
  const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
  const iso = (offsetMs: number, base = Date.now()): string =>
    new Date(base + offsetMs).toISOString();
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const until = async (
    description: string,
    check: () => Promise<boolean>,
    ms = 30_000,
  ): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  // ---- evidence ------------------------------------------------------------------------------
  function note(
    stepName: string,
    actor: string,
    operation: string,
    outcome: string,
    status: number | null = null,
    correlationId: string | null = null,
  ): void {
    evidence.push({
      n: evidence.length + 1,
      scenario,
      step: stepName,
      actor,
      operation,
      status,
      outcome,
      at: new Date().toISOString(),
      correlation_id: correlationId,
    });
  }

  /** A call by a named actor through its own session, recorded as one step of the proof. */
  async function step(
    stepName: string,
    who: Actor,
    operationId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<CallResult> {
    const result = await a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who.principal === undefined ? {} : { principal: who.principal }),
      ...(method === 'GET' ? {} : { body: body ?? {} }),
    });
    note(
      stepName,
      who.name,
      operationId,
      result.code ?? 'ok',
      result.status,
      result.headers.get('x-correlation-id'),
    );
    return result;
  }
  const ok = (r: CallResult, status = 200): void => {
    expect(r.status, JSON.stringify(r.body)).toBe(status);
  };
  /** Status and the error block without the request ids of `meta`: what a caller can compare. */
  const answer = (r: CallResult) => ({
    status: r.status,
    error: (r.body as { error?: unknown }).error,
  });

  // ---- fixtures ------------------------------------------------------------------------------
  async function activatePolicy(
    policyName: string,
    values: Record<string, unknown>,
  ): Promise<void> {
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName,
        scope: {},
        values,
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'fixture version for the FIX-VS-010 proof',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: 'fixture version for the FIX-VS-010 proof',
        actor: approver,
      }),
    );
  }

  async function setCoverage(zips: readonly string[]): Promise<void> {
    const before = await world.get(
      companyA.admin,
      'getContractorServiceZones',
      `/contractors/${companyA.id}/service-zones`,
    );
    const region = randomUUID();
    a().supply.control.regions.add(region);
    const set = await world.post(
      companyA.admin,
      'setContractorServiceZones',
      `/contractors/${companyA.id}/service-zones`,
      {
        expected_version: before.data.version,
        zones: zips.map((postal_code) => ({ service_region_id: region, postal_code })),
      },
    );
    if (set.status !== 200)
      throw new Error(`setContractorServiceZones answered ${String(set.status)}`);
  }

  /** The technician's plumbing skill (fixture): without it no technician fits a request. */
  const skill = (id: string, has: boolean) =>
    sql(
      has
        ? 'INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)'
        : 'DELETE FROM supply.technician_skills WHERE technician_id = $1 AND skill_id = $2',
      [id, skillId],
    );

  /** The technician through the real onboarding path to ACTIVE, with the skill and their availability. */
  async function onboardTechnician(): Promise<{ id: string; person: Person }> {
    const control = a().supply.control;
    control.requirements = { codes: [FIXTURE_CODE] };
    const ref = await world.technicianAt(companyA, 'ACTIVE');
    control.requirements = 'real';
    if (ref.person === undefined) throw new Error('no technician person');
    await skill(ref.id, true);
    const slot = await world.get(companyA.admin, 'getTechnician', `/technicians/${ref.id}`);
    const set = await world.post(
      ref.person,
      'setMyAvailability',
      `/technicians/${ref.id}/my-availability`,
      {
        expected_version: slot.data.version,
        windows: [{ starts_at: iso(-DAY), ends_at: iso(30 * DAY) }],
      },
    );
    if (set.status !== 200) throw new Error(`setMyAvailability answered ${String(set.status)}`);
    return { id: ref.id, person: ref.person };
  }

  /** FIX-FUL-006: the fixture ZIP in the seeded home region, through the geography staff routes. */
  async function coverHomeRegion(zips: readonly string[]): Promise<void> {
    const listed = await a().call({
      operationId: 'listMarkets',
      method: 'GET',
      path: '/api/v1/manage/markets',
      principal: staff.principal,
    });
    const region = (
      listed.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions[0];
    if (region === undefined) throw new Error('no seeded home region');
    const covered = await a().call({
      operationId: 'updateServiceRegionCoverage',
      method: 'POST',
      path: `/api/v1/manage/service-regions/${region.service_region_id}/coverage`,
      principal: staff.principal,
      body: {
        expected_version: region.version,
        postal_codes: [...new Set([...region.postal_codes, ...zips])],
      },
    });
    if (covered.status !== 200) throw new Error(`coverage answered ${String(covered.status)}`);
  }

  /** The person switches one in-app topic on or off through Customer & Identity's own route. */
  async function preference(who: Actor, topic: string, enabled: boolean): Promise<void> {
    ok(
      await step(
        `${who.name} switches in-app ${topic} ${enabled ? 'on' : 'off'}`,
        who,
        'updateCommunicationPreference',
        'PUT',
        `/me/communication-preferences/in_app/${topic}`,
        { enabled },
      ),
    );
  }

  /** The catalogue wording, written by a platform administrator through the real route. */
  async function template(key: NoticeType): Promise<void> {
    ok(
      await step(
        `template ${key}`,
        { name: 'platform admin', principal: staff.principal },
        'createMessageTemplateVersion',
        'POST',
        '/manage/message-template-versions',
        { template_key: key, channel: 'IN_APP', subject: 'An update from Fixora', body: WORDING },
      ),
      201,
    );
  }

  /** Every notice of a person, oldest first. */
  const noticesOf = (userId: string) =>
    sql<NoticeRow>(
      `SELECT id, notification_type, state, related_record_type, related_record_id::text,
              source_event_id::text, channel
         FROM engagement.notifications WHERE recipient_user_id = $1 ORDER BY created_at, id`,
      [userId],
    );
  const noticeFor = async (sourceEventId: string): Promise<NoticeRow | undefined> =>
    (
      await sql<NoticeRow>(
        `SELECT id, notification_type, state, related_record_type, related_record_id::text,
                source_event_id::text, channel
           FROM engagement.notifications WHERE source_event_id = $1`,
        [sourceEventId],
      )
    )[0];
  const stateOf = async (id: string): Promise<string | undefined> =>
    (
      await sql<{ state: string }>('SELECT state FROM engagement.notifications WHERE id = $1', [id])
    )[0]?.state;
  /** The events of a type about one aggregate, oldest first. */
  const eventsAbout = (type: string, aggregateId: string) =>
    sql<{
      id: string;
      actor_type: string;
      actor_id: string;
      causation_id: string | null;
      payload_json: Record<string, unknown>;
    }>(
      `SELECT id, actor_type, actor_id, causation_id::text, payload_json FROM platform.outbox_events
        WHERE event_type = $1 AND aggregate_id = $2 ORDER BY recorded_at, id`,
      [type, aggregateId],
    );
  /** The one source event of a type whose payload names `field` = `id`. */
  async function sourceEvent(type: NoticeType, field: string, id: string) {
    const rows = await sql<{ id: string; actor_type: string; actor_id: string }>(
      `SELECT id, actor_type, actor_id FROM platform.outbox_events
        WHERE event_type = $1 AND payload_json->>$2 = $3 ORDER BY recorded_at, id`,
      [PROOFS[type].event, field, id],
    );
    expect(rows, `${type} events naming ${field}`).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error('no source event');
    return row;
  }
  const auditOf = (action: string, resourceId: string) =>
    sql<{ actor_id: string; reason: string | null; after_summary: unknown }>(
      `SELECT actor_id::text, reason, after_summary FROM platform.audit_events
        WHERE action = $1 AND resource_id = $2 ORDER BY occurred_at, audit_id`,
      [action, resourceId],
    );
  const inbox = async (who: Actor) => {
    const r = await step(
      `${who.name} reads the inbox`,
      who,
      'listNotifications',
      'GET',
      '/notifications',
    );
    ok(r);
    return r.data.notifications as {
      id: string;
      body: string;
      read_at: string | null;
      version: number;
    }[];
  };

  // ---- the worker ------------------------------------------------------------------------------
  /**
   * The real worker runs every scheduled job once at start, then every minute (FIX-FUL-004 H-11), so
   * a restart is how the suite asks for a run now; after it, no send runs for about a minute, which
   * is the window the refusal and failure tests act in. Resolves once each named job finished a run
   * that began after this restart.
   */
  /** When the last send run a restart asked for finished (review minor 1). */
  let lastSendRunAt = 0;
  async function kick(jobs: readonly string[] = [SEND_JOB, RETRY_JOB]): Promise<void> {
    if (w().running) await w().stop();
    const before = w().lines.length;
    await w().start();
    for (const job of jobs) {
      await w().waitFor(
        (line) =>
          w().lines.indexOf(line) >= before &&
          line.message === 'scheduled job finished' &&
          line.job === job,
        `a run of ${job}`,
        30_000,
      );
    }
    lastSendRunAt = Date.now();
    note(`worker restarted; ${jobs.join(', ')} ran`, 'fixora-worker', 'scheduler', 'ran');
  }

  /**
   * Review minor 1: the refusal and failure tests act between two send runs. The worker's interval
   * is an engineering constant of its composition (`ENGAGEMENT_DELIVERY_SETTINGS`, one minute; no
   * variable lengthens it), so a slow runner must fail clearly here rather than race the next run.
   */
  function stillInWindow(what: string): void {
    const elapsed = Date.now() - lastSendRunAt;
    expect(elapsed, `${what}: ${String(elapsed)} ms since the last send run`).toBeLessThan(45_000);
  }

  /** Removes the run's BullMQ keys so a republished event is a NEW job (the queue forgot it). */
  const queueKeys = async (): Promise<void> => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({
        identity: { ...WORKER_IDENTITY, service_name: 'fixora-api' },
        sink: createMemorySink(),
      }),
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };

  // ---- G-ENG-005-3: the worker's own sampler over the same tables --------------------------------
  const metrics = createMemoryExporter();
  const sampleHealth = createEngagementWorkflowHealthSampler({
    logger: createLogger({ identity: WORKER_IDENTITY, sink: createMemorySink() }),
    telemetry: createTelemetry({ identity: WORKER_IDENTITY, exporter: metrics }),
  });
  /** One sample: each count gauge by channel (the `.oldest_age` gauges are not read: cumulative). */
  async function gauges(): Promise<Record<string, number>> {
    metrics.clear();
    await sampleHealth(a().database);
    return Object.fromEntries(
      metrics.records.flatMap((r) =>
        r.kind === 'metric' && r.instrument === 'gauge' && !r.name.endsWith('.oldest_age')
          ? [[`${r.name}{${String(r.labels.channel)}}`, r.value]]
          : [],
      ),
    );
  }

  // ---- the journey's records ------------------------------------------------------------------
  /** What test 1's journey produced: test 2 delivers the same events again. */
  let first: Journey = new Map();
  let journeys = 0;
  const produced = (journey: Journey, type: NoticeType): Produced => {
    const found = journey.get(type);
    if (found === undefined) throw new Error(`the journey produces no ${type}: prove it here`);
    return found;
  };

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2",
      [userId, roleKey],
    );
  }

  /** Customer & Identity's own export assembly, over the suite's memory store (plan section 11). */
  const exportStorage = createPrivacyExportStorage(createMemoryObjectBytesStore());
  const privacyExport = {
    storage: exportStorage,
    storageTimeoutMs: 5_000,
    downloadLinkSeconds: 300,
    failAfterMs: DAY,
    readyWindowMs: 7 * DAY,
  };
  /** The person asks for their data copy on the real route. */
  async function askForCopy(who: Actor): Promise<string> {
    const asked = await step(
      `${who.name} asks for their data copy`,
      who,
      'requestDataExport',
      'POST',
      '/me/data-export',
    );
    ok(asked, 201);
    return String(asked.data.export_id);
  }
  /**
   * The other domains' section files are fixtures (their writers are FIX-ID-006 Part C's proof); the
   * real assembly job builds the bundle, marks the request READY and publishes
   * `PRIVACY_EXPORT_READY` as its own registered actor. Answers the event.
   */
  async function assembleCopy(id: string): Promise<string> {
    const context = { correlationId: randomUUID(), cancellation: AbortSignal.timeout(5_000) };
    for (const domain of EXPORT_SECTION_DOMAINS) {
      await exportStorage.write(
        id,
        `${domain}.json`,
        { bytes: new TextEncoder().encode('{}'), contentType: 'application/json' },
        context,
      );
    }
    const job = createCustomerIdentityWorker({
      database: a().database,
      logger: createLogger({ identity: WORKER_IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox,
      accountDeletion: { intervalMs: HOUR, runBoundMs: 60_000 },
      privacyExport,
      privacyExportJob: { intervalMs: HOUR, runBoundMs: 60_000 },
    }).privacyExportPreparationJob;
    if (job === undefined) throw new Error('no export assembly job');
    const correlationId = randomUUID();
    await runWithContext({ correlation_id: correlationId }, () =>
      job.run({
        signal: new AbortController().signal,
        correlationId,
        runBoundMs: 60_000,
        boundReached: () => false,
      }),
    );
    note(
      'the export assembly builds the copy and announces it',
      'customer-identity.privacy-export-assembly',
      'PrivacyExportPreparation',
      'READY',
      null,
      correlationId,
    );
    const event = await sourceEvent('PRIVACY_EXPORT_READY', 'export_id', id);
    expect([event.actor_type, event.actor_id]).toEqual([
      'system',
      systemActorId('customer-identity.privacy-export-assembly'),
    ]);
    return event.id;
  }
  async function exportReady(who: Actor): Promise<{ exportId: string; eventId: string }> {
    const exportId = await askForCopy(who);
    return { exportId, eventId: await assembleCopy(exportId) };
  }

  /** A further result the reviewer concludes on the homeowner's property: a new DIAGNOSTIC_RESULT_READY. */
  async function anotherResult(stepName: string): Promise<{ caseId: string; eventId: string }> {
    const published = await publishedCase(a(), diagnosis, undefined, 'PLUMBING');
    // the helper's routes answer inside it (it throws unless the conclusion is 200): no status kept
    note(stepName, 'diagnostic reviewer', 'concludeHeldCaseWithResult', 'published');
    const event = await sourceEvent(
      'DIAGNOSTIC_RESULT_READY',
      'diagnostic_case_id',
      published.caseId,
    );
    return { caseId: published.caseId, eventId: event.id };
  }

  beforeAll(async () => {
    await queueKeys();
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: 3_600_000,
      fulfillmentReal: {},
      privacyExport,
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
        ...SERVICE_POLICY_DEFINITIONS,
      ]),
      serviceExecution: {
        policy: 'real',
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
        signoffStatementVersion: 'INTERIM_TEST',
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    const control = a().supply.control;
    control.requirements = 'real';
    control.block = 'real';
    control.gate = 'allow';
    await coverHomeRegion([ZIP_COVERED]);
    diagnosis = await setUpDiagnosisActors(a());
    const actor = diagnosis.actors.owner;
    if (actor.principal === undefined || actor.userId === undefined) throw new Error('no owner');
    owner = { name: 'homeowner', principal: actor.principal, userId: actor.userId };
    const second = await activeUser(a());
    other = { name: 'other homeowner', principal: second.principal, userId: second.userId };
    const agent = await activeUser(a());
    await assignRole(agent.userId, 'ops_agent');
    opsAgent = { name: 'ops agent', principal: agent.principal, userId: agent.userId };

    // policy fixtures (plan D-4)
    await activatePolicy(technicianCompliancePolicy.name, {
      requiredCredentialCodes: [FIXTURE_CODE],
      requiredSkillIds: [],
    });
    await activatePolicy('fulfillment.scheduling', {
      bookableTradeCodes: ['PLUMBING'],
      arrivalWindowMinutes: 120,
      leadDays: 1,
      horizonDays: 14,
      maxReschedulesPerSide: 2,
    });
    await activatePolicy('fulfillment.booking-blocks', {
      morningStartMinute: 480,
      morningEndMinute: 720,
      afternoonStartMinute: 720,
      afternoonEndMinute: 1020,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    });
    await activatePolicy('fulfillment.matching', {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 1,
      maxCandidatesTried: 3,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    });
    await activatePolicy('fulfillment.eligibility-freshness', {
      eligibilityFindingMaxAgeSeconds: 300,
    });
    // G-SVC-006-1: a SAMPLE minimum job price, marked as a placeholder (OD-W6-05), so the journey meets the rule
    await activatePolicy('service.minimum-job-price', { ...SAMPLE_MINIMUM_PRICE });
    await activatePolicy('service.completion-evidence', {
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
    const trade = await sql<{ id: string }>(
      `INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING')
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
    );
    const added = await sql<{ id: string }>(
      `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL') RETURNING id`,
      [trade[0]?.id ?? ''],
    );
    skillId = added[0]?.id ?? '';
    companyA = await world.company();
    const tech = await onboardTechnician();
    technicianId = tech.id;
    technician = {
      name: 'technician',
      principal: tech.person.principal,
      userId: tech.person.userId,
    };
    await setCoverage([ZIP_COVERED]);

    // the catalogue wording and the people's own choices, before anything happens
    for (const key of CATALOGUE) await template(key);
    await preference(owner, 'service_updates', true);
    await preference(owner, 'account_notices', true);
    await preference(other, 'service_updates', true);
    await preference(other, 'account_notices', true);

    worker = createWorkerProcess({
      databaseUrl: testDatabaseUrl(),
      redisUrl: redisUrl(),
      env: { FULFILLMENT_MATCHING_ENABLED: 'true' },
    });
  }, 240_000);

  afterAll(async () => {
    try {
      await worker?.stop();
    } finally {
      await api?.close();
      await queueKeys();
    }
  });

  // =================================================================================================
  /**
   * One whole job of the homeowner, from the result to the completed work and the data copy: every
   * catalogue notice's event, from its producer's own command. With `unsent`, every notice it returns
   * is still unsent (a further result stands for the first), so a test can act before the next send.
   */
  async function journey({ unsent }: { readonly unsent: boolean }): Promise<Journey> {
    const made = new Map<NoticeType, Produced>();
    const record = async (type: NoticeType, field: string, recordId: string): Promise<void> => {
      made.set(type, { eventId: (await sourceEvent(type, field, recordId)).id, recordId });
    };
    // --- Diagnosis: the reviewer concludes the held case with a result
    const published = await publishedCase(a(), diagnosis, undefined, 'PLUMBING');
    const caseId = published.caseId;
    note(
      'reviewer concludes the case with a result',
      'diagnostic reviewer',
      'concludeHeldCaseWithResult',
      'published',
    );
    await record('DIAGNOSTIC_RESULT_READY', 'diagnostic_case_id', caseId);

    // --- Fulfillment: the homeowner books, the worker matches and offers, the technician accepts
    const offer = await step(
      'homeowner reads the booking offer',
      owner,
      'getBookingOffer',
      'GET',
      `/booking/offer?property_id=${diagnosis.propertyId}&diagnostic_case_id=${caseId}`,
    );
    ok(offer);
    const blocks =
      (
        offer.data.booking_offer as {
          allowed_windows: { starts_at: string; ends_at: string }[];
        } | null
      )?.allowed_windows ?? [];
    const window = blocks.filter((b) => Date.parse(b.starts_at) >= Date.now() + 2 * DAY)[
      journeys++
    ];
    if (window === undefined) throw new Error('no offered block');
    // the case is booked again while an earlier request is open: each booking names the earlier ones
    const bookedRequests: string[] = [];
    const book = async (stepName: string): Promise<string> => {
      const booked = await step(
        stepName,
        owner,
        'createServiceRequest',
        'POST',
        '/service-requests',
        {
          property_id: diagnosis.propertyId,
          diagnostic_case_id: caseId,
          trade_code: 'PLUMBING',
          urgency: 'STANDARD',
          availability_windows: [{ starts_at: window.starts_at, ends_at: window.ends_at }],
          known_request_ids: bookedRequests,
        },
      );
      ok(booked, 201);
      const { id } = booked.data.request as { id: string };
      bookedRequests.push(id);
      return id;
    };
    // G-FUL-002-1 (Q7a): a first request that finds nobody, so it waits for a person
    await skill(technicianId, false);
    const waitingId = await book('homeowner books while no technician has the skill');
    await kick([SEND_JOB, RETRY_JOB, 'fulfillment-match-service-request']);
    const waiting = async () =>
      (
        await sql<{ state: string; version: number }>(
          'SELECT state, version::int AS version FROM fulfillment.service_requests WHERE id = $1',
          [waitingId],
        )
      )[0];
    await until(
      'the request to wait for a person',
      async () => (await waiting())?.state === 'MANUAL_DISPATCH',
    );
    await skill(technicianId, true);
    const requestId = await book('homeowner books from the result');
    await kick([SEND_JOB, RETRY_JOB, 'fulfillment-match-service-request']);
    // that run may have sent the first result's notice: a further result stands for its type
    if (unsent) {
      const later = await anotherResult('reviewer concludes a further case');
      made.set('DIAGNOSTIC_RESULT_READY', { eventId: later.eventId, recordId: later.caseId });
    }
    // after that run: the homeowner asks staff to close the first request, and its notice is unsent
    const closer: Actor = { name: 'staff', principal: staff.principal };
    // G-ID-009-4: first they ask in the app; the talk below ends that question
    ok(
      await step(
        'staff ask the homeowner in the app',
        closer,
        'askHomeowner',
        'POST',
        `/manage/service-requests/${waitingId}/homeowner-question`,
        {},
      ),
    );
    await record('HOMEOWNER_QUESTION_ASKED', 'service_request_id', waitingId);
    // its notice is made only while the question is open
    await until(
      'the notice of the question',
      async () =>
        (await noticeFor(produced(made, 'HOMEOWNER_QUESTION_ASKED').eventId)) !== undefined,
    );
    ok(
      await step(
        'staff record that the homeowner asked to close',
        closer,
        'recordHomeownerContact',
        'POST',
        `/manage/service-requests/${waitingId}/homeowner-contacts`,
        { channel: 'PHONE', outcome: 'ASKED_TO_CLOSE' },
      ),
    );
    ok(
      await step(
        'staff close the request before any work',
        closer,
        'closeServiceRequestBeforeWork',
        'POST',
        `/manage/service-requests/${waitingId}/close-before-work`,
        { expected_version: (await waiting())?.version, reason_code: 'HOMEOWNER_ASKED' },
      ),
    );
    await record('REQUEST_CLOSED_BEFORE_WORK', 'service_request_id', waitingId);
    await until(
      'the worker to offer the job',
      async () =>
        (
          await sql('SELECT 1 FROM fulfillment.job_offers WHERE service_request_id = $1', [
            requestId,
          ])
        ).length > 0,
    );
    const [jobOffer] = await sql<{ id: string }>(
      'SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1',
      [requestId],
    );
    ok(
      await step(
        'technician accepts the offer',
        technician,
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${jobOffer?.id ?? ''}/accept`,
      ),
    );
    await record('TECHNICIAN_ASSIGNED', 'service_request_id', requestId);
    const scheduled = await step(
      'technician schedules the visit',
      technician,
      'scheduleAppointment',
      'POST',
      `/technician/service-requests/${requestId}/appointment`,
      {
        starts_at: window.starts_at,
        ends_at: iso(2 * HOUR, Date.parse(window.starts_at)),
      },
    );
    ok(scheduled, 201);
    const appointmentId = (scheduled.data.appointment as { id: string }).id;
    await record('APPOINTMENT_SCHEDULED', 'appointment_id', appointmentId);
    await visitDayHasCome(sql, appointmentId);
    ok(
      await step(
        'technician marks en route',
        technician,
        'markTechnicianEnRoute',
        'POST',
        `/technician/appointments/${appointmentId}/en-route`,
      ),
    );
    ok(
      await step(
        'technician marks arrived',
        technician,
        'markTechnicianArrived',
        'POST',
        `/technician/appointments/${appointmentId}/arrived`,
      ),
    );

    // --- Service Execution: the worker's consumer made the work order; the technician works it
    await until(
      'the worker to create the work order',
      async () =>
        (await sql('SELECT 1 FROM service.work_orders WHERE service_request_id = $1', [requestId]))
          .length > 0,
    );
    const [order] = await sql<{ id: string; version: number }>(
      'SELECT id, version FROM service.work_orders WHERE service_request_id = $1',
      [requestId],
    );
    const workOrderId = order?.id ?? '';
    let version = order?.version ?? 0;
    const base = `/technician/work-orders/${workOrderId}`;
    const work = async (
      stepName: string,
      operationId: string,
      suffix: string,
      body: Record<string, unknown> = {},
      status = 200,
    ) => {
      const r = await step(stepName, technician, operationId, 'POST', `${base}${suffix}`, {
        expected_version: version,
        ...body,
      });
      ok(r, status);
      version = (r.data.work_order as { version: number } | undefined)?.version ?? version;
      return r;
    };
    await work('technician accepts the work order', 'acceptWorkOrder', '/accept');
    await work('technician confirms the scope', 'confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Clear the line.',
      price: FIRST_PRICE,
    });
    await work('technician starts the work', 'startWork', '/start');
    await work(
      'technician requests a scope change',
      'requestScopeChangeV2',
      '/scope-changes/v2',
      {
        work_description: 'Clear the line and replace the trap.',
        price: CHANGED_PRICE,
      },
      201,
    );
    await record('SCOPE_CHANGE_REQUESTED', 'work_order_id', workOrderId);
    const status = await step(
      'homeowner reads the change awaiting them',
      owner,
      'getCustomerApprovalStatus',
      'GET',
      `/work-orders/${workOrderId}/approval-status`,
    );
    ok(status);
    const pending = status.data.pending as {
      scope_change_id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    const approved = await step(
      'homeowner approves the change',
      owner,
      'approveScopeChange',
      'POST',
      `/work-orders/${workOrderId}/scope-changes/${pending.scope_change_id}/approve`,
      {
        expected_version: pending.version,
        proposed_scope_version_id: pending.proposed_scope_version_id,
      },
    );
    ok(approved);
    version = (approved.data.work_order as { version: number }).version;
    const asked = await step(
      'technician asks to upload an after photo',
      technician,
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      {
        evidence_kind: 'AFTER',
        content_type: 'image/jpeg',
        size_bytes: 10,
      },
    );
    ok(asked, 201);
    const evidenceId = (asked.data.evidence as { id: string }).id;
    store.put(`work-orders/${workOrderId}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    ok(
      await step(
        'technician attaches the after photo',
        technician,
        'attachCompletionEvidence',
        'POST',
        `${base}/evidence/${evidenceId}/attach`,
      ),
    );
    const completed = await work('technician completes the work', 'completeWork', '/complete');
    expect((completed.data.work_order as { state: string }).state).toBe('COMPLETED');
    await record('WORK_COMPLETED', 'work_order_id', workOrderId);

    // --- Customer & Identity: the homeowner's data copy, by the real assembly
    const ready = await exportReady(owner);
    made.set('PRIVACY_EXPORT_READY', { eventId: ready.eventId, recordId: ready.exportId });

    // --- the worker's consumers make one notice per event
    await until('a notice for every catalogue event', async () => {
      for (const type of CATALOGUE) {
        if ((await noticeFor(produced(made, type).eventId)) === undefined) return false;
      }
      return true;
    });
    return made;
  }
  /** The notice each catalogue event of a journey made. */
  async function noticesFrom(made: Journey): Promise<Map<NoticeType, string>> {
    const ids = new Map<NoticeType, string>();
    for (const type of CATALOGUE) {
      const notice = await noticeFor(produced(made, type).eventId);
      if (notice === undefined) throw new Error(`no ${type} notice`);
      ids.set(type, notice.id);
    }
    return ids;
  }
  /** Each notice was refused at the send: still queued, one mark with the reason, nothing handed on. */
  async function expectWithheld(ids: ReadonlyMap<NoticeType, string>, reason: string) {
    const listed = (await inbox(owner)).map((n) => n.id);
    for (const [type, id] of ids) {
      expect(await stateOf(id), type).toBe('QUEUED');
      const marks = await auditOf('engagement.notification.withheld', id);
      expect(marks, type).toHaveLength(1);
      expect(JSON.stringify(marks), type).toContain(reason);
      expect(await eventsAbout('fixora.engagement.notification_sent', id), type).toEqual([]);
      expect(
        await sql('SELECT 1 FROM engagement.delivery_attempts WHERE notification_id = $1', [id]),
        type,
      ).toEqual([]);
      expect(listed, type).not.toContain(id);
    }
  }

  // =================================================================================================
  test('0. the proof covers the notice catalogue itself: every entry, its event, record, topic and channels, and nothing else', () => {
    expect(
      Object.fromEntries(
        TO_A_HOMEOWNER.map((e) => [
          e.notificationType,
          {
            class: e.messageClass,
            related: e.relatedRecordType,
            topic: e.topic,
            channels: e.channels,
          },
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(PROOFS).map(([type, { related, topic, channels }]) => [
          type,
          { class: 'TRANSACTIONAL', related, topic, channels },
        ]),
      ),
    );
    // every entry has its consumer in the worker, and no consumer makes a notice outside the catalogue
    expect(Object.keys(NOTICE_CONSUMERS).sort()).toEqual([...CATALOGUE, ...TO_A_COMPANY].sort());
  });

  test('1. every catalogue notice: from its producer command to the right homeowner, once, consent-checked, delivered in-app', async () => {
    scenario = '1 journey';
    const made = await journey({ unsent: false });
    first = made;
    // the next send run delivers them
    await kick();
    await until('every notice delivered', async () =>
      (await noticesOf(owner.userId)).every((n) => n.state === 'DELIVERED'),
    );
    note('every catalogue notice delivered', 'fixora-worker', 'SendNotification', 'DELIVERED');

    // exactly one notice per catalogue event, about the producer's record, to the homeowner, in-app
    const mine = await noticesOf(owner.userId);
    expect(mine.map((n) => n.notification_type).sort()).toEqual([...CATALOGUE].sort());
    for (const type of CATALOGUE) {
      const notice = mine.find((n) => n.notification_type === type);
      expect(notice, type).toMatchObject({
        channel: 'IN_APP',
        state: 'DELIVERED',
        source_event_id: produced(made, type).eventId,
        related_record_type: PROOFS[type].related,
        related_record_id: produced(made, type).recordId,
      });
      const id = notice?.id ?? '';
      // the notice was made in the consumer's own transaction, caused by the producer's event
      const created = await eventsAbout('fixora.engagement.notification_created', id);
      expect(
        created.map((e) => e.causation_id),
        type,
      ).toEqual([produced(made, type).eventId]);
      // consent-checked at delivery: in-app, basis NOT_REQUIRED (OD-ENG-002-01), never a claimed consent
      const sent = await eventsAbout('fixora.engagement.notification_sent', id);
      expect(
        sent.map((e) => e.payload_json.consent_basis),
        type,
      ).toEqual(['NOT_REQUIRED']);
      expect((await auditOf('engagement.notification.withheld', id)).length, type).toBe(0);
    }
    // the producers' actors: each business event was the acting person's own command
    for (const type of [
      'TECHNICIAN_ASSIGNED',
      'APPOINTMENT_SCHEDULED',
      'SCOPE_CHANGE_REQUESTED',
      'WORK_COMPLETED',
    ] as const) {
      const [row] = await sql<{ actor_type: string; actor_id: string }>(
        'SELECT actor_type, actor_id::text FROM platform.outbox_events WHERE id = $1',
        [produced(made, type).eventId],
      );
      expect([type, row?.actor_type, row?.actor_id]).toEqual([type, 'user', technician.userId]);
    }
    for (const type of ['HOMEOWNER_QUESTION_ASKED', 'REQUEST_CLOSED_BEFORE_WORK'] as const) {
      const [row] = await sql<{ actor_type: string; actor_id: string }>(
        'SELECT actor_type, actor_id::text FROM platform.outbox_events WHERE id = $1',
        [produced(made, type).eventId],
      );
      expect([type, row?.actor_type, row?.actor_id]).toEqual([type, 'user', staff.userId]);
    }
    // nobody else was told: not the other homeowner, not the technician, nothing on EMAIL
    expect(await noticesOf(other.userId)).toEqual([]);
    expect(await noticesOf(technician.userId)).toEqual([]);
    expect(await sql("SELECT 1 FROM engagement.notifications WHERE channel = 'EMAIL'")).toEqual([]);

    // the homeowner reads them through the real inbox, the words the server's
    const listed = await inbox(owner);
    expect(new Set(listed.map((n) => n.id))).toEqual(new Set(mine.map((n) => n.id)));
    expect(new Set(listed.map((n) => n.body))).toEqual(new Set([WORDING]));
    const count = await step(
      'homeowner reads the unread count',
      owner,
      'getUnreadNotificationCount',
      'GET',
      '/notifications/unread-count',
    );
    expect(count.data.unread_count).toBe(CATALOGUE.length);

    // cross-actor reads (plan D-9): the other homeowner and the technician see none; a mark-read of
    // the homeowner's notice is refused exactly like an unknown id; anonymous is 401
    expect(await inbox(other)).toEqual([]);
    expect(await inbox(technician)).toEqual([]);
    const target = listed[0];
    if (target === undefined) throw new Error('no notice listed');
    const foreign = await step(
      "other homeowner marks the homeowner's notice read",
      other,
      'markNotificationRead',
      'POST',
      `/notifications/${target.id}/read`,
      { expected_version: target.version },
    );
    const unknown = await step(
      'other homeowner marks an unknown notice read',
      other,
      'markNotificationRead',
      'POST',
      `/notifications/${randomUUID()}/read`,
      { expected_version: target.version },
    );
    const byTechnician = await step(
      "technician marks the homeowner's notice read",
      technician,
      'markNotificationRead',
      'POST',
      `/notifications/${target.id}/read`,
      { expected_version: target.version },
    );
    expect(answer(foreign)).toMatchObject({ status: 403, error: { code: 'AUTH_FORBIDDEN' } });
    expect(answer(unknown)).toEqual(answer(foreign));
    expect(answer(byTechnician)).toEqual(answer(foreign));
    const anonymous = await step(
      'anonymous reads the inbox',
      { name: 'anonymous', principal: undefined },
      'listNotifications',
      'GET',
      '/notifications',
    );
    expect(anonymous.status).toBe(401);
    expect(await stateOf(target.id)).toBe('DELIVERED');
    const read = await step(
      'homeowner marks one notice read',
      owner,
      'markNotificationRead',
      'POST',
      `/notifications/${target.id}/read`,
      { expected_version: target.version },
    );
    ok(read);
    const after = await step(
      'homeowner reads the unread count',
      owner,
      'getUnreadNotificationCount',
      'GET',
      '/notifications/unread-count',
    );
    expect(after.data.unread_count).toBe(CATALOGUE.length - 1);
  }, 300_000);

  // =================================================================================================
  test('2. duplicate delivery of every catalogue notice: a redelivery through the real dispatcher and BullMQ, and one with the processed marker lost, tell the homeowner once', async () => {
    scenario = '2 duplicate delivery';
    const events = CATALOGUE.map((type) => ({
      type,
      consumer: NOTICE_CONSUMERS[type],
      eventId: produced(first, type).eventId,
    }));
    /** Per notice: its row, its events and its attempts. */
    const engagementOf = async () => {
      const state: Record<string, unknown> = {};
      for (const { type, eventId } of events) {
        const notices = await sql<{ id: string }>(
          'SELECT id, state, version FROM engagement.notifications WHERE source_event_id = $1',
          [eventId],
        );
        expect(notices, type).toHaveLength(1);
        const id = notices[0]?.id ?? '';
        state[type] = {
          notices,
          created: (await eventsAbout('fixora.engagement.notification_created', id)).length,
          sent: (await eventsAbout('fixora.engagement.notification_sent', id)).length,
          attempts: await sql(
            'SELECT count(*)::int AS n FROM engagement.delivery_attempts WHERE notification_id = $1',
            [id],
          ),
        };
      }
      return state;
    };
    const before = await engagementOf();
    const all = async () => (await noticesOf(owner.userId)).length;
    const total = await all();
    /** The worker down, the queue forgotten, every outbox row due again; then the worker up. */
    async function redeliver(markerLost: boolean): Promise<void> {
      await w().stop();
      await queueKeys();
      for (const { type, consumer, eventId } of events) {
        if (markerLost) {
          const removed = await sql(
            'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
            [`event-consumer:${consumer}`, eventId],
          );
          expect(removed, type).toHaveLength(1);
        }
        await sql(
          'UPDATE platform.outbox_events SET published_at = NULL, next_attempt_at = NULL WHERE id = $1',
          [eventId],
        );
      }
      const from = w().lines.length;
      await w().start();
      for (const { type, consumer, eventId } of events) {
        const line = await w().waitFor(
          (l) =>
            w().lines.indexOf(l) >= from &&
            l.message === 'event consumer' &&
            l.consumer === consumer &&
            l.event_id === eventId,
          `the ${consumer} consumer to see the redelivery`,
          30_000,
        );
        note(
          `${type}: ${markerLost ? 'redelivery with the processed marker lost' : 'redelivery as a new job'}`,
          'fixora-worker',
          consumer,
          String(line.outcome),
        );
        // marker lost: the handler ran again and found the notice the event already made
        expect([type, line.outcome]).toEqual([type, markerLost ? 'skipped' : 'duplicate']);
      }
      // a send run after the last redelivery would hand on anything it had queued
      await kick();
    }
    await redeliver(false);
    expect(await engagementOf()).toEqual(before);
    await redeliver(true);
    // every consumer ran again and the source-event key held: one notice, one creation, one send
    expect(await engagementOf()).toEqual(before);
    expect(await all()).toBe(total);
    expect(await inbox(owner)).toHaveLength(CATALOGUE.length);
  }, 180_000);

  // =================================================================================================
  test("3a. preference withdrawn, every catalogue notice: switched off after the producers' commits, each is withheld at delivery, never sent, never resent; the next ones arrive", async () => {
    scenario = '3a preference recheck';
    const ids = await noticesFrom(await journey({ unsent: true }));
    for (const [type, id] of ids) expect(await stateOf(id), type).toBe('QUEUED');
    const topics = [...new Set(NOTIFICATION_CATALOGUE.map((e) => e.topic))];
    for (const topic of topics) await preference(owner, topic, false);
    stillInWindow('3a: every notice was created and refused before any send run');
    await kick();
    await expectWithheld(ids, 'PREFERENCE_NOT_ENABLED');
    note(
      'the send withheld every notice (preference off)',
      'fixora-worker',
      'SendNotification',
      'withheld',
    );
    // switched on again: a withheld notice is not resent (OD-ENG-003-01 placeholder C) ...
    for (const topic of topics) await preference(owner, topic, true);
    await kick();
    await expectWithheld(ids, 'PREFERENCE_NOT_ENABLED');
    // ... and the next notice of each topic arrives
    const next = [
      (await anotherResult('reviewer concludes a further case (topics on)')).eventId,
      (await exportReady(owner)).eventId,
    ];
    await until('the next notices to be created', async () => {
      for (const id of next) if ((await noticeFor(id)) === undefined) return false;
      return true;
    });
    await kick();
    const listed = (await inbox(owner)).map((n) => n.id);
    for (const id of next) {
      const delivered = await noticeFor(id);
      expect(delivered?.state).toBe('DELIVERED');
      expect(listed).toContain(delivered?.id);
    }
  }, 240_000);

  test('3b. consent basis lost, every catalogue notice: created before, each is withheld at delivery and never resent; after, none is created', async () => {
    scenario = '3b consent recheck';
    const ids = await noticesFrom(await journey({ unsent: true }));
    for (const [type, id] of ids) expect(await stateOf(id), type).toBe('QUEUED');
    const asked = await askForCopy(owner);
    // the person loses the homeowner role (and with it notification.read): GetContactFacts answers
    // UNDECIDED, never NOT_REQUIRED (OD-ENG-002-01)
    const lost = await sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner') AND revoked_at IS NULL RETURNING 1",
      [owner.userId],
    );
    expect(lost).toHaveLength(1);
    note('the homeowner loses the homeowner role (fixture)', 'test fixture', 'role revoked', 'ok');
    stillInWindow('3b: the role was revoked before any send run');
    await kick();
    // a later event: the consumer creates nothing for a person who cannot read notices
    const from = w().lines.length;
    const later = await assembleCopy(asked);
    await w().waitFor(
      (l) =>
        w().lines.indexOf(l) >= from &&
        l.message === 'event consumer' &&
        l.consumer === NOTICE_CONSUMERS.PRIVACY_EXPORT_READY &&
        l.event_id === later,
      'the consumer to handle the event',
      30_000,
    );
    expect(await noticeFor(later)).toBeUndefined();
    note(
      'no notice created (recipient cannot read)',
      'fixora-worker',
      NOTICE_CONSUMERS.PRIVACY_EXPORT_READY,
      'skipped',
    );
    // the role given back: the inbox can be read again, and nothing withheld is resent
    await assignRole(owner.userId, 'homeowner');
    await expectWithheld(ids, 'CONSENT_NOT_GRANTED');
    await kick();
    await expectWithheld(ids, 'CONSENT_NOT_GRANTED');
    expect(await noticeFor(later)).toBeUndefined();
    note(
      'the send withheld every notice (no consent basis)',
      'fixora-worker',
      'SendNotification',
      'withheld',
    );
  }, 240_000);

  // =================================================================================================
  test('4. forced delivery failure of every catalogue notice: the business record stands, the notice never reaches the inbox, the gauges rise and a person resolves the Operations case', async () => {
    scenario = '4 forced failure';
    const made = await journey({ unsent: true });
    const unsure = await anotherResult(
      'reviewer concludes a further case (its answer will be unknown)',
    );
    await until(
      'the last notice to be created',
      async () => (await noticeFor(unsure.eventId)) !== undefined,
    );
    const failed = await noticesFrom(made);
    const unsureId = (await noticeFor(unsure.eventId))?.id ?? '';
    /** The business record a notice is about, whole, and every event about it. */
    const BUSINESS: Record<NoticeType, readonly string[]> = {
      DIAGNOSTIC_RESULT_READY: [
        'SELECT to_jsonb(t) FROM diagnosis.diagnostic_cases t WHERE id = $1',
      ],
      TECHNICIAN_ASSIGNED: [
        'SELECT to_jsonb(t) FROM fulfillment.service_requests t WHERE id = $1',
        'SELECT to_jsonb(t) FROM fulfillment.assignments t WHERE service_request_id = $1 ORDER BY id',
      ],
      REQUEST_CLOSED_BEFORE_WORK: [
        'SELECT to_jsonb(t) FROM fulfillment.service_requests t WHERE id = $1',
      ],
      HOMEOWNER_QUESTION_ASKED: [
        'SELECT to_jsonb(t) FROM fulfillment.service_requests t WHERE id = $1',
      ],
      APPOINTMENT_SCHEDULED: ['SELECT to_jsonb(t) FROM fulfillment.appointments t WHERE id = $1'],
      SCOPE_CHANGE_REQUESTED: [
        'SELECT to_jsonb(t) FROM service.scope_changes t WHERE work_order_id = $1 ORDER BY id',
        'SELECT to_jsonb(t) FROM service.scope_versions t WHERE work_order_id = $1 ORDER BY id',
      ],
      WORK_COMPLETED: ['SELECT to_jsonb(t) FROM service.work_orders t WHERE id = $1'],
      PRIVACY_EXPORT_READY: ['SELECT to_jsonb(t) FROM identity.export_requests t WHERE id = $1'],
    };
    const business = async (type: NoticeType, id: string): Promise<string> => {
      const records: unknown[] = [];
      for (const query of BUSINESS[type]) {
        const rows = await sql(query, [id]);
        expect(rows.length, `${type}: ${query}`).toBeGreaterThan(0);
        records.push(rows);
      }
      const events = await sql(
        'SELECT id FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY id',
        [id],
      );
      return JSON.stringify({ records, events });
    };
    const businessNow = async (): Promise<Record<string, string>> => {
      const now: Record<string, string> = {
        unsure: await business('DIAGNOSTIC_RESULT_READY', unsure.caseId),
      };
      for (const type of CATALOGUE) now[type] = await business(type, produced(made, type).recordId);
      return now;
    };
    // the other domains' consumers of the same events finish first: the records at rest
    let facts = await businessNow();
    await until('the business records to be at rest', async () => {
      const earlier = JSON.stringify(facts);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      facts = await businessNow();
      return JSON.stringify(facts) === earlier;
    });
    const gaugesBefore = await gauges();

    // the channel stand-in (plan D-7): the send through Engagement's own command, then a failing answer
    const answerWith = async (notificationId: string, outcome: string) => {
      const sent = await inTx((tx) =>
        a().engagement.application.commands.sendMessage(tx, {
          actor: SENDER,
          operationId: randomUUID(),
          notificationId,
        }),
      );
      await inTx((tx) =>
        a().engagement.application.commands.recordDeliveryStatus(tx, {
          actor: SENDER,
          operationId: randomUUID(),
          notificationId,
          deliveryAttemptId: sent.data.delivery_attempt_id,
          outcome,
        }),
      );
      note(
        `channel stand-in answers ${outcome}`,
        'engagement.send-notification',
        'sendMessage + recordDeliveryStatus',
        outcome,
      );
    };
    for (const id of failed.values()) await answerWith(id, 'FAILED_PERMANENT');
    await answerWith(unsureId, 'UNKNOWN');
    stillInWindow('4: the stand-in answered before any send run');
    // the real worker's RetryDelivery decides the failed ones
    await kick();
    await until('every notice to fail finally', async () => {
      for (const id of failed.values()) if ((await stateOf(id)) !== 'FAILED_FINAL') return false;
      return true;
    });
    note(
      'RetryDelivery ends every notice FAILED_FINAL',
      'fixora-worker',
      'RetryDelivery',
      'FAILED_FINAL',
    );
    for (const [type, failedId] of failed) {
      const failedEvents = await eventsAbout('fixora.engagement.notification_failed', failedId);
      expect(
        failedEvents.map((e) => e.payload_json),
        type,
      ).toEqual([
        expect.objectContaining({
          final: false,
          outcome_code: 'FAILED_PERMANENT',
          escalate: false,
        }),
        expect.objectContaining({ final: true, final_reason: 'FAILURE_PERMANENT', escalate: true }),
      ]);
      expect(
        (await auditOf('engagement.notification.failed-final', failedId)).map(
          (r) => r.after_summary,
        ),
        type,
      ).toEqual([
        expect.objectContaining({
          state: 'FAILED_FINAL',
          reason: 'FAILURE_PERMANENT',
          escalate: true,
        }),
      ]);
    }
    // provider ambiguity never becomes success: SENT, flagged once for a person, never delivered
    expect(await stateOf(unsureId)).toBe('SENT');
    expect(await auditOf('engagement.notification.needs-person', unsureId)).toHaveLength(1);
    expect(await eventsAbout('fixora.engagement.notification_delivered', unsureId)).toEqual([]);
    // none reaches the inbox; the business records are exactly as they were (invariant 3)
    const listed = (await inbox(owner)).map((n) => n.id);
    for (const [type, id] of failed) expect(listed, type).not.toContain(id);
    expect(listed).not.toContain(unsureId);
    expect(await businessNow()).toEqual(facts);
    // G-ENG-005-3: the counts rose by one per notice on IN_APP, none on EMAIL (cumulative: the rise, not the level)
    const gaugesAfter = await gauges();
    const rise = (name: string) => (gaugesAfter[name] ?? NaN) - (gaugesBefore[name] ?? NaN);
    expect({
      failedInApp: rise('engagement.notification.failed_final{IN_APP}'),
      failedEmail: rise('engagement.notification.failed_final{EMAIL}'),
      needsPersonInApp: rise('engagement.notification.needs_person{IN_APP}'),
      needsPersonEmail: rise('engagement.notification.needs_person{EMAIL}'),
    }).toEqual({
      failedInApp: CATALOGUE.length,
      failedEmail: 0,
      needsPersonInApp: 1,
      needsPersonEmail: 0,
    });
    note(
      'failed_final and needs_person gauges rose by one per notice (IN_APP)',
      'G-ENG-005-3 sampler',
      'sample',
      'rose',
    );

    // every final failure reached a person: the real worker's Operations intake opened a case
    for (const [type, id] of failed) {
      await until(
        `the Operations case of ${type}`,
        async () =>
          (
            await sql(
              "SELECT 1 FROM operations.ops_cases WHERE subject_type = 'NOTIFICATION' AND subject_id = $1",
              [id],
            )
          ).length === 1,
      );
    }
    expect(
      await sql(
        "SELECT 1 FROM operations.ops_cases WHERE subject_type = 'NOTIFICATION' AND subject_id = $1",
        [unsureId],
      ),
    ).toEqual([]);
    const M = '/manage/ops';
    const queues = await step(
      'ops agent lists the queues',
      opsAgent,
      'listOpsQueues',
      'GET',
      `${M}/queues`,
    );
    ok(queues);
    const queue = (queues.data.queues as { id: string; queue_key: string }[]).find(
      (q) => q.queue_key === 'NOTIFICATION_FAILURE',
    );
    if (queue === undefined) throw new Error('no NOTIFICATION_FAILURE queue');
    const page = await step(
      'ops agent opens the notification failure queue',
      opsAgent,
      'listOpsQueueCases',
      'GET',
      `${M}/queues/${queue.id}/cases?limit=100`,
    );
    ok(page);
    const cases = page.data.cases as {
      id: string;
      case_kind: string;
      subject_type: string;
      subject_id: string;
      state: string;
      version: number;
    }[];
    for (const [type, failedId] of failed) {
      const opsCase = cases.find((c) => c.subject_id === failedId);
      expect(opsCase, type).toMatchObject({
        case_kind: 'NOTIFICATION_FAILURE',
        subject_type: 'NOTIFICATION',
        state: 'OPEN',
      });
      const caseRef = opsCase?.id ?? '';
      // the homeowner and the technician never reach the case
      for (const who of [owner, technician]) {
        const refused = await step(
          `${who.name} reads the case`,
          who,
          'getOpsCase',
          'GET',
          `${M}/cases/${caseRef}`,
        );
        expect(answer(refused)).toMatchObject({ status: 403, error: { code: 'AUTH_FORBIDDEN' } });
      }
      ok(
        await step(
          'ops agent reads the case',
          opsAgent,
          'getOpsCase',
          'GET',
          `${M}/cases/${caseRef}`,
        ),
      );
      let caseVersion = opsCase?.version ?? 0;
      const caseStep = async (
        stepName: string,
        operationId: string,
        suffix: string,
        body: Record<string, unknown> = {},
      ) => {
        const r = await step(
          stepName,
          opsAgent,
          operationId,
          'POST',
          `${M}/cases/${caseRef}${suffix}`,
          { expected_version: caseVersion, ...body },
        );
        ok(r);
        caseVersion = (r.data.case as { version: number }).version;
        return (r.data.case as { state: string }).state;
      };
      expect(
        await caseStep('ops agent takes the case', 'assignOpsCase', '/assignment', {
          assignee_user_id: opsAgent.userId,
        }),
      ).toBe('ASSIGNED');
      await caseStep('ops agent records what was done', 'addOpsCaseNote', '/notes', {
        body_text:
          'Checked: the homeowner reads the record on its own screen; no resend (OD-W7-19).',
      });
      expect(await caseStep('ops agent resolves the case', 'resolveOpsCase', '/resolution')).toBe(
        'RESOLVED',
      );
      expect(await caseStep('ops agent closes the case', 'closeOpsCase', '/closure')).toBe(
        'CLOSED',
      );
      const trail = await sql<{ action: string; actor_id: string }>(
        "SELECT action, actor_id::text FROM platform.audit_events WHERE resource_type = 'ops_case' AND resource_id = $1 ORDER BY occurred_at, audit_id",
        [caseRef],
      );
      // the intake's two rows share one transaction and one instant, so their order is not asserted
      expect(
        trail
          .slice(0, 2)
          .map((r) => r.action)
          .sort(),
      ).toEqual(['operations.case.created', 'operations.case.signal-recorded']);
      expect(trail.slice(2).map((r) => r.action)).toEqual([
        'operations.case.viewed',
        'operations.case.assigned',
        'operations.case.note-added',
        'operations.case.resolved',
        'operations.case.closed',
      ]);
      // the case was opened by the Operations intake consumer (FIX-OPS-004 D-10), worked by the person
      expect(new Set(trail.slice(0, 2).map((r) => r.actor_id))).toEqual(
        new Set([systemActorId('operations.notification-failed')]),
      );
      expect(new Set(trail.slice(2).map((r) => r.actor_id))).toEqual(new Set([opsAgent.userId]));
      // the resolution touched nothing else: the notice stays FAILED_FINAL, nothing resent
      expect(await stateOf(failedId), type).toBe('FAILED_FINAL');
      expect(
        await sql(
          'SELECT count(*)::int AS n FROM engagement.delivery_attempts WHERE notification_id = $1',
          [failedId],
        ),
        type,
      ).toEqual([{ n: 1 }]);
    }
    // every case worked by a person, every business record exactly as it was
    expect(await businessNow()).toEqual(facts);
    // detector control: the fingerprint tells a changed case apart (a read-only probe cannot show it)
    await sql(
      'UPDATE diagnosis.diagnostic_cases SET version = version + 1, updated_at = now() WHERE id = $1',
      [unsure.caseId],
    );
    expect((await businessNow()).unsure).not.toBe(facts.unsure);
  }, 240_000);

  // =================================================================================================
  test('4b. a question nobody can answer when the worker handles it makes no notice: answered, cancelled, or the home no longer theirs', async () => {
    scenario = '4b question over';
    const asker: Actor = { name: 'staff', principal: staff.principal };
    const { principal } = owner;
    if (principal === undefined) throw new Error('no owner');
    const home = await createPropertyCall(a(), principal, diagnosis.householdId);
    const lostHome = String(home.data.property_id);
    // the worker gives the household its new home; it must not do so again after the revocation
    await until(
      'the worker to grant the new home',
      async () =>
        (
          await sql('SELECT 1 FROM identity.property_access_grants WHERE property_id = $1', [
            lostHome,
          ])
        ).length === 1,
    );
    const page = (id: string) =>
      step(
        'homeowner opens the request',
        owner,
        'getServiceRequest',
        'GET',
        `/service-requests/${id}`,
      );
    const askAbout = async (propertyId: string) => {
      const id = randomUUID();
      await sql(
        `INSERT INTO fulfillment.service_requests
           (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
         VALUES ($1, now(), $2, $3, $4, 'PLUMBING', $5, 'MANUAL_DISPATCH')`,
        [id, owner.userId, propertyId, randomUUID(), ZIP_COVERED],
      );
      ok(
        await step(
          'staff ask the homeowner in the app',
          asker,
          'askHomeowner',
          'POST',
          `/manage/service-requests/${id}/homeowner-question`,
          {},
        ),
      );
      const { id: eventId } = await sourceEvent(
        'HOMEOWNER_QUESTION_ASKED',
        'service_request_id',
        id,
      );
      return { id, eventId };
    };
    // the worker is down while the questions are asked and end
    await w().stop();
    const open = await askAbout(diagnosis.propertyId);
    const answered = await askAbout(diagnosis.propertyId);
    const cancelled = await askAbout(diagnosis.propertyId);
    const lost = await askAbout(lostHome);
    const seen = await page(answered.id);
    ok(
      await step(
        'homeowner answers',
        owner,
        'answerHomeownerQuestion',
        'POST',
        `/service-requests/${answered.id}/homeowner-question/answer`,
        {
          question_id: (seen.data.question as { question_id: string }).question_id,
          answer: 'KEEP_LOOKING',
        },
      ),
    );
    await sql("UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE id = $1", [
      cancelled.id,
    ]);
    ok(await page(lost.id));
    await sql(
      'UPDATE identity.property_access_grants SET revoked_at = now() WHERE property_id = $1',
      [lostHome],
    );
    expect((await page(lost.id)).status).toBe(403);

    const from = w().lines.length;
    await w().start();
    const cases = [
      ['open', open, 'applied'],
      ['answered', answered, 'skipped'],
      ['cancelled', cancelled, 'skipped'],
      ['home lost', lost, 'skipped'],
    ] as const;
    for (const [name, { eventId }, outcome] of cases) {
      const line = await w().waitFor(
        (l) =>
          w().lines.indexOf(l) >= from &&
          l.message === 'event consumer' &&
          l.consumer === NOTICE_CONSUMERS.HOMEOWNER_QUESTION_ASKED &&
          l.event_id === eventId,
        `the question that is ${name} to be handled`,
        30_000,
      );
      note(`a question: ${name}`, 'fixora-worker', String(line.consumer), String(line.outcome));
      expect([name, line.outcome]).toEqual([name, outcome]);
      expect((await noticeFor(eventId)) !== undefined, name).toBe(name === 'open');
      // no work for a person either
      expect(await auditOf('engagement.consumer.needs-person', eventId), name).toEqual([]);
    }
  }, 120_000);

  // =================================================================================================
  test('5. evidence: no notice wording, address or token in any worker output; the record is written', () => {
    scenario = '5 evidence';
    const output = w().text();
    expect(output).not.toContain(WORDING);
    expect(output).not.toContain(ADDRESS.line1);
    // review minor 6: every person's token, in the worker output and in the evidence record
    const record = JSON.stringify(evidence);
    expect(record).not.toContain(ADDRESS.line1);
    for (const who of [owner, other, technician, opsAgent]) {
      const token = who.principal?.token;
      expect(token, who.name).toBeDefined();
      expect(output).not.toContain(token ?? 'never');
      expect(record).not.toContain(token ?? 'never');
    }
    // the completion record's table: one JSON line per run, written when VS010_EVIDENCE_FILE is set
    const file = process.env.VS010_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    expect(evidence.length).toBeGreaterThan(40);
  });
});
