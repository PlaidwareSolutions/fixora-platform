import { randomUUID } from 'node:crypto';

import { createTrustRiskFacade } from '@fixora/domain-trust-risk';
import { AUTH_AUTHORIZER_UNAVAILABLE } from '@fixora/platform-auth';
import { AppError } from '@fixora/platform-errors';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallInput,
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';
import {
  PATHS,
  REASON,
  RISK_KEYS,
  TEXAS,
  adminUser,
  counts,
  fixturePolicies,
  placeHold,
  platformAuthorizer,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-005 AC-01 to AC-05 and the AC-14 replay after a refusal (decisions D5, D12; the plan's
 * section 1.2.3 matrix), route-table-driven over every Trust & Risk route through the real pipeline:
 * anonymous is 401; an authenticated caller without the permission is 403, except the decision read
 * and the hold release, which answer 404 exactly like an unknown id (D5, reading R-1); a caller
 * holding the hold-visibility permission only is 403 on the release; a `market`-only assignment and
 * a role carried only in provider claims grant nothing; `platform_admin` is allowed. No refusal
 * writes an `identity`, `risk`, audit, outbox or idempotency row. Against the test authoriser now;
 * re-run against the Customer & Identity `Authorizer` after FIX-ID-005 ("partly met until
 * FIX-ID-005").
 */

interface RouteCase {
  readonly operationId: string;
  readonly hidden: boolean;
  request(principal?: Principal): CallInput;
}

describe('FIX-RISK-005 authorization matrix (AC-01 to AC-05)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { policies, declared } = fixturePolicies(2);
  const [policy, other] = policies;
  if (policy === undefined || other === undefined) throw new Error('no fixture policy');
  let admin: Principal;
  let second: Principal;
  let outsider: Principal;
  let marketOnly: Principal;
  let claimsOnly: Principal;
  let holdReader: Principal;
  let versionId = '';
  let draftVersion = 0;
  let decisionId = '';
  let holdId = '';
  const subjectId = randomUUID();

  const ROUTES = (): RouteCase[] => [
    {
      operationId: 'listPolicies',
      hidden: false,
      request: (principal) => ({
        operationId: 'listPolicies',
        method: 'GET',
        path: '/api/v1/manage/policies',
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    {
      operationId: 'createPolicyVersion',
      hidden: false,
      request: (principal) => ({
        operationId: 'createPolicyVersion',
        method: 'POST',
        path: PATHS.create(other.name),
        body: { scope: TEXAS, values: { limit: 1 } },
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    {
      operationId: 'getPolicyVersion',
      hidden: false,
      request: (principal) => ({
        operationId: 'getPolicyVersion',
        method: 'GET',
        path: PATHS.version(versionId),
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    ...(['validate', 'approve', 'activate', 'retire'] as const).map((step): RouteCase => ({
      operationId: `${step}PolicyVersion`,
      hidden: false,
      request: (principal) => ({
        operationId: `${step}PolicyVersion`,
        method: 'POST',
        path: PATHS.transition(versionId, step),
        body:
          step === 'validate'
            ? { expected_version: draftVersion }
            : { expected_version: draftVersion, reason: REASON },
        ...(principal === undefined ? {} : { principal }),
      }),
    })),
    {
      operationId: 'getPolicyDecision',
      hidden: true,
      request: (principal) => ({
        operationId: 'getPolicyDecision',
        method: 'GET',
        path: PATHS.decision(decisionId),
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    {
      operationId: 'placeRetentionHold',
      hidden: false,
      request: (principal) => ({
        operationId: 'placeRetentionHold',
        method: 'POST',
        path: PATHS.holds,
        body: {
          subject_type: 'property',
          subject_id: randomUUID(),
          kind: 'claim',
          reason: 'Claim opened',
        },
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    {
      operationId: 'releaseRetentionHold',
      hidden: true,
      request: (principal) => ({
        operationId: 'releaseRetentionHold',
        method: 'POST',
        path: PATHS.release(holdId),
        body: { expected_version: 1, reason: 'Matter closed' },
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    {
      operationId: 'getRetentionHolds',
      hidden: false,
      request: (principal) => ({
        operationId: 'getRetentionHolds',
        method: 'GET',
        path: `${PATHS.holds}?subject_type=property&subject_id=${subjectId}`,
        ...(principal === undefined ? {} : { principal }),
      }),
    },
    {
      operationId: 'listRiskQueue',
      hidden: false,
      request: (principal) => ({
        operationId: 'listRiskQueue',
        method: 'GET',
        path: '/api/v1/manage/risk-findings',
        ...(principal === undefined ? {} : { principal }),
      }),
    },
  ];

  /** The matrix's authoriser: the two admins hold every key; one user only the hold read. */
  function matrixAuthorizer(): void {
    a().authorizer.use(
      platformAuthorizer([
        { principal: admin, keys: RISK_KEYS },
        { principal: second, keys: RISK_KEYS },
        { principal: holdReader, keys: ['retention-hold.read'] },
      ]),
    );
  }

  beforeAll(async () => {
    api = await startIdentityApi({ declared, environment: 'staging' });
    admin = (await adminUser(a())).principal;
    second = (await adminUser(a())).principal;
    outsider = (await adminUser(a())).principal;
    marketOnly = (await adminUser(a())).principal;
    holdReader = (await adminUser(a())).principal;
    // AC-05: an identity whose provider would assert platform_admin, with no grant here
    claimsOnly = (await adminUser(a())).principal;
    matrixAuthorizer();
    // an ACTIVE version, a decision over it, and a hold, made by the administrators
    await walk(a(), admin, second, policy.name);
    const draft = await walk(a(), admin, second, other.name, { until: 'DRAFT' });
    versionId = draft.policy_version_id as string;
    draftVersion = draft.version as number;
    const facade = createTrustRiskFacade({
      database: a().database,
      declared,
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      serviceVersion: 'risk005-test',
    });
    const decision = await runWithContext({ correlation_id: randomUUID() }, () =>
      facade.evaluatePolicy({
        policyName: policy.name,
        subject: { type: 'property', id: randomUUID() },
        scope: { geography: TEXAS },
        context: { jobCount: 9 },
        operationId: randomUUID(),
        actor: { type: 'user', id: randomUUID() },
      }),
    );
    decisionId = decision.decisionId;
    const placed = await placeHold(a(), admin, { type: 'property', id: subjectId });
    holdId = placed.data.hold_id as string;
  });

  afterAll(async () => {
    await api?.close();
  });

  async function refusedWithNothingWritten(
    input: CallInput,
    expected: readonly [number, string],
  ): Promise<CallResult> {
    const before = await counts(a());
    const result = await a().call(input);
    expect([result.status, result.code], input.operationId).toEqual(expected);
    expect(await counts(a()), input.operationId).toEqual(before);
    return result;
  }

  test('the route table covers every Trust & Risk operation', () => {
    expect(ROUTES().map((route) => route.operationId)).toEqual([
      'listPolicies',
      'createPolicyVersion',
      'getPolicyVersion',
      'validatePolicyVersion',
      'approvePolicyVersion',
      'activatePolicyVersion',
      'retirePolicyVersion',
      'getPolicyDecision',
      'placeRetentionHold',
      'releaseRetentionHold',
      'getRetentionHolds',
      'listRiskQueue',
    ]);
  });

  test('AC-01: anonymous is 401 on every route; nothing is written', async () => {
    for (const route of ROUTES()) {
      await refusedWithNothingWritten(route.request(), [401, 'AUTH_REQUIRED']);
    }
  });

  test('AC-01, AC-02: authenticated without the permission is 403, or 404 on the decision read and the hold release; nothing is written or audited', async () => {
    matrixAuthorizer();
    for (const route of ROUTES()) {
      await refusedWithNothingWritten(
        route.request(outsider),
        route.hidden
          ? [
              404,
              route.operationId === 'getPolicyDecision'
                ? 'POLICY_DECISION_NOT_FOUND'
                : 'RETENTION_HOLD_NOT_FOUND',
            ]
          : [403, 'AUTH_FORBIDDEN'],
      );
    }
  });

  test('AC-02: a hidden decision or hold answers exactly the body of an unknown id', async () => {
    matrixAuthorizer();
    const strip = (result: CallResult): unknown => {
      const error = result.body.error as Record<string, unknown>;
      return {
        status: result.status,
        code: error.code,
        message: error.message,
        details: error.details,
      };
    };
    const hidden = await a().call({
      operationId: 'getPolicyDecision',
      method: 'GET',
      path: PATHS.decision(decisionId),
      principal: outsider,
    });
    const unknown = await a().call({
      operationId: 'getPolicyDecision',
      method: 'GET',
      path: PATHS.decision(randomUUID()),
      principal: admin,
    });
    expect(strip(hidden)).toEqual(strip(unknown));
    const hiddenHold = await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(holdId),
      principal: outsider,
      body: { expected_version: 1, reason: 'x' },
    });
    const unknownHold = await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(randomUUID()),
      principal: admin,
      body: { expected_version: 1, reason: 'x' },
    });
    expect(strip(hiddenHold)).toEqual(strip(unknownHold));
    // the hold list names no hold: a non-holder is 403 whatever the subject, a holder sees held:false
    for (const subject of [subjectId, randomUUID()]) {
      const refused = await a().call({
        operationId: 'getRetentionHolds',
        method: 'GET',
        path: `${PATHS.holds}?subject_type=property&subject_id=${subject}`,
        principal: outsider,
      });
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    const none = await a().call({
      operationId: 'getRetentionHolds',
      method: 'GET',
      path: `${PATHS.holds}?subject_type=property&subject_id=${randomUUID()}`,
      principal: holdReader,
    });
    expect(none.data).toEqual({ held: false, holds: [] });
  });

  test('a caller holding the hold-visibility permission only is 403 on the release, never 404', async () => {
    matrixAuthorizer();
    await refusedWithNothingWritten(
      {
        operationId: 'releaseRetentionHold',
        method: 'POST',
        path: PATHS.release(holdId),
        principal: holdReader,
        body: { expected_version: 1, reason: 'Matter closed' },
      },
      [403, 'AUTH_FORBIDDEN'],
    );
  });

  test('AC-03: a market-only assignment grants nothing (R9); platform_admin holds every route', async () => {
    // now: a user holding no platform grant stands for a market-scoped assignment (R9)
    matrixAuthorizer();
    for (const route of ROUTES()) {
      const result = await a().call(route.request(marketOnly));
      expect([403, 404], route.operationId).toContain(result.status);
    }
    // platform_admin: every route answers something other than an authorisation refusal
    for (const route of ROUTES()) {
      const result = await a().call(route.request(admin));
      expect(['AUTH_FORBIDDEN', 'AUTH_REQUIRED'], route.operationId).not.toContain(result.code);
      expect([401, 403], route.operationId).not.toContain(result.status);
      expect(result.code ?? '', route.operationId).not.toMatch(/_NOT_FOUND$/);
      if (
        route.operationId === 'getPolicyDecision' ||
        route.operationId === 'releaseRetentionHold'
      ) {
        expect(result.status, route.operationId).toBe(200);
      }
    }
  });

  test('AC-05: a role carried only in provider claims grants nothing', async () => {
    // R1: a verified principal carries no claims at all (platform/auth principal.ts), so a role the
    // identity provider asserts can never reach the authoriser; the user holds no grant and is refused
    matrixAuthorizer();
    for (const route of ROUTES()) {
      const result = await a().call(route.request(claimsOnly));
      expect([403, 404], route.operationId).toContain(result.status);
    }
  });

  test('AC-14: a retried mutation with the same key after a 403 is still refused; nothing is written', async () => {
    matrixAuthorizer();
    const key = `key-${randomUUID()}`;
    const input: CallInput = {
      operationId: 'placeRetentionHold',
      method: 'POST',
      path: PATHS.holds,
      principal: outsider,
      key,
      body: { subject_type: 'property', subject_id: randomUUID(), kind: 'legal', reason: 'x y' },
    };
    await refusedWithNothingWritten(input, [403, 'AUTH_FORBIDDEN']);
    await refusedWithNothingWritten(input, [403, 'AUTH_FORBIDDEN']);
  });

  test('an unavailable authoriser is 503 on the route check and on the visibility check; nothing is written', async () => {
    try {
      a().authorizer.fail(new AppError(AUTH_AUTHORIZER_UNAVAILABLE));
      for (const route of ROUTES()) {
        await refusedWithNothingWritten(route.request(admin), [503, 'AUTH_AUTHORIZER_UNAVAILABLE']);
      }
    } finally {
      matrixAuthorizer();
    }
  });

  test('refusals of a handler or resource function are counted by route and code (D9)', async () => {
    matrixAuthorizer();
    const decisionRoute = ROUTES().find((route) => route.operationId === 'getPolicyDecision');
    if (decisionRoute === undefined) throw new Error('no decision route');
    await a().call(decisionRoute.request(outsider));
    const counted = a().metrics.filter(
      (record) =>
        record.kind === 'metric' &&
        record.name === 'trust_risk.route.refused' &&
        record.labels.operation === 'getPolicyDecision' &&
        record.labels.error_code === 'POLICY_DECISION_NOT_FOUND',
    );
    expect(counted.length).toBeGreaterThan(0);
  });
});
