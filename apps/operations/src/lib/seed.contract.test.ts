import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  OPERATIONS_ENTRY_PERMISSION,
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

  it('is declared with no resource type and granted to platform_admin only, in no household role cell', () => {
    const declared = statements(allSql, 'identity.permissions').filter((s) =>
      s.includes(permission),
    );
    expect(declared).toHaveLength(1);
    expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
    const grants = statements(allSql, 'identity.role_permissions').filter((s) =>
      s.includes(permission),
    );
    expect(grants.length).toBeGreaterThan(0);
    expect(grants.every((s) => s.includes("p.key = 'credential.review.read'"))).toBe(true);
    for (const grant of grants) expect(grant).toContain("r.key = 'platform_admin'");
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(permission);
    }
  });
});

describe('the dispatch screens: permissions and operations (FIX-OPSW-006 D-1, F9)', () => {
  const KEYS = [
    'dispatch.exception.read',
    'dispatch.match',
    'dispatch.escalate',
    'dispatch.assign',
    'work-order.staff-read',
  ];

  it('the navigation key is one of the dispatch keys', () => {
    expect(KEYS).toContain(DISPATCH_EXCEPTION_PERMISSION);
  });

  it.each(KEYS)(
    '%s is declared with no resource type, granted to platform_admin only, and in no household role cell',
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
        // every role named in a grant that carries the key, where the key is granted with that role
        const roles = [...grant.matchAll(/r\.key\s*=\s*'([a-z_]+)'/g)].map((m) => m[1]);
        expect(roles.length, key).toBeGreaterThan(0);
        // the key is granted only within the platform_admin clause of the statement
        const clauses = grant.split(/\bOR\b/);
        for (const clause of clauses.filter((c) => c.includes(permission))) {
          expect(clause, key).toContain("r.key = 'platform_admin'");
        }
      }
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it('the nine operations exist in the contract with the paths and methods the screens call', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const base = '/api/v1/manage';
    const expected: [string, string, string][] = [
      ['listOpenDispatchExceptions', 'get', `${base}/dispatch-exceptions:`],
      ['getMatchCandidates', 'get', `${base}/service-requests/{requestId}/candidates:`],
      [
        'listWorkOrdersForServiceRequestAsStaff',
        'get',
        `${base}/service-requests/{requestId}/work-orders:`,
      ],
      ['startMatching', 'post', `${base}/service-requests/{requestId}/start-matching:`],
      [
        'generateMatchCandidates',
        'post',
        `${base}/service-requests/{requestId}/generate-candidates:`,
      ],
      ['offerJob', 'post', `${base}/service-requests/{requestId}/offer:`],
      ['escalateManualDispatch', 'post', `${base}/service-requests/{requestId}/escalate:`],
      ['assignTechnician', 'post', `${base}/service-requests/{requestId}/assign:`],
      ['takeOverServiceRequest', 'post', `${base}/service-requests/{requestId}/take-over:`],
    ];
    for (const [id, method, path] of expected) {
      const at = contract.indexOf(`  ${path}\n    ${method}:\n      operationId: ${id}\n`);
      expect(at, id).toBeGreaterThan(-1);
    }
  });

  it('each operation states the permission the seed test above covers', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const permissionOf = (id: string): string | undefined => {
      const from = contract.indexOf(`operationId: ${id}\n`);
      const description = contract.slice(from, from + 1500);
      return /Permission ([a-z][a-z.-]*[a-z])/.exec(description)?.[1];
    };
    expect(permissionOf('listOpenDispatchExceptions')).toBe('dispatch.exception.read');
    expect(permissionOf('getMatchCandidates')).toBe('dispatch.exception.read');
    expect(permissionOf('startMatching')).toBe('dispatch.match');
    expect(permissionOf('generateMatchCandidates')).toBe('dispatch.match');
    expect(permissionOf('offerJob')).toBe('dispatch.match');
    expect(permissionOf('escalateManualDispatch')).toBe('dispatch.escalate');
    expect(permissionOf('assignTechnician')).toBe('dispatch.assign');
    expect(permissionOf('takeOverServiceRequest')).toBe('dispatch.assign');
    expect(permissionOf('listWorkOrdersForServiceRequestAsStaff')).toBe('work-order.staff-read');
  });
});
