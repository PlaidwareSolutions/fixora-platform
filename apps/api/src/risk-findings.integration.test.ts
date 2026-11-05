import { randomUUID } from 'node:crypto';

import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import {
  adminUser,
  auditRows,
  counts,
  fixturePolicies,
  platformAuthorizer,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-006 AC-04 over the real pipeline, PostgreSQL and Customer & Identity `Authorizer`
 * (decision D-10): `GET /api/v1/manage/risk-findings` is 401 for an anonymous caller, 403 for a
 * signed-in caller without `risk.finding.read` (a homeowner, a caller holding only
 * `risk.finding.record`, an identity whose provider claims `platform_admin`) with no row written
 * anywhere the matrix watches, and 200 for a `platform_admin`, whose read writes exactly one audit
 * row holding a count. The response carries the closed fields of a finding and no case content.
 * The migration grants both keys to `platform_admin` only.
 */

const PATH = '/api/v1/manage/risk-findings';

async function assignPlatform(api: IdentityApi, userId: string): Promise<void> {
  const [role] = await api.admin.rows<{ id: string }>(
    "SELECT r.id FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'risk.finding.read' AND r.kind = 'staff' AND r.scope_type = 'platform'",
  );
  if (role === undefined) throw new Error('no platform role holds risk.finding.read');
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
    [userId, role.id],
  );
}

describe('FIX-RISK-006 risk queue route (AC-04)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let reviewer: Principal;
  let reviewerId = '';
  let homeowner: Principal;
  let claimsOnly: Principal;
  let recordOnly: Principal;
  const seeded: { id: string; caseId: string }[] = [];

  beforeAll(async () => {
    api = await startIdentityApi({ declared: fixturePolicies(1).declared, environment: 'staging' });
    const first = await adminUser(a());
    reviewer = first.principal;
    reviewerId = first.userId;
    homeowner = (await adminUser(a())).principal;
    claimsOnly = (await adminUser(a())).principal;
    recordOnly = (await adminUser(a())).principal;
    await assignPlatform(a(), reviewerId);
    a().authorizer.useReal();
    // two findings, recorded through the same command the consumer calls
    for (let i = 0; i < 2; i += 1) {
      const caseId = randomUUID();
      const { finding } = await runWithContext(
        { request_id: `req-${randomUUID()}`, correlation_id: randomUUID() },
        () =>
          a().database.transaction((tx) =>
            a().risk.commands.recordRiskFinding(tx, {
              subject: { type: 'diagnostic_case', id: caseId },
              kind: 'SAFETY_ESCALATION',
              operationId: randomUUID(),
              actor: { type: 'user', id: reviewerId },
            }),
          ),
      );
      seeded.push({ id: finding.id, caseId });
    }
  });

  afterAll(async () => {
    await api?.close();
  });

  const read = (principal?: Principal) =>
    a().call({
      operationId: 'listRiskQueue',
      method: 'GET',
      path: PATH,
      ...(principal === undefined ? {} : { principal }),
    });

  test('the migration grants both keys to the platform staff role and to no other role', async () => {
    const holders = await a().admin.rows<{ role: string; key: string }>(
      "SELECT r.key AS role, p.key FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key IN ('risk.finding.read', 'risk.finding.record') ORDER BY r.key, p.key",
    );
    expect(holders).toEqual([
      { role: 'platform_admin', key: 'risk.finding.read' },
      { role: 'platform_admin', key: 'risk.finding.record' },
    ]);
    const household = await a().admin.rows(
      "SELECT 1 FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE p.key IN ('risk.finding.read', 'risk.finding.record')",
    );
    expect(household).toEqual([]);
    const types = await a().admin.rows<{ key: string; resource_type: string | null }>(
      "SELECT key, resource_type FROM identity.permissions WHERE key IN ('risk.finding.read', 'risk.finding.record') ORDER BY key",
    );
    expect(types).toEqual([
      { key: 'risk.finding.read', resource_type: null },
      { key: 'risk.finding.record', resource_type: null },
    ]);
  });

  test('anonymous is 401 and nothing is written', async () => {
    const before = await counts(a());
    const result = await read();
    expect([result.status, result.code]).toEqual([401, 'AUTH_REQUIRED']);
    expect(await counts(a())).toEqual(before);
  });

  test('a homeowner and an identity with only a provider claim are 403 and nothing is written', async () => {
    for (const principal of [homeowner, claimsOnly]) {
      const before = await counts(a());
      const result = await read(principal);
      expect([result.status, result.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(await counts(a())).toEqual(before);
    }
  });

  test('a caller holding risk.finding.record without risk.finding.read is 403 on the read and nothing is written', async () => {
    a().authorizer.use(
      platformAuthorizer([{ principal: recordOnly, keys: ['risk.finding.record'] }]),
    );
    const before = await counts(a());
    const result = await read(recordOnly);
    expect([result.status, result.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await counts(a())).toEqual(before);
    a().authorizer.useReal();
  });

  test('a platform_admin reads the queue in snake_case with no case content, and the read is audited with a count', async () => {
    const before = (await auditRows(a(), 'risk-findings')).length;
    const result = await read(reviewer);
    expect(result.status).toBe(200);
    const data = result.data as {
      findings: Record<string, unknown>[];
      truncated: boolean;
    };
    expect(data.truncated).toBe(false);
    const mine = data.findings.filter((f) => seeded.some((s) => s.id === f.finding_id));
    expect(mine.map((f) => f.finding_id)).toEqual(seeded.map((s) => s.id));
    expect(mine[0]).toMatchObject({
      subject: { type: 'diagnostic_case', id: seeded[0]?.caseId },
      kind: 'SAFETY_ESCALATION',
      severity: 'unclassified',
      policy_version_id: null,
      status: 'OPEN',
      source_event_id: null,
      version: 1,
    });
    expect(Object.keys(mine[0] ?? {}).sort()).toEqual([
      'created_at',
      'finding_id',
      'kind',
      'policy_version_id',
      'severity',
      'source_event_id',
      'status',
      'subject',
      'version',
    ]);
    const rows = await auditRows(a(), 'risk-findings');
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({
      actor_type: 'user',
      actor_id: reviewerId,
      action: 'risk.finding.read',
      resource_type: 'risk_queue',
      after_summary: { count: data.findings.length, truncated: false },
    });
    expect(JSON.stringify(rows.at(-1))).not.toContain(seeded[0]?.caseId ?? 'unreachable');
  });

  test('the recorded findings left their own audit rows and events under the reviewer', async () => {
    for (const { id } of seeded) {
      const rows = await auditRows(a(), id);
      expect(rows.map((row) => row.action)).toEqual(['risk.finding.record']);
      const events = await a().admin.rows<{ event_type: string }>(
        'SELECT event_type FROM platform.outbox_events WHERE aggregate_id = $1',
        [id],
      );
      expect(events).toEqual([{ event_type: 'fixora.trust_risk.risk_finding_created' }]);
    }
  });
});
