import { describe, expect, it } from 'vitest';

import { createGuard } from './guard';

describe('the in-flight guard (review MINOR 5)', () => {
  it('starts no second run while one is pending, then allows the next', async () => {
    const guard = createGuard();
    let runs = 0;
    let release: () => void = () => undefined;
    const first = guard.run(async () => {
      runs += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return 'first';
    });
    expect(guard.pending).toBe(true);
    const second = await guard.run(() => {
      runs += 1;
      return Promise.resolve('second');
    });
    expect(second).toBeUndefined();
    expect(runs).toBe(1);
    release();
    expect(await first).toBe('first');
    expect(guard.pending).toBe(false);
    expect(await guard.run(() => Promise.resolve('third'))).toBe('third');
  });

  it('is released when the run rejects', async () => {
    const guard = createGuard();
    await expect(guard.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(guard.pending).toBe(false);
    expect(await guard.run(() => Promise.resolve(1))).toBe(1);
  });
});
