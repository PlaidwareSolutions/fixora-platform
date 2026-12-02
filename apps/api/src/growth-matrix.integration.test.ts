import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { growthRoutes } from './routes/growth.js';
import { stubGrowthRoutes } from './test-support/domains.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-GROW-005 plan D-2 to D-6 (requirement steps 1 and 7; AC "the authorization matrix is
 * complete and every refused cell is tested"): every Growth route against every actor kind over
 * the real HTTP pipeline, PostgreSQL, the real Customer & Identity `Authorizer` with the migrated
 * seeds (OD-W9-06: only `platform_admin` holds the campaign keys) and the real staff-grant port.
 * One row per route (16: the fourteen of FIX-GROW-002 and the two staff lists of FIX-MGMT-010); the inventory holds the rows equal to the route table. Every kind meets
 * every route: the row names who is ALLOWED and what an allowed call shows; every other kind is
 * DENIED (401 anonymous, the staff session codes, otherwise 403) and no denial writes anything
 * (every `growth` table, the Growth audit rows and the Growth outbox rows). Within a row every 403
 * is one answer, byte for byte with the headers. Beyond the cross product: the second-person rule
 * over HTTP and the idempotent replay of an approval.
 */
type Kind =
  | 'anonymous'
  | 'homeowner'
  | 'technician'
  | 'contractorAdmin'
  | 'noRole'
  | 'opsAgent'
  | 'staff'
  | 'staffOneFactor'
  | 'staffTooOld'
  | 'staffNotRecent';

const KINDS: readonly Kind[] = [
  'anonymous',
  'homeowner',
  'technician',
  'contractorAdmin',
  'noRole',
  'opsAgent',
  'staff',
  'staffOneFactor',
  'staffTooOld',
  'staffNotRecent',
];
const STAFF_SESSION_KINDS: readonly Kind[] = ['staff', 'staffNotRecent'];

const BASE = '/api/v1/manage/growth';
const REASON = 'Autumn reminder agreed in the weekly planning call';
const REGION = '5a1d3c2e-0b4f-4e6a-8c7d-0000000000ab';
const DISPLAY_NEEDLE = 'Autumn furnace check NEEDLE-matrix-7d2c';
const SCHEDULED_FOR = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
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

/** The records a row's call is made against, fresh for each allowed call of a write. */
interface Fixture {
  readonly draftId: string;
  readonly draftVersion: number;
  readonly audienceId: string;
  readonly validatedId: string;
  readonly validatedVersion: number;
  readonly validatedVersionId: string;
  readonly scheduledId: string;
  readonly scheduledVersion: number;
  readonly runningId: string;
  readonly runningVersion: number;
  readonly runId: string;
  readonly recipientId: string;
  readonly segmentId: string;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly method: 'GET' | 'POST';
  readonly path: (f: Fixture) => string;
  readonly body?: (f: Fixture) => unknown;
  /** A power action (ADR-0014): a recent sign-in is required. */
  readonly power: boolean;
  /** What an allowed call answers. */
  readonly ok: number;
  /** An allowed answer's check; a mismatch is described. */
  readonly check?: (got: CallResult, f: Fixture) => string | undefined;
}

const answer = (r: CallResult) =>
  JSON.stringify([
    r.status,
    (r.body as { error?: { code?: unknown; message?: unknown; category?: unknown } }).error?.code,
    (r.body as { error?: { message?: unknown } }).error?.message,
    r.headers.get('content-type'),
    r.headers.get('cache-control'),
    r.headers.get('idempotency-replayed'),
  ]);

