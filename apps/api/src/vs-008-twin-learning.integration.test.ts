import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createQueueConnection } from '@fixora/platform-queues';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold } from './test-support/home-api.js';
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
 * FIX-VS-008 Part 1 (plan `docs/implementation/FIX-VS-008-plan.md`): the server-side proof of the
 * Phase I exit gate, "every completed professional job leaves behind structured, provenance-aware
 * learning data", and that a failure of that learning never undoes the completed job.
 *
 * Each job is walked by its own actors over the real HTTP pipeline and the real Customer & Identity
 * `Authorizer`: the reviewer publishes a result, the homeowner books, a REAL `fixora-worker` process
 * (its built entry point, over a real PostgreSQL and Redis) matches and offers, the technician
 * accepts, schedules, arrives, works the order the worker's Service Execution consumer created,
 * records findings and parts (one fitted to the home's equipment, FIX-SVC-008) and completes it; a
 * staff user records the outcome through Service Execution's own command (no route reaches it yet:
 * OD-SVC-002-03 placeholder B; a fixture code list, OD-SVC-002-02 open; plan D-2). The worker's
 * dispatcher, BullMQ and consumer runner then carry `SERVICE_REQUESTED`, `TECHNICIAN_FINDING_RECORDED`,
 * `PART_INSTALLED` (v2), `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED` into the FIX-HOME-008
 * projections and the FIX-SVC-008 technician-confirmed equipment facts. The homeowner reads the
 * result through the real Home routes.
 *
 * Then the hostile paths: redelivery and lost markers; out-of-order delivery (a correction before the
 * part it corrects, a completion before its findings); a forced projection failure (a fixture fault
 * in the database, plan D-7) that leaves the work order completed, is visible to staff for the
 * interim fallback (OD-W7-19 option A) and ends in a recorded manual resolution: a platform admin's
 * audited redelivery after the cause is removed.
 *
 * Fixture data only: policy versions authored through Trust & Risk's own commands, opaque codes, the
 * Wave 1 fixture address and ZIP, synthetic make, model and serial values, an AI-inferred fact seeded
 * as a fixture (no producer of AI facts exists, W7-C9; plan D-4). Nothing is computed (OD-W7-08 A).
 * Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` and `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
/**
 * The fixture "AI" source of the seeded inferred facts (plan D-4): Diagnosis's registered AI worker
 * actor (Home's repository refuses an unregistered system actor). Diagnosis writes no Home fact.
 */
const AI_FIXTURE_ACTOR = systemActorId('diagnosis.ai-worker');
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP, not a pilot ZIP
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MATCH_JOB = 'fulfillment-match-service-request';
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = { total: usd(9900), lines: [{ kind: 'LABOR', amount: usd(9900) }] };
/** Plan D-2: a fixture list for the in-process outcome command (OD-SVC-002-02 stays open). */
const OUTCOME_CODES = ['VS008_FIXTURE_OUTCOME_A', 'VS008_FIXTURE_OUTCOME_B'] as const;
/** Synthetic identifiers (never a real product): what the log and evidence scans look for. */
const VALUES = {
  reportedModel: 'VS008-MDL-HOMEOWNER',
  inferredSerialA: 'VS008-SER-AI-A',
  confirmedSerialA: 'VS008-SER-TECH-A',
  maker: 'VS008 Fixture Maker',
  inferredSerialB: 'VS008-SER-AI-B',
  firstSerialB: 'VS008-SER-TECH-B1',
  correctedSerialB: 'VS008-SER-TECH-B2',
  firstSerialD: 'VS008-SER-TECH-D1',
  correctedSerialD: 'VS008-SER-TECH-D2',
} as const;
const T = {
  requested: 'fixora.marketplace_fulfillment.service_requested',
  finding: 'fixora.service_execution.technician_finding_recorded',
  part: 'fixora.service_execution.part_installed',
  completed: 'fixora.service_execution.work_completed',
  outcome: 'fixora.service_execution.service_outcome_recorded',
  confirmed: 'fixora.home_intelligence.property_fact_confirmed',
} as const;
const C = {
  link: 'home-intelligence.service-requested',
  completed: 'home-intelligence.work-completed',
  finding: 'home-intelligence.technician-finding-recorded',
  part: 'home-intelligence.part-installed',
  facts: 'home-intelligence.part-installed-equipment-facts',
  outcome: 'home-intelligence.service-outcome-recorded',
} as const;
/**
 * The worker's other consumers of `WORK_COMPLETED` (sorted): each keeps its own processed marker, so
 * the forced Home failure holds none of them back (plan D-7; review m-4).
 */
const OTHER_WORK_COMPLETED_CONSUMERS = [
  'commerce.work-completed',
  'engagement.work-completed',
  'fulfillment.work-completed',
  'growth.work-completed',
  // FIX-OPS-004 Part A2: the unified timeline's projection of the completion
  'ops-timeline.service_execution.work_completed',
] as const;
const WORKER_IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development' as const,
};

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
  readonly correlation_id: string | null;
}

interface Actor {
  readonly name: string;
  readonly principal: Principal | undefined;
}

/** A job walked to `IN_PROGRESS`: its request, its work order and the work order's version. */
interface Job {
  readonly label: string;
  readonly caseId: string;
  readonly requestId: string;
  readonly workOrderId: string;
  version: number;
}

