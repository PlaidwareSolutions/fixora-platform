import { randomUUID } from 'node:crypto';

import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-OPS-002 Part 1 over the real pipeline, PostgreSQL and the real Customer & Identity
 * `Authorizer` (plan sections 3 and 5):
 *
 * - a `platform_admin` runs a case from creation to closure through the eleven routes;
 * - invariant 5: assigning a case to a person who holds no key does not let them act, and their
 *   refused attempts write nothing;
 * - every route is refused (403) to a user with no role, and (staff rules) to an administrator signed
 *   in with one factor;
 * - an `ops_agent` (OD-W8-03 B; its eight links seeded by FIX-ID-009's 0102, lead ruling of
 *   2026-11-30) works a case end to end and is refused the manual-action and risk write routes;
 * - escalation takes only the owner’s reasons (OD-OPS-002-01, founder round 34 item 4);
 * - an idempotent replay returns the stored answer and opens no second case;
 * - a note's text never reaches an audit row.
 */
const BASE = '/api/v1/manage/ops';
const NEEDLE = 'NEEDLE-ops-route-note-8f2e';

describe('FIX-OPS-002 Part 1: the Operations case and queue routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId = '';
  let nobody: Principal;
  let nobodyId = '';
  let opsAgent: Principal;
  let opsAgentId = '';

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
      [userId, roleKey],
    );
  }

  const call = (
    principal: Principal | undefined,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    key?: string,
  ) =>
    a().call({
      operationId,
      method,
      path: `${BASE}${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(body === undefined ? {} : { body }),
      ...(key === undefined ? {} : { key }),
    });

  const create = (principal: Principal, subjectId = randomUUID(), key?: string) =>
    call(
      principal,
      'createOpsCase',
      'POST',
      '/cases',
      { case_kind: 'DISPATCH', subject_type: 'SERVICE_REQUEST', subject_id: subjectId },
      key,
    );
  const caseOf = (data: Record<string, unknown>) =>
    data.case as { id: string; version: number; state: string; ops_queue_id: string };
  const caseRow = async (id: string) =>
    (
      await a().admin.rows<{ state: string; version: number }>(
        'SELECT state, version FROM operations.ops_cases WHERE id = $1',
        [id],
      )
    )[0];
  const auditCount = async (actorId: string) =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          "SELECT count(*)::text AS n FROM platform.audit_events WHERE actor_id = $1 AND action LIKE 'operations.%'",
          [actorId],
        )
      )[0]?.n,
    );

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
      },
    });
    const first = await activeUser(a());
    admin = first.principal;
    adminId = first.userId;
    await assignRole(adminId, 'platform_admin');
    const second = await activeUser(a());
    nobody = second.principal;
    nobodyId = second.userId;
    // OD-W8-03 B: ops_agent and its links are seeded by FIX-ID-009's 0102
    const agent = await activeUser(a());
    opsAgent = agent.principal;
    opsAgentId = agent.userId;
    await assignRole(agent.userId, 'ops_agent');
    // the real Customer & Identity Authorizer over the seeded keys (migration identity-operations-permissions)
    a().authorizer.useReal();
  }, 120_000);

  afterAll(async () => {
    await api?.close();
  });

  test('a platform_admin runs a case from creation to closure through the routes', async () => {
    const queues = await call(admin, 'listOpsQueues', 'GET', '/queues');
    expect(queues.status, JSON.stringify(queues.body)).toBe(200);
    const keys = (queues.data.queues as { queue_key: string }[]).map((q) => q.queue_key);
    expect(keys).toEqual(expect.arrayContaining(['DISPATCH', 'CREDENTIAL', 'SAFETY']));

    const created = await create(admin);
    expect(created.status).toBe(201);
    const opened = caseOf(created.data);
    expect(opened).toMatchObject({ state: 'OPEN', version: 1 });

    const page = await call(
      admin,
      'listOpsQueueCases',
      'GET',
      `/queues/${opened.ops_queue_id}/cases?limit=100`,
    );
    expect(page.status).toBe(200);
    expect((page.data.cases as { id: string }[]).map((c) => c.id)).toContain(opened.id);

    const taken = await call(admin, 'assignOpsCase', 'POST', `/cases/${opened.id}/assignment`, {
      assignee_user_id: adminId,
      expected_version: 1,
    });
    expect(taken.status).toBe(200);
    expect(caseOf(taken.data)).toMatchObject({ state: 'ASSIGNED', version: 3 });

    const note = await call(admin, 'addOpsCaseNote', 'POST', `/cases/${opened.id}/notes`, {
      body_text: `${NEEDLE} called the customer`,
      expected_version: 3,
    });
    expect(note.status).toBe(200);
    expect(note.data.note_id).toEqual(expect.any(String));

    const view = await call(admin, 'getOpsCase', 'GET', `/cases/${opened.id}`);
    expect(view.status).toBe(200);
    expect((view.data.notes as { body_text: string }[])[0]?.body_text).toContain(NEEDLE);
    expect((view.data.current_assignment as { assignee_user_id: string }).assignee_user_id).toBe(
      adminId,
    );

    const sla = await call(admin, 'getOpsCaseSlaStatus', 'GET', `/cases/${opened.id}/sla-status`);
    expect(sla.status).toBe(200);
    expect(Object.keys(sla.data).sort()).toEqual([
      'age_seconds',
      'case_id',
      'measured_at',
      'opened_at',
      'state',
    ]);
    const actions = await call(
      admin,
      'getOpsCaseManualActions',
      'GET',
      `/cases/${opened.id}/manual-actions`,
    );
    expect(actions.data).toEqual({ case_id: opened.id, manual_actions: [] });

    const resolved = await call(admin, 'resolveOpsCase', 'POST', `/cases/${opened.id}/resolution`, {
      expected_version: 4,
    });
    expect(caseOf(resolved.data)).toMatchObject({ state: 'RESOLVED', version: 5 });
    const closed = await call(admin, 'closeOpsCase', 'POST', `/cases/${opened.id}/closure`, {
      expected_version: 5,
    });
    expect(caseOf(closed.data)).toMatchObject({ state: 'CLOSED', version: 6 });

    const audits = await a().admin.rows<{ action: string; summary: string }>(
      "SELECT action, coalesce(before_summary::text, '') || coalesce(after_summary::text, '') || coalesce(reason, '') AS summary FROM platform.audit_events WHERE resource_type = 'ops_case' AND resource_id = $1 ORDER BY occurred_at, audit_id",
      [opened.id],
    );
    expect(audits.map((r) => r.action)).toEqual([
      'operations.case.created',
      'operations.case.assigned',
      'operations.case.note-added',
      'operations.case.viewed',
      'operations.case.resolved',
      'operations.case.closed',
    ]);
    expect(audits.some((r) => r.summary.includes(NEEDLE))).toBe(false);
  });

  test('GetOpsCase on a fresh case answers current_assignment null and writes one viewed row with note_count 0', async () => {
    const opened = caseOf((await create(admin)).data);
    const before = Number(
      (
        await a().admin.rows<{ n: string }>(
          "SELECT count(*)::text AS n FROM platform.audit_events WHERE action = 'operations.case.viewed' AND resource_id = $1",
          [opened.id],
        )
      )[0]?.n,
    );
    expect(before).toBe(0);
    // the harness checks every answer against the contract's response schema
    const view = await call(admin, 'getOpsCase', 'GET', `/cases/${opened.id}`);
    expect(view.status).toBe(200);
    expect(Object.keys(view.data)).toContain('current_assignment');
    expect(view.data.current_assignment).toBeNull();
    const rows = await a().admin.rows<{ actor_id: string; after_summary: unknown }>(
      "SELECT actor_id, after_summary FROM platform.audit_events WHERE action = 'operations.case.viewed' AND resource_id = $1",
      [opened.id],
    );
    expect(rows).toEqual([{ actor_id: adminId, after_summary: { version: 1, note_count: 0 } }]);
  });

  test('invariant 5: a person assigned a case who holds no key cannot act on it, and writes nothing', async () => {
    const opened = caseOf((await create(admin)).data);
    const assigned = await call(admin, 'assignOpsCase', 'POST', `/cases/${opened.id}/assignment`, {
      assignee_user_id: nobodyId,
      expected_version: 1,
    });
    expect(assigned.status).toBe(200);
    const before = await caseRow(opened.id);
    const attempts = [
      call(nobody, 'getOpsCase', 'GET', `/cases/${opened.id}`),
      call(nobody, 'addOpsCaseNote', 'POST', `/cases/${opened.id}/notes`, {
        body_text: 'mine now',
        expected_version: 3,
      }),
      call(nobody, 'resolveOpsCase', 'POST', `/cases/${opened.id}/resolution`, {
        expected_version: 3,
      }),
      call(nobody, 'assignOpsCase', 'POST', `/cases/${opened.id}/assignment`, {
        assignee_user_id: randomUUID(),
        expected_version: 3,
      }),
    ];
    for (const result of await Promise.all(attempts)) {
      expect(result.status).toBe(403);
      expect(result.code).toBe('AUTH_FORBIDDEN');
    }
    expect(await caseRow(opened.id)).toEqual(before);
    expect(await auditCount(nobodyId)).toBe(0);
  });

  test('every route is refused to a user with no role and to one sign-in factor', async () => {
    const opened = caseOf((await create(admin)).data);
    const id = opened.id;
    const routes: [string, 'GET' | 'POST', string, unknown?][] = [
      ['listOpsQueues', 'GET', '/queues'],
      ['listOpsQueueCases', 'GET', `/queues/${opened.ops_queue_id}/cases`],
      [
        'createOpsCase',
        'POST',
        '/cases',
        { case_kind: 'DISPATCH', subject_type: 'SERVICE_REQUEST', subject_id: randomUUID() },
      ],
      ['getOpsCase', 'GET', `/cases/${id}`],
      ['getOpsCaseSlaStatus', 'GET', `/cases/${id}/sla-status`],
      ['getOpsCaseManualActions', 'GET', `/cases/${id}/manual-actions`],
      ['getOpsCaseTimeline', 'GET', `/cases/${id}/timeline`],
      [
        'assignOpsCase',
        'POST',
        `/cases/${id}/assignment`,
        { assignee_user_id: randomUUID(), expected_version: 1 },
      ],
      [
        'escalateOpsCase',
        'POST',
        `/cases/${id}/escalations`,
        { reason_code: 'ANY', expected_version: 1 },
      ],
      ['addOpsCaseNote', 'POST', `/cases/${id}/notes`, { body_text: 'x', expected_version: 1 }],
      ['resolveOpsCase', 'POST', `/cases/${id}/resolution`, { expected_version: 1 }],
      ['closeOpsCase', 'POST', `/cases/${id}/closure`, { expected_version: 1 }],
    ];
    for (const [operationId, method, path, body] of routes) {
      const result = await call(nobody, operationId, method, path, body);
      expect(result.status, operationId).toBe(403);
      expect(result.code, operationId).toBe('AUTH_FORBIDDEN');
      const weak = await call(sessionAs(admin, 'one-factor'), operationId, method, path, body);
      expect(weak.status, `${operationId} one factor`).toBe(401);
      expect(weak.code, `${operationId} one factor`).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect((await call(undefined, operationId, method, path, body)).status).toBe(401);
    }
    expect(await caseRow(id)).toEqual({ state: 'OPEN', version: 1 });
  });

  test('OD-W8-03 B (FIX-ID-009 0102): an ops_agent works a case end to end and is refused the manual-action and risk write routes', async () => {
    const queues = await call(opsAgent, 'listOpsQueues', 'GET', '/queues');
    expect(queues.status, JSON.stringify(queues.body)).toBe(200);
    const created = await create(opsAgent);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const opened = caseOf(created.data);
    const page = await call(
      opsAgent,
      'listOpsQueueCases',
      'GET',
      `/queues/${opened.ops_queue_id}/cases?limit=100`,
    );
    expect((page.data.cases as { id: string }[]).map((c) => c.id)).toContain(opened.id);
    const taken = await call(opsAgent, 'assignOpsCase', 'POST', `/cases/${opened.id}/assignment`, {
      assignee_user_id: opsAgentId,
      expected_version: 1,
    });
    expect(caseOf(taken.data)).toMatchObject({ state: 'ASSIGNED', version: 3 });
    // the escalation is authorised and one of the owner's reasons (founder round 34 item 4)
    const escalated = await call(
      opsAgent,
      'escalateOpsCase',
      'POST',
      `/cases/${opened.id}/escalations`,
      { reason_code: 'NEEDS_ADMINISTRATOR', expected_version: 3 },
    );
    expect(escalated.status, JSON.stringify(escalated.body)).toBe(200);
    expect(caseOf(escalated.data)).toMatchObject({ state: 'ESCALATED', version: 5 });
    const note = await call(opsAgent, 'addOpsCaseNote', 'POST', `/cases/${opened.id}/notes`, {
      body_text: 'called the customer',
      expected_version: 5,
    });
    expect(note.status, JSON.stringify(note.body)).toBe(200);
    for (const [operationId, path] of [
      ['getOpsCase', `/cases/${opened.id}`],
      ['getOpsCaseSlaStatus', `/cases/${opened.id}/sla-status`],
      ['getOpsCaseManualActions', `/cases/${opened.id}/manual-actions`],
      ['getOpsCaseTimeline', `/cases/${opened.id}/timeline`],
    ] as const) {
      expect((await call(opsAgent, operationId, 'GET', path)).status, operationId).toBe(200);
    }
    const resolved = await call(
      opsAgent,
      'resolveOpsCase',
      'POST',
      `/cases/${opened.id}/resolution`,
      {
        expected_version: 6,
      },
    );
    expect(caseOf(resolved.data)).toMatchObject({ state: 'RESOLVED', version: 7 });
    const closed = await call(opsAgent, 'closeOpsCase', 'POST', `/cases/${opened.id}/closure`, {
      expected_version: 7,
    });
    expect(caseOf(closed.data)).toMatchObject({ state: 'CLOSED', version: 8 });
    expect(await auditCount(opsAgentId)).toBeGreaterThanOrEqual(7);

    // owning-domain and risk write routes (keys ops_agent does not hold): refused by the Authorizer, nothing
    // written. The payment routes are not mounted in this harness (no Commerce application); that
    // ops_agent holds no payment key is proved by the seeds exact set and the authorization matrix
    const before = await auditCount(opsAgentId);
    for (const [operationId, path, body] of [
      [
        'closeWorkOrderAfterAssignmentEnded',
        `/api/v1/manage/work-orders/${randomUUID()}/close-after-assignment-ended`,
        { expected_version: 1, reason_code: 'ANY' },
      ],
      [
        'overrideEligibilityBlock',
        `/api/v1/manage/eligibility-blocks/${randomUUID()}/override`,
        { expected_version: 1, reason: 'Probe' },
      ],
      [
        'createEligibilityBlock',
        '/api/v1/manage/eligibility-blocks',
        { subject_type: 'technician', subject_id: randomUUID(), reason: 'Probe' },
      ],
    ] as const) {
      const refused = await a().call({
        operationId,
        method: 'POST',
        path,
        principal: opsAgent,
        body,
      });
      expect([refused.status, refused.code], operationId).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect(await auditCount(opsAgentId)).toBe(before);
  });

  test('OD-OPS-002-01: a reason outside the owner’s list is refused, writing nothing', async () => {
    const opened = caseOf((await create(admin)).data);
    const refused = await call(
      admin,
      'escalateOpsCase',
      'POST',
      `/cases/${opened.id}/escalations`,
      {
        reason_code: 'NEEDS_SENIOR_REVIEW',
        expected_version: 1,
      },
    );
    expect(refused.status).toBe(400);
    expect(refused.code).toBe('OPERATIONS_ESCALATION_REASON_UNKNOWN');
    expect(await caseRow(opened.id)).toEqual({ state: 'OPEN', version: 1 });
  });

  test('FIX-OPSW-002 D-1, D-2: assignee=me is the signed-in caller, my_case_count matches the database, and the filters are checked', async () => {
    const mine = caseOf((await create(opsAgent)).data);
    const theirs = caseOf((await create(admin)).data);
    const queueId = mine.ops_queue_id;
    for (const [who, id, target] of [
      [opsAgent, opsAgentId, mine],
      [admin, adminId, theirs],
    ] as const) {
      const taken = await call(who, 'assignOpsCase', 'POST', `/cases/${target.id}/assignment`, {
        assignee_user_id: id,
        expected_version: 1,
      });
      expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    }
    const page = (who: Principal, query: string) =>
      call(who, 'listOpsQueueCases', 'GET', `/queues/${queueId}/cases?${query}`);
    const ids = (r: { data: Record<string, unknown> }) =>
      (r.data.cases as { id: string }[]).map((c) => c.id);

    const agentsOwn = await page(opsAgent, 'assignee=me&limit=100');
    expect(agentsOwn.status, JSON.stringify(agentsOwn.body)).toBe(200);
    expect(ids(agentsOwn)).toContain(mine.id);
    expect(ids(agentsOwn)).not.toContain(theirs.id);
    const adminsOwn = await page(admin, 'assignee=me&state=ASSIGNED&order=newest&limit=100');
    expect(ids(adminsOwn)).toContain(theirs.id);
    expect(ids(adminsOwn)).not.toContain(mine.id);
    const unassigned = await page(opsAgent, 'assignee=unassigned&limit=100');
    expect(ids(unassigned)).not.toContain(mine.id);
    expect(ids(unassigned)).not.toContain(theirs.id);

    const counts = await a().admin.rows<{ n: number }>(
      `SELECT count(*)::integer AS n FROM operations.ops_cases c
       JOIN operations.ops_assignments a ON a.ops_case_id = c.id AND a.ended_at IS NULL
       WHERE c.ops_queue_id = $1 AND c.state <> 'CLOSED' AND a.assignee_user_id = $2`,
      [queueId, opsAgentId],
    );
    const listed = await call(opsAgent, 'listOpsQueues', 'GET', '/queues');
    const queue = (listed.data.queues as { id: string; my_case_count: number }[]).find(
      (q) => q.id === queueId,
    );
    expect(queue?.my_case_count).toBe(counts[0]?.n);
    expect(ids(await page(opsAgent, 'assignee=me&limit=100'))).toHaveLength(counts[0]?.n ?? -1);

    for (const [query, field] of [
      [`assignee=${adminId}`, 'assignee'],
      ['state=CLOSED', 'state'],
      ['order=random', 'order'],
      ['assignee=me&assignee=me', 'assignee'],
      [`assignee_user_id=${adminId}`, 'assignee_user_id'],
    ] as const) {
      const refused = await page(opsAgent, query);
      expect(refused.status, query).toBe(400);
      expect(refused.code, query).toBe('OPERATIONS_REQUEST_INVALID');
      expect(JSON.stringify(refused.body), query).toContain(field);
    }
  });

  test('an idempotent replay returns the stored answer and opens no second case; a duplicate is refused', async () => {
    const subjectId = randomUUID();
    const key = randomUUID();
    const first = await create(admin, subjectId, key);
    const replay = await create(admin, subjectId, key);
    expect(replay.status).toBe(201);
    expect(caseOf(replay.data).id).toBe(caseOf(first.data).id);
    const duplicate = await create(admin, subjectId);
    expect(duplicate.status).toBe(409);
    expect(duplicate.code).toBe('OPERATIONS_CASE_DUPLICATE');
    const rows = await a().admin.rows('SELECT id FROM operations.ops_cases WHERE subject_id = $1', [
      subjectId,
    ]);
    expect(rows).toHaveLength(1);
  });

  test('G-OPS-004-9 D-7: staff open a SAFETY case about an incident by hand; another kind refuses that subject', async () => {
    const subject = { subject_type: 'INCIDENT', subject_id: randomUUID() };
    const opened = await call(admin, 'createOpsCase', 'POST', '/cases', {
      case_kind: 'SAFETY',
      ...subject,
    });
    expect(opened.status).toBe(201);
    expect(caseOf(opened.data).state).toBe('OPEN');
    const refused = await call(admin, 'createOpsCase', 'POST', '/cases', {
      case_kind: 'COMPLAINT_CLAIM',
      ...subject,
    });
    expect(refused.status).toBe(400);
    const rows = await a().admin.rows(
      'SELECT case_kind FROM operations.ops_cases WHERE subject_id = $1',
      [subject.subject_id],
    );
    expect(rows).toEqual([{ case_kind: 'SAFETY' }]);
  });

  test('G-OPS-004-10: an incident case comes first on a page of one, the queue list says nobody took it, and a person without the key learns nothing', async () => {
    const open = (subjectType: string) =>
      call(admin, 'createOpsCase', 'POST', '/cases', {
        case_kind: 'SAFETY',
        subject_type: subjectType,
        subject_id: randomUUID(),
      });
    const queueId = caseOf((await open('WORK_ORDER')).data).ops_queue_id;
    interface Facts {
      id: string;
      untaken_incident_count: number;
      newest_untaken_incident_opened_at: string | null;
    }
    const factsOf = async (who: Principal) => {
      const listed = await call(who, 'listOpsQueues', 'GET', '/queues');
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      const found = (listed.data.queues as Facts[]).find((q) => q.id === queueId);
      if (found === undefined) throw new Error('no queue');
      return found;
    };
    const before = await factsOf(opsAgent);
    const incident = caseOf((await open('INCIDENT')).data);
    const after = await factsOf(opsAgent);
    expect(after.untaken_incident_count).toBe(before.untaken_incident_count + 1);
    expect(after.newest_untaken_incident_opened_at).not.toBeNull();
    for (const order of ['oldest', 'newest']) {
      const page = await call(
        opsAgent,
        'listOpsQueueCases',
        'GET',
        `/queues/${queueId}/cases?limit=1&order=${order}`,
      );
      expect(page.status).toBe(200);
      expect((page.data.cases as { subject_type: string }[]).map((c) => c.subject_type)).toEqual([
        'INCIDENT',
      ]);
      expect(page.data.has_more).toBe(true);
    }
    for (const path of ['/queues', `/queues/${queueId}/cases`]) {
      const operation = path === '/queues' ? 'listOpsQueues' : 'listOpsQueueCases';
      const refused = await call(nobody, operation, 'GET', path);
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).not.toMatch(/incident/i);
    }
    const taken = await call(
      opsAgent,
      'assignOpsCase',
      'POST',
      `/cases/${incident.id}/assignment`,
      {
        assignee_user_id: opsAgentId,
        expected_version: incident.version,
      },
    );
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect((await factsOf(opsAgent)).untaken_incident_count).toBe(before.untaken_incident_count);
  });

  test('a versioned command without expected_version, an unknown body key or query parameter is refused 400', async () => {
    const opened = caseOf((await create(admin)).data);
    const missing = await call(
      admin,
      'resolveOpsCase',
      'POST',
      `/cases/${opened.id}/resolution`,
      {},
    );
    expect(missing.status).toBe(400);
    const extra = await call(admin, 'closeOpsCase', 'POST', `/cases/${opened.id}/closure`, {
      expected_version: 1,
      state: 'CLOSED',
    });
    expect(extra.status).toBe(400);
    const query = await call(admin, 'getOpsCase', 'GET', `/cases/${opened.id}?notes=all`);
    expect(query.status).toBe(400);
    expect(query.code).toBe('OPERATIONS_REQUEST_INVALID');
    expect(await caseRow(opened.id)).toEqual({ state: 'OPEN', version: 1 });
  });

  test('FIX-OPS-004 Part A2 D-17: the timeline route pages the subject’s entries oldest first and checks its query', async () => {
    const subjectId = randomUUID();
    const opened = caseOf((await create(opsAgent, subjectId)).data);
    const other = randomUUID();
    let foreignEntry = '';
    for (const [minute, subject] of [
      [3, subjectId],
      [1, subjectId],
      [2, subjectId],
      [0, other],
    ] as const) {
      const [row] = await a().admin.rows<{ id: string }>(
        "INSERT INTO operations.timeline_entries (event_id, event_type, event_version, producer, subject_type, subject_id, occurred_at) VALUES ($1, 'fixora.service.request_submitted', 1, 'service', 'SERVICE_REQUEST', $2, timestamptz '2026-12-01T10:00:00Z' + make_interval(mins => $3)) RETURNING id",
        [randomUUID(), subject, minute],
      );
      if (subject === other) foreignEntry = row?.id ?? '';
    }
    const path = `/cases/${opened.id}/timeline`;
    const first = await call(opsAgent, 'getOpsCaseTimeline', 'GET', `${path}?limit=2`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const entries = (r: { data: Record<string, unknown> }) =>
      r.data.entries as { entry_id: string; subject_id: string; occurred_at: string }[];
    expect(first.data.case_id).toBe(opened.id);
    expect(first.data.subject_id).toBe(subjectId);
    expect(entries(first).map((e) => e.occurred_at)).toEqual([
      '2026-12-01T10:01:00.000Z',
      '2026-12-01T10:02:00.000Z',
    ]);
    const after = first.data.next_after as string;
    expect(after).toBe(entries(first)[1]?.entry_id);
    const second = await call(
      opsAgent,
      'getOpsCaseTimeline',
      'GET',
      `${path}?limit=2&after=${after}`,
    );
    expect(second.status).toBe(200);
    expect(entries(second).map((e) => e.occurred_at)).toEqual(['2026-12-01T10:03:00.000Z']);
    expect(second.data.next_after).toBeNull();
    const upper = await call(
      opsAgent,
      'getOpsCaseTimeline',
      'GET',
      `${path}?limit=2&after=${after.toUpperCase()}`,
    );
    expect(upper.status).toBe(200);
    expect(entries(upper).map((e) => e.entry_id)).toEqual(entries(second).map((e) => e.entry_id));
    // a cursor of another subject's entry answers an empty page, never that subject's rows
    const foreign = await call(
      opsAgent,
      'getOpsCaseTimeline',
      'GET',
      `${path}?after=${foreignEntry}`,
    );
    expect(foreign.status).toBe(200);
    expect(entries(foreign)).toEqual([]);
    expect(foreign.data.next_after).toBeNull();
    expect([...entries(first), ...entries(second)].every((e) => e.subject_id === subjectId)).toBe(
      true,
    );

    for (const [query, field] of [
      ['limit=0', 'limit'],
      ['limit=51', 'limit'],
      ['limit=x', 'limit'],
      ['after=not-a-uuid', 'after'],
      ['since=2026-12-01', 'since'],
    ] as const) {
      const refused = await call(opsAgent, 'getOpsCaseTimeline', 'GET', `${path}?${query}`);
      expect(refused.status, query).toBe(400);
      expect(refused.code, query).toBe('OPERATIONS_REQUEST_INVALID');
      expect(JSON.stringify(refused.body), query).toContain(field);
    }
    const unknown = await call(
      opsAgent,
      'getOpsCaseTimeline',
      'GET',
      `/cases/${randomUUID()}/timeline`,
    );
    expect(unknown.status).toBe(404);
    expect(unknown.code).toBe('OPERATIONS_CASE_NOT_FOUND');
  });

  test('FIX-OPSW-003 D-2 to D-6: the server decides the key, each kind needs its own read key, and the text is never echoed, logged or audited', async () => {
    const opened = caseOf((await create(admin)).data);
    const address = `needle-${randomUUID().slice(0, 8)}@example.test`;
    const started = a();
    await runWithContext({ correlation_id: randomUUID() }, () =>
      started.database.transaction((tx) =>
        started.application.commands.setContactAddress(tx, {
          actor: { type: 'user', userId: nobodyId },
          channel: 'email',
          body: { address },
        }),
      ),
    );
    const search = (who: Principal, query: unknown) =>
      call(who, 'searchOperationalEntities', 'POST', '/search', { query });
    const results = (r: { data: Record<string, unknown> }) =>
      r.data.results as { kind: string; id: string; status: string }[];
    a().sink.clear();
    const auditBefore = await auditCount(adminId);

    // an identifier: the case, in any letter case; the customer the caller may read
    const byCase = await search(admin, ` ${opened.id.toUpperCase()} `);
    expect(byCase.status, JSON.stringify(byCase.body)).toBe(200);
    expect(byCase.data).toEqual({
      key: 'identifier',
      results: [{ kind: 'OPS_CASE', id: opened.id, status: 'OPEN', service_request_id: null }],
    });
    const byUser = await search(opsAgent, nobodyId);
    expect(results(byUser)).toEqual([
      expect.objectContaining({ kind: 'CUSTOMER', id: nobodyId, status: 'ACTIVE' }),
    ]);
    expect(results(await search(admin, randomUUID()))).toEqual([]);

    // an email: only with user.find-by-email (platform_admin holds it, ops_agent does not)
    // (G-ID-009-6)
    expect(results(await search(admin, address))).toEqual([]);
    expect(
      await a().admin.rows(
        "UPDATE identity.contact_addresses SET state = 'VERIFIED', verified_at = now(), version = version + 1 WHERE user_id = $1 AND state = 'UNVERIFIED' RETURNING id",
        [nobodyId],
      ),
    ).toHaveLength(1);
    const byEmail = await search(admin, address);
    expect(byEmail.status).toBe(200);
    expect(byEmail.data.key).toBe('email');
    expect(results(byEmail).map((r) => [r.kind, r.id])).toEqual([['CUSTOMER', nobodyId]]);
    const agentEmail = await search(opsAgent, address);
    expect([agentEmail.status, agentEmail.code]).toEqual([400, 'OPERATIONS_SEARCH_KEY_REFUSED']);
    expect((agentEmail.body as { error: { details: unknown } }).error.details).toEqual({
      key: 'email_not_permitted',
    });

    // any other text is refused, naming no more than the kind of refusal
    for (const text of ['Pat Lee', '12 Main Street', opened.id.slice(0, 8), '+1 555 0100']) {
      const refused = await search(admin, text);
      expect([refused.status, refused.code], text).toEqual([400, 'OPERATIONS_SEARCH_KEY_REFUSED']);
      expect((refused.body as { error: { details: unknown } }).error.details, text).toEqual({
        key: 'unsupported',
      });
    }
    for (const body of [{ query: '' }, { query: 7 }, { query: opened.id, kind: 'OPS_CASE' }]) {
      const invalid = await call(admin, 'searchOperationalEntities', 'POST', '/search', body);
      expect([invalid.status, invalid.code]).toEqual([400, 'OPERATIONS_REQUEST_INVALID']);
    }
    expect((await search(nobody, opened.id)).status).toBe(403);

    // D-6: one audit row per accepted admin search (four), the key kind and counts only
    expect(await auditCount(adminId)).toBe(auditBefore + 4);
    const rows = await a().admin.rows<{ after_summary: Record<string, unknown> }>(
      "SELECT after_summary FROM platform.audit_events WHERE actor_id = $1 AND action = 'operations.search.performed' ORDER BY occurred_at DESC LIMIT 4",
      [adminId],
    );
    expect(rows.map((r) => r.after_summary.key_kind).sort()).toEqual([
      'email',
      'email',
      'identifier',
      'identifier',
    ]);
    const everything = JSON.stringify([
      a().sink.records,
      await a().admin.rows(
        "SELECT after_summary, reason FROM platform.audit_events WHERE action LIKE 'operations.search%' OR action LIKE 'identity.%'",
      ),
    ]);
    expect(everything).not.toContain(address);
    expect(everything).not.toContain('Main Street');
  });

  test('FIX-OPSW-003 D-4: without a kind’s read key that kind is never looked up', async () => {
    const link =
      "FROM identity.roles r, identity.permissions p WHERE r.key = 'ops_agent' AND p.key = 'user.read'";
    await a().admin.rows(
      `DELETE FROM identity.role_permissions rp USING identity.roles r, identity.permissions p WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.key = 'ops_agent' AND p.key = 'user.read' RETURNING rp.role_id`,
    );
    try {
      const answer = await call(opsAgent, 'searchOperationalEntities', 'POST', '/search', {
        query: nobodyId,
      });
      expect(answer.status).toBe(200);
      expect(answer.data.results).toEqual([]);
    } finally {
      await a().admin.rows(
        `INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id ${link} ON CONFLICT DO NOTHING RETURNING role_id`,
      );
    }
    const restored = await call(opsAgent, 'searchOperationalEntities', 'POST', '/search', {
      query: nobodyId,
    });
    expect((restored.data.results as unknown[]).length).toBe(1);
  });
});
