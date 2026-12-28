import {
  createDeclaredPolicies,
  incidentReasonsContextSchema,
  incidentReasonsPolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import { systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type DiagnosisActors,
  escalatedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  activeUser,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { admins, walk } from './test-support/risk-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';
import { VS_009_SUITES, sourcesProvedBy } from './test-support/vs-009-sources.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-VS-009, completion box 1: the confirmed sources `vs-009-operations-exceptions` does not run,
 * each from its real producer through the real outbox and a REAL `fixora-worker` to one case a
 * person works through the real Operations routes:
 *
 * - `SAFETY_ESCALATED`: the Diagnosis command the AI worker runs, on a case its owner submitted;
 * - `CAMPAIGN_RUN_FAILED`: a campaign two staff members built, approved and started through the Growth
 *   routes, which the worker's own audience job pauses because no audience source is connected;
 * - `INCIDENT_OPENED` (G-OPS-004-9): an incident a staff member recorded on a work order through the real
 *   route, under a reason list two other staff members approved;
 * - `WORK_STOPPED_UNFINISHED` (G-FUL-002-1 step 3): staff end a visit after the work has started, through
 *   the real route; Service Execution's own consumer in the worker finds the work order and announces it;
 * - `WORK_COMPLETED_IN_ENDED_VISIT`: the same, with a completion that commits right after the ending;
 * - `CREDENTIAL_EXPIRED`: a verified credential whose date passes, found by the worker's own scan.
 *
 * For each: one case with one signal and one OPS_CASE_CREATED under the producer's correlation id;
 * the same event delivered again as a new job and with the processed marker lost, nothing written; an
 * agent takes it; an action is refused and the owning record is unchanged; the case is resolved. The
 * credential's action is refused by Supply itself (REJECTED, seen in the case history). No kind of
 * manual action exists for a safety case, an incident or a campaign run, so the refusal there is Operations' own:
 * a proposal of a kind that is not declared is refused and writes nothing.
 *
 * Synthetic people and fixture values only. Needs `pnpm build` (the worker runs from
 * `apps/worker/dist/main.js`), `DATABASE_URL` for a dedicated test database and `REDIS_URL`.
 */
const M = '/manage/ops';
const G = '/manage/growth';
const REASON = 'VS009 fixture campaign for the FIX-VS-009 proof';
/** Long enough to submit, upload and verify the credential before its date passes. */
const CREDENTIAL_LIFETIME_MS = 25_000;
const EXPIRY_JOB = 'supply-credential-expiration-scan';
const AUDIENCE_JOB = 'growth-evaluate-campaign-audience';

const SOURCES = {
  SAFETY: {
    consumer: 'operations.safety-escalated',
    eventType: 'fixora.diagnosis_ai.safety_escalated',
    subjectType: 'DIAGNOSTIC_CASE',
    caseKind: 'SAFETY',
  },
  INCIDENT: {
    consumer: 'operations.incident-opened',
    eventType: 'fixora.trust_risk.incident_opened',
    subjectType: 'INCIDENT',
    // no queue of its own: the closest approved one
    caseKind: 'SAFETY',
  },
  STOPPED: {
    consumer: 'operations.work-stopped-unfinished',
    eventType: 'fixora.service_execution.work_stopped_unfinished',
    subjectType: 'WORK_ORDER',
    caseKind: 'SERVICE_RECOVERY',
  },
  COMPLETED: {
    consumer: 'operations.work-completed-in-ended-visit',
    eventType: 'fixora.service_execution.work_completed_in_ended_visit',
    subjectType: 'WORK_ORDER',
    caseKind: 'SERVICE_RECOVERY',
  },
  CAMPAIGN: {
    consumer: 'operations.campaign-run-failed',
    eventType: 'fixora.growth.campaign_run_failed',
    subjectType: 'CAMPAIGN_RUN',
    caseKind: 'CAMPAIGN',
  },
  CREDENTIAL: {
    consumer: 'operations.credential-expired',
    eventType: 'fixora.marketplace_supply.credential_expired',
    subjectType: 'TECHNICIAN',
    caseKind: 'CREDENTIAL',
  },
} as const;
type Kind = keyof typeof SOURCES;

interface CaseView {
  id: string;
  case_kind: string;
  subject_type: string;
  subject_id: string;
  state: string;
  version: number;
}
interface ActionView {
  id: string;
  state: string;
  version: number;
  outcome_code: string | null;
}
interface CampaignView {
  id: string;
  version: number;
  state: string;
  versions: { id: string }[];
  runs: { id: string }[];
}

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

describe('FIX-VS-009: safety, stopped work, campaign and expired-credential failures reach a person once', () => {
  let api: IdentityApi | undefined;
  const worker: WorkerProcess = createWorkerProcess({
    databaseUrl: testDatabaseUrl(),
    redisUrl: redisUrl(),
  });
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let diagnosis: DiagnosisActors;
  let company: Company;
  let agent: Person;
  let drafter: Person;
  let approver: Person;
  let technicianId = '';
  let credential = { id: '', version: 0 };
  /** The legs each source completed: a source counts as proved only with all of them. */
  const LEGS = ['one case', 'duplicates', 'refused action', 'resolved'] as const;
  const completed = new Map<Kind, Set<(typeof LEGS)[number]>>();
  const complete = (kind: Kind, leg: (typeof LEGS)[number]): void => {
    completed.set(kind, (completed.get(kind) ?? new Set()).add(leg));
  };

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
  const until = async (what: string, check: () => Promise<boolean>, ms = 30_000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const ok = (r: CallResult, status = 200): CallResult => {
    expect([r.status, r.code], JSON.stringify(r.body)).toEqual([status, undefined]);
    return r;
  };

  /** Removes the run's BullMQ keys, so a republished event is a new job. */
  async function forgetJobs(): Promise<void> {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  }

  /** The worker runs every scheduled job once at start, so a restart asks for a run of `job` now. */
  async function restartAndRun(job: string): Promise<void> {
    if (worker.running) await worker.stop();
    const from = worker.lines.length;
    await worker.start();
    await worker.waitFor(
      (l) =>
        worker.lines.indexOf(l) >= from && l.message === 'scheduled job finished' && l.job === job,
      `a run of ${job}`,
      60_000,
    );
  }
  const consumerLine = (consumer: string, eventId: string, from = 0) =>
    worker.waitFor(
      (l) =>
        worker.lines.indexOf(l) >= from &&
        l.message === 'event consumer' &&
        l.consumer === consumer &&
        l.event_id === eventId,
      `${consumer} to see ${eventId}`,
      30_000,
    );
  /** The same outbox row sent again as a new job (and, when `markerLost`, with no processed marker). */
  async function redeliver(kind: Kind, eventId: string, markerLost: boolean): Promise<unknown> {
    const { consumer } = SOURCES[kind];
    await worker.stop();
    await forgetJobs();
    if (markerLost) {
      expect(
        await sql(
          'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
          [`event-consumer:${consumer}`, eventId],
        ),
      ).toHaveLength(1);
    }
    await sql(
      'UPDATE platform.outbox_events SET published_at = NULL, next_attempt_at = NULL WHERE id = $1',
      [eventId],
    );
    const from = worker.lines.length;
    await worker.start();
    return (await consumerLine(consumer, eventId, from)).outcome;
  }

  /** Every row Operations holds about a subject: the case, signals, actions, notes, trail, events. */
  async function operationsRows(subjectId: string): Promise<string> {
    const ofCase = `(SELECT id FROM operations.ops_cases WHERE subject_id = '${subjectId}')`;
    const count = (table: string) =>
      sql(`SELECT count(*)::int AS n FROM operations.${table} WHERE ops_case_id IN ${ofCase}`);
    return JSON.stringify([
      await sql('SELECT id, state, version FROM operations.ops_cases WHERE subject_id = $1', [
        subjectId,
      ]),
      await count('ops_case_signals'),
      await count('manual_actions'),
      await count('internal_notes'),
      await count('ops_assignments'),
      await sql(
        `SELECT count(*)::int AS n FROM platform.audit_events
          WHERE resource_id IN (SELECT id::text FROM operations.ops_cases WHERE subject_id = $1)
            AND action <> 'operations.case.viewed'`,
        [subjectId],
      ),
      await sql(
        `SELECT count(*)::int AS n FROM platform.outbox_events
          WHERE event_type LIKE 'fixora.operations.%' AND aggregate_id IN ${ofCase}`,
      ),
    ]);
  }

  /** One case about the subject, from one event of its producer, in the queue of its kind. */
  async function oneCase(
    kind: Kind,
    subjectId: string,
    eventAggregateId: string,
  ): Promise<{ eventId: string; found: CaseView }> {
    const source = SOURCES[kind];
    const events = await sql<{ id: string; correlation_id: string }>(
      'SELECT id::text, correlation_id::text FROM platform.outbox_events WHERE event_type = $1 AND aggregate_id = $2',
      [source.eventType, eventAggregateId],
    );
    expect(events, `${kind}: one event from its producer`).toHaveLength(1);
    const [event] = events;
    if (event === undefined) throw new Error('no event');
    expect((await consumerLine(source.consumer, event.id)).outcome).toBe('applied');
    const queues = ok(await world.get(agent, 'listOpsQueues', `${M}/queues`)).data.queues as {
      id: string;
      queue_key: string;
    }[];
    const queue = queues.find((q) => q.queue_key === source.caseKind);
    if (queue === undefined) throw new Error(`no ${source.caseKind} queue`);
    const listed = ok(
      await world.get(agent, 'listOpsQueueCases', `${M}/queues/${queue.id}/cases?limit=100`),
    ).data.cases as CaseView[];
    const about = listed.filter((c) => c.subject_id === subjectId);
    expect(about, `${kind}: one case in its queue`).toHaveLength(1);
    const [found] = about;
    if (found === undefined) throw new Error('no case');
    expect(found).toMatchObject({
      case_kind: source.caseKind,
      subject_type: source.subjectType,
      state: 'OPEN',
    });
    expect(
      await sql(
        'SELECT event_id::text, effect FROM operations.ops_case_signals WHERE ops_case_id = $1',
        [found.id],
      ),
    ).toEqual([{ event_id: event.id, effect: 'OPENED' }]);
    // the case was opened by the intake's own system actor, under the producer's correlation id
    expect(
      await sql(
        `SELECT actor_id::text, correlation_id::text FROM platform.outbox_events
          WHERE event_type = 'fixora.operations.ops_case_created' AND aggregate_id = $1`,
        [found.id],
      ),
    ).toEqual([{ actor_id: systemActorId(source.consumer), correlation_id: event.correlation_id }]);
    complete(kind, 'one case');
    return { eventId: event.id, found };
  }

  async function deliveredTwice(kind: Kind, eventId: string, subjectId: string): Promise<void> {
    const before = await operationsRows(subjectId);
    expect(await redeliver(kind, eventId, false)).toBe('duplicate');
    expect(await operationsRows(subjectId)).toBe(before);
    // the marker lost: the handler runs again and the case's own signal key holds
    expect(await redeliver(kind, eventId, true)).toBe('skipped');
    expect(await operationsRows(subjectId)).toBe(before);
    complete(kind, 'duplicates');
  }

  async function take(found: CaseView): Promise<void> {
    const taken = ok(
      await world.post(agent, 'assignOpsCase', `${M}/cases/${found.id}/assignment`, {
        expected_version: found.version,
        assignee_user_id: agent.userId,
      }),
    ).data.case as CaseView;
    expect(taken.state).toBe('ASSIGNED');
    found.version = taken.version;
  }

  /** No kind is declared for this subject: the proposal is refused; neither side is written. */
  async function undeclaredKindRefused(
    kind: Kind,
    found: CaseView,
    actionKind: string,
    owningRecord: () => Promise<string>,
  ): Promise<void> {
    const owning = await owningRecord();
    const operations = await operationsRows(found.subject_id);
    const refused = await world.post(
      agent,
      'proposeOpsManualAction',
      `${M}/cases/${found.id}/manual-actions`,
      {
        action_kind: actionKind,
        target_type: found.subject_type,
        target_id: found.subject_id,
        reason_code: 'VS009_FIXTURE',
        expected_version: found.version,
      },
    );
    expect([refused.status, refused.code], JSON.stringify(refused.body)).toEqual([
      400,
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    ]);
    expect(await owningRecord()).toBe(owning);
    expect(await operationsRows(found.subject_id)).toBe(operations);
    complete(kind, 'refused action');
  }

  /** The person writes what was done and resolves the case; the owning record does not move. */
  async function resolve(
    kind: Kind,
    found: CaseView,
    owningRecord: () => Promise<string>,
  ): Promise<void> {
    const owning = await owningRecord();
    const noted = ok(
      await world.post(agent, 'addOpsCaseNote', `${M}/cases/${found.id}/notes`, {
        expected_version: found.version,
        body_text: 'VS009 fixture note: followed up with the owning team.',
      }),
    ).data.case as CaseView;
    const resolved = ok(
      await world.post(agent, 'resolveOpsCase', `${M}/cases/${found.id}/resolution`, {
        expected_version: noted.version,
      }),
    ).data.case as CaseView;
    expect(resolved.state).toBe('RESOLVED');
    expect(await owningRecord()).toBe(owning);
    complete(kind, 'resolved');
  }

  /** The rows of one record and what it published and left in the audit trail. */
  async function recordRows(tables: readonly string[], ids: readonly string[]): Promise<string> {
    const list = `{${ids.join(',')}}`;
    const rows = [];
    for (const table of tables)
      rows.push(
        await sql(
          `SELECT t::text AS row FROM ${table} t WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
          [list],
        ),
      );
    rows.push(
      await sql(
        'SELECT id FROM platform.outbox_events WHERE aggregate_id = ANY($1::uuid[]) ORDER BY id',
        [list],
      ),
      await sql(
        'SELECT audit_id::text FROM platform.audit_events WHERE resource_id = ANY($1::text[]) ORDER BY audit_id',
        [list],
      ),
    );
    return JSON.stringify(rows);
  }

  beforeAll(async () => {
    await forgetJobs();
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: 3_600_000,
      declared: createDeclaredPolicies([
        { definition: incidentReasonsPolicy, contextSchema: incidentReasonsContextSchema },
      ]),
    });
    world = new SupplyWorld(a());
    await world.start();
    diagnosis = await setUpDiagnosisActors(a());
    agent = await activeUser(a());
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = 'ops_agent'",
      [agent.userId],
    );
    drafter = world.reviewer;
    approver = await world.staffUser();
    company = await world.company();
    technicianId = (await world.technicianAt(company, 'PROFILE_STARTED', { person: company.tech }))
      .id;
  }, 120_000);

  afterAll(async () => {
    try {
      await worker.stop();
    } finally {
      await api?.close();
      await forgetJobs();
    }
  });

  test('SAFETY_ESCALATED from Diagnosis: one case, duplicates change nothing, no action kind exists, resolved', async () => {
    const escalated = await escalatedCase(a(), diagnosis);
    await worker.start();
    const { eventId, found } = await oneCase('SAFETY', escalated.caseId, escalated.caseId);
    await deliveredTwice('SAFETY', eventId, escalated.caseId);
    await take(found);
    const record = () =>
      recordRows(
        ['diagnosis.diagnostic_cases', 'diagnosis.human_reviews'],
        [escalated.caseId, escalated.reviewId],
      );
    await undeclaredKindRefused('SAFETY', found, 'SAFETY_ESCALATION_CLEAR', record);
    await resolve('SAFETY', found, record);
  }, 180_000);

  test('INCIDENT_OPENED from the staff route: one SAFETY case about the incident, duplicates change nothing, no action kind exists, resolved', async () => {
    // a fixture reason list, written by one staff member and approved by another through the routes
    const reason = 'VS009_FIXTURE_REASON';
    admins(a(), [drafter.principal, approver.principal]);
    try {
      await walk(a(), drafter.principal, approver.principal, incidentReasonsPolicy.name, {
        body: { scope: {}, values: { reasonCodes: [reason] } },
      });
    } finally {
      a().authorizer.useReal();
    }
    const [job] = await sql<{ id: string }>(
      'INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id) VALUES (gen_random_uuid(), gen_random_uuid(), $1) RETURNING id::text',
      [technicianId],
    );
    const workOrderId = job?.id ?? '';
    const recorded = ok(
      await world.post(drafter, 'openIncident', '/manage/incidents', {
        work_order_id: workOrderId,
        reason_code: reason,
        occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
      }),
      201,
    );
    const incidentId = recorded.data.incident_id as string;
    if (!worker.running) await worker.start();
    const { eventId, found } = await oneCase('INCIDENT', incidentId, incidentId);
    // the case names the incident and nothing of it: not the job and not the reason
    const stored = JSON.stringify(
      await sql(
        `SELECT c::text AS c, s::text AS s FROM operations.ops_cases c
          JOIN operations.ops_case_signals s ON s.ops_case_id = c.id WHERE c.id = $1`,
        [found.id],
      ),
    );
    expect(stored).toContain(incidentId);
    expect(stored).not.toContain(workOrderId);
    expect(stored).not.toContain(reason);
    await deliveredTwice('INCIDENT', eventId, incidentId);
    await take(found);
    const record = () =>
      recordRows(['risk.incidents', 'service.work_orders'], [incidentId, workOrderId]);
    await undeclaredKindRefused('INCIDENT', found, 'INCIDENT_CLOSE', record);
    await resolve('INCIDENT', found, record);
  }, 180_000);

  /** An ARRIVED visit whose work has started, with rows of its own. */
  async function startedVisit(): Promise<{ request: string; workOrderId: string }> {
    const [ids] = await sql<{ request: string; candidate: string; assignment: string }>(
      'SELECT gen_random_uuid()::text AS request, gen_random_uuid()::text AS candidate, gen_random_uuid()::text AS assignment',
    );
    if (ids === undefined) throw new Error('no ids');
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'PLUMBING', '77406', 'SCHEDULED')`,
      [ids.request],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [ids.candidate, ids.request, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [ids.assignment, ids.candidate, ids.request, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'ARRIVED', now(), now() + interval '2 hours', now(), now())`,
      [ids.request, ids.assignment, technicianId],
    );
    const [job] = await sql<{ id: string; work_start: string }>(
      `INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id, state)
       VALUES ($1, $2, $3, 'IN_PROGRESS') RETURNING id::text, work_start`,
      [ids.request, ids.assignment, technicianId],
    );
    expect(job?.work_start).toBe('STARTED');
    const workOrderId = job?.id ?? '';
    return { request: ids.request, workOrderId };
  }
  const endVisit = async (request: string, nextStep: 'REPLACE' | 'CLOSE'): Promise<void> => {
    ok(
      await world.post(
        drafter,
        'endVisitUnderWay',
        `/manage/service-requests/${request}/end-visit`,
        {
          expected_version: 1,
          next_step: nextStep,
          reason_code: 'SAFETY_CONCERN',
          work_started_seen: true,
        },
      ),
    );
  };

  test('WORK_STOPPED_UNFINISHED after staff ended a visit whose work had started: one case about the work order, duplicates change nothing, no action kind exists, resolved', async () => {
    const { request, workOrderId } = await startedVisit();
    await endVisit(request, 'CLOSE');
    if (!worker.running) await worker.start();
    await until(
      'Service Execution to announce it',
      async () =>
        (
          await sql('SELECT 1 FROM platform.outbox_events WHERE event_type = $1', [
            SOURCES.STOPPED.eventType,
          ])
        ).length > 0,
    );
    const { eventId, found } = await oneCase('STOPPED', workOrderId, workOrderId);
    await deliveredTwice('STOPPED', eventId, workOrderId);
    await take(found);
    const record = () =>
      recordRows(['service.work_orders', 'fulfillment.service_requests'], [workOrderId, request]);
    await undeclaredKindRefused('STOPPED', found, 'WORK_ORDER_CLOSE', record);
    await resolve('STOPPED', found, record);
  }, 180_000);

  test('WORK_COMPLETED_IN_ENDED_VISIT, a completion that commits right after staff ended the visit: one case that says so, duplicates change nothing, no action kind exists, resolved', async () => {
    const { request, workOrderId } = await startedVisit();
    // the worker looks after both writes: a completion still open when it looks is "unfinished" to it
    if (worker.running) await worker.stop();
    let release = (): void => undefined;
    const held = new Promise<void>((done) => (release = done));
    let written = (): void => undefined;
    const wrote = new Promise<void>((done) => (written = done));
    // the row only: the real completion is held at the same point in Service Execution's own suite
    const completing = a().database.transaction(async (tx) => {
      await tx.query("UPDATE service.work_orders SET state = 'COMPLETED' WHERE id = $1", [
        workOrderId,
      ]);
      written();
      await held;
    });
    await wrote;
    try {
      await endVisit(request, 'REPLACE');
    } finally {
      release();
      await completing;
    }
    if (!worker.running) await worker.start();
    await until(
      'Service Execution to announce it',
      async () =>
        (
          await sql('SELECT 1 FROM platform.outbox_events WHERE event_type = $1', [
            SOURCES.COMPLETED.eventType,
          ])
        ).length > 0,
    );
    const { eventId, found } = await oneCase('COMPLETED', workOrderId, workOrderId);
    await deliveredTwice('COMPLETED', eventId, workOrderId);
    await take(found);
    const record = () =>
      recordRows(['service.work_orders', 'fulfillment.service_requests'], [workOrderId, request]);
    await undeclaredKindRefused('COMPLETED', found, 'WORK_ORDER_CLOSE', record);
    await resolve('COMPLETED', found, record);
  }, 180_000);

  test('CAMPAIGN_RUN_FAILED from the worker audience job: one case about the run, duplicates change nothing, no action kind exists, resolved', async () => {
    // the seeded region, covered and open, through the geography routes
    const regions = (
      ok(await world.get(drafter, 'listMarkets', '/manage/markets')).data.markets as {
        service_regions: {
          service_region_id: string;
          version: number;
          status: string;
          postal_codes: string[];
        }[];
      }[]
    ).flatMap((m) => m.service_regions);
    const [region] = regions;
    if (region === undefined) throw new Error('no seeded region');
    const at = `/manage/service-regions/${region.service_region_id}`;
    const covered = ok(
      await world.post(drafter, 'updateServiceRegionCoverage', `${at}/coverage`, {
        expected_version: region.version,
        postal_codes: [...new Set([...region.postal_codes, ADDRESS.postal_code])],
      }),
    );
    if (region.status !== 'OPEN')
      ok(
        await world.post(drafter, 'openServiceRegion', `${at}/open`, {
          expected_version: covered.data.version,
        }),
      );
    ok(
      await world.post(
        drafter,
        'createMessageTemplateVersion',
        '/manage/message-template-versions',
        {
          template_key: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER',
          channel: 'IN_APP',
          subject: 'A seasonal reminder',
          body: 'VS009 fixture wording: a seasonal maintenance reminder.',
        },
      ),
      201,
    );
    // one person drafts and validates, a second person approves and starts
    const audience = ok(
      await world.post(drafter, 'createSegment', `${G}/segments`, {
        audience_display_name: 'VS009 fixture audience',
        attribute: 'COMMUNICATION_PREFERENCE',
        attribute_value: 'IN_APP',
        reason: REASON,
      }),
      201,
    ).data.audience_definition_id;
    ok(
      await world.post(drafter, 'createSegment', `${G}/segments`, {
        audience_definition_id: audience,
        attribute: 'OPEN_SERVICE_REGION',
        attribute_value: region.service_region_id,
        reason: REASON,
      }),
      201,
    );
    let campaign = ok(
      await world.post(drafter, 'createCampaign', `${G}/campaigns`, {
        campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
        display_name: 'VS009 fixture campaign',
        reason: REASON,
      }),
      201,
    ).data as unknown as CampaignView;
    const step = async (
      who: Person,
      operationId: string,
      path: string,
      body: Record<string, unknown>,
      status = 200,
    ): Promise<void> => {
      campaign = ok(
        await world.post(who, operationId, `${G}/campaigns/${campaign.id}/${path}`, {
          ...body,
          expected_version: campaign.version,
          reason: REASON,
        }),
        status,
      ).data as unknown as CampaignView;
    };
    await step(
      drafter,
      'createCampaignVersion',
      'versions',
      { audience_definition_id: audience },
      201,
    );
    const version = { campaign_version_id: campaign.versions[0]?.id };
    await step(drafter, 'validateCampaign', 'validation', version);
    await step(approver, 'scheduleCampaign', 'schedule', {
      ...version,
      scheduled_for: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    await step(approver, 'startCampaignRun', 'run', {});
    const runId = campaign.runs[0]?.id ?? '';

    // no audience source is connected in the worker: its own job pauses the run and says so
    await restartAndRun(AUDIENCE_JOB);
    await until(
      'the campaign to be paused',
      async () =>
        (
          await sql<{ state: string }>('SELECT state FROM growth.campaigns WHERE id = $1', [
            campaign.id,
          ])
        )[0]?.state === 'PAUSED',
    );
    const published = await sql<{ aggregate_id: string }>(
      "SELECT aggregate_id::text FROM platform.outbox_events WHERE event_type = $1 AND payload_json->>'campaign_run_id' = $2",
      [SOURCES.CAMPAIGN.eventType, runId],
    );
    expect(published).toHaveLength(1);
    const { eventId, found } = await oneCase('CAMPAIGN', runId, published[0]?.aggregate_id ?? '');
    await deliveredTwice('CAMPAIGN', eventId, runId);
    await take(found);
    const record = () =>
      recordRows(['growth.campaigns', 'growth.campaign_runs'], [campaign.id, runId]);
    await undeclaredKindRefused('CAMPAIGN', found, 'CAMPAIGN_RUN_RESUME', record);
    await resolve('CAMPAIGN', found, record);
  }, 180_000);

  test('CREDENTIAL_EXPIRED from the worker scan: one case about the technician, duplicates change nothing, Supply refuses to verify the expired credential, resolved', async () => {
    const expiresAt = new Date(Date.now() + CREDENTIAL_LIFETIME_MS).toISOString();
    credential = await world.verifiedCredential(
      company,
      technicianId,
      'FIXTURE_CODE_BETA',
      expiresAt,
    );
    await until(
      'the credential date to pass',
      () => Promise.resolve(Date.now() > Date.parse(expiresAt) + 1_000),
      CREDENTIAL_LIFETIME_MS + 5_000,
    );
    await restartAndRun(EXPIRY_JOB);
    const status = async () =>
      (
        await sql<{ status: string; version: number }>(
          'SELECT status, version FROM supply.credentials WHERE id = $1',
          [credential.id],
        )
      )[0];
    await until('the credential to expire', async () => (await status())?.status === 'EXPIRED');
    const { eventId, found } = await oneCase('CREDENTIAL', technicianId, credential.id);
    await deliveredTwice('CREDENTIAL', eventId, technicianId);
    await take(found);

    // a person decides to verify it all the same: Supply refuses, and the case says so
    const record = () => world.fingerprint({ credentials: [credential.id] });
    const before = await record();
    const proposed = ok(
      await world.post(agent, 'proposeOpsManualAction', `${M}/cases/${found.id}/manual-actions`, {
        action_kind: 'CREDENTIAL_VERIFY',
        target_type: 'CREDENTIAL',
        target_id: credential.id,
        reason_code: 'EVIDENCE_REVIEWED',
        input: { credential_version: (await status())?.version },
        expected_version: found.version,
      }),
      201,
    );
    found.version = (proposed.data.case as CaseView).version;
    const action = proposed.data.manual_action as ActionView;
    const authorized = ok(
      await world.post(
        agent,
        'authorizeOpsManualAction',
        `${M}/manual-actions/${action.id}/authorization`,
        { expected_version: action.version },
      ),
    ).data.manual_action as ActionView;
    ok(
      await world.post(
        agent,
        'executeOpsManualAction',
        `${M}/manual-actions/${action.id}/execution`,
        { expected_version: authorized.version },
      ),
      202,
    );
    const history = async () =>
      ok(await world.get(agent, 'getOpsCaseManualActions', `${M}/cases/${found.id}/manual-actions`))
        .data.manual_actions as ActionView[];
    await until('Supply to answer', async () => (await history())[0]?.state !== 'EXECUTING');
    expect(await history()).toEqual([
      expect.objectContaining({
        id: action.id,
        state: 'REJECTED',
        outcome_code: 'SUPPLY_INVALID_STATE_TRANSITION',
      }),
    ]);
    expect(await record()).toBe(before);
    complete('CREDENTIAL', 'refused action');
    await resolve('CREDENTIAL', found, record);
  }, 240_000);

  test('the sources taken through every leg here are the ones the table names for this suite', () => {
    const proved = [...completed]
      .filter(([, legs]) => LEGS.every((leg) => legs.has(leg)))
      .map(([kind]) => SOURCES[kind].consumer);
    expect(proved.sort()).toEqual(sourcesProvedBy(VS_009_SUITES.others));
  });
});
