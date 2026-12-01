import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { runWithContext } from '@fixora/platform-observability';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
} from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-009 against a real PostgreSQL (plan decisions D-10 to D-14; founder round 23, OD-W8-04
 * option B): a staff role is changed only by a proposal a second person approves. The proposer and
 * the subject cannot approve; `assignRole` and `revokeRole` refuse a staff role; an approval applies
 * the change with the FIX-ID-002 audit row and event, the approver as actor; a decline applies
 * nothing; the schema repeats the rules. "Nothing written" is the recorded writes of the attempt
 * and the row counts.
 */

describe('FIX-ID-009 a second person for staff role changes', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ) => db().transaction(async (tx) => [...(await tx.query<Row>(text, params as never)).rows]);
  const count = async (text: string, params: readonly unknown[] = []) =>
    Number((await sql<{ n: string }>(text, params))[0]?.n ?? '0');
  const activeStaffAssignments = (userId: string) =>
    count(
      "SELECT count(*)::text AS n FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND a.revoked_at IS NULL AND r.kind = 'staff'",
      [userId],
    );
  const propose = (actor: string, body: unknown) =>
    h().run((tx) => h().app.commands.proposeRoleChange(tx, { actor: as(actor), body }));
  const approve = (actor: string, requestId: string, reason: unknown = 'Second person') =>
    h().run((tx) =>
      h().app.commands.approveRoleChange(tx, {
        actor: as(actor),
        requestId,
        body: reason === null ? {} : { reason },
      }),
    );
  const decline = (actor: string, requestId: string) =>
    h().run((tx) =>
      h().app.commands.declineRoleChange(tx, {
        actor: as(actor),
        requestId,
        body: { reason: 'Not needed' },
      }),
    );
  /** An ACTIVE user holding `platform_admin` (a fixture: the route's authorisation is not under test). */
  const administrator = async (): Promise<string> => {
    const user = await userAt(h(), 'ACTIVE');
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin' RETURNING id",
      [user.userId],
    );
    return user.userId;
  };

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
    harness = createHarness(recordTransactionWrites(database));
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('D-12 (lead ruling M-1): the proposer and the subject of an assignment cannot approve; a second person applies the assignment with its audit row and ROLE_ASSIGNED', async () => {
    const proposer = await administrator();
    const second = await administrator();
    const subject = (await userAt(h(), 'ACTIVE')).userId;
    const proposed = valueOf(
      await propose(proposer, {
        kind: 'assign',
        user_id: subject,
        role_key: 'ops_agent',
        reason: 'Joins operations',
      }),
    );
    expect(proposed.data).toMatchObject({
      kind: 'assign',
      user_id: subject,
      role_key: 'ops_agent',
      scope: { type: 'platform' },
      role_assignment_id: null,
      status: 'PROPOSED',
      proposed_by: proposer,
      decided_by: null,
      version: 1,
    });
    const requestId = proposed.data.role_change_request_id;
    // a proposal grants nothing
    expect(await activeStaffAssignments(subject)).toBe(0);

    for (const who of [proposer, subject]) {
      const refused = await approve(who, requestId);
      expect(codeOf(refused)).toBe('IDENTITY_SECOND_PERSON_REQUIRED');
      expect(refused.tables).toEqual([]);
    }
    expect(await activeStaffAssignments(subject)).toBe(0);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM identity.role_change_requests WHERE id = $1 AND status = 'PROPOSED'",
        [requestId],
      ),
    ).toBe(1);

    const approved = valueOf(await approve(second, requestId, 'Confirmed by a second person'));
    expect(approved.data).toMatchObject({
      status: 'APPROVED',
      decided_by: second,
      proposed_by: proposer,
      version: 2,
    });
    expect(approved.data.role_assignment_id).not.toBeNull();
    expect(await activeStaffAssignments(subject)).toBe(1);

    const audits = [
      ...(await readAuditEvents(db(), { actorId: proposer })),
      ...(await readAuditEvents(db(), { actorId: second })),
    ].filter(
      (entry) =>
        entry.resource_id === requestId || entry.resource_id === approved.data.role_assignment_id,
    );
    // the approval's two rows share one transaction instant, so their order is not defined
    expect(audits.map((entry) => [entry.action, entry.actor_id, entry.reason]).sort()).toEqual(
      [
        ['identity.role_change.propose', proposer, 'Joins operations'],
        ['identity.role_assignment.assign', second, 'Confirmed by a second person'],
        ['identity.role_change.approve', second, 'Confirmed by a second person'],
      ].sort(),
    );
    const events = await readOutboxEvents(db(), {
      aggregateId: approved.data.role_assignment_id ?? '',
    });
    expect(events.map((event) => [event.event_type, event.actor_id])).toEqual([
      ['fixora.customer_identity.role_assigned', second],
    ]);
    // decided once
    expect(codeOf(await approve(second, requestId))).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
  });

  /** The active platform_admin assignment of `userId`. */
  const adminAssignment = async (userId: string): Promise<string> =>
    (
      await sql<{ id: string }>(
        "SELECT a.id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND r.key = 'platform_admin' AND a.revoked_at IS NULL",
        [userId],
      )
    )[0]?.id ?? '';

  test('lead ruling M-1: with two administrators, A proposes revoking B and B may approve it; the proposer never may', async () => {
    const a = await administrator();
    const b = await administrator();
    const assignmentId = await adminAssignment(b);
    const requestId = valueOf(
      await propose(a, { kind: 'revoke', role_assignment_id: assignmentId, reason: 'Leaves' }),
    ).data.role_change_request_id;
    const refused = await approve(a, requestId);
    expect(codeOf(refused)).toBe('IDENTITY_SECOND_PERSON_REQUIRED');
    expect(refused.tables).toEqual([]);
    expect(await activeStaffAssignments(b)).toBe(1);
    // the subject of a revocation may approve it: it only removes their own access
    const approved = valueOf(await approve(b, requestId));
    expect(approved.data).toMatchObject({ kind: 'revoke', status: 'APPROVED', decided_by: b });
    expect(approved.data.role_assignment_id).toBe(assignmentId);
    expect(await activeStaffAssignments(b)).toBe(0);
    const events = await readOutboxEvents(db(), { aggregateId: assignmentId });
    expect(events.map((event) => [event.event_type, event.actor_id])).toEqual([
      ['fixora.customer_identity.role_revoked', b],
    ]);
  });

  test('lead ruling M-1: A proposing to revoke A needs another person; that person applies it', async () => {
    const a = await administrator();
    const b = await administrator();
    const assignmentId = await adminAssignment(a);
    const requestId = valueOf(
      await propose(a, { kind: 'revoke', role_assignment_id: assignmentId, reason: 'Steps down' }),
    ).data.role_change_request_id;
    expect(codeOf(await approve(a, requestId))).toBe('IDENTITY_SECOND_PERSON_REQUIRED');
    expect(await activeStaffAssignments(a)).toBe(1);
    expect(valueOf(await approve(b, requestId)).data).toMatchObject({ status: 'APPROVED' });
    expect(await activeStaffAssignments(a)).toBe(0);
  });

  test('review m-1: the subject may not decline a proposal about them; a proposer may withdraw their own, also about themselves', async () => {
    const a = await administrator();
    const b = await administrator();
    const aboutB = valueOf(
      await propose(a, {
        kind: 'revoke',
        role_assignment_id: await adminAssignment(b),
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const refused = await decline(b, aboutB);
    expect(codeOf(refused)).toBe('IDENTITY_SECOND_PERSON_REQUIRED');
    expect(refused.tables).toEqual([]);
    // a third person may decline it
    const c = await administrator();
    expect(valueOf(await decline(c, aboutB)).data).toMatchObject({
      status: 'DECLINED',
      decided_by: c,
    });
    // A's own proposal about A: A may withdraw it
    const aboutA = valueOf(
      await propose(a, {
        kind: 'revoke',
        role_assignment_id: await adminAssignment(a),
        reason: 'r',
      }),
    ).data.role_change_request_id;
    expect(valueOf(await decline(a, aboutA)).data).toMatchObject({
      status: 'DECLINED',
      decided_by: a,
    });
    expect(await activeStaffAssignments(a)).toBe(1);
  });

  test('review m-2: an approval is refused when the proposer is no longer ACTIVE or no longer holds role-change.propose; the request stays PROPOSED and can be declined', async () => {
    const second = await administrator();
    for (const end of ['revoke', 'suspend'] as const) {
      const proposer = await administrator();
      const subject = (await userAt(h(), 'ACTIVE')).userId;
      const requestId = valueOf(
        await propose(proposer, {
          kind: 'assign',
          user_id: subject,
          role_key: 'ops_agent',
          reason: 'r',
        }),
      ).data.role_change_request_id;
      if (end === 'revoke') {
        await sql(
          'UPDATE identity.role_assignments SET revoked_at = now() WHERE id = $1 RETURNING id',
          [await adminAssignment(proposer)],
        );
      } else {
        const [user] = await sql<{ version: number }>(
          'SELECT version FROM identity.users WHERE id = $1',
          [proposer],
        );
        valueOf(
          await h().run((tx) =>
            h().app.commands.suspendUser(tx, {
              actor: as(second),
              userId: proposer,
              body: { expected_version: user?.version, reason: 'Fixture suspension' },
            }),
          ),
        );
      }
      const refused = await approve(second, requestId);
      expect(codeOf(refused), end).toBe('IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE');
      expect(refused.tables, end).toEqual([]);
      expect(await activeStaffAssignments(subject), end).toBe(0);
      expect(
        await count(
          "SELECT count(*)::text AS n FROM identity.role_change_requests WHERE id = $1 AND status = 'PROPOSED'",
          [requestId],
        ),
        end,
      ).toBe(1);
      expect(valueOf(await decline(second, requestId)).data, end).toMatchObject({
        status: 'DECLINED',
      });
    }
  });

  test('D-14: assignRole and revokeRole refuse a staff role and write nothing; a customer role is unchanged', async () => {
    const operator = await administrator();
    const subject = (await userAt(h(), 'ACTIVE')).userId;
    for (const roleKey of ['platform_admin', 'ops_agent']) {
      const refused = await h().run((tx) =>
        h().app.commands.assignRole(tx, {
          actor: as(operator),
          userId: subject,
          body: { role_key: roleKey, scope: { type: 'platform' }, reason: 'One person' },
        }),
      );
      expect(codeOf(refused)).toBe('IDENTITY_SECOND_PERSON_REQUIRED');
      expect(refused.tables).toEqual([]);
    }
    const [own] = await sql<{ id: string }>(
      "SELECT a.id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND r.key = 'platform_admin'",
      [operator],
    );
    const revoked = await h().run((tx) =>
      h().app.commands.revokeRole(tx, {
        actor: as(operator),
        assignmentId: own?.id ?? '',
        body: { reason: 'One person' },
      }),
    );
    expect(codeOf(revoked)).toBe('IDENTITY_SECOND_PERSON_REQUIRED');
    expect(revoked.tables).toEqual([]);
    expect(await activeStaffAssignments(operator)).toBe(1);
    // the homeowner assignment keeps its one-person path (the registration assigned it; a repeat
    // answers the FIX-ID-003 refusal, not the second-person rule)
    const repeat = await h().run((tx) =>
      h().app.commands.assignRole(tx, {
        actor: as(operator),
        userId: subject,
        body: { role_key: 'homeowner', scope: { type: 'platform' }, reason: 'Repeat' },
      }),
    );
    expect(codeOf(repeat)).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
  });

  test('D-11, D-12: a decline applies nothing; a second open proposal, a customer role, an ended assignment and a missing reason are refused', async () => {
    const proposer = await administrator();
    const subject = (await userAt(h(), 'ACTIVE')).userId;
    const body = { kind: 'assign', user_id: subject, role_key: 'platform_admin', reason: 'r' };
    const requestId = valueOf(await propose(proposer, body)).data.role_change_request_id;
    expect(codeOf(await propose(proposer, body))).toBe('IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED');
    // the proposer may withdraw their own proposal
    const declined = valueOf(await decline(proposer, requestId));
    expect(declined.data).toMatchObject({ status: 'DECLINED', decided_by: proposer });
    expect(await activeStaffAssignments(subject)).toBe(0);
    // the decline writes its own audit row: the decider as actor, with the reason given
    expect(
      (await readAuditEvents(db(), { actorId: proposer }))
        .filter((entry) => entry.resource_id === requestId)
        .map((entry) => [entry.action, entry.actor_id, entry.reason])
        .sort(),
    ).toEqual(
      [
        ['identity.role_change.propose', proposer, 'r'],
        ['identity.role_change.decline', proposer, 'Not needed'],
      ].sort(),
    );
    expect(codeOf(await decline(proposer, requestId))).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    // a declined proposal no longer blocks a new one
    valueOf(await propose(proposer, body));

    expect(codeOf(await propose(proposer, { ...body, role_key: 'homeowner' }))).toBe(
      'IDENTITY_REQUEST_INVALID',
    );
    expect(codeOf(await propose(proposer, { ...body, role_key: 'chief_wizard' }))).toBe(
      'IDENTITY_ROLE_NOT_FOUND',
    );
    expect(
      codeOf(await propose(proposer, { kind: 'assign', user_id: subject, role_key: 'ops_agent' })),
    ).toBe('IDENTITY_REASON_REQUIRED');
    expect(codeOf(await propose(proposer, { ...body, kind: 'promote' }))).toBe(
      'IDENTITY_REQUEST_INVALID',
    );
    const [ended] = await sql<{ id: string }>(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent' RETURNING id",
      [subject],
    );
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE id = $1 RETURNING id',
      [ended?.id],
    );
    expect(
      codeOf(
        await propose(proposer, { kind: 'revoke', role_assignment_id: ended?.id, reason: 'r' }),
      ),
    ).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    // a revocation of a customer role is assignRole's path, not a proposal
    const [customer] = await sql<{ id: string }>(
      "SELECT a.id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND r.key = 'homeowner'",
      [subject],
    );
    expect(
      codeOf(
        await propose(proposer, { kind: 'revoke', role_assignment_id: customer?.id, reason: 'r' }),
      ),
    ).toBe('IDENTITY_REQUEST_INVALID');
    // an approval needs a reason
    const open = valueOf(
      await propose(proposer, {
        kind: 'assign',
        user_id: subject,
        role_key: 'ops_agent',
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const second = await administrator();
    expect(codeOf(await approve(second, open, null))).toBe('IDENTITY_REASON_REQUIRED');
    expect(codeOf(await approve(second, '00000000-0000-4000-8000-000000000000'))).toBe(
      'IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND',
    );
  });

  test('D-11: the schema refuses an approval by the proposer, a second decision, a changed identity column and a delete', async () => {
    const proposer = await administrator();
    const subject = (await userAt(h(), 'ACTIVE')).userId;
    const requestId = valueOf(
      await propose(proposer, {
        kind: 'assign',
        user_id: subject,
        role_key: 'ops_agent',
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const [assignment] = await sql<{ id: string }>(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent' RETURNING id",
      [subject],
    );
    const attempt = (text: string, params: readonly unknown[]) => appRejection(sql(text, params));
    expect(
      constraintOf(
        await attempt(
          "UPDATE identity.role_change_requests SET status = 'APPROVED', decided_by = proposed_by, decided_at = now(), role_assignment_id = $2, version = 2 WHERE id = $1",
          [requestId, assignment?.id],
        ),
      ),
    ).toBe('role_change_requests_second_person_check');
    expect(
      constraintOf(
        await attempt('UPDATE identity.role_change_requests SET user_id = $2 WHERE id = $1', [
          requestId,
          proposer,
        ]),
      ),
    ).toBe('role_change_requests_identity_fixed');
    expect(
      constraintOf(
        await attempt('DELETE FROM identity.role_change_requests WHERE id = $1', [requestId]),
      ),
    ).toBe('role_change_requests_no_delete');
    valueOf(await decline(proposer, requestId));
    expect(
      constraintOf(
        await attempt(
          "UPDATE identity.role_change_requests SET status = 'PROPOSED', decided_by = NULL, decided_at = NULL, version = version + 1 WHERE id = $1",
          [requestId],
        ),
      ),
    ).toBe('role_change_requests_decided_once');
  });

  test('review round N-1: the schema refuses an approved assignment decided by its subject', async () => {
    const proposer = await administrator();
    const subject = (await userAt(h(), 'ACTIVE')).userId;
    const requestId = valueOf(
      await propose(proposer, {
        kind: 'assign',
        user_id: subject,
        role_key: 'ops_agent',
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const [assignment] = await sql<{ id: string }>(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent' RETURNING id",
      [subject],
    );
    expect(
      constraintOf(
        await appRejection(
          sql(
            "UPDATE identity.role_change_requests SET status = 'APPROVED', decided_by = user_id, decided_at = now(), role_assignment_id = $2, version = 2 WHERE id = $1",
            [requestId, assignment?.id],
          ),
        ),
      ),
    ).toBe('role_change_requests_assignment_subject_check');
  });

  test('review round m-B: a proposer holding role-change.propose only through a non-staff role is ineligible', async () => {
    const second = await administrator();
    const proposer = await administrator();
    const subject = (await userAt(h(), 'ACTIVE')).userId;
    const requestId = valueOf(
      await propose(proposer, {
        kind: 'assign',
        user_id: subject,
        role_key: 'ops_agent',
        reason: 'r',
      }),
    ).data.role_change_request_id;
    // test-only: the proposer keeps the permission only through a customer role
    await sql(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('fixture_customer_proposer', 'customer', 'platform') RETURNING id",
    );
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r, identity.permissions p WHERE r.key = 'fixture_customer_proposer' AND p.key = 'role-change.propose' RETURNING role_id",
    );
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'fixture_customer_proposer' RETURNING id",
      [proposer],
    );
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE id = $1 RETURNING id',
      [await adminAssignment(proposer)],
    );
    const refused = await approve(second, requestId);
    expect(codeOf(refused)).toBe('IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE');
    expect(refused.tables).toEqual([]);
  });

  test('review round m-A: two administrators approving the revocation of each other at once leave one administrator', async () => {
    const a = await administrator();
    const b = await administrator();
    const revokeB = valueOf(
      await propose(a, {
        kind: 'revoke',
        role_assignment_id: await adminAssignment(b),
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const revokeA = valueOf(
      await propose(b, {
        kind: 'revoke',
        role_assignment_id: await adminAssignment(a),
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const approveIn = (actor: string, requestId: string, hold?: Promise<void>, done?: () => void) =>
      runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, () =>
        db().transaction(async (tx) => {
          const result = await h().app.commands.approveRoleChange(tx, {
            actor: as(actor),
            requestId,
            body: { reason: 'Race' },
          });
          done?.();
          await hold;
          return result;
        }),
      );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstDone: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      firstDone = resolve;
    });
    // B approves A's proposal to revoke B and holds its transaction open
    const first = approveIn(b, revokeB, gate, firstDone);
    await reached;
    // meanwhile A approves B's proposal to revoke A; unfixed, it completes before the release
    const second = approveIn(a, revokeA);
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    const [one, two] = await Promise.allSettled([first, second]);
    expect(one.status).toBe('fulfilled');
    expect(two.status).toBe('rejected');
    expect((two.status === 'rejected' ? (two.reason as { code?: string }) : {}).code).toBe(
      'IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE',
    );
    expect((await activeStaffAssignments(a)) + (await activeStaffAssignments(b))).toBe(1);
  });

  // last: it ends every other staff assignment of the suite's database
  test('review round m-A: a revocation that would leave no ACTIVE holder of role-change.decide is refused', async () => {
    await sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE revoked_at IS NULL AND role_id IN (SELECT id FROM identity.roles WHERE kind = 'staff') RETURNING id",
    );
    const last = await administrator();
    // a test-only staff role that may propose but not decide
    await sql(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('fixture_proposer_only', 'staff', 'platform') RETURNING id",
    );
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r, identity.permissions p WHERE r.key = 'fixture_proposer_only' AND p.key = 'role-change.propose' RETURNING role_id",
    );
    const proposer = (await userAt(h(), 'ACTIVE')).userId;
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'fixture_proposer_only' RETURNING id",
      [proposer],
    );
    const requestId = valueOf(
      await propose(proposer, {
        kind: 'revoke',
        role_assignment_id: await adminAssignment(last),
        reason: 'r',
      }),
    ).data.role_change_request_id;
    const refused = await approve(last, requestId);
    expect(codeOf(refused)).toBe('IDENTITY_LAST_ROLE_CHANGE_DECIDER');
    expect(refused.tables).toEqual([]);
    expect(await activeStaffAssignments(last)).toBe(1);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM identity.role_change_requests WHERE id = $1 AND status = 'PROPOSED'",
        [requestId],
      ),
    ).toBe(1);
  });
});
