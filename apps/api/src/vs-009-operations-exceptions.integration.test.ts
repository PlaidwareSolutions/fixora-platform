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
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  requestLines,
  sessionAs,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { type Company, SupplyWorld } from './test-support/supply-world.js';
import { VS_009_SUITES, sourcesProvedBy } from './test-support/vs-009-sources.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-VS-009 Part 1, steps 1a and 1b (plan `docs/implementation/FIX-VS-009-plan.md`, sections 3 and 6): the
 * server-side proof that a failure in another domain reaches a person in Operations, once, and that
 * a manual action the owning domain refuses (or that never answers) leaves the owning record as it
 * was and is visible on the case.
 *
 * Three confirmed sources from their producers (plan D-2): `MANUAL_DISPATCH_REQUIRED` from the staff
 * matching route on a request no technician covers; `CREDENTIAL_REJECTED` from the Supply staff
 * routes (an `ops_agent`, not the submitter, starts the verification and rejects it);
 * `NOTIFICATION_FAILED` with `escalate` from the FIX-VS-010 test 4 path (the channel stand-in, then
 * the worker's `RetryDelivery`). Over the real HTTP pipeline, the real Customer & Identity
 * `Authorizer`, the real Fulfillment, Supply, Engagement and Operations applications and the real
 * manual-action ports, the real outbox and a REAL `fixora-worker` process (its built entry point)
 * over a real PostgreSQL and Redis: its dispatcher, BullMQ, consumer runner and the Operations case
 * intake. Then the hostile paths: redelivery (a new job; the processed marker lost), a second failure
 * of the same subject, a takeover Fulfillment refuses, a takeover port that never answers, and the
 * actors who must not reach the cases. Step 1b (D-8, D-9, after FIX-OPS-006): a credential decision
 * proposed on a version the credential has since left is Supply's refusal; each case is resolved by
 * the ops agent, the dispatch and credential cases through a manual action with recorded input run
 * by the owning command (`DISPATCH_ASSIGN`, `CREDENTIAL_VERIFY`), the notification-failure case with
 * a note and no action (G-OPS-006-1: no re-send kind).
 *
 * Fixture data only: policy versions authored through Trust & Risk's own commands by two staff
 * members, opaque codes, the fixture ZIP and address, synthetic people. Needs `pnpm build` (the
 * worker runs from `apps/worker/dist/main.js`), `DATABASE_URL` for a dedicated test database and
 * `REDIS_URL`.
 */

const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const ZIP_COVERED = ADDRESS.postal_code; // a fixture ZIP in the home region, covered by no contractor
const DAY = 86_400_000;
const WORDING = 'VS009 fixture wording: you have an update in Fixora.';
const M = '/manage/ops';
const SEND_JOB = 'engagement-send-notification';
const RETRY_JOB = 'engagement-retry-delivery';
const SENDER = { type: 'system' as const, id: systemActorId('engagement.send-notification') };
/** A short port timeout (plan D-7) that a real takeover refusal still answers well within. */
const PORT_TIMEOUT_MS = 5_000;
const RECONCILE = 'operations manual action awaits reconciliation';
/** One reason of Fulfillment's `STAFF_TAKEOVER_REASONS` (founder round 34 item 4). */
const TAKEOVER_REASON = 'TECHNICIAN_UNAVAILABLE';
const EVENT = {
  MANUAL_DISPATCH_REQUIRED: 'fixora.marketplace_fulfillment.manual_dispatch_required',
  CREDENTIAL_REJECTED: 'fixora.marketplace_supply.credential_rejected',
  NOTIFICATION_FAILED: 'fixora.engagement.notification_failed',
  OPS_CASE_CREATED: 'fixora.operations.ops_case_created',
  DIAGNOSTIC_RESULT_READY: 'fixora.diagnosis_ai.diagnostic_result_ready',
} as const;
const CONSUMER = {
  DISPATCH: 'operations.manual-dispatch-required',
  CREDENTIAL: 'operations.credential-rejected',
  NOTIFICATION_FAILURE: 'operations.notification-failed',
} as const;
type Kind = keyof typeof CONSUMER;
const KINDS: readonly Kind[] = ['DISPATCH', 'CREDENTIAL', 'NOTIFICATION_FAILURE'];
/** A sign-in older than the 15 minutes a power action needs, within the 8-hour staff session. */
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
  },
} as const;

/**
 * FIX-VS-005 8a: the events each successful hop leaves under its correlation id, by its actor. Every
 * hop of an operation listed here leaves exactly these; every other hop leaves none.
 */
const EVENTS_OF_OPERATION: Readonly<Record<string, readonly string[]>> = {
  createServiceRequest: ['fixora.marketplace_fulfillment.service_requested'],
  startMatching: ['fixora.marketplace_fulfillment.matching_started'],
  generateMatchCandidates: [EVENT.MANUAL_DISPATCH_REQUIRED],
  submitTechnicianCredential: ['fixora.marketplace_supply.credential_submitted'],
  rejectCredential: [EVENT.CREDENTIAL_REJECTED],
  assignOpsCase: ['fixora.operations.ops_case_assigned'],
  // FIX-OPS-004 Part C: a proposal publishes MANUAL_ACTION_PROPOSED in its own transaction
  proposeOpsManualAction: ['fixora.operations.manual_action_proposed'],
  resolveOpsCase: ['fixora.operations.ops_case_resolved'],
  setContractorServiceZones: ['fixora.marketplace_supply.service_zone_changed'],
  setMyAvailability: ['fixora.marketplace_supply.technician_availability_changed'],
};
/** The execute calls whose owning command succeeded (the after-commit step, under the call's correlation). */
const EVENTS_OF_STEP: Readonly<Record<string, readonly string[]>> = {
  'ops agent executes DISPATCH_ASSIGN (resolution)': [
    'fixora.marketplace_fulfillment.technician_assigned',
  ],
  'ops agent executes CREDENTIAL_VERIFY (resolution)': [
    'fixora.marketplace_supply.credential_verified',
  ],
};

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

/** One recorded step of the proof (plan D-12, the FIX-VS-005 D-10 shape). */
interface Evidence {
  readonly n: number;
  readonly scenario: string;
  readonly step: string;
  readonly actor: string;
  readonly operation: string;
  readonly status: number | null;
  readonly code: string | null;
  readonly outcome: string;
  readonly at: string;
  /** The correlation id of the hop: it leads to the request log line, the audit and outbox rows. */
  readonly correlation_id: string | null;
  readonly actor_user_id: string | null;
}

interface Who {
  readonly principal: Principal | undefined;
  readonly name: string;
  readonly userId?: string;
}

interface CaseView {
  id: string;
  case_kind: string;
  subject_type: string;
  subject_id: string;
  state: string;
  version: number;
  ops_queue_id: string | null;
}

interface ActionView {
  id: string;
  state: string;
  version: number;
  outcome_code: string | null;
  action_kind: string;
  target_id: string;
}

