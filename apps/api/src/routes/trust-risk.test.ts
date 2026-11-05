import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PERMISSION_TABLE,
  TRUST_RISK_REQUESTS,
  type TrustRiskApplication,
} from '@fixora/domain-trust-risk/application';
import { definePermission } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type TelemetryRecord, createTelemetry } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { REFUSING_SOLE_HOLDER_QUERY } from '../composition/trust-risk.js';
import { type ApiRequest, type RouteDefinition, defineRoute } from '../http/router.js';
import { TRUST_RISK_ROUTE_REFUSED, policyScopeFor, trustRiskRoutes } from './trust-risk.js';

/**
 * Unit tests of the Trust & Risk route module (FIX-RISK-005 decisions D2 to D5, D9, D15): every
 * route's declaration (AC-07), the geography scope builder (D3), the approve route's sole-holder
 * read before its command and its fail-closed mapping (D4), the retire route's after-commit count
 * (D9), the refusal counter, and the lexical ADR-0012 rule over the Trust & Risk sources (AC-12,
 * until FIX-ID-005's architecture rule covers the same files).
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const VERSION_ID = '0b9c6a4e-3f1d-4c2b-8a7e-5d6f4e3c2b1a';
const USER_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const TX = Object.freeze({ query: () => Promise.reject(new Error('no query')) }) as Transaction;

interface Calls {
  readonly log: string[];
  readonly inputs: unknown[];
}

function fakeApplication(
  calls: Calls,
  retired: 'retire' | 'abandon' = 'retire',
): TrustRiskApplication {
  const command =
    (name: string, result: Record<string, unknown> = {}) =>
    (_tx: Transaction, input: unknown) => {
      calls.log.push(name);
      calls.inputs.push(input);
      return Promise.resolve(result);
    };
  return {
    commands: {
      createPolicyVersion: command('create'),
      validatePolicyVersion: command('validate'),
      approvePolicyVersion: command('approve'),
      activatePolicyVersion: command('activate'),
      retirePolicyVersion: command('retire', { operation: retired }),
      placeRetentionHold: command('place'),
      releaseRetentionHold: command('release'),
      recordRiskFinding: command('record'),
    },
    queries: {
      listPolicies: () => Promise.resolve({ policies: [] }),
      getPolicyVersion: () => Promise.reject(new Error('unused')),
      getPolicyDecision: () => Promise.reject(new Error('unused')),
      getRetentionHolds: () => Promise.reject(new Error('unused')),
      listRiskQueue: () => Promise.resolve({ findings: [], truncated: false }),
    },
    requests: TRUST_RISK_REQUESTS,
    observations: {
      retiredByCommand: () => {
        calls.log.push('counted');
      },
    },
    permissions: [],
  } as unknown as TrustRiskApplication;
}

function request(overrides: Partial<ApiRequest>): ApiRequest & { hooks: (() => unknown)[] } {
  const hooks: (() => unknown)[] = [];
  return {
    method: 'POST',
    path: '/',
    params: { versionId: VERSION_ID },
    query: new URLSearchParams(),
    header: () => undefined,
    context: { correlation_id: 'c' },
    principal: { kind: 'authenticated', identity: { provider: 'fake', subject: 'subject-1' } },
    actor: { kind: 'user', id: USER_ID, status: 'ACTIVE' },
    authorizer: { name: 'none', decide: () => Promise.resolve({ kind: 'deny' }) },
    body: {},
    signal: new AbortController().signal,
    transaction: TX,
    expectedVersion: 3,
    afterCommit: (hook: () => unknown) => {
      hooks.push(hook);
    },
    hooks,
    ...overrides,
  } as unknown as ApiRequest & { hooks: (() => unknown)[] };
}

function routes(
  calls: Calls,
  options: Partial<Parameters<typeof trustRiskRoutes>[0]> = {},
): RouteDefinition[] {
  return trustRiskRoutes({
    application: fakeApplication(calls),
    geography: () => Promise.resolve({ found: false }),
    isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
    environment: 'development',
    ...options,
  });
}

function byId(list: readonly RouteDefinition[], operationId: string): RouteDefinition {
  const found = list.find((route) => route.operationId === operationId);
  if (found === undefined) throw new Error(`no route ${operationId}`);
  return found;
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('Trust & Risk route declarations (AC-07, D2, D5, D14)', () => {
  const RESOURCE_TYPE = new Map(PERMISSION_TABLE.map((row) => [row.key, row.resourceType]));
  const EXPECTED = [
    ['GET', '/api/v1/manage/policies', 'listPolicies', 'policy-version.read'],
    [
      'POST',
      '/api/v1/manage/policies/:policyName/versions',
      'createPolicyVersion',
      'policy-version.create',
    ],
    ['GET', '/api/v1/manage/policy-versions/:versionId', 'getPolicyVersion', 'policy-version.read'],
    [
      'POST',
      '/api/v1/manage/policy-versions/:versionId/validate',
      'validatePolicyVersion',
      'policy-version.validate',
    ],
    [
      'POST',
      '/api/v1/manage/policy-versions/:versionId/approve',
      'approvePolicyVersion',
      'policy-version.approve',
    ],
    [
      'POST',
      '/api/v1/manage/policy-versions/:versionId/activate',
      'activatePolicyVersion',
      'policy-version.activate',
    ],
    [
      'POST',
      '/api/v1/manage/policy-versions/:versionId/retire',
      'retirePolicyVersion',
      'policy-version.retire',
    ],
    [
      'GET',
      '/api/v1/manage/policy-decisions/:decisionId',
      'getPolicyDecision',
      'policy-decision.read',
    ],
    ['POST', '/api/v1/manage/retention-holds', 'placeRetentionHold', 'retention-hold.place'],
    [
      'POST',
      '/api/v1/manage/retention-holds/:holdId/release',
      'releaseRetentionHold',
      'retention-hold.release',
    ],
    ['GET', '/api/v1/manage/retention-holds', 'getRetentionHolds', 'retention-hold.read'],
    ['GET', '/api/v1/manage/risk-findings', 'listRiskQueue', 'risk.finding.read'],
  ];

  test('the twelve routes, each authenticated with access declaring its Trust & Risk permission', () => {
    const list = routes({ log: [], inputs: [] });
    expect(
      list.map((route) => [
        route.method,
        route.path,
        route.operationId,
        route.access?.permission.key,
      ]),
    ).toEqual(EXPECTED);
    for (const route of list) {
      expect(route.auth, route.operationId).toBe('authenticated');
      expect(route.access?.permission.owner, route.operationId).toBe('trust-risk');
      expect(route.access?.allowUnregistered, route.operationId).toBe(false);
    }
  });

  test('a resource-bound permission is checked on a resource; a permission without a resource type on none (R17)', () => {
    for (const route of routes({ log: [], inputs: [] })) {
      const key = route.access?.permission.key ?? '';
      const bound = RESOURCE_TYPE.get(key) !== null;
      expect(route.access?.resource !== undefined, route.operationId).toBe(bound);
    }
  });

  test('every mutation is idempotent; every transition and the release is version-checked', () => {
    for (const route of routes({ log: [], inputs: [] })) {
      expect(route.idempotency, route.operationId).toBe(
        route.method === 'POST' ? 'required' : 'none',
      );
      const versioned =
        route.path.includes('/policy-versions/:versionId/') || route.path.endsWith('/release');
      expect(route.concurrency, route.operationId).toBe(versioned ? 'expected-version' : 'none');
    }
  });

  test('a fixture authenticated route without access throws at defineRoute (ADR-0011 S5)', () => {
    expect(() =>
      defineRoute({
        method: 'GET',
        path: '/api/v1/manage/fixture-unguarded',
        operationId: 'fixtureUnguarded',
        auth: 'authenticated',
        handle: () => Promise.resolve({ data: null }),
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineRoute({
        method: 'GET',
        path: '/api/v1/manage/fixture-guarded',
        operationId: 'fixtureGuarded',
        auth: 'authenticated',
        access: {
          permission: definePermission({
            key: 'fixture.read',
            owner: 'trust-risk',
            description: 'x',
          }),
        },
        handle: () => Promise.resolve({ data: null }),
      }),
    ).not.toThrow();
  });

  test('the resource functions refuse a malformed path id before any authorisation', async () => {
    const list = routes({ log: [], inputs: [] });
    const validate = byId(list, 'validatePolicyVersion');
    expect(
      await codeOf(
        Promise.resolve().then(() =>
          validate.access?.resource?.(request({ params: { versionId: 'x' } })),
        ),
      ),
    ).toBe('RISK_REQUEST_INVALID');
    const decision = byId(list, 'getPolicyDecision');
    // a deny of the visibility check answers the decision's not-found code (D5)
    expect(
      await codeOf(
        Promise.resolve(
          decision.access?.resource?.(request({ params: { decisionId: VERSION_ID } })),
        ),
      ),
    ).toBe('POLICY_DECISION_NOT_FOUND');
    const release = byId(list, 'releaseRetentionHold');
    expect(
      await codeOf(
        Promise.resolve(release.access?.resource?.(request({ params: { holdId: VERSION_ID } }))),
      ),
    ).toBe('RETENTION_HOLD_NOT_FOUND');
  });
});

describe('the geography scope builder (D3)', () => {
  const path = { country: 'US', state: 'US-TX', market: MARKET };

  test('global, country and state pass as given, with no read', async () => {
    let reads = 0;
    const lookup = () => {
      reads += 1;
      return Promise.resolve({ found: false });
    };
    expect(await policyScopeFor({ kind: 'global' }, lookup)).toEqual({ geography: {} });
    expect(await policyScopeFor({ kind: 'country', country: 'US' }, lookup)).toEqual({
      geography: { country: 'US' },
    });
    expect(await policyScopeFor({ kind: 'state', country: 'US', state: 'US-TX' }, lookup)).toEqual({
      geography: { country: 'US', state: 'US-TX' },
    });
    expect(reads).toBe(0);
  });

  test('a market or service region becomes its full path', async () => {
    expect(
      await policyScopeFor({ kind: 'market', id: MARKET }, () =>
        Promise.resolve({ found: true, level: 'market', path }),
      ),
    ).toEqual({ geography: path });
    expect(
      await policyScopeFor({ kind: 'service_region', id: REGION }, () =>
        Promise.resolve({
          found: true,
          level: 'service_region',
          path: { ...path, serviceRegion: REGION },
        }),
      ),
    ).toEqual({ geography: { ...path, serviceRegion: REGION } });
  });

  test('not found or another level is POLICY_SCOPE_INVALID unknown-node', async () => {
    for (const answer of [
      { found: false },
      { found: true, level: 'service_region', path: { ...path, serviceRegion: MARKET } },
    ]) {
      const error = await policyScopeFor({ kind: 'market', id: MARKET }, () =>
        Promise.resolve(answer),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('POLICY_SCOPE_INVALID');
      expect((error as AppError).details).toEqual({ reason: 'unknown-node' });
    }
  });

  test('a rejection or a malformed answer is RISK_INPUT_SOURCE_UNAVAILABLE, the cause kept off the details', async () => {
    for (const lookup of [
      () => Promise.reject(new Error('pool exhausted')),
      () => Promise.resolve(undefined),
      () => Promise.resolve({ found: true, level: 'market', path: { country: 'US' } }),
      () => Promise.resolve({ found: true, level: 'market', path: { ...path, market: REGION } }),
      () =>
        Promise.resolve({ found: true, level: 'market', path: { ...path, serviceRegion: REGION } }),
    ]) {
      const error = await policyScopeFor({ kind: 'market', id: MARKET }, lookup).catch(
        (caught: unknown) => caught,
      );
      expect((error as AppError).code).toBe('RISK_INPUT_SOURCE_UNAVAILABLE');
      expect((error as AppError).details).toEqual({ source: 'geography' });
      expect((error as AppError).retryable).toBe(true);
    }
  });
});

describe('the approve and retire handlers (D4, D9)', () => {
  test('approve reads the sole-holder fact for the actor and the approve key before its command, and passes it with the environment', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const approve = byId(
      routes(calls, {
        environment: 'staging',
        isSoleActivePlatformHolder: (userId, key) => {
          calls.log.push(`sole:${userId}:${key}`);
          return Promise.resolve(true);
        },
      }),
      'approvePolicyVersion',
    );
    await approve.handle(request({ body: { expected_version: 3, reason: 'ok' } }));
    expect(calls.log).toEqual([`sole:${USER_ID}:policy-version.approve`, 'approve']);
    expect(calls.inputs[0]).toMatchObject({
      versionId: VERSION_ID,
      expectedVersion: 3,
      environment: 'staging',
      approverIsSoleHolder: true,
      actor: { type: 'user', id: USER_ID },
    });
  });

  test('a rejecting or non-boolean sole-holder read fails closed before the command', async () => {
    for (const query of [
      () => Promise.reject(new Error('identity down')),
      () => Promise.resolve('true' as unknown as boolean),
    ]) {
      const calls: Calls = { log: [], inputs: [] };
      const approve = byId(
        routes(calls, { isSoleActivePlatformHolder: query }),
        'approvePolicyVersion',
      );
      expect(
        await codeOf(approve.handle(request({ body: { expected_version: 3, reason: 'ok' } }))),
      ).toBe('RISK_INPUT_SOURCE_UNAVAILABLE');
      expect(calls.log).toEqual([]);
    }
  });

  test('the refusing stub answers false for every input and never true', async () => {
    for (const [user, key] of [
      [USER_ID, 'policy-version.approve'],
      ['', ''],
      ['x', 'y'],
    ] as const) {
      expect(await REFUSING_SOLE_HOLDER_QUERY(user, key)).toBe(false);
    }
  });

  test('retire registers the path=command count after commit for a retirement only', async () => {
    for (const operation of ['retire', 'abandon'] as const) {
      const calls: Calls = { log: [], inputs: [] };
      const retire = byId(
        trustRiskRoutes({
          application: fakeApplication(calls, operation),
          geography: () => Promise.resolve({ found: false }),
          isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
          environment: 'development',
        }),
        'retirePolicyVersion',
      );
      const req = request({ body: { expected_version: 3, reason: 'ok' } });
      await retire.handle(req);
      expect(calls.log, operation).toEqual(['retire']);
      expect(req.hooks.length, operation).toBe(operation === 'retire' ? 1 : 0);
      for (const hook of req.hooks) await hook();
      expect(calls.log, operation).toEqual(
        operation === 'retire' ? ['retire', 'counted'] : ['retire'],
      );
    }
  });
});

describe('the refusal counter (D9)', () => {
  test('a handler refusal is counted by operation and code; a failing telemetry never changes the outcome', async () => {
    const records: TelemetryRecord[] = [];
    const telemetry = createTelemetry({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      exporter: { export: (record) => void records.push(record) },
    });
    const create = byId(routes({ log: [], inputs: [] }, { telemetry }), 'createPolicyVersion');
    expect(
      await codeOf(create.handle(request({ params: { policyName: 'x' }, body: { values: {} } }))),
    ).toBe('RISK_REQUEST_INVALID');
    expect(
      records
        .filter(
          (record) => record.kind === 'metric' && record.name === TRUST_RISK_ROUTE_REFUSED.name,
        )
        .map((record) => (record.kind === 'metric' ? record.labels : {})),
    ).toEqual([{ operation: 'createPolicyVersion', error_code: 'RISK_REQUEST_INVALID' }]);
    const broken = byId(
      routes(
        { log: [], inputs: [] },
        {
          telemetry: {
            counter: () => ({
              add: () => {
                throw new Error('exporter down');
              },
            }),
          } as never,
        },
      ),
      'createPolicyVersion',
    );
    expect(
      await codeOf(broken.handle(request({ params: { policyName: 'x' }, body: { values: {} } }))),
    ).toBe('RISK_REQUEST_INVALID');
  });
});

describe('AC-12: no Trust & Risk source compares a role member with a string literal (ADR-0012)', () => {
  const ROLE_LITERAL =
    /\b(?:role|roles|householdRole|household_role)\b\s*(?:===|!==|==|!=)\s*['"`]|['"`][^'"`]*['"`]\s*(?:===|!==|==|!=)\s*[\w.]*\b(?:role|roles|householdRole|household_role)\b|\.(?:role|roles|householdRole|household_role)\s*\.\s*includes\(\s*['"`]/;
  const here = dirname(fileURLToPath(import.meta.url));
  const repositoryRoot = resolve(here, '..', '..', '..', '..');

  function sources(directory: string): string[] {
    return readdirSync(directory).flatMap((entry) => {
      const full = join(directory, entry);
      if (statSync(full).isDirectory()) return sources(full);
      return full.endsWith('.ts') && !full.includes('.test') ? [full] : [];
    });
  }

  test('the rule catches a violating fixture', () => {
    expect(ROLE_LITERAL.test("if (actor.role === 'platform_admin') allow();")).toBe(true);
    expect(ROLE_LITERAL.test("if ('owner' === member.householdRole) allow();")).toBe(true);
    expect(ROLE_LITERAL.test("principal.roles.includes('platform_admin')")).toBe(true);
    expect(ROLE_LITERAL.test("const key = permission.key === 'policy-version.approve';")).toBe(
      false,
    );
  });

  test('the Trust & Risk sources and route module hold no such comparison', () => {
    const files = [
      ...sources(join(repositoryRoot, 'domains', 'trust-risk', 'src')),
      join(here, 'trust-risk.ts'),
      join(here, '..', 'composition', 'trust-risk.ts'),
    ];
    expect(files.length).toBeGreaterThan(20);
    const offending = files.filter((file) => ROLE_LITERAL.test(readFileSync(file, 'utf8')));
    expect(offending).toEqual([]);
  });
});
