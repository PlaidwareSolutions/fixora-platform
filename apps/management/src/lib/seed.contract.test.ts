import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MANAGEMENT_ENTRY_PERMISSION } from './access';

/**
 * Contract tests (FIX-MGMT-001 D2 to D4, the FIX-OPSW-001 AC-08 and AC-11 form): the one permission
 * the shell tests is in the permission seed for `platform_admin` only and in no household role's
 * cells, and the operations it calls are in the contract. The client holds no authority; these tests
 * only keep its presentation rule from drifting away from what the server grants.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const MIGRATIONS = join(ROOT, 'platform', 'database', 'migrations');
const sql = (name: string): string => readFileSync(join(MIGRATIONS, name), 'utf8');
const allSql = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .map(sql)
  .join('\n');

/** The statement of a migration that inserts into `table`, up to its terminating semicolon. */
function statements(text: string, table: string): string[] {
  return text.split(/;\s*\n/).filter((statement) => statement.includes(`INSERT INTO ${table}`));
}

describe('the entry permission and the seed', () => {
  const permission = `'${MANAGEMENT_ENTRY_PERMISSION}'`;

  it('is a declared permission with no resource type, so a platform-scope staff role can hold it', () => {
    const declared = statements(allSql, 'identity.permissions').filter((s) =>
      s.includes(permission),
    );
    expect(declared).toHaveLength(1);
    expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
  });

  it('is granted to the platform_admin role', () => {
    const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );
    expect(grants.length).toBeGreaterThan(0);
    expect(grants.every((s) => s.includes("r.key = 'platform_admin'"))).toBe(true);
  });

  it('is in no household role cell, so a homeowner session never holds it', () => {
    const cells = statements(allSql, 'identity.household_role_permissions');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(cell).not.toContain(permission);
  });

  it('is in no customer-kind role grant', () => {
    // every role-permission statement that names the key selects `platform_admin` only
    const roles = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );
    for (const grant of roles) {
      expect(
        [...grant.matchAll(/r\.key\s*(?:=|IN)\s*\(?\s*'([a-z_]+)'/g)].map((m) => m[1]),
      ).toEqual(['platform_admin']);
    }
  });
});

describe('the entry permission is held by platform_admin alone (FIX-MGMT-001 D2; OD-0012-3, OD-W8-03)', () => {
  it('no role but platform_admin is granted it, so the gate admits platform_admin only', () => {
    const permission = `'${MANAGEMENT_ENTRY_PERMISSION}'`;
    const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );
    // a statement that names other keys and a role selector other than platform_admin would also
    // match the filter: every selector in every such statement must be platform_admin
    for (const grant of grants) {
      expect(
        [...grant.matchAll(/r\.key\s*(?:=|IN)\s*\(?\s*'([a-z_]+)'/g)].map((m) => m[1]),
      ).toEqual(['platform_admin']);
      expect(grant).not.toMatch(/r\.kind|ops_agent|management/);
    }
  });
});

describe('the three operations (FIX-MGMT-001 section 3.3)', () => {
  const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

  it.each([
    ['getCurrentUserContext', 'get', '/api/v1/me:'],
    ['listPolicies', 'get', '/api/v1/manage/policies:'],
    ['confirmRecentSignIn', 'get', '/api/v1/me/recent-sign-in:'],
  ])('%s is a %s of %s in the contract', (id, method, path) => {
    expect(
      contract.indexOf(`  ${path}\n    ${method}:\n      operationId: ${id}\n`),
      id,
    ).toBeGreaterThan(-1);
  });

  it('the second admission read requires the entry permission, so the server refuses whom the gate would not admit', () => {
    const at = contract.indexOf('      operationId: listPolicies\n');
    const description = contract.slice(
      at,
      contract.indexOf('\n', contract.indexOf('description:', at)),
    );
    expect(description).toContain(`Permission ${MANAGEMENT_ENTRY_PERMISSION}`);
  });

  it('the admission reads may answer the two staff refusals the gate maps', () => {
    for (const id of ['listPolicies', 'getCurrentUserContext']) {
      const at = contract.indexOf(`      operationId: ${id}\n`);
      const block = contract.slice(at, contract.indexOf('\n  /api/', at));
      expect(block, id).toContain('- AUTH_MULTI_FACTOR_REQUIRED');
      expect(block, id).toContain('- AUTH_SESSION_TOO_OLD');
    }
  });
});

