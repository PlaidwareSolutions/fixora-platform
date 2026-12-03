import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { intelligenceRoutes } from './routes/intelligence.js';
import { stubIntelligenceRoutes } from './test-support/domains.js';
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
 * FIX-INT-005 plan D-2 to D-5 (requirement step 1; AC "the authorization matrix is complete and
 * every refused cell is tested"): every Intelligence route against every actor kind over the real
 * HTTP pipeline, PostgreSQL and the real Customer & Identity `Authorizer` with the migrated seeds
 * (only `platform_admin` holds an analytics key). One row per route (7, with FIX-MGMT-011's list); the inventory holds the
 * rows equal to the route table. Every kind meets every route: the row names who is ALLOWED and
 * what an allowed call shows; every other kind is DENIED (401 anonymous, the staff session codes,
 * otherwise 403) and no denial writes anything (every `intelligence` table, the Intelligence audit
 * rows and the Intelligence outbox rows). Within a row every 403 is one answer, byte for byte with
 * the headers, and an unknown key or id answers it too: a refused caller cannot learn whether a
 * metric, a projection or an evaluation exists.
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

const BASE = '/api/v1/manage/analytics';
const REASON = 'Reviewed metric list, matrix run';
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
  readonly metricKey: string;
  readonly projectionKey: string;
  readonly projectionId: string;
  readonly evaluationId: string;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly method: 'GET' | 'POST';
  readonly path: (f: Fixture) => string;
  readonly body?: (f: Fixture) => unknown;
  /** A power action (ADR-0014): a recent sign-in is required. */
  readonly power: boolean;
  /** An allowed answer's check; a mismatch is described. */
  readonly check: (got: CallResult, f: Fixture) => string | undefined;
}

const answer = (r: CallResult) =>
  JSON.stringify([
    r.status,
    (r.body as { error?: { code?: unknown } }).error?.code,
    (r.body as { error?: { message?: unknown } }).error?.message,
    r.headers.get('content-type'),
    r.headers.get('cache-control'),
    r.headers.get('idempotency-replayed'),
  ]);
const status = (got: CallResult, wanted: number): string | undefined =>
  got.status === wanted ? undefined : `${String(got.status)} ${JSON.stringify(got.body)}`;

/** The version set the agreement read is asked for; the read scan stores an evaluation under it. */
const VERSION_SET = Object.freeze({
  model: '0b0f6a52-7c7e-4f65-9d3f-5f3a1f2c9a01',
  prompt: '0b0f6a52-7c7e-4f65-9d3f-5f3a1f2c9a02',
  rule: '0b0f6a52-7c7e-4f65-9d3f-5f3a1f2c9a03',
});

const ROWS: readonly Row[] = [
  {
    operationId: 'listAnalyticsCatalog',
    permission: 'analytics.read',
    method: 'GET',
    path: () => '/catalog',
    power: false,
    // FIX-MGMT-011 D-2: the metric list, never a count
    check: (got, f) =>
      status(got, 200) ??
      ((got.data.metrics as { metric_key: string }[]).some((m) => m.metric_key === f.metricKey)
        ? undefined
        : 'the fixture metric is not listed'),
  },
  {
    operationId: 'getAnalyticsMetric',
    permission: 'analytics.read',
    method: 'GET',
    path: (f) => `/metrics/${f.metricKey}`,
    power: false,
    check: (got, f) =>
      status(got, 200) ?? (got.data.metric_key === f.metricKey ? undefined : 'another metric'),
  },
  {
    operationId: 'getAnalyticsGeoDensity',
    permission: 'analytics.read',
    method: 'GET',
    path: (f) => `/metrics/${f.metricKey}/geo-density`,
    power: false,
    check: (got) => status(got, 200),
  },
  {
    operationId: 'defineAnalyticsMetric',
    permission: 'analytics-metric.define',
    method: 'POST',
    path: (f) => `/metrics/${f.metricKey}/versions`,
    body: () => ({ expected_version: 1, reason: REASON }),
    power: true,
    // the fixture's metric already holds the catalogue's only version: the refusal a handler
    // gives proves the caller was let through (the definition itself is FIX-INT-002's suite)
    check: (got) =>
      got.status === 409 && got.code === 'INTELLIGENCE_METRIC_UP_TO_DATE'
        ? undefined
        : `${String(got.status)} ${String(got.code)}`,
  },
  {
    operationId: 'getAnalyticsDashboardProjection',
    permission: 'analytics.read',
    method: 'GET',
    path: (f) => `/projections/${f.projectionKey}`,
    power: false,
    check: (got) => status(got, 200),
  },
  {
    operationId: 'rebuildAnalyticsProjection',
    permission: 'analytics-projection.rebuild',
    method: 'POST',
    path: (f) => `/projections/${f.projectionKey}/rebuild`,
    body: () => ({ expected_version: 1, reason: REASON }),
    // G-INT-005-3: a rebuild deletes what the event source may no longer hold
    power: true,
    check: (got) =>
      status(got, 200) ??
      (JSON.stringify(got.data).includes('REBUILDING') ? undefined : JSON.stringify(got.data)),
  },
  {
    // FIX-INT-006: an aggregate of one exact version set, on the aggregate key
    operationId: 'getModelEvaluationAgreement',
    permission: 'analytics.read',
    method: 'GET',
    path: () =>
      `/model-evaluation-agreement?model_version_id=${VERSION_SET.model}&prompt_version_id=${VERSION_SET.prompt}&rule_version_id=${VERSION_SET.rule}`,
    power: false,
    // a set with no evaluation is a group below the minimum of 10 (OD-W9-15): the handler's
    // withheld answer proves the caller was let through
    check: (got) =>
      status(got, 200) ??
      (JSON.stringify(got.data.review_agreement) ===
      '{"status":"WITHHELD","reason":"BELOW_MINIMUM_GROUP_SIZE"}'
        ? undefined
        : JSON.stringify(got.data)),
  },
  {
    operationId: 'getModelEvaluation',
    permission: 'analytics-evaluation.read',
    method: 'GET',
    path: (f) => `/model-evaluations/${f.evaluationId}`,
    power: false,
    // no evaluation exists for the id: the handler's own 404 proves the caller was let through
    // (the read of a stored evaluation, and its audit row, is FIX-INT-002's suite)
    check: (got) =>
      got.status === 404 && got.code === 'INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND'
        ? undefined
        : `${String(got.status)} ${String(got.code)}`,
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

describe('FIX-INT-005: the Intelligence authorization matrix (8 routes x 10 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let principals: Record<Kind, Principal | undefined>;
  const executed = { allow: 0, deny: 0 };
  const METRIC = 'SAFETY_ESCALATIONS';

  const call = (
    principal: Principal | undefined,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `${BASE}${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'GET' ? {} : { key: randomUUID(), body: body ?? {} }),
    });

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 RETURNING id",
      [userId, roleKey],
    );
  }

  /** Everything an Intelligence call could write (D-4). */
  async function fingerprint(): Promise<string> {
    const tables = await a().admin.rows<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'intelligence' AND table_type = 'BASE TABLE' ORDER BY table_name",
    );
    const parts: string[] = [];
    for (const { name } of tables) {
      const [row] = await a().admin.rows<{ h: string }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM intelligence.${name} t`,
      );
      parts.push(`${name}:${row?.h ?? ''}`);
    }
    const [audit] = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'intelligence.%'",
    );
    const [outbox] = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type LIKE 'fixora.intelligence.%'",
    );
    return JSON.stringify({ parts, audit: audit?.n, outbox: outbox?.n });
  }

  /** A CURRENT projection at version 1, by SQL (the worker creates them; no route does). */
  async function seed(): Promise<Fixture> {
    const projectionKey = `P_${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
    const [row] = await a().admin.rows<{ id: string }>(
      "INSERT INTO intelligence.event_projections (projection_key, state) VALUES ($1, 'CURRENT') RETURNING id",
      [projectionKey],
    );
    return {
      metricKey: METRIC,
      projectionKey,
      projectionId: row?.id ?? '',
      evaluationId: randomUUID(),
    };
  }

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    const one = await activeUser(a());
    await assignRole(one.userId, 'platform_admin');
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
      staff: one.principal,
      staffOneFactor: sessionAs(one.principal, 'one-factor'),
      staffTooOld: sessionAs(one.principal, 'too-old'),
      staffNotRecent: sessionAs(one.principal, 'not-recent'),
    };
    a().authorizer.useReal();
    // the catalogue's one version of the fixture metric, defined once (201, or 409 when an earlier
    // suite of this database already defined it)
    const defined = await call(
      one.principal,
      'defineAnalyticsMetric',
      'POST',
      `/metrics/${METRIC}/versions`,
      {
        reason: REASON,
      },
    );
    expect([201, 409], JSON.stringify(defined.body)).toContain(defined.status);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test('D-3: the matrix covers exactly the 8 Intelligence routes, each with its permission, method and power flag', () => {
    const routes = intelligenceRoutes(stubIntelligenceRoutes());
    expect(ROWS).toHaveLength(routes.length);
    expect(routes).toHaveLength(8);
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(row, route.operationId).toBeDefined();
      const access = route.access as {
        permission: { key: string };
        recentAuthentication?: boolean;
        requiredFactors?: string;
        sessionAge?: string;
      };
      expect(access.permission.key, route.operationId).toBe(row?.permission);
      expect(route.method, route.operationId).toBe(row?.method);
      expect(route.path.startsWith(`${BASE}/`), route.operationId).toBe(true);
      expect(access.recentAuthentication === true, route.operationId).toBe(row?.power);
      expect([access.requiredFactors, access.sessionAge], route.operationId).toEqual([
        'multi',
        'staff',
      ]);
    }
    // the two commands are power actions (OD-INT-002-01, G-INT-005-3); no read is
    expect(ROWS.filter((r) => r.power).map((r) => r.operationId)).toEqual([
      'defineAnalyticsMetric',
      'rebuildAnalyticsProjection',
    ]);
    expect(ROWS.filter((r) => r.power).every((r) => r.method === 'POST')).toBe(true);
    expect(ROWS.filter((r) => r.method === 'POST').every((r) => r.power)).toBe(true);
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
        const [wanted, code] = denial(row, kind);
        const got = await call(
          principals[kind],
          row.operationId,
          row.method,
          row.path(f),
          row.body?.(f),
        );
        if (got.status !== wanted || got.code !== code) {
          mismatches.push(
            `${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(wanted)} ${code})`,
          );
        }
        if (got.status === 403) forbidden.add(answer(got));
        executed.deny += 1;
      }
      expect(await fingerprint()).toBe(before);
      // D-5: within a row every 403 is the same answer; an unknown key or id answers it too
      const unknown: Fixture = {
        metricKey: 'NOT_A_LISTED_METRIC',
        projectionKey: 'NO_SUCH_PROJECTION',
        projectionId: randomUUID(),
        evaluationId: randomUUID(),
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
      expect(await fingerprint()).toBe(before);
      for (const kind of allow) {
        const fresh = row.method === 'POST' ? await seed() : f;
        const got = await call(
          principals[kind],
          row.operationId,
          row.method,
          row.path(fresh),
          row.body?.(fresh),
        );
        const wrong = row.check(got, fresh);
        if (wrong !== undefined) mismatches.push(`ALLOW ${kind}: ${wrong}`);
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    }, 120_000);
  }

  test('the matrix ran every cell: 14 allowed and 66 refused, and the counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + allowedKinds(r).length, 0);
    expect(allowed).toBe(14);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
    expect(executed.deny).toBe(66);
  });

  test('the five reads answer no person, case, contact data or free text, and the four analytics reads write nothing', async () => {
    const f = await seed();
    // a stored value and a stored evaluation, so the answers are not empty
    await a().admin.rows(
      `INSERT INTO intelligence.metric_values
         (metric_definition_id, event_projection_id, period_start, period_end, market_id,
          numerator, computed_at)
       SELECT d.id, $2, '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', $3, 7, '2026-11-02T06:00:00Z'
         FROM intelligence.metric_definitions d WHERE d.metric_key = $1 RETURNING id`,
      [METRIC, f.projectionId, randomUUID()],
    );
    const subject = randomUUID();
    const diagnosticCase = randomUUID();
    const [evaluation] = await a().admin.rows<{ id: string }>(
      `INSERT INTO intelligence.model_evaluations
         (diagnostic_case_id, subject_user_id, consent_checked_at, prediction_outcome,
          prediction_classification, prediction_confidence, prediction_source_event_id, predicted_at,
          model_version_id, prompt_version_id, rule_version_id)
       VALUES ($1, $2, now(), 'RESULT_READY', 'WATER_HEATER', 0.8125, $3, now(), $4, $5, $6)
       RETURNING id`,
      [
        diagnosticCase,
        subject,
        randomUUID(),
        VERSION_SET.model,
        VERSION_SET.prompt,
        VERSION_SET.rule,
      ],
    );
    const stored: Fixture = { ...f, evaluationId: evaluation?.id ?? '' };
    const before = await fingerprint();
    for (const row of ROWS.filter((r) => r.method === 'GET')) {
      const got = await call(principals.staff, row.operationId, 'GET', row.path(stored));
      expect(got.status, `${row.operationId}: ${JSON.stringify(got.body)}`).toBe(200);
      const text = JSON.stringify(got.body);
      expect(text, row.operationId).not.toMatch(
        /user_id|subject|diagnostic_case|email|phone|address|free_text|notes|media/i,
      );
      expect(text.includes(subject), row.operationId).toBe(false);
      expect(text.includes(diagnosticCase), row.operationId).toBe(false);
      if (row.operationId === 'getAnalyticsMetric') {
        // the stored value is in the answer, withheld (OD-W9-15: no minimum group size is named)
        expect((got.data.values as unknown[]).length, text).toBeGreaterThan(0);
        expect(text).not.toContain('"numerator":7');
      }
      if (row.operationId === 'getModelEvaluationAgreement') {
        // the stored evaluation is counted and withheld: neither its id nor a count is in the answer
        expect(text.includes(stored.evaluationId), text).toBe(false);
        expect(text).not.toMatch(/numerator|denominator/);
      }
      if (row.operationId === 'getModelEvaluation') {
        expect(got.data.id).toBe(stored.evaluationId);
      } else {
        // an analytics read writes nothing; the evaluation read writes its one audit row
        expect(await fingerprint(), row.operationId).toBe(before);
      }
    }
  });

  test('the seeds: only platform_admin holds an analytics key, so no other seeded role is an allowed kind', async () => {
    const holders = await a().admin.rows<{ pair: string }>(
      `SELECT r.key || ' ' || p.key AS pair FROM identity.role_permissions l
         JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id
        WHERE p.key LIKE 'analytics%' ORDER BY 1`,
    );
    expect(holders.map((h) => h.pair)).toEqual([
      'platform_admin analytics-evaluation.read',
      'platform_admin analytics-metric.define',
      'platform_admin analytics-projection.rebuild',
      'platform_admin analytics.read',
    ]);
  });
});
