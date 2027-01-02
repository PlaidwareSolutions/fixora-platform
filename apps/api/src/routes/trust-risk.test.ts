import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OVERRIDE_CONTRACTOR_PERSON_REFUSED,
  PERMISSION_TABLE,
  TRUST_RISK_REQUESTS,
  type TrustRiskApplication,
} from '@fixora/domain-trust-risk/application';
import { definePermission } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type TelemetryRecord, createTelemetry } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { REFUSING_OVERRIDE_SCOPE } from '../composition/override-scope.js';
import { REFUSING_SOLE_HOLDER_QUERY } from '../composition/trust-risk.js';
import { type ApiRequest, type RouteDefinition, defineRoute } from '../http/router.js';
import {
  TRUST_RISK_ROUTE_REFUSED,
  policyScopeFor,
  tradeScopeFor,
  trustRiskRoutes,
} from './trust-risk.js';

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

const OVERRIDE_RESULT = Object.freeze({
  override: Object.freeze({
    id: '2f2f2f2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    kind: 'ELIGIBILITY_BLOCK_CLEAR',
    subject: Object.freeze({ type: 'technician', id: '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f' }),
    blockId: '4b4b4b4b-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    clearReasonCode: 'MANUAL_STAFF_CLEAR',
    policyName: 'trust-risk.technician-compliance',
    policyVersionLabel: null,
    createdAt: '2026-11-09T10:00:00.000Z',
  }),
  block: Object.freeze({
    id: '4b4b4b4b-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    subject: Object.freeze({ type: 'technician', id: '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f' }),
    reasonCode: 'MANUAL_STAFF_BLOCK',
    status: 'CLEARED',
    clearReasonCode: 'MANUAL_STAFF_CLEAR',
    clearedAt: '2026-11-09T10:00:00.000Z',
    version: 2,
    createdAt: '2026-11-09T09:00:00.000Z',
  }),
  replayed: false,
});

