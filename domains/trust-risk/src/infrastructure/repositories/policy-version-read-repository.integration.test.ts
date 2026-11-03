import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { unresolved } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  activeVersion,
  approvedVersion,
  createDraft,
  daysFromNow,
  policyVersionRepository,
  registerPolicy,
  save,
} from './policy-fixtures.test-support.js';
import {
  policyVersionReadRepository as reader,
  SELECT_VERSION_SQL,
} from './policy-version-read-repository.js';
import * as writeModule from './policy-version-repository.js';
import { connectTestDatabase, newId } from './risk.test-support.js';

/**
 * The Policy version read repository against a real PostgreSQL (FIX-RISK-002 decision D9): the reads
 * FIX-RISK-001 built, moved unchanged into their own module, and the two new reads, `listByPolicy`
 * (every state, by number) and `listActiveWithPlaceholders` (the business-health read). The write
 * repository builds on the reader, so both answer alike. Fixture versions come from the FIX-RISK-001
 * repository fixtures, as in the other repository suites.
 */

describe('FIX-RISK-002 PolicyVersionReadRepository against a real PostgreSQL', () => {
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

  test('the write module re-exports the read statements unchanged and answers reads like the reader', async () => {
    expect(writeModule.SELECT_VERSION_SQL).toBe(SELECT_VERSION_SQL);
    const definition = await registerPolicy(db());
    const draft = await createDraft(db(), definition.id);
    const viaReader = await db().transaction((tx) => reader.load(tx, draft.id));
    const viaWriter = await db().transaction((tx) => policyVersionRepository.load(tx, draft.id));
    expect(viaReader).toEqual(draft);
    expect(viaWriter).toEqual(draft);
    for (const method of ['load', 'findByLabel', 'listByPolicyAndState', 'listByPolicy']) {
      expect(typeof (policyVersionRepository as unknown as Record<string, unknown>)[method]).toBe(
        'function',
      );
    }
  });

  test('the reader holds no write method', () => {
    expect(Object.keys(reader).sort()).toEqual([
      'findByLabel',
      'listActiveWithPlaceholders',
      'listByPolicy',
      'listByPolicyAndState',
      'load',
    ]);
  });

  test('listByPolicy returns every version of the policy whatever its state, by number', async () => {
    const definition = await registerPolicy(db());
    const other = await registerPolicy(db());
    const draft = await createDraft(db(), definition.id);
    const approved = await approvedVersion(db(), definition.id, { geography: { country: 'US' } });
    const active = await activeVersion(
      db(),
      definition.id,
      { geography: { country: 'US', state: 'US-TX' } },
      daysFromNow(1),
    );
    const retired = await save(
      db(),
      await activeVersion(db(), definition.id, { geography: {} }, daysFromNow(1)),
      { state: 'RETIRED', retiredAt: new Date() },
    );
    await createDraft(db(), other.id);
    const listed = await db().transaction((tx) => reader.listByPolicy(tx, definition.id));
    expect(listed.map((version) => [version.label, version.state])).toEqual([
      [draft.label, 'DRAFT'],
      [approved.label, 'APPROVED'],
      [active.label, 'ACTIVE'],
      [retired.label, 'RETIRED'],
    ]);
    expect(listed.map((version) => version.versionNumber)).toEqual([1, 2, 3, 4]);
    expect(await db().transaction((tx) => reader.listByPolicy(tx, newId()))).toEqual([]);
    await expect(db().transaction((tx) => reader.listByPolicy(tx, 'x'))).rejects.toThrow(
      'listByPolicy: policyDefinitionId must be a uuid',
    );
  });

  test('listActiveWithPlaceholders returns the ACTIVE versions in force at at that hold a placeholder', async () => {
    const definition = await registerPolicy(db());
    const placeholder = { limit: unresolved('FD-09') };
    const scopeOf = (state: string) => ({ geography: { country: 'US', state } });
    const holding = await activeVersion(db(), definition.id, { geography: {} }, daysFromNow(1));
    // values are fixed once a version leaves DRAFT, so the placeholder versions are drafted with it
    const withPlaceholder = async (state: string, from: number, to: number | null = null) => {
      const draft = await createDraft(db(), definition.id, {
        scope: scopeOf(state),
        conditions: placeholder,
      });
      const validated = await save(db(), draft, { state: 'VALIDATED' });
      const approvedOne = await save(db(), validated, {
        state: 'APPROVED',
        approval: { approvedBy: { type: 'user', id: newId() }, approvedAt: new Date() },
      });
      return save(db(), approvedOne, {
        state: 'ACTIVE',
        effectiveFrom: daysFromNow(from),
        effectiveTo: to === null ? null : daysFromNow(to),
        activatedAt: new Date(),
      });
    };
    const inForce = await withPlaceholder('US-TX', 1);
    const later = await withPlaceholder('US-CA', 5);
    const ended = await withPlaceholder('US-NY', 1, 2);
    const draftOnly = await createDraft(db(), definition.id, {
      scope: scopeOf('US-FL'),
      conditions: placeholder,
    });
    const at = daysFromNow(3);
    const listed = await db().transaction((tx) => reader.listActiveWithPlaceholders(tx, at));
    const mine = listed.filter((version) => version.policyDefinitionId === definition.id);
    expect(mine.map((version) => version.id)).toEqual([inForce.id]);
    for (const absent of [holding, later, ended, draftOnly]) {
      expect(mine.map((version) => version.id)).not.toContain(absent.id);
    }
    expect(mine[0]?.conditions).toEqual(placeholder);
    // ordered by policy name in byte order, then number, across policies
    const keys = listed.map(
      (version) => `${version.policyName} ${String(version.versionNumber).padStart(9, '0')}`,
    );
    expect(keys).toEqual([...keys].sort());
    await expect(
      db().transaction((tx) => reader.listActiveWithPlaceholders(tx, new Date(Number.NaN))),
    ).rejects.toThrow('listActiveWithPlaceholders: at must be a valid Date');
  });
});