describe('FIX-VS-009 part 1: operations exception intake, refused, timed-out and resolving actions (server side)', () => {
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
  let diagnosis: DiagnosisActors;
  let company: Company;
  let owner: Who & { userId: string; principal: Principal };
  let opsAgent: Who & { userId: string; principal: Principal };
  /** A staff member holding the case and manual-action keys but no owning key (plan D-10, item 4 of the review). */
  let keysOnly: Who & { userId: string; principal: Principal };
  let platformAdmin: Who & { userId: string };
  let technicianWho: Who & { userId: string };
  let contractorAdmin: Who & { userId: string };
  let bookingCaseId = '';
  const evidence: Evidence[] = [];
  let scenario = 'setup';

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);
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
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  // ---- evidence ------------------------------------------------------------------------------
  function note(
    step: string,
    actor: string,
    operation: string,
    outcome: string,
    correlationId: string | null = null,
  ): void {
    evidence.push({
      n: evidence.length + 1,
      scenario,
      step,
      actor,
      operation,
      status: null,
      code: null,
      outcome,
      at: new Date().toISOString(),
      correlation_id: correlationId,
      actor_user_id: null,
    });
  }

  /** A call by a named actor through its own session, recorded as one step of the proof. */
  async function act(
    step: string,
    who: Who,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    outcome?: (result: CallResult) => string,
  ): Promise<CallResult> {
    const result = await a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who.principal === undefined ? {} : { principal: who.principal }),
      ...(method === 'POST' ? { body: body ?? {} } : {}),
    });
    evidence.push({
      n: evidence.length + 1,
      scenario,
      step,
      actor: who.name,
      operation: operationId,
      status: result.status,
      code: result.code ?? null,
      outcome:
        outcome?.(result) ??
        (result.status < 300 ? 'ok' : `refused ${String(result.code ?? result.status)}`),
      at: new Date().toISOString(),
      correlation_id:
        (result.body.meta as { correlation_id?: string } | undefined)?.correlation_id ??
        result.headers.get('x-correlation-id'),
      actor_user_id: who.userId ?? null,
    });
    return result;
  }
  const correlationOf = (r: CallResult): string =>
    (r.body.meta as { correlation_id?: string } | undefined)?.correlation_id ??
    r.headers.get('x-correlation-id') ??
    '';
  const ok = (r: CallResult, status = 200): void => {
    expect([r.status, r.code], JSON.stringify(r.body)).toEqual([status, undefined]);
  };
  const refused = (r: CallResult, status: number, code: string): void => {
    expect([r.status, r.code], JSON.stringify(r.body)).toEqual([status, code]);
  };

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
        reason: 'fixture version for the FIX-VS-009 proof',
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
        reason: 'fixture version for the FIX-VS-009 proof',
        actor: approver,
      }),
    );
    note(
      `policy ${policyName} authored, approved and activated`,
      'trust-risk (two people)',
      'activatePolicyVersion',
      'ACTIVE',
    );
  }

  /** FIX-FUL-006: the fixture ZIP in the seeded home region, through the geography staff routes. */
  async function coverHomeRegion(zips: readonly string[]): Promise<void> {
    const admin = platformAdmin;
    const listed = await act(
      'platform admin lists the markets',
      admin,
      'listMarkets',
      'GET',
      '/manage/markets',
    );
    const region = (
      listed.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions[0];
    if (region === undefined) throw new Error('no seeded home region');
    ok(
      await act(
        'platform admin puts the fixture ZIP in the home region',
        admin,
        'updateServiceRegionCoverage',
        'POST',
        `/manage/service-regions/${region.service_region_id}/coverage`,
        {
          expected_version: region.version,
          postal_codes: [...new Set([...region.postal_codes, ...zips])],
        },
      ),
    );
  }

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2",
      [userId, roleKey],
    );
  }

  // ---- reading the records -------------------------------------------------------------------
  const eventsOf = (type: string, field: string, id: string) =>
    sql<{ id: string; correlation_id: string; payload_json: Record<string, unknown> }>(
      `SELECT id, correlation_id::text, payload_json FROM platform.outbox_events
        WHERE event_type = $1 AND payload_json->>$2 = $3 ORDER BY recorded_at, id`,
      [type, field, id],
    );
  const casesAbout = (subjectId: string) =>
    sql<{ id: string; case_kind: string; subject_type: string; state: string; version: number }>(
      'SELECT id, case_kind, subject_type, state, version FROM operations.ops_cases WHERE subject_id = $1 ORDER BY created_at, id',
      [subjectId],
    );
  const signalsOf = (caseId: string) =>
    sql<{ event_id: string; event_type: string; effect: string }>(
      'SELECT event_id::text, event_type, effect FROM operations.ops_case_signals WHERE ops_case_id = $1 ORDER BY created_at, id',
      [caseId],
    );
  const caseCreatedEvents = (caseId: string) =>
    sql<{ id: string; correlation_id: string }>(
      'SELECT id, correlation_id::text FROM platform.outbox_events WHERE event_type = $1 AND aggregate_id = $2',
      [EVENT.OPS_CASE_CREATED, caseId],
    );
  const caseTrail = (caseId: string) =>
    sql<{ action: string; actor_id: string; correlation_id: string }>(
      "SELECT action, actor_id, correlation_id FROM platform.audit_events WHERE resource_type = 'ops_case' AND resource_id = $1 ORDER BY occurred_at, audit_id",
      [caseId],
    );
  const actionTrail = async (actionId: string) =>
    (
      await sql<{ action: string; actor_id: string }>(
        "SELECT action, actor_id FROM platform.audit_events WHERE resource_type = 'manual_action' AND resource_id = $1 ORDER BY occurred_at, audit_id",
        [actionId],
      )
    ).map((r) => r.action);
  /** The audit rows of an action with their correlation ids. */
  const actionTrailRows = (actionId: string) =>
    sql<{ action: string; actor_id: string; correlation_id: string }>(
      "SELECT action, actor_id, correlation_id FROM platform.audit_events WHERE resource_type = 'manual_action' AND resource_id = $1 ORDER BY occurred_at, audit_id",
      [actionId],
    );
  /** Each action's propose, authorize and execute calls, by their correlation ids (D-12). */
  const callsOf = new Map<
    string,
    { proposed?: string; authorized?: string; executed?: string; proposer?: string }
  >();
  const track = (
    actionId: string,
    call: 'proposed' | 'authorized' | 'executed',
    r: CallResult,
    who?: string,
  ): void => {
    const entry = callsOf.get(actionId) ?? {};
    entry[call] = correlationOf(r);
    if (who !== undefined) entry.proposer = who;
    callsOf.set(actionId, entry);
  };
  const actionRow = async (id: string) =>
    (
      await sql<{ state: string; version: number; outcome_code: string | null }>(
        'SELECT state, version, outcome_code FROM operations.manual_actions WHERE id = $1',
        [id],
      )
    )[0];
  /** The after-commit step runs after the answer: wait until the action leaves EXECUTING. */
  async function settled(id: string) {
    await until(
      'the action to leave EXECUTING',
      async () => (await actionRow(id))?.state !== 'EXECUTING',
      10_000,
    );
    return actionRow(id);
  }
  /** What a service request may have changed: its row, children, decisions, its events and audit rows. */
  async function requestFingerprint(requestId: string): Promise<string> {
    const q = (text: string) => sql(text, [requestId]);
    return JSON.stringify({
      request: await q(
        'SELECT state, version, updated_at::text AS updated FROM fulfillment.service_requests WHERE id = $1',
      ),
      offers: await q(
        'SELECT id, state, version FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
      ),
      assignments: await q(
        'SELECT id, ended_at FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
      ),
      appointments: await q(
        'SELECT id, state, version FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
      ),
      attempts: await q(
        'SELECT count(*)::int AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1',
      ),
      decisions: await q(
        'SELECT count(*)::int AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
      ),
      events: await q(
        `SELECT id, event_type FROM platform.outbox_events
          WHERE aggregate_id = $1 OR payload_json->>'service_request_id' = $1::text ORDER BY id`,
      ),
      audit: await q(
        'SELECT audit_id::text FROM platform.audit_events WHERE resource_id = $1::text ORDER BY audit_id',
      ),
    });
  }
  /** A notice as Engagement holds it: its row, its delivery attempts, its events and audit rows. */
  async function noticeFingerprint(noticeId: string): Promise<string> {
    const q = (text: string) => sql(text, [noticeId]);
    return JSON.stringify({
      notice: await q('SELECT n::text AS row FROM engagement.notifications n WHERE id = $1'),
      attempts: await q(
        'SELECT d::text AS row FROM engagement.delivery_attempts d WHERE notification_id = $1 ORDER BY d::text',
      ),
      events: await q('SELECT id FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY id'),
      audit: await q(
        'SELECT audit_id::text FROM platform.audit_events WHERE resource_id = $1::text ORDER BY audit_id',
      ),
    });
  }
  /** Everything Operations holds about the slice's cases: case rows, signals, actions, their audit and events. */
  async function operationsFingerprint(): Promise<string> {
    const ids = [...cases.values()].map((c) => c.id);
    const list = `{${ids.join(',')}}`;
    return JSON.stringify({
      cases: await sql(
        'SELECT id, state, version FROM operations.ops_cases WHERE id = ANY($1::uuid[]) ORDER BY id',
        [list],
      ),
      allCases: await sql('SELECT count(*)::int AS n FROM operations.ops_cases'),
      signals: await sql(
        'SELECT id FROM operations.ops_case_signals WHERE ops_case_id = ANY($1::uuid[]) ORDER BY id',
        [list],
      ),
      actions: await sql(
        'SELECT id, state, version, outcome_code FROM operations.manual_actions WHERE ops_case_id = ANY($1::uuid[]) ORDER BY id',
        [list],
      ),
      allActions: await sql('SELECT count(*)::int AS n FROM operations.manual_actions'),
      notes: await sql(
        'SELECT count(*)::int AS n FROM operations.internal_notes WHERE ops_case_id = ANY($1::uuid[])',
        [list],
      ),
      assignments: await sql(
        'SELECT id FROM operations.ops_assignments WHERE ops_case_id = ANY($1::uuid[]) ORDER BY id',
        [list],
      ),
      escalations: await sql(
        'SELECT count(*)::int AS n FROM operations.ops_escalations WHERE ops_case_id = ANY($1::uuid[])',
        [list],
      ),
      audit: await sql(
        `SELECT count(*)::int AS n FROM platform.audit_events
          WHERE resource_id = ANY($1::text[])
             OR resource_id IN (SELECT id::text FROM operations.manual_actions WHERE ops_case_id = ANY($2::uuid[]))`,
        [list, list],
      ),
      events: await sql(
        "SELECT count(*)::int AS n FROM platform.outbox_events WHERE event_type LIKE 'fixora.operations.%'",
      ),
    });
  }

  // ---- the worker ------------------------------------------------------------------------------
  /** Removes the run's BullMQ keys so a republished event is a NEW job (the queue forgot it). */
  const queueKeys = async (): Promise<void> => {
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
  };

  /**
   * The real worker runs every scheduled job once at start, then every minute (FIX-FUL-004 H-11), so
   * a restart is how the suite asks for a run now; after it, no send runs for about a minute, which
   * is the window the channel stand-in acts in (the FIX-VS-010 technique).
   */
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

  /** The intake consumer's line for one event (old or new lines), its outcome recorded. */
  async function intakeLine(consumer: string, eventId: string, from = 0) {
    const line = await w().waitFor(
      (l) =>
        w().lines.indexOf(l) >= from &&
        l.message === 'event consumer' &&
        l.consumer === consumer &&
        l.event_id === eventId,
      `the ${consumer} consumer to see ${eventId}`,
      30_000,
    );
    return line;
  }

  /**
   * Plan D-4 (the FIX-VS-005 D-7 technique): the worker down, the queue forgotten, the outbox row due
   * again (and, when `markerLost`, the processed marker deleted): the named test-only edits of D-11.
   */
  async function redeliver(
    eventId: string,
    consumer: string,
    markerLost: boolean,
  ): Promise<string> {
    await w().stop();
    await queueKeys();
    if (markerLost) {
      const removed = await sql(
        'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
        [`event-consumer:${consumer}`, eventId],
      );
      expect(removed).toHaveLength(1);
    }
    await sql(
      'UPDATE platform.outbox_events SET published_at = NULL, next_attempt_at = NULL WHERE id = $1',
      [eventId],
    );
    const from = w().lines.length;
    await w().start();
    const line = await intakeLine(consumer, eventId, from);
    note(
      markerLost
        ? `${consumer}: redelivery with the processed marker lost`
        : `${consumer}: redelivery as a new job`,
      'fixora-worker',
      consumer,
      String(line.outcome),
      typeof line.correlation_id === 'string' ? line.correlation_id : null,
    );
    return String(line.outcome);
  }

  // ---- the slice's records --------------------------------------------------------------------
  /** Each source: its subject, its source event, the producing correlation id and the case it opened. */
  const sources = new Map<Kind, { subjectId: string; eventId: string; correlationId: string }>();
  const cases = new Map<Kind, { id: string; queueId: string; version: number }>();
  let requestId = '';
  let technicianId = '';
  let firstCredentialId = '';
  let secondCredentialId = '';
  let failedNoticeId = '';
  let failingCaseId = '';
  let refusedActionId = '';
  let timedOutActionId = '';
  let staleActionId = '';
  // step 1b (plan D-8, D-9)
  let tradeId = '';
  let eligibleTechnicianId = '';
  let assignActionId = '';
  let thirdCredentialId = '';
  let conflictActionId = '';
  let verifyActionId = '';

  /** The ops agent finds the case of a kind about a subject through the queue routes (the queue it was routed to). */
  async function caseInQueue(
    kind: Kind,
    subjectId: string,
  ): Promise<{ view: CaseView; queueId: string }> {
    const queues = await act(
      'ops agent lists the queues',
      opsAgent,
      'listOpsQueues',
      'GET',
      `${M}/queues`,
    );
    ok(queues);
    const queue = (queues.data.queues as { id: string; queue_key: string }[]).find(
      (q) => q.queue_key === kind,
    );
    if (queue === undefined) throw new Error(`no ${kind} queue`);
    const page = await act(
      `ops agent opens the ${kind} queue`,
      opsAgent,
      'listOpsQueueCases',
      'GET',
      `${M}/queues/${queue.id}/cases?limit=100`,
    );
    ok(page);
    const found = (page.data.cases as CaseView[]).filter((c) => c.subject_id === subjectId);
    expect(found, `${kind} cases about the subject in its queue`).toHaveLength(1);
    const [one] = found;
    if (one === undefined) throw new Error('no case');
    expect(one.ops_queue_id ?? queue.id).toBe(queue.id);
    return { view: one, queueId: queue.id };
  }

  /** D-3: one case, one OPENED signal, one OPS_CASE_CREATED, each carrying the producing correlation. */
  async function oneCase(kind: Kind, subjectType: string): Promise<void> {
    const source = sources.get(kind);
    if (source === undefined) throw new Error(`no ${kind} source`);
    await until(`the ${kind} case`, async () => (await casesAbout(source.subjectId)).length > 0);
    const line = await intakeLine(CONSUMER[kind], source.eventId);
    expect(line.outcome).toBe('applied');
    expect(line.correlation_id).toBe(source.correlationId);
    note(
      `the intake opens the ${kind} case`,
      'fixora-worker',
      CONSUMER[kind],
      String(line.outcome),
      source.correlationId,
    );
    const rows = await casesAbout(source.subjectId);
    expect(rows.map((r) => [r.case_kind, r.subject_type, r.state])).toEqual([
      [kind, subjectType, 'OPEN'],
    ]);
    const { view, queueId } = await caseInQueue(kind, source.subjectId);
    expect(view).toMatchObject({ case_kind: kind, subject_type: subjectType, state: 'OPEN' });
    const caseId = view.id;
    expect(await signalsOf(caseId)).toEqual([
      { event_id: source.eventId, event_type: EVENT[kindEvent(kind)], effect: 'OPENED' },
    ]);
    const created = await caseCreatedEvents(caseId);
    expect(created).toHaveLength(1);
    expect(created[0]?.correlation_id).toBe(source.correlationId);
    const trail = await caseTrail(caseId);
    // the intake's two rows share one transaction and one instant, so their order is not asserted
    expect(trail.map((r) => r.action).sort()).toEqual([
      'operations.case.created',
      'operations.case.signal-recorded',
    ]);
    expect(new Set(trail.map((r) => r.actor_id))).toEqual(new Set([systemActorId(CONSUMER[kind])]));
    expect(new Set(trail.map((r) => r.correlation_id))).toEqual(new Set([source.correlationId]));
    cases.set(kind, { id: caseId, queueId, version: view.version });
    complete(kind, 'one case');
  }
  const kindEvent = (kind: Kind): keyof typeof EVENT =>
    kind === 'DISPATCH'
      ? 'MANUAL_DISPATCH_REQUIRED'
      : kind === 'CREDENTIAL'
        ? 'CREDENTIAL_REJECTED'
        : 'NOTIFICATION_FAILED';
  /**
   * Box 1, recorded as each kind's tests complete it, so test 12 compares what was done (not what
   * this file declares) with the shared table.
   */
  const LEGS = ['one case', 'duplicates', 'refused action', 'resolved'] as const;
  const completed = new Map<Kind, Set<(typeof LEGS)[number]>>();
  const complete = (kind: Kind, leg: (typeof LEGS)[number]): void => {
    completed.set(kind, (completed.get(kind) ?? new Set()).add(leg));
  };
  const caseOf = (kind: Kind) => {
    const found = cases.get(kind);
    if (found === undefined) throw new Error(`no ${kind} case`);
    return found;
  };

  /** A credential of the technician, submitted by the company's administrator with a confirmed upload. */
  async function submittedCredential(): Promise<{ id: string; version: number }> {
    const submitted = await act(
      'contractor admin submits a credential of the technician',
      contractorAdmin,
      'submitTechnicianCredential',
      'POST',
      `/technicians/${technicianId}/credentials`,
      { credential_code: 'FIXTURE_CODE_BETA', kind: 'OTHER', expires_at: '2035-01-01T00:00:00Z' },
    );
    ok(submitted, 201);
    const id = submitted.data.id as string;
    // the upload slot, the object put in the harness's memory store, the upload confirmed
    await world.evidence(company, id);
    note(
      'contractor admin uploads and confirms the evidence',
      'contractor admin',
      'requestCredentialEvidenceUpload + confirm',
      'confirmed',
    );
    return { id, version: submitted.data.version as number };
  }

  /** An ops agent (not the submitter) starts the verification and rejects the credential (plan D-2). */
  async function rejectByAgent(credential: { id: string; version: number }): Promise<CallResult> {
    const started = await act(
      'ops agent starts the verification',
      opsAgent,
      'startCredentialVerification',
      'POST',
      `/manage/credentials/${credential.id}/start-verification`,
      { expected_version: credential.version },
    );
    ok(started);
    const rejected = await act(
      'ops agent rejects the credential',
      opsAgent,
      'rejectCredential',
      'POST',
      `/manage/credentials/${credential.id}/reject`,
      { expected_version: started.data.version, reason_code: 'DOCUMENT_UNREADABLE' },
    );
    ok(rejected);
    return rejected;
  }

  /** Propose and authorize a takeover of the request on the DISPATCH case, through the ops agent's session. */
  async function authorizedTakeover(stepName: string): Promise<ActionView> {
    const dispatchCase = caseOf('DISPATCH');
    const proposed = await act(
      `ops agent proposes a takeover (${stepName})`,
      opsAgent,
      'proposeOpsManualAction',
      'POST',
      `${M}/cases/${dispatchCase.id}/manual-actions`,
      {
        action_kind: 'DISPATCH_TAKEOVER',
        target_type: 'SERVICE_REQUEST',
        target_id: requestId,
        reason_code: TAKEOVER_REASON,
        expected_version: dispatchCase.version,
      },
    );
    ok(proposed, 201);
    dispatchCase.version = (proposed.data.case as { version: number }).version;
    const action = proposed.data.manual_action as ActionView;
    expect(action.state).toBe('PROPOSED');
    track(action.id, 'proposed', proposed, opsAgent.userId);
    const authorized = await act(
      `ops agent authorizes the takeover (${stepName})`,
      opsAgent,
      'authorizeOpsManualAction',
      'POST',
      `${M}/manual-actions/${action.id}/authorization`,
      { expected_version: action.version },
    );
    ok(authorized);
    track(action.id, 'authorized', authorized);
    const view = authorized.data.manual_action as ActionView;
    expect(view.state).toBe('AUTHORIZED');
    return view;
  }
  /** Propose a manual action on a case and authorize it, both through one person's session (the ops agent's by default). */
  async function proposeAndAuthorize(
    kind: Kind,
    stepName: string,
    body: {
      action_kind: string;
      target_type: string;
      target_id: string;
      reason_code: string;
      input: Record<string, unknown>;
    },
    who: Who & { userId: string } = opsAgent,
  ): Promise<ActionView & { recorded_input?: unknown }> {
    const found = caseOf(kind);
    const proposed = await act(
      `${who.name} proposes ${body.action_kind} (${stepName})`,
      who,
      'proposeOpsManualAction',
      'POST',
      `${M}/cases/${found.id}/manual-actions`,
      { ...body, expected_version: found.version },
    );
    ok(proposed, 201);
    found.version = (proposed.data.case as { version: number }).version;
    const action = proposed.data.manual_action as ActionView & { recorded_input?: unknown };
    expect(action).toMatchObject({ state: 'PROPOSED', recorded_input: body.input });
    track(action.id, 'proposed', proposed, who.userId);
    const authorized = await act(
      `${who.name} authorizes ${body.action_kind} (${stepName})`,
      who,
      'authorizeOpsManualAction',
      'POST',
      `${M}/manual-actions/${action.id}/authorization`,
      { expected_version: action.version },
    );
    ok(authorized);
    track(action.id, 'authorized', authorized);
    const view = authorized.data.manual_action as ActionView & { recorded_input?: unknown };
    expect(view.state).toBe('AUTHORIZED');
    return view;
  }

  /** The ops agent executes an authorized action; resolves once the after-commit step recorded its answer. */
  async function execute(stepName: string, action: ActionView) {
    const executed = await act(
      `ops agent executes ${action.action_kind} (${stepName})`,
      opsAgent,
      'executeOpsManualAction',
      'POST',
      `${M}/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    ok(executed, 202);
    track(action.id, 'executed', executed);
    const row = await settled(action.id);
    note(
      `${action.action_kind} answered (${stepName})`,
      'operations (after commit)',
      `${action.action_kind} port`,
      `${String(row?.state)} ${String(row?.outcome_code)}`,
      correlationOf(executed),
    );
    return { row, correlationId: correlationOf(executed) };
  }

  /** The ops agent reads the case for its version, then resolves it. */
  async function resolveCase(kind: Kind): Promise<void> {
    const found = caseOf(kind);
    const read = await act(
      `ops agent reads the ${kind} case`,
      opsAgent,
      'getOpsCase',
      'GET',
      `${M}/cases/${found.id}`,
    );
    ok(read);
    found.version = (read.data.case as CaseView).version;
    const resolved = await act(
      `ops agent resolves the ${kind} case`,
      opsAgent,
      'resolveOpsCase',
      'POST',
      `${M}/cases/${found.id}/resolution`,
      { expected_version: found.version },
      (r) => `case ${String((r.data.case as { state?: string } | undefined)?.state)}`,
    );
    ok(resolved);
    const view = resolved.data.case as CaseView;
    expect(view.state).toBe('RESOLVED');
    found.version = view.version;
    complete(kind, 'resolved');
    const audit = (await caseTrail(found.id)).filter(
      (r) => r.action === 'operations.case.resolved',
    );
    expect(audit.map((r) => [r.actor_id, r.correlation_id])).toEqual([
      [opsAgent.userId, correlationOf(resolved)],
    ]);
  }

  /** The owning domain's audit rows of an action's call: one row of `action` about `resourceId`, by the ops agent. */
  const owningAudit = (action: string, resourceId: string) =>
    sql<{ actor_id: string; correlation_id: string }>(
      'SELECT actor_id, correlation_id FROM platform.audit_events WHERE action = $1 AND resource_id = $2 ORDER BY occurred_at, audit_id',
      [action, resourceId],
    );

  const logged = (message: string) => a().sink.records.filter((r) => r.message === message).length;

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
      ]),
      sessions: SESSIONS,
      operationsManualActionPortTimeoutMs: PORT_TIMEOUT_MS,
    });
    world = new SupplyWorld(a());
    await world.start();
    const admin = world.reviewer;
    platformAdmin = { name: 'platform admin', principal: admin.principal, userId: admin.userId };
    const control = a().supply.control;
    control.requirements = 'real';
    control.block = 'real';
    control.gate = 'allow';
    await coverHomeRegion([ZIP_COVERED]);
    diagnosis = await setUpDiagnosisActors(a());
    const homeowner = diagnosis.actors.owner;
    if (homeowner.principal === undefined || homeowner.userId === undefined)
      throw new Error('no owner');
    owner = { name: 'homeowner', principal: homeowner.principal, userId: homeowner.userId };
    const agent = await activeUser(a());
    await assignRole(agent.userId, 'ops_agent');
    opsAgent = { name: 'ops agent', principal: agent.principal, userId: agent.userId };
    // a fixture staff role (the FIX-OPS-002 Part 2 shape): the case keys and the three manual-action
    // keys, no owning key; named direct writes of D-11
    await sql(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('vs009_manual_actions_only', 'staff', 'platform') ON CONFLICT (key) DO NOTHING",
    );
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'vs009_manual_actions_only' AND (p.key LIKE 'ops-manual-action.%' OR p.key LIKE 'ops-case.%' OR p.key = 'ops-queue.read') ON CONFLICT DO NOTHING",
    );
    const partial = await activeUser(a());
    await assignRole(partial.userId, 'vs009_manual_actions_only');
    keysOnly = {
      name: 'staff without credential.verify',
      principal: partial.principal,
      userId: partial.userId,
    };

    // policy fixtures (the FIX-VS-004 shapes), authored by two staff members (OD-W8-04 B)
    await activatePolicy(technicianCompliancePolicy.name, {
      requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'],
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
    // the trade catalogue: reference data no route creates (as the TECH-003 seed)
    const trade = await sql<{ id: string }>(
      `INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING')
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
    );
    tradeId = trade[0]?.id ?? '';
    bookingCaseId = (await publishedCase(a(), diagnosis, undefined, 'PLUMBING')).caseId;
    note(
      'reviewer concludes the booking case with a result',
      'diagnostic reviewer',
      'concludeHeldCaseWithResult',
      'published',
    );

    // a company with no service zone (so no technician covers the fixture ZIP) and its technician,
    // claimed by the company's technician member, whose credentials are reviewed
    company = await world.company();
    contractorAdmin = {
      name: 'contractor admin',
      principal: company.admin.principal,
      userId: company.admin.userId,
    };
    technicianWho = {
      name: 'technician',
      principal: company.tech.principal,
      userId: company.tech.userId,
    };
    technicianId = (await world.technicianAt(company, 'PROFILE_STARTED', { person: company.tech }))
      .id;

    // the catalogue wording and the homeowner's own choice (the FIX-VS-010 path, plan D-2)
    ok(
      await act(
        'platform admin writes the DIAGNOSTIC_RESULT_READY wording',
        platformAdmin,
        'createMessageTemplateVersion',
        'POST',
        '/manage/message-template-versions',
        {
          template_key: 'DIAGNOSTIC_RESULT_READY',
          channel: 'IN_APP',
          subject: 'An update from Fixora',
          body: WORDING,
        },
      ),
      201,
    );
    const pref = await a().call({
      operationId: 'updateCommunicationPreference',
      method: 'PUT',
      path: '/api/v1/me/communication-preferences/in_app/service_updates',
      principal: owner.principal,
      body: { enabled: true },
    });
    ok(pref);
    note(
      'homeowner switches in-app service_updates on',
      'homeowner',
      'updateCommunicationPreference',
      'ok',
      correlationOf(pref),
    );

    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    await w().start();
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
  test('1. matching finds no candidate: MANUAL_DISPATCH_REQUIRED once from the staff matching route; one DISPATCH case in its queue', async () => {
    scenario = '1 dispatch source';
    const offer = await act(
      'homeowner reads the booking offer',
      owner,
      'getBookingOffer',
      'GET',
      `/booking/offer?property_id=${diagnosis.propertyId}&diagnostic_case_id=${bookingCaseId}`,
    );
    ok(offer);
    const blocks =
      (
        offer.data.booking_offer as {
          allowed_windows: { starts_at: string; ends_at: string }[];
        } | null
      )?.allowed_windows ?? [];
    const window =
      blocks.find((b) => Date.parse(b.starts_at) >= Date.now() + 2 * DAY) ?? blocks.at(-1);
    if (window === undefined) throw new Error('no offered block');
    const booked = await act(
      'homeowner books from the result',
      owner,
      'createServiceRequest',
      'POST',
      '/service-requests',
      {
        property_id: diagnosis.propertyId,
        diagnostic_case_id: bookingCaseId,
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [{ starts_at: window.starts_at, ends_at: window.ends_at }],
      },
    );
    ok(booked, 201);
    requestId = (booked.data.request as { id: string }).id;
    ok(
      await act(
        'ops agent starts matching',
        opsAgent,
        'startMatching',
        'POST',
        `/manage/service-requests/${requestId}/start-matching`,
      ),
    );
    const generated = await act(
      'ops agent generates candidates',
      opsAgent,
      'generateMatchCandidates',
      'POST',
      `/manage/service-requests/${requestId}/generate-candidates`,
      {},
      (r) => `routed ${String(r.data.routed_to)}, reason ${String(r.data.reason)}`,
    );
    ok(generated);
    expect(generated.data).toMatchObject({
      routed_to: 'MANUAL_DISPATCH',
      reason: 'NO_ELIGIBLE_CANDIDATE',
      admitted: 0,
    });
    const events = await eventsOf(EVENT.MANUAL_DISPATCH_REQUIRED, 'service_request_id', requestId);
    expect(events, 'MANUAL_DISPATCH_REQUIRED once').toHaveLength(1);
    const correlationId = correlationOf(generated);
    expect(events[0]?.correlation_id).toBe(correlationId);
    sources.set('DISPATCH', { subjectId: requestId, eventId: events[0]?.id ?? '', correlationId });
    await oneCase('DISPATCH', 'SERVICE_REQUEST');
  }, 120_000);

  // =================================================================================================
  test('2. staff rejects a credential: CREDENTIAL_REJECTED once from the Supply staff route; one CREDENTIAL case about the technician', async () => {
    scenario = '2 credential source';
    const credential = await submittedCredential();
    firstCredentialId = credential.id;
    const rejected = await rejectByAgent(credential);
    const events = await eventsOf(EVENT.CREDENTIAL_REJECTED, 'credential_id', credential.id);
    expect(events, 'CREDENTIAL_REJECTED once').toHaveLength(1);
    expect(events[0]?.payload_json).toMatchObject({ technician_id: technicianId });
    const correlationId = correlationOf(rejected);
    expect(events[0]?.correlation_id).toBe(correlationId);
    sources.set('CREDENTIAL', {
      subjectId: technicianId,
      eventId: events[0]?.id ?? '',
      correlationId,
    });
    await oneCase('CREDENTIAL', 'TECHNICIAN');
  }, 120_000);

  // =================================================================================================
  test('3. a notice ends FAILED_FINAL (the FIX-VS-010 stand-in): the first failure is skipped, NOTIFICATION_FAILED with escalate opens one NOTIFICATION_FAILURE case', async () => {
    scenario = '3 notification source';
    await kick(); // a send just ran: none runs for about a minute
    const failing = await publishedCase(a(), diagnosis, undefined, 'PLUMBING');
    failingCaseId = failing.caseId;
    note(
      'reviewer concludes a further case (its notice will fail)',
      'diagnostic reviewer',
      'concludeHeldCaseWithResult',
      'published',
    );
    const [ready] = await eventsOf(
      EVENT.DIAGNOSTIC_RESULT_READY,
      'diagnostic_case_id',
      failing.caseId,
    );
    if (ready === undefined) throw new Error('no DIAGNOSTIC_RESULT_READY');
    await until(
      'the notice to be created',
      async () =>
        (await sql('SELECT 1 FROM engagement.notifications WHERE source_event_id = $1', [ready.id]))
          .length === 1,
    );
    const [notice] = await sql<{ id: string }>(
      'SELECT id FROM engagement.notifications WHERE source_event_id = $1',
      [ready.id],
    );
    failedNoticeId = notice?.id ?? '';
    // the channel stand-in (FIX-VS-010 plan D-7): the send through Engagement's own command, then a failing answer
    const standIn = { send: randomUUID(), answer: randomUUID() };
    const inTxAs = <T>(correlationId: string, work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: correlationId, request_id: randomUUID() }, () =>
        a().database.transaction(work),
      );
    const sent = await inTxAs(standIn.send, (tx) =>
      a().engagement.application.commands.sendMessage(tx, {
        actor: SENDER,
        operationId: randomUUID(),
        notificationId: failedNoticeId,
      }),
    );
    await inTxAs(standIn.answer, (tx) =>
      a().engagement.application.commands.recordDeliveryStatus(tx, {
        actor: SENDER,
        operationId: randomUUID(),
        notificationId: failedNoticeId,
        deliveryAttemptId: sent.data.delivery_attempt_id,
        outcome: 'FAILED_PERMANENT',
      }),
    );
    note(
      'channel stand-in sends through Engagement',
      'engagement.send-notification',
      'sendMessage',
      'SENT',
      standIn.send,
    );
    note(
      'channel stand-in answers FAILED_PERMANENT',
      'engagement.send-notification',
      'recordDeliveryStatus',
      'FAILED_PERMANENT',
      standIn.answer,
    );
    const elapsed = Date.now() - lastSendRunAt;
    expect(elapsed, `${String(elapsed)} ms since the last send run`).toBeLessThan(45_000);
    // the first failure (escalate: false) reaches the intake, which needs no person: nothing written
    await until(
      'the first NOTIFICATION_FAILED',
      async () =>
        (await eventsOf(EVENT.NOTIFICATION_FAILED, 'notification_id', failedNoticeId)).length === 1,
    );
    const [first] = await eventsOf(EVENT.NOTIFICATION_FAILED, 'notification_id', failedNoticeId);
    expect(first?.payload_json).toMatchObject({ final: false, escalate: false });
    // the attempt failure is the stand-in's answer: its correlation
    expect(first?.correlation_id).toBe(standIn.answer);
    const skipped = await intakeLine(CONSUMER.NOTIFICATION_FAILURE, first?.id ?? '');
    expect(skipped.outcome).toBe('skipped');
    note(
      'the intake skips the first failure (NO_PERSON_NEEDED)',
      'fixora-worker',
      CONSUMER.NOTIFICATION_FAILURE,
      'skipped',
      first?.correlation_id ?? null,
    );
    expect(await casesAbout(failedNoticeId)).toEqual([]);
    expect(
      await sql('SELECT 1 FROM operations.ops_case_signals WHERE event_id = $1', [first?.id ?? '']),
    ).toEqual([]);
    // the real worker's RetryDelivery decides the failed notice
    await kick();
    await until(
      'the notice to fail finally',
      async () =>
        (
          await sql<{ state: string }>('SELECT state FROM engagement.notifications WHERE id = $1', [
            failedNoticeId,
          ])
        )[0]?.state === 'FAILED_FINAL',
    );
    const failed = await eventsOf(EVENT.NOTIFICATION_FAILED, 'notification_id', failedNoticeId);
    expect(failed.map((e) => e.payload_json)).toEqual([
      expect.objectContaining({ final: false, escalate: false }),
      expect.objectContaining({ final: true, escalate: true }),
    ]);
    const final = failed[1];
    if (final === undefined) throw new Error('no final failure');
    note(
      'RetryDelivery ends the notice FAILED_FINAL',
      'fixora-worker',
      'RetryDelivery',
      'FAILED_FINAL',
      final.correlation_id,
    );
    // the correlation is the worker job's, not the stand-in's
    expect(final.correlation_id).not.toBe(first?.correlation_id);
    expect(
      w().lines.some(
        (l) => l.correlation_id === final.correlation_id && l.message !== 'event consumer',
      ),
      'a worker line of the RetryDelivery run carries the correlation',
    ).toBe(true);
    sources.set('NOTIFICATION_FAILURE', {
      subjectId: failedNoticeId,
      eventId: final.id,
      correlationId: final.correlation_id,
    });
    await oneCase('NOTIFICATION_FAILURE', 'NOTIFICATION');
  }, 240_000);

  // =================================================================================================
  test('4. duplicates: each event redelivered as a new job and with the marker lost; a second credential of the same technician rejected: one case each, no second OPS_CASE_CREATED', async () => {
    scenario = '4 duplicates';
    const before = await operationsFingerprint();
    for (const kind of KINDS) {
      const source = sources.get(kind);
      if (source === undefined) throw new Error(`no ${kind} source`);
      expect(await redeliver(source.eventId, CONSUMER[kind], false)).toBe('duplicate');
      expect(await operationsFingerprint()).toBe(before);
      // the handler runs again and its inner key holds (ALREADY_RECORDED): nothing written
      expect(await redeliver(source.eventId, CONSUMER[kind], true)).toBe('skipped');
      expect(await operationsFingerprint()).toBe(before);
    }
    for (const kind of KINDS) {
      const found = caseOf(kind);
      expect(await signalsOf(found.id)).toHaveLength(1);
      expect(await caseCreatedEvents(found.id)).toHaveLength(1);
      complete(kind, 'duplicates');
    }
    // a second failure of the same subject: the technician's second credential rejected
    const credentialCase = caseOf('CREDENTIAL');
    const credential = await submittedCredential();
    secondCredentialId = credential.id;
    const rejected = await rejectByAgent(credential);
    const events = await eventsOf(EVENT.CREDENTIAL_REJECTED, 'credential_id', credential.id);
    expect(events).toHaveLength(1);
    const second = events[0];
    if (second === undefined) throw new Error('no second CREDENTIAL_REJECTED');
    expect(second.correlation_id).toBe(correlationOf(rejected));
    const line = await intakeLine(CONSUMER.CREDENTIAL, second.id);
    expect(line.outcome).toBe('applied');
    note(
      'the intake links the second rejection to the working case',
      'fixora-worker',
      CONSUMER.CREDENTIAL,
      'applied (LINKED)',
      second.correlation_id,
    );
    await until('the second signal', async () => (await signalsOf(credentialCase.id)).length === 2);
    expect((await signalsOf(credentialCase.id)).map((s) => [s.event_id, s.effect])).toEqual([
      [sources.get('CREDENTIAL')?.eventId, 'OPENED'],
      [second.id, 'LINKED'],
    ]);
    expect(await casesAbout(technicianId)).toHaveLength(1);
    expect(await caseCreatedEvents(credentialCase.id)).toHaveLength(1);
    const trail = await caseTrail(credentialCase.id);
    const linked = trail.filter((r) => r.action === 'operations.case.signal-recorded');
    expect(linked).toHaveLength(2);
    expect(linked[1]?.correlation_id).toBe(second.correlation_id);
    const [row] = await sql<{ version: number }>(
      'SELECT version FROM operations.ops_cases WHERE id = $1',
      [credentialCase.id],
    );
    expect(row?.version).toBe(credentialCase.version + 1);
    credentialCase.version = row?.version ?? credentialCase.version;
  }, 300_000);

  // =================================================================================================
  test('5. an ops agent takes each case: OPEN to ASSIGNED, audited, through their own session', async () => {
    scenario = '5 take';
    for (const kind of KINDS) {
      const found = caseOf(kind);
      const read = await act(
        `ops agent reads the ${kind} case`,
        opsAgent,
        'getOpsCase',
        'GET',
        `${M}/cases/${found.id}`,
      );
      ok(read);
      const assigned = await act(
        `ops agent takes the ${kind} case`,
        opsAgent,
        'assignOpsCase',
        'POST',
        `${M}/cases/${found.id}/assignment`,
        { expected_version: found.version, assignee_user_id: opsAgent.userId },
        (r) => `case ${String((r.data.case as { state?: string } | undefined)?.state)}`,
      );
      ok(assigned);
      const view = assigned.data.case as CaseView;
      expect(view.state).toBe('ASSIGNED');
      found.version = view.version;
      const audit = (await caseTrail(found.id)).filter(
        (r) => r.action === 'operations.case.assigned',
      );
      expect(audit.map((r) => [r.actor_id, r.correlation_id])).toEqual([
        [opsAgent.userId, correlationOf(assigned)],
      ]);
    }
  }, 120_000);

  // =================================================================================================
  test('6. takeover on the MANUAL_DISPATCH request: Fulfillment refuses FULFILLMENT_INVALID_STATE_TRANSITION, the action is REJECTED, the request unchanged, the case open, the history shows it', async () => {
    scenario = '6 refused takeover';
    expect(
      (
        await sql<{ state: string }>(
          'SELECT state FROM fulfillment.service_requests WHERE id = $1',
          [requestId],
        )
      )[0]?.state,
    ).toBe('MANUAL_DISPATCH');
    const request = await requestFingerprint(requestId);
    const calls = a().operationsPorts.calls;
    const action = await authorizedTakeover('refused');
    refusedActionId = action.id;
    const executed = await act(
      'ops agent executes the takeover',
      opsAgent,
      'executeOpsManualAction',
      'POST',
      `${M}/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    ok(executed, 202);
    track(action.id, 'executed', executed);
    expect((executed.data.manual_action as ActionView).state).toBe('EXECUTING');
    const row = await settled(action.id);
    expect(row).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_INVALID_STATE_TRANSITION',
    });
    expect(a().operationsPorts.calls).toBe(calls + 1);
    note(
      'Fulfillment refuses the takeover; the action ends REJECTED',
      'operations (after commit)',
      'DISPATCH_TAKEOVER port',
      'REJECTED FULFILLMENT_INVALID_STATE_TRANSITION',
      correlationOf(executed),
    );
    // the owning record and its version, its events and its audit trail exactly as they were
    expect(await requestFingerprint(requestId)).toBe(request);
    expect(await actionTrail(action.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.rejected',
    ]);
    // the case stays with the person, and the person sees the refusal on the case
    const dispatchCase = caseOf('DISPATCH');
    const read = await act(
      'ops agent reads the DISPATCH case',
      opsAgent,
      'getOpsCase',
      'GET',
      `${M}/cases/${dispatchCase.id}`,
    );
    ok(read);
    expect((read.data.case as CaseView).state).toBe('ASSIGNED');
    const history = await act(
      'ops agent reads the case manual-action history',
      opsAgent,
      'getOpsCaseManualActions',
      'GET',
      `${M}/cases/${dispatchCase.id}/manual-actions`,
    );
    ok(history);
    expect(history.data.manual_actions).toEqual([
      expect.objectContaining({
        id: action.id,
        action_kind: 'DISPATCH_TAKEOVER',
        target_id: requestId,
        state: 'REJECTED',
        outcome_code: 'FULFILLMENT_INVALID_STATE_TRANSITION',
      }),
    ]);
    complete('DISPATCH', 'refused action');
  }, 120_000);

  // =================================================================================================
  test('7. the takeover port never answers: the action stays EXECUTING, the reconciliation line is logged, nothing in Fulfillment changes, restoring the port does not resume it', async () => {
    scenario = '7 timeout';
    const request = await requestFingerprint(requestId);
    const action = await authorizedTakeover('port never answers');
    timedOutActionId = action.id;
    const awaiting = logged(RECONCILE);
    a().operationsPorts.override('DISPATCH_TAKEOVER', () => new Promise(() => undefined));
    let executed: CallResult;
    try {
      executed = await act(
        'ops agent executes the takeover (the port never answers)',
        opsAgent,
        'executeOpsManualAction',
        'POST',
        `${M}/manual-actions/${action.id}/execution`,
        { expected_version: action.version },
      );
      ok(executed, 202);
      track(action.id, 'executed', executed);
      await until(
        'the reconciliation line',
        () => Promise.resolve(logged(RECONCILE) > awaiting),
        15_000,
      );
    } finally {
      a().operationsPorts.override('DISPATCH_TAKEOVER', undefined);
    }
    const line = a()
      .sink.records.filter((r) => r.message === RECONCILE)
      .at(-1);
    expect(line).toMatchObject({ level: 'error', action_kind: 'DISPATCH_TAKEOVER' });
    expect(logged(RECONCILE)).toBe(awaiting + 1);
    note(
      'the port times out; the action awaits reconciliation',
      'operations (after commit)',
      'DISPATCH_TAKEOVER port',
      `EXECUTING (${RECONCILE})`,
      correlationOf(executed),
    );
    expect(await actionRow(action.id)).toMatchObject({ state: 'EXECUTING', outcome_code: null });
    expect(await requestFingerprint(requestId)).toBe(request);
    // the real port is back: nothing resumes the action; a person reconciles it (G-OPS-003-3)
    const calls = a().operationsPorts.calls;
    await pause(PORT_TIMEOUT_MS + 1_000);
    expect(await actionRow(action.id)).toMatchObject({ state: 'EXECUTING' });
    expect(a().operationsPorts.calls).toBe(calls);
    expect(await requestFingerprint(requestId)).toBe(request);
    expect(await actionTrail(action.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
    ]);
    const history = await act(
      'ops agent reads the case manual-action history',
      opsAgent,
      'getOpsCaseManualActions',
      'GET',
      `${M}/cases/${caseOf('DISPATCH').id}/manual-actions`,
    );
    ok(history);
    const states = Object.fromEntries(
      (history.data.manual_actions as ActionView[]).map((v) => [v.id, v.state]),
    );
    expect(states).toEqual({ [refusedActionId]: 'REJECTED', [timedOutActionId]: 'EXECUTING' });
  }, 120_000);

  // =================================================================================================
  test('8. negative actors: a homeowner, a technician and a contractor administrator are refused every case and action route, a stale sign-in is refused the execute; nothing is written', async () => {
    scenario = '8 negative actors';
    const action = await authorizedTakeover('negative actors');
    staleActionId = action.id;
    const dispatchCase = caseOf('DISPATCH');
    const before = {
      operations: await operationsFingerprint(),
      request: await requestFingerprint(requestId),
      supply: await world.fingerprint({
        technicians: [technicianId],
        credentials: [firstCredentialId, secondCredentialId],
      }),
    };
    const calls = a().operationsPorts.calls;
    const routes: readonly {
      operationId: string;
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
    }[] = [
      { operationId: 'listOpsQueues', method: 'GET', path: `${M}/queues` },
      {
        operationId: 'listOpsQueueCases',
        method: 'GET',
        path: `${M}/queues/${dispatchCase.queueId}/cases?limit=100`,
      },
      { operationId: 'getOpsCase', method: 'GET', path: `${M}/cases/${dispatchCase.id}` },
      {
        operationId: 'getOpsCaseManualActions',
        method: 'GET',
        path: `${M}/cases/${dispatchCase.id}/manual-actions`,
      },
      {
        operationId: 'assignOpsCase',
        method: 'POST',
        path: `${M}/cases/${dispatchCase.id}/assignment`,
        body: { expected_version: dispatchCase.version, assignee_user_id: technicianWho.userId },
      },
      {
        operationId: 'addOpsCaseNote',
        method: 'POST',
        path: `${M}/cases/${dispatchCase.id}/notes`,
        body: { expected_version: dispatchCase.version, body_text: 'VS009 fixture note.' },
      },
      {
        operationId: 'resolveOpsCase',
        method: 'POST',
        path: `${M}/cases/${dispatchCase.id}/resolution`,
        body: { expected_version: dispatchCase.version },
      },
      {
        operationId: 'proposeOpsManualAction',
        method: 'POST',
        path: `${M}/cases/${dispatchCase.id}/manual-actions`,
        body: {
          action_kind: 'DISPATCH_TAKEOVER',
          target_type: 'SERVICE_REQUEST',
          target_id: requestId,
          reason_code: TAKEOVER_REASON,
          expected_version: dispatchCase.version,
        },
      },
      {
        operationId: 'authorizeOpsManualAction',
        method: 'POST',
        path: `${M}/manual-actions/${action.id}/authorization`,
        body: { expected_version: action.version },
      },
      {
        operationId: 'executeOpsManualAction',
        method: 'POST',
        path: `${M}/manual-actions/${action.id}/execution`,
        body: { expected_version: action.version },
      },
    ];
    for (const who of [owner, technicianWho, contractorAdmin]) {
      for (const route of routes) {
        const r = await act(
          `${who.name} tries ${route.operationId}`,
          who,
          route.operationId,
          route.method,
          route.path,
          route.body,
        );
        refused(r, 403, 'AUTH_FORBIDDEN');
      }
    }
    // the ops agent with a sign-in older than 15 minutes: the execute is a power action
    const stale = await act(
      'ops agent (sign-in older than 15 minutes) executes',
      {
        ...opsAgent,
        name: 'ops agent (not recent)',
        principal: sessionAs(opsAgent.principal, 'not-recent'),
      },
      'executeOpsManualAction',
      'POST',
      `${M}/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    refused(stale, 401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(await operationsFingerprint()).toBe(before.operations);
    expect(await requestFingerprint(requestId)).toBe(before.request);
    expect(
      await world.fingerprint({
        technicians: [technicianId],
        credentials: [firstCredentialId, secondCredentialId],
      }),
    ).toBe(before.supply);
    expect(a().operationsPorts.calls).toBe(calls);
    expect(await actionRow(action.id)).toMatchObject({
      state: 'AUTHORIZED',
      version: action.version,
    });
    // the person with a recent sign-in proceeds: Fulfillment refuses it again, the record unchanged
    const executed = await act(
      'ops agent (recent sign-in) executes',
      opsAgent,
      'executeOpsManualAction',
      'POST',
      `${M}/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    ok(executed, 202);
    track(action.id, 'executed', executed);
    expect(await settled(action.id)).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_INVALID_STATE_TRANSITION',
    });
    expect(await requestFingerprint(requestId)).toBe(before.request);
  }, 120_000);

  // =================================================================================================
  test('9. D-9 dispatch resolution: an eligible technician through the real Supply routes, DISPATCH_ASSIGN proposed, authorized and executed: SUCCEEDED, the request assigned once through Fulfillment, the case resolved', async () => {
    scenario = '9 dispatch resolution';
    // the world changes through the real Supply routes: the skill, a technician walked to ACTIVE,
    // the company's zone covering the fixture ZIP, the technician's own availability
    const skill = await act(
      'platform admin creates the plumbing skill',
      platformAdmin,
      'createSkill',
      'POST',
      `/manage/trades/${tradeId}/skills`,
      { skill_code: 'PLUMBING_GENERAL' },
    );
    ok(skill, 201);
    const skillId = String(skill.data.id ?? skill.data.skill_id);
    const control = a().supply.control;
    control.requirements = { codes: ['FIXTURE_CODE_ALPHA'] };
    const ref = await world.technicianAt(company, 'ACTIVE');
    control.requirements = 'real';
    note(
      'a technician walked to ACTIVE through the onboarding routes',
      'contractor admin, technician, platform admin',
      'technicianAt',
      'ACTIVE',
    );
    if (ref.person === undefined) throw new Error('no technician person');
    eligibleTechnicianId = ref.id;
    const eligible: Who = {
      name: 'eligible technician',
      principal: ref.person.principal,
      userId: ref.person.userId,
    };
    const revised = await act(
      'platform admin gives the technician the plumbing skill',
      platformAdmin,
      'reviseTechnicianSkills',
      'POST',
      `/manage/technicians/${ref.id}/skills`,
      {
        expected_version: ref.version,
        skill_ids: [skillId],
        reason_code: 'SKILL_EVIDENCE_REVIEWED',
      },
    );
    ok(revised);
    const zones = await act(
      'contractor admin reads the service zones',
      contractorAdmin,
      'getContractorServiceZones',
      'GET',
      `/contractors/${company.id}/service-zones`,
    );
    ok(zones);
    const region = randomUUID();
    control.regions.add(region);
    ok(
      await act(
        'contractor admin extends the zones to the fixture ZIP',
        contractorAdmin,
        'setContractorServiceZones',
        'POST',
        `/contractors/${company.id}/service-zones`,
        {
          expected_version: zones.data.version,
          zones: [{ service_region_id: region, postal_code: ZIP_COVERED }],
        },
      ),
    );
    const slot = await act(
      'contractor admin reads the technician',
      contractorAdmin,
      'getTechnician',
      'GET',
      `/technicians/${ref.id}`,
    );
    ok(slot);
    ok(
      await act(
        'technician sets their availability',
        eligible,
        'setMyAvailability',
        'POST',
        `/technicians/${ref.id}/my-availability`,
        {
          expected_version: slot.data.version,
          windows: [
            {
              starts_at: new Date(Date.now() - DAY).toISOString(),
              ends_at: new Date(Date.now() + 30 * DAY).toISOString(),
            },
          ],
        },
      ),
    );
    // the earlier legs' request: still MANUAL_DISPATCH, nothing assigned
    expect(
      (
        await sql<{ state: string }>(
          'SELECT state FROM fulfillment.service_requests WHERE id = $1',
          [requestId],
        )
      )[0]?.state,
    ).toBe('MANUAL_DISPATCH');
    const assignedBefore = await eventsOf(
      'fixora.marketplace_fulfillment.technician_assigned',
      'service_request_id',
      requestId,
    );
    expect(assignedBefore).toEqual([]);
    const action = await proposeAndAuthorize('DISPATCH', 'resolution', {
      action_kind: 'DISPATCH_ASSIGN',
      target_type: 'SERVICE_REQUEST',
      target_id: requestId,
      reason_code: 'NO_ELIGIBLE_TECHNICIAN',
      input: { assignee_technician_id: eligibleTechnicianId },
    });
    assignActionId = action.id;
    const { row, correlationId: executeCorrelation } = await execute('resolution', action);
    expect(row).toMatchObject({ state: 'SUCCEEDED', outcome_code: 'APPLIED' });
    // Fulfillment's own command assigned the recorded technician: one assignment, one event, its audit
    expect(
      (
        await sql<{ state: string }>(
          'SELECT state FROM fulfillment.service_requests WHERE id = $1',
          [requestId],
        )
      )[0]?.state,
    ).toBe('ASSIGNED');
    expect(
      await sql('SELECT technician_id FROM fulfillment.assignments WHERE service_request_id = $1', [
        requestId,
      ]),
    ).toEqual([{ technician_id: eligibleTechnicianId }]);
    const assigned = await eventsOf(
      'fixora.marketplace_fulfillment.technician_assigned',
      'service_request_id',
      requestId,
    );
    expect(assigned, 'TECHNICIAN_ASSIGNED once').toHaveLength(1);
    expect(assigned[0]?.payload_json).toMatchObject({ technician_id: eligibleTechnicianId });
    const owning = await owningAudit('service_request.assign', requestId);
    expect(owning.map((r) => r.actor_id)).toEqual([opsAgent.userId]);
    expect(assigned[0]?.correlation_id).toBe(owning[0]?.correlation_id);
    // the owning command runs in the after-commit step, under the execute call's correlation id
    expect(owning[0]?.correlation_id).toBe(executeCorrelation);
    const attempts = await sql<{
      mode: string;
      outcome_code: string;
      actor_user_id: string | null;
    }>(
      'SELECT mode, outcome_code, actor_user_id FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 ORDER BY attempt_number',
      [requestId],
    );
    expect(attempts.at(-1)).toEqual({
      mode: 'MANUAL',
      outcome_code: 'MANUAL_ASSIGNED',
      actor_user_id: opsAgent.userId,
    });
    // audited in Operations too
    expect(await actionTrail(action.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.succeeded',
    ]);
    await resolveCase('DISPATCH');
  }, 180_000);

  // =================================================================================================
  test('10. D-8 and D-9 credential: a decision proposed on a version the credential has since left is REJECTED with the owning code and changes nothing; then CREDENTIAL_VERIFY at the current version SUCCEEDS through Supply; the case resolved', async () => {
    scenario = '10 credential resolution';
    const credential = await submittedCredential();
    thirdCredentialId = credential.id;
    // D-8: the decision recorded at the submitted version, authorized ...
    const stale = await proposeAndAuthorize('CREDENTIAL', 'proposed on the submitted version', {
      action_kind: 'CREDENTIAL_VERIFY',
      target_type: 'CREDENTIAL',
      target_id: credential.id,
      reason_code: 'EVIDENCE_REVIEWED',
      input: { credential_version: credential.version },
    });
    conflictActionId = stale.id;
    // ... then the credential moves through Supply's own route
    const started = await act(
      'ops agent starts the verification (the credential moves)',
      opsAgent,
      'startCredentialVerification',
      'POST',
      `/manage/credentials/${credential.id}/start-verification`,
      { expected_version: credential.version },
    );
    ok(started);
    const movedVersion = started.data.version as number;
    expect(movedVersion).toBeGreaterThan(credential.version);
    const moved = await world.fingerprint({ credentials: [credential.id] });
    const { row } = await execute('the credential moved', stale);
    expect(row?.state).toBe('REJECTED');
    expect(row?.outcome_code).toBe('VERSION_CONFLICT');
    expect(await world.fingerprint({ credentials: [credential.id] })).toBe(moved);
    expect(
      await eventsOf(
        'fixora.marketplace_supply.credential_verified',
        'credential_id',
        credential.id,
      ),
    ).toEqual([]);
    expect(await owningAudit('credential.verify', credential.id)).toEqual([]);
    expect(await actionTrail(stale.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.rejected',
    ]);
    complete('CREDENTIAL', 'refused action');
    // D-9: the decision at the version the credential holds now, proposed and authorized by a staff
    // member who holds the three manual-action keys but not credential.verify (D-10, D-26)
    const action = await proposeAndAuthorize(
      'CREDENTIAL',
      'resolution',
      {
        action_kind: 'CREDENTIAL_VERIFY',
        target_type: 'CREDENTIAL',
        target_id: credential.id,
        reason_code: 'EVIDENCE_REVIEWED',
        input: { credential_version: movedVersion },
      },
      keysOnly,
    );
    verifyActionId = action.id;
    const before = {
      operations: await operationsFingerprint(),
      credential: await world.fingerprint({ credentials: [credential.id] }),
    };
    const calls = a().operationsPorts.calls;
    refused(
      await act(
        'staff without credential.verify executes CREDENTIAL_VERIFY',
        keysOnly,
        'executeOpsManualAction',
        'POST',
        `${M}/manual-actions/${action.id}/execution`,
        { expected_version: action.version },
      ),
      403,
      'AUTH_FORBIDDEN',
    );
    expect(await operationsFingerprint()).toBe(before.operations);
    expect(await world.fingerprint({ credentials: [credential.id] })).toBe(before.credential);
    expect(a().operationsPorts.calls).toBe(calls);
    expect(await actionRow(action.id)).toMatchObject({
      state: 'AUTHORIZED',
      version: action.version,
    });
    // the ops agent, who holds the owning key, executes it
    const done = await execute('resolution', action);
    expect(done.row).toMatchObject({ state: 'SUCCEEDED', outcome_code: 'APPLIED' });
    expect(
      (
        await sql<{ status: string }>('SELECT status FROM supply.credentials WHERE id = $1', [
          credential.id,
        ])
      )[0]?.status,
    ).toBe('VERIFIED');
    const verified = await eventsOf(
      'fixora.marketplace_supply.credential_verified',
      'credential_id',
      credential.id,
    );
    expect(verified, 'CREDENTIAL_VERIFIED once').toHaveLength(1);
    const owning = await owningAudit('credential.verify', credential.id);
    expect(owning.map((r) => r.actor_id)).toEqual([opsAgent.userId]);
    expect(verified[0]?.correlation_id).toBe(owning[0]?.correlation_id);
    expect(owning[0]?.correlation_id).toBe(done.correlationId);
    expect(await actionTrail(action.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.succeeded',
    ]);
    // the verification opened no case and added no signal: the case holds its two rejections
    expect(await signalsOf(caseOf('CREDENTIAL').id)).toHaveLength(2);
    const history = await act(
      'ops agent reads the CREDENTIAL case manual-action history',
      opsAgent,
      'getOpsCaseManualActions',
      'GET',
      `${M}/cases/${caseOf('CREDENTIAL').id}/manual-actions`,
    );
    ok(history);
    expect(
      Object.fromEntries(
        (history.data.manual_actions as ActionView[]).map((v) => [v.id, [v.state, v.outcome_code]]),
      ),
    ).toEqual({
      [stale.id]: ['REJECTED', 'VERSION_CONFLICT'],
      [action.id]: ['SUCCEEDED', 'APPLIED'],
    });
    await resolveCase('CREDENTIAL');
  }, 180_000);

  // =================================================================================================
  test('11. D-9 notification failure: no re-send kind exists (G-OPS-006-1), so a proposed re-send is refused and writes nothing; the person records what was done and resolves the case with no action; the notice stays FAILED_FINAL', async () => {
    scenario = '11 notification resolution';
    const found = caseOf('NOTIFICATION_FAILURE');
    const read = await act(
      'ops agent reads the NOTIFICATION_FAILURE case',
      opsAgent,
      'getOpsCase',
      'GET',
      `${M}/cases/${found.id}`,
    );
    ok(read);
    found.version = (read.data.case as CaseView).version;
    // the refused action of this source: no kind is declared for a notice, so Operations refuses the
    // proposal itself; neither the case nor the notice is written
    const notice = await noticeFingerprint(failedNoticeId);
    const operations = await operationsFingerprint();
    refused(
      await act(
        'ops agent proposes to send the notice again',
        opsAgent,
        'proposeOpsManualAction',
        'POST',
        `${M}/cases/${found.id}/manual-actions`,
        {
          action_kind: 'NOTIFICATION_RESEND',
          target_type: 'NOTIFICATION',
          target_id: failedNoticeId,
          reason_code: 'VS009_FIXTURE',
          expected_version: found.version,
        },
      ),
      400,
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    );
    expect(await noticeFingerprint(failedNoticeId)).toBe(notice);
    expect(await operationsFingerprint()).toBe(operations);
    complete('NOTIFICATION_FAILURE', 'refused action');
    const noted = await act(
      'ops agent records what was done',
      opsAgent,
      'addOpsCaseNote',
      'POST',
      `${M}/cases/${found.id}/notes`,
      {
        expected_version: found.version,
        body_text:
          'VS009 fixture note: the homeowner reads the result on the result screen; no resend (OD-W7-19).',
      },
    );
    ok(noted);
    found.version = (noted.data.case as CaseView).version;
    await resolveCase('NOTIFICATION_FAILURE');
    const history = await act(
      'ops agent reads the NOTIFICATION_FAILURE case manual-action history',
      opsAgent,
      'getOpsCaseManualActions',
      'GET',
      `${M}/cases/${found.id}/manual-actions`,
    );
    ok(history);
    expect(history.data.manual_actions).toEqual([]);
    expect(
      await sql('SELECT id FROM operations.manual_actions WHERE ops_case_id = $1', [found.id]),
    ).toEqual([]);
    expect(
      (
        await sql<{ state: string }>('SELECT state FROM engagement.notifications WHERE id = $1', [
          failedNoticeId,
        ])
      )[0]?.state,
    ).toBe('FAILED_FINAL');
    expect(
      await sql<{ n: number }>(
        'SELECT count(*)::int AS n FROM engagement.delivery_attempts WHERE notification_id = $1',
        [failedNoticeId],
      ),
    ).toEqual([{ n: 1 }]);
  }, 120_000);

  // =================================================================================================
  test('12. evidence: every step has a correlation id in the API request log; each case audit trail matches its commands; the record is written', async () => {
    scenario = '12 evidence';
    // box 1: the sources whose every leg was completed above are the ones the shared table names
    expect(
      [...completed]
        .filter(([, legs]) => LEGS.every((leg) => legs.has(leg)))
        .map(([kind]) => CONSUMER[kind])
        .sort(),
    ).toEqual(sourcesProvedBy(VS_009_SUITES.first));
    const lines = requestLines(a().sink);
    const calls = evidence.filter((e) => e.status !== null);
    expect(calls.length).toBeGreaterThan(40);
    for (const e of calls) {
      expect(e.correlation_id, `step ${String(e.n)} ${e.step}`).toMatch(/^[0-9a-f-]{36}$/);
      expect(
        lines.some(
          (l) =>
            l.correlation_id === e.correlation_id &&
            l.operation_id === e.operation &&
            l.status === e.status &&
            // a sign-in refused before the actor is resolved (401) names no actor
            l.actor_id === (e.status === 401 ? undefined : e.actor_user_id),
        ),
        `the request log line of step ${String(e.n)} ${e.step}`,
      ).toBe(true);
    }
    // each source's correlation reaches its case's audit and outbox rows (D-3)
    for (const kind of KINDS) {
      const source = sources.get(kind);
      const found = caseOf(kind);
      const created = await caseCreatedEvents(found.id);
      expect(created.map((r) => r.correlation_id)).toEqual([source?.correlationId]);
      const trail = await caseTrail(found.id);
      const first = trail.filter((r) => r.action === 'operations.case.created');
      expect(first.map((r) => r.correlation_id)).toEqual([source?.correlationId]);
      // the final check of D-11: the case's trail is exactly the commands run on it, each by its actor
      const people = trail.filter((r) => r.actor_id === opsAgent.userId).map((r) => r.action);
      const system = trail.filter((r) => r.actor_id !== opsAgent.userId);
      expect(new Set(system.map((r) => r.actor_id))).toEqual(
        new Set([systemActorId(CONSUMER[kind])]),
      );
      expect(system.map((r) => r.action).sort()).toEqual(
        [
          'operations.case.created',
          ...Array<string>((await signalsOf(found.id)).length).fill(
            'operations.case.signal-recorded',
          ),
        ].sort(),
      );
      expect(people.filter((x) => x === 'operations.case.assigned')).toHaveLength(1);
      expect(people.filter((x) => x === 'operations.case.resolved')).toHaveLength(1);
      expect(new Set(people), `${kind}: the ops agent's actions on the case`).toEqual(
        new Set([
          'operations.case.viewed',
          'operations.case.assigned',
          'operations.case.resolved',
          ...(kind === 'NOTIFICATION_FAILURE' ? ['operations.case.note-added'] : []),
        ]),
      );
    }
    // every action of the slice: each trail is the commands run on it, by the ops agent
    const done = [
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
    ];
    for (const [id, expected] of [
      [refusedActionId, [...done, 'operations.manual-action.rejected']],
      [timedOutActionId, done],
      [staleActionId, [...done, 'operations.manual-action.rejected']],
      [assignActionId, [...done, 'operations.manual-action.succeeded']],
      [conflictActionId, [...done, 'operations.manual-action.rejected']],
      [verifyActionId, [...done, 'operations.manual-action.succeeded']],
    ] as const) {
      expect(await actionTrail(id)).toEqual(expected);
      // each row by the person whose call wrote it, under that call's correlation id; the answer row
      // (succeeded or rejected) is written by the after-commit step, which runs under the execute
      // call's correlation id
      const tracked = callsOf.get(id);
      if (tracked === undefined) throw new Error(`no calls tracked for ${id}`);
      const rows = await actionTrailRows(id);
      expect(
        rows.map((r) => [r.action, r.actor_id, r.correlation_id]),
        `the trail of action ${id}`,
      ).toEqual(
        rows.map((r) => {
          const proposal = r.action.endsWith('.proposed') || r.action.endsWith('.authorized');
          return [
            r.action,
            proposal ? tracked.proposer : opsAgent.userId,
            r.action.endsWith('.proposed')
              ? tracked.proposed
              : r.action.endsWith('.authorized')
                ? tracked.authorized
                : tracked.executed,
          ];
        }),
      );
    }
    expect(callsOf.get(verifyActionId)?.proposer).toBe(keysOnly.userId);
    // FIX-VS-005 8a: every successful hop's correlation id leads to exactly the events it left, by
    // its actor (a person's events; the intake's own events carry the system actor of its consumer)
    const hops = evidence.filter(
      (e) => e.status !== null && e.status < 300 && e.correlation_id !== null,
    );
    const seen = new Set<string>();
    // FIX-OPS-004 Part C: the after-commit step of an execute publishes MANUAL_ACTION_EXECUTED for a
    // SUCCEEDED answer and MANUAL_ACTION_FAILED for a FAILED or REJECTED one, under the execute call's
    // correlation id; an action still EXECUTING (the port never answered) has published neither
    const executedBy = new Map(
      [...callsOf].flatMap(([id, calls]) =>
        calls.executed === undefined ? [] : [[calls.executed, id] as const],
      ),
    );
    const finishedEventsOf = async (correlationId: string | null): Promise<string[]> => {
      const id = correlationId === null ? undefined : executedBy.get(correlationId);
      if (id === undefined) throw new Error(`no execute tracked for ${String(correlationId)}`);
      const state = (await actionRow(id))?.state;
      if (state === 'SUCCEEDED') return ['fixora.operations.manual_action_executed'];
      if (state === 'FAILED' || state === 'REJECTED')
        return ['fixora.operations.manual_action_failed'];
      return [];
    };
    for (const hop of hops) {
      const events = await sql<{ event_type: string; actor_type: string; actor_id: string | null }>(
        "SELECT event_type, actor_type, actor_id FROM platform.outbox_events WHERE correlation_id = $1 AND actor_type <> 'system' ORDER BY recorded_at, id",
        [hop.correlation_id],
      );
      for (const e of events) {
        expect([hop.step, e.actor_type, e.actor_id]).toEqual([hop.step, 'user', hop.actor_user_id]);
      }
      const expected =
        hop.operation === 'executeOpsManualAction'
          ? [...(EVENTS_OF_STEP[hop.step] ?? []), ...(await finishedEventsOf(hop.correlation_id))]
          : (EVENTS_OF_OPERATION[hop.operation] ?? []);
      expect([hop.step, events.map((e) => e.event_type)]).toEqual([hop.step, expected]);
      for (const type of expected) seen.add(type);
    }
    // every pinned event was seen, so the map is not stale
    expect([...seen].sort()).toEqual(
      [
        ...new Set(
          [
            ...Object.values(EVENTS_OF_OPERATION),
            ...Object.values(EVENTS_OF_STEP),
            // both answers of an execute occur in this proof (FIX-OPS-004 Part C)
            ['fixora.operations.manual_action_executed', 'fixora.operations.manual_action_failed'],
          ].flat(),
        ),
      ].sort(),
    );
    // FIX-VS-005 8b: a refused call leaves no event
    const refusals = evidence.filter(
      (e) => e.status !== null && e.status >= 400 && e.correlation_id !== null,
    );
    expect(refusals.length).toBeGreaterThanOrEqual(30);
    const ids = refusals.flatMap((e) => (e.correlation_id === null ? [] : [e.correlation_id]));
    expect(
      await sql(
        'SELECT event_type FROM platform.outbox_events WHERE correlation_id = ANY($1::uuid[])',
        [`{${ids.join(',')}}`],
      ),
    ).toEqual([]);
    // the credentials' trails: submitted by the contractor admin, then reviewed by the ops agent (two
    // rejected through the routes, the third verified through the manual action)
    for (const id of [firstCredentialId, secondCredentialId, thirdCredentialId]) {
      const rows = await sql<{ action: string; actor_id: string }>(
        'SELECT action, actor_id FROM platform.audit_events WHERE resource_id = $1 ORDER BY occurred_at, audit_id',
        [id],
      );
      expect(new Set(rows.map((r) => r.actor_id))).toEqual(
        new Set([contractorAdmin.userId, opsAgent.userId]),
      );
      expect(rows.filter((r) => r.actor_id === opsAgent.userId).map((r) => r.action)).toHaveLength(
        2,
      );
    }
    // the stand-in and the failure never reached the business fact: the result case stands
    expect(
      (
        await sql<{ state: string }>('SELECT state FROM engagement.notifications WHERE id = $1', [
          failedNoticeId,
        ])
      )[0]?.state,
    ).toBe('FAILED_FINAL');
    expect(failingCaseId).not.toBe('');
    // no token or wording in the worker output or the record
    const output = w().text();
    const record = JSON.stringify(evidence);
    expect(output).not.toContain(WORDING);
    for (const who of [owner, opsAgent, platformAdmin, technicianWho, contractorAdmin]) {
      const token = who.principal?.token;
      expect(token, who.name).toBeDefined();
      expect(output).not.toContain(token ?? 'never');
      expect(record).not.toContain(token ?? 'never');
    }
    const table = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status ?? '-')}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at} | ${e.correlation_id ?? '-'}`,
    );
    process.stdout.write(
      `FIX-VS-009 part 1 evidence (${String(evidence.length)} steps)\n${table.join('\n')}\n`,
    );
    expect(new Set(evidence.map((e) => e.n)).size).toBe(evidence.length);
    // the completion record's table: one JSON line per run, written when VS009_EVIDENCE_FILE is set
    const file = process.env.VS009_EVIDENCE_FILE;
    if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
  });
});
