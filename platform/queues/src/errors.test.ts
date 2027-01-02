import { AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  REDIS_COMMAND_FAILED,
  EVENT_CONSUMER_TIMEOUT,
  REDIS_ERRORS,
  REDIS_UNAVAILABLE,
  normalizeRedisFailure,
} from './errors.js';

describe('the Redis error definitions', () => {
  test('are two INTERNAL definitions owned by FIX-DATA-005 and QUEUE definitions owned by FIX-EVT-003 and FIX-ID-004', () => {
    expect(REDIS_ERRORS.map((d) => d.code)).toEqual([
      'REDIS_UNAVAILABLE',
      'REDIS_COMMAND_FAILED',
      'QUEUE_PUBLISH_FAILED',
      'EVENT_CONSUMER_TIMEOUT',
      'EVENT_JOB_STALLED',
      'EVENT_REDISPATCH_EXPIRED',
    ]);
    expect(EVENT_CONSUMER_TIMEOUT).toMatchObject({
      category: 'QUEUE',
      status: 503,
      retryable: true,
      owner: 'FIX-ID-004',
    });
    expect(REDIS_UNAVAILABLE).toMatchObject({
      category: 'INTERNAL',
      status: 503,
      retryable: true,
      owner: 'FIX-DATA-005',
    });
    expect(REDIS_COMMAND_FAILED).toMatchObject({
      category: 'INTERNAL',
      status: 500,
      retryable: false,
      owner: 'FIX-DATA-005',
    });
  });

  test('maps a server reply error to COMMAND_FAILED and everything else to UNAVAILABLE, keeping the cause unserialised', () => {
    const reply = Object.assign(new Error('ERR wrong number of arguments'), { name: 'ReplyError' });
    const failed = normalizeRedisFailure(reply);
    expect(failed.code).toBe('REDIS_COMMAND_FAILED');
    expect(failed.cause).toBe(reply);
    for (const other of [
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      new Error('Connection is closed.'),
      Object.assign(new Error('max retries'), { name: 'MaxRetriesPerRequestError' }),
      'string failure',
      undefined,
    ]) {
      const error = normalizeRedisFailure(other);
      expect(isAppError(error)).toBe(true);
      expect(error.code).toBe('REDIS_UNAVAILABLE');
      expect(JSON.stringify(error)).not.toContain('ECONNREFUSED');
    }
    const already = new AppError(REDIS_COMMAND_FAILED);
    expect(normalizeRedisFailure(already)).toBe(already);
  });
});
