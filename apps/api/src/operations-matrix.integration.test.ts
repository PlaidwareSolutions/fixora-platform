import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { apiRoutes } from './routes/index.js';
import { stubApiDomains } from './test-support/domains.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  requestLines,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-OPS-005 (plan D-2 to D-6, D-9; section 3): every Operations route against every actor kind
 * over the real HTTP pipeline, PostgreSQL, the real Customer & Identity `Authorizer` with the
 * migrated seeds and the real manual-action ports over the real Fulfillment and Service Execution
 * applications. One row per route (16; FIX-OPS-004 Part A2 adds the timeline, FIX-OPSW-003 the search); the inventory holds the rows equal to the route table. Every
 * kind meets every route: the row names who is ALLOWED; every other kind is DENIED (401 anonymous,
 * the staff session codes, otherwise the one 403) and no denial writes anything (every `operations`
 * table, its audit and outbox rows, and the owning domains' `fulfillment` and `service` tables).
 * Within a row every 403 is one answer, byte for byte with the headers, and an unknown record answers
 * it too; each refusal is in the request log with its code and writes no audit row (D-6). Beyond the
 * cross product: a suspended staff account, and the forced failures of D-9 with the owning
 * domains' records unchanged.
 */
type Kind =
  | 'anonymous'
  | 'homeowner'
  | 'technician'
  | 'contractorAdmin'
  | 'noRole'
  | 'agent'
  | 'agentOneFactor'
  | 'agentTooOld'
  | 'agentNotRecent'
  | 'admin'
  | 'adminOneFactor'
  | 'adminTooOld'
  | 'adminNotRecent';

const KINDS: readonly Kind[] = [
  'anonymous',
  'homeowner',
  'technician',
  'contractorAdmin',
  'noRole',
  'agent',
  'agentOneFactor',
  'agentTooOld',
  'agentNotRecent',
  'admin',
  'adminOneFactor',
  'adminTooOld',
  'adminNotRecent',
];
/** The kinds holding the `ops-case.*` and `ops-queue.read` keys with a valid staff session. */
const CASE_WORKERS: readonly Kind[] = ['agent', 'agentNotRecent', 'admin', 'adminNotRecent'];
/**
 * The kinds holding the manual-action keys: `ops_agent` and `platform_admin` (founder round 34,
 * G-OPS-002-5 option B). The execute also needs the kind's owning key (both hold `dispatch.assign`
 * for a takeover) and a recent sign-in, so its allow row has no not-recent kind.
 */
const ACTION_HOLDERS: readonly Kind[] = ['agent', 'agentNotRecent', 'admin', 'adminNotRecent'];
const POWER = new Set(['executeOpsManualAction']);

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
  },
} as const;
/** One of the owner's escalation reasons (founder round 34 item 4), composed by the harness. */
const REASON = 'NEEDS_ADMINISTRATOR';
const NEEDLE = 'NEEDLE-ops-matrix-note-5c1a';
const BASE = '/api/v1/manage/ops';
/** The port timeout: a real owning command answers well within it, also on a busy machine; D-9 (d) waits it out. */
const PORT_TIMEOUT_MS = 5_000;

interface Fixture {
  readonly caseId: string;
  readonly caseVersion: number;
  readonly queueId: string;
  readonly actionId: string;
  readonly actionVersion: number;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly method: 'GET' | 'POST';
  readonly path: (f: Fixture) => string;
  readonly body?: (f: Fixture, kind: Kind) => unknown;
  /** The state an allowed call needs; a fresh one per call. */
  readonly prepare: () => Promise<Fixture>;
  readonly allow: readonly Kind[];
  readonly status: number;
}

/** Status, the error block without `meta`'s request ids, and the headers a caller can read (D-5). */
const answer = (r: CallResult) =>
  JSON.stringify([
    r.status,
    (r.body as { error?: unknown }).error,
    r.headers.get('content-type'),
    r.headers.get('cache-control'),
    r.headers.get('idempotency-replayed'),
  ]);

