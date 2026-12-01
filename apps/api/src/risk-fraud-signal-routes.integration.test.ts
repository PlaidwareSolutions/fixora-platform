import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-RISK-011 decision D-9 over the real pipeline, PostgreSQL and the real Customer & Identity
 * `Authorizer` with the migrated seed (0106): acceptance "Reads are staff-only and audited with a
 * count". `GET /api/v1/manage/fraud-signals?work_order_id=` answers a platform administrator 200 with
 * the work order's signals and writes one audit row `risk.fraud-signal.read` with the count; anonymous
 * is 401 and a person without the key (a homeowner) is 403 with no audit row; a malformed query is
 * 400. Only platform_admin holds the key (ops_agent, customer and household roles do not).
 */

const PATH = '/api/v1/manage/fraud-signals';
const ACTOR_ID = '0a5d412b-b917-448a-9bf9-72d172c24801';

describe('FIX-RISK-011 the fraud signal staff read', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let staff: Principal;
  let staffId = '';
  let homeowner: Principal;
  let homeownerId = '';
  const workOrderId = randomUUID();
  const signalIds: string[] = [];

  const read = (principal: Principal | undefined, query: string) =>
    a().call({
      operationId: 'getFraudSignals',
      method: 'GET',
      path: `${PATH}${query}`,
      ...(principal === undefined ? {} : { principal }),
    });
  const readAudit = (actorId: string) =>
    a().admin.rows<{ resource_type: string; resource_id: string; after_summary: unknown }>(
      "SELECT resource_type, resource_id, after_summary FROM platform.audit_events WHERE action = 'risk.fraud-signal.read' AND actor_id = $1 ORDER BY occurred_at, audit_id",
      [actorId],
    );

  /** One recorded fact and its signal, as RiskSignalEvaluation stores them. */
  async function seedSignal(kind: 'AUTHORIZATION_FAILED' | 'CAPTURE_DECLINED', at: string) {
    const eventId = randomUUID();
    const paymentId = randomUUID();
    const eventType =
      kind === 'AUTHORIZATION_FAILED'
        ? 'fixora.commerce.payment_authorization_failed'
        : 'fixora.commerce.payment_capture_failed';
    await a().admin.rows(
      "INSERT INTO risk.payment_facts (kind, work_order_id, payment_id, source_event_id, source_event_type, occurred_at, recorded_by_actor_type, recorded_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, 'system', $7) RETURNING id",
      [kind, workOrderId, paymentId, eventId, eventType, at, ACTOR_ID],
    );
    const [row] = await a().admin.rows<{ id: string }>(
      "INSERT INTO risk.fraud_signals (kind, work_order_id, payment_id, source_event_id, source_fact_kind, detected_at, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, $3, $4, $1, $5, 'system', $6) RETURNING id",
      [kind, workOrderId, paymentId, eventId, at, ACTOR_ID],
    );
    signalIds.push(row?.id ?? '');
  }

  beforeAll(async () => {
    api = await startIdentityApi({ environment: 'staging' });
    const admin = await activeUser(a());
    staff = admin.principal;
    staffId = admin.userId;
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin' AND kind = 'staff' RETURNING id",
      [staffId],
    );
    const person = await activeUser(a());
    homeowner = person.principal;
    homeownerId = person.userId;
    await seedSignal('AUTHORIZATION_FAILED', '2026-12-01T10:00:00.000Z');
    await seedSignal('CAPTURE_DECLINED', '2026-12-01T11:00:00.000Z');
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('the migration grants the key to platform_admin only, bound to no resource type', async () => {
    expect(
      await a().admin.rows(
        "SELECT r.key AS role, p.key FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'risk.fraud-signal.read' ORDER BY r.key",
      ),
    ).toEqual([{ role: 'platform_admin', key: 'risk.fraud-signal.read' }]);
    expect(
      await a().admin.rows(
        "SELECT 1 FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE p.key = 'risk.fraud-signal.read'",
      ),
    ).toEqual([]);
    expect(
      await a().admin.rows(
        "SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = 'risk.fraud-signal.read'",
      ),
    ).toEqual([{ key: 'risk.fraud-signal.read', resource_type: null, recovery_allowed: false }]);
  });

  test('a platform administrator reads the signals newest first; the read is audited with the count', async () => {
    const answer = await read(staff, `?work_order_id=${workOrderId}`);
    expect(answer.status).toBe(200);
    expect(answer.data).toMatchObject({ truncated: false });
    const signals = answer.data.signals as { fraud_signal_id: string; kind: string }[];
    expect(signals.map((s) => [s.fraud_signal_id, s.kind])).toEqual([
      [signalIds[1], 'CAPTURE_DECLINED'],
      [signalIds[0], 'AUTHORIZATION_FAILED'],
    ]);
    expect(JSON.stringify(answer.data)).not.toContain(ACTOR_ID);
    const otherOrder = randomUUID();
    const empty = await read(staff, `?work_order_id=${otherOrder}`);
    expect([empty.status, empty.data]).toEqual([200, { signals: [], truncated: false }]);
    const audit = await readAudit(staffId);
    expect(audit).toEqual([
      {
        resource_type: 'work_order',
        resource_id: workOrderId,
        after_summary: { count: 2, truncated: false },
      },
      {
        resource_type: 'work_order',
        resource_id: otherOrder,
        after_summary: { count: 0, truncated: false },
      },
    ]);
  });

  test('anonymous is 401 and a homeowner 403, with no audit row', async () => {
    const anonymous = await read(undefined, `?work_order_id=${workOrderId}`);
    expect([anonymous.status, anonymous.code]).toEqual([401, 'AUTH_REQUIRED']);
    const refused = await read(homeowner, `?work_order_id=${workOrderId}`);
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await readAudit(homeownerId)).toEqual([]);
  });

  test('a missing, repeated or malformed work order, or another parameter, is 400', async () => {
    const before = (await readAudit(staffId)).length;
    for (const query of [
      '',
      '?work_order_id=not-a-uuid',
      `?work_order_id=${workOrderId}&work_order_id=${randomUUID()}`,
      `?work_order_id=${workOrderId}&kind=CAPTURE_DECLINED`,
    ]) {
      const answer = await read(staff, query);
      expect([answer.status, answer.code], query).toEqual([400, 'RISK_REQUEST_INVALID']);
    }
    expect(await readAudit(staffId)).toHaveLength(before);
  });
});