const ROWS: readonly Row[] = [
  {
    operationId: 'createCampaign',
    permission: 'campaign.draft',
    method: 'POST',
    path: () => '/campaigns',
    body: () => ({
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
      display_name: DISPLAY_NEEDLE,
      reason: REASON,
    }),
    power: false,
    ok: 201,
  },
  {
    operationId: 'getCampaign',
    permission: 'campaign.read',
    method: 'GET',
    path: (f) => `/campaigns/${f.validatedId}`,
    power: false,
    ok: 200,
    check: (got, f) => (got.data.id === f.validatedId ? undefined : 'another campaign'),
  },
  {
    operationId: 'createCampaignVersion',
    permission: 'campaign.draft',
    method: 'POST',
    path: (f) => `/campaigns/${f.draftId}/versions`,
    body: (f) => ({
      audience_definition_id: f.audienceId,
      expected_version: f.draftVersion,
      reason: REASON,
    }),
    power: false,
    ok: 201,
  },
  {
    operationId: 'validateCampaign',
    permission: 'campaign.draft',
    method: 'POST',
    path: (f) => `/campaigns/${f.validatedId}/validation`,
    body: (f) => ({
      campaign_version_id: f.validatedVersionId,
      expected_version: f.validatedVersion,
      reason: REASON,
    }),
    power: false,
    // a validated version is validated again: the refusal proves the caller was let through
    ok: 409,
  },
  {
    operationId: 'scheduleCampaign',
    permission: 'campaign.approve',
    method: 'POST',
    path: (f) => `/campaigns/${f.validatedId}/schedule`,
    body: (f) => ({
      campaign_version_id: f.validatedVersionId,
      scheduled_for: SCHEDULED_FOR,
      expected_version: f.validatedVersion,
      reason: REASON,
    }),
    power: true,
    ok: 200,
    check: (got) => (got.data.state === 'SCHEDULED' ? undefined : String(got.data.state)),
  },
  {
    operationId: 'startCampaignRun',
    permission: 'campaign.run',
    method: 'POST',
    path: (f) => `/campaigns/${f.scheduledId}/run`,
    body: (f) => ({ expected_version: f.scheduledVersion, reason: REASON }),
    power: true,
    ok: 200,
    check: (got) => (got.data.state === 'RUNNING' ? undefined : String(got.data.state)),
  },
  {
    operationId: 'pauseCampaign',
    permission: 'campaign.run',
    method: 'POST',
    path: (f) => `/campaigns/${f.runningId}/pause`,
    body: (f) => ({ expected_version: f.runningVersion, reason: REASON }),
    power: false,
    ok: 200,
    check: (got) => (got.data.state === 'PAUSED' ? undefined : String(got.data.state)),
  },
  {
    operationId: 'completeCampaign',
    permission: 'campaign.run',
    method: 'POST',
    path: (f) => `/campaigns/${f.runningId}/completion`,
    body: (f) => ({ expected_version: f.runningVersion, reason: REASON }),
    power: false,
    ok: 200,
    check: (got) => (got.data.state === 'COMPLETED' ? undefined : String(got.data.state)),
  },
  {
    operationId: 'getCampaignRun',
    permission: 'campaign.read',
    method: 'GET',
    path: (f) => `/campaign-runs/${f.runId}`,
    power: false,
    ok: 200,
  },
  {
    operationId: 'getCampaignRecipientStatus',
    permission: 'campaign.read',
    method: 'GET',
    path: (f) => `/campaign-recipients/${f.recipientId}`,
    power: false,
    ok: 200,
    check: (got) => (got.data.state === 'CANDIDATE' ? undefined : String(got.data.state)),
  },
  {
    operationId: 'getCampaignAttributions',
    permission: 'campaign.read',
    method: 'GET',
    path: (f) => `/campaign-recipients/${f.recipientId}/attributions`,
    power: false,
    ok: 200,
  },
  {
    operationId: 'createSegment',
    permission: 'campaign.draft',
    method: 'POST',
    path: () => '/segments',
    body: () => ({
      audience_display_name: 'Matrix audience',
      attribute: 'MARKETING_CONSENT',
      reason: REASON,
    }),
    power: false,
    ok: 201,
  },
  {
    operationId: 'listCampaigns',
    permission: 'campaign.read',
    method: 'GET',
    path: () => '/campaigns',
    power: false,
    ok: 200,
  },
  {
    operationId: 'listAudiences',
    permission: 'campaign.read',
    method: 'GET',
    path: () => '/audiences',
    power: false,
    ok: 200,
  },
  {
    operationId: 'getSegment',
    permission: 'campaign.read',
    method: 'GET',
    path: (f) => `/segments/${f.segmentId}`,
    power: false,
    ok: 200,
  },
  {
    operationId: 'getLifecycleState',
    permission: 'campaign.read',
    method: 'GET',
    path: () => `/lifecycle-states/${randomUUID()}`,
    power: false,
    // OD-W9-26: no lifecycle state is recorded; an allowed caller is told it is not found
    ok: 404,
  },
];

