import { describe, expect, test } from 'vitest';

import * as api from './index.js';

describe('the public entry point', () => {
  test('exports exactly the FIX-DATA-001 capability and no database abstraction', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'APPROVED_SCHEMAS',
        'DATABASE_ERRORS',
        'DATABASE_PROVISIONING_FAILED',
        'DATABASE_SCHEMA_MISSING',
        'DATABASE_UNAVAILABLE',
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
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });
});
