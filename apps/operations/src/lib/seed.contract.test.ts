import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  AUDIT_EVENT_READ_PERMISSION,
  CLAIM_DECIDE_PERMISSION,
  CLAIM_OPEN_PERMISSION,
  CLAIM_PROGRESS_PERMISSION,
  CLAIM_READ_PERMISSION,
  COMPLAINT_ADVANCE_PERMISSION,
  COMPLAINT_OPEN_PERMISSION,
  COMPLAINT_READ_PERMISSION,
  INCIDENT_OPEN_PERMISSION,
  INCIDENT_READ_PERMISSION,
  PAYMENT_STAFF_READ_PERMISSION,
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  JOB_FAILURE_READ_PERMISSION,
  OPERATIONS_ENTRY_PERMISSIONS,
  OPS_CASE_ASSIGN_PERMISSION,
  OPS_CASE_CLOSE_PERMISSION,
  OPS_CASE_ESCALATE_PERMISSION,
  OPS_CASE_NOTE_PERMISSION,
  OPS_CASE_READ_PERMISSION,
  OPS_CASE_RESOLVE_PERMISSION,
  OPS_QUEUE_PERMISSION,
  SERVICE_EXCEPTION_PERMISSIONS,
  STAFF_USER_READ_PERMISSION,
  WORK_ORDER_STAFF_READ_PERMISSION,
} from './access';
import { ACTION_KEY as PAYMENT_ACTION_KEY } from './payments/offer';
import { PICKER_ROLE_KEYS } from './cases/case-api';
import {
  DISPATCH_CASE_KIND,
  DISPATCH_CASE_SUBJECT,
  OPS_CASE_CREATE_PERMISSION,
} from './dispatch/case-link';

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

  it('the nine operations exist in the contract with the paths and methods the screens call', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const expected: [string, string, string][] = [
      ['listHumanReviewQueue', 'get', '/api/v1/manage/diagnostic-reviews:'],
      ['listHeldCases', 'get', '/api/v1/manage/diagnostics/held:'],
      ['getDiagnosticEvidence', 'get', '/api/v1/manage/diagnostics/{diagnosticId}/evidence:'],
      ['getSafetyAnswers', 'get', '/api/v1/manage/diagnostics/{diagnosticId}/safety-answers:'],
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
    // OD-W8-03 B, built by FIX-ID-009's 0102: ops_agent holds the four dispatch keys, not work-order.staff-read
    '%s is declared with no resource type, granted to platform_admin (and the dispatch keys to ops_agent) only, and in no household role cell',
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
      const agentGrants = grants.filter((s) => s.includes("r.key = 'ops_agent'"));
      expect(agentGrants, key).toHaveLength(key === 'work-order.staff-read' ? 0 : 1);
      // the ops_agent statement names that role and no other (review of train 4)
      for (const grant of agentGrants) expect(rolesOf(grant), key).toEqual(['ops_agent']);
      for (const grant of grants.filter((s) => !agentGrants.includes(s))) {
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

  it('the operations exist in the contract with the paths and methods the screens call', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const base = '/api/v1/manage';
    const expected: [string, string, string][] = [
      ['listOpenDispatchExceptions', 'get', `${base}/dispatch-exceptions:`],
      ['getDispatchRequest', 'get', `${base}/service-requests/{requestId}:`],
      ['getMatchCandidates', 'get', `${base}/service-requests/{requestId}/candidates:`],
      ['listTechniciansForRequest', 'get', `${base}/service-requests/{requestId}/technicians:`],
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
      ['askHomeowner', 'post', `${base}/service-requests/{requestId}/homeowner-question:`],
      [
        'recordHomeownerContact',
        'post',
        `${base}/service-requests/{requestId}/homeowner-contacts:`,
      ],
      [
        'closeServiceRequestBeforeWork',
        'post',
        `${base}/service-requests/{requestId}/close-before-work:`,
      ],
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
    expect(permissionOf('getDispatchRequest')).toBe('dispatch.exception.read');
    expect(permissionOf('getMatchCandidates')).toBe('dispatch.exception.read');
    expect(permissionOf('startMatching')).toBe('dispatch.match');
    expect(permissionOf('generateMatchCandidates')).toBe('dispatch.match');
    expect(permissionOf('offerJob')).toBe('dispatch.match');
    expect(permissionOf('escalateManualDispatch')).toBe('dispatch.escalate');
    expect(permissionOf('assignTechnician')).toBe('dispatch.assign');
    expect(permissionOf('listTechniciansForRequest')).toBe('dispatch.assign');
    expect(permissionOf('takeOverServiceRequest')).toBe('dispatch.assign');
    expect(permissionOf('askHomeowner')).toBe('dispatch.assign');
    expect(permissionOf('recordHomeownerContact')).toBe('dispatch.assign');
    expect(permissionOf('closeServiceRequestBeforeWork')).toBe('dispatch.assign');
    expect(permissionOf('listWorkOrdersForServiceRequestAsStaff')).toBe('work-order.staff-read');
  });
});

describe('the queue screens: permissions and operations (FIX-OPSW-002 D-5, D-8)', () => {
  it.each([OPS_QUEUE_PERMISSION, OPS_CASE_ASSIGN_PERMISSION])(
    '%s is declared with no resource type, granted to platform_admin (0100) and ops_agent (0102) only, and in no household role cell',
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
      expect(grants.map((s) => rolesOf(s)).sort()).toEqual([['ops_agent'], ['platform_admin']]);
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it('the three operations exist in the contract with the paths and methods the screens call', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const base = '/api/v1/manage/ops';
    const expected: [string, string, string][] = [
      ['listOpsQueues', 'get', `${base}/queues:`],
      ['listOpsQueueCases', 'get', `${base}/queues/{queueId}/cases:`],
      ['assignOpsCase', 'post', `${base}/cases/{caseId}/assignment:`],
    ];
    for (const [id, method, path] of expected) {
      const at = contract.indexOf(`  ${path}\n    ${method}:\n      operationId: ${id}\n`);
      expect(at, id).toBeGreaterThan(-1);
    }
  });
});

describe('the case workspace: permissions, picker and operations (FIX-OPSW-010 D-1, D-2)', () => {
  const grantedTo = (key: string): string[] =>
    statements(allSql, 'identity.role_permissions')
      .filter((s) => s.includes(`'${key}'`))
      .flatMap((s) => rolesOf(s))
      .sort();

  it.each([
    OPS_CASE_READ_PERMISSION,
    OPS_CASE_ASSIGN_PERMISSION,
    OPS_CASE_ESCALATE_PERMISSION,
    OPS_CASE_NOTE_PERMISSION,
    OPS_CASE_RESOLVE_PERMISSION,
    OPS_CASE_CLOSE_PERMISSION,
    STAFF_USER_READ_PERMISSION,
  ])('%s is declared once and in no household role cell', (key) => {
    const permission = `'${key}'`;
    expect(
      statements(allSql, 'identity.permissions').filter((s) => s.includes(permission)),
    ).toHaveLength(1);
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(permission);
    }
  });

  it('the picker lists exactly the staff roles the seed grants the case read and the assignment', () => {
    const picker = [...PICKER_ROLE_KEYS].sort();
    expect(grantedTo(OPS_CASE_READ_PERMISSION)).toEqual(picker);
    expect(grantedTo(OPS_CASE_ASSIGN_PERMISSION)).toEqual(picker);
    for (const role of picker) expect(ROLE_KINDS.get(role), role).toBe('staff');
    // review L-5: the picker reads the staff list, so every picker role must hold user.read
    for (const role of picker) expect(grantedTo(STAFF_USER_READ_PERMISSION), role).toContain(role);
  });

  it("the dispatch case link: its key, operation, kind and subject are the server's (FIX-OPSW-006 Part 2, P2-1)", () => {
    const permission = `'${OPS_CASE_CREATE_PERMISSION}'`;
    expect(
      statements(allSql, 'identity.permissions').filter((s) => s.includes(permission)),
    ).toHaveLength(1);
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(permission);
    }
    for (const role of grantedTo(OPS_CASE_CREATE_PERMISSION)) {
      expect(ROLE_KINDS.get(role), role).toBe('staff');
    }
    expect(grantedTo(OPS_CASE_CREATE_PERMISSION).length).toBeGreaterThan(0);
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const at = contract.indexOf(
      '  /api/v1/manage/ops/cases:\n    post:\n      operationId: createOpsCase\n',
    );
    expect(at).toBeGreaterThan(-1);
    const operation = contract.slice(at, contract.indexOf('\n  /api/', at + 1));
    expect(operation).toContain(`Permission ${OPS_CASE_CREATE_PERMISSION}.`);
    expect(operation).toContain('OPERATIONS_CASE_DUPLICATE');
    // the kind's catalogue entry admits the subject the workbench sends
    const catalogue = readFileSync(
      join(ROOT, 'domains', 'operations', 'src', 'domain', 'value-objects', 'catalogue.ts'),
      'utf8',
    );
    expect(catalogue).toContain(`entry('${DISPATCH_CASE_KIND}', ['${DISPATCH_CASE_SUBJECT}'])`);
  });

  it('the operations exist in the contract with the paths and methods the workspace calls', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const base = '/api/v1/manage/ops/cases/{caseId}';
    const expected: [string, string, string][] = [
      ['getOpsCase', 'get', `${base}:`],
      ['escalateOpsCase', 'post', `${base}/escalations:`],
      ['addOpsCaseNote', 'post', `${base}/notes:`],
      ['resolveOpsCase', 'post', `${base}/resolution:`],
      ['closeOpsCase', 'post', `${base}/closure:`],
      ['listUsers', 'get', '/api/v1/manage/users:'],
    ];
    for (const [id, method, path] of expected) {
      const at = contract.indexOf(`  ${path}\n    ${method}:\n      operationId: ${id}\n`);
      expect(at, id).toBeGreaterThan(-1);
    }
  });

  it("a note's text is answered by no route outside the staff routes (D-7, OD-W8-07 A)", () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const paths = contract.slice(
      contract.indexOf('\npaths:\n'),
      contract.indexOf('\ncomponents:\n'),
    );
    const blocks = paths.split(/\n(?= {2}\/)/).filter((b) => b.startsWith('  /'));
    const carrying = blocks
      .filter((b) => b.includes("'#/components/schemas/OpsCaseViewResponse'"))
      .map((b) => b.slice(2, b.indexOf(':')));
    expect(carrying.length).toBeGreaterThan(0);
    for (const path of carrying) expect(path.startsWith('/api/v1/manage/'), path).toBe(true);
    // and a note's text is in that response schema and the note request only
    const schemas = contract
      .slice(contract.indexOf('\ncomponents:\n'))
      .split(/\n(?= {4}[A-Za-z]+:\n)/);
    const holding = schemas
      .filter((b) => b.includes('body_text'))
      .map((b) => b.trim().split(':')[0])
      .sort();
    expect(holding).toEqual(['AddOpsCaseNoteRequest', 'OpsCaseViewResponse']);
  });
});