describe('FIX-VS-008 part 1: completion to Digital Twin learning (server side)', () => {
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
  let member: Actor & { userId: string };
  let stranger: Actor;
  let technician: Actor & { userId: string };
  let admin: Actor & { userId: string };
  let opsAgent: Actor;
  let outcomeStaff = '';
  let skillId = '';
  let companyA: Awaited<ReturnType<SupplyWorld['company']>>;
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const evidence: Evidence[] = [];
  let scenario = 'setup';

  // the home: one system, three equipment items, the owner's second property, a neighbour's item
  let propertyId = '';
  let otherPropertyId = '';
  let systemId = '';
  let unitA = ''; // job A: a REPORTED model and an AI-INFERRED serial before the job
  let unitB = ''; // job B (out of order): an AI-INFERRED serial before the job
  let unitD = ''; // job D (a correction that outlives its retries): nothing known before the job
  let neighbourUnit = '';
  let inferredSerialA = '';
  let inferredSerialB = '';
  let reportedModelA = '';
  let jobA: Job;
  let jobB: Job;
  let jobC: Job;
  let jobD: Job;
  const records: Record<string, string> = {};
  /** The offered booking blocks, used one per job so the visits never overlap. */
  let blockIndex = 0;

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | number | null)[] = [],
  ) => world.sql<R>(text, params as readonly (string | null)[]);
  const iso = (offsetMs: number, base = Date.now()): string =>
    new Date(base + offsetMs).toISOString();
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const until = async (
    description: string,
    check: () => Promise<boolean>,
    ms = 40_000,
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
      ...(method === 'GET' ? {} : { body: body ?? {}, key: randomUUID() }),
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
  /** A Home command answers 201 when it creates its record and 200 when it changes one. */
  const created = (r: CallResult): void => {
    expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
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
        reason: 'fixture version for the FIX-VS-008 proof',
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
        reason: 'fixture version for the FIX-VS-008 proof',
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

  /** The technician through the real onboarding path to ACTIVE, with the skill and their availability. */
  async function onboardTechnician(): Promise<{ id: string; person: Person }> {
    const control = a().supply.control;
    control.requirements = { codes: [FIXTURE_CODE] };
    const ref = await world.technicianAt(companyA, 'ACTIVE');
    control.requirements = 'real';
    if (ref.person === undefined) throw new Error('no technician person');
    await sql('INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)', [
      ref.id,
      skillId,
    ]);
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

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2",
      [userId, roleKey],
    );
  }

  /**
   * Plan D-4: an AI-inferred identifier fact, written as Home's repository writes one (provenance,
   * fact, identifier row) with source `AI_INFERRED`, status `INFERRED`, a system actor and no
   * confidence (FD-03). No route or consumer writes AI facts today (W7-C9), so it is a fixture.
   */
  async function inferredSerial(equipmentId: string, value: string): Promise<string> {
    const id = randomUUID();
    await inTx(async (tx) => {
      await tx.query(
        `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, source_reference,
           observed_at, recorded_at, confidence, status, created_by_type, created_by_id, supersedes_fact_id)
         VALUES ($1, $2, 'AI_INFERRED', NULL, now() - interval '10 days', now(), NULL, 'INFERRED',
           'system', $3, NULL)`,
        [id, propertyId, AI_FIXTURE_ACTOR],
      );
      await tx.query(
        `INSERT INTO home.facts (id, property_id, subject_type, system_id, equipment_id, attribute, value, status)
         VALUES ($1, $2, 'equipment', NULL, $3, 'identifier.serial', NULL, 'INFERRED')`,
        [id, propertyId, equipmentId],
      );
      await tx.query(
        `INSERT INTO home.equipment_identifiers (fact_id, property_id, equipment_id, identifier_type, value)
         VALUES ($1, $2, $3, 'serial', $4)`,
        [id, propertyId, equipmentId, value],
      );
    });
    note(
      'fixture: an AI-inferred serial on the equipment',
      'fixture (AI source stand-in)',
      'home.fact_provenance insert',
      'INFERRED',
    );
    return id;
  }

  // ---- reads -----------------------------------------------------------------------------------
  type Row = Record<string, unknown>;
  /** The outbox rows of a type whose payload names `field` = `id`, oldest first. */
  const events = (type: string, field: string, id: string) =>
    sql<{
      id: string;
      event_version: number;
      actor_type: string;
      actor_id: string;
      published_at: string | null;
      payload_json: Row;
    }>(
      `SELECT id, event_version, actor_type, actor_id::text, published_at::text, payload_json
         FROM platform.outbox_events WHERE event_type = $1 AND payload_json->>$2 = $3
        ORDER BY recorded_at, id`,
      [type, field, id],
    );
  const one = async (type: string, field: string, id: string) => {
    const rows = await events(type, field, id);
    expect(rows, `${type} naming ${field}`).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error('no event');
    return row;
  };
  /** Every Home row a job left (projection, ledger, facts of its equipment), as one fingerprint. */
  async function twinOf(job: Job, equipmentIds: readonly string[] = []): Promise<string> {
    const parts = await sql<{ id: string }>(
      'SELECT id::text FROM service.installed_parts WHERE work_order_id = $1',
      [job.workOrderId],
    );
    const partIds = parts.map((p) => p.id);
    return JSON.stringify({
      link: await sql('SELECT * FROM home.service_request_links WHERE service_request_id = $1', [
        job.requestId,
      ]),
      entry: await sql('SELECT * FROM home.service_history_entries WHERE work_order_id = $1', [
        job.workOrderId,
      ]),
      findings: await sql(
        'SELECT * FROM home.service_history_findings WHERE work_order_id = $1 ORDER BY finding_id',
        [job.workOrderId],
      ),
      parts: await sql(
        'SELECT * FROM home.installed_part_projections WHERE work_order_id = $1 ORDER BY installed_part_id',
        [job.workOrderId],
      ),
      outcomes: await sql(
        'SELECT * FROM home.service_history_outcomes WHERE work_order_id = $1 ORDER BY service_outcome_id',
        [job.workOrderId],
      ),
      ledger: await sql(
        'SELECT * FROM home.part_equipment_fact_records WHERE work_order_id = $1 ORDER BY installed_part_id',
        [job.workOrderId],
      ),
      facts: await sql(
        `SELECT f.id, f.status, f.attribute, f.value, p.source_type, p.status AS asserted,
                p.supersedes_fact_id, p.created_by_id, i.value AS identifier
           FROM home.facts f JOIN home.fact_provenance p ON p.fact_id = f.id
           LEFT JOIN home.equipment_identifiers i ON i.fact_id = f.id
          WHERE f.equipment_id = ANY($1::uuid[]) ORDER BY p.seq`,
        [`{${equipmentIds.join(',')}}`],
      ),
      confirmed: (
        await sql<{ n: number }>(
          `SELECT count(*)::int AS n FROM platform.outbox_events
            WHERE event_type = $1 AND payload_json->'subject'->>'id' = ANY($2::text[])`,
          [T.confirmed, `{${equipmentIds.join(',')}}`],
        )
      )[0]?.n,
      audits: (
        await sql<{ n: number }>(
          `SELECT count(*)::int AS n FROM platform.audit_events
            WHERE action LIKE 'home.equipment-fact.%' AND after_summary->>'work_order_id' = $1`,
          [job.workOrderId],
        )
      )[0]?.n,
      partsKnown: partIds.length,
    });
  }
  /** The Service Execution rows of a work order (the authority Home must never change). */
  const workOrderTruth = async (workOrderId: string): Promise<string> =>
    JSON.stringify({
      order: await sql('SELECT * FROM service.work_orders WHERE id = $1', [workOrderId]),
      findings: await sql(
        'SELECT * FROM service.technician_findings WHERE work_order_id = $1 ORDER BY id',
        [workOrderId],
      ),
      parts: await sql(
        'SELECT * FROM service.installed_parts WHERE work_order_id = $1 ORDER BY id',
        [workOrderId],
      ),
      completions: await sql(
        'SELECT * FROM service.technician_completions WHERE work_order_id = $1 ORDER BY id',
        [workOrderId],
      ),
      outcomes: await sql(
        'SELECT * FROM service.service_outcomes WHERE work_order_id = $1 ORDER BY id',
        [workOrderId],
      ),
    });
  /** The facts of one attribute of an equipment item, in recording order. */
  const factsOf = (equipmentId: string, attribute: string) =>
    sql<{
      id: string;
      status: string;
      value: unknown;
      source_type: string;
      asserted: string;
      supersedes_fact_id: string | null;
      source_reference: string | null;
      observed_at: Date;
      created_by_type: string;
      created_by_id: string;
      identifier: string | null;
    }>(
      `SELECT f.id::text, f.status, f.value, p.source_type, p.status AS asserted,
              p.supersedes_fact_id::text, p.source_reference, p.observed_at, p.created_by_type,
              p.created_by_id::text, i.value AS identifier
         FROM home.facts f JOIN home.fact_provenance p ON p.fact_id = f.id
         LEFT JOIN home.equipment_identifiers i ON i.fact_id = f.id
        WHERE f.equipment_id = $1 AND f.attribute = $2 ORDER BY p.seq`,
      [equipmentId, attribute],
    );
  const history = (who: Actor, property = propertyId) =>
    step(
      `${who.name} reads the service history`,
      who,
      'listServiceHistory',
      'GET',
      `/properties/${property}/service-history`,
    );
  interface HistoryEntry {
    work_order_id: string;
    service_request_id: string;
    source_type: string;
    findings: {
      finding_id: string;
      source_type: string;
      status: string;
      superseded_by_finding_id: string | null;
    }[];
    installed_parts: {
      installed_part_id: string;
      source_type: string;
      status: string;
      superseded_by_installed_part_id: string | null;
    }[];
    outcomes: {
      service_outcome_id: string;
      outcome_code: string;
      status: string;
      superseded_by_outcome_id: string | null;
    }[];
  }
  const entriesOf = (r: CallResult) => (r.data.entries ?? []) as HistoryEntry[];

  // ---- the worker ------------------------------------------------------------------------------
  /** Removes the run's BullMQ keys so a republished event is a NEW job (the queue forgot it). */
  const queueKeys = async (): Promise<void> => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({ identity: WORKER_IDENTITY, sink: createMemorySink() }),
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };
  /** A restart runs every scheduled job once (the way a suite asks for a run now). */
  async function restart(jobs: readonly string[] = []): Promise<void> {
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
    note(
      `worker (re)started${jobs.length > 0 ? `; ${jobs.join(', ')} ran` : ''}`,
      'fixora-worker',
      'scheduler',
      'ran',
    );
  }
  /** The consumer's log line for an event, from line index `from` on. */
  const consumerLine = (consumer: string, eventId: string, from = 0, outcome?: string) =>
    w().lines.findIndex(
      (l, i) =>
        i >= from &&
        l.message === 'event consumer' &&
        l.consumer === consumer &&
        l.event_id === eventId &&
        (outcome === undefined || l.outcome === outcome),
    );
  /** Waits for the consumer's outcome; a timeout names what the consumer did log (codes only). */
  const consumed = async (
    consumer: string,
    eventId: string,
    outcome = 'applied',
    from = 0,
  ): Promise<void> => {
    try {
      await until(`${consumer} ${outcome} on ${eventId}`, () =>
        Promise.resolve(consumerLine(consumer, eventId, from, outcome) >= 0),
      );
    } catch (error) {
      const seen = w()
        .lines.filter((l) => l.consumer === consumer && l.event_id === eventId)
        .map((l) => `${String(l.outcome)}:${String(l.error_code)}`);
      throw new Error(`${(error as Error).message}; seen ${seen.join(', ') || 'nothing'}`, {
        cause: error,
      });
    }
  };

  /** One delivery the worker owes: a consumer and the event it reads. */
  type Delivery = readonly [consumer: string, eventId: string];
  /**
   * The events again, as new jobs: the worker down, the queue forgotten, the outbox rows due, the
   * worker up. With the processed markers kept each consumer answers `duplicate`; with them lost
   * the handler runs again and finds its own record: `skipped`.
   */
  async function redeliver(deliveries: readonly Delivery[], markerLost: boolean): Promise<void> {
    await w().stop();
    await queueKeys();
    if (markerLost) {
      for (const [consumer, eventId] of deliveries) {
        const removed = await sql(
          'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
          [`event-consumer:${consumer}`, eventId],
        );
        expect(removed, consumer).toHaveLength(1);
      }
    }
    const eventIds = [...new Set(deliveries.map(([, eventId]) => eventId))];
    const due = await sql(
      'UPDATE platform.outbox_events SET published_at = NULL, next_attempt_at = NULL WHERE id = ANY($1::uuid[]) RETURNING 1',
      [`{${eventIds.join(',')}}`],
    );
    expect(due).toHaveLength(eventIds.length);
    const from = w().lines.length;
    await w().start();
    const expected = markerLost ? 'skipped' : 'duplicate';
    for (const [consumer, eventId] of deliveries) {
      await until(`${consumer} to see the redelivery`, () =>
        Promise.resolve(consumerLine(consumer, eventId, from) >= 0),
      );
      const line = w().lines[consumerLine(consumer, eventId, from)];
      note(
        markerLost ? 'redelivery with the processed marker lost' : 'redelivery as a new job',
        'fixora-worker',
        consumer,
        String(line?.outcome),
      );
      expect(line?.outcome, consumer).toBe(expected);
    }
  }
  /** Every learning delivery of a job, all six consumers, in the order the events were recorded. */
  async function deliveriesOf(job: Job): Promise<Delivery[]> {
    const of = async (type: string, consumers: readonly string[]): Promise<Delivery[]> =>
      (await events(type, 'work_order_id', job.workOrderId)).flatMap((event) =>
        consumers.map((consumer): Delivery => [consumer, event.id]),
      );
    return [
      [C.link, (await one(T.requested, 'service_request_id', job.requestId)).id],
      ...(await of(T.finding, [C.finding])),
      ...(await of(T.part, [C.part, C.facts])),
      ...(await of(T.completed, [C.completed])),
      ...(await of(T.outcome, [C.outcome])),
    ];
  }

  // ---- the interim fallback (OD-W7-19 A) ---------------------------------------------------------
  const failureOf = async (consumer: string, eventId: string) =>
    (
      await sql<{ status: string; attempt_count: number; ops_case_id: string | null }>(
        'SELECT status, attempt_count, ops_case_id FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
        [`event-consumer:${consumer}`, eventId],
      )
    )[0];
  /** The platform admin asks for one consumer again, with a reason; the request's id and its end. */
  async function redrive(
    stepName: string,
    consumer: string,
    eventId: string,
    reason: string,
  ): Promise<{ id: string; status: string }> {
    const asked = await step(
      stepName,
      admin,
      'requestEventRedelivery',
      'POST',
      '/manage/event-redeliveries',
      { event_id: eventId, consumer, reason },
    );
    ok(asked, 202);
    const id = String(asked.data.redelivery_id);
    const status = async () =>
      (
        await sql<{ status: string }>(
          'SELECT status FROM platform.event_redeliveries WHERE id = $1',
          [id],
        )
      )[0]?.status ?? '';
    await until(
      'the redelivery to finish',
      async () => !['', 'REQUESTED'].includes(await status()),
      60_000,
    );
    return { id, status: await status() };
  }

  // ---- a job -----------------------------------------------------------------------------------
  /** A job from a published result to a started work order, by its own actors (plan D-3). */
  async function startJob(label: string): Promise<Job> {
    const published = await publishedCase(a(), diagnosis, undefined, 'PLUMBING');
    note(
      `${label}: reviewer concludes a case with a result`,
      'diagnostic reviewer',
      'concludeHeldCaseWithResult',
      'published',
    );
    const offer = await step(
      `${label}: homeowner reads the booking offer`,
      owner,
      'getBookingOffer',
      'GET',
      `/booking/offer?property_id=${propertyId}&diagnostic_case_id=${published.caseId}`,
    );
    ok(offer);
    const blocks = (
      (
        offer.data.booking_offer as {
          allowed_windows: { starts_at: string; ends_at: string }[];
        } | null
      )?.allowed_windows ?? []
    ).filter((b) => Date.parse(b.starts_at) >= Date.now() + 2 * DAY);
    const window = blocks[blockIndex % Math.max(blocks.length, 1)];
    blockIndex += 2;
    if (window === undefined) throw new Error('no offered block');
    const booked = await step(
      `${label}: homeowner books from the result`,
      owner,
      'createServiceRequest',
      'POST',
      '/service-requests',
      {
        property_id: propertyId,
        diagnostic_case_id: published.caseId,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [{ starts_at: window.starts_at, ends_at: window.ends_at }],
      },
    );
    ok(booked, 201);
    const requestId = (booked.data.request as { id: string }).id;
    await restart([MATCH_JOB]);
    await until(
      `${label}: the worker to offer the job`,
      async () =>
        (
          await sql(
            "SELECT 1 FROM fulfillment.job_offers WHERE service_request_id = $1 AND state = 'OFFERED'",
            [requestId],
          )
        ).length > 0,
    );
    const [jobOffer] = await sql<{ id: string }>(
      "SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1 AND state = 'OFFERED'",
      [requestId],
    );
    ok(
      await step(
        `${label}: technician accepts the offer`,
        technician,
        'acceptJobOffer',
        'POST',
        `/technician/job-offers/${jobOffer?.id ?? ''}/accept`,
      ),
    );
    const scheduled = await step(
      `${label}: technician schedules the visit`,
      technician,
      'scheduleAppointment',
      'POST',
      `/technician/service-requests/${requestId}/appointment`,
      { starts_at: window.starts_at, ends_at: iso(2 * HOUR, Date.parse(window.starts_at)) },
    );
    ok(scheduled, 201);
    const appointmentId = (scheduled.data.appointment as { id: string }).id;
    await visitDayHasCome(sql, appointmentId);
    for (const [what, operationId, suffix] of [
      ['en route', 'markTechnicianEnRoute', 'en-route'],
      ['arrived', 'markTechnicianArrived', 'arrived'],
    ] as const) {
      ok(
        await step(
          `${label}: technician marks ${what}`,
          technician,
          operationId,
          'POST',
          `/technician/appointments/${appointmentId}/${suffix}`,
        ),
      );
    }
    await until(
      `${label}: the worker to create the work order`,
      async () =>
        (await sql('SELECT 1 FROM service.work_orders WHERE service_request_id = $1', [requestId]))
          .length > 0,
    );
    const [made] = await sql<{ id: string; version: number }>(
      'SELECT id, version FROM service.work_orders WHERE service_request_id = $1',
      [requestId],
    );
    const job: Job = {
      label,
      caseId: published.caseId,
      requestId,
      workOrderId: made?.id ?? '',
      version: made?.version ?? 0,
    };
    await work(job, 'technician accepts the work order', 'acceptWorkOrder', '/accept');
    await work(job, 'technician confirms the scope', 'confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Inspect and repair.',
      price: PRICE,
    });
    await work(job, 'technician starts the work', 'startWork', '/start');
    return job;
  }

  /** A technician command on the job's work order, carrying and advancing its version. */
  async function work(
    job: Job,
    stepName: string,
    operationId: string,
    suffix: string,
    body: Record<string, unknown> = {},
    status = 200,
  ): Promise<CallResult> {
    const r = await step(
      `${job.label}: ${stepName}`,
      technician,
      operationId,
      'POST',
      `/technician/work-orders/${job.workOrderId}${suffix}`,
      { expected_version: job.version, ...body },
    );
    ok(r, status);
    job.version = (r.data.work_order as { version: number } | undefined)?.version ?? job.version;
    return r;
  }
  const finding = async (job: Job, words: string, supersedes?: string): Promise<string> => {
    const r = await work(
      job,
      'technician records a finding',
      'recordTechnicianFinding',
      '/findings',
      {
        description: words,
        observed_at: iso(-5 * 60_000),
        ...(supersedes === undefined ? {} : { supersedes_finding_id: supersedes }),
      },
    );
    return (r.data.finding as { id: string }).id;
  };
  const part = async (job: Job, body: Record<string, unknown>): Promise<string> => {
    const r = await work(
      job,
      'technician records an installed part',
      'recordInstalledPart',
      '/parts',
      {
        quantity: 1,
        installed_at: iso(-4 * 60_000),
        ...body,
      },
    );
    return (r.data.installed_part as { id: string }).id;
  };
  async function complete(job: Job): Promise<void> {
    const base = `/technician/work-orders/${job.workOrderId}`;
    const asked = await step(
      `${job.label}: technician asks to upload an after photo`,
      technician,
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 },
    );
    ok(asked, 201);
    const evidenceId = (asked.data.evidence as { id: string }).id;
    store.put(`work-orders/${job.workOrderId}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    ok(
      await step(
        `${job.label}: technician attaches the after photo`,
        technician,
        'attachCompletionEvidence',
        'POST',
        `${base}/evidence/${evidenceId}/attach`,
      ),
    );
    job.version =
      (
        await sql<{ version: number }>('SELECT version FROM service.work_orders WHERE id = $1', [
          job.workOrderId,
        ])
      )[0]?.version ?? job.version;
    const done = await work(job, 'technician completes the work', 'completeWork', '/complete');
    expect((done.data.work_order as { state: string }).state).toBe('COMPLETED');
  }
  /** Plan D-2: the staff outcome through Service Execution's own command (no route: OD-SVC-002-03). */
  async function outcome(job: Job, code: string, supersedes?: string): Promise<string> {
    const result = await inTx((tx) =>
      a().serviceExecution.application.commands.recordServiceOutcome(tx, {
        actor: { type: 'user', userId: outcomeStaff },
        operationId: randomUUID(),
        workOrderId: job.workOrderId,
        outcomeCode: code,
        summary: 'VS008 fixture outcome summary.',
        ...(supersedes === undefined ? {} : { supersedesOutcomeId: supersedes }),
      }),
    );
    note(
      `${job.label}: staff records the outcome (in-process command, plan D-2)`,
      'staff (outcome)',
      'RecordServiceOutcome',
      result.outcome,
    );
    return (result.data.outcome as { id: string }).id;
  }

  beforeAll(async () => {
    await queueKeys();
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: 3_600_000,
      fulfillmentReal: {},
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
        outcomeCodes: {
          current: () =>
            Promise.resolve({
              listName: 'vs008.fixture-outcome-codes',
              listVersion: 1,
              codes: [...OUTCOME_CODES],
            }),
        },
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
    propertyId = diagnosis.propertyId;
    const actors = diagnosis.actors;
    const person = (name: string, kind: 'owner' | 'member') => {
      const x = actors[kind];
      if (x.principal === undefined || x.userId === undefined) throw new Error(`no ${kind}`);
      return { name, principal: x.principal, userId: x.userId };
    };
    owner = person('homeowner', 'owner');
    member = person('household member (did not book)', 'member');
    stranger = { name: 'other household', principal: actors.stranger.principal };
    outcomeStaff = actors.staff.userId ?? '';
    const platformAdmin = await activeUser(a());
    await assignRole(platformAdmin.userId, 'platform_admin');
    admin = {
      name: 'platform admin',
      principal: platformAdmin.principal,
      userId: platformAdmin.userId,
    };
    const agent = await activeUser(a());
    await assignRole(agent.userId, 'ops_agent');
    opsAgent = { name: 'ops agent', principal: agent.principal };

    // policy fixtures (as FIX-VS-010 D-4)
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
    const skill = await sql<{ id: string }>(
      `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL') RETURNING id`,
      [trade[0]?.id ?? ''],
    );
    skillId = skill[0]?.id ?? '';
    companyA = await world.company();
    const tech = await onboardTechnician();
    technician = {
      name: 'technician',
      principal: tech.person.principal,
      userId: tech.person.userId,
    };
    await setCoverage([ZIP_COVERED]);

    // the home the homeowner built through the Home routes: one system, two equipment items, and
    // the homeowner's own reported model of the first (USER_PROVIDED, REPORTED)
    const home = (
      stepName: string,
      operationId: string,
      path: string,
      body: Record<string, unknown>,
    ) => step(stepName, owner, operationId, 'POST', `/properties/${propertyId}${path}`, body);
    let version = Number(
      (
        await sql<{ version: number }>('SELECT version FROM home.properties WHERE id = $1', [
          propertyId,
        ])
      )[0]?.version,
    );
    const system = await home(
      'homeowner adds the heating system',
      'addPropertySystem',
      '/systems',
      {
        expected_version: version,
        category_key: 'heating_cooling',
      },
    );
    created(system);
    systemId = (system.data.system as { system_id: string }).system_id;
    version = Number(system.data.version);
    const units: string[] = [];
    for (const category of ['furnace', 'heat_pump', 'air_conditioner']) {
      const item = await home(`homeowner adds a ${category}`, 'addEquipment', '/equipment', {
        expected_version: version,
        system_id: systemId,
        category_key: category,
      });
      created(item);
      version = Number(item.data.version);
      units.push((item.data.equipment as { equipment_id: string }).equipment_id);
    }
    [unitA = '', unitB = '', unitD = ''] = units;
    const identified = await home(
      'homeowner states the furnace model',
      'identifyEquipment',
      `/equipment/${unitA}/identification`,
      { expected_version: version, identifier_type: 'model', value: VALUES.reportedModel },
    );
    created(identified);
    reportedModelA = (identified.data.fact as { fact_id: string }).fact_id;
    inferredSerialA = await inferredSerial(unitA, VALUES.inferredSerialA);
    inferredSerialB = await inferredSerial(unitB, VALUES.inferredSerialB);
    // the owner's second property and a neighbour's equipment item (cross-property negatives)
    const second = await createPropertyCall(
      a(),
      owner.principal ?? a().principal(),
      diagnosis.householdId,
    );
    otherPropertyId = String(second.data.property_id);
    await grantHousehold(a(), otherPropertyId, diagnosis.householdId);
    const neighbour = await step(
      'homeowner adds a furnace to the second property',
      owner,
      'addPropertySystem',
      'POST',
      `/properties/${otherPropertyId}/systems`,
      {
        expected_version: Number(second.data.version ?? 1),
        category_key: 'heating_cooling',
      },
    );
    created(neighbour);
    const neighbourItem = await step(
      'homeowner adds a furnace to the second property',
      owner,
      'addEquipment',
      'POST',
      `/properties/${otherPropertyId}/equipment`,
      {
        expected_version: Number(neighbour.data.version),
        system_id: (neighbour.data.system as { system_id: string }).system_id,
        category_key: 'furnace',
      },
    );
    created(neighbourItem);
    neighbourUnit = (neighbourItem.data.equipment as { equipment_id: string }).equipment_id;

    worker = createWorkerProcess({
      databaseUrl: testDatabaseUrl(),
      redisUrl: redisUrl(),
      env: {
        FULFILLMENT_MATCHING_ENABLED: 'true',
        // plan D-6: enough retries (about 11 s) for a correction to wait for the part it corrects
        EVENT_CONSUMER_MAX_ATTEMPTS: '8',
        EVENT_CONSUMER_BACKOFF_BASE_MS: '500',
        EVENT_CONSUMER_BACKOFF_MAX_MS: '2000',
      },
    });
  }, 300_000);

  afterAll(async () => {
    try {
      await worker?.stop();
      // a local diagnosis aid: the worker's own log, when asked for (never in CI by default)
      const log = process.env.VS008_WORKER_LOG;
      if (log !== undefined && log !== '' && worker !== undefined)
        appendFileSync(log, worker.text());
    } finally {
      await sql(
        'DROP TRIGGER IF EXISTS vs008_forced_projection_failure ON home.service_history_entries',
      ).catch(() => undefined);
      await sql('DROP FUNCTION IF EXISTS home.vs008_forced_projection_failure()').catch(
        () => undefined,
      );
      await api?.close();
      await queueKeys();
    }
  });

  // =================================================================================================
  test('1. the chain: a completed job teaches the twin technician-confirmed facts with provenance, its parts, outcome and history; the AI inference is superseded, never erased', async () => {
    scenario = '1 chain';
    jobA = await startJob('job A');
    const f1 = await finding(jobA, 'VS008 first look: the igniter is weak.');
    const f2 = await finding(jobA, 'VS008 corrected: the igniter is cracked.', f1);
    // cross-property: an equipment item of the homeowner's OTHER property is refused, nothing written
    const foreign = await step(
      'job A: technician names the other property’s furnace on a part',
      technician,
      'recordInstalledPart',
      'POST',
      `/technician/work-orders/${jobA.workOrderId}/parts`,
      {
        expected_version: jobA.version,
        description: 'Igniter',
        quantity: 1,
        installed_at: iso(-4 * 60_000),
        serial_number: VALUES.confirmedSerialA,
        equipment_id: neighbourUnit,
      },
    );
    expect(answer(foreign)).toMatchObject({
      status: 400,
      error: { code: 'SERVICE_REQUEST_INVALID', details: { fields: ['equipment_id'] } },
    });
    expect(
      await sql('SELECT 1 FROM service.installed_parts WHERE work_order_id = $1', [
        jobA.workOrderId,
      ]),
    ).toEqual([]);
    const p1 = await part(jobA, {
      description: 'Igniter',
      equipment_id: unitA,
      manufacturer: VALUES.maker,
      model_number: VALUES.reportedModel, // the homeowner's statement, now confirmed
      serial_number: VALUES.confirmedSerialA, // differs from the AI inference: a corrected confirmation
    });
    const p2 = await part(jobA, { description: 'Filter' }); // fitted to no equipment: no fact
    await complete(jobA);
    const o1 = await outcome(jobA, OUTCOME_CODES[0]);
    Object.assign(records, { f1, f2, p1, p2, o1 });
    const truth = await workOrderTruth(jobA.workOrderId);

    // the worker carries every event into the Home consumers
    const completed = await one(T.completed, 'work_order_id', jobA.workOrderId);
    const partEvent = await one(T.part, 'installed_part_id', p1);
    records.completedA = completed.id;
    records.partA = partEvent.id;
    await consumed(C.completed, completed.id);
    await consumed(C.facts, partEvent.id);
    await consumed(C.outcome, (await one(T.outcome, 'service_outcome_id', o1)).id);
    for (const id of [p1, p2])
      await consumed(C.part, (await one(T.part, 'installed_part_id', id)).id);
    for (const id of [f1, f2])
      await consumed(C.finding, (await one(T.finding, 'finding_id', id)).id);
    note('job A: every learning consumer applied', 'fixora-worker', 'consumer runner', 'applied');
    expect(partEvent.event_version).toBe(2);

    // --- the projection: every row carries source, actor, observed time; status derived on read
    const [link] = await sql(
      'SELECT * FROM home.service_request_links WHERE service_request_id = $1',
      [jobA.requestId],
    );
    expect(link).toMatchObject({
      property_id: propertyId,
      requester_user_id: owner.userId,
      actor_type: 'user',
      actor_id: owner.userId,
    });
    const [entry] = await sql<Row>(
      'SELECT * FROM home.service_history_entries WHERE work_order_id = $1',
      [jobA.workOrderId],
    );
    expect(entry).toMatchObject({
      service_request_id: jobA.requestId,
      source_type: 'TECHNICIAN_CONFIRMED',
      actor_type: 'user',
      actor_id: technician.userId,
      source_event_id: completed.id,
      recorded_by: systemActorId(C.completed),
    });
    expect(entry?.completed_at).toBeInstanceOf(Date);
    const findings = await sql<Row>(
      'SELECT * FROM home.service_history_findings WHERE work_order_id = $1 ORDER BY observed_at, finding_id',
      [jobA.workOrderId],
    );
    expect(findings).toHaveLength(2);
    for (const row of findings) {
      expect(row).toMatchObject({
        source_type: 'TECHNICIAN_CONFIRMED',
        actor_type: 'user',
        actor_id: technician.userId,
        recorded_by: systemActorId(C.finding),
      });
      expect(row.observed_at).toBeInstanceOf(Date);
    }
    const parts = await sql<Row>(
      'SELECT * FROM home.installed_part_projections WHERE work_order_id = $1',
      [jobA.workOrderId],
    );
    expect(parts.map((p) => p.installed_part_id).sort()).toEqual([p1, p2].sort());
    for (const row of parts) {
      expect(row).toMatchObject({
        source_type: 'TECHNICIAN_CONFIRMED',
        actor_type: 'user',
        actor_id: technician.userId,
        quantity: 1,
      });
      expect(row.installed_at).toBeInstanceOf(Date);
    }
    const [projectedOutcome] = await sql<Row>(
      'SELECT * FROM home.service_history_outcomes WHERE work_order_id = $1',
      [jobA.workOrderId],
    );
    const outcomeEvent = await one(T.outcome, 'service_outcome_id', o1);
    expect(projectedOutcome).toMatchObject({
      service_outcome_id: o1,
      outcome_code: OUTCOME_CODES[0],
      actor_type: 'user',
      actor_id: outcomeStaff,
      source_event_id: outcomeEvent.id,
      recorded_by: systemActorId(C.outcome),
    });
    expect(projectedOutcome?.recorded_at).toBeInstanceOf(Date);
    // the outcome is a staff record, not a technician one: its source is the staff actor and the
    // SERVICE_OUTCOME_RECORDED event, and it carries no TECHNICIAN_CONFIRMED source type (the event
    // has no `source_type` field and migration 0074 gives the row none; review m-4)
    expect(Object.keys(projectedOutcome ?? {})).not.toContain('source_type');
    expect(outcomeEvent.payload_json).not.toHaveProperty('source_type');
    expect(outcomeEvent).toMatchObject({ actor_type: 'user', actor_id: outcomeStaff });

    // --- the technician-confirmed facts (OD-W7-22 A): technician as actor, the work order as the
    // source reference, observed at installation; the earlier facts kept and superseded
    const installedAt = (
      await sql<{ installed_at: Date }>(
        'SELECT installed_at FROM service.installed_parts WHERE id = $1',
        [p1],
      )
    )[0]?.installed_at;
    const confirmedProvenance = {
      source_type: 'TECHNICIAN_CONFIRMED',
      asserted: 'TECHNICIAN_CONFIRMED',
      status: 'TECHNICIAN_CONFIRMED',
      source_reference: `work_order:${jobA.workOrderId}`,
      created_by_type: 'user',
      created_by_id: technician.userId,
      observed_at: installedAt,
    };
    const serials = await factsOf(unitA, 'identifier.serial');
    expect(serials).toHaveLength(2);
    const [aiSerial, techSerial] = serials;
    // invariant 2: the inference stayed an inference (its own provenance is unchanged) ...
    expect(aiSerial).toMatchObject({
      id: inferredSerialA,
      source_type: 'AI_INFERRED',
      asserted: 'INFERRED',
      created_by_type: 'system',
      status: 'SUPERSEDED',
      identifier: VALUES.inferredSerialA,
    });
    // ... invariant 3: the technician's fact supersedes it, and the old value is still there
    expect(techSerial).toMatchObject({
      ...confirmedProvenance,
      supersedes_fact_id: inferredSerialA,
      identifier: VALUES.confirmedSerialA,
    });
    const models = await factsOf(unitA, 'identifier.model');
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      id: reportedModelA,
      source_type: 'USER_PROVIDED',
      asserted: 'REPORTED',
      status: 'SUPERSEDED',
      identifier: VALUES.reportedModel,
    });
    expect(models[1]).toMatchObject({
      ...confirmedProvenance,
      supersedes_fact_id: reportedModelA,
      identifier: VALUES.reportedModel,
    });
    const makers = await factsOf(unitA, 'manufacturer');
    expect(makers).toEqual([
      expect.objectContaining({
        ...confirmedProvenance,
        supersedes_fact_id: null,
        value: VALUES.maker,
      }),
    ]);
    // one PROPERTY_FACT_CONFIRMED per fact, the technician as actor; nothing else published by Home
    const announced = await sql<{ actor_id: string; payload_json: Row }>(
      `SELECT actor_id::text, payload_json FROM platform.outbox_events WHERE event_type = $1 AND payload_json->'subject'->>'id' = $2`,
      [T.confirmed, unitA],
    );
    expect(announced.map((e) => e.actor_id)).toEqual([
      technician.userId,
      technician.userId,
      technician.userId,
    ]);
    expect(announced.map((e) => e.payload_json.attribute).sort()).toEqual([
      'identifier.model',
      'identifier.serial',
      'manufacturer',
    ]);
    expect(
      announced.find((e) => e.payload_json.attribute === 'identifier.serial')?.payload_json,
    ).toMatchObject({
      superseded_fact_id: inferredSerialA,
      previous_status: 'INFERRED',
      fact_status: 'TECHNICIAN_CONFIRMED',
      source_type: 'TECHNICIAN_CONFIRMED',
    });
    expect(
      await sql(
        "SELECT 1 FROM platform.outbox_events WHERE event_type IN ('fixora.home_intelligence.equipment_identified', 'fixora.home_intelligence.property_fact_superseded') AND actor_id = $1",
        [technician.userId],
      ),
    ).toEqual([]);
    // the ledger: the fitted part applied, the unfitted one wrote no fact; no person path
    const ledger = await sql<Row>(
      'SELECT installed_part_id, outcome, reason_code FROM home.part_equipment_fact_records WHERE work_order_id = $1',
      [jobA.workOrderId],
    );
    expect(new Set(ledger.map((r) => JSON.stringify(r)))).toEqual(
      new Set([
        JSON.stringify({ installed_part_id: p1, outcome: 'APPLIED', reason_code: null }),
        JSON.stringify({ installed_part_id: p2, outcome: 'NO_FACT', reason_code: 'NO_EQUIPMENT' }),
      ]),
    );
    // section 17: the learning changed nothing in Service Execution
    expect(await workOrderTruth(jobA.workOrderId)).toBe(truth);

    // --- the homeowner reads what the job taught the home, through the real routes
    const listed = await history(owner);
    ok(listed);
    const [shown] = entriesOf(listed);
    expect(entriesOf(listed)).toHaveLength(1);
    expect(shown).toMatchObject({
      work_order_id: jobA.workOrderId,
      service_request_id: jobA.requestId,
      source_type: 'TECHNICIAN_CONFIRMED',
    });
    expect(
      new Set(
        shown?.findings.map((f) => [f.finding_id, f.status, f.superseded_by_finding_id].join()),
      ),
    ).toEqual(new Set([[f1, 'SUPERSEDED', f2].join(), [f2, 'CURRENT', ''].join()]));
    expect(shown?.installed_parts.map((p) => p.status)).toEqual(['CURRENT', 'CURRENT']);
    expect(shown?.outcomes).toEqual([
      expect.objectContaining({ service_outcome_id: o1, status: 'CURRENT' }),
    ]);
    // nothing computed and no price in the learning data (OD-W7-08 A; W7-C10)
    expect(JSON.stringify(listed.body)).not.toMatch(
      /amount|price|score|variance|quality|confidence/i,
    );
    const equipment = await step(
      'homeowner reads the furnace',
      owner,
      'getEquipment',
      'GET',
      `/properties/${propertyId}/equipment/${unitA}`,
    );
    ok(equipment);
    expect((equipment.data.equipment as { identifiers: unknown }).identifiers).toEqual({
      model: VALUES.reportedModel,
      serial: VALUES.confirmedSerialA,
    });
    const current = equipment.data.facts as {
      fact_id: string;
      status: string;
      category: string;
      provenance: { source_type: string; created_by: { type: string; id: string } };
    }[];
    expect(current.map((f) => f.fact_id)).not.toContain(inferredSerialA);
    expect(current.find((f) => f.fact_id === techSerial?.id)).toMatchObject({
      status: 'TECHNICIAN_CONFIRMED',
      category: 'CONFIRMED',
      provenance: {
        source_type: 'TECHNICIAN_CONFIRMED',
        created_by: { type: 'user', id: technician.userId },
      },
    });
    const lineage = await step(
      'homeowner reads the serial’s provenance',
      owner,
      'getProvenanceHistory',
      'GET',
      `/properties/${propertyId}/facts/${techSerial?.id ?? ''}/provenance`,
    );
    ok(lineage);
    expect(
      (
        lineage.data.facts as {
          fact_id: string;
          status: string;
          category: string;
          provenance: { source_type: string; supersedes_fact_id: string | null };
        }[]
      ).map((f) => [
        f.fact_id,
        f.status,
        f.category,
        f.provenance.source_type,
        f.provenance.supersedes_fact_id,
      ]),
    ).toEqual([
      [inferredSerialA, 'SUPERSEDED', 'INFERRED', 'AI_INFERRED', null],
      [
        techSerial?.id,
        'TECHNICIAN_CONFIRMED',
        'CONFIRMED',
        'TECHNICIAN_CONFIRMED',
        inferredSerialA,
      ],
    ]);

    // --- cross-actor and cross-property reads (requirement Authorization)
    // a household member who did not book sees no entry (OD-W7-09 placeholder C)
    const byMember = await history(member);
    ok(byMember);
    expect(entriesOf(byMember)).toEqual([]);
    // another household, the technician and an unknown property: one refusal, byte for byte
    const unknownProperty = await history(stranger, randomUUID());
    const byStranger = await history(stranger);
    const byTechnician = await history(technician);
    expect(unknownProperty.status).toBe(404);
    expect(answer(byStranger)).toEqual(answer(unknownProperty));
    expect(answer(byTechnician)).toEqual(answer(unknownProperty));
    for (const [what, operationId, path] of [
      ['the furnace', 'getEquipment', `/properties/${propertyId}/equipment/${unitA}`],
      [
        'the serial’s provenance',
        'getProvenanceHistory',
        `/properties/${propertyId}/facts/${techSerial?.id ?? ''}/provenance`,
      ],
      ['the twin', 'getPropertyTwin', `/properties/${propertyId}/twin`],
    ] as const) {
      const unknownRead = await step(
        `other household reads ${what} of an unknown property`,
        stranger,
        operationId,
        'GET',
        path.replace(propertyId, randomUUID()),
      );
      expect(unknownRead.status, what).toBe(404);
      for (const who of [stranger, technician]) {
        const foreignRead = await step(`${who.name} reads ${what}`, who, operationId, 'GET', path);
        expect(answer(foreignRead), `${who.name}: ${what}`).toEqual(answer(unknownRead));
        expect(JSON.stringify(foreignRead.body)).not.toContain(VALUES.confirmedSerialA);
      }
    }
    expect((await history({ name: 'anonymous', principal: undefined })).status).toBe(401);
    // the owner's other property shows none of this job
    const otherHistory = await history(owner, otherPropertyId);
    ok(otherHistory);
    expect(entriesOf(otherHistory)).toEqual([]);
    const otherTwin = await step(
      'homeowner reads the second property’s twin',
      owner,
      'getPropertyTwin',
      'GET',
      `/properties/${otherPropertyId}/twin`,
    );
    ok(otherTwin);
    expect(JSON.stringify(otherTwin.body)).not.toContain(VALUES.confirmedSerialA);
    // invariant 2, the negative: an inference the job did not touch is not confirmed by completion
    // (job A fitted nothing to the heat pump, so its AI-inferred serial stays the one current fact)
    expect(
      (await factsOf(unitB, 'identifier.serial')).map((f) => [
        f.id,
        f.source_type,
        f.asserted,
        f.status,
        f.identifier,
      ]),
    ).toEqual([[inferredSerialB, 'AI_INFERRED', 'INFERRED', 'INFERRED', VALUES.inferredSerialB]]);
  }, 300_000);

  // =================================================================================================
  test('2. duplicate delivery: a redelivery through the real dispatcher and BullMQ, and one with the processed markers lost, teach the twin once, through all six consumers', async () => {
    scenario = '2 duplicate delivery';
    const before = await twinOf(jobA, [unitA]);
    const truth = await workOrderTruth(jobA.workOrderId);
    // all six consumers and every event of the job: the request, two findings, two parts (each read
    // by the projection and by the fact consumer), the completion and the outcome
    const deliveries = await deliveriesOf(jobA);
    expect(new Set(deliveries.map(([consumer]) => consumer))).toEqual(new Set(Object.values(C)));
    expect(deliveries).toHaveLength(9);
    await redeliver(deliveries, false);
    expect(await twinOf(jobA, [unitA])).toBe(before);
    await redeliver(deliveries, true);
    expect(await twinOf(jobA, [unitA])).toBe(before);
    expect(await workOrderTruth(jobA.workOrderId)).toBe(truth);
    // the homeowner still reads one entry with the same records
    const listed = await history(owner);
    expect(entriesOf(listed)).toHaveLength(1);
    expect(entriesOf(listed)[0]?.installed_parts).toHaveLength(2);
  }, 180_000);

  // =================================================================================================
  test('3. out-of-order delivery: a correction before the part it corrects, a completion before its findings, an outcome correction first; the twin ends as in order', async () => {
    scenario = '3 out of order';
    jobB = await startJob('job B');
    // the worker is stopped: every record of the job waits in the outbox
    await w().stop();
    note('job B: worker stopped before the records', 'fixora-worker', 'SIGTERM', 'stopped');
    const f1 = await finding(jobB, 'VS008 job B: the coil is iced.');
    const f2 = await finding(jobB, 'VS008 job B corrected: the coil is frozen at the valve.', f1);
    const p1 = await part(jobB, {
      description: 'Valve',
      equipment_id: unitB,
      serial_number: VALUES.firstSerialB,
    });
    const p2 = await part(jobB, {
      description: 'Valve',
      equipment_id: unitB,
      serial_number: VALUES.correctedSerialB,
      supersedes_installed_part_id: p1,
    });
    await complete(jobB);
    const o1 = await outcome(jobB, OUTCOME_CODES[0]);
    const o2 = await outcome(jobB, OUTCOME_CODES[1], o1);
    const truth = await workOrderTruth(jobB.workOrderId);
    const id = {
      f1: (await one(T.finding, 'finding_id', f1)).id,
      f2: (await one(T.finding, 'finding_id', f2)).id,
      p1: (await one(T.part, 'installed_part_id', p1)).id,
      p2: (await one(T.part, 'installed_part_id', p2)).id,
      done: (await one(T.completed, 'work_order_id', jobB.workOrderId)).id,
      o1: (await one(T.outcome, 'service_outcome_id', o1)).id,
      o2: (await one(T.outcome, 'service_outcome_id', o2)).id,
    };
    // the earlier records held back (far in the future) until the later ones are observed consumed:
    // the order is forced by observation, not by a timer (review M-2)
    const heldIds = `{${id.f1},${id.p1},${id.o1}}`;
    const held = await sql(
      "UPDATE platform.outbox_events SET next_attempt_at = now() + interval '1 day' WHERE id = ANY($1::uuid[]) AND published_at IS NULL RETURNING id",
      [heldIds],
    );
    expect(held).toHaveLength(3);
    note(
      'job B: the first finding, part and outcome held back',
      'fixture',
      'outbox next_attempt_at',
      'held',
    );
    const from = w().lines.length;
    await w().start();
    for (const [consumer, eventId] of [
      [C.completed, id.done],
      [C.finding, id.f2],
      [C.outcome, id.o2],
      [C.part, id.p2],
    ] as const) {
      await consumed(consumer, eventId, 'applied', from);
    }
    // the correction is refused while its predecessor is unseen; released right after its first
    // failure, inside the retry window (8 attempts, 0.5 to 2 s backoff)
    await consumed(C.facts, id.p2, 'failed', from);
    const released = await sql(
      'UPDATE platform.outbox_events SET next_attempt_at = now() WHERE id = ANY($1::uuid[]) AND published_at IS NULL RETURNING id',
      [heldIds],
    );
    expect(released, 'the held records were still unpublished').toHaveLength(3);
    note(
      'job B: the held records released after the later ones were consumed',
      'fixture',
      'outbox next_attempt_at',
      'released',
    );
    await consumed(C.facts, id.p2, 'applied', from);
    await consumed(C.facts, id.p1, 'applied', from);
    for (const [consumer, eventId] of [
      [C.finding, id.f1],
      [C.finding, id.f2],
      [C.part, id.p1],
      [C.part, id.p2],
      [C.completed, id.done],
      [C.outcome, id.o1],
      [C.outcome, id.o2],
    ] as const) {
      await consumed(consumer, eventId, 'applied', from);
    }
    const at = (consumer: string, eventId: string, outcome = 'applied') =>
      consumerLine(consumer, eventId, from, outcome);
    // the order was really out of order: completion before its first finding, a correction before
    // its predecessor; the correction failed (its predecessor unseen), retried and then applied
    expect(at(C.completed, id.done)).toBeLessThan(at(C.finding, id.f1));
    expect(at(C.finding, id.f2)).toBeLessThan(at(C.finding, id.f1));
    expect(at(C.outcome, id.o2)).toBeLessThan(at(C.outcome, id.o1));
    expect(at(C.part, id.p2)).toBeLessThan(at(C.part, id.p1));
    const firstFailure = at(C.facts, id.p2, 'failed');
    expect(firstFailure).toBeGreaterThanOrEqual(0);
    expect(firstFailure).toBeLessThan(at(C.facts, id.p1));
    expect(at(C.facts, id.p1)).toBeLessThan(at(C.facts, id.p2));
    note(
      'job B: the correction retried until its predecessor arrived',
      'fixora-worker',
      C.facts,
      'failed, then applied',
    );

    // the stored result is the in-order result
    const listed = await history(owner);
    const shown = entriesOf(listed).find((e) => e.work_order_id === jobB.workOrderId);
    expect(
      new Set(
        shown?.findings.map((f) =>
          [f.finding_id, f.status, f.superseded_by_finding_id ?? ''].join(),
        ),
      ),
    ).toEqual(new Set([[f1, 'SUPERSEDED', f2].join(), [f2, 'CURRENT', ''].join()]));
    expect(
      new Set(
        shown?.installed_parts.map((p) =>
          [p.installed_part_id, p.status, p.superseded_by_installed_part_id ?? ''].join(),
        ),
      ),
    ).toEqual(new Set([[p1, 'SUPERSEDED', p2].join(), [p2, 'CURRENT', ''].join()]));
    expect(
      new Set(
        shown?.outcomes.map((o) =>
          [o.service_outcome_id, o.status, o.superseded_by_outcome_id ?? ''].join(),
        ),
      ),
    ).toEqual(new Set([[o1, 'SUPERSEDED', o2].join(), [o2, 'CURRENT', ''].join()]));
    // the serial's lineage: the AI inference, then P1's confirmation, then the technician's own
    // correction (FIX-SVC-008 D-8 lead ruling (a)); all three kept, the correction current
    const serials = await factsOf(unitB, 'identifier.serial');
    expect(
      serials.map((s) => [
        s.source_type,
        s.asserted,
        s.status,
        s.identifier,
        s.supersedes_fact_id === null
          ? null
          : serials.findIndex((x) => x.id === s.supersedes_fact_id),
      ]),
    ).toEqual([
      // row 0: the inference's own provenance is still INFERRED (invariant 2), only its status moved
      ['AI_INFERRED', 'INFERRED', 'SUPERSEDED', VALUES.inferredSerialB, null],
      ['TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED', 'SUPERSEDED', VALUES.firstSerialB, 0],
      [
        'TECHNICIAN_CONFIRMED',
        'TECHNICIAN_CONFIRMED',
        'TECHNICIAN_CONFIRMED',
        VALUES.correctedSerialB,
        1,
      ],
    ]);
    expect(serials[0]?.id).toBe(inferredSerialB);
    expect(
      await sql<Row>(
        'SELECT installed_part_id, outcome, reason_code FROM home.part_equipment_fact_records WHERE work_order_id = $1 ORDER BY recorded_at',
        [jobB.workOrderId],
      ),
    ).toEqual([
      { installed_part_id: p1, outcome: 'APPLIED', reason_code: null },
      { installed_part_id: p2, outcome: 'APPLIED', reason_code: null },
    ]);
    // the retries left no open failure for a person: the correction healed by itself
    expect(
      await sql("SELECT 1 FROM platform.job_failures WHERE job_id = $1 AND status = 'open'", [
        id.p2,
      ]),
    ).toEqual([]);

    // a late replay: the records the technician and staff already corrected are delivered once more,
    // after their corrections and with their markers lost; nothing goes back to the earlier value
    const settled = await twinOf(jobB, [unitB]);
    await redeliver(
      [
        [C.finding, id.f1],
        [C.part, id.p1],
        [C.facts, id.p1],
        [C.outcome, id.o1],
      ],
      true,
    );
    expect(await twinOf(jobB, [unitB])).toBe(settled);
    expect(await workOrderTruth(jobB.workOrderId)).toBe(truth);
  }, 300_000);

  // =================================================================================================
  test('4. a forced projection failure leaves the work order completed, is visible to staff and ends in a recorded manual resolution', async () => {
    scenario = '4 forced failure';
    jobC = await startJob('job C');
    const f1 = await finding(jobC, 'VS008 job C: the flue is clear.');
    // plan D-7: a fixture fault in the database, for this one work order only: the history entry
    // cannot be written, so the work-completed projection consumer throws on every attempt
    await sql(`CREATE FUNCTION home.vs008_forced_projection_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.work_order_id = '${jobC.workOrderId}'::uuid THEN
          RAISE EXCEPTION 'vs008 forced projection failure';
        END IF;
        RETURN NEW;
      END $$`);
    await sql(
      'CREATE TRIGGER vs008_forced_projection_failure BEFORE INSERT ON home.service_history_entries FOR EACH ROW EXECUTE FUNCTION home.vs008_forced_projection_failure()',
    );
    note(
      'job C: fault injected (history entry insert refused)',
      'fixture',
      'CREATE TRIGGER',
      'armed',
    );
    await complete(jobC);
    const truth = await workOrderTruth(jobC.workOrderId);
    const done = await one(T.completed, 'work_order_id', jobC.workOrderId);
    const findingEvent = await one(T.finding, 'finding_id', f1);
    await consumed(C.finding, findingEvent.id);
    // every attempt fails, then the runner records the exhausted delivery for a person
    await until(
      'the exhausted failure record',
      async () =>
        (
          await sql(
            "SELECT 1 FROM platform.job_failures WHERE job_type = $1 AND job_id = $2 AND status = 'open'",
            [`event-consumer:${C.completed}`, done.id],
          )
        ).length > 0,
      60_000,
    );
    const failedAttempts = w().lines.filter(
      (l) =>
        l.message === 'event consumer' &&
        l.consumer === C.completed &&
        l.event_id === done.id &&
        l.outcome === 'failed',
    );
    // the log is the worker's own and may hold a line more than the record; the record is exact
    expect(failedAttempts.length).toBeGreaterThanOrEqual(8);
    expect(
      await sql(
        'SELECT attempt_count, status, ops_case_id FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
        [`event-consumer:${C.completed}`, done.id],
      ),
    ).toEqual([{ attempt_count: 8, status: 'open', ops_case_id: null }]);
    note(
      'job C: the projection failed eight times and was recorded',
      'fixora-worker',
      C.completed,
      'exhausted',
    );
    // section 17: the completed repair stands; nothing in Service Execution changed; the event stays published
    expect(await workOrderTruth(jobC.workOrderId)).toBe(truth);
    expect(
      (
        await sql<{ state: string }>('SELECT state FROM service.work_orders WHERE id = $1', [
          jobC.workOrderId,
        ])
      )[0]?.state,
    ).toBe('COMPLETED');
    expect(
      (
        await sql<{ published: boolean }>(
          'SELECT published_at IS NOT NULL AS published FROM platform.outbox_events WHERE id = $1',
          [done.id],
        )
      )[0]?.published,
    ).toBe(true);
    expect(
      await sql('SELECT 1 FROM home.service_history_entries WHERE work_order_id = $1', [
        jobC.workOrderId,
      ]),
    ).toEqual([]);
    // the other consumers of the same event were not held back (each has its own marker)
    const otherConsumers = await sql<{ operation: string }>(
      "SELECT operation FROM platform.idempotency_records WHERE idempotency_key = $1 AND operation LIKE 'event-consumer:%' ORDER BY operation",
      [done.id],
    );
    expect(otherConsumers.map((r) => r.operation)).toEqual(
      OTHER_WORK_COMPLETED_CONSUMERS.map((name) => `event-consumer:${name}`),
    );
    // the homeowner still sees the earlier jobs, and the work order as completed
    const meanwhile = await history(owner);
    expect(entriesOf(meanwhile).map((e) => e.work_order_id)).not.toContain(jobC.workOrderId);
    const order = await step(
      'homeowner reads the work orders of the request',
      owner,
      'listWorkOrdersForServiceRequest',
      'GET',
      `/service-requests/${jobC.requestId}/work-orders`,
    );
    ok(order);
    expect(JSON.stringify(order.body)).toContain('COMPLETED');

    // the interim fallback (OD-W7-19 A): the failure is visible to the platform admin ...
    const failures = await step(
      'platform admin lists the open failures of the projection',
      admin,
      'listJobFailures',
      'GET',
      `/manage/job-failures?job_type=${encodeURIComponent(`event-consumer:${C.completed}`)}&status=open`,
    );
    ok(failures);
    const failure = (
      failures.data.job_failures as {
        job_id: string;
        entity_type: string;
        entity_id: string;
        attempt_count: number;
        status: string;
        last_error_code: string | null;
      }[]
    ).find((f) => f.job_id === done.id);
    expect(failure).toMatchObject({
      entity_type: 'WorkOrder',
      entity_id: jobC.workOrderId,
      attempt_count: 8,
      ops_case_id: null,
      status: 'open',
    });
    // ... and to no one else
    for (const who of [owner, technician, opsAgent] as const) {
      const refused = await step(
        `${who.name} lists the job failures`,
        who,
        'listJobFailures',
        'GET',
        '/manage/job-failures?status=open',
      );
      expect(refused.status, who.name).toBe(403);
    }
    // the cause is removed, then a person re-drives the one consumer through the audited route
    await sql('DROP TRIGGER vs008_forced_projection_failure ON home.service_history_entries');
    await sql('DROP FUNCTION home.vs008_forced_projection_failure()');
    note('job C: the cause removed (fault withdrawn)', 'platform admin', 'DROP TRIGGER', 'removed');
    const reason =
      'VS008: the history write failed; the cause is fixed, re-driving the projection.';
    for (const who of [owner, technician, opsAgent] as const) {
      const refused = await step(
        `${who.name} requests a redelivery`,
        who,
        'requestEventRedelivery',
        'POST',
        '/manage/event-redeliveries',
        { event_id: done.id, consumer: C.completed, reason },
      );
      expect(refused.status, who.name).toBe(403);
    }
    const asked = await step(
      'platform admin requests the redelivery',
      admin,
      'requestEventRedelivery',
      'POST',
      '/manage/event-redeliveries',
      { event_id: done.id, consumer: C.completed, reason },
    );
    ok(asked, 202);
    const redeliveryId = String(asked.data.redelivery_id);
    await until(
      'the redelivery to finish',
      async () =>
        (
          await sql<{ status: string }>(
            'SELECT status FROM platform.event_redeliveries WHERE id = $1',
            [redeliveryId],
          )
        )[0]?.status === 'DELIVERED',
      60_000,
    );
    const read = await step(
      'platform admin reads the redelivery',
      admin,
      'getEventRedelivery',
      'GET',
      `/manage/event-redeliveries/${redeliveryId}`,
    );
    ok(read);
    expect(read.data).toMatchObject({
      event_id: done.id,
      consumer: C.completed,
      status: 'DELIVERED',
      requested_by_user_id: admin.userId,
    });
    // the recorded manual resolution: the request's audit row names the person and the reason, and
    // the failure record is resolved
    expect(
      await sql(
        'SELECT actor_type, actor_id::text, reason FROM platform.audit_events WHERE action = $1 AND resource_id = $2',
        ['event.redelivery.request', redeliveryId],
      ),
    ).toEqual([{ actor_type: 'user', actor_id: admin.userId, reason }]);
    expect(
      (
        await sql<{ status: string }>(
          'SELECT status FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
          [`event-consumer:${C.completed}`, done.id],
        )
      ).map((r) => r.status),
    ).toEqual(['resolved']);
    note(
      'job C: the projection re-driven by a person and the failure resolved',
      'platform admin',
      'event-redelivery',
      'DELIVERED',
    );
    // the twin learned the job, and the work order never moved
    const after = await history(owner);
    const entry = entriesOf(after).find((e) => e.work_order_id === jobC.workOrderId);
    expect(entry?.findings.map((f) => f.finding_id)).toEqual([f1]);
    expect(await workOrderTruth(jobC.workOrderId)).toBe(truth);
    expect(
      entriesOf(after)
        .map((e) => e.work_order_id)
        .sort(),
    ).toEqual([jobA.workOrderId, jobB.workOrderId, jobC.workOrderId].sort());
    // detector control: the fingerprint tells a changed work order apart (a read-only probe cannot)
    await sql(
      "UPDATE service.work_orders SET updated_at = updated_at + interval '1 second' WHERE id = $1",
      [jobC.workOrderId],
    );
    expect(await workOrderTruth(jobC.workOrderId)).not.toBe(truth);
    // the control's edit undone, so the row the suite leaves is the one the service wrote
    await sql(
      "UPDATE service.work_orders SET updated_at = updated_at - interval '1 second' WHERE id = $1",
      [jobC.workOrderId],
    );
    expect(await workOrderTruth(jobC.workOrderId)).toBe(truth);
  }, 300_000);

  // =================================================================================================
  test('5. the equipment facts fail beyond their retries: a correction whose first part arrives too late is left for a person, asked too early stays open, and is learned once re-driven', async () => {
    scenario = '5 late predecessor';
    jobD = await startJob('job D');
    await w().stop();
    const p1 = await part(jobD, {
      description: 'Capacitor',
      equipment_id: unitD,
      serial_number: VALUES.firstSerialD,
    });
    const p2 = await part(jobD, {
      description: 'Capacitor',
      equipment_id: unitD,
      serial_number: VALUES.correctedSerialD,
      supersedes_installed_part_id: p1,
    });
    await complete(jobD);
    const truth = await workOrderTruth(jobD.workOrderId);
    const first = (await one(T.part, 'installed_part_id', p1)).id;
    const correction = (await one(T.part, 'installed_part_id', p2)).id;
    const done = (await one(T.completed, 'work_order_id', jobD.workOrderId)).id;
    // no fault is planted: the first part's event is only held back longer than the retries last
    expect(
      await sql(
        "UPDATE platform.outbox_events SET next_attempt_at = now() + interval '1 day' WHERE id = $1 AND published_at IS NULL RETURNING id",
        [first],
      ),
    ).toHaveLength(1);
    note('job D: the first part held back', 'fixture', 'outbox next_attempt_at', 'held');
    await w().start();
    await consumed(C.completed, done);
    await consumed(C.part, correction);
    await until(
      'the exhausted correction',
      async () => (await failureOf(C.facts, correction))?.status === 'open',
      60_000,
    );
    expect(await failureOf(C.facts, correction)).toEqual({
      status: 'open',
      attempt_count: 8,
      ops_case_id: null,
    });
    // the repair stands and the homeowner reads the visit; only the equipment is behind
    expect(await workOrderTruth(jobD.workOrderId)).toBe(truth);
    expect(JSON.parse(truth)).toMatchObject({ order: [{ state: 'COMPLETED' }] });
    expect(entriesOf(await history(owner)).map((e) => e.work_order_id)).toContain(jobD.workOrderId);
    expect(await factsOf(unitD, 'identifier.serial')).toEqual([]);

    // asked while the cause remains: FAILED, nothing learned, and the record stays with a person
    const early = await redrive(
      'platform admin re-drives the correction too early',
      C.facts,
      correction,
      'VS008: re-driving the correction before its first part arrived.',
    );
    expect(early.status).toBe('FAILED');
    expect((await failureOf(C.facts, correction))?.status).toBe('open');
    expect(await factsOf(unitD, 'identifier.serial')).toEqual([]);

    // the first part arrives, then a person re-drives the correction (the runbook's order)
    await sql('UPDATE platform.outbox_events SET next_attempt_at = now() WHERE id = $1', [first]);
    await consumed(C.facts, first);
    const reason = 'VS008: the first part has arrived, re-driving the correction.';
    const resolved = await redrive(
      'platform admin re-drives the correction',
      C.facts,
      correction,
      reason,
    );
    expect(resolved.status).toBe('DELIVERED');
    expect((await failureOf(C.facts, correction))?.status).toBe('resolved');
    expect(
      await sql(
        'SELECT actor_type, actor_id::text, reason FROM platform.audit_events WHERE action = $1 AND resource_id = $2',
        ['event.redelivery.request', resolved.id],
      ),
    ).toEqual([{ actor_type: 'user', actor_id: admin.userId, reason }]);
    // learned as in order; the technician, not the person who re-drove it, is the fact's actor
    const serials = await factsOf(unitD, 'identifier.serial');
    expect(
      serials.map((s) => [s.status, s.identifier, s.supersedes_fact_id, s.created_by_id]),
    ).toEqual([
      ['SUPERSEDED', VALUES.firstSerialD, null, technician.userId],
      ['TECHNICIAN_CONFIRMED', VALUES.correctedSerialD, serials[0]?.id, technician.userId],
    ]);
    expect(await workOrderTruth(jobD.workOrderId)).toBe(truth);
  }, 300_000);

  // =================================================================================================
  test('6. every fact the four jobs wrote carries source, actor, observed time and status, each equal to what the job recorded', async () => {
    scenario = '6 provenance of every fact';
    // the tables that can hold a job's record: a new one fails here until this test covers it
    const tables = await sql<{ table_name: string }>(
      "SELECT DISTINCT table_name::text FROM information_schema.columns WHERE table_schema = 'home' AND column_name IN ('work_order_id', 'service_request_id', 'source_event_id') ORDER BY 1",
    );
    expect(tables.map((t) => t.table_name)).toEqual([
      'installed_part_projections',
      'part_equipment_fact_records', // the consumer's ledger: no fact of its own
      'service_history_entries',
      'service_history_findings',
      'service_history_outcomes',
      'service_request_links',
    ]);
    // each record beside its authority: the row of the domain that recorded it, and its event
    const projections = [
      {
        kind: 'request',
        consumer: C.link,
        source: null, // a link of ids, not a statement about the home
        query: `SELECT h.*, NULL AS source_type, h.requested_at AS observed, r.requested_at AS truth
                  FROM home.service_request_links h
                  JOIN fulfillment.service_requests r ON r.id = h.service_request_id
                 WHERE h.service_request_id = $1`,
        key: 'requestId',
        counts: [1, 1, 1, 1],
      },
      {
        kind: 'visit',
        consumer: C.completed,
        source: 'TECHNICIAN_CONFIRMED',
        query: `SELECT h.*, h.completed_at AS observed, c.completed_at AS truth
                  FROM home.service_history_entries h
                  JOIN service.technician_completions c ON c.id = h.technician_completion_id
                 WHERE h.work_order_id = $1`,
        key: 'workOrderId',
        counts: [1, 1, 1, 1],
      },
      {
        kind: 'finding',
        consumer: C.finding,
        source: 'TECHNICIAN_CONFIRMED',
        query: `SELECT h.*, h.observed_at AS observed, f.observed_at AS truth
                  FROM home.service_history_findings h
                  JOIN service.technician_findings f ON f.id = h.finding_id
                 WHERE h.work_order_id = $1`,
        key: 'workOrderId',
        counts: [2, 2, 1, 0],
      },
      {
        kind: 'part',
        consumer: C.part,
        source: 'TECHNICIAN_CONFIRMED',
        query: `SELECT h.*, h.installed_at AS observed, p.installed_at AS truth
                  FROM home.installed_part_projections h
                  JOIN service.installed_parts p ON p.id = h.installed_part_id
                 WHERE h.work_order_id = $1`,
        key: 'workOrderId',
        counts: [2, 2, 0, 2],
      },
      {
        kind: 'outcome',
        consumer: C.outcome,
        source: null, // a staff record: its source is the event and its staff actor (test 1)
        query: `SELECT h.*, NULL AS source_type, h.recorded_at_source AS observed, o.recorded_at AS truth
                  FROM home.service_history_outcomes h
                  JOIN service.service_outcomes o ON o.id = h.service_outcome_id
                 WHERE h.work_order_id = $1`,
        key: 'workOrderId',
        counts: [1, 2, 0, 0],
      },
    ] as const;
    const actorOf = { request: owner.userId, outcome: outcomeStaff } as Record<string, string>;
    const jobs = [jobA, jobB, jobC, jobD];
    let checked = 0;
    for (const projection of projections) {
      for (const [n, job] of jobs.entries()) {
        const what = `${projection.kind} of ${job.label}`;
        const rows = await sql<Row>(projection.query, [job[projection.key]]);
        expect(rows, what).toHaveLength(projection.counts[n] ?? -1);
        for (const row of rows) {
          const [event] = await sql<Row>(
            'SELECT actor_type, actor_id::text FROM platform.outbox_events WHERE id = $1',
            [String(row.source_event_id)],
          );
          expect(row, what).toMatchObject({
            source_type: projection.source,
            actor_type: 'user',
            actor_id: actorOf[projection.kind] ?? technician.userId,
            recorded_by: systemActorId(projection.consumer),
          });
          expect(event, what).toEqual({ actor_type: row.actor_type, actor_id: row.actor_id });
          expect(row.observed, what).toEqual(row.truth);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(22);

    // the equipment facts: found by their source reference, so none can be missed by its attribute
    const facts = await sql<Row>(
      `SELECT p.source_reference, p.source_type, p.status AS asserted, p.created_by_type,
              p.created_by_id::text, p.observed_at, p.confidence, f.status, f.property_id::text, i.installed_at
         FROM home.fact_provenance p
         JOIN home.facts f ON f.id = p.fact_id
         LEFT JOIN home.part_equipment_fact_records r
           ON p.fact_id IN (r.manufacturer_fact_id, r.model_fact_id, r.serial_fact_id)
         LEFT JOIN service.installed_parts i ON i.id = r.installed_part_id
        WHERE p.source_reference = ANY($1::text[])
        ORDER BY p.seq`,
      [`{${jobs.map((job) => `work_order:${job.workOrderId}`).join(',')}}`],
    );
    const perJob = jobs.map(
      (job) => facts.filter((f) => f.source_reference === `work_order:${job.workOrderId}`).length,
    );
    expect(perJob).toEqual([3, 2, 0, 2]); // make, model, serial; a serial and its correction, twice
    for (const fact of facts) {
      expect(fact).toMatchObject({
        source_type: 'TECHNICIAN_CONFIRMED',
        asserted: 'TECHNICIAN_CONFIRMED',
        created_by_type: 'user',
        created_by_id: technician.userId,
        property_id: propertyId,
        confidence: null, // nothing computed (OD-W7-08 A)
      });
      expect(['TECHNICIAN_CONFIRMED', 'SUPERSEDED']).toContain(fact.status);
      expect(fact.installed_at).toBeInstanceOf(Date);
      expect(fact.observed_at).toEqual(fact.installed_at);
    }

    // what the homeowner reads: every record of every visit with its source and its status
    const entries = entriesOf(await history(owner));
    expect(entries.map((e) => e.work_order_id).sort()).toEqual(
      jobs.map((job) => job.workOrderId).sort(),
    );
    for (const entry of entries) {
      expect(entry.source_type).toBe('TECHNICIAN_CONFIRMED');
      for (const record of [...entry.findings, ...entry.installed_parts]) {
        expect(record.source_type).toBe('TECHNICIAN_CONFIRMED');
        expect(['CURRENT', 'SUPERSEDED']).toContain(record.status);
      }
      for (const record of entry.outcomes)
        expect(['CURRENT', 'SUPERSEDED']).toContain(record.status);
    }
    note(
      'every fact of the four jobs checked against its authority',
      'suite',
      'provenance sweep',
      `${String(checked)} records, ${String(facts.length)} equipment facts`,
    );
  }, 60_000);

  // =================================================================================================
  test('7. evidence: no make, model, serial, address or token in any worker output; the record is written', () => {
    scenario = '7 evidence';
    const output = w().text();
    for (const value of Object.values(VALUES)) expect(output).not.toContain(value);
    expect(output).not.toContain(ADDRESS.line1);
    const record = JSON.stringify(evidence);
    expect(record).not.toContain(ADDRESS.line1);
    for (const value of Object.values(VALUES)) expect(record).not.toContain(value);
    for (const who of [owner, member, technician, admin]) {
      const token = who.principal?.token;
      expect(token, who.name).toBeDefined();
      expect(output).not.toContain(token ?? 'never');
      expect(record).not.toContain(token ?? 'never');
    }
    const file = process.env.VS008_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    expect(evidence.length).toBeGreaterThan(40);
  });
});
