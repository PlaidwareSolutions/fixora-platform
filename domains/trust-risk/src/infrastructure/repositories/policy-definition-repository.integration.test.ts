import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  INSERT_DEFINITION_SQL,
  policyDefinitionRepository as repository,
} from './policy-definition-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  newPolicyName,
  recordingTransaction,
  rejection,
} from './risk.test-support.js';
import { write } from './sql.js';

/**
 * The Policy definition repository against a real PostgreSQL (FIX-RISK-001 AC-03, D2, D5 and D11):
 * registration once per name with the `already-registered` outcome, the read by name, and the
 * `policy_definitions_immutable` guard. Every test registers its own fresh names.
 */

describe('FIX-RISK-001 PolicyDefinitionRepository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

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

  test('AC-03: register stores the name and owner, and findByName reads the same aggregate', async () => {
    const name = newPolicyName();
    const registered = await db().transaction((tx) =>
      repository.register(tx, { name, owner: 'trust-risk' }),
    );
    expect(registered.outcome).toBe('registered');
    expect(registered.definition).toMatchObject({
      name,
      owner: 'trust-risk',
      lastVersionNumber: 0,
    });
    expect(Object.isFrozen(registered.definition)).toBe(true);
    const found = await db().transaction((tx) => repository.findByName(tx, name));
    expect(found).toEqual(registered.definition);
  });

  test('a second registration of a name is already-registered with the stored row, unchanged', async () => {
    const name = newPolicyName();
    const first = await db().transaction((tx) =>
      repository.register(tx, { name, owner: 'trust-risk' }),
    );
    const second = await db().transaction((tx) =>
      repository.register(tx, { name, owner: 'another-owner' }),
    );
    expect(second.outcome).toBe('already-registered');
    expect(second.definition).toEqual(first.definition);
  });

  test('concurrent registrations of one name: one registers, the other reads the stored row', async () => {
    const name = newPolicyName();
    const [first, second] = await contend(
      db(),
      (tx) => repository.register(tx, { name, owner: 'trust-risk' }),
      (tx) => repository.register(tx, { name, owner: 'trust-risk' }),
      (sql) => sql === INSERT_DEFINITION_SQL,
    );
    if (!first.ok || !second.ok) throw new Error('both registrations should settle');
    expect(first.value.outcome).toBe('registered');
    expect(second.value.outcome).toBe('already-registered');
    expect(second.value.definition.id).toBe(first.value.definition.id);
  });

  test('findByName is undefined for an unknown name and for text outside the grammar', async () => {
    await db().transaction(async (tx) => {
      expect(await repository.findByName(tx, newPolicyName('unknown'))).toBeUndefined();
      expect(await repository.findByName(tx, 'Not a policy name')).toBeUndefined();
    });
  });

  test('a malformed registration is a TypeError before any statement', async () => {
    const statements: string[] = [];
    const error = await rejection(
      db().transaction((tx) =>
        repository.register(recordingTransaction(tx, statements), {
          name: 'single-segment',
          owner: 'trust-risk',
        }),
      ),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).not.toContain('single-segment');
    expect(statements).toEqual([]);
  });

  test.each([
    ['name', `'${newPolicyName('renamed')}'`],
    ['owner', "'another-owner'"],
    ['registered_at', "now() - interval '1 day'"],
  ])(
    'the %s of a registered definition is fixed (policy_definitions_immutable)',
    async (column, value) => {
      const { definition } = await db().transaction((tx) =>
        repository.register(tx, { name: newPolicyName(), owner: 'trust-risk' }),
      );
      const error = await appRejection(
        db().transaction((tx) =>
          write(tx, `UPDATE risk.policy_definitions SET ${column} = ${value} WHERE id = $1`, [
            definition.id,
          ]),
        ),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_definitions_immutable');
      const stored = await db().transaction((tx) => repository.findByName(tx, definition.name));
      expect(stored).toEqual(definition);
    },
  );

  test('FIX-RISK-002 D9: list returns every definition in byte order of name, as a JavaScript sort', async () => {
    // names a linguistic collation (glibc en_US.utf8 ignores punctuation) would order otherwise
    const prefix = `sort${String(Date.now())}`;
    const names = [`${prefix}.a-b`, `${prefix}.ab`, `${prefix}.a.b`, `${prefix}.a9`, `${prefix}.b`];
    for (const name of names) {
      await db().transaction((tx) => repository.register(tx, { name, owner: 'trust-risk' }));
    }
    const listed = await db().transaction((tx) => repository.list(tx));
    expect(Object.isFrozen(listed)).toBe(true);
    const all = listed.map((definition) => definition.name);
    expect(all).toEqual([...all].sort());
    expect(all.filter((name) => name.startsWith(`${prefix}.`))).toEqual([...names].sort());
  });
});
