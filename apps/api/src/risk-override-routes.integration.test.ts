import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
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
 * FIX-RISK-012 D-6, D-7 and D-10 through the real pipeline, the real Customer & Identity
 * `Authorizer` with the migrated seeds, and the real scope composition over PostgreSQL. The three
 * acceptance criteria over HTTP: (1) an override is audited with before and after; (2) a stale
 * sign-in is refused before anything is read; (3) a person acting for the contractor concerned is
 * refused, as is the technician themselves, and an unprovable scope fails closed. Also: a caller
 * without the key, one factor, an unknown block, a mismatched reason and an invalid body.
 */

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'signed-in-16-minutes-ago': {
    authenticatedAt: minutes(16),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(16),
  },
  'signed-in-a-day-ago': {
    authenticatedAt: minutes(24 * 60),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'signed-in-14-minutes-ago': {
    authenticatedAt: minutes(14),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(14),
  },
} as const;

const REASON = 'Confirmed with the carrier by telephone';
const CONSUMER_ID = systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS);

describe('FIX-RISK-012 the override route (staff, recent sign-in, never the contractor)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    a().admin.rows<T>(text, params as never);

  let staff: { principal: Principal; userId: string };

  async function staffUser(): Promise<{ principal: Principal; userId: string }> {
    const user = await activeUser(a());
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin' AND kind = 'staff' RETURNING id",
      [user.userId],
    );
    return user;
  }
  async function contractorWith(technicianUserId: string | null) {
    const [contractor] = await sql<{ id: string }>(
      "INSERT INTO supply.contractors (legal_name) VALUES ('Override Fixture LLC') RETURNING id",
    );
    const [technician] = await sql<{ id: string }>(
      'INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, $3) RETURNING id',
      [contractor?.id, technicianUserId, technicianUserId === null ? 'INVITED' : 'SUSPENDED'],
    );
    return { contractorId: contractor?.id ?? '', technicianId: technician?.id ?? '' };
  }
  async function manualBlock(technicianId: string): Promise<string> {
    const made = await runWithContext({ correlation_id: randomUUID() }, () =>
      a().database.transaction((tx) =>
        a().risk.commands.createEligibilityBlock(tx, {
          subject: { type: 'technician', id: technicianId },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          // FIX-RISK-014 D-3: a person's block records a reason
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: { type: 'user', id: staff.userId },
        }),
      ),
    );
    return made.block.id;
  }
  async function contractorBlock(contractorId: string): Promise<string> {
    const [row] = await sql<{ id: string }>(
      "INSERT INTO risk.eligibility_blocks (subject_type, subject_id, reason_code, cause_id, operation_id, created_by_actor_type, created_by_actor_id) VALUES ('contractor', $1, 'INSURANCE_EXPIRED', $2, $3, 'system', $4) RETURNING id",
      [contractorId, randomUUID(), randomUUID(), CONSUMER_ID],
    );
    return row?.id ?? '';
  }
  const override = (
    principal: Principal,
    blockId: string,
    body: unknown = { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: REASON },
    key?: string,
  ) =>
    a().call({
      operationId: 'overrideEligibilityBlock',
      method: 'POST',
      path: `/api/v1/manage/eligibility-blocks/${blockId}/override`,
      principal,
      body,
      ...(key === undefined ? {} : { key }),
    });
  const blockState = async (blockId: string) =>
    (
      await sql<{ status: string }>('SELECT status FROM risk.eligibility_blocks WHERE id = $1', [
        blockId,
      ])
    )[0]?.status;
  const overrideCount = async (blockId: string) =>
    Number(
      (
        await sql<{ n: string }>(
          'SELECT count(*)::text AS n FROM risk.manual_overrides WHERE block_id = $1',
          [blockId],
        )
      )[0]?.n,
    );

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    a().authorizer.useReal();
    staff = await staffUser();
  });

  afterAll(async () => {
    await api?.close();
  });

  describe('acceptance criterion 1: audited with before and after', () => {
    test('an independent staff member overrides a block: 200, the record, the audit row, no reason in the answer', async () => {
      const { technicianId, contractorId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      const key = randomUUID();
      const response = await override(staff.principal, blockId, undefined, key);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.data).toMatchObject({
        override: {
          kind: 'ELIGIBILITY_BLOCK_CLEAR',
          eligibility_block_id: blockId,
          clear_reason_code: 'MANUAL_STAFF_CLEAR',
          policy_name: 'trust-risk.technician-compliance',
          policy_version: null,
          subject: { type: 'technician', id: technicianId },
        },
        block: { eligibility_block_id: blockId, status: 'CLEARED', version: 2 },
      });
      expect(JSON.stringify(response.body)).not.toContain(REASON);
      expect(JSON.stringify(response.body)).not.toContain(staff.userId);
      expect(await blockState(blockId)).toBe('CLEARED');

      const [row] = await sql<{
        id: string;
        contractor_id: string;
        reason: string;
        actor_id: string;
        before_summary: unknown;
        after_summary: unknown;
      }>(
        'SELECT id, contractor_id, reason, actor_id, before_summary, after_summary FROM risk.manual_overrides WHERE block_id = $1',
        [blockId],
      );
      expect(row).toMatchObject({
        contractor_id: contractorId,
        reason: REASON,
        actor_id: staff.userId,
      });
      expect(row?.before_summary).toEqual({
        status: 'ACTIVE',
        reasonCode: 'MANUAL_STAFF_BLOCK',
        subjectType: 'technician',
      });
      const audit = await sql<{
        action: string;
        reason: string | null;
        before_summary: unknown;
        after_summary: Record<string, unknown>;
      }>(
        "SELECT action, reason, before_summary, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'risk.manual-override.create'",
        [row?.id],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ reason: REASON, before_summary: row?.before_summary });
      expect(audit[0]?.after_summary).toMatchObject({
        status: 'CLEARED',
        authority: { permissionKey: 'risk.manual-override.create' },
      });

      // the same request again replays the stored answer and adds nothing
      const again = await override(staff.principal, blockId, undefined, key);
      expect(again.status).toBe(200);
      expect(again.data).toEqual(response.data);
      expect(await overrideCount(blockId)).toBe(1);
    });

    test('a sign-in 14 minutes ago is within the window', async () => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      const response = await override(
        sessionAs(staff.principal, 'signed-in-14-minutes-ago'),
        blockId,
      );
      expect(response.status).toBe(200);
    });

    test('a block on a contractor is overridden with a renewal reason', async () => {
      const { contractorId } = await contractorWith(null);
      const blockId = await contractorBlock(contractorId);
      const response = await override(staff.principal, blockId, {
        clear_reason_code: 'CREDENTIAL_RENEWED',
        reason: REASON,
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.data).toMatchObject({
        override: { subject: { type: 'contractor', id: contractorId } },
        block: { status: 'CLEARED', clear_reason_code: 'CREDENTIAL_RENEWED' },
      });
    });
  });

  describe('acceptance criterion 2: a stale sign-in is refused', () => {
    test.each([
      ['signed-in-16-minutes-ago', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
      ['signed-in-a-day-ago', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
      ['one-factor', 'AUTH_MULTI_FACTOR_REQUIRED'],
    ])('a session %s is refused with %s and nothing is read or written', async (session, code) => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      const readsBefore = a().overrideScope.reads;
      const response = await override(sessionAs(staff.principal, session), blockId);
      expect(response.code).toBe(code);
      expect(response.status).toBe(401);
      expect(await blockState(blockId)).toBe('ACTIVE');
      expect(await overrideCount(blockId)).toBe(0);
      // the pipeline refused before the handler: the scope was not even read
      expect(a().overrideScope.reads).toBe(readsBefore);
    });

    test('an anonymous caller is refused', async () => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      const response = await a().call({
        operationId: 'overrideEligibilityBlock',
        method: 'POST',
        path: `/api/v1/manage/eligibility-blocks/${blockId}/override`,
        body: { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: REASON },
      });
      expect(response.code).toBe('AUTH_REQUIRED');
      expect(await blockState(blockId)).toBe('ACTIVE');
    });
  });

  describe('acceptance criterion 3: a contractor person is refused', () => {
    test('a staff member who also belongs to the technician contractor is refused', async () => {
      const { technicianId, contractorId } = await contractorWith(randomUUID());
      await sql(
        'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
        [contractorId, staff.userId],
      );
      const blockId = await manualBlock(technicianId);
      const response = await override(staff.principal, blockId);
      expect(response.status).toBe(403);
      expect(response.code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect(await blockState(blockId)).toBe('ACTIVE');
      expect(await overrideCount(blockId)).toBe(0);
      // and a block on that contractor itself
      const own = await contractorBlock(contractorId);
      expect((await override(staff.principal, own)).code).toBe(
        'OVERRIDE_CONTRACTOR_PERSON_REFUSED',
      );
      expect(await blockState(own)).toBe('ACTIVE');
    });

    test('SEC-1: a staff member who is a technician of the contractor but no Identity member is refused', async () => {
      const colleague = await staffUser();
      const { technicianId, contractorId } = await contractorWith(randomUUID());
      await sql(
        "INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, 'ACTIVE')",
        [contractorId, colleague.userId],
      );
      const blockId = await manualBlock(technicianId);
      expect((await override(colleague.principal, blockId)).code).toBe(
        'OVERRIDE_CONTRACTOR_PERSON_REFUSED',
      );
      const own = await contractorBlock(contractorId);
      expect((await override(colleague.principal, own)).code).toBe(
        'OVERRIDE_CONTRACTOR_PERSON_REFUSED',
      );
      expect(await blockState(blockId)).toBe('ACTIVE');
      expect(await blockState(own)).toBe('ACTIVE');
    });

    test('the technician themselves is refused even as staff', async () => {
      const other = await staffUser();
      const { technicianId } = await contractorWith(other.userId);
      const blockId = await manualBlock(technicianId);
      const response = await override(other.principal, blockId);
      expect(response.code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect(await blockState(blockId)).toBe('ACTIVE');
    });

    test('a contractor administrator without the key is refused by the authoriser', async () => {
      const { technicianId, contractorId } = await contractorWith(randomUUID());
      const admin = await activeUser(a());
      await sql(
        'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
        [contractorId, admin.userId],
      );
      await sql(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'contractor_admin'",
        [admin.userId, contractorId],
      );
      const blockId = await manualBlock(technicianId);
      const response = await override(admin.principal, blockId);
      expect(response.status).toBe(403);
      expect(response.code).toBe('AUTH_FORBIDDEN');
      expect(await blockState(blockId)).toBe('ACTIVE');
    });

    test('a homeowner is refused by the authoriser', async () => {
      const homeowner = await activeUser(a());
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      expect((await override(homeowner.principal, blockId)).code).toBe('AUTH_FORBIDDEN');
      expect(await blockState(blockId)).toBe('ACTIVE');
    });

    test('an unreadable membership fails closed: OVERRIDE_SCOPE_UNKNOWN', async () => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      a().overrideScope.failMemberships(new Error('memberships are down'));
      try {
        const response = await override(staff.principal, blockId);
        expect(response.status).toBe(403);
        expect(response.code).toBe('OVERRIDE_SCOPE_UNKNOWN');
      } finally {
        a().overrideScope.failMemberships(undefined);
      }
      expect(await blockState(blockId)).toBe('ACTIVE');
    });

    test('a technician Supply does not know fails closed: OVERRIDE_SCOPE_UNKNOWN', async () => {
      const blockId = await manualBlock(randomUUID());
      const response = await override(staff.principal, blockId);
      expect(response.code).toBe('OVERRIDE_SCOPE_UNKNOWN');
      expect(await blockState(blockId)).toBe('ACTIVE');
    });
  });

  describe('request and state errors', () => {
    test('an unknown block is 404', async () => {
      const response = await override(staff.principal, randomUUID());
      expect(response.status).toBe(404);
      expect(response.code).toBe('ELIGIBILITY_BLOCK_NOT_FOUND');
    });

    test('a renewal does not clear a manual block: 409, nothing written', async () => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      const response = await override(staff.principal, blockId, {
        clear_reason_code: 'CREDENTIAL_RENEWED',
        reason: REASON,
      });
      expect(response.status).toBe(409);
      expect(response.code).toBe('ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH');
      expect(await blockState(blockId)).toBe('ACTIVE');
      expect(await overrideCount(blockId)).toBe(0);
    });

    test('a block cleared once cannot be overridden again: 409', async () => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      expect((await override(staff.principal, blockId)).status).toBe(200);
      const again = await override(staff.principal, blockId);
      expect(again.status).toBe(409);
      expect(again.code).toBe('ELIGIBILITY_BLOCK_TRANSITION_INVALID');
      expect(await overrideCount(blockId)).toBe(1);
    });

    test.each([
      ['no reason', { clear_reason_code: 'MANUAL_STAFF_CLEAR' }, 'RISK_TRANSITION_REASON_REQUIRED'],
      [
        'a blank reason',
        { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: '  ' },
        'RISK_TRANSITION_REASON_REQUIRED',
      ],
      ['no clear reason', { reason: REASON }, 'RISK_REQUEST_INVALID'],
      [
        'an unknown clear reason',
        { clear_reason_code: 'WHENEVER', reason: REASON },
        'RISK_REQUEST_INVALID',
      ],
      [
        'an actor in the body',
        { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: REASON, actor: 'someone' },
        'RISK_REQUEST_INVALID',
      ],
    ])('%s is refused with %s and writes nothing', async (_name, body, code) => {
      const { technicianId } = await contractorWith(randomUUID());
      const blockId = await manualBlock(technicianId);
      const response = await override(staff.principal, blockId, body);
      expect(response.code).toBe(code);
      expect(await blockState(blockId)).toBe('ACTIVE');
    });
  });
});
