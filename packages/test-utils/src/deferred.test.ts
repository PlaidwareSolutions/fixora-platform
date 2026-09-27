import { describe, expect, test } from 'vitest';

import { createDeferred } from './deferred.js';

describe('createDeferred', () => {
  test('resolves from outside and reports settlement', async () => {
    const deferred = createDeferred<string>();
    expect(deferred.settled).toBe(false);
    deferred.resolve('done');
    expect(deferred.settled).toBe(true);
    await expect(deferred.promise).resolves.toBe('done');
  });

  test('rejects from outside with the given reason', async () => {
    const deferred = createDeferred<never>();
    const reason = new Error('boom');
    deferred.reject(reason);
    expect(deferred.settled).toBe(true);
    await expect(deferred.promise).rejects.toBe(reason);
  });

  test('ignores settlement after the first, like a promise', async () => {
    const deferred = createDeferred<number>();
    deferred.resolve(1);
    deferred.resolve(2);
    deferred.reject(new Error('late'));
    await expect(deferred.promise).resolves.toBe(1);
  });
});
