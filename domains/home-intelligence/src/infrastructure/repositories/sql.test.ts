import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  DATABASE_UNAVAILABLE,
  VERSION_CONFLICT,
} from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { HOME_PROPERTY_NOT_FOUND } from '../../domain/errors/home-errors.js';
import { assertTransaction, assertUuid, translateWriteFailure, write } from './sql.js';

describe('FIX-HOME-001 D10: repository error translation', () => {
  test('a constraint violation or refused statement becomes HOME_WRITE_REJECTED, the platform error on cause', () => {
    for (const definition of [DATABASE_CONSTRAINT_VIOLATION, DATABASE_STATEMENT_FAILED]) {
      const platform = new AppError(definition);
      const translated = translateWriteFailure(platform);
      expect(isAppError(translated) && translated.code).toBe('HOME_WRITE_REJECTED');
      expect((translated as AppError).cause).toBe(platform);
      expect((translated as AppError).details).toBeUndefined();
    }
  });

  test('availability, serialization, version conflicts, domain errors and plain errors pass through unchanged', () => {
    for (const error of [
      new AppError(DATABASE_UNAVAILABLE),
      new AppError(DATABASE_COMMIT_UNKNOWN),
      new AppError(DATABASE_SERIALIZATION_FAILURE),
      new AppError(VERSION_CONFLICT, { details: { current_version: 3 } }),
      new AppError(HOME_PROPERTY_NOT_FOUND),
      new TypeError('programming error'),
      'not an error',
    ]) {
      expect(translateWriteFailure(error)).toBe(error);
    }
  });

  test('write translates a refused statement and returns a result unchanged', async () => {
    const refused = new AppError(DATABASE_CONSTRAINT_VIOLATION);
    const failing = {
      query: () => Promise.reject(refused),
    };
    const error: unknown = await write(failing, 'INSERT INTO home.facts', []).catch(
      (caught: unknown) => caught,
    );
    expect(isAppError(error) && error.code).toBe('HOME_WRITE_REJECTED');
    const result = { rows: [], rowCount: 1 };
    const passing = { query: () => Promise.resolve(result) };
    await expect(write(passing, 'INSERT INTO home.facts', [])).resolves.toBe(result);
  });

  test('the transaction and uuid checks are TypeErrors naming the field', () => {
    expect(() => {
      assertTransaction({}, 'op');
    }).toThrow('op: tx must be a Transaction');
    expect(() => assertUuid('ABC', 'op', 'input.id')).toThrow(
      'op: input.id must be a lowercase uuid',
    );
    expect(assertUuid('6c0d4f8e-3a1b-4c2d-8e9f-0a1b2c3d4e5f', 'op', 'id')).toBe(
      '6c0d4f8e-3a1b-4c2d-8e9f-0a1b2c3d4e5f',
    );
  });
});
