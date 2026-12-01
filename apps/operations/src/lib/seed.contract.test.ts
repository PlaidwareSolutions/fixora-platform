import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  OPERATIONS_ENTRY_PERMISSIONS,
} from './access';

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

/** The roles the seed declares, by key, with their kind (`customer`, `staff`, `partner`). */
const ROLE_KINDS: ReadonlyMap<string, string> = new Map(
  statements(allSql, 'identity.roles').flatMap((s) =>
    [...s.matchAll(/\(\s*'([a-z_]+)',\s*'([a-z]+)'/g)].map(
      (m) => [m[1] ?? '', m[2] ?? ''] as const,
    ),
  ),
);

/** The role keys a role-permission statement selects (`r.key = '...'` or `r.key IN (...)`). */
function rolesOf(grant: string): string[] {
  const single = [...grant.matchAll(/r\.key\s*=\s*'([a-z_]+)'/g)].map((m) => m[1] ?? '');
  const lists = [...grant.matchAll(/r\.key\s+IN\s*\(([^)]*)\)/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((k) => k[1] ?? ''),
  );
  return [...single, ...lists];
}

describe('the entry permissions and the seed (AC-08; founder round 32)', () => {
  it('are exactly the two surface keys, either of which admits', () => {
    expect([...OPERATIONS_ENTRY_PERMISSIONS]).toEqual([
      DIAGNOSIS_REVIEW_PERMISSION,
      CREDENTIAL_REVIEW_PERMISSION,
    ]);
  });

  it('reads the role kinds of the seed', () => {
    expect(ROLE_KINDS.get('platform_admin')).toBe('staff');
    expect(ROLE_KINDS.get('homeowner')).toBe('customer');
  });

  describe.each([...OPERATIONS_ENTRY_PERMISSIONS])('%s', (key) => {
    const permission = `'${key}'`;
    const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );

    it('is a declared permission with no resource type, so a platform-scope staff role can hold it', () => {
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
    });

    it('is granted to the platform_admin role', () => {
      expect(grants.length).toBeGreaterThan(0);
      expect(grants.some((s) => rolesOf(s).includes('platform_admin'))).toBe(true);
    });

    it('is granted to staff-kind roles only, never a customer or partner role', () => {
      for (const grant of grants) {
        const roles = rolesOf(grant);
        expect(roles.length, grant).toBeGreaterThan(0);
        for (const role of roles) expect(ROLE_KINDS.get(role), role).toBe('staff');
      }
    });

    it('is in no household role cell, so a homeowner session never holds it', () => {
      const cells = statements(allSql, 'identity.household_role_permissions');
      expect(cells.length).toBeGreaterThan(0);
      for (const cell of cells) expect(cell).not.toContain(permission);
    });
  });
});

describe('the one operation (AC-11)', () => {
  it('exists in the contract and is a read of the current user context', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    expect(contract).toMatch(/operationId: getCurrentUserContext/);
    expect(contract).toMatch(/\/api\/v1\/me:\n\s+get:\n\s+operationId: getCurrentUserContext/);
  });
});

describe('the review screens: permissions and operations (FIX-OPSW-005 M-12, AC-17)', () => {
  it.each(['diagnostic.review.read', 'diagnostic.review.complete', 'diagnostic.evidence.read'])(
    '%s is granted to platform_admin only and is in no household role cell',
    (key) => {
      const permission = `'${key}'`;
      const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
        s.includes(permission),
      );
      expect(grants.length).toBeGreaterThan(0);
      expect(grants.every((s) => s.includes("r.key = 'platform_admin'"))).toBe(true);
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it('the eight operations exist in the contract with the paths and methods the screens call', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const expected: [string, string, string][] = [
      ['listHumanReviewQueue', 'get', '/api/v1/manage/diagnostic-reviews:'],
      ['listHeldCases', 'get', '/api/v1/manage/diagnostics/held:'],
      ['getDiagnosticEvidence', 'get', '/api/v1/manage/diagnostics/{diagnosticId}/evidence:'],
      [
        'routeHeldCaseToReview',
        'post',
        '/api/v1/manage/diagnostics/{diagnosticId}/route-to-review:',
      ],
      ['startHumanReview', 'post', '/api/v1/manage/diagnostic-reviews/{reviewId}/start:'],
      ['completeHumanReview', 'post', '/api/v1/manage/diagnostic-reviews/{reviewId}/complete:'],
      [
        'closeWithSafetyGuidance',
        'post',
        '/api/v1/manage/diagnostic-reviews/{reviewId}/close-with-safety-guidance:',
      ],
      [
        'concludeHeldCaseWithResult',
        'post',
        '/api/v1/manage/diagnostic-reviews/{reviewId}/conclude-with-result:',
      ],
    ];
    for (const [id, method, path] of expected) {
      const at = contract.indexOf(`  ${path}\n    ${method}:\n      operationId: ${id}\n`);
      expect(at, id).toBeGreaterThan(-1);
    }
  });

  it('the queue entry carries the three fields of amendment A-40, all required', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const entry = contract.slice(contract.indexOf('    HumanReviewQueueEntry:'));
    const required = entry.slice(0, entry.indexOf('      properties:'));
    for (const field of [
      'reviewer_user_id',
      'safety_escalation_recorded',
      'evidence_returns_used',
    ]) {
      expect(required).toContain(`        - ${field}`);
    }
  });
});

describe('the credential review screens: the navigation key (FIX-OPSW-007 D-1)', () => {
  const permission = `'${CREDENTIAL_REVIEW_PERMISSION}'`;

  // founder round 32 (FIX-SUP-007 hand-off H-1, built by FIX-ID-009's 0102): ops_agent holds it too
  it('is declared with no resource type and granted to platform_admin and ops_agent only, in no household role cell', () => {
    const declared = statements(allSql, 'identity.permissions').filter((s) =>
      s.includes(permission),
    );
    expect(declared).toHaveLength(1);
    expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
    const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );
    expect(grants.length).toBeGreaterThan(0);
    const admin = grants.filter((s) => s.includes("r.key = 'platform_admin'"));
    expect(admin.length).toBeGreaterThan(0);
    expect(admin.every((s) => s.includes("p.key = 'credential.review.read'"))).toBe(true);
    expect(grants.filter((s) => s.includes("r.key = 'ops_agent'"))).toHaveLength(1);
    for (const grant of grants) {
      expect(
        grant.includes("r.key = 'platform_admin'") || grant.includes("r.key = 'ops_agent'"),
      ).toBe(true);
    }
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(permission);
    }
  });
});
