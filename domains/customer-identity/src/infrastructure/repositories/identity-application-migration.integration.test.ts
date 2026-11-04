import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY_PERMISSIONS } from '../../contracts/application.js';
import { consentLedgerRepository } from './consent-ledger-repository.js';
import {
  connectTestDatabase,
  constraintOf,
  createActiveAccount,
  rejection,
} from './identity.test-support.js';

/**
 * The `identity-application` migration of FIX-ID-002 against a real PostgreSQL (FIX-ID-002 decision D12;
 * AC-16): the permission rows of the plan's section 1.2.2 table with their resource types, each
 * equal to the application's declaration (`IDENTITY_PERMISSIONS`), the
 * ADR-0012 R18 recovery mark on exactly `account.close` and `consent.withdraw`, no role linked to
 * any of them, and the terms document type, required, in the key grammar and indexed. Each test
 * that writes uses its own fresh user. Ordered text comparisons use COLLATE "C", so the result is
 * bytewise whatever the server's collation.
 */

/** Key, resource type, recovery mark: the plan's section 1.2.2 table (D2). */
const EXPECTED_PERMISSIONS: readonly (readonly [string, string | null, boolean])[] = [
  ['account.close', null, true],
  ['account.read', null, false],
  ['account.register', null, false],
  ['communication-preference.read', null, false],
  ['communication-preference.update', null, false],
  ['consent.grant', null, false],
  ['consent.read', null, false],
  ['consent.withdraw', null, true],
  ['household-invitation.accept', null, false],
  ['household-member.list', 'household', false],
  ['household.create', null, false],
  ['household.invite', 'household', false],
  ['household.read', 'household', false],
  ['permission.list', null, false],
  ['property-access.grant', 'property', false],
  ['property-access.list', null, false],
  ['property-access.revoke', 'household', false],
  ['role.assign', null, false],
  ['role.revoke', null, false],
  ['terms.accept', null, false],
  ['user.close', 'user', false],
  ['user.reinstate', 'user', false],
  ['user.suspend', 'user', false],
];

describe('FIX-ID-002 identity-application migration against a real PostgreSQL (AC-16)', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (database === undefined) throw new Error('database not initialised');
    return database.transaction(fn);
  };
  const select = async <Row extends Record<string, unknown>>(
    sql: string,
    params: readonly string[] = [],
  ): Promise<Row[]> => inTx(async (tx) => [...(await tx.query<Row>(sql, params)).rows]);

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
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('every declared permission has one row with its resource type; only account.close and consent.withdraw carry the recovery mark', async () => {
    // the rows of this migration only: other requirements land their own keys in later Customer &
    // Identity migrations (R11; FIX-HOME-002's identity-home-permissions), tested by their suites
    const rows = await select<{
      key: string;
      resource_type: string | null;
      recovery_allowed: boolean;
    }>(
      'SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = ANY($1::text[]) ORDER BY key COLLATE "C"',
      [`{${EXPECTED_PERMISSIONS.map(([key]) => key).join(',')}}`],
    );
    expect(rows.map((row) => [row.key, row.resource_type, row.recovery_allowed])).toEqual(
      [...EXPECTED_PERMISSIONS].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    expect(rows.filter((row) => row.recovery_allowed).map((row) => row.key)).toEqual([
      'account.close',
      'consent.withdraw',
    ]);
  });

  test('AC-16: each permission the application declares matches its row: key, resource type and recovery mark', async () => {
    const rows = await select<{
      key: string;
      resource_type: string | null;
      recovery_allowed: boolean;
    }>(
      'SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = ANY($1::text[]) ORDER BY key COLLATE "C"',
      [`{${IDENTITY_PERMISSIONS.map((declared) => declared.permission.key).join(',')}}`],
    );
    expect(rows).toHaveLength(IDENTITY_PERMISSIONS.length);
    const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
    expect(
      IDENTITY_PERMISSIONS.map((declared) => [
        declared.permission.key,
        declared.resourceType,
        declared.recoveryAllowed,
      ]).sort(([a], [b]) => byCodePoint(String(a), String(b))),
    ).toEqual(rows.map((row) => [row.key, row.resource_type, row.recovery_allowed]));
    expect(new Set(IDENTITY_PERMISSIONS.map((declared) => declared.permission.owner))).toEqual(
      new Set(['customer-identity']),
    );
  });

  test('only the FIX-ID-005 matrix links these permissions (homeowner eleven, platform_admin seven) and no assignment exists', async () => {
    expect(
      await select(
        'SELECT (SELECT count(*) FROM identity.role_permissions l JOIN identity.permissions p ON p.id = l.permission_id WHERE p.key = ANY($1::text[]))::int AS links, (SELECT count(*) FROM identity.role_assignments)::int AS assignments',
        [`{${EXPECTED_PERMISSIONS.map(([key]) => key).join(',')}}`],
      ),
    ).toEqual([{ links: 18, assignments: 0 }]);
  });

  test('terms_acceptances.document_type is required, has no default, follows the key grammar and is indexed with the user and seq', async () => {
    expect(
      await select(
        "SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'identity' AND table_name = 'terms_acceptances' AND column_name = 'document_type'",
      ),
    ).toEqual([{ is_nullable: 'NO', column_default: null }]);
    expect(
      await select<{ indexdef: string }>(
        "SELECT indexdef FROM pg_catalog.pg_indexes WHERE schemaname = 'identity' AND indexname = 'terms_acceptances_user_id_document_type_seq_idx'",
      ),
    ).toEqual([
      {
        indexdef:
          'CREATE INDEX terms_acceptances_user_id_document_type_seq_idx ON identity.terms_acceptances USING btree (user_id, document_type, seq)',
      },
    ]);
    const userId = (await inTx((tx) => createActiveAccount(tx))).user.id;
    // without a document type the insert fails: the default was dropped in the same migration
    const missing = await rejection(
      inTx((tx) =>
        tx.query(
          'INSERT INTO identity.terms_acceptances (user_id, terms_version) VALUES ($1, $2)',
          [userId, 'terms-1'],
        ),
      ),
    );
    expect(missing).toBeInstanceOf(Error);
    for (const documentType of ['Terms', 'terms-of-service', 'privacy__policy', 'x'.repeat(65)]) {
      const refused = await rejection(
        inTx((tx) =>
          tx.query(
            'INSERT INTO identity.terms_acceptances (user_id, document_type, terms_version) VALUES ($1, $2, $3)',
            [userId, documentType, 'terms-1'],
          ),
        ),
      );
      expect(constraintOf(refused), documentType).toBe('terms_acceptances_document_type_check');
    }
    const accepted = await inTx((tx) =>
      consentLedgerRepository.appendTermsAcceptance(tx, {
        userId,
        documentType: 'privacy_policy',
        termsVersion: 'privacy-2026-11',
      }),
    );
    expect(accepted).toMatchObject({
      userId,
      documentType: 'privacy_policy',
      termsVersion: 'privacy-2026-11',
    });
    expect(await inTx((tx) => consentLedgerRepository.listTermsAcceptances(tx, userId))).toEqual([
      accepted,
    ]);
  });
});
