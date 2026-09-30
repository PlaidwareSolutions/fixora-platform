import { describe, expect, test } from 'vitest';

import * as api from './index.js';

describe('the public entry point', () => {
  test('exports exactly the FIX-DATA-001 capability plus the FIX-DATA-002 error definitions', () => {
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
        'MIGRATION_ERRORS',
        'createDatabase',
        'databaseSection',
        'isApprovedSchema',
      ].sort(),
    );
    const names = Object.keys(api).join(' ');
    for (const forbidden of [
      'Queryable',
      'Fake',
      'Pool',
      'Client',
      'query',
      'transaction',
      'Driver',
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
});
