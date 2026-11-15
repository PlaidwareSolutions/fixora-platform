import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPoller } from './poller';

/** A load whose answers the test releases by hand, in call order. */
function manual() {
  const pending: ((value: string) => void)[] = [];
  const load = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        pending.push(resolve);
      }),
  );
  return { load, release: (value: string) => pending.shift()?.(value) };
}
const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createPoller (FIX-TECH-002: polling does not become truth)', () => {
  it('asks once on start, then on every interval while visible, one at a time', async () => {
    const applied: string[] = [];
    const m = manual();
    const poller = createPoller({
      intervalMs: 1000,
      isVisible: () => true,
      load: m.load,
      apply: (a) => applied.push(a),
    });
    poller.start();
    expect(m.load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000); // first answer still pending: no second request
    expect(m.load).toHaveBeenCalledTimes(1);
    m.release('a');
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(m.load).toHaveBeenCalledTimes(2);
    poller.stop();
    expect(applied).toEqual(['a']);
  });

  it('a hidden page does not poll on the interval', async () => {
    let visible = false;
    const load = vi.fn(() => Promise.resolve('x'));
    const poller = createPoller({
      intervalMs: 1000,
      isVisible: () => visible,
      load,
      apply: () => undefined,
    });
    poller.start();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(load).toHaveBeenCalledTimes(1);
    visible = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it('stop clears the interval and ignores an answer that arrives late', async () => {
    const applied: string[] = [];
    const busy: boolean[] = [];
    const m = manual();
    const poller = createPoller({
      intervalMs: 1000,
      isVisible: () => true,
      load: m.load,
      apply: (a) => applied.push(a),
      onBusy: (b) => busy.push(b),
    });
    poller.start();
    poller.stop();
    expect(vi.getTimerCount()).toBe(0);
    m.release('late');
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(applied).toEqual([]);
    expect(m.load).toHaveBeenCalledTimes(1);
    expect(busy).toEqual([true]); // no state update after unmount
    await poller.refresh();
    expect(m.load).toHaveBeenCalledTimes(1); // a stopped poller does not ask
  });

  it('starting again after a stop does not leave two intervals, and a double start is one', async () => {
    const load = vi.fn(() => Promise.resolve('x'));
    const poller = createPoller({
      intervalMs: 1000,
      isVisible: () => true,
      load,
      apply: () => undefined,
    });
    poller.start();
    poller.start();
    expect(vi.getTimerCount()).toBe(1);
    poller.stop();
    poller.start();
    expect(vi.getTimerCount()).toBe(1);
    await flush();
    load.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(load).toHaveBeenCalledTimes(3); // one request per tick, not two
    poller.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('each answer is handed over whole: the caller replaces its state, nothing is merged', async () => {
    let shown: readonly string[] = [];
    const answers = [['a', 'b'], ['b'], []];
    let n = 0;
    const poller = createPoller({
      intervalMs: 1000,
      isVisible: () => true,
      load: () => Promise.resolve(answers[n++] ?? []),
      apply: (a) => {
        shown = a;
      },
    });
    poller.start();
    await flush();
    expect(shown).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown).toEqual(['b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown).toEqual([]);
    poller.stop();
  });
});
