import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-INT-002 over the real pipeline, PostgreSQL and the real Customer & Identity `Authorizer`
 * (plan section 5):
 *
 * - Authorization (D-10, D-11): anonymous 401; a registered user with no role, a homeowner, an
 *   `ops_agent`, a technician and a contractor admin (partner) 403 on all six routes; a `platform_admin` with one factor kind refused everywhere and
 *   one with an old sign-in refused on the two commands (the power actions; RebuildProjection
 *   since FIX-INT-005, G-INT-005-3) and on no read; none writes anything.
 * - DefineMetric: version 1 from the catalogue, 201, audited; an idempotent replay; a stale
 *   expected version is `VERSION_CONFLICT`; the catalogue holds no version 2 (409 up to date).
 * - RebuildProjection: CURRENT to REBUILDING under the version read, its values cleared; a stale
 *   version is `VERSION_CONFLICT`; a REBUILDING projection is refused.
 * - Small-group suppression (OD-W9-15): as the bootstrap composes it, every count is withheld; with a
 *   suite-composed minimum, a value at the minimum is shown and one below it is not.
 * - GetModelEvaluation: structured fields only, never the person; audited.
 */

const BASE = '/api/v1/manage/analytics';
/** FIX-INT-006: the agreement read of one version set (the prompt and rule ids default to the model's). */
const agreementPath = (model: string, prompt = model, rule = model): string =>
  `${BASE}/model-evaluation-agreement?model_version_id=${model}&prompt_version_id=${prompt}&rule_version_id=${rule}`;

async function assignRole(api: IdentityApi, userId: string, roleKey: string): Promise<void> {
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
    [userId, roleKey],
  );
}

/** A partner member (`technician` or `contractor_admin`): a membership first, then the role (ADR-0012 R8). */
async function partnerMember(api: IdentityApi, roleKey: string): Promise<Principal> {
  const member = await activeUser(api);
  const organizationId = randomUUID();
  await api.admin.rows(
    'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) RETURNING id',
    [organizationId, member.userId],
  );
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = $3 RETURNING id",
    [member.userId, organizationId, roleKey],
  );
  return member.principal;
}

