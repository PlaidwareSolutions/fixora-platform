import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSENT_TYPES } from '../../domain/aggregates/consent-ledger.js';
import { HOUSEHOLD_ROLES } from '../../domain/aggregates/household.js';
import { connectTestDatabase, recordingTransaction } from './identity.test-support.js';
import { roleCatalogRepository } from './role-catalog-repository.js';

/**
 * AC-05 and AC-06 over the reference rows of migration `0007` (FIX-ID-001 decisions D4, D8 and
 * D14). Read-only: this suite writes nothing, and every statement it sends is checked to be a
 * `SELECT`, so its exact-set assertions hold whatever the writing suites add in their own runs.
 * It starts from freshly applied migrations like every suite of the package.
 */

describe('FIX-ID-001 seeds (read-only): the reference data of 0007', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const statements: string[] = [];
  /** One read in its own transaction, through the statement recorder. */
  const read = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (database === undefined) throw new Error('database not initialised');
    return database.transaction((tx) => fn(recordingTransaction(tx, statements)));
  };
  const select = async <Row extends Record<string, unknown>>(sql: string): Promise<Row[]> =>
    read(async (tx) => [...(await tx.query<Row>(sql)).rows]);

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
  });

  afterAll(async () => {
    try {
      // the suite stayed read-only: every statement it sent was a SELECT
      expect(statements.length).toBeGreaterThan(0);
      for (const sql of statements) expect(sql).toMatch(/^SELECT\b/);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-06: the role catalog is homeowner (customer, platform) and platform_admin (staff, platform), and since FIX-ID-007 the two partner organization roles (R8, R12)', async () => {
    expect(await select('SELECT key, kind, scope_type FROM identity.roles ORDER BY key')).toEqual([
      { key: 'contractor_admin', kind: 'partner', scope_type: 'organization' },
      { key: 'homeowner', kind: 'customer', scope_type: 'platform' },
      // FIX-ID-009 (identity-ops-agent-and-staff-reads): OD-W8-03 B, platform scope until a second market
      { key: 'ops_agent', kind: 'staff', scope_type: 'platform' },
      { key: 'platform_admin', kind: 'staff', scope_type: 'platform' },
      { key: 'technician', kind: 'partner', scope_type: 'organization' },
    ]);
    const roles = await read((tx) => roleCatalogRepository.listRoles(tx));
    expect(roles.map((role) => [role.key, role.kind, role.scopeType])).toEqual([
      ['contractor_admin', 'partner', 'organization'],
      ['homeowner', 'customer', 'platform'],
      ['ops_agent', 'staff', 'platform'],
      ['platform_admin', 'staff', 'platform'],
      ['technician', 'partner', 'organization'],
    ]);
  });

  test('AC-06: 0007 seeds no permission, no role-permission link and no assignment (R11, R12); the permission rows and links are those later Customer & Identity migrations add', async () => {
    expect(
      await select('SELECT (SELECT count(*) FROM identity.role_assignments)::int AS assignments'),
    ).toEqual([{ assignments: 0 }]);
    // since FIX-ID-002 (D12) its identity-application migration adds that requirement's 23
    // permission rows (R11), none linked to a role (identity-application-migration.integration.test.ts
    // holds the exact set); FIX-HOME-002's identity-home-permissions adds the Home Intelligence keys
    // and links platform_admin to them, and nothing else (apps/api home-permissions suite);
    // FIX-HOME-006's identity-home-geography-permissions adds seven more, linking homeowner to four
    // and platform_admin to all seven (apps/api home-permissions suite); FIX-ID-005's
    // identity-authorization-matrix links homeowner to twelve more and platform_admin to seven more
    // (apps/api authorization-matrix suite holds the exact matrix); FIX-RISK-005's
    // identity-risk-permissions adds the ten Trust & Risk keys, all linked to platform_admin only
    // (apps/api risk-permissions suite); FIX-DIAG-002's identity-diagnosis-permissions adds seven
    // Diagnosis keys and links platform_admin to the three reviewer keys; FIX-RISK-006's
    // identity-risk-finding-permissions adds the two risk finding keys, platform_admin only;
    // FIX-ID-007's identity-organization-membership adds six keys: four organization keys linked to
    // contractor_admin and platform_admin, and two own-context keys linked to homeowner;
    // FIX-SUP-002's identity-supply-permissions adds 24 Marketplace Supply keys: ten staff decisions
    // (platform_admin only), eleven administrator keys (contractor_admin and platform_admin; the
    // technician also holds contractor.read) and three technician self keys; FIX-RISK-010's
    // identity-eligibility-block-permissions adds the three eligibility-block keys, platform_admin
    // only (apps/api risk-permissions suite); FIX-RISK-012's identity-manual-override-permissions
    // adds the two manual-override keys, platform_admin only (same suite); FIX-CON-002's identity-contractor-profile-permissions adds contractor.update (contractor_admin and platform_admin) and contractor.agreement.accept (contractor_admin only); FIX-CON-011's identity-organization-multi-admin adds organization-member.roles.change (contractor_admin and platform_admin); FIX-FUL-002's identity-fulfillment-permissions adds service-request.create, .read and .cancel (property-typed; household owner and member) and dispatch.match, dispatch.escalate and dispatch.exception.read (platform_admin); FIX-FUL-002 Part B's identity-fulfillment-part-b-permissions adds appointment.reschedule and .cancel (property-typed; household owner), eight organization-typed technician keys (technician) and dispatch.assign (platform_admin); FIX-ID-006's identity-deletion-requests adds the own-context account.deletion.request, .cancel and .read (no role link); FIX-ID-006 Part C's identity-export-requests adds the own-context data-export.request, .read and .download (no role link); FIX-TECH-006's identity-technician-diagnostic-brief-permission adds technician.diagnostic-brief.read (organization-typed; technician only); FIX-SVC-002's identity-service-execution-permissions adds four organization-typed technician work-order keys (technician), work-order.read (property-typed; household owner and member), scope-change.decide (property-typed; household owner) and four staff keys work-order.create, .homeowner-instruction, .rejection-path.confirm and .staff-read (platform_admin); FIX-ENG-002's identity-engagement-permissions adds notification.read and notification.mark-read (homeowner) and message-template.version.create, suppression.create and notification.delivery-status.read (platform_admin); FIX-COM-002's identity-commerce-permissions adds payment.read, payment.create and payment.authorize (homeowner, on one's own user resource; no household link, ADR-0012 R15) and payment.capture, .refund, .reconcile and .staff-read (platform_admin)
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.permissions ORDER BY key COLLATE "C"',
    );
    // FIX-ID-008's 0073_identity-contact-addresses adds contact-address.read and .set (homeowner)
    // FIX-ID-009 adds user.read, user.find-by-email, user.contact.reveal, role-assignment.read,
    // role-change.propose and role-change.decide (platform_admin only): 162 -> 168
    expect(keys).toHaveLength(168); // FIX-PLAT-009's identity-platform-record-read-permissions adds audit-event.read and job-failure.read (platform_admin only); FIX-TECH-014's identity-technician-credential-status-permission (0080) adds technician.self.credentials.read (technician only); 129 plus the four claim keys of FIX-RISK-009 (0079, platform_admin only), OD-SVC-003-02's work-order.ended-assignment.close (0077, platform_admin only), the five of FIX-SUP-006 (0058), the five of FIX-ENG-002, the two incident keys of FIX-RISK-007 (platform_admin only), FIX-CON-009's contractor.job-report.read (contractor_admin only) and the seven of FIX-COM-002 (0072) and the two of FIX-ID-008
    // FIX-RISK-008's 0076_identity-complaint-permissions adds the three complaint keys (platform_admin only)
    expect(keys.map((row) => row.key)).toContain('account.close');
    const linked = await select<{ role: string; links: number }>(
      'SELECT r.key AS role, count(*)::int AS links FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id GROUP BY r.key ORDER BY r.key COLLATE "C"',
    );
    expect(linked).toEqual([
      { role: 'contractor_admin', links: 19 },
      { role: 'homeowner', links: 25 },
      // FIX-ID-009: the seven dispatch and credential-review keys (plan D-2)
      { role: 'ops_agent', links: 7 },
      // OD-SVC-003-02 (0077): + work-order.ended-assignment.close (92 -> 93); FIX-RISK-009 (0079): + the
      // four claim keys (93 -> 97); FIX-PLAT-009: + audit-event.read, job-failure.read (97 -> 99)
      // FIX-ID-009: + the six staff administration keys (99 -> 105)
      { role: 'platform_admin', links: 105 },
      // FIX-TECH-014 (0080): + technician.self.credentials.read (19 -> 20)
      { role: 'technician', links: 20 },
    ]);
  });

  // FIX-ID-009 D-2, D-3 (founder round 23, OD-W8-03 B): cases, queues, dispatch and credential
  // reviews; no money, policy, role-change or account-closure action. The case and queue keys join
  // OPS_AGENT_KEYS when FIX-OPS-002 declares them (hand-off H-1).
  test('FIX-ID-009 D-2, D-3: ops_agent is staff at platform scope with exactly the dispatch and credential-review keys, and no forbidden family', async () => {
    const OPS_AGENT_KEYS = [
      'credential.read',
      'credential.reject',
      'credential.verify',
      'dispatch.assign',
      'dispatch.escalate',
      'dispatch.exception.read',
      'dispatch.match',
    ];
    // review m-3: the families ops_agent may hold at all (an allow-list), and the administrator
    // keys a reviewer named that must never reach it, checked by name as well
    const OPS_AGENT_ALLOWED_FAMILIES = ['dispatch.', 'credential.'];
    const OPS_AGENT_FORBIDDEN_KEYS = [
      'organization-member.roles.change',
      'organization-invitation.create',
      'property-access.grant',
      'property-access.revoke',
      'technician.payment-readiness.confirm',
      'scope-change.decide',
      'message-template.version.create',
      'geography.manage',
      'trade.manage',
      'suppression.create',
      'work-order.ended-assignment.close',
      'user.close',
      'role.assign',
      'role.revoke',
      'role-change.propose',
      'role-change.decide',
      'payment.capture',
      'payment.refund',
      'payment.reconcile',
      'policy-version.approve',
      'policy-version.activate',
    ];
    const OPS_AGENT_FORBIDDEN_PREFIXES = [
      'payment.',
      'policy-version.',
      'policy-decision.',
      'role.',
      'role-change.',
      'role-assignment.',
      'user.',
      'risk.',
      'retention-hold.',
      'account.',
      'organization-member.',
      'organization-invitation.',
      'property-access.',
      'technician.',
      'scope-change.',
      'message-template.',
      'geography.',
      'trade.',
      'suppression.',
      'work-order.',
    ];
    const held = (
      await select<{ key: string }>(
        'SELECT p.key FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id WHERE r.key = \'ops_agent\' ORDER BY p.key COLLATE "C"',
      )
    ).map((row) => row.key);
    expect(held).toEqual(OPS_AGENT_KEYS);
    for (const key of held) {
      expect(
        OPS_AGENT_ALLOWED_FAMILIES.some((family) => key.startsWith(family)),
        key,
      ).toBe(true);
      expect(OPS_AGENT_FORBIDDEN_KEYS, key).not.toContain(key);
      expect(
        OPS_AGENT_FORBIDDEN_PREFIXES.some((prefix) => key.startsWith(prefix)),
        key,
      ).toBe(false);
    }
    // every named forbidden key exists, so a renamed key cannot slip past the name check
    const known = new Set(
      (await select<{ key: string }>('SELECT key FROM identity.permissions')).map((row) => row.key),
    );
    const existing = OPS_AGENT_FORBIDDEN_KEYS.filter((key) => known.has(key));
    expect([...existing].sort()).toEqual([...OPS_AGENT_FORBIDDEN_KEYS].sort());
    // the staff roles are exactly these two; no management or market role (OD-0012-3, OD-W8-09)
    expect(
      await select("SELECT key, scope_type FROM identity.roles WHERE kind = 'staff' ORDER BY key"),
    ).toEqual([
      { key: 'ops_agent', scope_type: 'platform' },
      { key: 'platform_admin', scope_type: 'platform' },
    ]);
    // platform_admin keeps every key ops_agent holds
    expect(
      await select(
        "SELECT p.key FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id WHERE r.key = 'ops_agent' EXCEPT SELECT p.key FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id WHERE r.key = 'platform_admin'",
      ),
    ).toEqual([]);
  });

  test('AC-06: the household roles are exactly owner and member, and neither is a Role row (R13, R20)', async () => {
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.household_roles ORDER BY key',
    );
    expect(keys.map((row) => row.key)).toEqual([...HOUSEHOLD_ROLES].sort());
    expect(
      await select(
        'SELECT r.key FROM identity.roles r JOIN identity.household_roles h ON h.key = r.key',
      ),
    ).toEqual([]);
  });

  test('AC-05: the consent types are exactly the five of FD-14 as amended, equal to the domain constant', async () => {
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.consent_types ORDER BY key',
    );
    expect(keys.map((row) => row.key)).toEqual([...CONSENT_TYPES].sort());
    expect(keys).toHaveLength(5);
  });

  test('the seeds name no wording: each vocabulary table holds its key and creation time only', async () => {
    const columns = await select<{ table_name: string; column_name: string }>(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'identity' AND table_name IN ('consent_types', 'household_roles') ORDER BY table_name, column_name",
    );
    expect(columns).toEqual([
      { table_name: 'consent_types', column_name: 'created_at' },
      { table_name: 'consent_types', column_name: 'key' },
      { table_name: 'household_roles', column_name: 'created_at' },
      { table_name: 'household_roles', column_name: 'key' },
    ]);
  });
});