function denial(row: Row, kind: Kind): [number, string] {
  if (kind === 'anonymous') return [401, 'AUTH_REQUIRED'];
  if (kind === 'staffOneFactor') return [401, 'AUTH_MULTI_FACTOR_REQUIRED'];
  if (kind === 'staffTooOld') return [401, 'AUTH_SESSION_TOO_OLD'];
  if (kind === 'staffNotRecent' && row.power) return [401, 'AUTH_RECENT_SIGN_IN_REQUIRED'];
  return [403, 'AUTH_FORBIDDEN'];
}
const allowedKinds = (row: Row): readonly Kind[] => (row.power ? ['staff'] : STAFF_SESSION_KINDS);

describe('FIX-GROW-005: the Growth authorization matrix (16 routes x 10 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let principals: Record<Kind, Principal | undefined>;
  /** The administrator who drafts and proposes every fixture (never the matrix's `staff`). */
  let drafter: Principal;
  const executed = { allow: 0, deny: 0 };

  const call = (
    principal: Principal | undefined,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    key: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method,
      path: `${BASE}${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'GET' ? {} : { key, body: body ?? {} }),
    });
  const ok = (got: CallResult, status: number, what: string): Record<string, unknown> => {
    expect(got.status, `${what}: ${JSON.stringify(got.body)}`).toBe(status);
    return got.data;
  };

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 RETURNING id",
      [userId, roleKey],
    );
  }

  /** Everything a Growth call could write (D-4). */
  async function fingerprint(): Promise<string> {
    const tables = await a().admin.rows<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'growth' AND table_type = 'BASE TABLE' ORDER BY table_name",
    );
    const parts: string[] = [];
    for (const { name } of tables) {
      const [row] = await a().admin.rows<{ h: string }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM growth.${name} t`,
      );
      parts.push(`${name}:${row?.h ?? ''}`);
    }
    const [audit] = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'growth.%'",
    );
    const [outbox] = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type LIKE 'fixora.growth.%'",
    );
    return JSON.stringify({ parts, audit: audit?.n, outbox: outbox?.n });
  }

  /** A campaign of each state, drafted and proposed by `drafter`, approved by the second admin. */
  async function seed(): Promise<Fixture> {
    const approver = principals.staff;
    if (approver === undefined) throw new Error('no staff');
    const audience = ok(
      await call(drafter, 'createSegment', 'POST', '/segments', {
        audience_display_name: 'In-app homeowners in the matrix region',
        attribute: 'COMMUNICATION_PREFERENCE',
        attribute_value: 'IN_APP',
        reason: REASON,
      }),
      201,
      'segment',
    );
    const audienceId = audience.audience_definition_id as string;
    ok(
      await call(drafter, 'createSegment', 'POST', '/segments', {
        audience_definition_id: audienceId,
        attribute: 'OPEN_SERVICE_REGION',
        attribute_value: REGION,
        reason: REASON,
      }),
      201,
      'region segment',
    );
    const draftOne = async () => {
      const created = ok(
        await call(drafter, 'createCampaign', 'POST', '/campaigns', {
          campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
          display_name: DISPLAY_NEEDLE,
          reason: REASON,
        }),
        201,
        'campaign',
      );
      return created as { id: string; version: number };
    };
    const versioned = async () => {
      const c = await draftOne();
      return ok(
        await call(drafter, 'createCampaignVersion', 'POST', `/campaigns/${c.id}/versions`, {
          audience_definition_id: audienceId,
          expected_version: c.version,
          reason: REASON,
        }),
        201,
        'version',
      ) as { id: string; version: number; versions: { id: string }[] };
    };
    const validatedOne = async () => {
      const c = await versioned();
      return ok(
        await call(drafter, 'validateCampaign', 'POST', `/campaigns/${c.id}/validation`, {
          campaign_version_id: c.versions[0]?.id,
          expected_version: c.version,
          reason: REASON,
        }),
        200,
        'validate',
      ) as { id: string; version: number; versions: { id: string }[] };
    };
    const scheduledOne = async () => {
      const c = await validatedOne();
      return ok(
        await call(approver, 'scheduleCampaign', 'POST', `/campaigns/${c.id}/schedule`, {
          campaign_version_id: c.versions[0]?.id,
          scheduled_for: SCHEDULED_FOR,
          expected_version: c.version,
          reason: REASON,
        }),
        200,
        'schedule',
      ) as { id: string; version: number; runs: { id: string }[] };
    };
    const draft = await draftOne();
    const validated = await validatedOne();
    const scheduled = await scheduledOne();
    const toRun = await scheduledOne();
    const runningOne = ok(
      await call(approver, 'startCampaignRun', 'POST', `/campaigns/${toRun.id}/run`, {
        expected_version: toRun.version,
        reason: REASON,
      }),
      200,
      'start',
    ) as { id: string; version: number };
    const runId = toRun.runs[0]?.id ?? '';
    // a recipient as the audience job leaves one (FIX-GROW-004): a CANDIDATE of the running run
    const [recipient] = await a().admin.rows<{ id: string }>(
      'INSERT INTO growth.campaign_recipients (campaign_run_id, recipient_user_id, property_id) VALUES ($1, $2, $3) RETURNING id',
      [runId, randomUUID(), randomUUID()],
    );
    const [segment] = await a().admin.rows<{ id: string }>(
      'SELECT id FROM growth.segments WHERE audience_definition_id = $1 ORDER BY created_at LIMIT 1',
      [audienceId],
    );
    return {
      draftId: draft.id,
      draftVersion: draft.version,
      audienceId,
      validatedId: validated.id,
      validatedVersion: validated.version,
      validatedVersionId: validated.versions[0]?.id ?? '',
      scheduledId: scheduled.id,
      scheduledVersion: scheduled.version,
      runningId: runningOne.id,
      runningVersion: runningOne.version,
      runId,
      recipientId: recipient?.id ?? '',
      segmentId: segment?.id ?? '',
    };
  }

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    const one = await activeUser(a());
    drafter = one.principal;
    await assignRole(one.userId, 'platform_admin');
    const two = await activeUser(a());
    await assignRole(two.userId, 'platform_admin');
    const homeowner = await activeUser(a());
    const none = await activeUser(a());
    await a().admin.rows(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 RETURNING id',
      [none.userId],
    );
    const agent = await activeUser(a());
    await assignRole(agent.userId, 'ops_agent');
    const world = new SupplyWorld(a());
    await world.start();
    const company = await world.company();
    for (const who of [company.admin, company.tech]) {
      await a().admin.rows(
        "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner') RETURNING id",
        [who.userId],
      );
    }
    principals = {
      anonymous: undefined,
      homeowner: homeowner.principal,
      technician: company.tech.principal,
      contractorAdmin: company.admin.principal,
      noRole: none.principal,
      opsAgent: agent.principal,
      staff: two.principal,
      staffOneFactor: sessionAs(two.principal, 'one-factor'),
      staffTooOld: sessionAs(two.principal, 'too-old'),
      staffNotRecent: sessionAs(two.principal, 'not-recent'),
    };
    a().authorizer.useReal();
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test('D-3: the matrix covers exactly the 16 Growth routes, each with its permission, method and power flag', () => {
    const routes = growthRoutes(stubGrowthRoutes());
    expect(ROWS).toHaveLength(routes.length);
    expect(routes).toHaveLength(16);
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(row, route.operationId).toBeDefined();
      expect((route.access as { permission: { key: string } }).permission.key).toBe(
        row?.permission,
      );
      expect(route.method, route.operationId).toBe(row?.method);
      expect(route.path.startsWith('/api/v1/manage/growth/'), route.operationId).toBe(true);
      expect(
        (route.access as { recentAuthentication?: boolean }).recentAuthentication === true,
        route.operationId,
      ).toBe(row?.power);
    }
  });

  for (const row of ROWS) {
    const allow = allowedKinds(row);
    test(`${row.operationId} (${row.permission}${row.power ? ', power action' : ''}): ${String(KINDS.length)} kinds, allow ${allow.join('+')}`, async () => {
      const mismatches: string[] = [];
      const f = await seed();
      const before = await fingerprint();
      const forbidden = new Set<string>();
      for (const kind of KINDS) {
        if (allow.includes(kind)) continue;
        const [status, code] = denial(row, kind);
        const got = await call(
          principals[kind],
          row.operationId,
          row.method,
          row.path(f),
          row.body?.(f),
        );
        if (got.status !== status || got.code !== code) {
          mismatches.push(
            `${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(status)} ${code})`,
          );
        }
        if (got.status === 403) forbidden.add(answer(got));
        executed.deny += 1;
      }
      expect(await fingerprint()).toBe(before);
      // D-5: within a row every 403 is the same answer; an unknown id answers it too
      const unknown: Fixture = {
        ...f,
        draftId: randomUUID(),
        audienceId: randomUUID(),
        validatedId: randomUUID(),
        validatedVersionId: randomUUID(),
        scheduledId: randomUUID(),
        runningId: randomUUID(),
        runId: randomUUID(),
        recipientId: randomUUID(),
        segmentId: randomUUID(),
      };
      forbidden.add(
        answer(
          await call(
            principals.opsAgent,
            row.operationId,
            row.method,
            row.path(unknown),
            row.body?.(unknown),
          ),
        ),
      );
      expect(forbidden.size, [...forbidden].join('\n')).toBe(1);
      for (const kind of allow) {
        const fresh = row.method === 'POST' ? await seed() : f;
        const got = await call(
          principals[kind],
          row.operationId,
          row.method,
          row.path(fresh),
          row.body?.(fresh),
        );
        if (got.status !== row.ok) {
          mismatches.push(`ALLOW ${kind}: ${String(got.status)} ${JSON.stringify(got.body)}`);
        } else {
          const wrong = row.check?.(got, fresh);
          if (wrong !== undefined) mismatches.push(`ALLOW ${kind}: ${wrong}`);
        }
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    }, 120_000);
  }

  test('the matrix ran every cell: the allow and deny counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + allowedKinds(r).length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });

  test('step 7 over HTTP: the proposer is refused the approval of their own version, a second administrator approves, and a replay of the approval answers the stored result', async () => {
    const f = await seed();
    const row = ROWS.find((r) => r.operationId === 'scheduleCampaign');
    if (row === undefined) throw new Error('no schedule row');
    const own = await call(drafter, row.operationId, row.method, row.path(f), row.body?.(f));
    expect(own.status).toBe(422);
    expect(own.code).toBe('GROWTH_APPROVER_IS_DRAFTER');
    const key = randomUUID();
    const first = await call(
      principals.staff,
      row.operationId,
      row.method,
      row.path(f),
      row.body?.(f),
      key,
    );
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const before = await fingerprint();
    const again = await call(
      principals.staff,
      row.operationId,
      row.method,
      row.path(f),
      row.body?.(f),
      key,
    );
    expect(again.status).toBe(200);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(again.data).toEqual(first.data);
    expect(await fingerprint()).toBe(before);
  });
});
