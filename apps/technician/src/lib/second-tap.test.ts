import { describe, expect, it } from 'vitest';

import { isStrayTap, SECOND_TAP_MS, SECOND_TAP_PX, type Tap } from './second-tap';

const button: Tap = {
  on: 'button',
  at: 1000,
  x: 100,
  y: 400,
  count: 1,
  touch: true,
  waiting: false,
};
const link = (over: Partial<Tap> = {}): Tap => ({ ...button, on: 'link', at: 1080, ...over });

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

  it('holds a mouse while the answer is awaited or when it is a real double click, and no longer', () => {
    const mouse = { touch: false };
    expect(isStrayTap(button, link({ ...mouse, waiting: true }))).toBe(true);
    expect(isStrayTap(button, link({ ...mouse, count: 2 }))).toBe(true);
    // the answer is on the screen and this is a click of its own: the link is meant
    expect(isStrayTap(button, link(mouse))).toBe(false);
  });
});
