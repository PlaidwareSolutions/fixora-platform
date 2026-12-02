import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-GROW-002 over the real pipeline, PostgreSQL, the real Customer & Identity `Authorizer` with
 * the migrated seeds (`identity-growth-campaign-permissions`) and the real staff-grant port:
 *
 * - one `platform_admin` drafts and validates a campaign; a second approves it (OD-W9-06); the
 *   drafter's own approval is refused 422 (`GROWTH_APPROVER_IS_DRAFTER`); the approval and the run
 *   start each need a recent sign-in;
 * - every route is refused to an anonymous caller and an administrator signed in with one factor
 *   (401), and to a homeowner, a technician, a contractor administrator, a user with no role and an
 *   `ops_agent` (403; OD-W9-06: no campaign permission), and no refusal writes a Growth row, a
 *   campaign version, an audience definition or an audit row;
 * - an idempotent replay returns the stored answer and creates no second campaign.
 */
const BASE = '/api/v1/manage/growth';
const REASON = 'Autumn reminder agreed in the weekly planning call';
const REGION = '5a1d3c2e-0b4f-4e6a-8c7d-0000000000aa';
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
/** A run date a week ahead: a past date is refused. */
const SCHEDULED_FOR = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();

describe('FIX-GROW-002: the Growth staff routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let drafter: Principal;
  let approver: Principal;
  let approverId = '';
  let homeowner: Principal;
  let nobody: Principal;
  let agent: Principal;
  let technician: Principal;
  let contractorAdmin: Principal;

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 RETURNING id",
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

  const growthRows = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          `SELECT ((SELECT count(*) FROM growth.campaigns) + (SELECT count(*) FROM growth.segments)
             + (SELECT count(*) FROM growth.campaign_runs)
             + (SELECT count(*) FROM growth.campaign_versions)
             + (SELECT count(*) FROM growth.audience_definitions)
             + (SELECT count(*) FROM platform.audit_events))::text AS n`,
        )
      )[0]?.n,
    );

  interface Campaign {
    id: string;
    version: number;
    state: string;
    versions: { id: string }[];
    runs: { id: string }[];
  }
  const campaignOf = (data: Record<string, unknown>) => data as unknown as Campaign;

  /** A validated campaign drafted and proposed by `drafter`. */
  async function validated(): Promise<Campaign> {
    const first = await call(drafter, 'createSegment', 'POST', '/segments', {
      audience_display_name: 'In-app homeowners in the test region',
      attribute: 'COMMUNICATION_PREFERENCE',
      attribute_value: 'IN_APP',
      reason: REASON,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const audienceId = first.data.audience_definition_id as string;
    const second = await call(drafter, 'createSegment', 'POST', '/segments', {
      audience_definition_id: audienceId,
      attribute: 'OPEN_SERVICE_REGION',
      attribute_value: REGION,
      reason: REASON,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const created = await call(drafter, 'createCampaign', 'POST', '/campaigns', {
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
      display_name: 'Autumn furnace check',
      reason: REASON,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    let campaign = campaignOf(created.data);
    const versioned = await call(
      drafter,
      'createCampaignVersion',
      'POST',
      `/campaigns/${campaign.id}/versions`,
      {
        audience_definition_id: audienceId,
        expected_version: campaign.version,
        reason: REASON,
      },
    );
    expect(versioned.status, JSON.stringify(versioned.body)).toBe(201);
    campaign = campaignOf(versioned.data);
    const valid = await call(
      drafter,
      'validateCampaign',
      'POST',
      `/campaigns/${campaign.id}/validation`,
      {
        campaign_version_id: campaign.versions[0]?.id,
        expected_version: campaign.version,
        reason: REASON,
      },
    );
    expect(valid.status, JSON.stringify(valid.body)).toBe(200);
    return campaignOf(valid.data);
  }

  const schedule = (principal: Principal, campaign: Campaign) =>
    call(principal, 'scheduleCampaign', 'POST', `/campaigns/${campaign.id}/schedule`, {
      campaign_version_id: campaign.versions[0]?.id,
      scheduled_for: SCHEDULED_FOR,
      expected_version: campaign.version,
      reason: REASON,
    });

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: {
        'one-factor': {
          authenticatedAt: minutes(1),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: minutes(1),
        },
        'not-recent': {
          authenticatedAt: minutes(20),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: minutes(30),
        },
      },
    });
    const one = await activeUser(a());
    drafter = one.principal;
    await assignRole(one.userId, 'platform_admin');
    const two = await activeUser(a());
    approver = two.principal;
    approverId = two.userId;
    await assignRole(two.userId, 'platform_admin');
    // a registered user holds the homeowner role
    homeowner = (await activeUser(a())).principal;
    const none = await activeUser(a());
    nobody = none.principal;
    await a().admin.rows(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 RETURNING id',
      [none.userId],
    );
    const three = await activeUser(a());
    agent = three.principal;
    await assignRole(three.userId, 'ops_agent');
    // the partner kinds hold their partner role only
    const world = new SupplyWorld(a());
    await world.start();
    const company = await world.company();
    for (const who of [company.admin, company.tech]) {
      await a().admin.rows(
        "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner') RETURNING id",
        [who.userId],
      );
    }
    technician = company.tech.principal;
    contractorAdmin = company.admin.principal;
    a().authorizer.useReal();
  }, 120_000);

  afterAll(async () => {
    await api?.close();
  });

  test('one administrator drafts and proposes, a second approves and runs it (OD-W9-06)', async () => {
    const campaign = await validated();
    expect(campaign.state).toBe('VALIDATED');

    const own = await schedule(drafter, campaign);
    expect(own.status).toBe(422);
    expect((own.body as { error: { code: string } }).error.code).toBe('GROWTH_APPROVER_IS_DRAFTER');

    const stale = await schedule(sessionAs(approver, 'not-recent'), campaign);
    expect(stale.status).toBe(401);
    expect((stale.body as { error: { code: string } }).error.code).toBe(
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );

    const approved = await schedule(approver, campaign);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const scheduled = campaignOf(approved.data);
    expect(scheduled).toMatchObject({ state: 'SCHEDULED', approved_by_user_id: approverId });
    const runId = scheduled.runs[0]?.id ?? '';

    const staleStart = await call(
      sessionAs(approver, 'not-recent'),
      'startCampaignRun',
      'POST',
      `/campaigns/${campaign.id}/run`,
      { expected_version: scheduled.version, reason: REASON },
    );
    const started = await call(
      approver,
      'startCampaignRun',
      'POST',
      `/campaigns/${campaign.id}/run`,
      {
        expected_version: scheduled.version,
        reason: REASON,
      },
    );
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(staleStart.status).toBe(401);
    expect((staleStart.body as { error: { code: string } }).error.code).toBe(
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    const run = await call(drafter, 'getCampaignRun', 'GET', `/campaign-runs/${runId}`);
    expect(run.status).toBe(200);
    expect(run.data.recipient_counts).toMatchObject({ CANDIDATE: 0, SEND_REQUESTED: 0 });

    const paused = await call(
      approver,
      'pauseCampaign',
      'POST',
      `/campaigns/${campaign.id}/pause`,
      {
        expected_version: campaignOf(started.data).version,
        reason: REASON,
      },
    );
    expect(paused.status).toBe(200);
    const done = await call(
      approver,
      'completeCampaign',
      'POST',
      `/campaigns/${campaign.id}/completion`,
      {
        expected_version: campaignOf(paused.data).version,
        reason: REASON,
      },
    );
    expect(done.status).toBe(200);
    expect(campaignOf(done.data).state).toBe('COMPLETED');

    const audit = await a().admin.rows<{ action: string; reason: string }>(
      "SELECT action, reason FROM platform.audit_events WHERE resource_id = $1 AND action LIKE 'growth.%' ORDER BY occurred_at, audit_id",
      [campaign.id],
    );
    expect(audit.map((row) => row.action)).toEqual([
      'growth.campaign.created',
      'growth.campaign.version_created',
      'growth.campaign.validated',
      'growth.campaign.approved',
      'growth.campaign.run_started',
      'growth.campaign.paused',
      'growth.campaign.completed',
    ]);
    for (const row of audit) expect(row.reason).toBe(REASON);
  });

  test('a stale expected_version is 409 VERSION_CONFLICT; a gated segment is 422', async () => {
    const campaign = await validated();
    const conflict = await call(
      approver,
      'pauseCampaign',
      'POST',
      `/campaigns/${campaign.id}/pause`,
      {
        expected_version: campaign.version - 1,
        reason: REASON,
      },
    );
    expect(conflict.status).toBe(409);
    expect((conflict.body as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT');
    const gated = await call(drafter, 'createSegment', 'POST', '/segments', {
      audience_display_name: 'Furnace owners',
      attribute: 'EQUIPMENT_TYPE',
      attribute_value: 'FURNACE',
      reason: REASON,
    });
    expect(gated.status).toBe(422);
    expect((gated.body as { error: { code: string } }).error.code).toBe(
      'GROWTH_SEGMENT_ATTRIBUTE_GATED',
    );
    const lifecycle = await call(
      drafter,
      'getLifecycleState',
      'GET',
      `/lifecycle-states/${randomUUID()}`,
    );
    expect(lifecycle.status).toBe(404);

    // FIX-MGMT-010 D-2: the two staff lists
    const listed = await call(drafter, 'listCampaigns', 'GET', '/campaigns?limit=1');
    expect(listed.status).toBe(200);
    const page = (listed.body as { data: { campaigns: { id: string }[]; next_after: unknown } })
      .data;
    expect(page.campaigns).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain('user_id');
    const audiences = await call(drafter, 'listAudiences', 'GET', '/audiences');
    expect(audiences.status).toBe(200);
    expect(
      (audiences.body as { data: { audiences: { in_use: boolean }[] } }).data.audiences.some(
        (a) => a.in_use,
      ),
    ).toBe(true);
    for (const path of ['/campaigns?limit=0', '/campaigns?state=DRAFT', '/audiences?after=x']) {
      const refused = await call(drafter, 'listCampaigns', 'GET', path);
      expect(refused.status, path).toBe(400);
      expect((refused.body as { error: { code: string } }).error.code).toBe(
        'GROWTH_REQUEST_INVALID',
      );
    }
  });

  test('an idempotent replay returns the stored answer and creates one campaign', async () => {
    const key = randomUUID();
    const body = {
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
      display_name: 'Replayed campaign',
      reason: REASON,
    };
    const first = await call(drafter, 'createCampaign', 'POST', '/campaigns', body, key);
    const again = await call(drafter, 'createCampaign', 'POST', '/campaigns', body, key);
    expect(first.status).toBe(201);
    expect(again.data.id).toBe(first.data.id);
    const rows = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM growth.campaigns WHERE display_name = 'Replayed campaign'",
    );
    expect(rows[0]?.n).toBe('1');
  });

  test('every route is refused to anonymous, homeowner, technician, contractor_admin, no-role, ops_agent and one-factor callers; nothing is written', async () => {
    const id = randomUUID();
    const routes: readonly [string, 'GET' | 'POST', string, unknown][] = [
      [
        'createCampaign',
        'POST',
        '/campaigns',
        { campaign_type: 'SEASONAL_MAINTENANCE_REMINDER', display_name: 'x', reason: REASON },
      ],
      ['listCampaigns', 'GET', '/campaigns', undefined],
      ['listAudiences', 'GET', '/audiences', undefined],
      ['getCampaign', 'GET', `/campaigns/${id}`, undefined],
      [
        'createCampaignVersion',
        'POST',
        `/campaigns/${id}/versions`,
        { audience_definition_id: id, expected_version: 1, reason: REASON },
      ],
      [
        'validateCampaign',
        'POST',
        `/campaigns/${id}/validation`,
        { campaign_version_id: id, expected_version: 1, reason: REASON },
      ],
      [
        'scheduleCampaign',
        'POST',
        `/campaigns/${id}/schedule`,
        {
          campaign_version_id: id,
          scheduled_for: SCHEDULED_FOR,
          expected_version: 1,
          reason: REASON,
        },
      ],
      ['startCampaignRun', 'POST', `/campaigns/${id}/run`, { expected_version: 1, reason: REASON }],
      ['pauseCampaign', 'POST', `/campaigns/${id}/pause`, { expected_version: 1, reason: REASON }],
      [
        'completeCampaign',
        'POST',
        `/campaigns/${id}/completion`,
        { expected_version: 1, reason: REASON },
      ],
      ['getCampaignRun', 'GET', `/campaign-runs/${id}`, undefined],
      ['getCampaignRecipientStatus', 'GET', `/campaign-recipients/${id}`, undefined],
      ['getCampaignAttributions', 'GET', `/campaign-recipients/${id}/attributions`, undefined],
      [
        'createSegment',
        'POST',
        '/segments',
        { audience_display_name: 'x', attribute: 'MARKETING_CONSENT', reason: REASON },
      ],
      ['getSegment', 'GET', `/segments/${id}`, undefined],
      ['getLifecycleState', 'GET', `/lifecycle-states/${id}`, undefined],
    ];
    const before = await growthRows();
    for (const [operationId, method, path, body] of routes) {
      const anonymous = await call(undefined, operationId, method, path, body);
      expect(anonymous.status, `${operationId} anonymous`).toBe(401);
      for (const [label, principal] of [
        ['homeowner', homeowner],
        ['technician', technician],
        ['contractor_admin', contractorAdmin],
        ['no role', nobody],
        ['ops_agent', agent],
      ] as const) {
        const refused = await call(principal, operationId, method, path, body);
        expect(refused.status, `${operationId} ${label}`).toBe(403);
        expect(refused.code, `${operationId} ${label}`).toBe('AUTH_FORBIDDEN');
      }
      const weak = await call(sessionAs(approver, 'one-factor'), operationId, method, path, body);
      expect(weak.status, `${operationId} one factor`).toBe(401);
      expect(weak.code, `${operationId} one factor`).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    }
    expect(await growthRows()).toBe(before);
  });
});
