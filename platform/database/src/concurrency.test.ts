import { AppError, defineError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  CONCURRENCY_ERRORS,
  readExpectedVersion,
  versionedUpdate,
  versionedUpdateProblems,
} from './concurrency.js';
import type { QueryResult, QueryRow, Transaction } from './transaction/transaction.js';

const UPDATE = {
  sql: 'UPDATE operations.thing SET name = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version',
  params: ['t1', 3, 'new'],
};
const CURRENT = { sql: 'SELECT version FROM operations.thing WHERE id = $1', params: ['t1'] };

function fakeTx(updateRows: QueryRow[], currentRows: QueryRow[]) {
  const sent: string[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string) {
      sent.push(sql.split(' ')[0] ?? '');
      const rows = sql.startsWith('UPDATE') ? updateRows : currentRows;
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  };
  return { tx, sent };
}

describe('the concurrency errors and the expected version', () => {
  test('three definitions owned by FIX-API-004', () => {
    expect(
      CONCURRENCY_ERRORS.map((d) => [d.code, d.category, d.status, d.retryable, d.owner]),
    ).toEqual([
      ['VERSION_CONFLICT', 'CONFLICT', 409, false, 'FIX-API-004'],
      ['EXPECTED_VERSION_REQUIRED', 'VALIDATION', 400, false, 'FIX-API-004'],
      ['EXPECTED_VERSION_INVALID', 'VALIDATION', 400, false, 'FIX-API-004'],
    ]);
  });

  test('readExpectedVersion accepts an integer of at least 1 and nothing else', () => {
    expect(readExpectedVersion(1)).toBe(1);
    expect(readExpectedVersion(42)).toBe(42);
    const codeOf = (value: unknown): string => {
      try {
        readExpectedVersion(value);
      } catch (error) {
        return isAppError(error) ? error.code : 'other';
      }
      return 'accepted';
    };
    expect(codeOf(undefined)).toBe('EXPECTED_VERSION_REQUIRED');
    expect(codeOf(null)).toBe('EXPECTED_VERSION_REQUIRED');
    expect(readExpectedVersion(2_147_483_647)).toBe(2_147_483_647);
    for (const bad of [0, -1, 1.5, '3', Number.NaN, 2 ** 31, 2 ** 53, true])
      expect(codeOf(bad), String(bad)).toBe('EXPECTED_VERSION_INVALID');
  });
});

describe('the static guard (AC-03)', () => {
  test('accepts the standard statement and refuses each missing clause', () => {
    expect(versionedUpdateProblems(UPDATE.sql)).toEqual([]);
    expect(
      versionedUpdateProblems(
        'update operations.thing set x = $3, version = version+1 where id = $1 and version = $2 returning id, version',
      ),
    ).toEqual([]);
    expect(
      versionedUpdateProblems(
        'UPDATE operations.thing SET name = $2 WHERE id = $1 RETURNING version',
      ),
    ).toEqual([
      'it does not set version = version + 1',
      'its WHERE clause does not compare version = $n',
    ]);
    expect(
      versionedUpdateProblems(
        'UPDATE operations.thing SET name = $3, version = version + 1 WHERE id = $1 AND version = $2',
      ),
    ).toEqual(['it does not RETURNING version']);
    expect(
      versionedUpdateProblems(
        'UPDATE operations.thing SET name = $3, version = version + 1 WHERE id = $1 OR version = $2 RETURNING version',
      ),
    ).toEqual(['its WHERE clause uses OR']);
    expect(
      versionedUpdateProblems(
        'INSERT INTO operations.thing (version) VALUES (1) RETURNING version',
      )[0],
    ).toBe('the statement is not an UPDATE');
  });

  test('a statement the guard refuses never runs', async () => {
    const { tx, sent } = fakeTx([], []);
    await expect(
      versionedUpdate(tx, {
        update: { sql: 'UPDATE operations.thing SET name = $2 WHERE id = $1' },
        current: CURRENT,
      }),
    ).rejects.toThrow(/refused/);
    expect(sent).toEqual([]);
  });
});