/** A projection in `state`, by SQL (FIX-INT-004 creates them; no route does). */
async function projection(api: IdentityApi, state: string): Promise<{ id: string; key: string }> {
  const key = `P_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  const rows = await api.admin.rows<{ id: string }>(
    'INSERT INTO intelligence.event_projections (projection_key, state) VALUES ($1, $2) RETURNING id',
    [key, state],
  );
  return { id: String(rows[0]?.id), key };
}

/** A stored value of the metric's newest version from the projection, by SQL. */
async function value(
  api: IdentityApi,
  input: {
    metricKey: string;
    projectionId: string;
    numerator: number;
    denominator?: number | null;
    hour: number;
    serviceRegionId?: string | null;
  },
): Promise<void> {
  await api.admin.rows(
    `INSERT INTO intelligence.metric_values
       (metric_definition_id, event_projection_id, period_start, period_end, market_id,
        service_region_id, numerator, denominator, computed_at)
     SELECT d.id, $2, $3::timestamptz, $3::timestamptz + interval '1 hour', $4, $5, $6, $7, $3::timestamptz + interval '2 hours'
       FROM intelligence.metric_definitions d WHERE d.metric_key = $1
      ORDER BY d.definition_version DESC LIMIT 1 RETURNING id`,
    [
      input.metricKey,
      input.projectionId,
      new Date(Date.UTC(2026, 10, 1, input.hour)).toISOString(),
      randomUUID(),
      input.serviceRegionId ?? null,
      input.numerator,
      input.denominator ?? null,
    ],
  );
}

/** FIX-INT-006: stores `count` evaluations of a version set, each of another person and case. */
async function evaluations(
  api: IdentityApi,
  set: { readonly model: string; readonly prompt?: string; readonly rule?: string },
  count: number,
  stages: { readonly review?: string; readonly technician?: boolean } = {},
  /** One homeowner for every row; absent, each row is another homeowner. */
  subject?: string,
): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await api.admin.rows(
      `INSERT INTO intelligence.model_evaluations
         (diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
          prediction_source_event_id, predicted_at, model_version_id, prompt_version_id,
          rule_version_id, review_outcome, review_source_event_id, reviewed_at,
          technician_finding_code, technician_source_event_id, technician_observed_at)
       VALUES ($1, $2, now(), 'RESULT_READY', $3, now() - interval '1 hour', $4, $5, $6,
               $7, $8, $9, $10, $11, $12)`,
      [
        randomUUID(),
        subject ?? randomUUID(),
        randomUUID(),
        set.model,
        set.prompt ?? set.model,
        set.rule ?? set.model,
        stages.review ?? null,
        stages.review === undefined ? null : randomUUID(),
        stages.review === undefined ? null : new Date(),
        stages.technician === true ? 'TECHNICIAN_CONFIRMED' : null,
        stages.technician === true ? randomUUID() : null,
        stages.technician === true ? new Date() : null,
      ],
    );
  }
}

describe('FIX-INT-002 the Intelligence staff routes (as the bootstrap composes them)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId = '';
  let nobody: Principal;
  let homeowner: Principal;
  let opsAgent: Principal;
  let technician: Principal;
  let contractorAdmin: Principal;

  const get = (principal: Principal | undefined, operationId: string, path: string) =>
    a().call({
      operationId,
      method: 'GET',
      path,
      ...(principal === undefined ? {} : { principal }),
    });
  const post = (
    principal: Principal | undefined,
    operationId: string,
    path: string,
    body: unknown,
    key?: string,
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path,
      body,
      ...(key === undefined ? {} : { key }),
      ...(principal === undefined ? {} : { principal }),
    });
  const define = (
    principal: Principal | undefined,
    metricKey: string,
    body: unknown,
    key?: string,
  ) => post(principal, 'defineAnalyticsMetric', `${BASE}/metrics/${metricKey}/versions`, body, key);
  const rebuild = (principal: Principal | undefined, projectionKey: string, body: unknown) =>
    post(
      principal,
      'rebuildAnalyticsProjection',
      `${BASE}/projections/${projectionKey}/rebuild`,
      body,
    );
  const counts = async () =>
    (
      await a().admin.rows<{
        definitions: number;
        values: number;
        projections: number;
        audits: number;
      }>(
        "SELECT (SELECT count(*)::int FROM intelligence.metric_definitions) AS definitions, (SELECT count(*)::int FROM intelligence.metric_values) AS values, (SELECT count(*)::int FROM intelligence.event_projections WHERE state = 'REBUILDING') AS projections, (SELECT count(*)::int FROM platform.audit_events WHERE action LIKE 'intelligence.%') AS audits",
      )
    )[0];

  beforeAll(async () => {
    const longAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    api = await startIdentityApi({
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
        'old-sign-in': {
          authenticatedAt: longAgo,
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: longAgo,
        },
      },
    });
    const first = await activeUser(a());
    admin = first.principal;
    adminId = first.userId;
    await assignRole(a(), adminId, 'platform_admin');
    nobody = (await activeUser(a())).principal;
    const owner = await activeUser(a());
    homeowner = owner.principal;
    await assignRole(a(), owner.userId, 'homeowner');
    const agent = await activeUser(a());
    opsAgent = agent.principal;
    await assignRole(a(), agent.userId, 'ops_agent');
    technician = await partnerMember(a(), 'technician');
    contractorAdmin = await partnerMember(a(), 'contractor_admin');
    // the real Customer & Identity Authorizer over the seeded permissions (the migration of FIX-INT-002)
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  const everyRoute = (principal: Principal | undefined, projectionKey: string) => [
    () => get(principal, 'listAnalyticsCatalog', `${BASE}/catalog`),
    () => get(principal, 'getAnalyticsMetric', `${BASE}/metrics/SAFETY_ESCALATIONS`),
    () =>
      get(principal, 'getAnalyticsGeoDensity', `${BASE}/metrics/SAFETY_ESCALATIONS/geo-density`),
    () => define(principal, 'MANUAL_DISPATCHES', { reason: 'x' }),
    () => get(principal, 'getAnalyticsDashboardProjection', `${BASE}/projections/${projectionKey}`),
    () => rebuild(principal, projectionKey, { expected_version: 1, reason: 'x' }),
    () => get(principal, 'getModelEvaluation', `${BASE}/model-evaluations/${randomUUID()}`),
    () => get(principal, 'getModelEvaluationAgreement', agreementPath(randomUUID())),
  ];

  test('anonymous, no role, homeowner, ops_agent, technician and contractor_admin (partner) are refused on all seven routes, and nothing is written', async () => {
    const target = await projection(a(), 'CURRENT');
    const before = await counts();
    for (const [principal, status, code] of [
      [undefined, 401, 'AUTH_REQUIRED'],
      [nobody, 403, 'AUTH_FORBIDDEN'],
      [homeowner, 403, 'AUTH_FORBIDDEN'],
      [opsAgent, 403, 'AUTH_FORBIDDEN'],
      [technician, 403, 'AUTH_FORBIDDEN'],
      [contractorAdmin, 403, 'AUTH_FORBIDDEN'],
    ] as const) {
      const label = principal === undefined ? 'anonymous' : principal.subject;
      for (const call of everyRoute(principal, target.key)) {
        const result = await call();
        expect([result.status, result.code], label).toEqual([status, code]);
      }
    }
    expect(await counts()).toEqual(before);
  });

  test('the staff rules: one factor kind is refused everywhere; an old sign-in on the two commands, never on a read', async () => {
    const target = await projection(a(), 'CURRENT');
    const before = await counts();
    for (const call of everyRoute(sessionAs(admin, 'one-factor'), target.key)) {
      expect((await call()).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    }
    const old = sessionAs(admin, 'old-sign-in');
    expect((await define(old, 'MANUAL_DISPATCHES', { reason: 'x' })).code).toBe(
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    // a read is not a power action: it reaches its handler
    expect((await get(old, 'getAnalyticsMetric', `${BASE}/metrics/NOT_LISTED`)).code).toBe(
      'INTELLIGENCE_METRIC_NOT_IN_CATALOG',
    );
    expect(
      (await get(old, 'getModelEvaluation', `${BASE}/model-evaluations/${randomUUID()}`)).code,
    ).toBe('INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND');
    expect(await counts()).toEqual(before);
    expect(
      (await rebuild(old, target.key, { expected_version: 1, reason: 'old sign-in' })).code,
    ).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(await counts()).toEqual(before);
  });

  test('DefineMetric: version 1 from the catalogue, audited; a replay answers the same; a stale version conflicts; no version 2 exists', async () => {
    const key = randomUUID();
    const first = await define(admin, 'JOB_OFFER_ACCEPTANCE_RATE', { reason: 'first list' }, key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.data.metric_definition).toMatchObject({
      metric_key: 'JOB_OFFER_ACCEPTANCE_RATE',
      definition_version: 1,
      value_kind: 'RATIO',
      numerator_events: ['fixora.marketplace_fulfillment.job_accepted'],
      denominator_events: ['fixora.marketplace_fulfillment.job_offered'],
    });
    const replay = await define(admin, 'JOB_OFFER_ACCEPTANCE_RATE', { reason: 'first list' }, key);
    expect(replay.status).toBe(201);
    expect(replay.data).toEqual(first.data);
    const stale = await define(admin, 'JOB_OFFER_ACCEPTANCE_RATE', { reason: 'again' });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(stale.body).toMatchObject({ error: { details: { current_version: 1 } } });
    const next = await define(admin, 'JOB_OFFER_ACCEPTANCE_RATE', {
      expected_version: 1,
      reason: 'again',
    });
    expect([next.status, next.code]).toEqual([409, 'INTELLIGENCE_METRIC_UP_TO_DATE']);
    const unknown = await define(admin, 'NOT_LISTED', { reason: 'x' });
    expect([unknown.status, unknown.code]).toEqual([404, 'INTELLIGENCE_METRIC_NOT_IN_CATALOG']);
    const extra = await define(admin, 'MANUAL_DISPATCHES', { reason: 'x', value_kind: 'COUNT' });
    expect([extra.status, extra.code]).toEqual([400, 'INTELLIGENCE_REQUEST_INVALID']);
    const audits = await a().admin.rows<{ action: string; actor_id: string; reason: string }>(
      "SELECT action, actor_id, reason FROM platform.audit_events WHERE action = 'intelligence.metric.defined' AND resource_id = $1",
      [String((first.data.metric_definition as Record<string, unknown>).id)],
    );
    expect(audits).toEqual([
      { action: 'intelligence.metric.defined', actor_id: adminId, reason: 'first list' },
    ]);
  });

  test('as the bootstrap composes it (OD-W9-15, G-INT-002-1: 10 events, rounded to tens): a count is shown rounded down and one below 10 is withheld, on the metric, the geo density and the dashboard', async () => {
    expect((await define(admin, 'SAFETY_ESCALATIONS', { reason: 'listed' })).status).toBe(201);
    const target = await projection(a(), 'CURRENT');
    const region = randomUUID();
    await value(a(), {
      metricKey: 'SAFETY_ESCALATIONS',
      projectionId: target.id,
      numerator: 507,
      hour: 1,
      serviceRegionId: region,
    });
    const small = randomUUID();
    await value(a(), {
      metricKey: 'SAFETY_ESCALATIONS',
      projectionId: target.id,
      numerator: 9,
      hour: 0,
      serviceRegionId: small,
    });
    const shown = { status: 'SHOWN', numerator: 500, denominator: null };
    const withheld = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
    const metric = await get(admin, 'getAnalyticsMetric', `${BASE}/metrics/SAFETY_ESCALATIONS`);
    expect(metric.status, JSON.stringify(metric.body)).toBe(200);
    expect(metric.data).toMatchObject({ minimum_group_size: 10, has_more: false });
    expect(metric.data.values).toEqual([
      expect.objectContaining({ service_region_id: region, value: shown }),
      expect.objectContaining({ service_region_id: small, value: withheld }),
    ]);
    const geo = await get(
      admin,
      'getAnalyticsGeoDensity',
      `${BASE}/metrics/SAFETY_ESCALATIONS/geo-density`,
    );
    expect(geo.data).toMatchObject({ level: 'SERVICE_REGION', minimum_group_size: 10 });
    expect(geo.data.regions).toEqual([
      expect.objectContaining({ service_region_id: region, value: shown }),
      expect.objectContaining({ service_region_id: small, value: withheld }),
    ]);
    const dashboard = await get(
      admin,
      'getAnalyticsDashboardProjection',
      `${BASE}/projections/${target.key}`,
    );
    expect(dashboard.data).toMatchObject({
      state: 'CURRENT',
      served_as_current: true,
      minimum_group_size: 10,
    });
    expect(dashboard.data.values).toEqual([
      expect.objectContaining({ value: shown }),
      expect.objectContaining({ value: withheld }),
    ]);
    // the exact counts never leave: not the 507, and not the 9
    expect(JSON.stringify([metric.body, geo.body, dashboard.body])).not.toMatch(
      /"numerator":(507|9)\b/,
    );
    const bad = await get(
      admin,
      'getAnalyticsMetric',
      `${BASE}/metrics/SAFETY_ESCALATIONS?limit=101`,
    );
    expect([bad.status, bad.code]).toEqual([400, 'INTELLIGENCE_REQUEST_INVALID']);
  });

  test('ListAnalyticsCatalog (FIX-MGMT-011 D-2): the metric list with what is recorded, the known projection, and no count', async () => {
    const before = await counts();
    const first = await get(admin, 'listAnalyticsCatalog', `${BASE}/catalog`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const catalog = first.data as {
      minimum_group_size: number | null;
      metrics: {
        metric_key: string;
        source: string;
        versions: { definition_version: number; defined_at: string | null }[];
      }[];
      projections: { projection_key: string; state: string | null; version: number | null }[];
    };
    expect(catalog.minimum_group_size).toBe(10);
    expect(catalog.metrics.map((m) => m.metric_key)).toEqual([
      'SAFETY_ESCALATIONS',
      'HUMAN_REVIEW_RATE',
      'MANUAL_DISPATCHES',
      'JOB_OFFER_ACCEPTANCE_RATE',
      'BOOKING_CONVERSION_RATE',
    ]);
    for (const metric of catalog.metrics) {
      expect(
        metric.versions.map((v) => v.definition_version),
        metric.metric_key,
      ).toEqual([1]);
    }
    // what the list says is recorded is what the metric read answers: 200 when recorded, 404 when not
    for (const metric of catalog.metrics) {
      const read = await get(admin, 'getAnalyticsMetric', `${BASE}/metrics/${metric.metric_key}`);
      expect(read.status, metric.metric_key).toBe(
        metric.versions[0]?.defined_at === null ? 404 : 200,
      );
    }
    expect(
      catalog.metrics.find((m) => m.metric_key === 'SAFETY_ESCALATIONS')?.versions[0]?.defined_at,
    ).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(catalog.projections.map((p) => p.projection_key)).toEqual(['OPERATIONAL_EVENT_COUNTS']);
    // the projection row, made as the worker makes it, is then listed with its state and version
    await a().admin.rows(
      "INSERT INTO intelligence.event_projections (projection_key, state) VALUES ('OPERATIONAL_EVENT_COUNTS', 'PENDING') ON CONFLICT (projection_key) DO NOTHING RETURNING id",
    );
    const second = await get(admin, 'listAnalyticsCatalog', `${BASE}/catalog`);
    const [listed] = (second.data as typeof catalog).projections;
    const board = await get(
      admin,
      'getAnalyticsDashboardProjection',
      `${BASE}/projections/OPERATIONAL_EVENT_COUNTS`,
    );
    expect(listed).toMatchObject({ state: board.data.state, version: board.data.version });
    expect(JSON.stringify([first.body, second.body])).not.toMatch(
      /"numerator":|"denominator":|"values"|"status"/,
    );
    const bad = await get(admin, 'listAnalyticsCatalog', `${BASE}/catalog?limit=1`);
    expect([bad.status, bad.code]).toEqual([400, 'INTELLIGENCE_REQUEST_INVALID']);
    expect({ ...(await counts()) }).toEqual({ ...before });
  });

  test('RebuildProjection: CURRENT to REBUILDING under the version read, its values cleared, audited; stale and REBUILDING refused', async () => {
    const target = await projection(a(), 'CURRENT');
    await value(a(), {
      metricKey: 'SAFETY_ESCALATIONS',
      projectionId: target.id,
      numerator: 3,
      hour: 5,
    });
    const stale = await rebuild(admin, target.key, { expected_version: 7, reason: 'x' });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    const rebuilt = await rebuild(admin, target.key, { expected_version: 1, reason: 'bad facts' });
    expect(rebuilt.status, JSON.stringify(rebuilt.body)).toBe(200);
    expect(rebuilt.data.projection).toMatchObject({
      projection_key: target.key,
      state: 'REBUILDING',
      version: 3,
    });
    const left = await a().admin.rows<{ n: number }>(
      'SELECT count(*)::int AS n FROM intelligence.metric_values WHERE event_projection_id = $1',
      [target.id],
    );
    expect(left).toEqual([{ n: 0 }]);
    const again = await rebuild(admin, target.key, { expected_version: 3, reason: 'again' });
    expect([again.status, again.code]).toEqual([409, 'INTELLIGENCE_INVALID_STATE_TRANSITION']);
    const missing = await rebuild(admin, 'P_NONE', { expected_version: 1, reason: 'x' });
    expect([missing.status, missing.code]).toEqual([
      404,
      'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND',
    ]);
    const audits = await a().admin.rows<{ action: string; reason: string }>(
      "SELECT action, reason FROM platform.audit_events WHERE action = 'intelligence.projection.rebuild-started' AND resource_id = $1",
      [target.id],
    );
    expect(audits).toEqual([
      { action: 'intelligence.projection.rebuild-started', reason: 'bad facts' },
    ]);
  });

  test('GetModelEvaluation: structured fields only, never the person, audited', async () => {
    const subject = randomUUID();
    const rows = await a().admin.rows<{ id: string }>(
      `INSERT INTO intelligence.model_evaluations
         (diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
          prediction_classification, prediction_confidence, prediction_source_event_id, predicted_at)
       VALUES ($1, $2, now(), 'RESULT_READY', 'WATER_HEATER', 0.8125, $3, now()) RETURNING id`,
      [randomUUID(), subject, randomUUID()],
    );
    const id = String(rows[0]?.id);
    const read = await get(admin, 'getModelEvaluation', `${BASE}/model-evaluations/${id}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.data).toMatchObject({
      id,
      prediction: { outcome: 'RESULT_READY', classification: 'WATER_HEATER', confidence: 0.8125 },
      human_review: null,
      technician_confirmation: null,
      final_outcome: null,
    });
    expect(JSON.stringify(read.body)).not.toContain(subject);
    const audits = await a().admin.rows<{ actor_id: string }>(
      "SELECT actor_id FROM platform.audit_events WHERE action = 'intelligence.model-evaluation.read' AND resource_id = $1",
      [id],
    );
    expect(audits).toEqual([{ actor_id: adminId }]);
    const malformed = await get(
      admin,
      'getModelEvaluation',
      `${BASE}/model-evaluations/not-a-uuid`,
    );
    expect([malformed.status, malformed.code]).toEqual([400, 'INTELLIGENCE_REQUEST_INVALID']);
  });

  test('FIX-INT-006 GetModelEvaluationAgreement as the bootstrap composes it (OD-W9-15: 10 homeowners): a set with a few evaluations reads exactly as a set with none, and nothing is written', async () => {
    const stored = randomUUID();
    const empty = randomUUID();
    await evaluations(a(), { model: stored }, 3, { review: 'RESULT_READY', technician: true });
    const before = await a().admin.rows<{ n: number }>(
      'SELECT count(*)::int AS n FROM platform.audit_events',
    );
    const withheld = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
    const shape = (id: string) => ({
      model_version_id: id,
      prompt_version_id: id,
      rule_version_id: id,
      minimum_group_size: 10,
      rounded_to: 10,
      evaluations: withheld,
      review_agreement: withheld,
      technician_confirmed: withheld,
    });
    const first = await get(admin, 'getModelEvaluationAgreement', agreementPath(stored));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.data).toEqual(shape(stored));
    const second = await get(admin, 'getModelEvaluationAgreement', agreementPath(empty));
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.data).toEqual(shape(empty));
    // an aggregate with no person in it: no audit row, unlike the read of one evaluation
    expect(
      await a().admin.rows<{ n: number }>('SELECT count(*)::int AS n FROM platform.audit_events'),
    ).toEqual(before);
  });

  test('FIX-INT-006 GetModelEvaluationAgreement: all three version ids are required, each once and well formed, and no other parameter is accepted', async () => {
    const id = randomUUID();
    const base = `${BASE}/model-evaluation-agreement`;
    for (const [query, fields] of [
      ['', ['model_version_id', 'prompt_version_id', 'rule_version_id']],
      [`?model_version_id=${id}&prompt_version_id=${id}`, ['rule_version_id']],
      [`?model_version_id=${id}&prompt_version_id=${id}&rule_version_id=nope`, ['rule_version_id']],
      [
        `?model_version_id=${id.toUpperCase()}&prompt_version_id=${id}&rule_version_id=${id}`,
        ['model_version_id'],
      ],
      [
        `?model_version_id=${id}&model_version_id=${id}&prompt_version_id=${id}&rule_version_id=${id}`,
        ['model_version_id'],
      ],
      [
        `?model_version_id=${id}&prompt_version_id=${id}&rule_version_id=${id}&market_id=${id}`,
        ['market_id'],
      ],
    ] as const) {
      const refused = await get(admin, 'getModelEvaluationAgreement', `${base}${query}`);
      expect([refused.status, refused.code], query).toEqual([400, 'INTELLIGENCE_REQUEST_INVALID']);
      expect(
        (refused.body as { error: { details: { fields: string[] } } }).error.details.fields,
        query,
      ).toEqual(fields);
    }
  });
});

