import { PERMISSION_TABLE } from '@fixora/domain-trust-risk/application';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { apiRoutes } from './routes/index.js';
import { stubApiDomains } from './test-support/domains.js';

/**
 * FIX-RISK-005 AC-15 and the row half of AC-03 (decision D6; ADR-0012 R11, R12, R17; FIX-RISK-002
 * hand-off H-9): every permission a Trust & Risk route authorises has its `identity.permissions` row
 * with its resource type and no recovery mark, landed by the Customer & Identity migration
 * `identity-risk-permissions`; `platform_admin` is linked to each of the ten and no other role to
 * any (no `homeowner`, household-role or `market` link, R9). Listing `platform_admin` for the hold
 * keys decides nothing of FD-14 F-6. FIX-ID-005's composition test over every route then sees these
 * rows ("partly met until FIX-ID-005").
 */
describe('FIX-RISK-005 permission rows (AC-15)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const byCodePoint = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  const keys = (): string[] => PERMISSION_TABLE.map((row) => row.key).sort(byCodePoint);

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('twenty-eight rows (FIX-RISK-008 adds three complaint keys, FIX-RISK-009 four claim keys, FIX-RISK-014 policy.preview, FIX-RISK-011 risk.fraud-signal.read), each with the declared resource type and no recovery mark, owned by trust-risk', async () => {
    const rows = await a().admin.rows<{
      key: string;
      resource_type: string | null;
      recovery_allowed: boolean;
    }>(
      'SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = ANY($1::text[]) ORDER BY key COLLATE "C"',
      [keys()],
    );
    expect(rows).toEqual(
      [...PERMISSION_TABLE]
        .sort((x, y) => byCodePoint(x.key, y.key))
        .map((row) => ({ key: row.key, resource_type: row.resourceType, recovery_allowed: false })),
    );
    expect(rows).toHaveLength(28);
    expect(new Set(PERMISSION_TABLE.map((row) => row.permission.owner))).toEqual(
      new Set(['trust-risk']),
    );
  });

  // founder round 33 (FIX-ID-009 0102): ops_agent also holds the two staff reads of blocks and overrides
  test('platform_admin holds all twenty-eight; ops_agent holds the two block and override reads; no other role holds any', async () => {
    const links = await a().admin.rows<{ role: string; key: string }>(
      `SELECT r.key AS role, p.key AS key FROM identity.role_permissions l
         JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id
       WHERE p.key = ANY($1::text[]) ORDER BY r.key COLLATE "C", p.key COLLATE "C"`,
      [keys()],
    );
    expect(links).toEqual([
      { role: 'ops_agent', key: 'risk.eligibility-block.read' },
      { role: 'ops_agent', key: 'risk.manual-override.read' },
      ...keys().map((key) => ({ role: 'platform_admin', key })),
    ]);
  });

  test('every permission a Trust & Risk route authorises has its row', async () => {
    const routes = apiRoutes(
      { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      { checks: [], checkTimeoutMs: 100, draining: () => false },
      stubApiDomains(),
    );
    const routeKeys = [
      ...new Set(
        routes
          .filter((route) => route.access?.permission.owner === 'trust-risk')
          .map((route) => route.access?.permission.key ?? ''),
      ),
    ].sort(byCodePoint);
    // the visibility checks authorise policy-decision.read and retention-hold.read, both route keys
    // risk.finding.record guards RecordRiskFinding, which has no route (FIX-RISK-006 D-5; A-5), and the
    // risk.eligibility-block.clear guards the bare clear, which has no route (FIX-RISK-012 D-4: the
    // override is the only HTTP path to a clear); FIX-RISK-014 gave the block create, the block read
    // and GetOverrideHistory their routes, so those two are the declared keys no route authorises
    const routeless = new Set(['risk.finding.record', 'risk.eligibility-block.clear']);
    expect(routeKeys).toEqual(keys().filter((key) => !routeless.has(key)));
    const rows = await a().admin.rows<{ key: string }>(
      'SELECT key FROM identity.permissions WHERE key = ANY($1::text[])',
      [routeKeys],
    );
    expect(rows).toHaveLength(routeKeys.length);
  });
});
