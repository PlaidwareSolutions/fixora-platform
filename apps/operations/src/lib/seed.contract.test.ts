import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OPERATIONS_ENTRY_PERMISSION } from './access';

/**
 * Contract tests (AC-08, AC-11): the one permission the shell tests is in the permission seed for
 * the staff role and in no household role's cells, and the one operation it calls is in the generated
 * client's table. The client holds no authority; these tests only keep its presentation rule from
 * drifting away from what the server grants.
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

describe('the entry permission and the seed (AC-08)', () => {
  const permission = `'${OPERATIONS_ENTRY_PERMISSION}'`;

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

describe('the one operation (AC-11)', () => {
  it('exists in the contract and is a read of the current user context', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    expect(contract).toMatch(/operationId: getCurrentUserContext/);
    expect(contract).toMatch(/\/api\/v1\/me:\n\s+get:\n\s+operationId: getCurrentUserContext/);
  });
});
