import { describe, expect, it } from 'vitest';

import { leavesTo } from './use-leave-question';

const HERE = { origin: 'https://co.example.test', pathname: '/service-zones' };
const click = (href: string | undefined, over: Record<string, unknown> = {}) => ({
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  target: {
    closest: () => (href === undefined ? null : { href, target: '' }),
  } as unknown as EventTarget,
  ...over,
});

describe('a click that would leave the page', () => {
  it('names the page of the app it leads to', () => {
    expect(leavesTo(click('https://co.example.test/team?a=1#b'), HERE)).toBe('/team?a=1#b');
  });

  it('is none for a button, a place on this page, a new tab or another site', () => {
    expect(leavesTo(click(undefined), HERE)).toBeUndefined();
    expect(leavesTo(click('https://co.example.test/service-zones#main'), HERE)).toBeUndefined();
    expect(
      leavesTo(click('https://co.example.test/team', { metaKey: true }), HERE),
    ).toBeUndefined();
    expect(leavesTo(click('https://co.example.test/team', { button: 1 }), HERE)).toBeUndefined();
    expect(leavesTo(click('https://else.example.test/team'), HERE)).toBeUndefined();
  });
});
