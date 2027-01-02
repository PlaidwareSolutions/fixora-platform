import { createHash, randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  type Ran,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { TEST_REGISTRY, TEST_SYSTEM_ACTORS } from './application.test-support.js';
import {
  ORGANIZATION_INVITATION_EXPIRY_ACTOR_KEY,
  createOrganizationInvitationExpiryJob,
} from './organization-invitation-expiry.js';
import { createCommandRuntime } from './command-support.js';
import { IDENTITY_STORE } from './store.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
} from '../../infrastructure/repositories/identity.test-support.js';
import { NOOP_TELEMETRY, createLogger, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { systemActorId } from '@fixora/platform-events';
import { EVENT_CONTRACTS } from './application-integration.test-support.js';

/**
 * FIX-ID-007 against a real PostgreSQL: organization invitations, acceptance, removal, the
 * administrator rules, `AssignRole` with an organization scope, `CloseAccount`, the queries, the
 * database backstops, the expiry job, and the proof that the one-time secret is stored only as a
 * hash and appears in no row, event, audit record, log line or error. Ordered text comparisons use
 * COLLATE "C". The lifetime below is a test-only fixture: OD-W3-08 has no value in code.
 */

const TEST_LIFETIME_MS = 3_600_000;
const T0 = new Date('2026-11-10T09:00:00.000Z');

describe('FIX-ID-007 organization membership and invitations against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  let bare: Harness | undefined;
  let now = T0;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const unset = (): Harness => {
    if (bare === undefined) throw new Error('harness not initialised');
    return bare;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  /** The request context a raw transaction needs for its audit row (the harness adds it itself). */
  const inContext = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, fn);
  const sha = (secret: string): string => createHash('sha256').update(secret, 'utf8').digest('hex');
  const org = (): string => randomUUID();
  const one = async <T extends Record<string, unknown>>(
    sql: string,
    params: readonly string[] = [],
  ): Promise<T[]> => db().transaction(async (tx) => [...(await tx.query<T>(sql, params)).rows]);
  const countOf = async (sql: string, params: readonly string[] = []): Promise<number> =>
    Number((await one<{ n: string }>(sql, params))[0]?.n ?? '0');

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    recording = recordTransactionWrites(database);
    harness = createHarness(recording, {
      organizationInvitationLifetimeMs: TEST_LIFETIME_MS,
      clock: () => now,
    });
    bare = createHarness(recording);
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  /** An invitation by `inviter` and its one-time secret. */
  async function invite(inviter: string, organizationId: string, roleKeys: readonly string[]) {
    const ran = await h().run((tx) =>
      h().app.commands.inviteToOrganization(tx, {
        actor: as(inviter),
        organizationId,
        body: { role_keys: roleKeys },
      }),
    );
    const created = valueOf(ran).data;
    return {
      ran,
      id: created.invitation.organization_invitation_id,
      secret: created.acceptance_secret,
      dto: created.invitation,
    };
  }

  const accept = (userId: string, token: unknown) =>
    h().run((tx) =>
      h().app.commands.acceptOrganizationInvitation(tx, { actor: as(userId), body: { token } }),
    );

  /** An organization whose single administrator joined by invitation. */
  async function organizationWithAdmin() {
    const organizationId = org();
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    const administrator = (await userAt(h(), 'ACTIVE')).userId;
    const invitation = await invite(operator, organizationId, ['contractor_admin']);
    const accepted = valueOf(await accept(administrator, invitation.secret)).data;
    return { organizationId, operator, administrator, accepted };
  }

  async function technicianIn(organizationId: string, administrator: string) {
    const technician = (await userAt(h(), 'ACTIVE')).userId;
    const invitation = await invite(administrator, organizationId, ['technician']);
    const accepted = valueOf(await accept(technician, invitation.secret)).data;
    return { technician, accepted };
  }

  test('AC-06: with the lifetime unset, creating an invitation fails closed with a stable code and writes nothing', async () => {
    const inviter = (await userAt(h(), 'ACTIVE')).userId;
    const before = await countOf(
      'SELECT count(*)::text AS n FROM identity.organization_invitations',
    );
    const audits = (await readAuditEvents(db(), { actorId: inviter })).length;
    const ran = await unset().run((tx) =>
      unset().app.commands.inviteToOrganization(tx, {
        actor: as(inviter),
        organizationId: org(),
        body: { role_keys: ['technician'] },
      }),
    );
    expect(codeOf(ran)).toBe('IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE');
    expect(ran.tables).toEqual([]);
    expect(await countOf('SELECT count(*)::text AS n FROM identity.organization_invitations')).toBe(
      before,
    );
    expect((await readAuditEvents(db(), { actorId: inviter })).length).toBe(audits);
    // the code carries no default: the runtime refuses a non-positive setting and none is given
    expect(() =>
      createCommandRuntime({
        store: IDENTITY_STORE,
        logger: createLogger({
          identity: { service_name: 'x', service_version: 't', environment: 'development' },
          sink: { write: () => undefined },
          level: 'debug',
        }),
        telemetry: NOOP_TELEMETRY,
        outbox: createOutbox({ contracts: EVENT_CONTRACTS, registry: TEST_REGISTRY }),
        organizationInvitationLifetimeMs: 0,
      }),
    ).toThrow(TypeError);
    // and no expiry job exists without it
    const runtime = createCommandRuntime({
      store: IDENTITY_STORE,
      logger: createLogger({
        identity: { service_name: 'x', service_version: 't', environment: 'development' },
        sink: { write: () => undefined },
        level: 'debug',
      }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS, registry: TEST_REGISTRY }),
    });
    expect(() =>
      createOrganizationInvitationExpiryJob({
        runtime,
        database: db(),
        settings: { intervalMs: 60_000, runBoundMs: 1_000 },
      }),
    ).toThrow(TypeError);
  });

  test('AC-05, AC-13: an invitation returns a one-time secret once; the database stores its hash only and nothing else holds it', async () => {
    const organizationId = org();
    const inviter = (await userAt(h(), 'ACTIVE')).userId;
    const { ran, id, secret, dto } = await invite(inviter, organizationId, ['technician']);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(dto).toEqual({
      organization_invitation_id: id,
      organization_id: organizationId,
      role_keys: ['technician'],
      status: 'SENT',
      expires_at: new Date(T0.getTime() + TEST_LIFETIME_MS).toISOString(),
    });
    expect(JSON.stringify(dto)).not.toContain(secret);
    // only the identity schema and the platform audit and outbox rows are written (ADR-0011 T1)
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
    expect(ran.tables).toEqual(
      [
        'identity.organization_invitations',
        'identity.users',
        'platform.audit_events',
        'platform.outbox_events',
      ].filter((table) => ran.tables.includes(table)),
    );
    const [row] = await one<{ secret_hash: string; status: string; sent_at: Date | null }>(
      'SELECT secret_hash, status, sent_at FROM identity.organization_invitations WHERE id = $1',
      [id],
    );
    expect(row?.secret_hash).toBe(sha(secret));
    expect(row).toMatchObject({ status: 'SENT' });
    expect(row?.sent_at).not.toBeNull();
    // nowhere in the invitation, audit or outbox rows, and in no log line
    const everywhere = [
      ...(await one('SELECT to_jsonb(i)::text AS t FROM identity.organization_invitations i')).map(
        (r) => String(r.t),
      ),
      ...(await readAuditEvents(db(), { actorId: inviter })).map((r) => JSON.stringify(r)),
      ...(await readOutboxEvents(db(), { aggregateId: id })).map((r) => JSON.stringify(r)),
      ...h().sink.records.map((r) => JSON.stringify(r)),
    ].join('\n');
    expect(everywhere).not.toContain(secret);
    // the hash is not in the audit trail or the events either
    const trail = [
      ...(await readAuditEvents(db(), { actorId: inviter })).map((r) => JSON.stringify(r)),
      ...(await readOutboxEvents(db(), { aggregateId: id })).map((r) => JSON.stringify(r)),
    ].join('\n');
    expect(trail).not.toContain(sha(secret));
    // the created event names the invitation and the expiry, never a link
    const events = await readOutboxEvents(db(), { aggregateId: id });
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.customer_identity.organization_invitation_created',
    ]);
    expect(events[0]?.payload_json).toEqual({
      invitation_id: id,
      organization_id: organizationId,
      invited_by_user_id: inviter,
      role_keys: ['technician'],
      expires_at: dto.expires_at,
    });
  });

  test('AC-07: acceptance starts the membership and assigns the role in one transaction, audited, with its events', async () => {
    const organizationId = org();
    const inviter = (await userAt(h(), 'ACTIVE')).userId;
    const member = (await userAt(h(), 'ACTIVE')).userId;
    const { id, secret } = await invite(inviter, organizationId, ['technician']);
    const ran = await accept(member, secret);
    const accepted = valueOf(ran).data;
    expect(accepted).toMatchObject({
      organization_invitation_id: id,
      organization_id: organizationId,
      role_keys: ['technician'],
      status: 'ACCEPTED',
    });
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
    expect(
      await one(
        'SELECT m.user_id, m.organization_id, m.ended_at, r.key AS role_key FROM identity.organization_memberships m JOIN identity.role_assignments a ON a.user_id = m.user_id AND a.scope_id = m.organization_id AND a.revoked_at IS NULL JOIN identity.roles r ON r.id = a.role_id WHERE m.id = $1',
        [accepted.organization_membership_id],
      ),
    ).toEqual([
      { user_id: member, organization_id: organizationId, ended_at: null, role_key: 'technician' },
    ]);
    const actions = (await readAuditEvents(db(), { actorId: member })).map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'identity.organization_invitation.accept',
        'identity.organization_membership.start',
        'identity.role_assignment.assign',
      ]),
    );
    const types = (await readOutboxEvents(db(), { aggregateId: id })).map(
      (event) => event.event_type,
    );
    expect(types).toContain('fixora.customer_identity.organization_invitation_accepted');
    const membershipEvents = await readOutboxEvents(db(), {
      aggregateId: accepted.organization_membership_id,
    });
    expect(membershipEvents.map((event) => event.event_type)).toEqual([
      'fixora.customer_identity.organization_membership_started',
    ]);
    // the secret is in none of it
    expect(
      JSON.stringify(await readAuditEvents(db(), { actorId: member })) +
        JSON.stringify(membershipEvents) +
        JSON.stringify(await readOutboxEvents(db(), { aggregateId: id })),
    ).not.toContain(secret);
  });

  test('AC-07: a wrong, malformed, used, expired or revoked secret gives one indistinguishable refusal and writes nothing', async () => {
    const organizationId = org();
    const inviter = (await userAt(h(), 'ACTIVE')).userId;
    const member = (await userAt(h(), 'ACTIVE')).userId;
    const used = await invite(inviter, organizationId, ['technician']);
    valueOf(await accept(member, used.secret));
    const revoked = await invite(inviter, organizationId, ['technician']);
    valueOf(
      await h().run((tx) =>
        h().app.commands.revokeOrganizationInvitation(tx, {
          actor: as(inviter),
          organizationId,
          invitationId: revoked.id,
        }),
      ),
    );
    const expiring = await invite(inviter, organizationId, ['technician']);
    const startedAt = new Date(now.getTime());
    const outsider = (await userAt(h(), 'ACTIVE')).userId;
    try {
      const refusals = new Map<
        string,
        { code: string | undefined; message: string; details: unknown }
      >();
      const attempt = async (label: string, token: unknown): Promise<void> => {
        const ran = await accept(outsider, token);
        expect(ran.ok, label).toBe(false);
        expect(ran.tables, label).toEqual([]);
        const error = (ran as Extract<Ran<unknown>, { ok: false }>).error as {
          code?: string;
          message: string;
          details?: unknown;
          status?: number;
        };
        refusals.set(label, { code: error.code, message: error.message, details: error.details });
      };
      // inside the lifetime, so the used and revoked links are refused for being used or revoked
      // and for no other reason (a clock past expiry would hide the single-use rule)
      const cases: Record<string, unknown> = {
        unknown: 'A'.repeat(43),
        malformed: 'not a secret',
        'wrong type': 42,
        used: used.secret,
        revoked: revoked.secret,
      };
      for (const [label, token] of Object.entries(cases)) await attempt(label, token);
      // and only now the clock passes the expiry of the third link
      now = new Date(T0.getTime() + TEST_LIFETIME_MS + 1);
      await attempt('expired', expiring.secret);
      const distinct = new Set([...refusals.values()].map((r) => JSON.stringify(r)));
      expect([...distinct]).toEqual([
        JSON.stringify({
          code: 'IDENTITY_INVITATION_NOT_VALID',
          message: 'This invitation can no longer be accepted.',
        }),
      ]);
      expect(
        await countOf(
          'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1',
          [outsider],
        ),
      ).toBe(0);
    } finally {
      now = startedAt;
    }
  });

  test('AC-07, AC-08: acceptance racing a revocation resolves to one outcome, whichever commits first', async () => {
    const organizationId = org();
    const inviter = (await userAt(h(), 'ACTIVE')).userId;
    // revocation commits first: the acceptance waits on the row lock and is then refused
    const a = await invite(inviter, organizationId, ['technician']);
    const memberA = (await userAt(h(), 'ACTIVE')).userId;
    const [revoke, late] = await contend(
      db(),
      (tx: Transaction) =>
        inContext(() =>
          h().app.commands.revokeOrganizationInvitation(tx, {
            actor: as(inviter),
            organizationId,
            invitationId: a.id,
          }),
        ),
      (tx: Transaction) =>
        inContext(() =>
          h().app.commands.acceptOrganizationInvitation(tx, {
            actor: as(memberA),
            body: { token: a.secret },
          }),
        ),
      (sql) => sql.includes('secret_hash = $1 FOR UPDATE'),
    );
    expect(revoke.ok).toBe(true);
    expect(late.ok).toBe(false);
    expect(!late.ok && (late.error as { code?: string }).code).toBe(
      'IDENTITY_INVITATION_NOT_VALID',
    );
    // acceptance commits first: the revocation then finds an accepted invitation and is refused
    const b = await invite(inviter, organizationId, ['technician']);
    const memberB = (await userAt(h(), 'ACTIVE')).userId;
    const [acceptFirst, lateRevoke] = await contend(
      db(),
      (tx: Transaction) =>
        inContext(() =>
          h().app.commands.acceptOrganizationInvitation(tx, {
            actor: as(memberB),
            body: { token: b.secret },
          }),
        ),
      (tx: Transaction) =>
        inContext(() =>
          h().app.commands.revokeOrganizationInvitation(tx, {
            actor: as(inviter),
            organizationId,
            invitationId: b.id,
          }),
        ),
      (sql) => sql.includes('WHERE id = $1 FOR UPDATE'),
    );
    expect(acceptFirst.ok).toBe(true);
    expect(!lateRevoke.ok && (lateRevoke.error as { code?: string }).code).toBe(
      'IDENTITY_TRANSITION_NOT_ALLOWED',
    );
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL',
        [memberB],
      ),
    ).toBe(1);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1',
        [memberA],
      ),
    ).toBe(0);
  });

  test('revoking: another organization, an unknown id and a second revocation answer their own codes', async () => {
    const organizationId = org();
    const inviter = (await userAt(h(), 'ACTIVE')).userId;
    const { id } = await invite(inviter, organizationId, ['technician']);
    const revoke = (orgId: string, invitationId: string) =>
      h().run((tx) =>
        h().app.commands.revokeOrganizationInvitation(tx, {
          actor: as(inviter),
          organizationId: orgId,
          invitationId,
        }),
      );
    expect(codeOf(await revoke(org(), id))).toBe('IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND');
    expect(codeOf(await revoke(organizationId, randomUUID()))).toBe(
      'IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND',
    );
    const first = valueOf(await revoke(organizationId, id));
    expect(first.data.status).toBe('REVOKED');
    expect(codeOf(await revoke(organizationId, id))).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
  });

  test('AC-04: a sole proprietor holds both roles in a one-person organization; the last administrator cannot be removed or demoted', async () => {
    const organizationId = org();
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    const owner = (await userAt(h(), 'ACTIVE')).userId;
    const { secret } = await invite(operator, organizationId, ['contractor_admin', 'technician']);
    const accepted = valueOf(await accept(owner, secret)).data;
    expect([...accepted.role_keys].sort()).toEqual(['contractor_admin', 'technician']);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE organization_id = $1 AND ended_at IS NULL',
        [organizationId],
      ),
    ).toBe(1);
    expect(
      (await h().app.queries.getOrganizationMemberships(owner)).memberships.map((m) =>
        [...m.role_keys].sort(),
      ),
    ).toEqual([['contractor_admin', 'technician']]);
    // removal of the sole administrator is refused (self or other), nothing changes
    const removed = await h().run((tx) =>
      h().app.commands.removeOrganizationMember(tx, {
        actor: as(owner),
        organizationId,
        membershipId: accepted.organization_membership_id,
      }),
    );
    expect(codeOf(removed)).toBe('IDENTITY_ORGANIZATION_ADMIN_REQUIRED');
    expect(removed.tables.filter((t) => t.startsWith('platform.'))).toEqual([]);
    // demotion by RevokeRole of the administrator assignment is refused by the database backstop
    const [assignment] = await one<{ id: string }>(
      "SELECT a.id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND r.key = 'contractor_admin' AND a.revoked_at IS NULL",
      [owner],
    );
    const revokeRole = await h().run((tx) =>
      h().app.commands.revokeRole(tx, {
        actor: as(operator),
        assignmentId: assignment?.id ?? '',
        body: { reason: 'Fixture demotion' },
      }),
    );
    expect(codeOf(revokeRole)).toBe('IDENTITY_ORGANIZATION_ADMIN_REQUIRED');
    // but the other role of the sole proprietor can be revoked: the administrator stays
    const [tech] = await one<{ id: string }>(
      "SELECT a.id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND r.key = 'technician' AND a.revoked_at IS NULL",
      [owner],
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.revokeRole(tx, {
          actor: as(operator),
          assignmentId: tech?.id ?? '',
          body: { reason: 'Fixture' },
        }),
      ),
    );
  });

  test('several administrators are allowed (founder round 8): a second one by invitation and by direct SQL, and the last one is still protected', async () => {
    const {
      organizationId,
      operator,
      administrator,
      accepted: first,
    } = await organizationWithAdmin();
    // a second administrator by invitation and acceptance
    const second = (await userAt(h(), 'ACTIVE')).userId;
    const invitation = await invite(administrator, organizationId, ['contractor_admin']);
    const joined = valueOf(await accept(second, invitation.secret)).data;
    expect(joined.role_keys).toEqual(['contractor_admin']);
    const administrators = () =>
      countOf(
        "SELECT count(*)::text AS n FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE r.key = 'contractor_admin' AND a.scope_type = 'organization' AND a.scope_id = $1 AND a.revoked_at IS NULL",
        [organizationId],
      );
    expect(await administrators()).toBe(2);
    // direct SQL: an active member is made an administrator, no trigger refuses it any more
    const technicianId = (await userAt(h(), 'ACTIVE')).userId;
    const tech = await invite(administrator, organizationId, ['technician']);
    valueOf(await accept(technicianId, tech.secret));
    await db().transaction(async (tx) => {
      await tx.query(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'contractor_admin'",
        [technicianId, organizationId],
      );
    });
    expect(await administrators()).toBe(3);
    // the first two may go while another remains…
    for (const membershipId of [
      first.organization_membership_id,
      joined.organization_membership_id,
    ]) {
      valueOf(
        await h().run((tx) =>
          h().app.commands.removeOrganizationMember(tx, {
            actor: as(operator),
            organizationId,
            membershipId,
          }),
        ),
      );
    }
    expect(await administrators()).toBe(1);
    // …the last one cannot be removed, by the command or by direct SQL
    const [lastMembership] = await one<{ id: string }>(
      'SELECT id FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL',
      [technicianId],
    );
    const refused = await h().run((tx) =>
      h().app.commands.removeOrganizationMember(tx, {
        actor: as(operator),
        organizationId,
        membershipId: lastMembership?.id ?? '',
      }),
    );
    expect(codeOf(refused)).toBe('IDENTITY_ORGANIZATION_ADMIN_REQUIRED');
    expect(await administrators()).toBe(1);
  });

  describe('FIX-CON-011: ChangeOrganizationMemberRoles', () => {
    const change = (actor: string, organizationId: string, membershipId: string, body: unknown) =>
      h().run((tx) =>
        h().app.commands.changeOrganizationMemberRoles(tx, {
          actor: as(actor),
          organizationId,
          membershipId,
          body,
        }),
      );
    const rolesOf = async (userId: string, organizationId: string): Promise<string[]> =>
      (
        await one<{ key: string }>(
          'SELECT r.key FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND a.scope_type = \'organization\' AND a.scope_id = $2 AND a.revoked_at IS NULL ORDER BY r.key COLLATE "C"',
          [userId, organizationId],
        )
      ).map((row) => row.key);

    test('promotes a technician, demotes an administrator while another remains, and writes audit rows and events in the same transaction', async () => {
      const { organizationId, administrator } = await organizationWithAdmin();
      const { technician, accepted } = await technicianIn(organizationId, administrator);
      const promoted = await change(
        administrator,
        organizationId,
        accepted.organization_membership_id,
        {
          role_keys: ['contractor_admin'],
          reason: 'Promoted to run the office',
        },
      );
      const dto = valueOf(promoted).data;
      expect(dto.role_keys).toEqual(['contractor_admin']);
      expect(dto.granted_role_keys).toEqual(['contractor_admin']);
      expect(dto.revoked_role_keys).toEqual(['technician']);
      expect(await rolesOf(technician, organizationId)).toEqual(['contractor_admin']);
      const actions = (await readAuditEvents(db(), { actorId: administrator })).map(
        (row) => row.action,
      );
      expect(actions).toContain('identity.role_assignment.assign');
      expect(actions).toContain('identity.role_assignment.revoke');
      const assignments = await one<{ id: string }>(
        'SELECT id FROM identity.role_assignments WHERE user_id = $1 AND scope_id = $2',
        [technician, organizationId],
      );
      const types: string[] = [];
      for (const assignment of assignments) {
        for (const event of await readOutboxEvents(db(), { aggregateId: assignment.id })) {
          types.push(event.event_type);
        }
      }
      expect(types.filter((type) => type.endsWith('.role_assigned'))).toHaveLength(2);
      expect(types.filter((type) => type.endsWith('.role_revoked'))).toHaveLength(1);
      // the first administrator may now step down: the promoted one remains
      const [firstMembership] = await one<{ id: string }>(
        'SELECT id FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL',
        [administrator],
      );
      valueOf(
        await change(technician, organizationId, firstMembership?.id ?? '', {
          role_keys: ['technician'],
        }),
      );
      expect(await rolesOf(administrator, organizationId)).toEqual(['technician']);
      // and the one who remains is the last: neither self-demotion nor removal is allowed
      const last = await change(technician, organizationId, accepted.organization_membership_id, {
        role_keys: ['technician'],
      });
      expect(codeOf(last)).toBe('IDENTITY_ORGANIZATION_ADMIN_REQUIRED');
      expect(last.tables.filter((t) => t.startsWith('platform.'))).toEqual([]);
      expect(await rolesOf(technician, organizationId)).toEqual(['contractor_admin']);
    });

    test('the same set changes nothing and writes nothing; a sole proprietor can hold both roles', async () => {
      const { organizationId, administrator, accepted } = await organizationWithAdmin();
      const before = (await readAuditEvents(db(), { actorId: administrator })).length;
      const same = await change(
        administrator,
        organizationId,
        accepted.organization_membership_id,
        {
          role_keys: ['contractor_admin'],
        },
      );
      expect(valueOf(same).outcome).toBe('unchanged');
      expect(same.tables.filter((t) => t.startsWith('platform.'))).toEqual([]);
      expect((await readAuditEvents(db(), { actorId: administrator })).length).toBe(before);
      valueOf(
        await change(administrator, organizationId, accepted.organization_membership_id, {
          role_keys: ['technician', 'contractor_admin'],
        }),
      );
      expect(await rolesOf(administrator, organizationId)).toEqual([
        'contractor_admin',
        'technician',
      ]);
    });

    test('refuses an unknown role, a role that is not a partner organization role, an empty or malformed set, and a member of another organization', async () => {
      const { organizationId, administrator } = await organizationWithAdmin();
      const other = await organizationWithAdmin();
      const { accepted } = await technicianIn(organizationId, administrator);
      const id = accepted.organization_membership_id;
      expect(
        codeOf(await change(administrator, organizationId, id, { role_keys: ['nobody'] })),
      ).toBe('IDENTITY_ROLE_NOT_FOUND');
      expect(
        codeOf(await change(administrator, organizationId, id, { role_keys: ['homeowner'] })),
      ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
      expect(
        codeOf(await change(administrator, organizationId, id, { role_keys: ['platform_admin'] })),
      ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
      for (const bad of [
        { role_keys: [] },
        { role_keys: 'technician' },
        { role_keys: ['technician', 'technician'] },
        { role_keys: ['Technician'] },
        {},
        { role_keys: ['technician'], extra: 1 },
      ]) {
        expect(codeOf(await change(administrator, organizationId, id, bad))).toBe(
          'IDENTITY_REQUEST_INVALID',
        );
      }
      // another organization's administrator naming this organization's membership finds nothing
      expect(
        codeOf(
          await change(other.administrator, other.organizationId, id, {
            role_keys: ['contractor_admin'],
          }),
        ),
      ).toBe('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND');
      expect(
        codeOf(
          await change(administrator, organizationId, randomUUID(), { role_keys: ['technician'] }),
        ),
      ).toBe('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND');
      expect(
        await rolesOf(
          (
            await one<{ user_id: string }>(
              'SELECT user_id FROM identity.organization_memberships WHERE id = $1',
              [id],
            )
          )[0]?.user_id ?? '',
          organizationId,
        ),
      ).toEqual(['technician']);
    });

    test('a removed member cannot be changed; a restricted acting account is refused', async () => {
      const { organizationId, administrator } = await organizationWithAdmin();
      const { accepted } = await technicianIn(organizationId, administrator);
      valueOf(
        await h().run((tx) =>
          h().app.commands.removeOrganizationMember(tx, {
            actor: as(administrator),
            organizationId,
            membershipId: accepted.organization_membership_id,
          }),
        ),
      );
      expect(
        codeOf(
          await change(administrator, organizationId, accepted.organization_membership_id, {
            role_keys: ['contractor_admin'],
          }),
        ),
      ).toBe('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND');
      const suspended = (await userAt(h(), 'SUSPENDED', administrator)).userId;
      const live = await technicianIn(organizationId, administrator);
      expect(
        codeOf(
          await change(suspended, organizationId, live.accepted.organization_membership_id, {
            role_keys: ['contractor_admin'],
          }),
        ),
      ).toBe('IDENTITY_ACCOUNT_RESTRICTED');
    });

    describe('a change names the roles it was based on', () => {
      const CHANGED = 'IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED';
      const BOTH = ['contractor_admin', 'technician'];
      /** A company whose second member holds `roles`. */
      async function memberWith(roles: readonly string[]) {
        const { organizationId, administrator } = await organizationWithAdmin();
        const { technician, accepted } = await technicianIn(organizationId, administrator);
        const id = accepted.organization_membership_id;
        valueOf(await change(administrator, organizationId, id, { role_keys: roles }));
        return { organizationId, administrator, member: technician, id };
      }

      test('the roles it names are held, in any order: the change is made', async () => {
        const { organizationId, administrator, member, id } = await memberWith(BOTH);
        const done = await change(administrator, organizationId, id, {
          role_keys: ['technician'],
          expected_role_keys: [...BOTH].reverse(),
        });
        expect(valueOf(done).data.revoked_role_keys).toEqual(['contractor_admin']);
        expect(await rolesOf(member, organizationId)).toEqual(['technician']);
      });

      test('other roles are held: refused, with no role, audit row or event written', async () => {
        for (const [held, expected, wanted] of [
          [['technician'], BOTH, ['contractor_admin']],
          [BOTH, ['technician'], ['contractor_admin']],
          [['technician'], ['contractor_admin'], BOTH],
        ] as const) {
          const { organizationId, administrator, member, id } = await memberWith(held);
          const before = (await readAuditEvents(db(), { actorId: administrator })).length;
          const refused = await change(administrator, organizationId, id, {
            role_keys: wanted,
            expected_role_keys: expected,
          });
          expect(codeOf(refused)).toBe(CHANGED);
          expect(refused.tables.filter((t) => t.startsWith('platform.'))).toEqual([]);
          expect((await readAuditEvents(db(), { actorId: administrator })).length).toBe(before);
          expect(await rolesOf(member, organizationId)).toEqual([...held]);
        }
      });

      test('the member already holds what is asked for: unchanged, whatever was expected', async () => {
        const { organizationId, administrator, id } = await memberWith(['technician']);
        const same = await change(administrator, organizationId, id, {
          role_keys: ['technician'],
          expected_role_keys: BOTH,
        });
        expect(valueOf(same).outcome).toBe('unchanged');
        expect(same.tables.filter((t) => t.startsWith('platform.'))).toEqual([]);
      });

      test('an expectation that cannot be read is refused', async () => {
        const { organizationId, administrator, member, id } = await memberWith(['technician']);
        for (const bad of [
          null,
          [],
          'technician',
          ['technician', 'technician'],
          ['Technician'],
          [7],
        ]) {
          const refused = await change(administrator, organizationId, id, {
            role_keys: ['contractor_admin'],
            expected_role_keys: bad,
          });
          expect(codeOf(refused), JSON.stringify(bad)).toBe('IDENTITY_REQUEST_INVALID');
        }
        expect(await rolesOf(member, organizationId)).toEqual(['technician']);
      });

      test('the last administrator stays, and an unknown member stays unknown, whatever was expected', async () => {
        const { organizationId, administrator, accepted } = await organizationWithAdmin();
        const own = accepted.organization_membership_id;
        for (const [id, expected, code] of [
          [own, ['contractor_admin'], 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED'],
          [own, BOTH, CHANGED],
          [randomUUID(), ['technician'], 'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND'],
        ] as const) {
          const refused = await change(administrator, organizationId, id, {
            role_keys: ['technician'],
            expected_role_keys: expected,
          });
          expect(codeOf(refused)).toBe(code);
        }
        expect(await rolesOf(administrator, organizationId)).toEqual(['contractor_admin']);
      });

      test('two changes at once based on the same roles: one is made, the other is refused', async () => {
        const { organizationId, administrator, member, id } = await memberWith(BOTH);
        const to = (role: string) => (tx: Transaction) =>
          inContext(() =>
            h().app.commands.changeOrganizationMemberRoles(tx, {
              actor: as(administrator),
              organizationId,
              membershipId: id,
              body: { role_keys: [role], expected_role_keys: BOTH },
            }),
          );
        const [a, b] = await contend(db(), to('technician'), to('contractor_admin'), (sql) =>
          sql.includes('FOR UPDATE'),
        );
        expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
        const failed = a.ok ? b : a;
        expect(!failed.ok && (failed.error as { code?: string }).code).toBe(CHANGED);
        expect(await rolesOf(member, organizationId)).toEqual([
          a.ok ? 'technician' : 'contractor_admin',
        ]);
      });
    });

    describe('a staff change of one role at the same time', () => {
      type Step = (tx: Transaction) => Promise<unknown>;
      const BOTH = ['contractor_admin', 'technician'];
      const assignmentOf = async (userId: string, organizationId: string): Promise<string> =>
        (
          await one<{ id: string }>(
            "SELECT a.id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND a.scope_id = $2 AND r.key = 'contractor_admin' AND a.revoked_at IS NULL",
            [userId, organizationId],
          )
        )[0]?.id ?? '';
      const staffEnds =
        (staff: string, assignmentId: string): Step =>
        (tx) =>
          h().app.commands.revokeRole(tx, {
            actor: as(staff),
            assignmentId,
            body: { reason: 'Asked by the company' },
          });
      const companyChange =
        (actor: string, organizationId: string, membershipId: string, body: unknown): Step =>
        (tx) =>
          h().app.commands.changeOrganizationMemberRoles(tx, {
            actor: as(actor),
            organizationId,
            membershipId,
            body,
          });
      const outcome = (work: Promise<unknown>): Promise<string> =>
        work.then(
          () => 'ok',
          (error: unknown) => String((error as { code?: string }).code ?? error),
        );
      /** Runs `second` while `first` has written and not yet committed: what each of them answered. */
      async function during(first: Step, second: Step): Promise<readonly [string, string]> {
        let commit: () => void = () => undefined;
        const mayCommit = new Promise<void>((resolve) => (commit = resolve));
        let wrote: () => void = () => undefined;
        const written = new Promise<void>((resolve) => (wrote = resolve));
        const a = outcome(
          db().transaction((tx) =>
            inContext(async () => {
              await first(tx);
              wrote();
              await mayCommit;
            }),
          ),
        );
        await Promise.race([written, a]);
        const b = outcome(db().transaction((tx) => inContext(() => second(tx))));
        // long enough for the second to reach a lock of the first, or to end when there is none
        await Promise.race([b, new Promise((resolve) => setTimeout(resolve, 500))]);
        commit();
        return [await a, await b];
      }

      test('a grant is part of the comparison; an ending that is not committed is not, and then comes after the change or before it', async () => {
        const CHANGED = 'IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED';
        for (const [held, staffStep, wanted, answer, afterwards] of [
          [['technician'], 'grants', ['contractor_admin'], CHANGED, BOTH],
          // what the company asks for is what the grant has made
          [['technician'], 'grants', BOTH, 'ok', BOTH],
          [BOTH, 'ends', ['technician'], 'ok', ['technician']],
          // the company keeps the administrator role, and staff ends it
          [BOTH, 'ends', ['contractor_admin'], 'ok', []],
        ] as const) {
          const { organizationId, administrator } = await organizationWithAdmin();
          const { technician, accepted } = await technicianIn(organizationId, administrator);
          const id = accepted.organization_membership_id;
          valueOf(await change(administrator, organizationId, id, { role_keys: held }));
          const staff = (await userAt(h(), 'ACTIVE')).userId;
          const grant: Step = (tx) =>
            h().app.commands.assignRole(tx, {
              actor: as(staff),
              userId: technician,
              body: {
                role_key: 'contractor_admin',
                scope: { type: 'organization', id: organizationId },
                reason: 'Asked by the company',
              },
            });
          const answers = await during(
            staffStep === 'grants'
              ? grant
              : staffEnds(staff, await assignmentOf(technician, organizationId)),
            companyChange(administrator, organizationId, id, {
              role_keys: wanted,
              expected_role_keys: held,
            }),
          );
          const name = `staff ${staffStep}, the company asks for ${wanted.join(' and ')}`;
          expect(answers, name).toEqual(['ok', answer]);
          expect(await rolesOf(technician, organizationId), name).toEqual([...afterwards]);
        }
      });

      test('an organization keeps an administrator when two of them are ended at once, by staff or by the company', async () => {
        for (const [first, second] of [
          ['staff', 'company change'],
          ['company change', 'staff'],
          ['staff', 'company removal'],
          ['company removal', 'staff'],
          ['staff', 'staff'],
        ] as const) {
          const { organizationId, administrator: x, accepted } = await organizationWithAdmin();
          const y = (await userAt(h(), 'ACTIVE')).userId;
          const invitation = await invite(x, organizationId, ['contractor_admin']);
          const joined = valueOf(await accept(y, invitation.secret)).data;
          const staff = (await userAt(h(), 'ACTIVE')).userId;
          /** Ends the administrator role of one; a company step is taken by the other one. */
          const step = async (by: string, userId: string): Promise<Step> => {
            if (by === 'staff') return staffEnds(staff, await assignmentOf(userId, organizationId));
            const actor = userId === x ? y : x;
            const membershipId = (userId === x ? accepted : joined).organization_membership_id;
            return by === 'company change'
              ? companyChange(actor, organizationId, membershipId, { role_keys: ['technician'] })
              : (tx) =>
                  h().app.commands.removeOrganizationMember(tx, {
                    actor: as(actor),
                    organizationId,
                    membershipId,
                  });
          };
          const answers = await during(await step(first, x), await step(second, y));
          expect(answers, `${first}, ${second}`).toEqual([
            'ok',
            'IDENTITY_ORGANIZATION_ADMIN_REQUIRED',
          ]);
          expect(await rolesOf(x, organizationId)).not.toContain('contractor_admin');
          expect(await rolesOf(y, organizationId)).toEqual(['contractor_admin']);
        }
      });
    });

    test('two administrators demoting each other at once: exactly one succeeds and one administrator remains', async () => {
      const {
        organizationId,
        administrator,
        accepted: firstAccepted,
      } = await organizationWithAdmin();
      const second = (await userAt(h(), 'ACTIVE')).userId;
      const invitation = await invite(administrator, organizationId, ['contractor_admin']);
      const secondAccepted = valueOf(await accept(second, invitation.secret)).data;
      const demote = (actor: string, membershipId: string) => (tx: Transaction) =>
        inContext(() =>
          h().app.commands.changeOrganizationMemberRoles(tx, {
            actor: as(actor),
            organizationId,
            membershipId,
            body: { role_keys: ['technician'] },
          }),
        );
      const [a, b] = await contend(
        db(),
        demote(administrator, secondAccepted.organization_membership_id),
        demote(second, firstAccepted.organization_membership_id),
        (sql) => sql.includes('FOR UPDATE'),
      );
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
      const failed = a.ok ? b : a;
      expect(!failed.ok && (failed.error as { code?: string }).code).toBe(
        'IDENTITY_ORGANIZATION_ADMIN_REQUIRED',
      );
      expect(
        await countOf(
          "SELECT count(*)::text AS n FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE r.key = 'contractor_admin' AND a.scope_type = 'organization' AND a.scope_id = $1 AND a.revoked_at IS NULL",
          [organizationId],
        ),
      ).toBe(1);
    });
  });

  test('AC-08: an administrator removes a member of their own organization and no other; the roles end in the same transaction', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const other = await organizationWithAdmin();
    const { technician, accepted } = await technicianIn(organizationId, administrator);
    const remove = (actor: string, orgId: string, membershipId: string) =>
      h().run((tx) =>
        h().app.commands.removeOrganizationMember(tx, {
          actor: as(actor),
          organizationId: orgId,
          membershipId,
          body: { reason: 'Left the company' },
        }),
      );
    // another organization's administrator, naming this organization's membership, finds nothing
    expect(
      codeOf(
        await remove(
          other.administrator,
          other.organizationId,
          accepted.organization_membership_id,
        ),
      ),
    ).toBe('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND');
    const ran = await remove(administrator, organizationId, accepted.organization_membership_id);
    expect(valueOf(ran).data).toEqual({
      organization_membership_id: accepted.organization_membership_id,
      organization_id: organizationId,
      state: 'ended',
      revoked_role_keys: ['technician'],
    });
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.role_assignments WHERE user_id = $1 AND scope_id = $2 AND revoked_at IS NULL',
        [technician, organizationId],
      ),
    ).toBe(0);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE id = $1 AND ended_at IS NOT NULL',
        [accepted.organization_membership_id],
      ),
    ).toBe(1);
    const types = (
      await readOutboxEvents(db(), { aggregateId: accepted.organization_membership_id })
    ).map((e) => e.event_type);
    expect(types).toEqual([
      'fixora.customer_identity.organization_membership_started',
      'fixora.customer_identity.organization_membership_ended',
    ]);
    const audits = (await readAuditEvents(db(), { actorId: administrator }))
      .filter((row) => row.reason === 'Left the company')
      .map((row) => row.action);
    expect([...audits].sort()).toEqual([
      'identity.organization_membership.end',
      'identity.role_assignment.revoke',
    ]);
    // a second removal: the same outcome as an unknown member
    expect(
      codeOf(await remove(administrator, organizationId, accepted.organization_membership_id)),
    ).toBe('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND');
    // the removed person can be invited again (a new membership row)
    const again = await invite(administrator, organizationId, ['technician']);
    valueOf(await accept(technician, again.secret));
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1',
        [technician],
      ),
    ).toBe(2);
  });

  test('AC-08: two administrators-in-flight removing the same member resolve to one outcome', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const { accepted } = await technicianIn(organizationId, administrator);
    const removal = (tx: Transaction) =>
      inContext(() =>
        h().app.commands.removeOrganizationMember(tx, {
          actor: as(administrator),
          organizationId,
          membershipId: accepted.organization_membership_id,
        }),
      );
    const [first, second] = await contend(db(), removal, removal, (sql) =>
      sql.includes('FOR UPDATE'),
    );
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    const failed = first.ok ? second : first;
    expect(!failed.ok && (failed.error as { code?: string }).code).toBe(
      'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND',
    );
  });

  test('R8: AssignRole with an organization scope needs an active membership there, and the member list shows the result', async () => {
    const { organizationId, operator, administrator } = await organizationWithAdmin();
    const stranger = (await userAt(h(), 'ACTIVE')).userId;
    const assign = (userId: string, roleKey: string, scopeId: string) =>
      h().run((tx) =>
        h().app.commands.assignRole(tx, {
          actor: as(operator),
          userId,
          body: {
            role_key: roleKey,
            scope: { type: 'organization', id: scopeId },
            reason: 'Fixture',
          },
        }),
      );
    expect(codeOf(await assign(stranger, 'technician', organizationId))).toBe(
      'IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED',
    );
    // a member of another organization has nothing here
    const other = await organizationWithAdmin();
    expect(codeOf(await assign(other.administrator, 'technician', organizationId))).toBe(
      'IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED',
    );
    // the member gains a second role (the sole proprietor's shape)
    const ran = await assign(administrator, 'technician', organizationId);
    expect(valueOf(ran).data).toMatchObject({
      role_key: 'technician',
      scope: { type: 'organization', id: organizationId },
    });
    // a role's own scope type must match: a platform role cannot be given an organization scope
    expect(codeOf(await assign(administrator, 'homeowner', organizationId))).toBe(
      'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
    );
    const members = await h().app.queries.listOrganizationMembers(organizationId);
    expect(members.members.map((m) => [m.user_id, [...m.role_keys].sort()])).toEqual([
      [administrator, ['contractor_admin', 'technician']],
    ]);
    expect(await h().app.queries.listOrganizationMembers(org())).toEqual({
      organization_id: expect.any(String) as string,
      members: [],
    });
  });

  test("AC-09: CloseAccount ends the closing user's organization roles and memberships and revokes their pending invitations, with events", async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const pending = await invite(administrator, organizationId, ['technician']);
    const member = await userAt(h(), 'ACTIVE');
    const joined = await invite(administrator, organizationId, ['technician']);
    const membership = valueOf(await accept(member.userId, joined.secret)).data;
    // the administrator closes their own account: the last-administrator rule yields to closure
    const [adminRow] = await one<{ version: number }>(
      'SELECT version FROM identity.users WHERE id = $1',
      [administrator],
    );
    const closed = valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(administrator),
          body: { expected_version: adminRow?.version },
        }),
      ),
    ).data;
    expect(closed.ended_organization_memberships).toEqual([
      expect.objectContaining({ organization_id: organizationId }),
    ]);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.role_assignments WHERE user_id = $1 AND revoked_at IS NULL AND scope_type = $2',
        [administrator, 'organization'],
      ),
    ).toBe(0);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL',
        [administrator],
      ),
    ).toBe(0);
    // the pending invitation stopped working with the account that issued it
    const [state] = await one<{ status: string }>(
      'SELECT status FROM identity.organization_invitations WHERE id = $1',
      [pending.id],
    );
    expect(state?.status).toBe('REVOKED');
    expect(codeOf(await accept(member.userId, pending.secret))).toBe(
      'IDENTITY_INVITATION_NOT_VALID',
    );
    const events = (await readOutboxEvents(db(), { aggregateId: closed.user_id })).map(
      (e) => e.event_type,
    );
    expect(events).toContain('fixora.customer_identity.user_closed');
    const ended = await readOutboxEvents(db(), {
      aggregateId: closed.ended_organization_memberships[0]?.organization_membership_id ?? '',
    });
    expect(
      ended.map((e) => [e.event_type, (e.payload_json as { end_cause?: string }).end_cause]),
    ).toEqual([
      ['fixora.customer_identity.organization_membership_started', undefined],
      ['fixora.customer_identity.organization_membership_ended', 'account_closed'],
    ]);
    // the technician stays a member of an organization with no administrator; a new one can be invited
    expect(membership.organization_id).toBe(organizationId);
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    const replacement = (await userAt(h(), 'ACTIVE')).userId;
    const next = await invite(operator, organizationId, ['contractor_admin']);
    expect(valueOf(await accept(replacement, next.secret)).data.role_keys).toEqual([
      'contractor_admin',
    ]);
  });

  test("AC-09: the deletion workflow's erase of a closed user keeps their memberships and invitations as history, with no personal data in them", async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const { technician, accepted } = await technicianIn(organizationId, administrator);
    const [row] = await one<{ version: number }>(
      'SELECT version FROM identity.users WHERE id = $1',
      [technician],
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(technician),
          body: { expected_version: row?.version },
        }),
      ),
    );
    // the user's personal data is erased (FD-14 statement 2); the anonymous id and the history stay
    const erased = await db().transaction((tx) => IDENTITY_STORE.erasePersonalData(tx, technician));
    expect(erased).toBe('erased');
    expect(
      await one(
        'SELECT organization_id, ended_at IS NOT NULL AS ended FROM identity.organization_memberships WHERE id = $1',
        [accepted.organization_membership_id],
      ),
    ).toEqual([{ organization_id: organizationId, ended: true }]);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_invitations WHERE accepted_by_user_id = $1 AND status = $2',
        [technician, 'ACCEPTED'],
      ),
    ).toBe(1);
    // neither table has a column that holds a person's name, address or contact
    const columns = (
      await one<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'identity' AND table_name IN ('organization_memberships', 'organization_invitations')",
      )
    ).map((c) => c.column_name);
    expect(columns.filter((c) => /name|email|phone|address|contact/.test(c))).toEqual([]);
  });

  test('a person already a member is refused at acceptance with a stable code and nothing is written', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const again = await invite(administrator, organizationId, ['technician']);
    const ran = await accept(administrator, again.secret);
    expect(codeOf(ran)).toBe('IDENTITY_ORGANIZATION_ALREADY_MEMBER');
    expect(ran.tables.filter((t) => t.startsWith('platform.'))).toEqual([]);
    // the invitation stays usable by someone else
    const other = (await userAt(h(), 'ACTIVE')).userId;
    valueOf(await accept(other, again.secret));
  });

  test('OD-SEC-H-S1-01: the person who issued an invitation cannot accept it, nothing is written, and the invited person still can', async () => {
    const organizationId = org();
    const issuer = (await userAt(h(), 'ACTIVE')).userId;
    for (const roleKeys of [['contractor_admin'], ['technician']]) {
      const invitation = await invite(issuer, organizationId, roleKeys);
      const own = await accept(issuer, invitation.secret);
      expect(codeOf(own)).toBe('IDENTITY_INVITATION_NOT_VALID');
      expect(own.tables).toEqual([]);
      expect(
        await countOf(
          'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1',
          [issuer],
        ),
      ).toBe(0);
      expect(
        await countOf(
          'SELECT count(*)::text AS n FROM identity.organization_invitations WHERE id = $1 AND status = $2',
          [invitation.id, 'SENT'],
        ),
      ).toBe(1);
      const invited = (await userAt(h(), 'ACTIVE')).userId;
      expect(valueOf(await accept(invited, invitation.secret)).data.status).toBe('ACCEPTED');
    }
  });

  test('OD-SEC-H-S1-01: a member who opens a link they issued is still told that they are already a member', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const invitation = await invite(administrator, organizationId, ['technician']);
    const own = await accept(administrator, invitation.secret);
    expect(codeOf(own)).toBe('IDENTITY_ORGANIZATION_ALREADY_MEMBER');
    expect(own.tables).toEqual([]);
  });

  test('OD-SEC-H-S1-01: an administrator who was removed from the company cannot come back with a link they issued before', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const second = (await userAt(h(), 'ACTIVE')).userId;
    const joined = await invite(administrator, organizationId, ['contractor_admin']);
    valueOf(await accept(second, joined.secret));
    const own = await invite(administrator, organizationId, ['contractor_admin']);
    const [membership] = await one<{ id: string }>(
      'SELECT id FROM identity.organization_memberships WHERE organization_id = $1 AND user_id = $2 AND ended_at IS NULL',
      [organizationId, administrator],
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.removeOrganizationMember(tx, {
          actor: as(second),
          organizationId,
          membershipId: membership?.id ?? '',
        }),
      ),
    );
    // the link itself is still open, so the refusal is about the person who issued it
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_invitations WHERE id = $1 AND status = $2',
        [own.id, 'SENT'],
      ),
    ).toBe(1);
    const refused = await accept(administrator, own.secret);
    expect(codeOf(refused)).toBe('IDENTITY_INVITATION_NOT_VALID');
    expect(refused.tables).toEqual([]);
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL',
        [administrator],
      ),
    ).toBe(0);
  });

  test('account status: a pending, suspended or closed account cannot invite or accept', async () => {
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    const organizationId = org();
    const { secret } = await invite(operator, organizationId, ['technician']);
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    const suspended = await userAt(h(), 'SUSPENDED', operator);
    const closed = await userAt(h(), 'CLOSED');
    for (const account of [pending, suspended, closed]) {
      expect(codeOf(await accept(account.userId, secret))).toBe('IDENTITY_ACCOUNT_RESTRICTED');
      const invited = await h().run((tx) =>
        h().app.commands.inviteToOrganization(tx, {
          actor: as(account.userId),
          organizationId,
          body: { role_keys: ['technician'] },
        }),
      );
      expect(codeOf(invited)).toBe('IDENTITY_ACCOUNT_RESTRICTED');
    }
  });

  test('request validation: unknown role keys, a partner role of the wrong scope, duplicates and extra fields', async () => {
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    const attempt = (body: unknown) =>
      h().run((tx) =>
        h().app.commands.inviteToOrganization(tx, {
          actor: as(operator),
          organizationId: org(),
          body,
        }),
      );
    expect(codeOf(await attempt({ role_keys: ['no_such_role'] }))).toBe('IDENTITY_ROLE_NOT_FOUND');
    expect(codeOf(await attempt({ role_keys: ['homeowner'] }))).toBe(
      'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
    );
    expect(codeOf(await attempt({ role_keys: ['platform_admin'] }))).toBe(
      'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
    );
    for (const body of [
      { role_keys: [] },
      { role_keys: ['technician', 'technician'] },
      { role_keys: 'technician' },
      { role_keys: ['Technician'] },
      { role_keys: ['technician'], email: 'a@b.co' },
      {},
    ]) {
      expect(codeOf(await attempt(body))).toBe('IDENTITY_REQUEST_INVALID');
    }
  });

  test('the database backstops hold against direct SQL', async () => {
    const { organizationId, administrator, accepted } = await organizationWithAdmin();
    const { accepted: tech } = await technicianIn(organizationId, administrator);
    const run = (sql: string, params: readonly (string | null)[] = []) =>
      appRejection(
        db().transaction(async (transaction) => {
          await transaction.query(sql, params);
        }),
      );
    // a membership is never deleted, and an ended membership never reopens
    expect(
      constraintOf(
        await run('DELETE FROM identity.organization_memberships WHERE id = $1', [
          tech.organization_membership_id,
        ]),
      ),
    ).toBe('organization_memberships_lifecycle_check');
    // ending a membership that still has an organization role is refused
    expect(
      constraintOf(
        await run(
          "UPDATE identity.organization_memberships SET ended_at = now() + interval '1 second' WHERE id = $1",
          [tech.organization_membership_id],
        ),
      ),
    ).toBe('organization_memberships_assignment_check');
    // a role with no membership is refused
    const outsider = (await userAt(h(), 'ACTIVE')).userId;
    expect(
      constraintOf(
        await run(
          "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician'",
          [outsider, organizationId],
        ),
      ),
    ).toBe('role_assignments_organization_membership_check');
    // the last administrator is not revoked by direct SQL while the account is not closed
    expect(
      constraintOf(
        await run(
          "UPDATE identity.role_assignments SET revoked_at = now() + interval '1 second' WHERE user_id = $1 AND revoked_at IS NULL AND role_id = (SELECT id FROM identity.roles WHERE key = 'contractor_admin')",
          [administrator],
        ),
      ),
    ).toBe('organization_admin_last_check');
    // the invitation: identity fields fixed, no illegal transition, never deleted, a hash only
    const invitation = await invite(administrator, organizationId, ['technician']);
    expect(
      constraintOf(
        await run(
          "UPDATE identity.organization_invitations SET role_keys = ARRAY['contractor_admin'] WHERE id = $1",
          [invitation.id],
        ),
      ),
    ).toBe('organization_invitations_status_transition_check');
    expect(
      constraintOf(
        await run(
          "UPDATE identity.organization_invitations SET expires_at = expires_at + interval '1 day' WHERE id = $1",
          [invitation.id],
        ),
      ),
    ).toBe('organization_invitations_status_transition_check');
    expect(
      constraintOf(
        await run("UPDATE identity.organization_invitations SET status = 'CREATED' WHERE id = $1", [
          invitation.id,
        ]),
      ),
    ).toBe('organization_invitations_status_transition_check');
    expect(
      constraintOf(
        await run('DELETE FROM identity.organization_invitations WHERE id = $1', [invitation.id]),
      ),
    ).toBe('organization_invitations_status_transition_check');
    expect(
      constraintOf(
        await run(
          "INSERT INTO identity.organization_invitations (organization_id, role_keys, invited_by_user_id, secret_hash, status, expires_at) VALUES ($1, ARRAY['technician'], $2, 'not-a-hash', 'CREATED', now())",
          [organizationId, administrator],
        ),
      ),
    ).toBe('organization_invitations_secret_hash_check');
    expect(accepted.organization_id).toBe(organizationId);
  });

  test('AC-06: the expiry job moves SENT invitations past their expiry to EXPIRED and leaves the rest', async () => {
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    const organizationId = org();
    const due = await invite(operator, organizationId, ['technician']);
    now = new Date(now.getTime() + TEST_LIFETIME_MS / 2);
    const notDue = await invite(operator, organizationId, ['technician']);
    const before = new Date(now.getTime());
    now = new Date(T0.getTime() + TEST_LIFETIME_MS + 1_000);
    const runtime = createCommandRuntime({
      store: IDENTITY_STORE,
      logger: createLogger({
        identity: { service_name: 'x', service_version: 't', environment: 'development' },
        sink: { write: () => undefined },
        level: 'debug',
      }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS, registry: TEST_REGISTRY }),
      clock: () => now,
      systemActors: TEST_SYSTEM_ACTORS,
      organizationInvitationLifetimeMs: TEST_LIFETIME_MS,
    });
    const job = createOrganizationInvitationExpiryJob({
      runtime,
      database: db(),
      settings: { intervalMs: 60_000, runBoundMs: 5_000 },
    });
    const controller = new AbortController();
    const result = await inContext(() =>
      job.run({ signal: controller.signal, boundReached: () => false } as never),
    );
    expect(result.outcome).toBe('succeeded');
    const status = async (id: string) =>
      (
        await one<{ status: string }>(
          'SELECT status FROM identity.organization_invitations WHERE id = $1',
          [id],
        )
      )[0]?.status;
    expect(await status(due.id)).toBe('EXPIRED');
    expect(await status(notDue.id)).toBe('SENT');
    const actorId = systemActorId(ORGANIZATION_INVITATION_EXPIRY_ACTOR_KEY, TEST_REGISTRY);
    const audits = await readAuditEvents(db(), { actorId });
    expect(audits.map((a) => a.action)).toContain('identity.organization_invitation.expire');
    // an expired invitation is refused; an unexpired one is accepted after the job ran
    const member = (await userAt(h(), 'ACTIVE')).userId;
    expect(codeOf(await accept(member, due.secret))).toBe('IDENTITY_INVITATION_NOT_VALID');
    now = before;
    valueOf(await accept(member, notDue.secret));
    now = T0;
  });

  test('the facade offers GetOrganizationMemberships to other domains as organization ids only, with no role key (ADR-0012 R10)', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const second = await organizationWithAdmin();
    const facade = createCustomerIdentityFacade({ database: db() });
    const view = await facade.getOrganizationMemberships(administrator);
    expect(view).toEqual({ userId: administrator, organizationIds: [organizationId] });
    expect(JSON.stringify(view)).not.toMatch(/contractor_admin|technician/);
    expect((await facade.getOrganizationMemberships(second.administrator)).organizationIds).toEqual(
      [second.organizationId],
    );
    // a user with no membership acts for nobody: the empty list
    const nobody = (await userAt(h(), 'ACTIVE')).userId;
    expect((await facade.getOrganizationMemberships(nobody)).organizationIds).toEqual([]);
    // a malformed id is the caller's error, never an empty answer
    await expect(facade.getOrganizationMemberships('not-a-uuid')).rejects.toThrow(TypeError);
  });

  test("GetOrganizationMemberships lists only the user's own active memberships with opaque role keys", async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const second = await organizationWithAdmin();
    const { technician } = await technicianIn(organizationId, administrator);
    const mine = await h().app.queries.getOrganizationMemberships(technician);
    expect(mine.memberships).toEqual([
      expect.objectContaining({ organization_id: organizationId, role_keys: ['technician'] }),
    ]);
    expect(mine.memberships.map((m) => m.organization_id)).not.toContain(second.organizationId);
    expect(
      await h().app.queries.getOrganizationMemberships((await userAt(h(), 'ACTIVE')).userId),
    ).toMatchObject({
      memberships: [],
    });
  });

  test('review: the same person accepting two links of one organization at once is IDENTITY_ORGANIZATION_ALREADY_MEMBER, not a write rejection', async () => {
    const { organizationId, administrator } = await organizationWithAdmin();
    const first = await invite(administrator, organizationId, ['technician']);
    const second = await invite(administrator, organizationId, ['technician']);
    const person = (await userAt(h(), 'ACTIVE')).userId;
    const acceptWith = (secret: string) => (tx: Transaction) =>
      inContext(() =>
        h().app.commands.acceptOrganizationInvitation(tx, {
          actor: as(person),
          body: { token: secret },
        }),
      );
    const [won, lost] = await contend(
      db(),
      acceptWith(first.secret),
      acceptWith(second.secret),
      (sql) => sql.includes('INSERT INTO identity.organization_memberships'),
    );
    expect(won.ok).toBe(true);
    expect(!lost.ok && (lost.error as { code?: string }).code).toBe(
      'IDENTITY_ORGANIZATION_ALREADY_MEMBER',
    );
    expect(
      await countOf(
        'SELECT count(*)::text AS n FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL',
        [person],
      ),
    ).toBe(1);
  });
});