const BLOCK = Object.freeze({
  id: '4b4b4b4b-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
  subject: Object.freeze({ type: 'technician', id: '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f' }),
  reasonCode: 'MANUAL_STAFF_BLOCK',
  status: 'ACTIVE',
  clearReasonCode: null,
  clearedAt: null,
  version: 1,
  createdAt: '2026-11-28T09:00:00.000Z',
});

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
      createManualOverride: command('override', OVERRIDE_RESULT),
      openIncident: command('openIncident', { incident_id: 'i' }),
      openComplaint: command('openComplaint', { complaint_id: 'c' }),
      triageComplaint: command('triageComplaint', { complaint_id: 'c' }),
      startComplaintInvestigation: command('startComplaintInvestigation', { complaint_id: 'c' }),
      proposeComplaintResolution: command('proposeComplaintResolution', { complaint_id: 'c' }),
      resolveComplaint: command('resolveComplaint', { complaint_id: 'c' }),
      closeComplaint: command('closeComplaint', { complaint_id: 'c' }),
      openClaim: command('openClaim', { claim_id: 'c' }),
      recordClaimEvidence: command('recordClaimEvidence', { claim_id: 'c' }),
      submitClaimForReview: command('submitClaimForReview', { claim_id: 'c' }),
      decideClaim: command('decideClaim', { claim_id: 'c' }),
      startClaimRemediation: command('startClaimRemediation', { claim_id: 'c' }),
      closeClaim: command('closeClaim', { claim_id: 'c' }),
      withdrawClaim: command('withdrawClaim', { claim_id: 'c' }),
      // FIX-RISK-014
      createEligibilityBlock: command('createEligibilityBlock', { block: BLOCK, replayed: false }),
    },
    queries: {
      listPolicies: () => Promise.resolve({ policies: [] }),
      getPolicyVersion: () => Promise.reject(new Error('unused')),
      getPolicyDecision: () => Promise.reject(new Error('unused')),
      getRetentionHolds: () => Promise.reject(new Error('unused')),
      listRiskQueue: () => Promise.resolve({ findings: [], truncated: false }),
      // FIX-RISK-014
      getEligibilityBlocks: (query: unknown) => {
        calls.log.push('getEligibilityBlocks');
        calls.inputs.push(query);
        return Promise.resolve({ blocks: [] });
      },
      getOverrideHistory: (query: unknown) => {
        calls.log.push('getOverrideHistory');
        calls.inputs.push(query);
        return Promise.resolve({ overrides: [] });
      },
      listPolicyVersions: (policyName: unknown) => {
        calls.log.push('listPolicyVersions');
        calls.inputs.push(policyName);
        return Promise.resolve({ policy_name: policyName, versions: [] });
      },
      previewPolicy: (input: unknown) => {
        calls.log.push('previewPolicy');
        calls.inputs.push(input);
        return Promise.resolve({
          policy_name: 'fixture.policy',
          policy_version: 'v1',
          outcome: 'allow',
          reason_codes: [],
        });
      },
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
    activeTrade: () => Promise.resolve(false),
    isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
    overrideScope: REFUSING_OVERRIDE_SCOPE,
    incidentWorkOrder: () => Promise.resolve(undefined),
    blockSubject: () => Promise.resolve(true),
    holdSubject: () => Promise.resolve(true),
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
    [
      'POST',
      '/api/v1/manage/eligibility-blocks/:blockId/override',
      'overrideEligibilityBlock',
      'risk.manual-override.create',
    ],
    ['GET', '/api/v1/manage/risk-findings', 'listRiskQueue', 'risk.finding.read'],
    // FIX-RISK-007 D-8
    ['POST', '/api/v1/manage/incidents', 'openIncident', 'risk.incident.open'],
    ['GET', '/api/v1/manage/incidents/:incidentId', 'getIncident', 'risk.incident.read'],
    ['GET', '/api/v1/manage/incidents', 'listIncidents', 'risk.incident.read'],
    // FIX-RISK-008 D-11
    ['POST', '/api/v1/manage/complaints', 'openComplaint', 'risk.complaint.open'],
    [
      'POST',
      '/api/v1/manage/complaints/:complaintId/triage',
      'triageComplaint',
      'risk.complaint.advance',
    ],
    [
      'POST',
      '/api/v1/manage/complaints/:complaintId/investigate',
      'startComplaintInvestigation',
      'risk.complaint.advance',
    ],
    [
      'POST',
      '/api/v1/manage/complaints/:complaintId/propose-resolution',
      'proposeComplaintResolution',
      'risk.complaint.advance',
    ],
    [
      'POST',
      '/api/v1/manage/complaints/:complaintId/resolve',
      'resolveComplaint',
      'risk.complaint.advance',
    ],
    [
      'POST',
      '/api/v1/manage/complaints/:complaintId/close',
      'closeComplaint',
      'risk.complaint.advance',
    ],
    ['GET', '/api/v1/manage/complaints/:complaintId', 'getComplaint', 'risk.complaint.read'],
    ['GET', '/api/v1/manage/complaints', 'listComplaints', 'risk.complaint.read'],
    // FIX-RISK-011 D-9
    ['GET', '/api/v1/manage/fraud-signals', 'getFraudSignals', 'risk.fraud-signal.read'],
    // FIX-RISK-009 D-15
    ['POST', '/api/v1/manage/claims', 'openClaim', 'risk.claim.open'],
    [
      'POST',
      '/api/v1/manage/claims/:claimId/evidence',
      'recordClaimEvidence',
      'risk.claim.progress',
    ],
    [
      'POST',
      '/api/v1/manage/claims/:claimId/review',
      'submitClaimForReview',
      'risk.claim.progress',
    ],
    ['POST', '/api/v1/manage/claims/:claimId/decision', 'decideClaim', 'risk.claim.decide'],
    [
      'POST',
      '/api/v1/manage/claims/:claimId/remediation',
      'startClaimRemediation',
      'risk.claim.progress',
    ],
    ['POST', '/api/v1/manage/claims/:claimId/close', 'closeClaim', 'risk.claim.progress'],
    // FIX-RISK-009 withdrawal Part B (founder round 25, OD-RISK-009-04; lead ruling OQ-WD-1)
    ['POST', '/api/v1/manage/claims/:claimId/withdrawal', 'withdrawClaim', 'risk.claim.progress'],
    ['GET', '/api/v1/manage/claims/:claimId', 'getClaim', 'risk.claim.read'],
    ['GET', '/api/v1/manage/claims', 'listClaims', 'risk.claim.read'],
    // FIX-RISK-014 D-1
    [
      'POST',
      '/api/v1/manage/eligibility-blocks',
      'createEligibilityBlock',
      'risk.eligibility-block.create',
    ],
    [
      'GET',
      '/api/v1/manage/eligibility-blocks',
      'getEligibilityBlocks',
      'risk.eligibility-block.read',
    ],
    ['GET', '/api/v1/manage/manual-overrides', 'getOverrideHistory', 'risk.manual-override.read'],
    [
      'GET',
      '/api/v1/manage/policies/:policyName/versions',
      'listPolicyVersions',
      'policy-version.read',
    ],
    ['POST', '/api/v1/manage/policies/:policyName/preview', 'previewPolicy', 'policy.preview'],
  ];

  test('the thirty-nine routes, each authenticated with access declaring its Trust & Risk permission', () => {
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
      // FIX-RISK-014 D-8: the preview is a POST that changes nothing, so it takes no key
      const mutation = route.method === 'POST' && route.operationId !== 'previewPolicy';
      expect(route.idempotency, route.operationId).toBe(mutation ? 'required' : 'none');
      // FIX-RISK-008 D-11: and every complaint step; FIX-RISK-009 D-7: the four claim steps (the open
      // and the evidence are not)
      const versioned =
        route.path.includes('/policy-versions/:versionId/') ||
        route.path.endsWith('/release') ||
        route.path.includes('/complaints/:complaintId/') ||
        /\/claims\/:claimId\/(review|decision|remediation|close|withdrawal)$/.test(route.path);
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

  test('C-10: a trade is one Supply holds and has not retired; anything else fails closed', async () => {
    expect(await tradeScopeFor(undefined, () => Promise.reject(new Error('not read')))).toEqual({});
    expect(await tradeScopeFor(MARKET, () => Promise.resolve(true))).toEqual({ trade: MARKET });
    expect(await codeOf(tradeScopeFor(MARKET, () => Promise.resolve(false)))).toBe(
      'POLICY_SCOPE_INVALID',
    );
    for (const read of [
      () => Promise.reject(new Error('down')),
      () => Promise.resolve('yes' as unknown as boolean),
    ]) {
      expect(await codeOf(tradeScopeFor(MARKET, read))).toBe('RISK_INPUT_SOURCE_UNAVAILABLE');
    }
  });

  test('C-10: the create route hands the trade, checked with Supply, to the command beside the area', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const asked: string[] = [];
    const list = routes(calls, {
      geography: () => Promise.resolve({ found: true, level: 'market', path }),
      activeTrade: (id) => {
        asked.push(id);
        return Promise.resolve(id === REGION);
      },
    });
    const create = (scope: Record<string, unknown>) =>
      byId(list, 'createPolicyVersion').handle(
        request({
          params: { policyName: 'service.minimum-job-price' },
          body: { scope, values: { limit: 1 } },
        }),
      );
    const market = { market: MARKET };
    await create({ ...market, trade: REGION });
    await create(market);
    expect(calls.inputs.map((input) => (input as { scope: unknown }).scope)).toEqual([
      { geography: path, trade: REGION },
      { geography: path },
    ]);
    // a trade Supply does not hold reaches no command
    expect(await codeOf(Promise.resolve(create({ ...market, trade: VERSION_ID })))).toBe(
      'POLICY_SCOPE_INVALID',
    );
    expect(calls.log).toEqual(['create', 'create']);
    expect(asked).toEqual([REGION, VERSION_ID]);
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

  test.each(['development', 'staging', 'production'] as const)(
    'founder round 25 (review of #494): activate passes the configured environment (%s), never a client one',
    async (environment) => {
      const calls: Calls = { log: [], inputs: [] };
      const activate = byId(routes(calls, { environment }), 'activatePolicyVersion');
      await activate.handle(
        request({ body: { expected_version: 3, reason: 'ok' }, header: () => 'development' }),
      );
      expect(calls.inputs[0]).toMatchObject({ versionId: VERSION_ID, environment });
      const refused: Calls = { log: [], inputs: [] };
      expect(
        await codeOf(
          byId(routes(refused, { environment }), 'activatePolicyVersion').handle(
            request({ body: { expected_version: 3, reason: 'ok', environment: 'development' } }),
          ),
        ),
      ).toBe('RISK_REQUEST_INVALID');
      expect(refused.log).toEqual([]);
    },
  );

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
          activeTrade: () => Promise.resolve(false),
          isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
          overrideScope: REFUSING_OVERRIDE_SCOPE,
          incidentWorkOrder: () => Promise.resolve(undefined),
          blockSubject: () => Promise.resolve(true),
          holdSubject: () => Promise.resolve(true),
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

describe('the override route (FIX-RISK-012 D-6, D-7, D-10)', () => {
  const BLOCK_ID = '4b4b4b4b-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
  const SCOPE = Object.freeze({
    subject: { type: 'technician', id: '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f' },
    contractorId: 'c1c1c1c1-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    actorContractorIds: [],
    subjectUserId: null,
  });
  const authenticated = (authenticatedAt: string | undefined) => ({
    kind: 'authenticated' as const,
    identity: { provider: 'fake', subject: 'subject-1' },
    ...(authenticatedAt === undefined ? {} : { authentication: { authenticatedAt } }),
  });
  const run = (calls: Calls, overrides: Partial<ApiRequest>, scope: unknown = SCOPE) =>
    byId(
      routes(calls, { overrideScope: () => Promise.resolve(scope as never) }),
      'overrideEligibilityBlock',
    ).handle(
      request({
        params: { blockId: BLOCK_ID },
        body: { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: 'Checked with the carrier' },
        ...overrides,
      }),
    );

  test('it is a staff power action: two factors, the staff session age and a recent sign-in', () => {
    const route = byId(routes({ log: [], inputs: [] }), 'overrideEligibilityBlock');
    expect(route.access).toMatchObject({
      requiredFactors: 'multi',
      sessionAge: 'staff',
      recentAuthentication: true,
    });
    expect(route.access?.resource).toBeUndefined();
    expect(route.idempotency).toBe('required');
    expect(route.concurrency).toBe('none');
  });

  test('it runs the one command with the scope, the sign-in time and the user, never the body actor', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const response = await run(calls, {
      principal: authenticated('2026-11-09T09:58:00.000Z') as never,
      body: {
        clear_reason_code: 'MANUAL_STAFF_CLEAR',
        reason: 'Checked with the carrier',
      },
    });
    expect(calls.log).toEqual(['override']);
    expect(calls.inputs[0]).toMatchObject({
      kind: 'ELIGIBILITY_BLOCK_CLEAR',
      blockId: BLOCK_ID,
      clearReasonCode: 'MANUAL_STAFF_CLEAR',
      reason: 'Checked with the carrier',
      scope: SCOPE,
      signedInAt: '2026-11-09T09:58:00.000Z',
      actor: { type: 'user', id: USER_ID },
    });
    expect((calls.inputs[0] as { operationId: string }).operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response).toMatchObject({
      data: {
        override: {
          manual_override_id: '2f2f2f2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
          eligibility_block_id: BLOCK_ID,
        },
        block: { status: 'CLEARED' },
      },
    });
    expect(JSON.stringify(response)).not.toContain('Checked with the carrier');
    expect(JSON.stringify(response)).not.toContain(USER_ID);
  });

  test('an unprovable scope reaches the command as null for it to refuse; no sign-in time is undefined', async () => {
    const calls: Calls = { log: [], inputs: [] };
    await run(calls, {}, null);
    expect(calls.inputs[0]).toMatchObject({ scope: null });
    expect((calls.inputs[0] as { signedInAt: unknown }).signedInAt).toBeUndefined();
  });

  test.each([
    ['an unknown key', { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: 'x', actor: 'me' }],
    ['no clear reason', { reason: 'x' }],
    ['a clear reason outside the set', { clear_reason_code: 'WHENEVER', reason: 'x' }],
    ['a body that is not an object', 'text'],
  ])('%s is RISK_REQUEST_INVALID and runs nothing', async (_name, body) => {
    const calls: Calls = { log: [], inputs: [] };
    expect(await codeOf(run(calls, { body }))).toBe('RISK_REQUEST_INVALID');
    expect(calls.log).toEqual([]);
  });

  test('a malformed block id is RISK_REQUEST_INVALID before the scope is read', async () => {
    let read = false;
    const calls: Calls = { log: [], inputs: [] };
    const route = byId(
      routes(calls, {
        overrideScope: () => {
          read = true;
          return Promise.resolve(null);
        },
      }),
      'overrideEligibilityBlock',
    );
    expect(await codeOf(route.handle(request({ params: { blockId: 'x' }, body: {} })))).toBe(
      'RISK_REQUEST_INVALID',
    );
    expect(read).toBe(false);
  });

  test('a refusal of the command is passed on and counted', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const records: TelemetryRecord[] = [];
    const telemetry = createTelemetry({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      exporter: { export: (record) => void records.push(record) },
    });
    const app = fakeApplication(calls);
    (app.commands as { createManualOverride: unknown }).createManualOverride = () =>
      Promise.reject(new AppError(refusalDefinition()));
    const route = byId(
      trustRiskRoutes({
        application: app,
        geography: () => Promise.resolve({ found: false }),
        activeTrade: () => Promise.resolve(false),
        isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
        overrideScope: () => Promise.resolve(SCOPE as never),
        incidentWorkOrder: () => Promise.resolve(undefined),
        blockSubject: () => Promise.resolve(true),
        holdSubject: () => Promise.resolve(true),
        environment: 'development',
        telemetry,
      }),
      'overrideEligibilityBlock',
    );
    const req = request({
      params: { blockId: BLOCK_ID },
      body: { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: 'x' },
    });
    expect(await codeOf(route.handle(req))).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    expect(
      records.some(
        (record) =>
          record.kind === 'metric' &&
          record.name === TRUST_RISK_ROUTE_REFUSED.name &&
          record.labels.error_code === 'OVERRIDE_CONTRACTOR_PERSON_REFUSED',
      ),
    ).toBe(true);
  });
});

function refusalDefinition() {
  return OVERRIDE_CONTRACTOR_PERSON_REFUSED;
}

describe('the bare clear has no route (FIX-RISK-012 D-4)', () => {
  test('no route module names clearEligibilityBlock: the override is the only HTTP path to a clear', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const sources = readdirSync(dir).filter(
      (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
    );
    expect(sources.length).toBeGreaterThan(5);
    for (const name of sources) {
      const code = readFileSync(join(dir, name), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(code, name).not.toMatch(/clearEligibilityBlock/);
    }
  });
});

/*
 * FIX-RISK-007 D-7 (review MINOR-3): the open route reads the work order before the command and
 * passes only what Service Execution answered. An unknown work order, a rejected read and an answer
 * for another work order are each refused with their code, and the command is never called.
 */
describe('FIX-RISK-007 the incident open route and its work order read', () => {
  const WORK_ORDER = '5e7d1c2b-3a4f-4b6c-9d8e-000000070101';
  const SERVICE_REQUEST = '5e7d1c2b-3a4f-4b6c-9d8e-000000070102';
  const BODY = {
    work_order_id: WORK_ORDER,
    reason_code: 'TEST_REASON_A',
    occurred_at: '2026-11-27T14:30:00.000Z',
  };
  const run = (
    calls: Calls,
    incidentWorkOrder: Parameters<typeof trustRiskRoutes>[0]['incidentWorkOrder'],
    body: unknown = BODY,
  ) =>
    byId(routes(calls, { incidentWorkOrder }), 'openIncident').handle(
      request({ params: {}, body }),
    );

  test('a known work order: the command gets the facade ids, once', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const reads: string[] = [];
    await run(calls, (id) => {
      reads.push(id);
      return Promise.resolve({ workOrderId: WORK_ORDER, serviceRequestId: SERVICE_REQUEST });
    });
    expect(reads).toEqual([WORK_ORDER]);
    expect(calls.log).toEqual(['openIncident']);
    expect(calls.inputs[0]).toMatchObject({
      workOrderId: WORK_ORDER,
      serviceRequestId: SERVICE_REQUEST,
      reasonCode: 'TEST_REASON_A',
      actor: { type: 'user', id: USER_ID },
    });
  });

  test.each([
    ['an unknown work order', () => Promise.resolve(undefined), 'INCIDENT_WORK_ORDER_UNKNOWN'],
    [
      'a rejected read',
      () => Promise.reject(new Error('service execution is down')),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
    [
      'an answer for another work order',
      () =>
        Promise.resolve({
          workOrderId: '5e7d1c2b-3a4f-4b6c-9d8e-000000070199',
          serviceRequestId: SERVICE_REQUEST,
        }),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
    ['a malformed answer', () => Promise.resolve('yes' as never), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
  ] as const)('%s is refused and the command is never called', async (_label, reader, code) => {
    const calls: Calls = { log: [], inputs: [] };
    expect(await codeOf(run(calls, reader as never))).toBe(code);
    expect(calls.log).toEqual([]);
  });

  test('a malformed body is refused before the work order is read', async () => {
    const calls: Calls = { log: [], inputs: [] };
    let reads = 0;
    const code = await codeOf(
      run(
        calls,
        () => {
          reads += 1;
          return Promise.resolve(undefined);
        },
        { ...BODY, reason_code: 'water on the floor' },
      ),
    );
    expect([code, reads, calls.log]).toEqual(['RISK_REQUEST_INVALID', 0, []]);
  });
});

/**
 * FIX-RISK-008 decision D-10 (the FIX-RISK-007 review MINOR-3 lesson from the start): the complaint
 * open route reads the work order through the stubbed reader before the command. A known work order
 * passes the facade's ids once; an unknown work order, a rejected read, an answer for another work
 * order and a malformed answer are each refused with their code, and the command is never called.
 * The step routes pass the path id, the pipeline's expected version and the person, and refuse a
 * body with content before the command.
 */
describe('FIX-RISK-008 the complaint routes and the work order read', () => {
  const WORK_ORDER = '5e7d1c2b-3a4f-4b6c-9d8e-000000080101';
  const SERVICE_REQUEST = '5e7d1c2b-3a4f-4b6c-9d8e-000000080102';
  const COMPLAINT = '8a1b2c3d-4e5f-4a6b-8c9d-000000080201';
  const BODY = {
    work_order_id: WORK_ORDER,
    subject_kind: 'TECHNICIAN',
    category_code: 'TEST_CATEGORY_A',
  };
  const run = (
    calls: Calls,
    incidentWorkOrder: Parameters<typeof trustRiskRoutes>[0]['incidentWorkOrder'],
    body: unknown = BODY,
  ) =>
    byId(routes(calls, { incidentWorkOrder }), 'openComplaint').handle(
      request({ params: {}, body }),
    );

  test('a known work order: the command gets the facade ids, once', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const reads: string[] = [];
    await run(calls, (id) => {
      reads.push(id);
      return Promise.resolve({ workOrderId: WORK_ORDER, serviceRequestId: SERVICE_REQUEST });
    });
    expect(reads).toEqual([WORK_ORDER]);
    expect(calls.log).toEqual(['openComplaint']);
    expect(calls.inputs[0]).toMatchObject({
      workOrderId: WORK_ORDER,
      serviceRequestId: SERVICE_REQUEST,
      subjectKind: 'TECHNICIAN',
      categoryCode: 'TEST_CATEGORY_A',
      actor: { type: 'user', id: USER_ID },
    });
    expect((calls.inputs[0] as { operationId: string }).operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test.each([
    ['an unknown work order', () => Promise.resolve(undefined), 'COMPLAINT_WORK_ORDER_UNKNOWN'],
    [
      'a rejected read',
      () => Promise.reject(new Error('service execution is down')),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
    [
      'an answer for another work order',
      () =>
        Promise.resolve({
          workOrderId: '5e7d1c2b-3a4f-4b6c-9d8e-000000080199',
          serviceRequestId: SERVICE_REQUEST,
        }),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
    ['a malformed answer', () => Promise.resolve('yes' as never), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
    [
      'an answer without a service request',
      () => Promise.resolve({ workOrderId: WORK_ORDER } as never),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
  ] as const)('%s is refused and the command is never called', async (_label, reader, code) => {
    const calls: Calls = { log: [], inputs: [] };
    expect(await codeOf(run(calls, reader as never))).toBe(code);
    expect(calls.log).toEqual([]);
  });

  test.each([
    ['free text as a category', { ...BODY, category_code: 'late and rude' }],
    ['a subject outside the set', { ...BODY, subject_kind: 'HOMEOWNER' }],
    ['a party id', { ...BODY, technician_id: SERVICE_REQUEST }],
    ['a description', { ...BODY, description: 'free text' }],
  ])('%s is refused before the work order is read', async (_label, body) => {
    const calls: Calls = { log: [], inputs: [] };
    let reads = 0;
    const code = await codeOf(
      run(
        calls,
        () => {
          reads += 1;
          return Promise.resolve(undefined);
        },
        body,
      ),
    );
    expect([code, reads, calls.log]).toEqual(['RISK_REQUEST_INVALID', 0, []]);
  });

  test.each([
    ['triageComplaint'],
    ['startComplaintInvestigation'],
    ['proposeComplaintResolution'],
    ['resolveComplaint'],
    ['closeComplaint'],
  ])(
    '%s runs its own command with the path id, the expected version and the person',
    async (op) => {
      const calls: Calls = { log: [], inputs: [] };
      await byId(routes(calls), op).handle(
        request({
          params: { complaintId: COMPLAINT.toUpperCase() },
          body: { expected_version: 3 },
        }),
      );
      expect(calls.log).toEqual([op]);
      expect(calls.inputs[0]).toMatchObject({
        complaintId: COMPLAINT,
        expectedVersion: 3,
        actor: { type: 'user', id: USER_ID },
      });
    },
  );

  test('a step with content or a malformed id is refused before its command', async () => {
    for (const overrides of [
      { params: { complaintId: COMPLAINT }, body: { expected_version: 3, severity: 'HIGH' } },
      { params: { complaintId: 'complaint-1' }, body: { expected_version: 3 } },
    ]) {
      const calls: Calls = { log: [], inputs: [] };
      expect(await codeOf(byId(routes(calls), 'resolveComplaint').handle(request(overrides)))).toBe(
        'RISK_REQUEST_INVALID',
      );
      expect(calls.log).toEqual([]);
    }
  });
});

/**
 * FIX-RISK-009 D-6 and D-15: the claim routes read the work order through the stubbed port before
 * their command. A known work order passes the facade's ids once; an unknown one is refused with the
 * route's code; a rejected, mismatched or malformed answer fails closed with
 * RISK_INPUT_SOURCE_UNAVAILABLE; a malformed body is refused before the read; in every refusal the
 * command is never called. An incident reference is the command's check, so the port is not read.
 */
describe('FIX-RISK-009 the claim routes and their work order read', () => {
  const WORK_ORDER = '5e7d1c2b-3a4f-4b6c-9d8e-000000090101';
  const SERVICE_REQUEST = '5e7d1c2b-3a4f-4b6c-9d8e-000000090102';
  const CLAIM = '8a1b2c3d-4e5f-4a6b-8c9d-000000090201';
  const INCIDENT = '8a1b2c3d-4e5f-4a6b-8c9d-000000070201';
  type Reader = Parameters<typeof trustRiskRoutes>[0]['incidentWorkOrder'];
  const known: Reader = () =>
    Promise.resolve({ workOrderId: WORK_ORDER, serviceRequestId: SERVICE_REQUEST });
  const counting = (reads: string[], inner: Reader = known): Reader => {
    return (id) => {
      reads.push(id);
      return inner(id);
    };
  };
  const open = (calls: Calls, reader: Reader, body: unknown = { work_order_id: WORK_ORDER }) =>
    byId(routes(calls, { incidentWorkOrder: reader }), 'openClaim').handle(
      request({ params: {}, body }),
    );
  const evidence = (
    calls: Calls,
    reader: Reader,
    body: unknown = { kind: 'WORK_ORDER', reference_id: WORK_ORDER },
  ) =>
    byId(routes(calls, { incidentWorkOrder: reader }), 'recordClaimEvidence').handle(
      request({ params: { claimId: CLAIM }, body }),
    );

  const REFUSED = [
    ['a rejected read', () => Promise.reject(new Error('down')), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
    [
      'an answer for another work order',
      () =>
        Promise.resolve({
          workOrderId: '5e7d1c2b-3a4f-4b6c-9d8e-000000090199',
          serviceRequestId: SERVICE_REQUEST,
        }),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
    ['a malformed answer', () => Promise.resolve('yes' as never), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
    [
      'an answer without a service request',
      () => Promise.resolve({ workOrderId: WORK_ORDER } as never),
      'RISK_INPUT_SOURCE_UNAVAILABLE',
    ],
  ] as const;

  test('open: a known work order gives the command the facade ids, once, with the incident', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const reads: string[] = [];
    await open(calls, counting(reads), { work_order_id: WORK_ORDER, incident_id: INCIDENT });
    expect(reads).toEqual([WORK_ORDER]);
    expect(calls.log).toEqual(['openClaim']);
    expect(calls.inputs[0]).toMatchObject({
      workOrderId: WORK_ORDER,
      serviceRequestId: SERVICE_REQUEST,
      incidentId: INCIDENT,
      actor: { type: 'user', id: USER_ID },
    });
    expect((calls.inputs[0] as { operationId: string }).operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test.each([
    ['an unknown work order', () => Promise.resolve(undefined), 'CLAIM_WORK_ORDER_UNKNOWN'],
    ...REFUSED,
  ] as const)('open: %s is refused and the command is never called', async (_l, reader, code) => {
    const calls: Calls = { log: [], inputs: [] };
    expect(await codeOf(open(calls, reader as never))).toBe(code);
    expect(calls.log).toEqual([]);
  });

  test('open: a malformed body is refused before the work order is read', async () => {
    for (const body of [
      { work_order_id: 'nope' },
      { work_order_id: WORK_ORDER, incident_id: 'nope' },
      { work_order_id: WORK_ORDER, category: 'DAMAGE' },
      null,
    ]) {
      const calls: Calls = { log: [], inputs: [] };
      const reads: string[] = [];
      const code = await codeOf(open(calls, counting(reads), body));
      expect([code, reads, calls.log], JSON.stringify(body)).toEqual([
        'RISK_REQUEST_INVALID',
        [],
        [],
      ]);
    }
  });

  test('evidence: a work order reference is read once and passed; an incident reference is not read', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const reads: string[] = [];
    await evidence(calls, counting(reads));
    await evidence(calls, counting(reads), { kind: 'INCIDENT', reference_id: INCIDENT });
    expect(reads).toEqual([WORK_ORDER]);
    expect(calls.log).toEqual(['recordClaimEvidence', 'recordClaimEvidence']);
    expect(calls.inputs).toMatchObject([
      { claimId: CLAIM, kind: 'WORK_ORDER', referenceId: WORK_ORDER },
      { claimId: CLAIM, kind: 'INCIDENT', referenceId: INCIDENT },
    ]);
  });

  test.each([
    ['an unknown work order', () => Promise.resolve(undefined), 'CLAIM_EVIDENCE_REFERENCE_UNKNOWN'],
    ...REFUSED,
  ] as const)(
    'evidence: %s is refused and the command is never called',
    async (_l, reader, code) => {
      const calls: Calls = { log: [], inputs: [] };
      expect(await codeOf(evidence(calls, reader as never))).toBe(code);
      expect(calls.log).toEqual([]);
    },
  );

  test('evidence: a malformed body is refused before anything is read', async () => {
    for (const body of [
      { kind: 'MEDIA', reference_id: WORK_ORDER },
      { kind: 'WORK_ORDER', reference_id: 'nope' },
      { kind: 'WORK_ORDER', reference_id: WORK_ORDER, note: 'x' },
    ]) {
      const calls: Calls = { log: [], inputs: [] };
      const reads: string[] = [];
      const code = await codeOf(evidence(calls, counting(reads), body));
      expect([code, reads, calls.log], JSON.stringify(body)).toEqual([
        'RISK_REQUEST_INVALID',
        [],
        [],
      ]);
    }
  });

  test('OD-RISK-009-03 (founder round 25): deciding, closing and withdrawing need a sign-in within 15 minutes in every environment; the other claim routes do not', () => {
    const list = routes({ log: [], inputs: [] });
    const recent = list
      .filter((route) => route.path.includes('/claims'))
      .filter((route) => route.access?.recentAuthentication === true)
      .map((route) => route.operationId);
    // the withdrawal: lead ruling OQ-WD-2 (a withdrawal closes the claim)
    expect(recent).toEqual(['decideClaim', 'closeClaim', 'withdrawClaim']);
  });

  test.each(['development', 'staging', 'production'] as const)(
    'founder round 25: the decision passes the configured environment (%s), never a client one',
    async (environment) => {
      const calls: Calls = { log: [], inputs: [] };
      const decide = byId(routes(calls, { environment }), 'decideClaim');
      await decide.handle(
        request({
          params: { claimId: CLAIM },
          body: { expected_version: 3, outcome_code: 'TEST_OUTCOME_A' },
          // a header naming an environment is never read
          header: () => 'development',
        }),
      );
      expect(calls.inputs[0]).toMatchObject({ environment });
      // a body naming an environment never reaches the command
      const refused: Calls = { log: [], inputs: [] };
      expect(
        await codeOf(
          byId(routes(refused, { environment }), 'decideClaim').handle(
            request({
              params: { claimId: CLAIM },
              body: {
                expected_version: 3,
                outcome_code: 'TEST_OUTCOME_A',
                environment: 'development',
              },
            }),
          ),
        ),
      ).toBe('RISK_REQUEST_INVALID');
      expect(refused.log).toEqual([]);
    },
  );

  test('the steps pass the claim, the expected version and, for the decision, the outcome code', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const list = routes(calls);
    for (const id of ['submitClaimForReview', 'startClaimRemediation', 'closeClaim']) {
      await byId(list, id).handle(
        request({ params: { claimId: CLAIM }, body: { expected_version: 3 } }),
      );
    }
    await byId(list, 'decideClaim').handle(
      request({
        params: { claimId: CLAIM },
        body: { expected_version: 3, outcome_code: 'TEST_OUTCOME_A' },
      }),
    );
    expect(calls.log).toEqual([
      'submitClaimForReview',
      'startClaimRemediation',
      'closeClaim',
      'decideClaim',
    ]);
    for (const input of calls.inputs) {
      expect(input).toMatchObject({
        claimId: CLAIM,
        expectedVersion: 3,
        actor: { type: 'user', id: USER_ID },
      });
    }
    expect(calls.inputs[3]).toMatchObject({ outcomeCode: 'TEST_OUTCOME_A' });
    // a body with anything else, or an outcome that is not a token, never reaches a command
    const refused: Calls = { log: [], inputs: [] };
    const again = routes(refused);
    expect(
      await codeOf(
        byId(again, 'closeClaim').handle(
          request({ params: { claimId: CLAIM }, body: { expected_version: 3, outcome: 'X' } }),
        ),
      ),
    ).toBe('RISK_REQUEST_INVALID');
    expect(
      await codeOf(
        byId(again, 'decideClaim').handle(
          request({
            params: { claimId: CLAIM },
            body: { expected_version: 3, outcome_code: 'repaired for free' },
          }),
        ),
      ),
    ).toBe('RISK_REQUEST_INVALID');
    expect(refused.log).toEqual([]);
  });
});

describe('FIX-RISK-009 withdrawal Part B: the withdrawal route', () => {
  const CLAIM = '8a1b2c3d-4e5f-4a6b-8c9d-000000090201';
  test.each(['development', 'staging', 'production'] as const)(
    'the withdrawal passes the claim, the If-Match version and the configured environment (%s)',
    async (environment) => {
      const calls: Calls = { log: [], inputs: [] };
      await byId(routes(calls, { environment }), 'withdrawClaim').handle(
        request({
          params: { claimId: CLAIM },
          body: { expected_version: 2 },
          // the pipeline's validated If-Match value, not the body's
          expectedVersion: 7,
          header: () => 'development',
        }),
      );
      expect(calls.log).toEqual(['withdrawClaim']);
      expect(calls.inputs[0]).toMatchObject({
        claimId: CLAIM,
        expectedVersion: 7,
        environment,
        actor: { type: 'user', id: USER_ID },
      });
    },
  );

  test.each([
    ['an environment', { environment: 'development' }],
    ['a reason', { reason: 'opened by mistake' }],
    ['a closed reason', { closed_reason: 'WITHDRAWN_IN_ERROR' }],
    ['an outcome code', { outcome_code: 'TEST_OUTCOME_A' }],
  ])('a body with %s is RISK_REQUEST_INVALID and never reaches the command', async (_l, extra) => {
    const refused: Calls = { log: [], inputs: [] };
    expect(
      await codeOf(
        byId(routes(refused, { environment: 'production' }), 'withdrawClaim').handle(
          request({ params: { claimId: CLAIM }, body: { expected_version: 2, ...extra } }),
        ),
      ),
    ).toBe('RISK_REQUEST_INVALID');
    expect(refused.log).toEqual([]);
  });

  test('the withdrawal lists the separation refusal among its errors', () => {
    const route = byId(routes({ log: [], inputs: [] }), 'withdrawClaim');
    expect(route.errors.map((e) => e.code)).toContain('CLAIM_WITHDRAWAL_SEPARATION_REQUIRED');
  });
});

describe('FIX-RISK-005 the subject of a new hold', () => {
  const PERSON = '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
  const place = (
    calls: Calls,
    holdSubject: (subject: unknown) => Promise<unknown>,
    subject: Readonly<Record<string, unknown>> = { subject_type: 'user', subject_id: PERSON },
  ) =>
    byId(routes(calls, { holdSubject: holdSubject as never }), 'placeRetentionHold').handle(
      request({ params: {}, body: { ...subject, kind: 'legal', reason: 'Notice received' } }),
    );

  test('the owning domain is asked once, then the command runs', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const reads: unknown[] = [];
    const response = await place(calls, (subject) => {
      reads.push(subject);
      return Promise.resolve(true);
    });
    expect(response).toMatchObject({ status: 201 });
    expect(reads).toEqual([{ type: 'user', id: PERSON }]);
    expect(calls.log).toEqual(['place']);
  });

  test('an unknown subject is refused; a failed or malformed read fails closed; no command runs', async () => {
    for (const [answer, code] of [
      [() => Promise.resolve(false), 'RETENTION_HOLD_SUBJECT_UNKNOWN'],
      [() => Promise.reject(new Error('down')), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
      [() => Promise.resolve('yes'), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
    ] as const) {
      const calls: Calls = { log: [], inputs: [] };
      expect(await codeOf(place(calls, answer))).toBe(code);
      expect(calls.log).toEqual([]);
    }
  });

  test('a kind that is not known is refused before anything is read', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const read = () => Promise.reject(new Error('must not be read'));
    expect(await codeOf(place(calls, read, { subject_type: 'users', subject_id: PERSON }))).toBe(
      'RISK_REQUEST_INVALID',
    );
    expect(calls.log).toEqual([]);
  });
});

describe('FIX-RISK-014 the staff block, history, version list and preview routes', () => {
  const TECHNICIAN = '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
  const REASON = 'Reported unsafe work; under review';
  const create = (
    calls: Calls,
    blockSubject: (subject: unknown) => Promise<unknown>,
    ...given: unknown[]
  ) =>
    byId(routes(calls, { blockSubject: blockSubject as never }), 'createEligibilityBlock').handle(
      request({
        params: {},
        // an explicit undefined is a request without a body
        body:
          given.length > 0
            ? given[0]
            : { subject_type: 'technician', subject_id: TECHNICIAN, reason: REASON },
      }),
    );
  const counting =
    (reads: unknown[], answer: () => Promise<unknown> = () => Promise.resolve(true)) =>
    (subject: unknown) => {
      reads.push(subject);
      return answer();
    };

  test('D-2: creating a block is a staff power action; the reads and the preview are not', () => {
    const list = routes({ log: [], inputs: [] });
    expect(byId(list, 'createEligibilityBlock').access).toMatchObject({
      requiredFactors: 'multi',
      sessionAge: 'staff',
      recentAuthentication: true,
    });
    expect(byId(list, 'createEligibilityBlock').idempotency).toBe('required');
    for (const id of [
      'getEligibilityBlocks',
      'getOverrideHistory',
      'listPolicyVersions',
      'previewPolicy',
    ]) {
      const route = byId(list, id);
      expect(route.access?.recentAuthentication, id).toBe(false);
      expect(route.access?.requiredFactors, id).toBe('multi');
      expect(route.access?.sessionAge, id).toBe('staff');
    }
  });

  test('D-8: the preview takes a json body, no idempotency key and no expected version', () => {
    const route = byId(routes({ log: [], inputs: [] }), 'previewPolicy');
    expect([route.body, route.idempotency, route.concurrency]).toEqual(['json', 'none', 'none']);
  });

  test('D-2, D-4: the subject is read once, then the one command gets the manual code, the reason, the subject and the user', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const reads: unknown[] = [];
    const response = await create(calls, counting(reads));
    expect(response).toMatchObject({ status: 201 });
    const data = (response as { readonly data: unknown }).data;
    expect(reads).toEqual([{ type: 'technician', id: TECHNICIAN }]);
    expect(calls.log).toEqual(['createEligibilityBlock']);
    const input = calls.inputs[0] as Record<string, unknown>;
    expect(input).toMatchObject({
      subject: { type: 'technician', id: TECHNICIAN },
      reasonCode: 'MANUAL_STAFF_BLOCK',
      reason: REASON,
      actor: { type: 'user', id: USER_ID },
    });
    expect(input.operationId).toMatch(/^[0-9a-f-]{36}$/);
    // the answer is the block in the contract's names, never the reason
    expect(data).toMatchObject({
      eligibility_block_id: BLOCK.id,
      reason_code: 'MANUAL_STAFF_BLOCK',
      status: 'ACTIVE',
    });
    expect(JSON.stringify(data)).not.toContain(REASON);
  });

  test('D-4: an unknown subject is ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN; a failed or malformed read fails closed; no command runs', async () => {
    for (const [answer, code] of [
      [() => Promise.resolve(false), 'ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN'],
      [() => Promise.reject(new Error('supply is down')), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
      [() => Promise.resolve('yes'), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
      [() => Promise.resolve(undefined), 'RISK_INPUT_SOURCE_UNAVAILABLE'],
    ] as const) {
      const calls: Calls = { log: [], inputs: [] };
      expect(await codeOf(create(calls, counting([], answer)))).toBe(code);
      expect(calls.log).toEqual([]);
    }
  });

  test('a malformed body is refused before the subject is read', async () => {
    for (const body of [
      undefined,
      { subject_type: 'household', subject_id: TECHNICIAN, reason: REASON },
      { subject_type: 'technician', subject_id: 'x', reason: REASON },
      { subject_type: 'technician', subject_id: TECHNICIAN, reason_code: 'CREDENTIAL_EXPIRED' },
    ]) {
      const calls: Calls = { log: [], inputs: [] };
      const reads: unknown[] = [];
      expect(await codeOf(create(calls, counting(reads), body)), JSON.stringify(body)).toBe(
        'RISK_REQUEST_INVALID',
      );
      expect([reads, calls.log]).toEqual([[], []]);
    }
  });

  test('review item 1: a missing or blank reason is refused before the subject is read or the command runs', async () => {
    for (const reason of [undefined, '   ']) {
      const calls: Calls = { log: [], inputs: [] };
      const reads: unknown[] = [];
      expect(
        await codeOf(
          create(calls, counting(reads), {
            subject_type: 'contractor',
            subject_id: TECHNICIAN,
            ...(reason === undefined ? {} : { reason }),
          }),
        ),
      ).toBe('RISK_TRANSITION_REASON_REQUIRED');
      expect([reads, calls.log]).toEqual([[], []]);
    }
  });

  test('D-6: the block and history reads pass the subject and the user; another subject type is refused', async () => {
    for (const id of ['getEligibilityBlocks', 'getOverrideHistory']) {
      const calls: Calls = { log: [], inputs: [] };
      const route = byId(routes(calls), id);
      await route.handle(
        request({
          method: 'GET',
          query: new URLSearchParams({ subject_type: 'contractor', subject_id: TECHNICIAN }),
        }),
      );
      expect(calls.inputs, id).toEqual([
        { subject: { type: 'contractor', id: TECHNICIAN }, actor: { type: 'user', id: USER_ID } },
      ]);
      const refused: Calls = { log: [], inputs: [] };
      expect(
        await codeOf(
          byId(routes(refused), id).handle(
            request({
              method: 'GET',
              query: new URLSearchParams({ subject_type: 'property', subject_id: TECHNICIAN }),
            }),
          ),
        ),
        id,
      ).toBe('RISK_REQUEST_INVALID');
      expect(refused.log, id).toEqual([]);
    }
  });

  test('D-7: the version list passes the policy name', async () => {
    const calls: Calls = { log: [], inputs: [] };
    await byId(routes(calls), 'listPolicyVersions').handle(
      request({ method: 'GET', params: { policyName: 'fixture.policy' } }),
    );
    expect(calls.inputs).toEqual(['fixture.policy']);
  });

  test('D-8: the preview passes the checked request and opens no transaction of the request', async () => {
    const calls: Calls = { log: [], inputs: [] };
    const response = await byId(routes(calls), 'previewPolicy').handle(
      request({
        params: { policyName: 'fixture.policy' },
        transaction: undefined,
        body: {
          subject_type: 'technician',
          subject_id: TECHNICIAN,
          scope: { country: 'US', state: 'US-TX' },
          context: { count: 1 },
        },
      } as never),
    );
    expect(response.status).toBe(200);
    expect(calls.inputs).toEqual([
      {
        policyName: 'fixture.policy',
        subject: { type: 'technician', id: TECHNICIAN },
        scope: { geography: { country: 'US', state: 'US-TX' } },
        context: { count: 1 },
      },
    ]);
    const refused: Calls = { log: [], inputs: [] };
    expect(
      await codeOf(
        byId(routes(refused), 'previewPolicy').handle(
          request({ params: { policyName: 'fixture.policy' }, body: { scope: {} } }),
        ),
      ),
    ).toBe('RISK_REQUEST_INVALID');
    expect(refused.log).toEqual([]);
  });

  test('blockSubject is required at construction', () => {
    expect(() =>
      trustRiskRoutes({
        application: fakeApplication({ log: [], inputs: [] }),
        geography: () => Promise.resolve({ found: false }),
        activeTrade: () => Promise.resolve(false),
        isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
        overrideScope: REFUSING_OVERRIDE_SCOPE,
        incidentWorkOrder: () => Promise.resolve(undefined),
        environment: 'development',
      } as never),
    ).toThrow('blockSubject must be a function');
  });
});