describe('the service-exception lists: permissions and operations (FIX-OPSW-011 Part 2, D-9, D-10)', () => {
  const grantedTo = (key: string): string[] =>
    [
      ...new Set(
        statements(allSql, 'identity.role_permissions').flatMap((s) =>
          s
            .split(/\bOR\b/)
            .filter((clause) => clause.includes(`'${key}'`))
            .flatMap((clause) => rolesOf(clause)),
        ),
      ),
    ].sort();

  it.each([...SERVICE_EXCEPTION_PERMISSIONS])(
    '%s is declared once with no resource type, granted to staff-kind roles only, in no household role cell',
    (key) => {
      const permission = `'${key}'`;
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toMatch(new RegExp(`\\(${permission}, NULL, false\\)`));
      const roles = grantedTo(key);
      expect(roles.length, key).toBeGreaterThan(0);
      for (const role of roles) expect(ROLE_KINDS.get(role), `${key} ${role}`).toBe('staff');
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it('every role that holds a list key also holds a key that admits to the shell', () => {
    for (const key of SERVICE_EXCEPTION_PERMISSIONS) {
      for (const role of grantedTo(key)) {
        const admitted = OPERATIONS_ENTRY_PERMISSIONS.some((entry) =>
          grantedTo(entry).includes(role),
        );
        expect(admitted, `${key} ${role}`).toBe(true);
      }
    }
  });

  it('the six reads exist in the contract as GETs, each stating the key the screen gates it by', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const base = '/api/v1/manage';
    const expected: [string, string, string][] = [
      ['listNeedsPersonRecords', `${base}/needs-person-records:`, WORK_ORDER_STAFF_READ_PERMISSION],
      ['listRefusedCompletions', `${base}/refused-completions:`, WORK_ORDER_STAFF_READ_PERMISSION],
      [
        'listUnconfirmedRejectionPaths',
        `${base}/unconfirmed-rejection-paths:`,
        WORK_ORDER_STAFF_READ_PERMISSION,
      ],
      [
        'listEndedAssignmentWorkOrders',
        `${base}/ended-assignment-work-orders:`,
        WORK_ORDER_STAFF_READ_PERMISSION,
      ],
      ['listOpenCustomerConcerns', `${base}/customer-concerns:`, WORK_ORDER_STAFF_READ_PERMISSION],
      ['listJobFailures', `${base}/job-failures:`, JOB_FAILURE_READ_PERMISSION],
    ];
    for (const [id, path, key] of expected) {
      const at = contract.indexOf(`  ${path}\n    get:\n      operationId: ${id}\n`);
      expect(at, id).toBeGreaterThan(-1);
      const description = contract.slice(at, at + 2500);
      expect(/Permission ([a-z][a-z.-]*[a-z])/.exec(description)?.[1], id).toBe(key);
    }
  });
});

describe('the audit trails: the permission and the operation (FIX-OPSW-012 D-1, D-2; OD-W8-08 A)', () => {
  const key = `'${AUDIT_EVENT_READ_PERMISSION}'`;

  it('audit-event.read is declared once with no resource type and granted to platform_admin only', () => {
    const declared = statements(allSql, 'identity.permissions').filter((s) => s.includes(key));
    expect(declared).toHaveLength(1);
    expect(declared[0]).toContain(`(${key}, NULL, false)`);
    const roles = [
      ...new Set(
        statements(allSql, 'identity.role_permissions').flatMap((s) =>
          s
            .split(/\bOR\b/)
            .filter((clause) => clause.includes(key))
            .flatMap((clause) => rolesOf(clause)),
        ),
      ),
    ];
    expect(roles).toEqual(['platform_admin']);
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(key);
    }
  });

  it('listAuditEvents is a GET of the contract that states the key', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const at = contract.indexOf(
      '  /api/v1/manage/audit:\n    get:\n      operationId: listAuditEvents\n',
    );
    expect(at).toBeGreaterThan(-1);
    expect(/Permission ([a-z][a-z.-]*[a-z])/.exec(contract.slice(at, at + 2500))?.[1]).toBe(
      AUDIT_EVENT_READ_PERMISSION,
    );
  });
});

