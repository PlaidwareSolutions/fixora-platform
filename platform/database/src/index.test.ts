import { describe, expect, test } from 'vitest';

import * as api from './index.js';

describe('the public entry point', () => {
  test('exports exactly the FIX-DATA-001 capability, the FIX-DATA-002 and FIX-DEP-007 error definitions, the FIX-DATA-003 transaction foundation, the FIX-API-004 concurrency standard and the FIX-HOME-006 pool settings', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'APPROVED_SCHEMAS',
        'DATABASE_ERRORS',
        'DATABASE_PROVISIONING_FAILED',
        'DATABASE_SCHEMA_MISSING',
        'DATABASE_UNAVAILABLE',
        'DATABASE_MIGRATION_INVALID',
        'DATABASE_MIGRATION_DRIFT',
        'DATABASE_MIGRATION_LOCKED',
        'DATABASE_MIGRATION_FAILED',
        'DATABASE_MIGRATION_PENDING',
        'DATABASE_MIGRATION_AHEAD',
        'MIGRATION_ERRORS',
        'DATABASE_STATEMENT_FAILED',
        'DATABASE_CONSTRAINT_VIOLATION',
        'DATABASE_SERIALIZATION_FAILURE',
        'DATABASE_COMMIT_UNKNOWN',
        'TRANSACTION_ERRORS',
        'createDatabase',
        // FIX-COM-006 review m1
        'isInsideTransaction',
        'DECISION_POOL_SETTINGS',
        // G-COM-005-62
        'LOCK_WAIT_MS',
        'AFTER_OUTSIDE',
        'isWaitLimitFailure',
        'REQUEST_POOL_SETTINGS',
        'databaseSection',
        'isApprovedSchema',
        'jsonParam',
        'CONCURRENCY_ERRORS',
        'EXPECTED_VERSION_INVALID',
        'EXPECTED_VERSION_REQUIRED',
        'MAX_VERSION',
        'VERSION_CONFLICT',
        'readExpectedVersion',
        'versionedUpdate',
        'versionedUpdateProblems',
      ].sort(),
    );
    const names = Object.keys(api).join(' ');
    // No pool, client, connection, driver, fake, standalone query, repository, unit-of-work
    // registry, runner, ledger, lock, validator or CLI leaves the package (S-3, S-18).
    for (const forbidden of [
      'Queryable',
      'Fake',
      'Pool',
      'Client',
      'Connection',
      'query',
      'Driver',
      'Repository',
      'UnitOfWork',
      'runTransaction',
      'runMigrations',
      'Ledger',
      'Lock',
      'validate',
      'Cli',
      'Runner',
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });

  test('the transaction error definitions are grouped and owned by FIX-DATA-003', () => {
    expect(api.TRANSACTION_ERRORS.map((definition) => definition.code)).toEqual([
      'DATABASE_STATEMENT_FAILED',
      'DATABASE_CONSTRAINT_VIOLATION',
      'DATABASE_SERIALIZATION_FAILURE',
      'DATABASE_COMMIT_UNKNOWN',
    ]);
    for (const definition of api.TRANSACTION_ERRORS) {
      expect(definition.owner).toBe('FIX-DATA-003');
      expect(definition.category).toBe('INTERNAL');
    }
  });
});

describe('isInsideTransaction (FIX-COM-006 review m1)', () => {
  test('is false outside any transaction', () => {
    expect(api.isInsideTransaction()).toBe(false);
  });
});
