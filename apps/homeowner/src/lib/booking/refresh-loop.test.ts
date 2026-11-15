import { describe, expect, it } from 'vitest';

import { createRefreshLoop } from './refresh-loop';

function harness(visible: { value: boolean }) {
  const timers = new Map<number, () => void>();
  let next = 1;
  let refreshed = 0;
  const loop = createRefreshLoop({
    delayMs: 1000,
    isVisible: () => visible.value,
    refresh: () => {
      refreshed += 1;
    },
    setTimer: (run) => {
      const id = next++;
      timers.set(id, run);
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  });
  const fire = (): void => {
    const [id, run] = [...timers.entries()][0] ?? [];
    if (id === undefined || run === undefined) throw new Error('no timer armed');
    timers.delete(id);
    run();
  };
  return { loop, timers, fire, count: () => refreshed };
}

describe('the request refresh loop (m2)', () => {
  it('refreshes on a visible tick and arms the next one', () => {
    const h = harness({ value: true });
    h.loop.start();
    h.fire();
    expect(h.count()).toBe(1);
    expect(h.timers.size).toBe(1);
  });
  it('a tick in a hidden tab skips the refresh but still re-arms', () => {
    const vis = { value: false };
    const h = harness(vis);
    h.loop.start();
    h.fire();
    h.fire();
    expect(h.count()).toBe(0);
    expect(h.timers.size).toBe(1);
    vis.value = true;
    h.fire();
    expect(h.count()).toBe(1);
  });
  it('returning to the tab refreshes at once and keeps one timer', () => {
    const vis = { value: false };
    const h = harness(vis);
    h.loop.start();
    h.loop.onVisibilityChange();
    expect(h.count()).toBe(0);
    vis.value = true;
    h.loop.onVisibilityChange();
    expect(h.count()).toBe(1);
    expect(h.timers.size).toBe(1);
  });
  it('stop ends the polling and later events do nothing', () => {
    const h = harness({ value: true });
    h.loop.start();
    h.loop.stop();
    expect(h.timers.size).toBe(0);
    h.loop.onVisibilityChange();
    expect(h.count()).toBe(0);
    expect(h.timers.size).toBe(0);
  });
});
