import { afterEach, describe, expect, test, vi } from 'vitest';

import { invokeProvider } from './index.js';
import { createFakeProviderControl } from './testing.js';
import type { FakeFault } from './testing.js';

const signal = (): AbortSignal => new AbortController().signal;
afterEach(() => {
  vi.useRealTimers();
});
describe('deterministic fake control', () => {
  test('a hostile fault getter throws a fixed TypeError without changing mode', async () => {
    const control = createFakeProviderControl({ provider: 'example' });
    const fault = {
      get kind() {
        throw new Error('private payload');
      },
    } as unknown as FakeFault;
    expect(() => {
      control.failAlways(fault);
    }).toThrow('invalid provider failure state');
    expect(() => {
      control.failNext(fault);
    }).toThrow(TypeError);
    await expect(control.run('read', signal(), () => 1)).resolves.toBe(1);
  });
  test('FIFO overrides mode; succeed retains queue; reset clears queue/mode/history', async () => {
    const control = createFakeProviderControl({ provider: 'example' });
    control.failAlways({ kind: 'faulty' });
    control.failNext({ kind: 'unavailable' });
    control.failNext({ kind: 'rejected', notApplied: true });
    control.succeed();
    await expect(control.run('read', signal(), () => 1)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    await expect(control.run('read', signal(), () => 1)).rejects.toMatchObject({
      kind: 'rejected',
      notApplied: true,
    });
    await expect(control.run('read', signal(), () => 1)).resolves.toBe(1);
    const snapshot = control.calls;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot[0])).toBe(true);
    expect(control.calls).not.toBe(snapshot);
    control.hangNext();
    control.hangAlways();
    control.reset();
    expect(control.callCount).toBe(0);
    expect(control.calls).toEqual([]);
    expect(snapshot).toHaveLength(3);
    await expect(control.run('read', signal(), () => 2)).resolves.toBe(2);
    expect(control.calls).toEqual([{ index: 0, operation: 'read' }]);
  });

  test.each(['unavailable', 'rejected', 'faulty', 'outcome-unknown'] as const)(
    'fault %s skips produce and is sanitized',
    async (kind) => {
      const control = createFakeProviderControl({ provider: 'example' });
      const produce = vi.fn(() => 1);
      control.failAlways({ kind });
      await expect(control.run('read', signal(), produce)).rejects.toMatchObject({
        provider: 'example',
        operation: 'read',
        kind,
      });
      expect(produce).not.toHaveBeenCalled();
      expect(control.callCount).toBe(1);
    },
  );

  test('invalid fault leaves mode/queue unchanged; already aborted records but does not consume', async () => {
    const control = createFakeProviderControl({ provider: 'example' });
    control.failNext({ kind: 'rejected' });
    const invalid = { kind: 'outcome-unknown', notApplied: true } as unknown as FakeFault;
    expect(() => {
      control.failNext(invalid);
    }).toThrow(TypeError);
    expect(() => {
      control.failAlways(invalid);
    }).toThrow(TypeError);
    const caller = new AbortController();
    caller.abort('reason');
    await expect(control.run('read', caller.signal, () => 1)).rejects.toBe('reason');
    await expect(control.run('read', signal(), () => 1)).rejects.toMatchObject({
      kind: 'rejected',
    });
    await expect(control.run('read', signal(), () => 1)).resolves.toBe(1);
    expect(control.callCount).toBe(3);
  });

  test.each(['hangNext', 'hangAlways'] as const)(
    '%s waits for abort and cleans listener exactly once',
    async (mode) => {
      const control = createFakeProviderControl({ provider: 'example' });
      control[mode]();
      const caller = new AbortController();
      const remove = vi.spyOn(caller.signal, 'removeEventListener');
      const produce = vi.fn(() => 1);
      const caught = control.run('read', caller.signal, produce).catch((value: unknown) => value);
      caller.abort('stopped');
      caller.abort('again');
      expect(await caught).toBe('stopped');
      expect(remove).toHaveBeenCalledTimes(1);
      expect(produce).not.toHaveBeenCalled();
    },
  );

  test('a capability-owned test port substitutes implementations without provider types', async () => {
    vi.useFakeTimers();
    interface QuotePort {
      quote(signal: AbortSignal): Promise<{ amount: number }>;
    }
    const control = createFakeProviderControl({ provider: 'example' });
    const fake: QuotePort = {
      quote: (abort) => control.run('quote.read', abort, () => ({ amount: 7 })),
    };
    const other: QuotePort = { quote: () => Promise.resolve({ amount: 7 }) };
    const log = {
      level: 'info' as const,
      isEnabled: () => true,
      child() {
        return this;
      },
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    for (const port of [fake, other]) {
      await expect(
        invokeProvider(
          { provider: 'example', operation: 'quote.read', effect: 'read', timeoutMs: 10, log },
          (abort) => port.quote(abort),
        ),
      ).resolves.toEqual({ amount: 7 });
    }
    control.hangNext();
    const caught = invokeProvider(
      { provider: 'example', operation: 'quote.read', effect: 'mutation', timeoutMs: 10, log },
      (abort) => fake.quote(abort),
    ).catch((value: unknown) => value);
    await vi.advanceTimersByTimeAsync(10);
    expect(await caught).toMatchObject({ kind: 'outcome-unknown', causeCategory: 'timeout' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