describe('the markets screen: permissions and operations (FIX-MGMT-002 D-1, D-2)', () => {
  const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

  it.each(['geography.read', 'geography.manage'])(
    '%s is declared with no resource type, granted to platform_admin only, in no household cell',
    (key) => {
      const permission = `'${key}'`;
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
      const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
        s.includes(permission),
      );
      expect(grants.length).toBeGreaterThan(0);
      for (const grant of grants) {
        expect(
          [...grant.matchAll(/r\.key\s*(?:=|IN)\s*\(?\s*'([a-z_]+)'/g)].map((m) => m[1]),
        ).toEqual(['platform_admin']);
      }
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it.each([
    ['listMarkets', 'get', '/api/v1/manage/markets:', 'geography.read'],
    ['updateMarket', 'post', '/api/v1/manage/markets/{marketId}:', 'geography.manage'],
    [
      'renameServiceRegion',
      'post',
      '/api/v1/manage/service-regions/{serviceRegionId}:',
      'geography.manage',
    ],
    [
      'updateServiceRegionCoverage',
      'post',
      '/api/v1/manage/service-regions/{serviceRegionId}/coverage:',
      'geography.manage',
    ],
    [
      'openServiceRegion',
      'post',
      '/api/v1/manage/service-regions/{serviceRegionId}/open:',
      'geography.manage',
    ],
    [
      'closeServiceRegion',
      'post',
      '/api/v1/manage/service-regions/{serviceRegionId}/close:',
      'geography.manage',
    ],
    ['renameCommunity', 'post', '/api/v1/manage/communities/{communityId}:', 'geography.manage'],
  ])('%s is a %s of %s needing %s', (id, method, path, permission) => {
    const at = contract.indexOf(`  ${path}\n    ${method}:\n      operationId: ${id}\n`);
    expect(at, id).toBeGreaterThan(-1);
    const description = contract.slice(
      at,
      contract.indexOf('\n', contract.indexOf('description:', at)),
    );
    expect(description).toContain(`Permission ${permission}`);
  });
});

describe('the trades screen: permission and operations (FIX-MGMT-003 D-1, D-2)', () => {
  const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

  it('trade.manage is declared with no resource type, granted to platform_admin only, in no household cell', () => {
    const permission = "'trade.manage'";
    const declared = statements(allSql, 'identity.permissions').filter((s) =>
      s.includes(permission),
    );
    expect(declared).toHaveLength(1);
    expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
    const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );
    expect(grants.length).toBeGreaterThan(0);
    // 0058 grants several roles in one statement: each `r.key = ... AND p.key IN (...)` clause
    // that names the key must name platform_admin
    for (const grant of grants) {
      const clauses = [
        ...grant.matchAll(/r\.key\s*=\s*'([a-z_]+)'\s*AND\s*p\.key\s*IN\s*\(([^)]*)\)/g),
      ];
      expect(clauses.length).toBeGreaterThan(0);
      expect(clauses.filter((m) => (m[2] ?? '').includes(permission)).map((m) => m[1])).toEqual([
        'platform_admin',
      ]);
    }
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(permission);
    }
  });

  it.each([
    ['listTradesWithSkills', 'get', '/api/v1/manage/trades:'],
    ['createTrade', 'post', '/api/v1/manage/trades:'],
    ['createSkill', 'post', '/api/v1/manage/trades/{tradeId}/skills:'],
    ['retireTrade', 'post', '/api/v1/manage/trades/{tradeId}/retire:'],
    ['retireSkill', 'post', '/api/v1/manage/skills/{skillId}/retire:'],
  ])('%s is a %s of %s needing trade.manage', (id, method, path) => {
    const at = contract.indexOf(`    ${method}:\n      operationId: ${id}\n`);
    expect(at, id).toBeGreaterThan(-1);
    const head = contract.lastIndexOf('\n  /api/', at);
    expect(contract.slice(head + 1, contract.indexOf('\n', head + 1))).toBe(`  ${path}`);
    const description = contract.slice(
      at,
      contract.indexOf('\n', contract.indexOf('description:', at)),
    );
    expect(description).toContain('Permission trade.manage');
  });
});