describe('the claim screens: the permissions and the operations (FIX-OPSW-009 D-1, F1)', () => {
  const KEYS = [
    CLAIM_READ_PERMISSION,
    CLAIM_OPEN_PERMISSION,
    CLAIM_PROGRESS_PERMISSION,
    CLAIM_DECIDE_PERMISSION,
  ];

  it.each(KEYS)(
    '%s is declared once with no resource type, granted to platform_admin only, and in no household role cell',
    (key) => {
      const permission = `'${key}'`;
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toContain(`(${permission}, NULL, false)`);
      const roles = [
        ...new Set(
          statements(allSql, 'identity.role_permissions')
            .filter((s) => s.includes(permission))
            .flatMap((s) => rolesOf(s)),
        ),
      ];
      expect(roles).toEqual(['platform_admin']);
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it.each([
    ['listClaims', 'get', CLAIM_READ_PERMISSION],
    ['getClaim', 'get', CLAIM_READ_PERMISSION],
    ['openClaim', 'post', CLAIM_OPEN_PERMISSION],
    ['recordClaimEvidence', 'post', CLAIM_PROGRESS_PERMISSION],
    ['submitClaimForReview', 'post', CLAIM_PROGRESS_PERMISSION],
    ['decideClaim', 'post', CLAIM_DECIDE_PERMISSION],
    ['startClaimRemediation', 'post', CLAIM_PROGRESS_PERMISSION],
    ['closeClaim', 'post', CLAIM_PROGRESS_PERMISSION],
    ['withdrawClaim', 'post', CLAIM_PROGRESS_PERMISSION],
  ] as const)('%s is a %s of the contract that states %s', (operation, method, key) => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const at = contract.indexOf(`    ${method}:\n      operationId: ${operation}\n`);
    expect(at).toBeGreaterThan(-1);
    expect(/risk\.claim\.[a-z]+/.exec(contract.slice(at, at + 2500))?.[0]).toBe(key);
  });
});

describe('the complaint and incident screens: the permissions and the operations (FIX-OPSW-009 Part 2 D-13)', () => {
  const KEYS = [
    COMPLAINT_READ_PERMISSION,
    COMPLAINT_OPEN_PERMISSION,
    COMPLAINT_ADVANCE_PERMISSION,
    INCIDENT_READ_PERMISSION,
    INCIDENT_OPEN_PERMISSION,
  ];

  it.each(KEYS)(
    '%s is declared once with no resource type, granted to platform_admin only, and in no household role cell',
    (key) => {
      const permission = `'${key}'`;
      const declared = statements(allSql, 'identity.permissions').filter((s) =>
        s.includes(permission),
      );
      expect(declared).toHaveLength(1);
      expect(declared[0]).toContain(`(${permission}, NULL, false)`);
      const roles = [
        ...new Set(
          statements(allSql, 'identity.role_permissions')
            .filter((s) => s.includes(permission))
            .flatMap((s) => rolesOf(s)),
        ),
      ];
      expect(roles).toEqual(['platform_admin']);
      for (const cell of statements(allSql, 'identity.household_role_permissions')) {
        expect(cell).not.toContain(permission);
      }
    },
  );

  it.each([
    ['listComplaints', 'get', COMPLAINT_READ_PERMISSION],
    ['getComplaint', 'get', COMPLAINT_READ_PERMISSION],
    ['openComplaint', 'post', COMPLAINT_OPEN_PERMISSION],
    ['triageComplaint', 'post', COMPLAINT_ADVANCE_PERMISSION],
    ['startComplaintInvestigation', 'post', COMPLAINT_ADVANCE_PERMISSION],
    ['proposeComplaintResolution', 'post', COMPLAINT_ADVANCE_PERMISSION],
    ['resolveComplaint', 'post', COMPLAINT_ADVANCE_PERMISSION],
    ['closeComplaint', 'post', COMPLAINT_ADVANCE_PERMISSION],
    ['listIncidents', 'get', INCIDENT_READ_PERMISSION],
    ['getIncident', 'get', INCIDENT_READ_PERMISSION],
    ['openIncident', 'post', INCIDENT_OPEN_PERMISSION],
  ] as const)('%s is a %s of the contract that states %s', (operation, method, key) => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const at = contract.indexOf(`    ${method}:\n      operationId: ${operation}\n`);
    expect(at).toBeGreaterThan(-1);
    expect(/risk\.(complaint|incident)\.[a-z]+/.exec(contract.slice(at, at + 2500))?.[0]).toBe(key);
  });
});

