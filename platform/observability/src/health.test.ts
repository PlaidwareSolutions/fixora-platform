import { describe, expect, test } from 'vitest';

import { evaluateReadiness, singleFlight } from './health.js';

const pass = (name: string) => ({ name, run: () => Promise.resolve() });
const failWith = (name: string, error: unknown) => ({
  name,
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a non-error rejection is part of what is tested
  run: () => Promise.reject(error),
});

describe('evaluateReadiness (FIX-OBS-001 D1)', () => {
  test('ready only when every check passes; the order is kept', async () => {
    expect(
      await evaluateReadiness([pass('database'), pass('schemas')], { timeoutMs: 100 }),
    ).toEqual({
      ready: true,
      checks: [
        { name: 'database', status: 'pass' },
        { name: 'schemas', status: 'pass' },
      ],
    });
  });

  test('a failure reports its stable code, never its message; a thrown non-error counts too', async () => {
    const report = await evaluateReadiness(
      [
        pass('a'),
        failWith(
          'database',
          Object.assign(new Error('password authentication failed for user x'), {
            code: 'DATABASE_UNAVAILABLE',
          }),
        ),
        failWith('other', 'boom'),
        {
          name: 'sync',
          run: () => {
            throw new Error('sync throw');
          },
        },
      ],
      { timeoutMs: 100 },
    );
    expect(report).toEqual({
      ready: false,
      checks: [
        { name: 'a', status: 'pass' },
        { name: 'database', status: 'fail', error_code: 'DATABASE_UNAVAILABLE' },
        { name: 'other', status: 'fail' },
        { name: 'sync', status: 'fail' },
      ],
    });
    expect(JSON.stringify(report)).not.toContain('password');
  });

  test('a stalled check is a timeout within the bound, its signal aborts, and the others still report', async () => {
    let aborted = false;
    const at = performance.now();
    const report = await evaluateReadiness(
      [
        {
          name: 'stalled',
          run: (signal) =>
            new Promise<void>(() => {
              signal.addEventListener('abort', () => {
                aborted = true;
              });
            }),
        },
        pass('fast'),
      ],
      { timeoutMs: 50 },
    );
    expect(performance.now() - at).toBeLessThan(500);
    expect(report).toEqual({
      ready: false,
      checks: [
        { name: 'stalled', status: 'timeout' },
        { name: 'fast', status: 'pass' },
      ],
    });
    expect(aborted).toBe(true);
  });

  test('checks run concurrently, not one after another', async () => {
    const slow = (name: string) => ({
      name,
      run: () => new Promise<void>((r) => setTimeout(r, 60)),
    });
    const at = performance.now();
    const report = await evaluateReadiness([slow('a'), slow('b'), slow('c')], { timeoutMs: 1000 });
    expect(report.ready).toBe(true);
    expect(performance.now() - at).toBeLessThan(170);
  });

  test('programming errors are TypeErrors', async () => {
    await expect(evaluateReadiness([], { timeoutMs: 10 })).rejects.toThrow(TypeError);
    await expect(evaluateReadiness([pass('Bad Name')], { timeoutMs: 10 })).rejects.toThrow(
      TypeError,
    );
    await expect(evaluateReadiness([pass('a'), pass('a')], { timeoutMs: 10 })).rejects.toThrow(
      TypeError,
    );
    await expect(evaluateReadiness([pass('a')], { timeoutMs: 0 })).rejects.toThrow(TypeError);
  });

  test('singleFlight keeps at most one run in flight: a probe during a stalled run adds no work', async () => {
    let started = 0;
    let release: () => void = () => undefined;
    const stalled = singleFlight({
      name: 'database',
      run: () => {
        started += 1;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    for (let i = 0; i < 3; i += 1) {
      const report = await evaluateReadiness([stalled], { timeoutMs: 20 });
      expect(report.checks).toEqual([{ name: 'database', status: 'timeout' }]);
    }
    expect(started).toBe(1);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect((await evaluateReadiness([stalled], { timeoutMs: 20 })).ready).toBe(false);
    expect(started).toBe(2);
  });
});