describe('the policy screens: permissions and operations (FIX-MGMT-004 D-1, D-3)', () => {
  const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

  it.each([
    ['policy-version.create', 'NULL'],
    ['policy-decision.read', "'policy_decision'"],
  ])(
    '%s is declared, granted to platform_admin only, in no household cell',
    (key, resourceType) => {
      const permission = `'${key}'`;
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toContain(`(${permission}, ${resourceType}, false)`);
      const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
        s.includes(permission),
      );
      expect(grants.length).toBeGreaterThan(0);
      for (const grant of grants) {
        expect(
          [...grant.matchAll(/r\.key\s*(?:=|IN)\s*\(?\s*'([a-z_]+)'/g)].map((m) => m[1]),
        ).toEqual(['platform_admin']);
      }
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it.each([
    [
      'listPolicyVersions',
      'get',
      '/api/v1/manage/policies/{policyName}/versions:',
      'policy-version.read',
    ],
    [
      'getPolicyVersion',
      'get',
      '/api/v1/manage/policy-versions/{versionId}:',
      'policy-version.read',
    ],
    [
      'createPolicyVersion',
      'post',
      '/api/v1/manage/policies/{policyName}/versions:',
      'policy-version.create',
    ],
    [
      'getPolicyDecision',
      'get',
      '/api/v1/manage/policy-decisions/{decisionId}:',
      'policy-decision.read',
    ],
  ])('%s is a %s of %s needing %s', (id, method, path, permission) => {
    const at = contract.indexOf(`    ${method}:\n      operationId: ${id}\n`);
    expect(at, id).toBeGreaterThan(-1);
    const head = contract.lastIndexOf('\n  /api/', at);
    expect(contract.slice(head + 1, contract.indexOf('\n', head + 1))).toBe(`  ${path}`);
    const description = contract.slice(
      at,
      contract.indexOf('\n', contract.indexOf('description:', at)),
    );
    expect(description).toContain(`Permission ${permission}`);
  });
});

describe('the partners screen: permissions and operations (FIX-MGMT-009 D-1, D-2)', () => {
  const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

  it.each([
    'ecosystem.partner.read',
    'ecosystem.partner.create',
    'ecosystem.entitlement.change',
    'ecosystem.integration.read',
    'ecosystem.integration.configure',
    'ecosystem.integration.state.change',
    'ecosystem.attention-item.read',
    'ecosystem.attention-item.resolve',
  ])(
    '%s is declared with no resource type, granted to platform_admin only, in no household cell',
    (key) => {
      const permission = `'${key}'`;
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
      const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
        s.includes(permission),
      );
      expect(grants.length).toBeGreaterThan(0);
      for (const grant of grants) {
        const clauses = [
          ...grant.matchAll(/r\.key\s*=\s*'([a-z_]+)'\s*AND\s*p\.key\s*IN\s*\(([^)]*)\)/g),
        ];
        expect(clauses.length).toBeGreaterThan(0);
        expect(clauses.filter((m) => (m[2] ?? '').includes(permission)).map((m) => m[1])).toEqual([
          'platform_admin',
        ]);
      }
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it.each([
    ['listPartners', 'ecosystem.partner.read'],
    ['getPartnerEntitlementsV2', 'ecosystem.partner.read'],
    ['createPartner', 'ecosystem.partner.create'],
    ['grantPartnerEntitlementV2', 'ecosystem.entitlement.change'],
    ['revokePartnerEntitlementV2', 'ecosystem.entitlement.change'],
    ['sendTestDelivery', 'ecosystem.integration.configure'],
    ['listIntegrations', 'ecosystem.integration.read'],
    ['getIntegrationStatus', 'ecosystem.integration.read'],
    ['createIntegration', 'ecosystem.integration.configure'],
    ['configureIntegration', 'ecosystem.integration.configure'],
    ['testIntegration', 'ecosystem.integration.configure'],
    ['registerWebhookEndpoint', 'ecosystem.integration.configure'],
    ['retireWebhookEndpoint', 'ecosystem.integration.configure'],
    ['rotateIntegrationCredential', 'ecosystem.integration.configure'],
    ['activateIntegration', 'ecosystem.integration.state.change'],
    ['degradeIntegration', 'ecosystem.integration.state.change'],
    ['recoverIntegration', 'ecosystem.integration.state.change'],
    ['disableIntegration', 'ecosystem.integration.state.change'],
    ['listAttentionItems', 'ecosystem.attention-item.read'],
    ['resolveAttentionItem', 'ecosystem.attention-item.resolve'],
  ])('%s needs %s, the key its form or read follows', (id, key) => {
    const at = contract.indexOf(`      operationId: ${id}\n`);
    expect(at, id).toBeGreaterThan(-1);
    const description = contract.slice(
      at,
      contract.indexOf('\n', contract.indexOf('description:', at)),
    );
    expect(description).toContain(`Permission ${key}.`);
  });
});