describe('the payment screens: the permissions and the operations (FIX-OPSW-008 D-1, D-4)', () => {
  const KEYS = [PAYMENT_STAFF_READ_PERMISSION, ...new Set(Object.values(PAYMENT_ACTION_KEY))];

  it.each(KEYS)('%s is declared once and granted to platform_admin only', (key) => {
    const permission = `'${key}'`;
    expect(
      statements(allSql, 'identity.permissions').filter((s) => s.includes(permission)),
    ).toHaveLength(1);
    expect([
      ...new Set(
        statements(allSql, 'identity.role_permissions')
          // one statement grants each role its own list (migration 0072): only the part that names the key
          .flatMap((s) => s.split(/\bOR \(/))
          .filter((s) => s.includes(permission))
          .flatMap((s) => rolesOf(s)),
      ),
    ]).toEqual(['platform_admin']);
    for (const cell of statements(allSql, 'identity.household_role_permissions')) {
      expect(cell).not.toContain(permission);
    }
  });

  it.each([
    ['listReconciliationItems', 'get', PAYMENT_STAFF_READ_PERMISSION],
    ['listUnreadableProviderEvents', 'get', PAYMENT_STAFF_READ_PERMISSION],
    ['getPaymentAsStaff', 'get', PAYMENT_STAFF_READ_PERMISSION],
    ['getPayoutAsStaff', 'get', PAYMENT_STAFF_READ_PERMISSION],
    ['capturePaymentV2', 'post', PAYMENT_ACTION_KEY.capture],
    ['retryDeclinedCapture', 'post', PAYMENT_ACTION_KEY.capture],
    ['checkCaptureAgain', 'post', PAYMENT_ACTION_KEY.ask],
    ['refundPayment', 'post', PAYMENT_ACTION_KEY.refund],
    ['retryDeclinedRefund', 'post', PAYMENT_ACTION_KEY.refundAgain],
    ['withdrawUnsentRefund', 'post', PAYMENT_ACTION_KEY.withdraw],
    // G-COM-005-40: money of a refund given back another way, offered to whoever may refund
    ['proposeRefundOutside', 'post', PAYMENT_ACTION_KEY.refundAgain],
    ['confirmRefundOutside', 'post', PAYMENT_ACTION_KEY.refundAgain],
    ['withdrawRefundOutside', 'post', PAYMENT_ACTION_KEY.refundAgain],
    // FIX-COM-005: the decision about a kept hold; the page offers it to whoever may charge
    ['getKeptHoldOptions', 'get', PAYMENT_STAFF_READ_PERMISSION],
    ['freeKeptHold', 'post', PAYMENT_ACTION_KEY.capture],
    ['proposeKeptHoldCharge', 'post', PAYMENT_ACTION_KEY.capture],
    ['confirmKeptHoldCharge', 'post', PAYMENT_ACTION_KEY.capture],
    ['withdrawKeptHoldCharge', 'post', PAYMENT_ACTION_KEY.capture],
    ['reconcilePayment', 'post', PAYMENT_ACTION_KEY.ask],
    ['checkPaymentDisputes', 'post', PAYMENT_ACTION_KEY.ask],
    ['resolveReconciliationItem', 'post', PAYMENT_ACTION_KEY.close],
    ['resolveUnmatchedReconciliationItem', 'post', PAYMENT_ACTION_KEY.close],
    ['settleReconciliationItemOutside', 'post', PAYMENT_ACTION_KEY.close],
    ['evaluatePayoutEligibility', 'post', PAYMENT_ACTION_KEY.evaluate],
    ['releasePayout', 'post', PAYMENT_ACTION_KEY.release],
    ['retryFailedPayout', 'post', PAYMENT_ACTION_KEY.retry],
    ['repeatPayoutRelease', 'post', PAYMENT_ACTION_KEY.release],
    ['startPayoutAgain', 'post', PAYMENT_ACTION_KEY.start],
    ['reconcilePayout', 'post', PAYMENT_ACTION_KEY.confirm],
    ['recoverCustomerRecord', 'post', PAYMENT_ACTION_KEY.ask],
    ['recoverPayeeAccount', 'post', PAYMENT_ACTION_KEY.onboard],
    ['getPayeeSetup', 'get', PAYMENT_STAFF_READ_PERMISSION],
    ['startPayeeOnboarding', 'post', PAYMENT_ACTION_KEY.onboard],
    ['renewPayeeOnboardingAddress', 'post', PAYMENT_ACTION_KEY.onboard],
  ] as const)('%s is a %s of the contract that states %s', (operation, method, key) => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const at = contract.indexOf(`    ${method}:\n      operationId: ${operation}\n`);
    expect(at).toBeGreaterThan(-1);
    const own = contract.slice(at, contract.indexOf('operationId:', at + 60 + operation.length));
    expect(/\b(?:payment|payout|payee)\.(?:staff-read|[a-z]+)\b/.exec(own)?.[0]).toBe(key);
  });
});
