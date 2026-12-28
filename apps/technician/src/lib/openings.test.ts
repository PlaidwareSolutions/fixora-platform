import { describe, expect, it } from 'vitest';

import { createOpenings } from './openings';

describe('openings of a step that reads first', () => {
  it('only the latest opening is on the screen; closing leaves none', () => {
    const openings = createOpenings();
    const first = openings.open();
    expect(first()).toBe(true);
    openings.close();
    expect(first()).toBe(false);
    const second = openings.open();
    expect([first(), second()]).toEqual([false, true]);
    const third = openings.open();
    expect([first(), second(), third()]).toEqual([false, false, true]);
  });
});