describe('FIX-INT-002 the small-group boundary over HTTP (a suite-composed minimum, OD-W9-15)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;

  beforeAll(async () => {
    api = await startIdentityApi({ intelligenceMinimumGroupSize: 5 });
    const first = await activeUser(a());
    admin = first.principal;
    await assignRole(a(), first.userId, 'platform_admin');
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('a ratio is shown only when both counts and its remainder are at least N; below it reads withheld; a STALE projection is never shown', async () => {
    const defined = await a().call({
      operationId: 'defineAnalyticsMetric',
      method: 'POST',
      path: `${BASE}/metrics/HUMAN_REVIEW_RATE/versions`,
      body: { reason: 'listed' },
      principal: admin,
    });
    expect(defined.status, JSON.stringify(defined.body)).toBe(201);
    const current = await projection(a(), 'CURRENT');
    const stale = await projection(a(), 'STALE');
    const shared = { metricKey: 'HUMAN_REVIEW_RATE', projectionId: current.id };
    await value(a(), { ...shared, numerator: 6, denominator: 11, hour: 4 });
    // the remainder is four
    await value(a(), { ...shared, numerator: 5, denominator: 9, hour: 3 });
    await value(a(), { ...shared, numerator: 4, denominator: 9, hour: 2 });
    await value(a(), { ...shared, numerator: 6, denominator: 4, hour: 1 });
    await value(a(), {
      metricKey: 'HUMAN_REVIEW_RATE',
      projectionId: stale.id,
      numerator: 50,
      denominator: 90,
      hour: 0,
    });
    const read = await a().call({
      operationId: 'getAnalyticsMetric',
      method: 'GET',
      path: `${BASE}/metrics/HUMAN_REVIEW_RATE`,
      principal: admin,
    });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.data.minimum_group_size).toBe(5);
    expect((read.data.values as { value: unknown }[]).map((v) => v.value)).toEqual([
      { status: 'SHOWN', numerator: 5, denominator: 10 },
      { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' },
      { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' },
      { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' },
      { status: 'WITHHELD', reason: 'PROJECTION_NOT_CURRENT' },
    ]);
  });

  test('geo density: a region at N is shown, a region below N is withheld, a market-only value is not listed (review minor 5)', async () => {
    const defined = await a().call({
      operationId: 'defineAnalyticsMetric',
      method: 'POST',
      path: `${BASE}/metrics/MANUAL_DISPATCHES/versions`,
      body: { reason: 'listed' },
      principal: admin,
    });
    expect(defined.status, JSON.stringify(defined.body)).toBe(201);
    const current = await projection(a(), 'CURRENT');
    const atN = randomUUID();
    const belowN = randomUUID();
    const shared = { metricKey: 'MANUAL_DISPATCHES', projectionId: current.id };
    await value(a(), { ...shared, numerator: 5, hour: 2, serviceRegionId: atN });
    await value(a(), { ...shared, numerator: 4, hour: 1, serviceRegionId: belowN });
    await value(a(), { ...shared, numerator: 40, hour: 3 });
    const geo = await a().call({
      operationId: 'getAnalyticsGeoDensity',
      method: 'GET',
      path: `${BASE}/metrics/MANUAL_DISPATCHES/geo-density`,
      principal: admin,
    });
    expect(geo.status, JSON.stringify(geo.body)).toBe(200);
    expect(geo.data).toMatchObject({ level: 'SERVICE_REGION', minimum_group_size: 5 });
    expect(
      (geo.data.regions as { service_region_id: string; value: unknown }[]).map((r) => [
        r.service_region_id,
        r.value,
      ]),
    ).toEqual([
      [atN, { status: 'SHOWN', numerator: 5, denominator: null }],
      [belowN, { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' }],
    ]);
  });

  test('FIX-INT-006 GetModelEvaluationAgreement at N = 5: a figure is shown only when every group it is made of, and the disagreeing remainder, is at least N homeowners, rounded to a multiple of N; only the exact set is counted', async () => {
    const read = async (model: string, prompt = model, rule = model) => {
      const got = await a().call({
        operationId: 'getModelEvaluationAgreement',
        method: 'GET',
        path: agreementPath(model, prompt, rule),
        principal: admin,
      });
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      expect(got.data.minimum_group_size).toBe(5);
      expect(got.data.rounded_to).toBe(5);
      return [got.data.evaluations, got.data.review_agreement, got.data.technician_confirmed];
    };
    const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
    const count = (numerator: number) => ({ status: 'SHOWN', numerator, denominator: null });

    // 6 agreed, 5 disagreed, 1 not reviewed; 5 of them technician-confirmed, each another
    // homeowner. Rounded to fives (G-INT-006-1): 10 beside 5 of 10 does not say that exactly one
    // is not yet reviewed
    const shown = randomUUID();
    await evaluations(a(), { model: shown }, 5, { review: 'RESULT_READY', technician: true });
    await evaluations(a(), { model: shown }, 1, { review: 'RESULT_READY' });
    await evaluations(a(), { model: shown }, 5, { review: 'HUMAN_REVIEW_REQUIRED' });
    await evaluations(a(), { model: shown }, 1);
    expect(await read(shown)).toEqual([
      count(10),
      { status: 'SHOWN', numerator: 5, denominator: 10 },
      count(5),
    ]);

    // each homeowner counts once: 12 evaluations of one homeowner, all confirmed, are a group of
    // one, and beside five other homeowners they add one to the count, not twelve
    const one = randomUUID();
    await evaluations(a(), { model: one }, 12, { technician: true }, randomUUID());
    expect(await read(one)).toEqual([below, below, below]);
    await evaluations(a(), { model: one }, 5, { technician: true });
    expect(await read(one)).toEqual([count(5), below, count(5)]);

    // 9 agreed, 4 disagreed: the remainder is a group below N, so the agreement is withheld
    const remainder = randomUUID();
    await evaluations(a(), { model: remainder }, 9, { review: 'RESULT_READY' });
    await evaluations(a(), { model: remainder }, 4, {
      review: 'SAFETY_ESCALATION',
      technician: true,
    });
    expect(await read(remainder)).toEqual([count(10), below, below]);

    // 4 agreed, 6 disagreed: the agreeing part is below N
    const few = randomUUID();
    await evaluations(a(), { model: few }, 4, { review: 'RESULT_READY' });
    await evaluations(a(), { model: few }, 6, { review: 'UNSUPPORTED' });
    expect(await read(few)).toEqual([count(10), below, below]);

    // 4 evaluations, and a set with none: both read as below N
    const small = randomUUID();
    await evaluations(a(), { model: small }, 4, { review: 'RESULT_READY', technician: true });
    expect(await read(small)).toEqual([below, below, below]);
    expect(await read(randomUUID())).toEqual([below, below, below]);

    // the exact set only: the same model under another prompt or rule is another group
    const model = randomUUID();
    const prompt = randomUUID();
    await evaluations(a(), { model }, 5);
    await evaluations(a(), { model, prompt }, 7);
    expect((await read(model))[0]).toEqual(count(5));
    expect((await read(model, prompt))[0]).toEqual(count(5));
    expect((await read(model, model, prompt))[0]).toEqual(below);
  });
});