describe('versionedUpdate', () => {
  test('one row updated returns the new version without reading the current one', async () => {
    const { tx, sent } = fakeTx([{ version: 4 }], []);
    expect(await versionedUpdate(tx, { update: UPDATE, current: CURRENT })).toEqual({
      outcome: 'updated',
      version: 4,
    });
    expect(sent).toEqual(['UPDATE']);
  });

  test('no row and no record is not-found, left to the domain', async () => {
    const { tx, sent } = fakeTx([], []);
    expect(await versionedUpdate(tx, { update: UPDATE, current: CURRENT })).toEqual({
      outcome: 'not-found',
    });
    expect(sent).toEqual(['UPDATE', 'SELECT']);
  });

  test('no row but a record is a stale version: VERSION_CONFLICT with the current version (AC-01)', async () => {
    const { tx } = fakeTx([], [{ version: '9' }]);
    const error = await versionedUpdate(tx, { update: UPDATE, current: CURRENT }).catch(
      (e: unknown) => e,
    );
    expect(isAppError(error) && [error.code, error.status, error.details]).toEqual([
      'VERSION_CONFLICT',
      409,
      { current_version: 9 },
    ]);
  });

  test('no row but the record is at the expected version: not-applied, never a conflict', async () => {
    expect(
      await versionedUpdate(fakeTx([], [{ version: 3 }]).tx, { update: UPDATE, current: CURRENT }),
    ).toEqual({ outcome: 'not-applied', version: 3 });
    expect(
      await versionedUpdate(fakeTx([], [{ version: '3' }]).tx, {
        update: { ...UPDATE, params: ['t1', '3', 'new'] },
        current: CURRENT,
      }),
    ).toEqual({ outcome: 'not-applied', version: 3 });
    expect(
      await versionedUpdate(fakeTx([], [{ version: 3 }]).tx, {
        update: { ...UPDATE, params: ['t1', 3n, 'new'] },
        current: CURRENT,
      }),
    ).toEqual({ outcome: 'not-applied', version: 3 });
  });

  test('a domain conflict code replaces the standard one; a non-conflict definition is refused', async () => {
    const SCOPE_VERSION_CONFLICT = defineError({
      code: 'SCOPE_VERSION_CONFLICT',
      category: 'CONFLICT',
      status: 409,
      retryable: false,
      message: 'The scope changed.',
      owner: 'TEST',
    });
    const error = await versionedUpdate(fakeTx([], [{ version: 2 }]).tx, {
      update: UPDATE,
      current: CURRENT,
      conflict: SCOPE_VERSION_CONFLICT,
    }).catch((e: unknown) => e);
    expect(error instanceof AppError && error.code).toBe('SCOPE_VERSION_CONFLICT');
    const notConflict = defineError({
      code: 'X_Y',
      category: 'VALIDATION',
      status: 400,
      retryable: false,
      message: 'x',
      owner: 'TEST',
    });
    await expect(
      versionedUpdate(fakeTx([], []).tx, {
        update: UPDATE,
        current: CURRENT,
        conflict: notConflict,
      }),
    ).rejects.toThrow(TypeError);
  });

  test('programming errors: a bad transaction or statement, two rows, a version that is not an integer', async () => {
    await expect(
      versionedUpdate({} as never, { update: UPDATE, current: CURRENT }),
    ).rejects.toThrow(TypeError);
    await expect(
      versionedUpdate(fakeTx([], []).tx, { update: 'x' as never, current: CURRENT }),
    ).rejects.toThrow(TypeError);
    await expect(
      versionedUpdate(fakeTx([{ version: 2 }, { version: 2 }], []).tx, {
        update: UPDATE,
        current: CURRENT,
      }),
    ).rejects.toThrow(/2 rows/);
    await expect(
      versionedUpdate(fakeTx([{ version: 'x' }], []).tx, { update: UPDATE, current: CURRENT }),
    ).rejects.toThrow(TypeError);
  });
});
