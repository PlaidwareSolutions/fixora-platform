import { describe, expect, it } from 'vitest';

import { isStrayTap, SECOND_TAP_MS, SECOND_TAP_PX, type Tap } from './second-tap';

const button: Tap = { on: 'button', at: 1000, x: 100, y: 400 };
const link = (over: Partial<Tap> = {}): Tap => ({ on: 'link', at: 1080, x: 100, y: 400, ...over });

describe('the second half of a double tap', () => {
  it('never follows a link that moved under the finger', () => {
    expect(isStrayTap(button, link())).toBe(true);
    expect(isStrayTap(button, link({ at: 1000 + SECOND_TAP_MS, x: 100 + SECOND_TAP_PX }))).toBe(
      true,
    );
  });

  it('leaves every other tap alone: a later one, one elsewhere, one after a link, one on a button', () => {
    expect(isStrayTap(undefined, link())).toBe(false);
    expect(isStrayTap(button, link({ at: 1001 + SECOND_TAP_MS }))).toBe(false);
    expect(isStrayTap(button, link({ y: 401 + SECOND_TAP_PX }))).toBe(false);
    expect(isStrayTap(link({ at: 1000 }), link())).toBe(false);
    expect(isStrayTap(button, { ...button, at: 1080 })).toBe(false);
    expect(isStrayTap(button, link({ on: 'other' }))).toBe(false);
  });
});
