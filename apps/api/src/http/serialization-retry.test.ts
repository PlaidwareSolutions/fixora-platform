import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DATABASE_SERIALIZATION_FAILURE } from '@fixora/platform-database';
import { endedWith } from '@fixora/platform-database/testing';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  MAX_SERIALIZATION_RETRIES,
  isSerializationFailure,
  retryOnSerializationFailure,
} from './serialization-retry.js';

const serialization = () => new AppError(DATABASE_SERIALIZATION_FAILURE);

describe('retryOnSerializationFailure (FIX-FUL-002; lead ruling 2026-11-10)', () => {
  test('the bound is two retries', () => {
    expect(MAX_SERIALIZATION_RETRIES).toBe(2);
  });

  test('a serialization failure is retried, each retry a fresh call of the unit of work', async () => {
    const attempts: number[] = [];
    const result = await retryOnSerializationFailure(2, (attempt) => {
      attempts.push(attempt);
      return attempt < 2 ? Promise.reject(serialization()) : Promise.resolve('done');
    });
    expect(result).toBe('done');
    expect(attempts).toEqual([0, 1, 2]);
  });

  test('after the bound the failure propagates', async () => {
    let calls = 0;
    await expect(
      retryOnSerializationFailure(2, () => {
        calls += 1;
        return Promise.reject(serialization());
      }),
    ).rejects.toMatchObject({ code: 'DATABASE_SERIALIZATION_FAILURE' });
    expect(calls).toBe(3);
  });

  test('no retries by default: a route that did not opt in runs once', async () => {
    let calls = 0;
    await expect(
      retryOnSerializationFailure(0, () => {
        calls += 1;
        return Promise.reject(serialization());
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(calls).toBe(1);
  });

  test.each([
    ['a version conflict', () => new AppError({ code: 'VERSION_CONFLICT' } as never)],
    ['an unknown commit', () => new AppError({ code: 'DATABASE_COMMIT_UNKNOWN' } as never)],
    ['an unavailable database', () => new AppError({ code: 'DATABASE_UNAVAILABLE' } as never)],
    ['a plain error', () => new Error('boom')],
  ])('%s is never retried: ONLY the serialization failure triggers it', async (_name, make) => {
    let calls = 0;
    await expect(
      retryOnSerializationFailure(2, () => {
        calls += 1;
        return Promise.reject(make());
      }),
    ).rejects.toBeDefined();
    expect(calls).toBe(1);
  });

  test('G-COM-005-62: a lock that was not free in time has the same code and is not waited for again', async () => {
    const callsOf = async (sqlstate: string) => {
      let calls = 0;
      await expect(
        retryOnSerializationFailure(2, () => {
          calls += 1;
          return Promise.reject(endedWith(sqlstate));
        }),
      ).rejects.toMatchObject({ code: 'DATABASE_SERIALIZATION_FAILURE', retryable: true });
      return calls;
    };
    expect(await callsOf('55P03')).toBe(1);
    expect(await callsOf('40001')).toBe(3);
    expect(await callsOf('40P01')).toBe(3);
  });

  test('the bound cannot be raised', async () => {
    await expect(retryOnSerializationFailure(3, () => Promise.resolve(1))).rejects.toThrow(
      TypeError,
    );
    await expect(retryOnSerializationFailure(-1, () => Promise.resolve(1))).rejects.toThrow(
      TypeError,
    );
    expect(isSerializationFailure(new Error('x'))).toBe(false);
  });

  test('the pipeline calls it with the route option and nothing else triggers a retry there', () => {
    const pipeline = readFileSync(fileURLToPath(new URL('./pipeline.ts', import.meta.url)), 'utf8');
    expect(pipeline).toMatch(/retryOnSerializationFailure\(route\.serializationRetries,/);
    expect(pipeline.match(/retryOnSerializationFailure\(/g)).toHaveLength(1);
    expect(pipeline).not.toMatch(/DATABASE_COMMIT_UNKNOWN|VERSION_CONFLICT/);
  });
});
