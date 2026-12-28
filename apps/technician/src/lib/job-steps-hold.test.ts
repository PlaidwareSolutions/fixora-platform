import { describe, expect, it, vi } from 'vitest';

import { createStepsHold } from './job-steps-hold';

describe('the hold on the links between a job’s pages', () => {
  it('is on while anyone holds, off when the last one lets go, and says so once each way', () => {
    const steps = createStepsHold();
    const heard = vi.fn();
    const stop = steps.subscribe(heard);
    expect(steps.held()).toBe(false);
    const first = steps.hold();
    const second = steps.hold();
    expect(steps.held()).toBe(true);
    first();
    first(); // letting go twice frees nobody else
    expect(steps.held()).toBe(true);
    second();
    expect(steps.held()).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    steps.hold();
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