describe('FIX-OPS-005: the Operations authorization matrix (16 routes x 13 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let people: Record<Kind, Person | undefined>;
  /** The technician row the takeover targets are assigned to (a real Supply row). */
  let technicianId = '';
  const executed = { allow: 0, deny: 0 };
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  const person = (kind: Kind): Person => {
    const found = people[kind];
    if (found === undefined) throw new Error(`no ${kind}`);
    return found;
  };
  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
    correlationId: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method,
      path: `${BASE}${path}`,
      correlationId,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'GET' ? {} : { key: randomUUID(), body: body ?? {} }),
    });
  const admin = (): Principal => person('admin').principal;

  // ---- fixtures, made by the administrator over the routes ------------------------------------

  const caseOf = (r: CallResult) =>
    r.data.case as { id: string; version: number; ops_queue_id: string };
  const actionOf = (r: CallResult) => r.data.manual_action as { id: string; version: number };
  const ok = (r: CallResult, status: number, what: string): CallResult => {
    if (r.status !== status)
      throw new Error(`${what}: ${String(r.status)} ${JSON.stringify(r.body)}`);
    return r;
  };

  async function openCase(): Promise<Fixture> {
    const made = caseOf(
      ok(
        await call('createOpsCase', 'POST', '/cases', admin(), {
          case_kind: 'DISPATCH',
          subject_type: 'SERVICE_REQUEST',
          subject_id: randomUUID(),
        }),
        201,
        'create',
      ),
    );
    return {
      caseId: made.id,
      caseVersion: made.version,
      queueId: made.ops_queue_id,
      actionId: randomUUID(),
      actionVersion: 1,
    };
  }
  async function assignedCase(): Promise<Fixture> {
    const f = await openCase();
    const taken = caseOf(
      ok(
        await call('assignOpsCase', 'POST', `/cases/${f.caseId}/assignment`, admin(), {
          assignee_user_id: person('admin').userId,
          expected_version: f.caseVersion,
        }),
        200,
        'assign',
      ),
    );
    return { ...f, caseVersion: taken.version };
  }
  async function resolvedCase(): Promise<Fixture> {
    const f = await assignedCase();
    const done = caseOf(
      ok(
        await call('resolveOpsCase', 'POST', `/cases/${f.caseId}/resolution`, admin(), {
          expected_version: f.caseVersion,
        }),
        200,
        'resolve',
      ),
    );
    return { ...f, caseVersion: done.version };
  }
  async function proposed(targetId: string = randomUUID()): Promise<Fixture> {
    const f = await openCase();
    const made = ok(
      await call('proposeOpsManualAction', 'POST', `/cases/${f.caseId}/manual-actions`, admin(), {
        action_kind: 'DISPATCH_TAKEOVER',
        target_type: 'SERVICE_REQUEST',
        target_id: targetId,
        reason_code: 'CUSTOMER_REQUEST',
        expected_version: f.caseVersion,
      }),
      201,
      'propose',
    );
    return {
      ...f,
      caseVersion: caseOf(made).version,
      actionId: actionOf(made).id,
      actionVersion: actionOf(made).version,
    };
  }
  async function authorized(targetId?: string): Promise<Fixture> {
    const f = await proposed(targetId);
    const done = ok(
      await call(
        'authorizeOpsManualAction',
        'POST',
        `/manual-actions/${f.actionId}/authorization`,
        admin(),
        {
          expected_version: f.actionVersion,
        },
      ),
      200,
      'authorize',
    );
    return { ...f, actionVersion: actionOf(done).version };
  }

  /** Everything any Operations call or manual action could write (plan D-4). */
  async function fingerprint(): Promise<string> {
    const schemas = await sql<{ t: string }>(
      "SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema IN ('operations', 'fulfillment', 'service') AND table_type = 'BASE TABLE' ORDER BY 1",
    );
    const tables: string[] = [];
    for (const { t } of schemas) {
      const [row] = await sql<{ h: string }>(
        `SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`,
      );
      tables.push(`${t}:${row?.h ?? ''}`);
    }
    const [audit] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.audit_events',
    );
    const [outbox] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.outbox_events',
    );
    return JSON.stringify({ tables, audit: audit?.n, outbox: outbox?.n });
  }
  const actionRow = async (id: string) =>
    (
      await sql<{ state: string; version: number }>(
        'SELECT state, version FROM operations.manual_actions WHERE id = $1',
        [id],
      )
    )[0];
  /** The after-commit step runs after the answer: wait until the action leaves EXECUTING or time passes. */
  async function settledOrStill(id: string, ms = 2_000) {
    const until = Date.now() + ms;
    for (;;) {
      const row = await actionRow(id);
      if (row?.state !== 'EXECUTING' || Date.now() > until) return row;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      operationsManualActionPortTimeoutMs: PORT_TIMEOUT_MS,
    });
    world = new SupplyWorld(a());
    await world.start();
    const company = await world.company();
    technicianId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, company.tech.userId],
    );
    const homeowner = await world.user();
    const noRole = await world.user();
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
      noRole.userId,
    ]);
    // the partner kinds hold their partner role only
    for (const who of [company.admin, company.tech]) {
      await sql(
        "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner')",
        [who.userId],
      );
    }
    const agent = await world.user();
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent'",
      [agent.userId],
    );
    const staff = world.reviewer;
    const as = (p: Person, session: keyof typeof SESSIONS): Person => ({
      ...p,
      principal: sessionAs(p.principal, session),
    });
    people = {
      anonymous: undefined,
      homeowner,
      technician: company.tech,
      contractorAdmin: company.admin,
      noRole,
      agent,
      agentOneFactor: as(agent, 'one-factor'),
      agentTooOld: as(agent, 'too-old'),
      agentNotRecent: as(agent, 'not-recent'),
      admin: staff,
      adminOneFactor: as(staff, 'one-factor'),
      adminTooOld: as(staff, 'too-old'),
      adminNotRecent: as(staff, 'not-recent'),
    };
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const ROWS: readonly Row[] = [
    {
      operationId: 'listOpsQueues',
      permission: 'ops-queue.read',
      method: 'GET',
      path: () => '/queues',
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'listOpsQueueCases',
      permission: 'ops-queue.read',
      method: 'GET',
      path: (f) => `/queues/${f.queueId}/cases`,
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'createOpsCase',
      permission: 'ops-case.create',
      method: 'POST',
      path: () => '/cases',
      body: () => ({
        case_kind: 'DISPATCH',
        subject_type: 'SERVICE_REQUEST',
        subject_id: randomUUID(),
      }),
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 201,
    },
    {
      operationId: 'getOpsCase',
      permission: 'ops-case.read',
      method: 'GET',
      path: (f) => `/cases/${f.caseId}`,
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'getOpsCaseSlaStatus',
      permission: 'ops-case.read',
      method: 'GET',
      path: (f) => `/cases/${f.caseId}/sla-status`,
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'getOpsCaseManualActions',
      permission: 'ops-case.read',
      method: 'GET',
      path: (f) => `/cases/${f.caseId}/manual-actions`,
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    // FIX-OPS-004 Part A2 (plan D-20): the unified timeline joins the battery
    {
      operationId: 'getOpsCaseTimeline',
      permission: 'ops-case.read',
      method: 'GET',
      path: (f) => `/cases/${f.caseId}/timeline`,
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    // FIX-OPSW-003 D-1: the operational search (a read sent as POST)
    {
      operationId: 'searchOperationalEntities',
      permission: 'ops-case.read',
      method: 'POST',
      path: () => '/search',
      body: (f) => ({ query: f.caseId }),
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'assignOpsCase',
      permission: 'ops-case.assign',
      method: 'POST',
      path: (f) => `/cases/${f.caseId}/assignment`,
      body: (f, kind) => ({
        assignee_user_id: people[kind]?.userId ?? person('admin').userId,
        expected_version: f.caseVersion,
      }),
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'escalateOpsCase',
      permission: 'ops-case.escalate',
      method: 'POST',
      path: (f) => `/cases/${f.caseId}/escalations`,
      body: (f) => ({ reason_code: REASON, expected_version: f.caseVersion }),
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'addOpsCaseNote',
      permission: 'ops-case.note.add',
      method: 'POST',
      path: (f) => `/cases/${f.caseId}/notes`,
      body: (f) => ({ body_text: NEEDLE, expected_version: f.caseVersion }),
      prepare: () => openCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'resolveOpsCase',
      permission: 'ops-case.resolve',
      method: 'POST',
      path: (f) => `/cases/${f.caseId}/resolution`,
      body: (f) => ({ expected_version: f.caseVersion }),
      prepare: () => assignedCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'closeOpsCase',
      permission: 'ops-case.close',
      method: 'POST',
      path: (f) => `/cases/${f.caseId}/closure`,
      body: (f) => ({ expected_version: f.caseVersion }),
      prepare: () => resolvedCase(),
      allow: CASE_WORKERS,
      status: 200,
    },
    {
      operationId: 'proposeOpsManualAction',
      permission: 'ops-manual-action.propose',
      method: 'POST',
      path: (f) => `/cases/${f.caseId}/manual-actions`,
      body: (f) => ({
        action_kind: 'DISPATCH_TAKEOVER',
        target_type: 'SERVICE_REQUEST',
        target_id: randomUUID(),
        reason_code: 'CUSTOMER_REQUEST',
        expected_version: f.caseVersion,
      }),
      prepare: () => openCase(),
      allow: ACTION_HOLDERS,
      status: 201,
    },
    {
      operationId: 'authorizeOpsManualAction',
      permission: 'ops-manual-action.authorize',
      method: 'POST',
      path: (f) => `/manual-actions/${f.actionId}/authorization`,
      body: (f) => ({ expected_version: f.actionVersion }),
      prepare: () => proposed(),
      allow: ACTION_HOLDERS,
      status: 200,
    },
    {
      operationId: 'executeOpsManualAction',
      permission: 'ops-manual-action.execute',
      method: 'POST',
      path: (f) => `/manual-actions/${f.actionId}/execution`,
      body: (f) => ({ expected_version: f.actionVersion }),
      prepare: () => authorized(),
      allow: ['agent', 'admin'],
      status: 202,
    },
  ];

  const callRow = (row: Row, f: Fixture, kind: Kind, correlationId?: string) =>
    call(
      row.operationId,
      row.method,
      row.path(f),
      people[kind]?.principal,
      row.method === 'POST' ? row.body?.(f, kind) : undefined,
      correlationId,
    );

  function denial(row: Row, kind: Kind): [number, string] {
    if (kind === 'anonymous') return [401, 'AUTH_REQUIRED'];
    if (kind === 'agentOneFactor' || kind === 'adminOneFactor') {
      return [401, 'AUTH_MULTI_FACTOR_REQUIRED'];
    }
    if (kind === 'agentTooOld' || kind === 'adminTooOld') return [401, 'AUTH_SESSION_TOO_OLD'];
    if ((kind === 'agentNotRecent' || kind === 'adminNotRecent') && POWER.has(row.operationId)) {
      return [401, 'AUTH_RECENT_SIGN_IN_REQUIRED'];
    }
    return [403, 'AUTH_FORBIDDEN'];
  }

  /** The one 403: a homeowner asking for a case that does not exist. */
  let reference: string | undefined;
  const forbiddenAnswer = async (): Promise<string> => {
    reference ??= answer(
      await call('getOpsCase', 'GET', `/cases/${randomUUID()}`, person('homeowner').principal),
    );
    return reference;
  };

  test('the inventory: the matrix covers exactly the 16 Operations routes, each with the key it declares; every route is a staff route and the only power action is the execute', () => {
    // every route the API serves under the Operations prefix, whichever module declares it
    const routes = apiRoutes(
      { service_name: 'fixora-api', service_version: 'matrix', environment: 'development' },
      { checks: [], checkTimeoutMs: 100, draining: () => false },
      stubApiDomains(),
    ).filter((r) => r.path.startsWith(BASE));
    expect(ROWS).toHaveLength(16);
    expect(new Map(ROWS.map((r) => [r.operationId, r.permission]))).toEqual(
      new Map(
        routes.map((r) => [
          r.operationId,
          (r.access as { permission: { key: string } }).permission.key,
        ]),
      ),
    );
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      const access = route.access as { requiredFactors?: string; sessionAge?: string };
      expect([access.requiredFactors, access.sessionAge], route.operationId).toEqual([
        'multi',
        'staff',
      ]);
      expect(route.method, route.operationId).toBe(row?.method);
      expect(
        (route.access as { recentAuthentication?: boolean }).recentAuthentication === true,
        route.operationId,
      ).toBe(POWER.has(route.operationId));
    }
  });

  test('every seeded role is a kind of the matrix: the role set equals the Customer & Identity seed pins', () => {
    const pins = readFileSync(
      new URL(
        '../../../domains/customer-identity/src/infrastructure/repositories/pins/role-permission-links.txt',
        import.meta.url,
      ),
      'utf8',
    );
    const seeded = new Set(
      pins
        .split('\n')
        .map((line) => line.split(' ')[0])
        .filter((first): first is string => (first ?? '').length > 0),
    );
    // the kind holding each role (the session faults repeat the staff roles)
    const covered = new Map<string, Kind>([
      ['homeowner', 'homeowner'],
      ['technician', 'technician'],
      ['contractor_admin', 'contractorAdmin'],
      ['ops_agent', 'agent'],
      ['platform_admin', 'admin'],
    ]);
    expect([...seeded].sort()).toEqual([...covered.keys()].sort());
    for (const kind of covered.values()) expect(KINDS).toContain(kind);
  });

  test('D-6, D-7 over HTTP on a real kind: a target type the kind does not declare and a proposal without a reason are refused with their codes, logged, nothing written', async () => {
    const f = await openCase();
    const before = await fingerprint();
    const cases: [Record<string, unknown>, string][] = [
      [
        { target_type: 'WORK_ORDER', reason_code: 'CUSTOMER_REQUEST' },
        'OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED',
      ],
      [{ target_type: 'SERVICE_REQUEST' }, 'OPERATIONS_REQUEST_INVALID'],
    ];
    for (const [fields, code] of cases) {
      const correlation = randomUUID();
      const got = await call(
        'proposeOpsManualAction',
        'POST',
        `/cases/${f.caseId}/manual-actions`,
        admin(),
        {
          action_kind: 'DISPATCH_TAKEOVER',
          target_id: randomUUID(),
          expected_version: f.caseVersion,
          ...fields,
        },
        correlation,
      );
      expect(got.code, JSON.stringify(got.body)).toBe(code);
      const line = requestLines(a().sink).find((l) => l.correlation_id === correlation);
      expect(line?.error_code).toBe(code);
    }
    expect(await fingerprint()).toBe(before);
  });

  for (const row of ROWS) {
    test(`${row.operationId} (${row.permission}): ${String(KINDS.length)} actor kinds, allow ${row.allow.join('+')}`, async () => {
      const mismatches: string[] = [];
      const f = await row.prepare();
      const before = await fingerprint();
      const forbidden = new Set<string>();
      const refusals: [string, string][] = [];
      for (const kind of KINDS) {
        if (row.allow.includes(kind)) continue;
        const [status, code] = denial(row, kind);
        const correlation = randomUUID();
        const got = await callRow(row, f, kind, correlation);
        if (got.status !== status || got.code !== code) {
          mismatches.push(
            `${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(status)} ${code})`,
          );
        }
        if (got.status === 403) forbidden.add(answer(got));
        refusals.push([correlation, code]);
        executed.deny += 1;
      }
      // the execute's other refusal for a kind without the key: an unknown record answers the same
      if (row.path(f).includes(f.caseId) || row.path(f).includes(f.actionId)) {
        forbidden.add(
          answer(
            await callRow(row, { ...f, caseId: randomUUID(), actionId: randomUUID() }, 'homeowner'),
          ),
        );
      }
      expect(await fingerprint()).toBe(before);
      // D-6: each refusal is in the request log with its stable code, and none wrote an audit row
      const lines = requestLines(a().sink);
      for (const [correlation, code] of refusals) {
        const line = lines.find((l) => l.correlation_id === correlation);
        if (line?.error_code !== code)
          mismatches.push(`log ${correlation}: ${String(line?.error_code)}`);
        if (JSON.stringify(line ?? {}).includes(NEEDLE)) mismatches.push('a body reached the log');
      }
      if (forbidden.size > 0) {
        expect([...forbidden]).toEqual([await forbiddenAnswer()]);
        expect(JSON.parse([...forbidden][0] ?? '[]')).toEqual([
          403,
          expect.objectContaining({ code: 'AUTH_FORBIDDEN' }),
          'application/json; charset=utf-8',
          'no-store',
          null,
        ]);
      }
      for (const kind of row.allow) {
        const fresh = await row.prepare();
        const got = await callRow(row, fresh, kind);
        if (got.status !== row.status) {
          mismatches.push(`ALLOW ${kind}: ${String(got.status)} ${JSON.stringify(got.body)}`);
        }
        // the execute finishes after its answer: let it settle before the next fingerprint
        if (row.operationId === 'executeOpsManualAction') await settledOrStill(fresh.actionId);
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    });
  }

  test('the matrix ran every cell: the allow and deny counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + r.allow.length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });

  test('a suspended staff account meets the one refusal on every route, and nothing is written', async () => {
    const f = await authorized();
    const before = await fingerprint();
    const who = person('admin');
    await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [who.userId]);
    const got = new Set<string>();
    try {
      for (const row of ROWS) got.add(answer(await callRow(row, f, 'admin')));
    } finally {
      await sql("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [who.userId]);
    }
    expect([...got]).toEqual([await forbiddenAnswer()]);
    expect(await fingerprint()).toBe(before);
  });

  // ---- D-9: the forced failures ------------------------------------------------------------------

  const failure = (code = 'TEST_FORCED_FAILURE') => Object.assign(new Error(code), { code });
  const execute = (f: Fixture) =>
    call('executeOpsManualAction', 'POST', `/manual-actions/${f.actionId}/execution`, admin(), {
      expected_version: f.actionVersion,
    });
  const logged = (message: string) => a().sink.records.filter((r) => r.message === message).length;

  test('D-9 (a): a database failure in the claim leaves the action AUTHORIZED, calls no port and changes no owning record', async () => {
    const f = await authorized();
    const before = await fingerprint();
    const calls = a().operationsPorts.calls;
    a().faults.onStatement((statement) => {
      if (/^UPDATE operations\.manual_actions/i.test(statement)) throw failure();
    });
    let got: CallResult;
    try {
      got = await execute(f);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(got.status).toBeGreaterThanOrEqual(500);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(a().operationsPorts.calls).toBe(calls);
    expect(await actionRow(f.actionId)).toMatchObject({
      state: 'AUTHORIZED',
      version: f.actionVersion,
    });
    expect(await fingerprint()).toBe(before);
  });

  test('D-9 (b): a failure recording the answer leaves the action EXECUTING, logged for a person, the owning record unchanged', async () => {
    const f = await authorized();
    const owning = await fingerprintOf(['fulfillment', 'service']);
    const notRecorded = logged('operations manual action answer not recorded');
    // the claim commits; every later write to the action (the recording step) fails
    let claimed = false;
    a().faults.onStatement((statement) => {
      if (!/^UPDATE operations\.manual_actions/i.test(statement)) return;
      if (claimed) throw failure();
      claimed = true;
    });
    try {
      expect((await execute(f)).status).toBe(202);
      await until(() => logged('operations manual action answer not recorded') > notRecorded);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect((await actionRow(f.actionId))?.state).toBe('EXECUTING');
    expect(logged('operations manual action answer not recorded')).toBe(notRecorded + 1);
    expect(await fingerprintOf(['fulfillment', 'service'])).toBe(owning);
  });

  test('D-9 (c): an outbox failure on a case command leaves the case, its audit and its events unchanged', async () => {
    const f = await openCase();
    const before = await fingerprint();
    a().faults.onStatement((statement) => {
      if (/INSERT INTO platform\.outbox_events/i.test(statement)) throw failure();
    });
    let got: CallResult;
    try {
      got = await call('assignOpsCase', 'POST', `/cases/${f.caseId}/assignment`, admin(), {
        assignee_user_id: person('admin').userId,
        expected_version: f.caseVersion,
      });
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(got.status).toBeGreaterThanOrEqual(500);
    expect(await fingerprint()).toBe(before);
  });

  test('D-9 (d): a port that does not answer within the timeout leaves the action EXECUTING, logged, the owning record unchanged', async () => {
    const f = await authorized();
    const owning = await fingerprintOf(['fulfillment', 'service']);
    const awaiting = logged('operations manual action awaits reconciliation');
    const failed = logged('operations manual action port failed');
    a().operationsPorts.override('DISPATCH_TAKEOVER', () => new Promise(() => undefined));
    try {
      expect((await execute(f)).status).toBe(202);
      await until(
        () => logged('operations manual action awaits reconciliation') > awaiting,
        PORT_TIMEOUT_MS + 10_000,
      );
    } finally {
      a().operationsPorts.override('DISPATCH_TAKEOVER', undefined);
    }
    expect((await actionRow(f.actionId))?.state).toBe('EXECUTING');
    expect(logged('operations manual action awaits reconciliation')).toBe(awaiting + 1);
    // a timeout is not a failure of the port: no port-failed line
    expect(logged('operations manual action port failed')).toBe(failed);
    expect(await fingerprintOf(['fulfillment', 'service'])).toBe(owning);
  });

  test('D-9 (e): a port that fails with a retryable error leaves the action EXECUTING, logged, the owning record unchanged', async () => {
    const f = await authorized();
    const owning = await fingerprintOf(['fulfillment', 'service']);
    const awaiting = logged('operations manual action awaits reconciliation');
    const failed = logged('operations manual action port failed');
    a().operationsPorts.override('DISPATCH_TAKEOVER', () =>
      Promise.reject(failure('DATABASE_UNAVAILABLE')),
    );
    try {
      expect((await execute(f)).status).toBe(202);
      await until(() => logged('operations manual action awaits reconciliation') > awaiting);
    } finally {
      a().operationsPorts.override('DISPATCH_TAKEOVER', undefined);
    }
    expect((await actionRow(f.actionId))?.state).toBe('EXECUTING');
    expect(logged('operations manual action awaits reconciliation')).toBe(awaiting + 1);
    expect(logged('operations manual action port failed')).toBe(failed + 1);
    expect(await fingerprintOf(['fulfillment', 'service'])).toBe(owning);
  });

  /** Polls until the condition holds, or fails: the limit only ends a wait for something that never comes. */
  async function until(condition: () => boolean, ms = 10_000): Promise<void> {
    const end = Date.now() + ms;
    while (!condition()) {
      if (Date.now() > end) throw new Error('the condition never held');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  // ---- M1 of the review: a real request the takeover can change -------------------------------

  /** A Fulfillment request the takeover accepts: SCHEDULED, assigned, its appointment confirmed. */
  let targets = 0;
  async function takeoverTarget(): Promise<string> {
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'SCHEDULED')`,
      [requestId, person('homeowner').userId, randomUUID(), randomUUID()],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', now() + $5::int * interval '1 day', now() + $5::int * interval '1 day' + interval '2 hours')`,
      // each target its own day: one technician's confirmed windows may not overlap
      [randomUUID(), requestId, assignmentId, technicianId, String((targets += 1))],
    );
    return requestId;
  }
  /** The request and everything of Fulfillment's about it, byte for byte. */
  async function requestTrace(requestId: string): Promise<string> {
    const parts: string[] = [];
    for (const [table, column] of [
      ['service_requests', 'id'],
      ['assignments', 'service_request_id'],
      ['appointments', 'service_request_id'],
    ] as const) {
      const [row] = await sql<{ h: string }>(
        `SELECT coalesce(string_agg(x::text, '|' ORDER BY x::text), '') AS h FROM fulfillment.${table} x WHERE x.${column} = $1`,
        [requestId],
      );
      parts.push(row?.h ?? '');
    }
    return parts.join(';');
  }
  const requestState = async (requestId: string) =>
    (
      await sql<{ state: string; version: number }>(
        'SELECT state, version FROM fulfillment.service_requests WHERE id = $1',
        [requestId],
      )
    )[0];

  test('the real port, success: the takeover runs through its declared command once; the action is SUCCEEDED and the request moved as that command moves it', async () => {
    const requestId = await takeoverTarget();
    const before = await requestState(requestId);
    const f = await authorized(requestId);
    expect((await execute(f)).status).toBe(202);
    expect((await settledOrStill(f.actionId))?.state).toBe('SUCCEEDED');
    const after = await requestState(requestId);
    expect(after?.state).not.toBe(before?.state);
    expect(after?.version).toBe((before?.version ?? 0) + 1);
    // the same move the owning route makes: the assignment ended by the staff takeover
    const [ended] = await sql<{ end_reason: string | null }>(
      'SELECT end_reason FROM fulfillment.assignments WHERE service_request_id = $1',
      [requestId],
    );
    expect(ended?.end_reason).toBe('STAFF_TAKEOVER');
    // the owning command recorded its own operation under the action's execution id
    const [op] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM operations.manual_actions m WHERE m.id = $1 AND m.execution_operation_id IS NOT NULL',
      [f.actionId],
    );
    expect(op?.n).toBe('1');
  });

  test('the real port, a failure inside the owning transaction: the request is byte for byte unchanged and the action stays EXECUTING', async () => {
    const requestId = await takeoverTarget();
    const before = await requestTrace(requestId);
    const f = await authorized(requestId);
    const awaiting = logged('operations manual action awaits reconciliation');
    a().faults.onStatement((statement) => {
      if (/^UPDATE fulfillment\./i.test(statement)) throw failure();
    });
    try {
      expect((await execute(f)).status).toBe(202);
      await until(() => logged('operations manual action awaits reconciliation') > awaiting);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect((await actionRow(f.actionId))?.state).toBe('EXECUTING');
    expect(await requestTrace(requestId)).toBe(before);
  });

  test('D-9 (b) on a real target: the owning command commits once while the action stays EXECUTING for a person (the unresolved case)', async () => {
    const requestId = await takeoverTarget();
    const before = await requestState(requestId);
    const f = await authorized(requestId);
    const notRecorded = logged('operations manual action answer not recorded');
    let claimed = false;
    a().faults.onStatement((statement) => {
      if (!/^UPDATE operations\.manual_actions/i.test(statement)) return;
      if (claimed) throw failure();
      claimed = true;
    });
    try {
      expect((await execute(f)).status).toBe(202);
      await until(() => logged('operations manual action answer not recorded') > notRecorded);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect((await actionRow(f.actionId))?.state).toBe('EXECUTING');
    expect((await requestState(requestId))?.version).toBe((before?.version ?? 0) + 1);
  });

  test('the real port: the owning refusal leaves the action REJECTED and the owning record unchanged', async () => {
    const f = await authorized();
    const owning = await fingerprintOf(['fulfillment', 'service']);
    expect((await execute(f)).status).toBe(202);
    expect((await settledOrStill(f.actionId))?.state).toBe('REJECTED');
    expect(await fingerprintOf(['fulfillment', 'service'])).toBe(owning);
  });

  test('D-10: every Operations audit row the matrix wrote summarizes with ids, states, versions and closed codes only; no note text', async () => {
    const rows = await sql<{ action: string; keys: string[] | null; text: string }>(
      `SELECT action,
              (SELECT array_agg(DISTINCT k ORDER BY k) FROM jsonb_object_keys(coalesce(before_summary, '{}'::jsonb) || coalesce(after_summary, '{}'::jsonb)) k) AS keys,
              coalesce(before_summary::text, '') || coalesce(after_summary::text, '') || coalesce(reason, '') AS text
         FROM platform.audit_events WHERE action LIKE 'operations.%'`,
    );
    const actions = new Set(rows.map((r) => r.action));
    // every route-written action was exercised (signal-recorded is the intake's, proved in the domain)
    expect([...actions].sort()).toEqual(
      [
        'operations.case.assigned',
        'operations.case.closed',
        'operations.case.created',
        'operations.case.escalated',
        'operations.case.note-added',
        'operations.case.resolved',
        'operations.case.viewed',
        'operations.manual-action.authorized',
        'operations.manual-action.execution-started',
        'operations.manual-action.proposed',
        'operations.manual-action.rejected',
        'operations.manual-action.succeeded',
        // FIX-OPSW-003 D-6: the key kind and the hits per kind, never the text
        'operations.search.performed',
      ].sort(),
    );
    const SAFE_KEY =
      /^(?:[a-z_]*_(?:id|ids|code|state|version|kind|type|at|count|key|domain|operation)|id|state|version|basis|effect|taken)$/;
    const unsafe = new Set<string>();
    for (const row of rows) {
      for (const key of row.keys ?? [])
        if (!SAFE_KEY.test(key)) unsafe.add(`${row.action}: ${key}`);
      if (row.text.includes(NEEDLE)) unsafe.add(`${row.action}: the note text`);
    }
    expect([...unsafe].sort()).toEqual([]);
  });

  /** The owning domains' tables only (D-4), for the failures that run the owning call. */
  async function fingerprintOf(schemas: readonly string[]): Promise<string> {
    const found = await sql<{ t: string }>(
      `SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema = ANY($1::text[]) AND table_type = 'BASE TABLE' ORDER BY 1`,
      [`{${schemas.join(',')}}`],
    );
    const parts: string[] = [];
    for (const { t } of found) {
      const [row] = await sql<{ h: string }>(
        `SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`,
      );
      parts.push(`${t}:${row?.h ?? ''}`);
    }
    return parts.join(';');
  }
});
