import { describe, expect, test } from 'vitest';

import {
  isLocalAddress,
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
      'postgresql://u@LOCALHOST/b__x?sslmode=disable&application_name=host',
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

  // no connection is ever opened here: the driver's own reading of such an address is what these
  // refuse (its parser lets `?host=` replace the host, and an empty host becomes PGHOST)
  test.each([
    ['a host in the query', 'postgres://u@127.0.0.1/b__x?host=db.example.test'],
    ['a second host after a local one', 'postgres://u@localhost/b__x?host=localhost&host=db.test'],
    ['an encoded host key', 'postgres://u@localhost/b__x?h%6Fst=db.example.test'],
    ['a host key in capitals', 'postgres://u@localhost/b__x?HOST=db.example.test'],
    ['a hostaddr in the query', 'postgres://u@localhost/b__x?hostaddr=192.0.2.1'],
    ['no host', 'postgres:///b__x'],
    ['a user and no host', 'postgres://u@/b__x'],
    ['a socket address without a path, which has no host', 'socket://localhost?db=b__x'],
    ['another scheme', 'http://localhost/b__x'],
  ])('%s is refused, whatever the address looks like', (_name, url) => {
    expect(isLocalDatabaseHost(url)).toBe(false);
    expect(() => isolatedDatabaseTarget(url)).toThrow(/not on this machine/);
  });

  test('the same rule for any other address, such as Redis or the API', () => {
    expect(isLocalAddress('redis://localhost:6379/0')).toBe(true);
    expect(isLocalAddress('http://127.0.0.1:4310')).toBe(true);
    for (const address of [
      'redis://cache.example.test:6379',
      'redis:///0?host=cache.example.test',
      'redis://localhost?host=cache.example.test',
      'not an address',
    ])
      expect(isLocalAddress(address)).toBe(false);
  });
});
