import { describe, expect, test } from 'vitest';

import { isolatedDatabaseTarget, requestedDatabases } from './testing-isolation.js';

describe('the per-package integration database names (no server)', () => {
  test('a per-package or per-worker name maps to its base database as the maintenance connection', () => {
    expect(isolatedDatabaseTarget('postgres://u@h:1/fixora_test__api_w2')).toEqual({
      name: 'fixora_test__api_w2',
      maintenanceUrl: 'postgres://u@h:1/fixora_test',
    });
  });

  test('the databases a config asks for: the worker list first, else DATABASE_URL, else none', () => {
    expect(
      requestedDatabases({
        DATABASE_URL: 'postgres://h/b__api_w1',
        FIXORA_INTEGRATION_DATABASE_URLS: JSON.stringify([
          'postgres://h/b__api_w1',
          'postgres://h/b__api_w2',
        ]),
      }),
    ).toEqual(['postgres://h/b__api_w1', 'postgres://h/b__api_w2']);
    expect(requestedDatabases({ DATABASE_URL: 'postgres://h/b__x' })).toEqual([
      'postgres://h/b__x',
    ]);
    expect(requestedDatabases({})).toEqual([]);
    expect(requestedDatabases(undefined)).toEqual([]);
    expect(() => requestedDatabases({ FIXORA_INTEGRATION_DATABASE_URLS: '[1]' })).toThrow(
      /JSON array/,
    );
  });
});
