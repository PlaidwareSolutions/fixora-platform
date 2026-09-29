import { setImmediate as afterIo, setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, test } from 'vitest';

import { extendContext, getContext, runWithContext } from './async-context.js';

describe('ambient context (Constitution 6.11 and 22)', () => {
  test('is undefined outside any unit of work and frozen inside one', () => {
    expect(getContext()).toBeUndefined();
    const seen = runWithContext({ correlation_id: 'c1', skip: undefined }, () => getContext());
    expect(seen).toEqual({ correlation_id: 'c1' });
    expect(Object.isFrozen(seen)).toBe(true);
    expect(getContext()).toBeUndefined();
  });

  test('propagates through await, timers, immediates, microtasks and Promise.all', async () => {
    const seen: (string | undefined)[] = [];
    await runWithContext({ correlation_id: 'c2', request_id: 'r2' }, async () => {
      await Promise.resolve();
      seen.push(getContext()?.correlation_id);
      await sleep(1);
      seen.push(getContext()?.correlation_id);
      await afterIo();
      seen.push(getContext()?.correlation_id);
      await new Promise<void>((resolve) => {
        queueMicrotask(() => {
          seen.push(getContext()?.correlation_id);
          resolve();
        });
      });
      await Promise.all([
        sleep(1).then(() => seen.push(getContext()?.request_id)),
        sleep(2).then(() => seen.push(getContext()?.request_id)),
      ]);
    });
    expect(seen).toEqual(['c2', 'c2', 'c2', 'c2', 'r2', 'r2']);
  });

  test('two concurrent units never see each other (isolation)', async () => {
    const seen: string[] = [];
    const unit = (id: string): Promise<void> =>
      runWithContext({ correlation_id: id }, async () => {
        await sleep(id === 'a' ? 3 : 1);
        seen.push(`${id}:${getContext()?.correlation_id ?? 'none'}`);
        await sleep(id === 'a' ? 1 : 3);
        seen.push(`${id}:${getContext()?.correlation_id ?? 'none'}`);
      });
    await Promise.all([unit('a'), unit('b')]);
    expect(seen.sort()).toEqual(['a:a', 'a:a', 'b:b', 'b:b']);
    expect(getContext()).toBeUndefined();
  });

  test('extendContext adds to the current context for the nested unit only', async () => {
    await runWithContext({ correlation_id: 'c3', request_id: 'r3' }, async () => {
      await extendContext(
        { work_order_id: 'wo-1', request_id: 'inner', skip: undefined },
        async () => {
          await Promise.resolve();
          expect(getContext()).toEqual({
            correlation_id: 'c3',
            request_id: 'inner',
            work_order_id: 'wo-1',
          });
        },
      );
      expect(getContext()).toEqual({ correlation_id: 'c3', request_id: 'r3' });
    });
  });

  test('extendContext outside a unit must itself be a complete context', () => {
    expect(() => extendContext({ work_order_id: 'wo' }, () => 1)).toThrow(TypeError);
    expect(extendContext({ correlation_id: 'fresh' }, () => getContext())).toEqual({
      correlation_id: 'fresh',
    });
  });

  test('fails fast on an invalid context before running anything (S-6, S-14)', () => {
    let ran = false;
    const attempt = (context: unknown): void => {
      runWithContext(context as never, () => {
        ran = true;
      });
    };
    expect(() => {
      attempt({ correlation_id: '' });
    }).toThrow(TypeError);
    expect(() => {
      attempt({ correlation_id: 'c', level: 'error' });
    }).toThrow(/reserved structural field/);
    expect(() => {
      attempt({ correlation_id: 'c', payload: { a: 1 } });
    }).toThrow(/string, number or boolean/);
    expect(() => {
      extendContext({ service_name: 'evil' }, () => undefined);
    }).toThrow(TypeError);
    expect(ran).toBe(false);
  });

  test('returns what the function returns, promises included', async () => {
    expect(runWithContext({ correlation_id: 'c4' }, () => 42)).toBe(42);
    await expect(
      runWithContext({ correlation_id: 'c4' }, () => Promise.resolve('ok')),
    ).resolves.toBe('ok');
  });
});
