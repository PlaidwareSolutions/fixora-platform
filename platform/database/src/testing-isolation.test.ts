import { describe, expect, test } from 'vitest';

import {
  isLocalDatabaseHost,
  isolatedDatabaseTarget,
  requestedDatabases,
} from './testing-isolation.js';

describe('the per-package integration database names (no server)', () => {
  test('a per-package or per-worker name maps to its base database as the maintenance connection', () => {
    expect(isolatedDatabaseTarget('postgres://u@localhost:1/fixora_test__api_w2')).toEqual({
      name: 'fixora_test__api_w2',
      maintenanceUrl: 'postgres://u@localhost:1/fixora_test',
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

  test('only a database on this machine: CI reaches its service as localhost; nothing else passes', () => {
    for (const url of [
      'postgres://fixora@localhost:5432/fixora_test__api',
      'postgres://u@127.0.0.1/b__x',
      'postgres://u@[::1]:5432/b__x',
    ]) {
      expect(isLocalDatabaseHost(url)).toBe(true);
      expect(() => isolatedDatabaseTarget(url)).not.toThrow();
    }
    for (const url of [
      'postgres://u@db.internal.example:5432/b__x',
      'postgres://u@10.0.0.5/b__x',
      'postgres://u@postgres.railway.internal:5432/railway__x',
      'not a url',
    ]) {
      expect(isLocalDatabaseHost(url)).toBe(false);
      expect(() => isolatedDatabaseTarget(url)).toThrow(/not on this machine/);
    }
  });
});
