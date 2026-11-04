import { describe, expect, it } from 'vitest';

import { assertLocalTestRun } from './e2e-guard.js';

describe('the E2E composition guard', () => {
  it.each([
    'postgres://u@localhost:5432/db',
    'postgres://u:p@127.0.0.1/db',
    'postgres://u@[::1]:5432/db',
  ])('accepts a local database: %s', (url) => {
    expect(() => {
      assertLocalTestRun(url, 'test');
    }).not.toThrow();
  });

  it.each(['postgres://u@db.internal.example:5432/x', 'postgres://u@10.0.0.5/x'])(
    'refuses a database that is not local: %s',
    (url) => {
      expect(() => {
        assertLocalTestRun(url, undefined);
      }).toThrow(/this machine/);
    },
  );

  it('refuses production and an unreadable URL', () => {
    expect(() => {
      assertLocalTestRun('postgres://u@localhost/db', 'production');
    }).toThrow(/production/);
    expect(() => {
      assertLocalTestRun('not a url', 'test');
    }).toThrow(/DATABASE_URL/);
  });
});
