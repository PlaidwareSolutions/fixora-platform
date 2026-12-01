import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallInput,
  type IdentityApi,
  type Principal,
  activeUser,
  rowCounts,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { fixturePolicies, walk } from './test-support/risk-api.js';

/**
 * FIX-RISK-014 through the real pipeline, the real Customer & Identity `Authorizer` with the
 * migrated seeds (0035, 0037, 0085), the real Supply subject read and PostgreSQL. The acceptance
 * criteria over HTTP: (1) a staff member creates and reads an eligibility block; creation without a
 * recent sign-in or without a reason is refused and writes nothing; (2) the override history and the
 * version list are readable by permitted staff only; (3) the preview answers the evaluation and
 * writes no row anywhere. Also: an unknown subject, a failed subject read, a replayed request.
 */

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'signed-in-16-minutes-ago': {
    authenticatedAt: minutes(16),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(16),
  },
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
} as const;

const REASON = 'Homeowner reported unsafe wiring; held pending review';

describe('FIX-RISK-014 the staff routes for blocks, override history, version lists and the preview', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    a().admin.rows<T>(text, params as never);
  const { policies, declared } = fixturePolicies(2);
  const [policy, unwalked] = policies;
  if (policy === undefined || unwalked === undefined) throw new Error('no fixture policy');

  let staff: { principal: Principal; userId: string };
  let approver: Principal;
  let homeowner: Principal;
  let technician: Principal;

  async function staffUser(): Promise<{ principal: Principal; userId: string }> {
    const user = await activeUser(a());
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin' AND kind = 'staff' RETURNING id",
      [user.userId],
    );
    return user;
  }
  async function technicianRow(): Promise<{ technicianId: string; contractorId: string }> {
    const [contractor] = await sql<{ id: string }>(
      "INSERT INTO supply.contractors (legal_name) VALUES ('Block Fixture LLC') RETURNING id",
    );
    const [row] = await sql<{ id: string }>(
      "INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, NULL, 'INVITED') RETURNING id",
      [contractor?.id],
    );
    return { technicianId: row?.id ?? '', contractorId: contractor?.id ?? '' };
  }
  const create = (
    principal: Principal,
    body: unknown,
    key?: string,
  ): ReturnType<IdentityApi['call']> =>
    a().call({
      operationId: 'createEligibilityBlock',
      method: 'POST',
      path: '/api/v1/manage/eligibility-blocks',
      principal,
      body,
      ...(key === undefined ? {} : { key }),
    });
  const subjectQuery = (type: string, id: string) =>
    `subject_type=${type}&subject_id=${encodeURIComponent(id)}`;
  const readBlocks = (principal: Principal, type: string, id: string) =>
    a().call({
      operationId: 'getEligibilityBlocks',
      method: 'GET',
      path: `/api/v1/manage/eligibility-blocks?${subjectQuery(type, id)}`,
      principal,
    });
  const readHistory = (principal: Principal, type: string, id: string) =>
    a().call({
      operationId: 'getOverrideHistory',
      method: 'GET',
      path: `/api/v1/manage/manual-overrides?${subjectQuery(type, id)}`,
      principal,
    });
  const listVersions = (principal: Principal, name: string) =>
    a().call({
      operationId: 'listPolicyVersions',
      method: 'GET',
      path: `/api/v1/manage/policies/${encodeURIComponent(name)}/versions`,
      principal,
    });
  const preview = (principal: Principal, name: string, body: unknown): CallInput => ({
    operationId: 'previewPolicy',
    method: 'POST',
    path: `/api/v1/manage/policies/${encodeURIComponent(name)}/preview`,
    principal,
    body,
    // D-8: the preview is not idempotent; no key is sent
    key: null,
  });
  const previewBody = (jobCount: unknown) => ({
    subject_type: 'technician',
    subject_id: randomUUID(),
    scope: { country: 'US', state: 'US-TX' },
    context: { jobCount },
  });
  const blockRows = async (subjectId: string) =>
    sql<{ id: string; reason_code: string; created_by_actor_id: string }>(
      'SELECT id, reason_code, created_by_actor_id FROM risk.eligibility_blocks WHERE subject_id = $1',
      [subjectId],
    );

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS, declared, environment: 'staging' });
    a().authorizer.useReal();
    staff = await staffUser();
    approver = (await staffUser()).principal;
    homeowner = (await activeUser(a())).principal;
    // a user holding the technician role (organization scope), decided by the real authoriser; an
    // organization-scoped assignment needs an active membership first (ADR-0012 R8)
    const tech = await activeUser(a());
    technician = tech.principal;
    const organizationId = randomUUID();
    await sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) RETURNING id',
      [organizationId, tech.userId],
    );
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician' RETURNING id",
      [tech.userId, organizationId],
    );
    // the fixture policy walked to ACTIVE at the US-TX scope, limit 3 (two different staff members)
    await walk(a(), staff.principal, approver, policy.name);
    // the set-up registers four users and walks a version through four routes: longer than the
    // default hook bound on a loaded machine
  }, 120_000);

  afterAll(async () => {
    await api?.close();
  });

  describe('acceptance criterion 1: create and read a block', () => {
    test('a staff member creates a block with a reason and reads it back; the reason is audited and never shown', async () => {
      const { technicianId } = await technicianRow();
      const key = randomUUID();
      const response = await create(
        staff.principal,
        { subject_type: 'technician', subject_id: technicianId, reason: REASON },
        key,
      );
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.data).toMatchObject({
        subject: { type: 'technician', id: technicianId },
        reason_code: 'MANUAL_STAFF_BLOCK',
        status: 'ACTIVE',
        version: 1,
      });
      expect(JSON.stringify(response.body)).not.toContain(REASON);
      const blockId = response.data.eligibility_block_id as string;
      const rows = await blockRows(technicianId);
      expect(rows).toEqual([
        { id: blockId, reason_code: 'MANUAL_STAFF_BLOCK', created_by_actor_id: staff.userId },
      ]);
      const audit = await sql<{ actor_id: string; reason: string | null }>(
        "SELECT actor_id, reason FROM platform.audit_events WHERE resource_id = $1 AND action = 'risk.eligibility-block.create'",
        [blockId],
      );
      expect(audit).toEqual([{ actor_id: staff.userId, reason: REASON }]);
      const events = await sql<{ payload: unknown }>(
        "SELECT payload_json AS payload FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.trust_risk.eligibility_block_created'",
        [blockId],
      );
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain(REASON);

      // the same request again replays the stored answer and adds nothing (FIX-API-003)
      const again = await create(
        staff.principal,
        { subject_type: 'technician', subject_id: technicianId, reason: REASON },
        key,
      );
      expect(again.status).toBe(201);
      expect(again.data).toEqual(response.data);
      expect(await blockRows(technicianId)).toHaveLength(1);

      const read = await readBlocks(staff.principal, 'technician', technicianId);
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(read.data).toEqual({ blocks: [response.data] });
      expect(JSON.stringify(read.body)).not.toContain(REASON);
      const readAudit = await sql<{ n: string }>(
        "SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1 AND action = 'risk.eligibility-block.read' AND actor_id = $2",
        [technicianId, staff.userId],
      );
      expect(readAudit[0]?.n).toBe('1');
    });

    test('a block on a contractor Supply knows is created', async () => {
      const { contractorId } = await technicianRow();
      const response = await create(staff.principal, {
        subject_type: 'contractor',
        subject_id: contractorId,
        reason: REASON,
      });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.data).toMatchObject({ subject: { type: 'contractor', id: contractorId } });
    });

    test.each([
      ['signed-in-16-minutes-ago', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
      ['one-factor', 'AUTH_MULTI_FACTOR_REQUIRED'],
    ])(
      'a session %s is refused with %s: the subject is not read and nothing is written',
      async (session, code) => {
        const { technicianId } = await technicianRow();
        const reads = a().blockSubject.reads;
        const before = await rowCounts(a().admin);
        const response = await create(sessionAs(staff.principal, session), {
          subject_type: 'technician',
          subject_id: technicianId,
          reason: REASON,
        });
        expect([response.status, response.code]).toEqual([401, code]);
        expect(a().blockSubject.reads).toBe(reads);
        expect(await blockRows(technicianId)).toEqual([]);
        expect(await rowCounts(a().admin)).toEqual(before);
      },
    );

    test.each([
      ['no reason', {}],
      ['a blank reason', { reason: '   ' }],
      ['a reason over 1,000 characters', { reason: 'x'.repeat(1001) }],
    ])('%s is RISK_TRANSITION_REASON_REQUIRED and nothing is written', async (_label, change) => {
      const { technicianId } = await technicianRow();
      const before = await rowCounts(a().admin);
      const response = await create(staff.principal, {
        subject_type: 'technician',
        subject_id: technicianId,
        ...change,
      });
      expect([response.status, response.code]).toEqual([400, 'RISK_TRANSITION_REASON_REQUIRED']);
      expect(await blockRows(technicianId)).toEqual([]);
      expect(await rowCounts(a().admin)).toEqual(before);
    });

    test('review item 1: a blank reason with an unknown subject is RISK_TRANSITION_REASON_REQUIRED: Supply is not read and nothing is written', async () => {
      const unknown = randomUUID();
      const reads = a().blockSubject.reads;
      const before = await rowCounts(a().admin);
      const response = await create(staff.principal, {
        subject_type: 'technician',
        subject_id: unknown,
        reason: '  ',
      });
      expect([response.status, response.code]).toEqual([400, 'RISK_TRANSITION_REASON_REQUIRED']);
      expect(a().blockSubject.reads).toBe(reads);
      expect(await rowCounts(a().admin)).toEqual(before);
    });

    test('review item 2: a second create on a subject with an ACTIVE staff block is 409 ELIGIBILITY_BLOCK_ALREADY_ACTIVE', async () => {
      const { technicianId } = await technicianRow();
      const body = { subject_type: 'technician', subject_id: technicianId, reason: REASON };
      expect((await create(staff.principal, body)).status).toBe(201);
      const before = await rowCounts(a().admin);
      const second = await create(approver, body);
      expect([second.status, second.code]).toEqual([409, 'ELIGIBILITY_BLOCK_ALREADY_ACTIVE']);
      expect(await blockRows(technicianId)).toHaveLength(1);
      // the refusal rolled back with its request: no block, audit, outbox or idempotency row
      expect(await rowCounts(a().admin)).toEqual(before);
    });

    test('an unknown technician is ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN; a failed subject read fails closed; nothing is written', async () => {
      const unknown = randomUUID();
      const before = await rowCounts(a().admin);
      const response = await create(staff.principal, {
        subject_type: 'technician',
        subject_id: unknown,
        reason: REASON,
      });
      expect([response.status, response.code]).toEqual([422, 'ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN']);
      const { technicianId } = await technicianRow();
      const afterFixture = await rowCounts(a().admin);
      a().blockSubject.fail(new Error('supply is down'));
      try {
        const failed = await create(staff.principal, {
          subject_type: 'technician',
          subject_id: technicianId,
          reason: REASON,
        });
        expect([failed.status, failed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      } finally {
        a().blockSubject.fail(undefined);
      }
      expect(await blockRows(unknown)).toEqual([]);
      expect(await blockRows(technicianId)).toEqual([]);
      expect(before.risk).toBe(afterFixture.risk);
      expect((await rowCounts(a().admin)).risk).toBe(afterFixture.risk);
    });

    test('a homeowner and a technician are 403 on the create and the read; nothing is written', async () => {
      const { technicianId } = await technicianRow();
      for (const principal of [homeowner, technician]) {
        const created = await create(principal, {
          subject_type: 'technician',
          subject_id: technicianId,
          reason: REASON,
        });
        expect([created.status, created.code]).toEqual([403, 'AUTH_FORBIDDEN']);
        const read = await readBlocks(principal, 'technician', technicianId);
        expect([read.status, read.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      }
      expect(await blockRows(technicianId)).toEqual([]);
    });
  });

  describe('acceptance criterion 2: override history and version list, permitted staff only', () => {
    test('a staff member reads the override history (audited) and the version list', async () => {
      const { technicianId } = await technicianRow();
      const history = await readHistory(staff.principal, 'technician', technicianId);
      expect(history.status, JSON.stringify(history.body)).toBe(200);
      expect(history.data).toEqual({ overrides: [] });
      const audited = await sql<{ n: string }>(
        "SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1 AND action = 'risk.manual-override.read'",
        [technicianId],
      );
      expect(audited[0]?.n).toBe('1');

      const versions = await listVersions(staff.principal, policy.name);
      expect(versions.status, JSON.stringify(versions.body)).toBe(200);
      expect(versions.data).toMatchObject({
        policy_name: policy.name,
        versions: [
          {
            policy_version: 'v1',
            state: 'ACTIVE',
            scope: { geography: { country: 'US', state: 'US-TX' } },
          },
        ],
      });
      expect(JSON.stringify(versions.body)).not.toContain('"values"');
      // a declared policy with no version yet is an empty list; an unknown name is POLICY_NOT_DECLARED
      expect((await listVersions(staff.principal, unwalked.name)).data).toEqual({
        policy_name: unwalked.name,
        versions: [],
      });
      const unknown = await listVersions(staff.principal, 'fixture.never-declared');
      expect([unknown.status, unknown.code]).toEqual([404, 'POLICY_NOT_DECLARED']);
    });

    test('a homeowner and a technician are 403 on the history and the version list', async () => {
      const { technicianId } = await technicianRow();
      for (const principal of [homeowner, technician]) {
        const history = await readHistory(principal, 'technician', technicianId);
        expect([history.status, history.code]).toEqual([403, 'AUTH_FORBIDDEN']);
        const versions = await listVersions(principal, policy.name);
        expect([versions.status, versions.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      }
      const audited = await sql<{ n: string }>(
        'SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1',
        [technicianId],
      );
      expect(audited[0]?.n).toBe('0');
    });

    test('founder round 33 addition: an operations agent reads blocks and override history (audited) and may not create a block or read the policy versions', async () => {
      const agent = await activeUser(a());
      await sql(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent' AND kind = 'staff' RETURNING id",
        [agent.userId],
      );
      const { technicianId } = await technicianRow();
      const blocks = await readBlocks(agent.principal, 'technician', technicianId);
      expect(blocks.status, JSON.stringify(blocks.body)).toBe(200);
      expect(blocks.data).toEqual({ blocks: [] });
      const history = await readHistory(agent.principal, 'technician', technicianId);
      expect(history.status, JSON.stringify(history.body)).toBe(200);
      expect(history.data).toEqual({ overrides: [] });
      const audited = await sql<{ action: string }>(
        'SELECT action FROM platform.audit_events WHERE resource_id = $1 AND actor_id = $2 ORDER BY action',
        [technicianId, agent.userId],
      );
      expect(audited.map((row) => row.action)).toEqual([
        'risk.eligibility-block.read',
        'risk.manual-override.read',
      ]);
      // reads only: no block is created and no policy version is read
      const created = await create(
        agent.principal,
        { subject_type: 'technician', subject_id: technicianId, reason: REASON },
        randomUUID(),
      );
      expect([created.status, created.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(await blockRows(technicianId)).toEqual([]);
      const versions = await listVersions(agent.principal, policy.name);
      expect([versions.status, versions.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    });

    test('another subject type is RISK_REQUEST_INVALID on both subject reads', async () => {
      for (const read of [readBlocks, readHistory]) {
        const response = await read(staff.principal, 'property', randomUUID());
        expect([response.status, response.code]).toEqual([400, 'RISK_REQUEST_INVALID']);
      }
    });
  });

  describe('acceptance criterion 3: the preview answers the evaluation and writes no row', () => {
    test('allow, review and deny from the version in force, with no row written anywhere', async () => {
      const before = await rowCounts(a().admin);
      const outcomes: unknown[] = [];
      for (const jobCount of [1, 3, 5]) {
        const response = await a().call(
          preview(staff.principal, policy.name, previewBody(jobCount)),
        );
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        outcomes.push(response.data);
      }
      expect(outcomes).toEqual([
        {
          policy_name: policy.name,
          policy_version: 'v1',
          outcome: 'allow',
          reason_codes: ['WITHIN_LIMIT'],
        },
        {
          policy_name: policy.name,
          policy_version: 'v1',
          outcome: 'review',
          reason_codes: ['AT_LIMIT'],
        },
        {
          policy_name: policy.name,
          policy_version: 'v1',
          outcome: 'deny',
          reason_codes: ['OVER_LIMIT'],
        },
      ]);
      // no decision, audit, idempotency, outbox or identity row
      expect(await rowCounts(a().admin)).toEqual(before);
    });

    test('its refusals: undeclared, no version in force, a context outside the schema, a malformed body; nothing written', async () => {
      const before = await rowCounts(a().admin);
      const cases: [string, unknown, number, string][] = [
        ['fixture.never-declared', previewBody(1), 404, 'POLICY_NOT_DECLARED'],
        [unwalked.name, previewBody(1), 403, 'POLICY_UNRESOLVED'],
        [policy.name, previewBody('many'), 422, 'POLICY_CONTEXT_INVALID'],
        [
          policy.name,
          { ...previewBody(1), scope: { state: 'US-TX' } },
          400,
          'RISK_REQUEST_INVALID',
        ],
        [policy.name, { scope: {}, context: {} }, 400, 'RISK_REQUEST_INVALID'],
      ];
      for (const [name, body, status, code] of cases) {
        const response = await a().call(preview(staff.principal, name, body));
        expect([response.status, response.code], `${name} ${JSON.stringify(body)}`).toEqual([
          status,
          code,
        ]);
      }
      expect(await rowCounts(a().admin)).toEqual(before);
    });

    test('a homeowner and a technician are 403', async () => {
      for (const principal of [homeowner, technician]) {
        const response = await a().call(preview(principal, policy.name, previewBody(1)));
        expect([response.status, response.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      }
    });
  });
});
