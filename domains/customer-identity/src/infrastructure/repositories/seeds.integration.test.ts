import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { pinMessage, pinnedNames, sortedNames } from '@fixora/test-utils/pins';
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

const pin = (name: string) => new URL(`./pins/${name}.txt`, import.meta.url);
const UPDATE_PINS =
  'cd domains/customer-identity && FIXORA_UPDATE_PINS=1 DATABASE_URL=<your own test database> ./node_modules/.bin/vitest run --config vitest.integration.config.ts src/infrastructure/repositories/seeds.integration.test.ts';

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
    // Every permission key and every role-permission link, by name, one per line (src/pins/,
    // docs/implementation/derived-count-pins-plan.md): the later Customer & Identity migrations add
    // them, and the per-suite matrices (apps/api authorization-matrix, home-, risk-permissions) hold
    // which requirement needs which. A key or link cannot appear or disappear unnoticed.
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.permissions ORDER BY key COLLATE "C"',
    );
    const keyNames = keys.map((row) => row.key);
    expect(
      sortedNames(keyNames),
      pinMessage(pin('permission-keys'), keyNames, UPDATE_PINS),
    ).toEqual(pinnedNames(pin('permission-keys'), keyNames));
    expect(keyNames).toContain('account.close');
    const links = await select<{ link: string }>(
      "SELECT r.key || ' ' || p.key AS link FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id",
    );
    const linkNames = links.map((row) => row.link);
    expect(
      sortedNames(linkNames),
      pinMessage(pin('role-permission-links'), linkNames, UPDATE_PINS),
    ).toEqual(pinnedNames(pin('role-permission-links'), linkNames));
  });

  // FIX-ID-009 D-2, D-3 (founder round 23, OD-W8-03 B): cases, queues, dispatch and credential
  // reviews; no money, policy, role-change or account-closure action. credential.review.read since
  // founder round 32 (FIX-SUP-007 hand-off H-1); no diagnostic review key. The case and queue keys
  // join OPS_AGENT_KEYS when FIX-OPS-002 declares them (hand-off H-1). Founder round 33
  // (OD-ID-009-01 option C): user.read and user.contact.reveal, never the email lookup or the
  // role-assignment read; and four staff reads (technicians, eligibility, blocks, overrides).
  test('FIX-ID-009 D-2, D-3: ops_agent is staff at platform scope with exactly the dispatch, credential-review, user and staff-read keys, and no forbidden family', async () => {
    const OPS_AGENT_KEYS = [
      'credential.read',
      'credential.reject',
      'credential.review.read',
      'credential.verify',
      'dispatch.assign',
      'dispatch.escalate',
      'dispatch.exception.read',
      'dispatch.match',
      'ops-case.assign',
      'ops-case.close',
      'ops-case.create',
      'ops-case.escalate',
      'ops-case.note.add',
      'ops-case.read',
      'ops-case.resolve',
      'ops-manual-action.authorize',
      'ops-manual-action.execute',
      'ops-manual-action.propose',
      'ops-queue.read',
      'risk.eligibility-block.read',
      'risk.manual-override.read',
      'technician.eligibility.read',
      'technician.read',
      'user.contact.reveal',
      'user.read',
    ];
    // review m-3: the families ops_agent may hold at all (an allow-list), and the administrator
    // keys a reviewer named that must never reach it, checked by name as well
    // OD-W8-03 B: cases and queues (FIX-OPS-002's keys, linked by 0102; lead ruling 2026-11-30)
    // founder round 34 (G-OPS-002-5 option B): the three manual-action keys
    const OPS_AGENT_ALLOWED_FAMILIES = [
      'dispatch.',
      'credential.',
      'ops-case.',
      'ops-queue.',
      'ops-manual-action.',
    ];
    // founder round 33 (OD-ID-009-01 C and its addition): the only keys outside those families, by
    // exact name; every one a read
    const OPS_AGENT_ALLOWED_KEYS = [
      'user.read',
      'user.contact.reveal',
      'technician.read',
      'technician.eligibility.read',
      'risk.eligibility-block.read',
      'risk.manual-override.read',
    ];
    const OPS_AGENT_FORBIDDEN_KEYS = [
      'organization-member.roles.change',
      'organization-invitation.create',
      'property-access.grant',
      'property-access.revoke',
      'technician.payment-readiness.confirm',
      // founder round 33 addition: the reads only, never these neighbours
      'risk.eligibility-block.create',
      'risk.eligibility-block.clear',
      'risk.manual-override.create',
      'technician.suspend',
      'technician.activate',
      'technician.approve',
      'technician.reject',
      'technician.skills.set',
      'scope-change.decide',
      'message-template.version.create',
      'geography.manage',
      'trade.manage',
      'suppression.create',
      'notification.delivery-drill',
      'work-order.ended-assignment.close',
      'user.close',
      'user.find-by-email',
      'role-assignment.read',
      'role.assign',
      'role.revoke',
      'role-change.propose',
      'role-change.decide',
      'payment.capture',
      'payment.refund',
      'payment.reconcile',
      'policy-version.approve',
      'policy-version.activate',
      // FIX-DIAG-011 (OD-W9-06 A, founder round 27): the operations agent holds no AI permission
      'ai-version.register',
      'ai-rollout.read',
      'ai-rollout.propose',
      'ai-rollout.decide',
      // FIX-GROW-002 (OD-W9-06, founder round 27): the campaign keys are platform_admin's only
      'campaign.read',
      'campaign.draft',
      'campaign.approve',
      'campaign.run',
    ];
    const OPS_AGENT_FORBIDDEN_PREFIXES = [
      // FIX-DIAG-011: no AI version or rollout key, whatever is added later
      'ai-version.',
      'ai-rollout.',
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
      // FIX-PLAT-010 (OD-W9-18 A, OD-W9-06): no flag permission for the operations agent
      'feature-flag.',
      // FIX-MGMT-008 Part 2: no business setting permission for the operations agent
      'business-setting.',
      // FIX-INT-002 (OD-W9-06 shape): no analytics permission for the operations agent
      // (analytics., analytics-metric., analytics-projection., analytics-evaluation.)
      'analytics',
      // FIX-GROW-002 (OD-W9-06, founder round 27): no campaign permission for the operations agent
      'campaign.',
    ];
    const held = (
      await select<{ key: string }>(
        'SELECT p.key FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id WHERE r.key = \'ops_agent\' ORDER BY p.key COLLATE "C"',
      )
    ).map((row) => row.key);
    expect(held).toEqual(OPS_AGENT_KEYS);
    for (const key of held) {
      const named = OPS_AGENT_ALLOWED_KEYS.includes(key);
      expect(
        named || OPS_AGENT_ALLOWED_FAMILIES.some((family) => key.startsWith(family)),
        key,
      ).toBe(true);
      expect(OPS_AGENT_FORBIDDEN_KEYS, key).not.toContain(key);
      expect(
        !named && OPS_AGENT_FORBIDDEN_PREFIXES.some((prefix) => key.startsWith(prefix)),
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

  test('AC-05: the consent types are exactly the six of FD-14 as amended, equal to the domain constant', async () => {
    const keys = await select<{ key: string }>(
      'SELECT key FROM identity.consent_types ORDER BY key',
    );
    expect(keys.map((row) => row.key)).toEqual([...CONSENT_TYPES].sort());
    expect(keys).toHaveLength(6);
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
